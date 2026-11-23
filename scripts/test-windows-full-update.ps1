param(
  [Parameter(Mandatory = $true)][string]$Installer,
  [Parameter(Mandatory = $true)][string]$ExistingExecutable
)

$ErrorActionPreference = 'Stop'
$installer = (Resolve-Path -LiteralPath $Installer).Path
$fixture = Join-Path ([IO.Path]::GetTempPath()) ("Harmony  Work update " + [guid]::NewGuid())
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Harmony Work'
if (Test-Path -LiteralPath $key) { throw 'Use a Windows test account without a registered Harmony Work installation' }
$keyCreated = $false

function Invoke-Preflight([string]$arguments, [int]$expected) {
  $process = Start-Process -FilePath $installer -ArgumentList $arguments -PassThru
  try {
    if (!$process.WaitForExit(30000)) {
      $process.Kill()
      $process.WaitForExit()
      throw 'Full installer did not exit from updater preflight without opening its normal installer UI'
    }
    if ($process.ExitCode -ne $expected) { throw "Expected preflight exit $expected; got $($process.ExitCode)" }
  } finally { $process.Dispose() }
}

try {
  New-Item -ItemType Directory -Path $fixture | Out-Null
  Copy-Item -LiteralPath $ExistingExecutable -Destination (Join-Path $fixture 'harmony-work.exe')
  New-Item -ItemType File -Path (Join-Path $fixture 'uninstall.exe') | Out-Null
  $before = (Get-FileHash (Join-Path $fixture 'harmony-work.exe')).Hash
  Invoke-Preflight "/S /CHECK /D=$fixture" 2
  New-Item -Path $key -Force | Out-Null
  $keyCreated = $true
  New-ItemProperty -Path $key -Name InstallLocation -Value ('"' + $fixture + '"') | Out-Null
  Invoke-Preflight "/S /CHECK /D=$fixture" 0
  Invoke-Preflight "/S /CHECK /D=$fixture\missing" 2
  Invoke-Preflight "/S /CHECK /D=$fixture /UPDATE" 2
  if ((Get-FileHash (Join-Path $fixture 'harmony-work.exe')).Hash -ne $before) { throw 'Preflight modified the existing program' }
  if (@(Get-ChildItem -LiteralPath $fixture -Force).Count -ne 2) { throw 'Preflight left files in the existing installation' }
  Write-Output 'PASS Windows full installer preflight: registered path, spaces, wrong path, malformed args, no app writes'
} finally {
  if ($keyCreated) { Remove-Item -LiteralPath $key -Force }
  if (Test-Path -LiteralPath $fixture) { Remove-Item -LiteralPath $fixture -Recurse -Force }
}
