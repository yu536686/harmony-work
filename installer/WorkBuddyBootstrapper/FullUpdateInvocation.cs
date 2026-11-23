using Microsoft.Win32;
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;

namespace WorkBuddyBootstrapper;

internal sealed record FullUpdateInvocation(string InstallDirectory, bool IsPreflight)
{
    private const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Harmony Work";

    [DllImport("kernel32.dll", ExactSpelling = true)]
    private static extern IntPtr GetCommandLineW();

    public static FullUpdateInvocation FromCurrentProcess() =>
        Parse(Marshal.PtrToStringUni(GetCommandLineW()) ?? "");

    public static FullUpdateInvocation Parse(string commandLine)
    {
        // The legacy client sends NSIS-style /D= last and unquoted. Preserve spaces in its value.
        var executableEnd = commandLine.StartsWith('"') ? commandLine.IndexOf('"', 1) + 1
            : commandLine.IndexOf(' ');
        if (executableEnd <= 0) throw new ArgumentException("无效的更新命令。");
        var arguments = commandLine[executableEnd..].TrimStart(' ');
        const string check = "/S /CHECK /D=";
        const string update = "/S /UPDATE /R /D=";
        var preflight = arguments.StartsWith(check, StringComparison.OrdinalIgnoreCase);
        if (!preflight && !arguments.StartsWith(update, StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("无效的更新命令。");
        var path = arguments[(preflight ? check.Length : update.Length)..].TrimEnd(' ', '\t');
        if (path.Length < 4 || !char.IsAsciiLetter(path[0]) || path[1] != ':' || path[2] != '\\'
            || path.AsSpan(2).ContainsAny("/:*?\"<>|".AsSpan()) || path.Any(char.IsControl)
            || !SamePath(path, Path.GetFullPath(path)))
            throw new ArgumentException("更新安装位置无效。");
        return new FullUpdateInvocation(Path.TrimEndingDirectorySeparator(path), preflight);
    }

    public void CheckTarget()
    {
        // NSIS stores the existing per-user installation location with quotes.
        using var key = Registry.CurrentUser.OpenSubKey(UninstallKey);
        var registered = (key?.GetValue("InstallLocation") as string)?.Trim('"');
        var app = Path.Combine(InstallDirectory, "harmony-work.exe");
        if (string.IsNullOrWhiteSpace(registered) || !SamePath(InstallDirectory, registered)
            || !File.Exists(Path.Combine(InstallDirectory, "uninstall.exe")) || !File.Exists(app))
            throw new InvalidOperationException("找不到已注册的 Harmony Work 安装，请使用官网下载的全量安装包。");
        var drive = new DriveInfo(Path.GetPathRoot(InstallDirectory)!);
        var local = new DriveInfo(Path.GetPathRoot(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData))!);
        if (drive.AvailableFreeSpace < 2L * 1024 * 1024 * 1024 || local.AvailableFreeSpace < 5L * 1024 * 1024 * 1024)
            throw new IOException("更新需要安装盘至少 2 GB、系统用户目录所在盘至少 5 GB 的可用空间。");
        using var probe = new FileStream(Path.Combine(InstallDirectory, $".harmony-update-{Guid.NewGuid():N}"),
            FileMode.CreateNew, FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose);
    }

    public static async Task WaitForApplicationExitAsync(string directory, CancellationToken cancellationToken)
    {
        var executable = Path.Combine(directory, "harmony-work.exe");
        using var current = Process.GetCurrentProcess();
        var sessionId = current.SessionId;
        var timer = Stopwatch.StartNew();
        while (true) {
            cancellationToken.ThrowIfCancellationRequested();
            var running = false;
            var processes = Process.GetProcessesByName("harmony-work");
            try {
                foreach (var process in processes) {
                    try {
                        if (!process.HasExited && SamePath(process.MainModule?.FileName ?? "", executable))
                            running = true;
                    } catch (InvalidOperationException) when (process.HasExited) { }
                      catch (System.ComponentModel.Win32Exception) when (process.HasExited || process.SessionId != sessionId) { }
                }
            } finally {
                foreach (var process in processes) process.Dispose();
            }
            if (!running) return;
            if (timer.Elapsed >= TimeSpan.FromSeconds(60))
                throw new InvalidOperationException("旧版 Harmony Work 仍在运行，请先从托盘退出，再重试安装。");
            await Task.Delay(250, cancellationToken);
        }
    }

    private static bool SamePath(string left, string right) => string.Equals(
        Path.TrimEndingDirectorySeparator(left), Path.TrimEndingDirectorySeparator(right), StringComparison.OrdinalIgnoreCase);
}
