using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text.Json.Serialization;

namespace CodeonPrintAgent;

public sealed class PollResponse
{
    [JsonPropertyName("queue_paused")]
    public bool QueuePaused { get; set; }

    [JsonPropertyName("printer_blocked")]
    public bool PrinterBlocked { get; set; }

    [JsonPropertyName("job")]
    public PolledJob? Job { get; set; }
}

public sealed class PolledJob
{
    [JsonPropertyName("job_id")]
    public int JobId { get; set; }

    [JsonPropertyName("order_id")]
    public int OrderId { get; set; }

    [JsonPropertyName("job_type")]
    public string JobType { get; set; } = "auto";

    [JsonPropertyName("display_queue_no")]
    public string DisplayQueueNo { get; set; } = "";

    [JsonPropertyName("copies_requested")]
    public int CopiesRequested { get; set; }

    [JsonPropertyName("units")]
    public List<PolledUnit> Units { get; set; } = new();

    [JsonPropertyName("image_url")]
    public string ImageUrl { get; set; } = "";

    [JsonPropertyName("image_sha256")]
    public string? ImageSha256 { get; set; }
}

public sealed class PolledUnit
{
    [JsonPropertyName("unit_index")]
    public int UnitIndex { get; set; }

    [JsonPropertyName("unit_uid")]
    public string UnitUid { get; set; } = "";

    [JsonPropertyName("status")]
    public string Status { get; set; } = "pending";
}

public sealed record HeartbeatResult(bool Ok, int StatusCode, bool QueuePaused, string? Error);

public sealed class HeartbeatResponseDto
{
    [JsonPropertyName("ok")]
    public bool Ok { get; set; }

    [JsonPropertyName("queue_paused")]
    public bool QueuePaused { get; set; }
}

public sealed class ApiClient : IDisposable
{
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(15) };
    private string? _cachedPublicIp;
    private DateTime _publicIpFetchedAt = DateTime.MinValue;

    private async Task<string?> GetPublicIpAsync(CancellationToken ct)
    {
        if (!string.IsNullOrWhiteSpace(_cachedPublicIp) && (DateTime.UtcNow - _publicIpFetchedAt).TotalMinutes < 10)
        {
            return _cachedPublicIp;
        }
        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromSeconds(2));
            var ip = (await _http.GetStringAsync("https://api.ipify.org", cts.Token)).Trim();
            if (IPAddress.TryParse(ip, out _))
            {
                _cachedPublicIp = ip;
                _publicIpFetchedAt = DateTime.UtcNow;
                return ip;
            }
        }
        catch
        {
            // ignore public IP lookup failures
        }
        return _cachedPublicIp;
    }

    private static string? GetLocalIp()
    {
        try
        {
            foreach (var addr in Dns.GetHostEntry(Dns.GetHostName()).AddressList)
            {
                if (addr.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(addr))
                {
                    return addr.ToString();
                }
            }
        }
        catch
        {
            // ignore
        }
        return null;
    }

    public async Task<HeartbeatResult> SendHeartbeatAsync(AgentConfig cfg, PrinterHealth health, bool pausedLocal, CancellationToken ct)
    {
        var token = cfg.GetToken();
        if (string.IsNullOrWhiteSpace(cfg.ServerUrl) || string.IsNullOrWhiteSpace(token))
        {
            return new HeartbeatResult(false, 0, false, "서버 주소 또는 인증 토큰이 비어 있습니다.");
        }

        var publicIp = await GetPublicIpAsync(ct);
        var localIp = GetLocalIp();
        var printerUuid = PrinterService.GetPrinterUuid(cfg.SelectedPrinter);

        using var req = new HttpRequestMessage(HttpMethod.Post, $"{cfg.ServerUrl.TrimEnd('/')}/api/agent/heartbeat");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        req.Content = JsonContent.Create(new
        {
            status = pausedLocal ? "paused" : "online",
            version = "1.0.0",
            selected_printer = cfg.SelectedPrinter,
            printer_status = health.PrinterStatus,
            paper_status = health.PaperStatus,
            ink_status = health.InkStatus,
            auto_print_enabled = cfg.AutoPrintEnabled && !pausedLocal,
            last_error = health.ErrorMessage,
            printer_uuid = printerUuid,
            public_ip = publicIp,
            local_ip = localIp,
        });

        using var res = await _http.SendAsync(req, ct);
        if (!res.IsSuccessStatusCode)
        {
            return new HeartbeatResult(false, (int)res.StatusCode, false, res.ReasonPhrase);
        }
        var dto = await res.Content.ReadFromJsonAsync<HeartbeatResponseDto>(cancellationToken: ct);
        return new HeartbeatResult(true, (int)res.StatusCode, dto?.QueuePaused ?? false, null);
    }

    public async Task<PollResponse?> PollJobAsync(AgentConfig cfg, CancellationToken ct)
    {
        var token = cfg.GetToken();
        if (string.IsNullOrWhiteSpace(cfg.ServerUrl) || string.IsNullOrWhiteSpace(token)) return null;

        using var req = new HttpRequestMessage(HttpMethod.Post, $"{cfg.ServerUrl.TrimEnd('/')}/api/agent/poll");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        using var res = await _http.SendAsync(req, ct);
        if (!res.IsSuccessStatusCode) return null;
        return await res.Content.ReadFromJsonAsync<PollResponse>(cancellationToken: ct);
    }

    public async Task<string> DownloadAndVerifyImageAsync(AgentConfig cfg, PolledJob job, CancellationToken ct)
    {
        var token = cfg.GetToken();
        var url = $"{cfg.ServerUrl.TrimEnd('/')}{job.ImageUrl}";
        byte[] bytes = Array.Empty<byte>();
        string? expectedSha = job.ImageSha256;

        Exception? lastErr = null;
        for (int attempt = 1; attempt <= 3; attempt++)
        {
            try
            {
                using var req = new HttpRequestMessage(HttpMethod.Get, url);
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
                using var res = await _http.SendAsync(req, ct);
                res.EnsureSuccessStatusCode();
                bytes = await res.Content.ReadAsByteArrayAsync(ct);
                if (string.IsNullOrWhiteSpace(expectedSha) && res.Headers.TryGetValues("X-Image-SHA256", out var vals))
                {
                    expectedSha = vals.FirstOrDefault();
                }
                lastErr = null;
                break;
            }
            catch (OperationCanceledException) { throw; }
            catch (Exception ex) when (attempt < 3)
            {
                lastErr = ex;
                await Task.Delay(attempt * 500, ct);
            }
        }
        if (lastErr is not null) throw lastErr;

        if (!string.IsNullOrWhiteSpace(expectedSha))
        {
            var actualSha = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
            if (!string.Equals(actualSha, expectedSha, StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidDataException("다운로드한 이미지의 무결성(SHA-256) 검증에 실패했습니다.");
            }
        }

        var tempDir = Path.Combine(AgentConfig.AppDataDir, "temp");
        Directory.CreateDirectory(tempDir);
        var path = Path.Combine(tempDir, $"job_{job.JobId}_{Guid.NewGuid():N}.jpg");
        await File.WriteAllBytesAsync(path, bytes, ct);
        return path;
    }

    public async Task ReportJobAsync(AgentConfig cfg, int jobId, string status, string? errorMessage, List<object> units, CancellationToken ct)
    {
        var token = cfg.GetToken();
        for (int attempt = 1; attempt <= 3; attempt++)
        {
            try
            {
                using var req = new HttpRequestMessage(HttpMethod.Post, $"{cfg.ServerUrl.TrimEnd('/')}/api/agent/jobs/{jobId}/report");
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
                req.Content = JsonContent.Create(new
                {
                    status,
                    error_message = errorMessage,
                    units,
                });
                using var res = await _http.SendAsync(req, ct);
                res.EnsureSuccessStatusCode();
                return;
            }
            catch (OperationCanceledException) { throw; }
            catch when (attempt < 3)
            {
                await Task.Delay(attempt * 600, ct);
            }
        }
    }

    public void Dispose() => _http.Dispose();
}
