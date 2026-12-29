using System.Drawing;
using System.Drawing.Printing;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32;

namespace CodeonPrintAgent;

public sealed record PrinterHealth(string PrinterStatus, string PaperStatus, string InkStatus, string? ErrorMessage);

public static class PrinterService
{
    public static string? GetPrinterUuid(string printerName)
    {
        if (string.IsNullOrWhiteSpace(printerName)) return null;
        try
        {
            using var dsKey = Registry.LocalMachine.OpenSubKey($@"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Print\Printers\{printerName}\DsSpooler");
            var objGuid = dsKey?.GetValue("objectGUID")?.ToString();
            if (!string.IsNullOrWhiteSpace(objGuid) && Guid.TryParse(objGuid, out var parsed))
            {
                return parsed.ToString("D");
            }

            using var printerKey = Registry.LocalMachine.OpenSubKey($@"SYSTEM\CurrentControlSet\Control\Print\Printers\{printerName}");
            var port = printerKey?.GetValue("Port")?.ToString() ?? "";
            using var cryptoKey = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Cryptography");
            var machineGuid = cryptoKey?.GetValue("MachineGuid")?.ToString() ?? Environment.MachineName;

            var seed = $"{machineGuid}|{printerName}|{port}";
            var hash = SHA256.HashData(Encoding.UTF8.GetBytes(seed));
            return new Guid(hash.Take(16).ToArray()).ToString("D");
        }
        catch
        {
            return null;
        }
    }

    public static List<string> GetInstalledPrinters()
    {
        var list = new List<string>();
        foreach (string p in PrinterSettings.InstalledPrinters)
        {
            list.Add(p);
        }
        return list;
    }

    public static PrinterHealth CheckPrinterHealth(string printerName)
    {
        if (string.IsNullOrWhiteSpace(printerName))
        {
            return new PrinterHealth("disconnected", "unknown", "unknown", "프린터가 선택되지 않았습니다.");
        }

        var installed = GetInstalledPrinters();
        if (!installed.Contains(printerName, StringComparer.OrdinalIgnoreCase))
        {
            return new PrinterHealth("disconnected", "unknown", "unknown", $"선택한 프린터({printerName})를 찾을 수 없습니다.");
        }

        try
        {
            if (!TryGetPrinterState(printerName, out uint status, out uint attributes, out string? winErr))
            {
                return new PrinterHealth("unknown", "unknown", "unknown", $"프린터 상태 조회 실패: {winErr}");
            }

            const uint PRINTER_ATTRIBUTE_WORK_OFFLINE = 0x00000400;
            const uint PRINTER_STATUS_PAUSED = 0x00000001;
            const uint PRINTER_STATUS_ERROR = 0x00000002;
            const uint PRINTER_STATUS_PAPER_JAM = 0x00000008;
            const uint PRINTER_STATUS_PAPER_OUT = 0x00000010;
            const uint PRINTER_STATUS_PAPER_PROBLEM = 0x00000040;
            const uint PRINTER_STATUS_OFFLINE = 0x00000080;
            const uint PRINTER_STATUS_PRINTING = 0x00000400;
            const uint PRINTER_STATUS_TONER_LOW = 0x00020000;
            const uint PRINTER_STATUS_NO_TONER = 0x00040000;
            const uint PRINTER_STATUS_USER_INTERVENTION = 0x00100000;
            const uint PRINTER_STATUS_DOOR_OPEN = 0x00400000;

            if ((attributes & PRINTER_ATTRIBUTE_WORK_OFFLINE) != 0 || (status & PRINTER_STATUS_OFFLINE) != 0)
                return new PrinterHealth("offline", "unknown", "unknown", "프린터가 오프라인 상태입니다.");
            if ((status & PRINTER_STATUS_PAPER_OUT) != 0)
                return new PrinterHealth("error", "empty", "unknown", "용지가 부족합니다.");
            if ((status & (PRINTER_STATUS_PAPER_JAM | PRINTER_STATUS_PAPER_PROBLEM)) != 0)
                return new PrinterHealth("error", "jam", "unknown", "용지 걸림 또는 용지 오류입니다.");
            if ((status & PRINTER_STATUS_NO_TONER) != 0)
                return new PrinterHealth("error", "ok", "empty", "잉크/리본이 소진되었습니다.");
            if ((status & PRINTER_STATUS_TONER_LOW) != 0)
                return new PrinterHealth("connected", "ok", "low", "잉크/리본 부족 경고");
            if ((status & (PRINTER_STATUS_ERROR | PRINTER_STATUS_DOOR_OPEN | PRINTER_STATUS_USER_INTERVENTION)) != 0)
                return new PrinterHealth("error", "unknown", "unknown", "프린터 오류 상태입니다.");
            if ((status & PRINTER_STATUS_PAUSED) != 0)
                return new PrinterHealth("paused", "unknown", "unknown", "프린터가 일시정지 상태입니다.");
            if ((status & PRINTER_STATUS_PRINTING) != 0)
                return new PrinterHealth("printing", "ok", "ok", null);

            return new PrinterHealth("connected", "ok", "ok", null);
        }
        catch (Exception ex)
        {
            return new PrinterHealth("unknown", "unknown", "unknown", $"프린터 상태 조회 실패: {ex.Message}");
        }
    }

    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool OpenPrinter(string pPrinterName, out IntPtr phPrinter, IntPtr pDefault);

    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool ClosePrinter(IntPtr hPrinter);

    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool GetPrinter(IntPtr hPrinter, int level, IntPtr pPrinter, int cbBuf, out int pcbNeeded);

    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool EnumJobs(
        IntPtr hPrinter,
        uint FirstJob,
        uint NoJobs,
        uint Level,
        IntPtr pJob,
        uint cbBuf,
        out uint pcbNeeded,
        out uint pcReturned);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct JOB_INFO_1
    {
        public uint JobId;
        public IntPtr pPrinterName;
        public IntPtr pMachineName;
        public IntPtr pUserName;
        public IntPtr pDocument;
        public IntPtr pDatatype;
        public IntPtr pStatus;
        public uint Status;
        public uint Priority;
        public uint Position;
        public uint TotalPages;
        public uint PagesPrinted;
        public ushort wYear;
        public ushort wMonth;
        public ushort wDayOfWeek;
        public ushort wDay;
        public ushort wHour;
        public ushort wMinute;
        public ushort wSecond;
        public ushort wMilliseconds;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PRINTER_INFO_2_RAW
    {
        public IntPtr pServerName;
        public IntPtr pPrinterName;
        public IntPtr pShareName;
        public IntPtr pPortName;
        public IntPtr pDriverName;
        public IntPtr pComment;
        public IntPtr pLocation;
        public IntPtr pDevMode;
        public IntPtr pSepFile;
        public IntPtr pPrintProcessor;
        public IntPtr pDatatype;
        public IntPtr pParameters;
        public IntPtr pSecurityDescriptor;
        public uint Attributes;
        public uint Priority;
        public uint DefaultPriority;
        public uint StartTime;
        public uint UntilTime;
        public uint Status;
        public uint cJobs;
        public uint AveragePPM;
    }

    private static bool TryGetPrinterState(string printerName, out uint status, out uint attributes, out string? error)
    {
        status = 0;
        attributes = 0;
        error = null;
        if (!OpenPrinter(printerName, out IntPtr hPrinter, IntPtr.Zero))
        {
            error = $"OpenPrinter 실패 (Win32 {Marshal.GetLastWin32Error()})";
            return false;
        }
        IntPtr buffer = IntPtr.Zero;
        try
        {
            GetPrinter(hPrinter, 2, IntPtr.Zero, 0, out int needed);
            if (needed <= 0)
            {
                error = $"GetPrinter 크기 조회 실패 (Win32 {Marshal.GetLastWin32Error()})";
                return false;
            }
            buffer = Marshal.AllocHGlobal(needed);
            if (!GetPrinter(hPrinter, 2, buffer, needed, out _))
            {
                error = $"GetPrinter 실패 (Win32 {Marshal.GetLastWin32Error()})";
                return false;
            }
            var info = Marshal.PtrToStructure<PRINTER_INFO_2_RAW>(buffer);
            status = info.Status;
            attributes = info.Attributes;
            return true;
        }
        finally
        {
            if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
            ClosePrinter(hPrinter);
        }
    }

    public static void PrintSingleCopy(string printerName, string imagePath, AgentConfig cfg, string jobLabel)
    {
        using var img = Image.FromFile(imagePath);
        using var doc = new PrintDocument();
        doc.DocumentName = jobLabel;
        doc.PrinterSettings.PrinterName = printerName;
        doc.PrinterSettings.Copies = 1;
        doc.PrintController = new StandardPrintController(); // Silent, no dialog
        doc.DefaultPageSettings.Landscape = cfg.Landscape;

        // Try matching configured paper size (e.g. Postcard / 100x148mm for CP1500)
        if (!string.IsNullOrWhiteSpace(cfg.PaperSizeName))
        {
            foreach (PaperSize ps in doc.PrinterSettings.PaperSizes)
            {
                if (ps.PaperName.Contains(cfg.PaperSizeName, StringComparison.OrdinalIgnoreCase))
                {
                    doc.DefaultPageSettings.PaperSize = ps;
                    break;
                }
            }
        }

        doc.DefaultPageSettings.Margins = new Margins(0, 0, 0, 0);

        doc.PrintPage += (_, e) =>
        {
            if (e.Graphics is null) return;
            var page = e.PageBounds;
            var clip = e.Graphics.VisibleClipBounds;

            // When BorderlessMode is enabled, print full-bleed to PageBounds compensating HardMarginX/Y.
            // When disabled, fit safely inside driver's VisibleClipBounds so edges are never clipped.
            float targetX, targetY, targetW, targetH;
            if (cfg.BorderlessMode)
            {
                targetX = -e.PageSettings.HardMarginX;
                targetY = -e.PageSettings.HardMarginY;
                targetW = page.Width;
                targetH = page.Height;
            }
            else
            {
                targetX = clip.Width > 0 ? clip.Left : 0f;
                targetY = clip.Height > 0 ? clip.Top : 0f;
                targetW = clip.Width > 0 ? Math.Min(page.Width, clip.Width) : page.Width;
                targetH = clip.Height > 0 ? Math.Min(page.Height, clip.Height) : page.Height;
            }

            // Convert mm offset to 1/100 inch (GraphicsUnit.Display)
            float offsetX = cfg.OffsetXMm * 100f / 25.4f;
            float offsetY = cfg.OffsetYMm * 100f / 25.4f;

            float ratioImg = (float)img.Width / img.Height;
            float ratioPage = targetW / targetH;
            float drawW, drawH;
            if (ratioImg > ratioPage)
            {
                drawW = targetW;
                drawH = drawW / ratioImg;
            }
            else
            {
                drawH = targetH;
                drawW = drawH * ratioImg;
            }
            float x = targetX + (targetW - drawW) / 2f + offsetX;
            float y = targetY + (targetH - drawH) / 2f + offsetY;
            e.Graphics.DrawImage(img, x, y, drawW, drawH);
            e.HasMorePages = false;
        };

        doc.Print();
    }

    /// <summary>
    /// Wait until the spooled print job leaves the Windows print queue and the printer is no longer actively printing.
    /// Returns (ok, errorMessage).
    /// </summary>
    public static async Task<(bool Ok, string? ErrorMessage)> WaitForJobCompletionAsync(
        string printerName,
        string jobLabel,
        CancellationToken ct,
        int timeoutSeconds = 180,
        int refillWaitTimeoutSeconds = 1800,
        Action<string>? onWaitingNotice = null)
    {
        const uint JOB_STATUS_PAUSED = 0x00000001;
        const uint JOB_STATUS_ERROR = 0x00000002;
        const uint JOB_STATUS_DELETING = 0x00000004;
        const uint JOB_STATUS_OFFLINE = 0x00000020;
        const uint JOB_STATUS_PAPEROUT = 0x00000040;
        const uint JOB_STATUS_DELETED = 0x00000100;
        const uint JOB_STATUS_BLOCKED_DEVQ = 0x00000200;
        const uint JOB_STATUS_USER_INTERVENTION = 0x00000400;

        var start = DateTime.UtcNow;
        var activeElapsedSeconds = 0.0;
        var waitingElapsedSeconds = 0.0;
        var lastTick = start;
        bool everSawJob = false;
        bool sawErrorOrPaperOut = false;
        bool sawDeleted = false;
        int consecutiveQueryFailures = 0;
        string? lastNotice = null;

        while (!ct.IsCancellationRequested)
        {
            var now = DateTime.UtcNow;
            var dt = (now - lastTick).TotalSeconds;
            lastTick = now;
            var totalElapsed = (now - start).TotalSeconds;

            var health = CheckPrinterHealth(printerName);
            var (queryOk, foundJob, jobStatus, totalJobs) = InspectSpoolerJob(printerName, jobLabel);

            if (!queryOk)
            {
                consecutiveQueryFailures++;
                if (consecutiveQueryFailures >= 20)
                {
                    return (false, "프린터 스풀러 상태를 확인할 수 없습니다.");
                }
                await Task.Delay(500, ct);
                continue;
            }
            consecutiveQueryFailures = 0;

            bool healthBlocked = health.PrinterStatus is "disconnected" or "offline" or "error" || health.PaperStatus == "empty";
            bool jobBlocked = foundJob && (jobStatus & (JOB_STATUS_ERROR | JOB_STATUS_PAPEROUT | JOB_STATUS_OFFLINE | JOB_STATUS_BLOCKED_DEVQ | JOB_STATUS_USER_INTERVENTION | JOB_STATUS_PAUSED)) != 0;

            if (foundJob)
            {
                everSawJob = true;
                if ((jobStatus & (JOB_STATUS_DELETING | JOB_STATUS_DELETED)) != 0)
                {
                    sawDeleted = true;
                }
            }

            if (jobBlocked || (healthBlocked && (foundJob || everSawJob)))
            {
                sawErrorOrPaperOut = true;
                waitingElapsedSeconds += dt;
                if (waitingElapsedSeconds > refillWaitTimeoutSeconds)
                {
                    return (false, $"용지·카트리지 보충 대기 시간 초과 ({refillWaitTimeoutSeconds / 60}분): 프린터 상태를 확인해주세요.");
                }

                string notice = (foundJob && (jobStatus & JOB_STATUS_PAPEROUT) != 0) || health.PaperStatus == "empty"
                    ? "용지 부족: 용지 보충 후 자동 이어서 인화 대기 중..."
                    : (foundJob && (jobStatus & JOB_STATUS_PAUSED) != 0)
                    ? "프린터 일시정지 해제 대기 중..."
                    : "용지·카트리지 또는 프린터 복구 대기 중...";

                if (notice != lastNotice)
                {
                    lastNotice = notice;
                    onWaitingNotice?.Invoke(notice);
                }

                await Task.Delay(1000, ct);
                continue;
            }

            activeElapsedSeconds += dt;
            if (activeElapsedSeconds > timeoutSeconds)
            {
                return (false, $"인화 대기 시간 초과 ({timeoutSeconds}초): 프린터 상태를 확인해주세요.");
            }

            if (!foundJob)
            {
                if (sawDeleted)
                {
                    return (false, "프린터 대기열에서 작업이 취소되었습니다.");
                }

                // Do not treat missing job as completed while printer is still in error/offline state
                if (healthBlocked)
                {
                    return (false, health.ErrorMessage ?? "인화 중 프린터 오류가 발생했습니다.");
                }

                bool printerBusy = health.PrinterStatus == "printing" || totalJobs > 0;
                if (!printerBusy && (everSawJob || totalElapsed >= 3.0))
                {
                    if (sawErrorOrPaperOut && health.PrinterStatus != "connected")
                    {
                        return (false, health.ErrorMessage ?? "프린터 상태 확인 필요");
                    }
                    return (true, null);
                }
            }

            await Task.Delay(500, ct);
        }

        ct.ThrowIfCancellationRequested();
        return (false, "취소됨");
    }

    private static (bool QueryOk, bool FoundJob, uint JobStatus, int TotalJobs) InspectSpoolerJob(string printerName, string jobLabel)
    {
        if (!OpenPrinter(printerName, out IntPtr hPrinter, IntPtr.Zero))
        {
            return (false, false, 0, 0);
        }
        IntPtr buffer = IntPtr.Zero;
        try
        {
            EnumJobs(hPrinter, 0, 100, 1, IntPtr.Zero, 0, out uint needed, out _);
            if (needed == 0)
            {
                return (true, false, 0, 0);
            }
            buffer = Marshal.AllocHGlobal((int)needed);
            if (!EnumJobs(hPrinter, 0, 100, 1, buffer, needed, out _, out uint returned))
            {
                return (false, false, 0, 0);
            }

            int structSize = Marshal.SizeOf<JOB_INFO_1>();
            for (int i = 0; i < returned; i++)
            {
                IntPtr itemPtr = IntPtr.Add(buffer, i * structSize);
                var info = Marshal.PtrToStructure<JOB_INFO_1>(itemPtr);
                string? docName = info.pDocument != IntPtr.Zero ? Marshal.PtrToStringUni(info.pDocument) : null;
                if (string.Equals(docName, jobLabel, StringComparison.OrdinalIgnoreCase))
                {
                    return (true, true, info.Status, (int)returned);
                }
            }
            return (true, false, 0, (int)returned);
        }
        catch
        {
            return (false, false, 0, 0);
        }
        finally
        {
            if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
            ClosePrinter(hPrinter);
        }
    }
}
