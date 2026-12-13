namespace CodeonPrintAgent;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        using var mutex = new Mutex(true, "CodeonPhotoboothPrintAgentSingleton", out bool createdNew);
        if (!createdNew)
        {
            MessageBox.Show("CODEON Print Agent가 이미 실행 중입니다.", "CODEON Print Agent", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }

        ApplicationConfiguration.Initialize();
        bool startMinimized = args.Contains("--minimized", StringComparer.OrdinalIgnoreCase);
        Application.Run(new MainForm(startMinimized));
    }
}
