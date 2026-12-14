using System.Diagnostics;
using System.Drawing;

namespace CodeonPrintAgent;

public sealed class MainForm : Form
{
    private AgentConfig _cfg;
    private readonly AgentLogger _logger = new();
    private readonly ProcessedUnitStore _unitStore = new();
    private readonly ApiClient _api = new();
    private readonly CancellationTokenSource _cts = new();

    private readonly NotifyIcon _tray;
    private readonly TextBox _txtServerUrl = new() { Dock = DockStyle.Fill };
    private readonly TextBox _txtToken = new() { Dock = DockStyle.Fill, UseSystemPasswordChar = true };
    private readonly ComboBox _cmbPrinter = new() { Dock = DockStyle.Fill, DropDownStyle = ComboBoxStyle.DropDownList };
    private readonly TextBox _txtPaperSize = new() { Dock = DockStyle.Fill };
    private readonly NumericUpDown _numOffsetX = new() { Minimum = -30, Maximum = 30, DecimalPlaces = 1, Increment = 0.5M, Width = 80 };
    private readonly NumericUpDown _numOffsetY = new() { Minimum = -30, Maximum = 30, DecimalPlaces = 1, Increment = 0.5M, Width = 80 };
    private readonly CheckBox _chkAutoPrint = new() { Text = "자동 인화 활성화", AutoSize = true };
    private readonly CheckBox _chkAutoStart = new() { Text = "Windows 시작 시 자동 실행", AutoSize = true };
    private readonly Label _lblConnStatus = new() { Text = "서버: 대기 중", AutoSize = true, Font = new Font("Segoe UI", 9, FontStyle.Bold) };
    private readonly Label _lblPrinterStatus = new() { Text = "프린터: 확인 중", AutoSize = true };
    private readonly Button _btnPause = new() { Text = "일시정지", Width = 100 };
    private readonly TextBox _txtLogs = new() { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, Dock = DockStyle.Fill, Font = new Font("Consolas", 8.5f) };

    private bool _pausedLocal;
    private bool _exiting;
    private DateTime _lastHeartbeatLogUtc = DateTime.MinValue;
    private bool? _lastHeartbeatOk;

    public MainForm(bool startMinimized)
    {
        _cfg = AgentConfig.Load();

        Text = "CODEON Print Agent v1.0.0";
        Width = 680;
        Height = 560;
        StartPosition = FormStartPosition.CenterScreen;

        // Tray icon
        var menu = new ContextMenuStrip();
        menu.Items.Add("설정 창 열기", null, (_, _) => ShowMainWindow());
        menu.Items.Add("인화 일시정지/재개", null, (_, _) => ToggleLocalPause());
        menu.Items.Add("로그 폴더 열기", null, (_, _) => Process.Start("explorer.exe", _logger.LogDirectory));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("종료", null, (_, _) => ExitApplication());

        _tray = new NotifyIcon
        {
            Icon = SystemIcons.Application,
            Text = "CODEON Print Agent",
            ContextMenuStrip = menu,
            Visible = true,
        };
        _tray.DoubleClick += (_, _) => ShowMainWindow();

        BuildUi();
        LoadConfigToUi();

        _logger.OnLogLine += AppendUiLog;

        FormClosing += (_, e) =>
        {
            if (!_exiting && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                Hide();
                _tray.ShowBalloonTip(1500, "CODEON Print Agent", "트레이에서 계속 실행 중입니다.", ToolTipIcon.Info);
            }
        };

        if (startMinimized)
        {
            WindowState = FormWindowState.Minimized;
            ShowInTaskbar = false;
        }

        _logger.Info("CODEON Print Agent 시작");
        Shown += async (_, _) =>
        {
            var printers = await Task.Run(PrinterService.GetInstalledPrinters);
            PopulatePrinters(printers);
            _ = RunHeartbeatLoopAsync(_cts.Token);
            _ = RunPollLoopAsync(_cts.Token);
        };
    }

    private void BuildUi()
    {
        var root = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(14), RowCount = 3, ColumnCount = 1 };
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));

        // Status bar
        var statusPanel = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, Padding = new Padding(0, 0, 0, 8) };
        statusPanel.Controls.Add(_lblConnStatus);
        statusPanel.Controls.Add(new Label { Text = "  |  ", AutoSize = true });
        statusPanel.Controls.Add(_lblPrinterStatus);
        root.Controls.Add(statusPanel, 0, 0);

        // Settings form
        var grid = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 2 };
        grid.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 140));
        grid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

        void AddRow(string label, Control ctrl)
        {
            int r = grid.RowCount++;
            grid.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            grid.Controls.Add(new Label { Text = label, AutoSize = true, Anchor = AnchorStyles.Left, Padding = new Padding(0, 6, 0, 6) }, 0, r);
            ctrl.Margin = new Padding(0, 3, 0, 3);
            grid.Controls.Add(ctrl, 1, r);
        }

        AddRow("서버 주소 (HTTPS)", _txtServerUrl);
        AddRow("에이전트 인증 토큰", _txtToken);

        var printerRow = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true };
        _cmbPrinter.Width = 340;
        var btnRefreshPrinters = new Button { Text = "새로고침", Width = 80 };
        btnRefreshPrinters.Click += (_, _) => RefreshPrinters();
        printerRow.Controls.Add(_cmbPrinter);
        printerRow.Controls.Add(btnRefreshPrinters);
        AddRow("Canon CP1500 프린터", printerRow);

        AddRow("용지 설정 (예: Postcard)", _txtPaperSize);

        var offsetRow = new FlowLayoutPanel { AutoSize = true };
        offsetRow.Controls.Add(new Label { Text = "X(mm):", AutoSize = true, Padding = new Padding(0, 5, 0, 0) });
        offsetRow.Controls.Add(_numOffsetX);
        offsetRow.Controls.Add(new Label { Text = "Y(mm):", AutoSize = true, Padding = new Padding(8, 5, 0, 0) });
        offsetRow.Controls.Add(_numOffsetY);
        AddRow("인화 위치 보정", offsetRow);

        var checkRow = new FlowLayoutPanel { AutoSize = true };
        checkRow.Controls.Add(_chkAutoPrint);
        checkRow.Controls.Add(_chkAutoStart);
        AddRow("자동화 옵션", checkRow);

        var btnRow = new FlowLayoutPanel { AutoSize = true, Padding = new Padding(0, 6, 0, 6) };
        var btnSave = new Button { Text = "설정 저장", Width = 100 };
        btnSave.Click += (_, _) => SaveUiToConfig();
        var btnTestPrint = new Button { Text = "로컬 테스트 인화", Width = 120 };
        btnTestPrint.Click += (_, _) => RunLocalTestPrint();
        var btnManualPrint = new Button { Text = "수동 인화(파일)", Width = 110 };
        btnManualPrint.Click += (_, _) => RunManualFilePrint();
        _btnPause.Click += (_, _) => ToggleLocalPause();
        var btnExit = new Button { Text = "완전 종료", Width = 85 };
        btnExit.Click += (_, _) => ExitApplication();

        btnRow.Controls.AddRange(new Control[] { btnSave, _btnPause, btnTestPrint, btnManualPrint, btnExit });
        AddRow("제어", btnRow);

        root.Controls.Add(grid, 0, 1);
        root.Controls.Add(_txtLogs, 0, 2);
        Controls.Add(root);
    }

    private void RefreshPrinters()
    {
        PopulatePrinters(PrinterService.GetInstalledPrinters());
    }

    private void PopulatePrinters(List<string> printers)
    {
        var cur = _cmbPrinter.SelectedItem?.ToString() ?? _cfg.SelectedPrinter;
        _cmbPrinter.Items.Clear();
        foreach (var p in printers)
        {
            _cmbPrinter.Items.Add(p);
        }
        if (!string.IsNullOrEmpty(cur) && _cmbPrinter.Items.Contains(cur))
        {
            _cmbPrinter.SelectedItem = cur;
        }
        else
        {
            // Auto-highlight Canon SELPHY CP1500 if installed
            var cp = _cmbPrinter.Items.Cast<string>().FirstOrDefault(x => x.Contains("CP1500", StringComparison.OrdinalIgnoreCase) || x.Contains("SELPHY", StringComparison.OrdinalIgnoreCase));
            if (cp != null) _cmbPrinter.SelectedItem = cp;
        }
    }

    private void LoadConfigToUi()
    {
        _txtServerUrl.Text = _cfg.ServerUrl;
        _txtToken.Text = _cfg.GetToken();
        _txtPaperSize.Text = _cfg.PaperSizeName;
        _numOffsetX.Value = (decimal)_cfg.OffsetXMm;
        _numOffsetY.Value = (decimal)_cfg.OffsetYMm;
        _chkAutoPrint.Checked = _cfg.AutoPrintEnabled;
        _chkAutoStart.Checked = _cfg.AutoStartWindows;
    }

    private void SaveUiToConfig()
    {
        _cfg.ServerUrl = _txtServerUrl.Text.Trim();
        _cfg.SetToken(_txtToken.Text);
        _cfg.SelectedPrinter = _cmbPrinter.SelectedItem?.ToString() ?? "";
        _cfg.PaperSizeName = _txtPaperSize.Text.Trim();
        _cfg.OffsetXMm = (float)_numOffsetX.Value;
        _cfg.OffsetYMm = (float)_numOffsetY.Value;
        _cfg.AutoPrintEnabled = _chkAutoPrint.Checked;
        _cfg.AutoStartWindows = _chkAutoStart.Checked;
        _cfg.Save();
        _logger.Info($"설정 저장됨 (프린터: {_cfg.SelectedPrinter})");
        _ = SendHeartbeatOnceAsync(_cts.Token);
        MessageBox.Show("설정이 저장되었습니다.", "CODEON Print Agent", MessageBoxButtons.OK, MessageBoxIcon.Information);
    }

    private void ToggleLocalPause()
    {
        _pausedLocal = !_pausedLocal;
        _btnPause.Text = _pausedLocal ? "인화 재개" : "일시정지";
        _logger.Warn(_pausedLocal ? "로컬 인화 일시정지됨" : "로컬 인화 재개됨");
    }

    private void RunManualFilePrint()
    {
        var printer = _cmbPrinter.SelectedItem?.ToString() ?? _cfg.SelectedPrinter;
        if (string.IsNullOrWhiteSpace(printer))
        {
            MessageBox.Show("먼저 프린터를 선택하세요.", "수동 인화", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }
        using var dlg = new OpenFileDialog
        {
            Title = "수동 인화할 사진(JPG/PNG) 선택",
            Filter = "이미지 파일 (*.jpg;*.jpeg;*.png)|*.jpg;*.jpeg;*.png",
        };
        if (dlg.ShowDialog() != DialogResult.OK) return;
        try
        {
            PrinterService.PrintSingleCopy(printer, dlg.FileName, _cfg, $"CODEON-MANUAL-{DateTime.Now:HHmmss}");
            _logger.Info($"수동 파일 인화 스풀러 전달 완료 ({Path.GetFileName(dlg.FileName)} -> {printer})");
            MessageBox.Show("선택한 사진을 프린터로 전송했습니다.", "수동 인화", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }
        catch (Exception ex)
        {
            _logger.Error($"수동 파일 인화 실패: {ex.Message}");
            MessageBox.Show($"수동 인화 실패: {ex.Message}", "오류", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private void RunLocalTestPrint()
    {
        var printer = _cmbPrinter.SelectedItem?.ToString() ?? _cfg.SelectedPrinter;
        if (string.IsNullOrWhiteSpace(printer))
        {
            MessageBox.Show("먼저 프린터를 선택하세요.", "테스트 인화", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }
        try
        {
            var tempFile = Path.Combine(AgentConfig.AppDataDir, "temp_local_test.jpg");
            Directory.CreateDirectory(AgentConfig.AppDataDir);
            using (var bmp = new Bitmap(1200, 1800))
            using (var g = Graphics.FromImage(bmp))
            {
                g.Clear(Color.White);
                using var borderPen = new Pen(Color.FromArgb(160, 160, 165), 3);
                borderPen.DashStyle = System.Drawing.Drawing2D.DashStyle.Dash;
                using var crossPen = new Pen(Color.FromArgb(60, 60, 65), 3);
                using var titleFont = new Font("Arial", 22, FontStyle.Bold);
                using var subFont = new Font("Arial", 16, FontStyle.Regular);
                using var numFont = new Font("Arial", 20, FontStyle.Bold);

                g.DrawString("CODEON FRONT ALIGNMENT TEST (4-UP)", titleFont, Brushes.Black, 60, 40);
                g.DrawString(DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"), subFont, Brushes.DarkBlue, 60, 80);

                // 2x2 front grid matching alignment test preview (#1 ~ #4)
                int marginX = 60;
                int marginTop = 130;
                int gap = 36;
                int cellW = (1200 - marginX * 2 - gap) / 2;
                int cellH = (1800 - marginTop - 60 - gap) / 2;

                for (int idx = 0; idx < 4; idx++)
                {
                    int col = idx % 2;
                    int row = idx / 2;
                    int x = marginX + col * (cellW + gap);
                    int y = marginTop + row * (cellH + gap);
                    g.DrawRectangle(borderPen, x, y, cellW, cellH);

                    int cx = x + cellW / 2;
                    int cy = y + cellH / 2;
                    g.DrawEllipse(crossPen, cx - 22, cy - 22, 44, 44);
                    g.DrawLine(crossPen, cx - 32, cy, cx + 32, cy);
                    g.DrawLine(crossPen, cx, cy - 32, cx, cy + 32);
                    g.DrawString($"#{idx + 1}", numFont, Brushes.DimGray, x + cellW - 55, y + cellH - 42);
                }

                bmp.Save(tempFile, System.Drawing.Imaging.ImageFormat.Jpeg);
            }
            PrinterService.PrintSingleCopy(printer, tempFile, _cfg, "CODEON-LOCAL-TEST");
            File.Delete(tempFile);
            _logger.Info($"로컬 테스트 인화 스풀러 전달 완료 ({printer})");
        }
        catch (Exception ex)
        {
            _logger.Error($"로컬 테스트 인화 실패: {ex.Message}");
            MessageBox.Show($"테스트 인화 실패: {ex.Message}", "오류", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private async Task<bool> SendHeartbeatOnceAsync(CancellationToken ct)
    {
        var health = await Task.Run(() => PrinterService.CheckPrinterHealth(_cfg.SelectedPrinter), ct);
        var printerLabel = _cfg.SelectedPrinter is { Length: > 0 } p ? p : "미선택";
        try
        {
            var res = await _api.SendHeartbeatAsync(_cfg, health, _pausedLocal, ct);
            if (res.Ok)
            {
                var nowStr = DateTime.Now.ToString("HH:mm:ss");
                UpdateStatusLabels($"정상 연결 ({nowStr})", true, health);
                var nowUtc = DateTime.UtcNow;
                var hbMsg = $"서버 통신 중 (Heartbeat {res.StatusCode}) · 프린터: {printerLabel} ({health.PrinterStatus}) · 대기열: {(res.QueuePaused ? "일시정지" : "대기 중")}";
                if (_lastHeartbeatOk != true || (nowUtc - _lastHeartbeatLogUtc).TotalSeconds >= 60)
                {
                    _logger.Info(hbMsg);
                    _lastHeartbeatLogUtc = nowUtc;
                }
                else
                {
                    AppendUiLog($"[{DateTime.Now:yyyy-MM-dd HH:mm:ss}] [INFO] {hbMsg}");
                }
                _lastHeartbeatOk = true;
            }
            else
            {
                UpdateStatusLabels("인증/연결 필요", false, health);
                _lastHeartbeatOk = false;
                if (res.StatusCode > 0)
                {
                    _logger.Warn($"서버 통신 실패 (HTTP {res.StatusCode}) · {res.Error ?? "인증 또는 서버 응답 오류"}");
                }
            }
            return true;
        }
        catch (OperationCanceledException)
        {
            return false;
        }
        catch (Exception ex)
        {
            UpdateStatusLabels("연결 끊김", false, health);
            _lastHeartbeatOk = false;
            _logger.Warn($"서버 연결 오류: {ex.Message}");
            return false;
        }
    }

    private async Task RunHeartbeatLoopAsync(CancellationToken ct)
    {
        int backoffMs = 1000;
        while (!ct.IsCancellationRequested)
        {
            bool reached = await SendHeartbeatOnceAsync(ct);
            backoffMs = reached ? 1000 : Math.Min(5000, backoffMs * 2);
            await Task.Delay(backoffMs, ct).ContinueWith(_ => { });
        }
    }

    private async Task RunPollLoopAsync(CancellationToken ct)
    {
        int backoffMs = 1000;
        while (!ct.IsCancellationRequested)
        {
            try
            {
                if (!_pausedLocal && _cfg.AutoPrintEnabled && !string.IsNullOrWhiteSpace(_cfg.GetToken()))
                {
                    var poll = await _api.PollJobAsync(_cfg, ct);
                    if (poll is not null)
                    {
                        var queueState = poll.QueuePaused ? "일시정지" : poll.PrinterBlocked ? "프린터 대기" : "대기 중";
                        var jobText = poll.Job is not null ? $"작업 #{poll.Job.JobId}" : "대기 작업 없음";
                        AppendUiLog($"[{DateTime.Now:yyyy-MM-dd HH:mm:ss}] [INFO] 서버 통신 중 (Poll 200) · {jobText} · 상태: {queueState}");
                        if (poll.Job is not null)
                        {
                            await ProcessJobAsync(poll.Job, ct);
                        }
                    }
                }
                backoffMs = 1000;
            }
            catch (OperationCanceledException) { break; }
            catch (Exception ex)
            {
                _logger.Warn($"작업 조회 오류: {ex.Message}");
                backoffMs = Math.Min(5000, backoffMs * 2);
            }
            await Task.Delay(backoffMs, ct).ContinueWith(_ => { });
        }
    }

    private async Task ProcessJobAsync(PolledJob job, CancellationToken ct)
    {
        _logger.Info($"작업 #{job.JobId} 수신 (대기번호: {job.DisplayQueueNo}, 매수: {job.CopiesRequested})");
        string? localImg = null;
        var unitReports = new List<object>();

        try
        {
            var health = PrinterService.CheckPrinterHealth(_cfg.SelectedPrinter);
            if (health.PrinterStatus is "disconnected" or "offline" or "error")
            {
                throw new InvalidOperationException(health.ErrorMessage ?? "프린터 연결 불가");
            }

            localImg = await _api.DownloadAndVerifyImageAsync(_cfg, job, ct);
            await _api.ReportJobAsync(_cfg, job.JobId, "printing", null, unitReports, ct);

            bool anyUncertain = false;
            bool anyFailed = false;
            foreach (var unit in job.Units)
            {
                if (_unitStore.HasSentToSpooler(unit.UnitUid))
                {
                    _logger.Warn($"중복 인화 방지: {unit.UnitUid}는 이미 스풀러에 전달됨 -> 확인 필요");
                    unitReports.Add(new { unit_uid = unit.UnitUid, status = "uncertain", paper_consumed = false, error_message = "로컬 이력에 이미 전송 기록 존재" });
                    anyUncertain = true;
                    continue;
                }

                try
                {
                    _unitStore.Mark(unit.UnitUid, "sent_to_spooler");
                    var imgPath = localImg;
                    var printerName = _cfg.SelectedPrinter;
                    var jobLabel = $"CODEON-{job.DisplayQueueNo}-{unit.UnitIndex}";
                    await Task.Run(() => PrinterService.PrintSingleCopy(printerName, imgPath, _cfg, jobLabel), ct);
                    var postHealth = await Task.Run(() => PrinterService.CheckPrinterHealth(printerName), ct);
                    if (postHealth.PrinterStatus is "disconnected" or "offline" or "error")
                    {
                        _unitStore.Mark(unit.UnitUid, "uncertain");
                        unitReports.Add(new { unit_uid = unit.UnitUid, status = "uncertain", paper_consumed = false, error_message = postHealth.ErrorMessage ?? "인화 후 프린터 상태 오류" });
                        anyUncertain = true;
                    }
                    else
                    {
                        _unitStore.Mark(unit.UnitUid, "confirmed");
                        unitReports.Add(new { unit_uid = unit.UnitUid, status = "confirmed", paper_consumed = true });
                        _logger.Info($"작업 #{job.JobId} ({unit.UnitIndex}/{job.CopiesRequested}매) 자동 인화 완료");
                    }
                }
                catch (Exception uex)
                {
                    unitReports.Add(new { unit_uid = unit.UnitUid, status = "failed", paper_consumed = false, error_message = uex.Message });
                    anyFailed = true;
                    _logger.Error($"작업 #{job.JobId} 단위 인화 실패: {uex.Message}");
                }
            }

            string finalStatus = anyUncertain ? "needs_check" : anyFailed ? "failed" : "completed";
            string? finalMsg = anyUncertain ? "출력 여부 확인 필요" : anyFailed ? "일부 매수 인화 실패" : null;
            await _api.ReportJobAsync(_cfg, job.JobId, finalStatus, finalMsg, unitReports, ct);
        }
        catch (Exception ex)
        {
            _logger.Error($"작업 #{job.JobId} 처리 실패: {ex.Message}");
            try
            {
                await _api.ReportJobAsync(_cfg, job.JobId, "failed", ex.Message, unitReports, ct);
            }
            catch { }
        }
        finally
        {
            if (localImg != null && File.Exists(localImg))
            {
                try { File.Delete(localImg); } catch { }
            }
        }
    }

    private void AppendUiLog(string line)
    {
        if (IsHandleCreated && !IsDisposed)
        {
            BeginInvoke(() =>
            {
                _txtLogs.AppendText(line + Environment.NewLine);
                if (_txtLogs.Lines.Length > 250)
                {
                    _txtLogs.Lines = _txtLogs.Lines[^150..];
                }
            });
        }
    }

    private void UpdateStatusLabels(string connText, bool ok, PrinterHealth health)
    {
        if (!IsHandleCreated || IsDisposed) return;
        BeginInvoke(() =>
        {
            _lblConnStatus.Text = $"서버: {connText}";
            _lblConnStatus.ForeColor = ok ? Color.DarkGreen : Color.Firebrick;
            _lblPrinterStatus.Text = $"프린터: {(_cfg.SelectedPrinter is { Length: > 0 } p ? p : "미선택")} ({health.PrinterStatus})";
        });
    }

    private void ShowMainWindow()
    {
        Show();
        ShowInTaskbar = true;
        WindowState = FormWindowState.Normal;
        Activate();
    }

    private void ExitApplication()
    {
        _exiting = true;
        _cts.Cancel();
        _tray.Visible = false;
        _tray.Dispose();
        _api.Dispose();
        Application.Exit();
    }
}
