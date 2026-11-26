param([switch]$SkipDependencyInstall)

$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'This preview builds on Windows x64.' }

$root = Split-Path -Parent $PSScriptRoot
$config = Join-Path $root 'src-tauri/tauri.portal-ui-preview.conf.json'
$version = (Get-Content $config -Raw | ConvertFrom-Json).version
$oldTarget = $env:CARGO_TARGET_DIR
$env:CARGO_TARGET_DIR = Join-Path $root 'target/windows-portal-ui'
$target = 'x86_64-pc-windows-msvc'

function Invoke-Npm([string[]]$Arguments) {
  & npm.cmd @Arguments
  if ($LASTEXITCODE -ne 0) { throw "npm $($Arguments[0]) failed with exit code $LASTEXITCODE." }
}

Push-Location $root
try {
  if (!$SkipDependencyInstall) { Invoke-Npm @('ci') }
  Invoke-Npm @('run','tauri','--','build','--ci','--target',$target,'--bundles','nsis','--config',$config,'--','--locked')
  $bundle = Join-Path $env:CARGO_TARGET_DIR "$target/release/bundle/nsis"
  $installer = Get-Item (Join-Path $bundle "Harmony Work UI Preview_${version}_x64-setup.exe")
  [pscustomobject]@{
    Version = $version
    File = $installer.FullName
    Bytes = $installer.Length
    SHA256 = (Get-FileHash -LiteralPath $installer.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  }
} finally {
  Pop-Location
  $env:CARGO_TARGET_DIR = $oldTarget
}
