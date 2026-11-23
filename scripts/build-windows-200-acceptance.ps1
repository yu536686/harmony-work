param(
  [Parameter(Mandatory=$true)][string]$BuildRoot,
  [Parameter(Mandatory=$true)][string]$CodexPackage,
  [Parameter(Mandatory=$true)][string]$PayloadCache,
  [string]$CargoTarget,
  [string]$ExpectedVersion = '2.0.0'
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$env:CI = 'true'

function Checked([string]$Program, [string[]]$Arguments) {
  & $Program @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$Program failed with $LASTEXITCODE" }
}

$BuildRoot = [IO.Path]::GetFullPath($BuildRoot)
$source = Join-Path $BuildRoot 'source'
$release = Join-Path $BuildRoot 'release'
$env:CARGO_TARGET_DIR = if ($CargoTarget) { [IO.Path]::GetFullPath($CargoTarget) } else { Join-Path $BuildRoot 'target' }
$env:HARMONY_CODEX_WINDOWS_PACKAGE_DIR = [IO.Path]::GetFullPath($CodexPackage)
$build = Join-Path $env:CARGO_TARGET_DIR 'release'
$config = Join-Path $BuildRoot 'tauri-acceptance-build.json'
@{build=@{beforeBuildCommand=''}} | ConvertTo-Json -Compress | Set-Content $config -Encoding Ascii

Push-Location $source
try {
  $pkg = Get-Content package.json -Raw | ConvertFrom-Json
  $version = $pkg.version
  $codexVersion = $pkg.dependencies.'@openai/codex-sdk'
  if ($version -ne $ExpectedVersion -or $codexVersion -ne '0.171.0') { throw 'Unexpected Windows package versions' }
  Checked 'cargo.exe' @('test','--locked','--manifest-path','src-tauri/Cargo.toml','-p','workbuddy-mcp-host')
  Checked 'node.exe' @('--test','scripts/offline-runtime-lock.test.mjs','scripts/stage-codex-sidecar.test.mjs')
  Checked 'npm.cmd' @('test')
  Checked 'npm.cmd' @('run','stage:codex')
  Checked 'npm.cmd' @('run','stage:mcp-host')
  $codex = Join-Path $source 'src-tauri/resources/codex/bin/codex.exe'
  Checked 'node.exe' @('scripts/probe-codex-app-server.mjs',$codex,$codexVersion,'read-only')
  Checked 'node.exe' @('scripts/probe-codex-alpha-search.mjs',$codex)
  Checked 'npm.cmd' @('run','build:artifact-runtime')
  Checked 'npm.cmd' @('run','build:web')
  Checked 'npm.cmd' @('run','tauri','--','build','--ci','--bundles','nsis','--config',$config,'--','--locked')
  $exe = Join-Path $build 'harmony-work.exe'
  $inner = Join-Path $build "bundle/nsis/Harmony Work_${version}_x64-setup.exe"
  if (!(Test-Path $inner) -or ((Get-Item $exe).VersionInfo.ProductVersion -split '\+')[0] -ne $version) {
    throw 'Unexpected application version or missing NSIS installer'
  }

  if (!(Get-Command py.exe -ErrorAction SilentlyContinue)) {
    function py {
      $python = 'E:\harmony-work-updater-tools\release-1.1.2-standard-reference\python\python.exe'
      if ($args[0] -ne '-3.12' -or (& $python --version) -ne 'Python 3.12.8') { throw 'Unexpected Python build runtime' }
      & $python @($args[1..($args.Count - 1)])
    }
  }
  & './scripts/build-full-installer.ps1' -Version $version -InnerInstaller $inner -SkipTauriBuild -PayloadCache $PayloadCache -OutputDirectory $release
  if ($LASTEXITCODE -ne 0) { throw 'Full acceptance package build failed' }
  $setup = Get-Item (Join-Path $release "Harmony-Work-$version-x64-setup.exe")
  if (($setup.VersionInfo.ProductVersion -split '\+')[0] -ne $version) { throw 'Installer version mismatch' }
  [pscustomobject]@{
    version = $version
    codex = $codexVersion
    file = $setup.Name
    bytes = $setup.Length
    sha256 = (Get-FileHash $setup.FullName).Hash.ToLowerInvariant()
  } | ConvertTo-Json | Set-Content (Join-Path $release 'acceptance-receipt.json') -Encoding Ascii
  Write-Output 'WINDOWS_200_FULL_PACKAGE_READY'
} finally { Pop-Location }
