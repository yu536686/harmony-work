using System;
using System.IO;
using System.Threading;
using System.Windows;

namespace WorkBuddyBootstrapper;

public partial class App : Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        if (e.Args.Length == 0) {
            MainWindow = new MainWindow();
            MainWindow.Show();
            return;
        }

        var update = false;
        try {
            var invocation = FullUpdateInvocation.FromCurrentProcess();
            update = !invocation.IsPreflight;
            invocation.CheckTarget();
            if (invocation.IsPreflight) {
                new InstallerEngine().WarmUpAsync(CancellationToken.None).GetAwaiter().GetResult();
                Shutdown(0);
                return;
            }

            MainWindow = new MainWindow(invocation.InstallDirectory);
            MainWindow.Show();
        } catch (Exception error) {
            try {
                var logs = Path.Combine(Path.GetTempPath(), "HarmonyWorkUpdateCheck");
                Directory.CreateDirectory(logs);
                File.AppendAllText(Path.Combine(logs, "full-installer.log"), $"{DateTimeOffset.Now:O} {error.Message}\r\n");
            } catch (IOException) { }
              catch (UnauthorizedAccessException) { }
            if (update) MessageBox.Show(error.Message, "Harmony Work 更新", MessageBoxButton.OK, MessageBoxImage.Error);
            Shutdown(2);
        }
    }
}
