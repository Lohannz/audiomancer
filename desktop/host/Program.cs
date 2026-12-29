// Audiomancer.exe - janela nativa do Windows (WinForms + WebView2) para o Audiomancer.
//
// O jogo continua sendo o MESMO app web (pasta dist/): este host so abre uma
// janela Chromium (WebView2, o motor do Edge ja presente no Windows) e serve a
// pasta dist/ por um host virtual https://audiomancer.local - sem servidor HTTP
// e sem Node em tempo de execucao. Canvas, Web Audio, IndexedDB (biblioteca),
// workers, WASM e WebGPU (Demucs) rodam no WebView2 do mesmo jeito que no Edge.
//
//  - dados da biblioteca e cache do modelo: %LOCALAPPDATA%\Audiomancer\WebView2
//  - F11 alterna tela cheia (script injetado na pagina -> postMessage para o host)
//  - instancia unica: abrir o exe de novo reexibe e foca a janela existente
//  - AUDIOMANCER_DEVTOOLS=1 libera o devtools; WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
//    e AUDIOMANCER_WEBVIEW_DATA existem para depuracao/testes
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Audiomancer.Desktop
{
    internal static class Program
    {
        internal const string AppTitle = "Audiomancer";
        internal const string HostName = "audiomancer.local";
        internal const string MutexName = "Local\\AudiomancerDesktopHost";
        internal const string ShowEventName = "Local\\AudiomancerDesktopShow";

        [STAThread]
        private static void Main(string[] args)
        {
            bool createdNew;
            using (Mutex single = new Mutex(true, MutexName, out createdNew))
            {
                if (!createdNew)
                {
                    // ja existe uma janela aberta: pede para ela aparecer e foca
                    try
                    {
                        using (EventWaitHandle ev = EventWaitHandle.OpenExisting(ShowEventName))
                        {
                            ev.Set();
                        }
                    }
                    catch { }
                    return;
                }
                try
                {
                    Application.EnableVisualStyles();
                    Application.SetCompatibleTextRenderingDefault(false);
                }
                catch { }
                Application.Run(new MainForm());
            }
        }
    }

    internal sealed class MainForm : Form
    {
        // F11 na pagina -> avisa o host (o app web nao precisa saber que existe desktop).
        private const string FullscreenScript =
            "(function(){" +
            "  window.addEventListener('keydown', function(e){" +
            "    if (e.key === 'F11' || e.code === 'F11'){" +
            "      e.preventDefault();" +
            "      if (window.chrome && window.chrome.webview) window.chrome.webview.postMessage({ type: 'fullscreen' });" +
            "    }" +
            "  }, true);" +
            "})();";

        private readonly WebView2 webView = new WebView2();
        private readonly bool devTools;
        private Icon appIcon;
        private EventWaitHandle showEvent;
        private bool fullscreen;
        private FormWindowState savedState = FormWindowState.Normal;
        private FormBorderStyle savedBorder = FormBorderStyle.Sizable;
        private Rectangle savedBounds;

        public MainForm()
        {
            Text = Program.AppTitle;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(3, 4, 10); // #03040a, o mesmo fundo do jogo (sem flash branco)
            MinimumSize = new Size(900, 560);
            devTools = Environment.GetEnvironmentVariable("AUDIOMANCER_DEVTOOLS") == "1";
            try { appIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); }
            catch { appIcon = null; }
            if (appIcon != null) Icon = appIcon;

            // 1280x720 (16:9) quando cabe na area util; senao, reduz mantendo a proporcao
            Rectangle wa = Screen.PrimaryScreen.WorkingArea;
            int w = Math.Min(1280, (int)(wa.Width * 0.9));
            int h = Math.Min(720, (int)(wa.Height * 0.88));
            if (w * 9 > h * 16) w = h * 16 / 9; else h = w * 9 / 16;
            ClientSize = new Size(w, h);

            webView.Dock = DockStyle.Fill;
            webView.DefaultBackgroundColor = Color.FromArgb(3, 4, 10);
            webView.AllowExternalDrop = true; // arrastar musicas do Explorer para a janela
            Controls.Add(webView);

            try { showEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Program.ShowEventName); }
            catch { showEvent = null; }
            if (showEvent != null)
            {
                Thread watcher = new Thread(delegate()
                {
                    while (true)
                    {
                        try { showEvent.WaitOne(); }
                        catch { break; }
                        try { BeginInvoke((Action)RestoreFromOtherInstance); }
                        catch { break; }
                    }
                });
                watcher.IsBackground = true;
                watcher.Start();
            }

            Shown += OnShown;
            FormClosed += delegate
            {
                try { if (showEvent != null) showEvent.Dispose(); } catch { }
                try { if (appIcon != null) appIcon.Dispose(); } catch { }
            };
        }

        private async void OnShown(object sender, EventArgs e)
        {
            await InitWebViewAsync();
        }

        private void RestoreFromOtherInstance()
        {
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Show();
            Activate();
            try { webView.Focus(); } catch { }
        }

        private static string FindDist()
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string[] candidates = new string[]
            {
                Path.Combine(baseDir, "dist"),
                Path.Combine(baseDir, "wwwroot"),
                Path.Combine(baseDir, "..", "dist"),
                Path.Combine(baseDir, "..", "..", "dist"),
            };
            for (int i = 0; i < candidates.Length; i++)
            {
                string full = Path.GetFullPath(candidates[i]);
                if (File.Exists(Path.Combine(full, "index.html"))) return full;
            }
            return null;
        }

        private void ToggleFullscreen()
        {
            if (!fullscreen)
            {
                savedState = WindowState;
                savedBorder = FormBorderStyle;
                savedBounds = Bounds;
                fullscreen = true;
                if (WindowState == FormWindowState.Maximized) WindowState = FormWindowState.Normal;
                FormBorderStyle = FormBorderStyle.None;
                Bounds = Screen.FromControl(this).Bounds;
                try { webView.Focus(); } catch { }
            }
            else
            {
                fullscreen = false;
                FormBorderStyle = savedBorder;
                WindowState = FormWindowState.Normal;
                Bounds = savedBounds;
                if (savedState == FormWindowState.Maximized) WindowState = FormWindowState.Maximized;
                try { webView.Focus(); } catch { }
            }
        }

        private async Task InitWebViewAsync()
        {
            string dist = FindDist();
            if (dist == null)
            {
                MessageBox.Show(
                    this,
                    "A pasta 'dist' do jogo nao foi encontrada ao lado do Audiomancer.exe.\n\n" +
                    "No projeto, rode 'npm run desktop' (gera o build web + o executavel) ou copie a pasta dist/ para junto do executavel.",
                    Program.AppTitle,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                Close();
                return;
            }

            string userData = Environment.GetEnvironmentVariable("AUDIOMANCER_WEBVIEW_DATA");
            if (string.IsNullOrEmpty(userData))
            {
                userData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Audiomancer", "WebView2");
            }
            Directory.CreateDirectory(userData);

            string args =
                "--autoplay-policy=no-user-gesture-required " +
                "--disable-background-timer-throttling " +
                "--disable-backgrounding-occluded-windows " +
                "--disable-renderer-backgrounding " +
                "--disable-features=msEdgeFirstRunExperience,CalculateNativeWinOcclusion";
            string extra = Environment.GetEnvironmentVariable("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS");
            if (!string.IsNullOrEmpty(extra)) args = args + " " + extra;

            try
            {
                CoreWebView2EnvironmentOptions options = new CoreWebView2EnvironmentOptions(args);
                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, userData, options);
                await webView.EnsureCoreWebView2Async(env);
            }
            catch (WebView2RuntimeNotFoundException)
            {
                MessageBox.Show(
                    this,
                    "O Runtime do Microsoft Edge WebView2 nao esta instalado neste PC.\n\n" +
                    "Instale em: https://go.microsoft.com/fwlink/p/?LinkId=2124703",
                    Program.AppTitle,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                Close();
                return;
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "Nao foi possivel iniciar o WebView2:\n\n" + ex.Message, Program.AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
                Close();
                return;
            }

            CoreWebView2 core = webView.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreDevToolsEnabled = devTools;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.IsSwipeNavigationEnabled = false;
            core.Settings.IsPinchZoomEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;

            // dist/ vira https://audiomancer.local: origem segura (IndexedDB, workers, wasm e caches)
            core.SetVirtualHostNameToFolderMapping(Program.HostName, dist, CoreWebView2HostResourceAccessKind.Allow);
            await core.AddScriptToExecuteOnDocumentCreatedAsync(FullscreenScript);

            core.WebMessageReceived += delegate(object s, CoreWebView2WebMessageReceivedEventArgs e)
            {
                string json = "";
                try { json = e.WebMessageAsJson ?? ""; } catch { return; }
                if (json.IndexOf("\"fullscreen\"", StringComparison.Ordinal) >= 0) ToggleFullscreen();
            };
            core.NavigationCompleted += delegate(object s, CoreWebView2NavigationCompletedEventArgs e)
            {
                if (!e.IsSuccess) return;
                try { BeginInvoke((Action)(delegate { try { webView.Focus(); } catch { } })); } catch { }
            };
            core.NewWindowRequested += delegate(object s, CoreWebView2NewWindowRequestedEventArgs e)
            {
                e.Handled = true;
                try
                {
                    if (Uri.IsWellFormedUriString(e.Uri, UriKind.Absolute))
                    {
                        Process.Start(new ProcessStartInfo(e.Uri) { UseShellExecute = true });
                    }
                }
                catch { }
            };
            core.PermissionRequested += delegate(object s, CoreWebView2PermissionRequestedEventArgs e)
            {
                // app local nao precisa de camera/microfone: nega pedidos por padrao
                e.State = CoreWebView2PermissionState.Deny;
            };

            core.Navigate("https://" + Program.HostName + "/index.html");
        }
    }
}
