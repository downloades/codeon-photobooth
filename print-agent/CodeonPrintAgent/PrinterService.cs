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
            float availX = clip.Width > 0 ? clip.Left : 0f;
            float availY = clip.Height > 0 ? clip.Top : 0f;
            float availW = clip.Width > 0 ? Math.Min(page.Width, clip.Width) : page.Width;
            float availH = clip.Height > 0 ? Math.Min(page.Height, clip.Height) : page.Height;

            // Convert mm offset to 1/100 inch (GraphicsUnit.Display)
            float offsetX = cfg.OffsetXMm * 100f / 25.4f;
            float offsetY = cfg.OffsetYMm * 100f / 25.4f;

            // Fit image preserving aspect ratio within printable area without clipping
            float ratioImg = (float)img.Width / img.Height;
            float ratioPage = availW / availH;
            float drawW, drawH;
            if (ratioImg > ratioPage)
            {
                drawW = availW;
                drawH = drawW / ratioImg;
            }
            else
            {
                drawH = availH;
                drawW = drawH * ratioImg;
            }
            float x = availX + (availW - drawW) / 2f + offsetX;
            float y = availY + (availH - drawH) / 2f + offsetY;
            e.Graphics.DrawImage(img, x, y, drawW, drawH);
            e.HasMorePages = false;
        };

        doc.Print();
    }
}
