# 在 Windows 图形桌面运行：pwsh -File tests/desktop-launcher-windows.ps1
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $repo 'start.ps1'
$profilePath = Join-Path ([IO.Path]::GetTempPath()) ('desktop-launcher-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($profilePath)
$readyFile = Join-Path $profilePath 'desktop-ready.json'
$run = @{ Primary = $null; Launches = 0; IgnoreLaunch = $false }

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class LauncherTestWindow {
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr window, int command);
}
'@

# 保留启动器选择的可执行文件、参数和窗口样式，只改用隔离的数据目录和端口。
function Start-Process {
    [CmdletBinding()]
    param($FilePath, $ArgumentList, $WorkingDirectory, $WindowStyle, [switch]$PassThru)
    if ($FilePath -ne (Join-Path $repo 'node_modules/electron/dist/electron.exe')) {
        throw "意外的进程调用：$FilePath"
    }
    if ($run.IgnoreLaunch) { return }
    $launchArgs = @{FilePath = $FilePath; ArgumentList = $ArgumentList; WorkingDirectory = $WorkingDirectory; PassThru = $true}
    if ($PSBoundParameters.ContainsKey('WindowStyle')) { $launchArgs.WindowStyle = $WindowStyle }
    $previousData = $env:WORKBENCH_DESKTOP_DATA
    $previousTest = $env:WORKBENCH_DESKTOP_TEST
    try {
        $env:WORKBENCH_DESKTOP_DATA = $profilePath
        $env:WORKBENCH_DESKTOP_TEST = 'true'
        $process = Microsoft.PowerShell.Management\Start-Process @launchArgs
        if (!$run.Primary) { $run.Primary = $process }
        $run.Launches++
        if ($PassThru) { $process }
    } finally {
        $env:WORKBENCH_DESKTOP_DATA = $previousData
        $env:WORKBENCH_DESKTOP_TEST = $previousTest
    }
}
function Invoke-RestMethod {
    [CmdletBinding()]
    param($Uri, $TimeoutSec)
    if (([uri]$Uri).AbsolutePath -ne '/api/status') { throw "意外的接口：$Uri" }
    $ready = Get-Content -LiteralPath $readyFile -Raw -ErrorAction Stop | ConvertFrom-Json
    Microsoft.PowerShell.Utility\Invoke-RestMethod -Uri ($ready.origin + '/api/status') -TimeoutSec $TimeoutSec
}
function Get-Process {
    [CmdletBinding()]
    param($Name, $Id)
    if ($run.Primary -and !$run.Primary.HasExited -and (!$Id -or $Id -eq $run.Primary.Id)) {
        Microsoft.PowerShell.Management\Get-Process -Id $run.Primary.Id
    }
}
function Start-Sleep([int]$Milliseconds) {
    if (!$run.IgnoreLaunch) { Microsoft.PowerShell.Utility\Start-Sleep -Milliseconds $Milliseconds }
}
function Wait-WindowState($Condition, $Message) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while (!(& $Condition)) {
        if ($timer.Elapsed.TotalSeconds -gt 5) { throw $Message }
        Start-Sleep -Milliseconds 100
    }
}

try {
    & $launcher
    Wait-WindowState { $run.Primary.Refresh(); $run.Primary.MainWindowHandle -ne [IntPtr]::Zero } '冷启动未显示主窗口'
    $handle = $run.Primary.MainWindowHandle
    $restored = { [LauncherTestWindow]::IsWindowVisible($handle) -and ![LauncherTestWindow]::IsIconic($handle) }
    Wait-WindowState $restored '冷启动后的窗口不可见或已最小化'

    [void][LauncherTestWindow]::ShowWindowAsync($handle, 0)
    Wait-WindowState { ![LauncherTestWindow]::IsWindowVisible($handle) } '未能隐藏测试窗口'
    & $launcher -NoBrowser
    if ([LauncherTestWindow]::IsWindowVisible($handle) -or $run.Launches -ne 1) { throw '后台模式意外唤起了桌面' }
    & $launcher
    Wait-WindowState $restored '再次启动没有唤回原来的隐藏窗口'

    [void][LauncherTestWindow]::ShowWindowAsync($handle, 6)
    Wait-WindowState { [LauncherTestWindow]::IsIconic($handle) } '未能最小化测试窗口'
    & $launcher
    Wait-WindowState $restored '再次启动没有恢复原来的最小化窗口'
    [void][LauncherTestWindow]::ShowWindowAsync($handle, 0)
    Wait-WindowState { ![LauncherTestWindow]::IsWindowVisible($handle) } '未能隐藏测试窗口'
    $run.IgnoreLaunch = $true
    $launchError = $null
    try { & $launcher } catch { $launchError = $_.Exception.Message }
    if ($launchError -notlike '*未检测到可见的桌面主窗口*') {
        throw "服务健康但窗口无法唤回时，应当给出桌面启动失败提示。实际错误：$launchError"
    }
    [void][LauncherTestWindow]::ShowWindowAsync($handle, 5)
    Write-Output '通过：冷启动显示窗口，后台模式保留隐藏状态，重复启动恢复原窗口，唤回失败时正确报错。'
} finally {
    if ($run.Primary -and !$run.Primary.HasExited) {
        [void]$run.Primary.CloseMainWindow()
        if (!$run.Primary.WaitForExit(3000)) { $run.Primary.Kill(); $run.Primary.WaitForExit() }
    }
    $ownedPath = (Resolve-Path -LiteralPath $profilePath).Path
    if ($ownedPath -ne $profilePath -or [IO.Path]::GetDirectoryName($ownedPath) -ne ([IO.Path]::GetTempPath()).TrimEnd('\')) {
        throw '测试目录不在预期范围'
    }
    Remove-Item -LiteralPath $ownedPath -Recurse -Force
}
