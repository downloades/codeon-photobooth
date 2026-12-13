using System.Collections.Concurrent;
using System.Text.Json;

namespace CodeonPrintAgent;

public sealed class AgentLogger
{
    private readonly object _lock = new();
    private readonly string _logDir;

    public event Action<string>? OnLogLine;

    public AgentLogger()
    {
        _logDir = Path.Combine(AgentConfig.AppDataDir, "logs");
        Directory.CreateDirectory(_logDir);
        CleanupOldLogs();
    }

    public void Log(string level, string message)
    {
        var line = $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss}] [{level}] {message}";
        lock (_lock)
        {
            var path = Path.Combine(_logDir, $"agent_{DateTime.Now:yyyyMMdd}.log");
            File.AppendAllText(path, line + Environment.NewLine);
        }
        OnLogLine?.Invoke(line);
    }

    public void Info(string msg) => Log("INFO", msg);
    public void Warn(string msg) => Log("WARN", msg);
    public void Error(string msg) => Log("ERROR", msg);

    public string LogDirectory => _logDir;

    private void CleanupOldLogs()
    {
        try
        {
            var cutoff = DateTime.Now.AddDays(-14);
            foreach (var f in Directory.GetFiles(_logDir, "agent_*.log"))
            {
                if (File.GetLastWriteTime(f) < cutoff) File.Delete(f);
            }
        }
        catch { }
    }
}

public sealed class ProcessedUnitStore
{
    private readonly string _path;
    private readonly ConcurrentDictionary<string, string> _units = new();
    private readonly object _saveLock = new();

    public ProcessedUnitStore()
    {
        _path = Path.Combine(AgentConfig.AppDataDir, "processed_units.json");
        Load();
    }

    private void Load()
    {
        try
        {
            if (!File.Exists(_path)) return;
            var dict = JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(_path));
            if (dict is null) return;
            foreach (var kv in dict) _units[kv.Key] = kv.Value;
        }
        catch { }
    }

    public bool HasSentToSpooler(string unitUid) => _units.ContainsKey(unitUid);

    public void Mark(string unitUid, string status)
    {
        _units[unitUid] = status;
        lock (_saveLock)
        {
            try
            {
                File.WriteAllText(_path, JsonSerializer.Serialize(_units));
            }
            catch { }
        }
    }
}
