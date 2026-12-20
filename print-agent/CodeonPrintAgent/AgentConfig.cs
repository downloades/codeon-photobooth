using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Win32;

namespace CodeonPrintAgent;

public sealed class AgentConfig
{
    public string ServerUrl { get; set; } = "https://photo.cdoeroom.cloud";
    public string DeviceName { get; set; } = Environment.MachineName;
    public string EncryptedTokenBase64 { get; set; } = "";
    public string SelectedPrinter { get; set; } = "";
    public string PaperSizeName { get; set; } = "Postcard";
    public bool Landscape { get; set; } = false;
    public bool BorderlessMode { get; set; } = true;
    public float OffsetXMm { get; set; } = 0f;
    public float OffsetYMm { get; set; } = 0f;
    public bool AutoPrintEnabled { get; set; } = true;
    public bool AutoStartWindows { get; set; } = false;

    public static string AppDataDir =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CodeonPrintAgent");

    private static string ConfigPath => Path.Combine(AppDataDir, "config.json");

    public void SetToken(string rawToken)
    {
        if (string.IsNullOrWhiteSpace(rawToken))
        {
            EncryptedTokenBase64 = "";
            return;
        }
        byte[] bytes = Encoding.UTF8.GetBytes(rawToken.Trim());
        byte[] protectedBytes = ProtectedData.Protect(bytes, null, DataProtectionScope.CurrentUser);
        EncryptedTokenBase64 = Convert.ToBase64String(protectedBytes);
    }

    public string GetToken()
    {
        if (string.IsNullOrWhiteSpace(EncryptedTokenBase64)) return "";
        try
        {
            byte[] protectedBytes = Convert.FromBase64String(EncryptedTokenBase64);
            byte[] bytes = ProtectedData.Unprotect(protectedBytes, null, DataProtectionScope.CurrentUser);
            return Encoding.UTF8.GetString(bytes);
        }
        catch
        {
            return "";
        }
    }

    public static AgentConfig Load()
    {
        Directory.CreateDirectory(AppDataDir);
        if (!File.Exists(ConfigPath)) return new AgentConfig();
        try
        {
            var json = File.ReadAllText(ConfigPath);
            return JsonSerializer.Deserialize<AgentConfig>(json) ?? new AgentConfig();
        }
        catch
        {
            return new AgentConfig();
        }
    }

    public void Save()
    {
        Directory.CreateDirectory(AppDataDir);
        var json = JsonSerializer.Serialize(this, new JsonSerializerOptions { WriteIndented = true });
        File.WriteAllText(ConfigPath, json);
        ApplyAutoStart(AutoStartWindows);
    }

    public static void ApplyAutoStart(bool enable)
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", writable: true);
            if (key is null) return;
            const string appName = "CodeonPrintAgent";
            if (enable)
            {
                var exePath = Environment.ProcessPath ?? System.Windows.Forms.Application.ExecutablePath;
                key.SetValue(appName, $"\"{exePath}\" --minimized");
            }
            else
            {
                key.DeleteValue(appName, throwOnMissingValue: false);
            }
        }
        catch
        {
            // Ignore registry errors if restricted by policy
        }
    }
}
