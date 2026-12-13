using System.Drawing;
using System.Drawing.Printing;
using System.Printing;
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
            using var server = new LocalPrintServer();
            using var queue = server.GetPrintQueue(printerName);
            queue.Refresh();

            if (queue.IsOffline) return new PrinterHealth("offline", "unknown", "unknown", "프린터가 오프라인 상태입니다.");
            if (queue.IsOutOfPaper) return new PrinterHealth("error", "empty", "unknown", "용지가 부족합니다.");
            if (queue.IsPaperJammed || queue.HasPaperProblem) return new PrinterHealth("error", "jam", "unknown", "용지 걸림 또는 용지 오류입니다.");
            if (queue.IsTonerLow) return new PrinterHealth("connected", "ok", "low", "잉크/리본 부족 경고");
            if (queue.IsInError) return new PrinterHealth("error", "unknown", "unknown", "프린터 오류 상태입니다.");
            if (queue.IsPaused) return new PrinterHealth("paused", "unknown", "unknown", "프린터가 일시정지 상태입니다.");
            if (queue.IsPrinting) return new PrinterHealth("printing", "ok", "ok", null);

            return new PrinterHealth("connected", "ok", "ok", null);
        }
        catch (Exception ex)
        {
            return new PrinterHealth("unknown", "unknown", "unknown", $"프린터 상태 조회 실패: {ex.Message}");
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
            var bounds = e.PageBounds;
            // Convert mm offset to 1/100 inch (GraphicsUnit.Display)
            float offsetX = cfg.OffsetXMm * 100f / 25.4f;
            float offsetY = cfg.OffsetYMm * 100f / 25.4f;

            // Fit image preserving aspect ratio without stretching
            float ratioImg = (float)img.Width / img.Height;
            float ratioPage = (float)bounds.Width / bounds.Height;
            float drawW, drawH;
            if (ratioImg > ratioPage)
            {
                drawW = bounds.Width;
                drawH = drawW / ratioImg;
            }
            else
            {
                drawH = bounds.Height;
                drawW = drawH * ratioImg;
            }
            float x = (bounds.Width - drawW) / 2f + offsetX;
            float y = (bounds.Height - drawH) / 2f + offsetY;
            e.Graphics.DrawImage(img, x, y, drawW, drawH);
            e.HasMorePages = false;
        };

        doc.Print();
    }
}
