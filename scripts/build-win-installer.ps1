<#
.SYNOPSIS
  One-command Windows x64 NSIS installer packager for TSUNAMI Sci.
  Automatically stages pinned rg.exe / fd.exe, relocatable python-build-standalone
  with the scientific stack (SymPy/SciPy/Matplotlib/LanceDB/PyArrow/PyPDF),
  Ed25519 update public key, Electron native addons, and builds the NSIS installer.
#>
param(
  [string]$CacheDir = (Join-Path $env:LOCALAPPDATA "tsunami-sci-packaging-cache"),
  [string]$RipgrepVersion = "14.1.1",
  [string]$FdVersion = "10.2.0",
  [string]$PbsTag = "20261210",
  [string]$PbsPy = "3.12.16",
  [switch]$SkipRebuildNative
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
Set-Location $RootDir

$sysProxy = ([System.Net.WebRequest]::GetSystemWebProxy().GetProxy([Uri]"https://github.com")).AbsoluteUri.TrimEnd("/")
$proxyArgs = @()
if ($sysProxy -and $sysProxy -notlike "https://github.com*") {
  $proxyArgs = @("--proxy", $sysProxy)
  $env:HTTP_PROXY = $sysProxy
  $env:HTTPS_PROXY = $sysProxy
  Write-Host "Using Windows system proxy: $sysProxy"
}

$stDir = Join-Path $CacheDir "search-tools-$RipgrepVersion-$FdVersion-win32-x64"
$pyRoot = Join-Path $CacheDir "python-$PbsPy-$PbsTag-win32-x64"
$keyDir = Join-Path $CacheDir "update-keys"
New-Item -ItemType Directory -Force -Path $stDir, $pyRoot, $keyDir | Out-Null

Write-Host "==> [1/6] Staging win32/x64 ripgrep $RipgrepVersion & fd $FdVersion"
if (-not (Test-Path (Join-Path $stDir "manifest.json"))) {
  $tmpSt = Join-Path $CacheDir "tmp-st"
  if (Test-Path $tmpSt) { Remove-Item -Recurse -Force $tmpSt }
  New-Item -ItemType Directory -Force -Path $tmpSt | Out-Null
  & curl.exe @proxyArgs -fSL --retry 3 -o (Join-Path $tmpSt "rg.zip") "https://github.com/BurntSushi/ripgrep/releases/download/$RipgrepVersion/ripgrep-$RipgrepVersion-x86_64-pc-windows-msvc.zip"
  if ($LASTEXITCODE -ne 0) { throw "ripgrep download failed" }
  & curl.exe @proxyArgs -fSL --retry 3 -o (Join-Path $tmpSt "fd.zip") "https://github.com/sharkdp/fd/releases/download/v$FdVersion/fd-v$FdVersion-x86_64-pc-windows-msvc.zip"
  if ($LASTEXITCODE -ne 0) { throw "fd download failed" }
  Expand-Archive (Join-Path $tmpSt "rg.zip") (Join-Path $tmpSt "rg") -Force
  Expand-Archive (Join-Path $tmpSt "fd.zip") (Join-Path $tmpSt "fd") -Force
  Copy-Item (Get-ChildItem (Join-Path $tmpSt "rg") -Recurse -Filter "rg.exe" | Select-Object -First 1).FullName (Join-Path $stDir "rg.exe") -Force
  Copy-Item (Get-ChildItem (Join-Path $tmpSt "fd") -Recurse -Filter "fd.exe" | Select-Object -First 1).FullName (Join-Path $stDir "fd.exe") -Force
  $rgLic = (Get-ChildItem (Join-Path $tmpSt "rg") -Recurse -Include "LICENSE*","COPYING*","UNLICENSE*" | Select-Object -First 1).FullName
  $fdLic = (Get-ChildItem (Join-Path $tmpSt "fd") -Recurse -Include "LICENSE*" | Select-Object -First 1).FullName
  $lic = "=== ripgrep $RipgrepVersion ===`n" + (Get-Content -Raw $rgLic) + "`n`n=== fd $FdVersion ===`n" + (Get-Content -Raw $fdLic)
  [System.IO.File]::WriteAllText((Join-Path $stDir "LICENSES.txt"), $lic, [System.Text.UTF8Encoding]::new($false))
  $manifest = @{
    platform = "win32"
    arch = "x64"
    versions = @{ ripgrep = $RipgrepVersion; fd = $FdVersion }
    files = @{
      "rg.exe" = (Get-FileHash (Join-Path $stDir "rg.exe") -Algorithm SHA256).Hash.ToLowerInvariant()
      "fd.exe" = (Get-FileHash (Join-Path $stDir "fd.exe") -Algorithm SHA256).Hash.ToLowerInvariant()
      "LICENSES.txt" = (Get-FileHash (Join-Path $stDir "LICENSES.txt") -Algorithm SHA256).Hash.ToLowerInvariant()
    }
  }
  [System.IO.File]::WriteAllText((Join-Path $stDir "manifest.json"), ($manifest | ConvertTo-Json -Depth 4), [System.Text.UTF8Encoding]::new($false))
}

Write-Host "==> [2/6] Preparing relocatable Windows x64 Python $PbsPy scientific kernel"
$kernelProject = Join-Path $RootDir "python\mathskill\pyproject.toml"
$cachedProject = Join-Path $pyRoot "pyproject.toml"
$pyExe = Join-Path $pyRoot "python\python.exe"
$pyUpToDate = $false
if ((Test-Path $pyExe) -and (Test-Path $cachedProject)) {
  $srcHash = (Get-FileHash $kernelProject -Algorithm SHA256).Hash
  $dstHash = (Get-FileHash $cachedProject -Algorithm SHA256).Hash
  $pyUpToDate = ($srcHash -eq $dstHash)
}
if (-not $pyUpToDate) {
  if (Test-Path $pyRoot) { Remove-Item -Recurse -Force $pyRoot }
  New-Item -ItemType Directory -Force -Path $pyRoot | Out-Null
  $pyArchive = Join-Path $CacheDir "cpython-$PbsPy-$PbsTag-win64.tar.gz"
  if (-not (Test-Path $pyArchive)) {
    & curl.exe @proxyArgs -fSL --retry 3 -o $pyArchive "https://github.com/astral-sh/python-build-standalone/releases/download/$PbsTag/cpython-$PbsPy+$PbsTag-x86_64-pc-windows-msvc-install_only_stripped.tar.gz"
    if ($LASTEXITCODE -ne 0) { throw "python-build-standalone download failed" }
  }
  tar.exe -xzf $pyArchive -C $pyRoot
  if ($LASTEXITCODE -ne 0) { throw "tar extract failed" }
  $reqFile = Join-Path $pyRoot "requirements.txt"
  & $pyExe -I -c "import pathlib, sys, tomllib; pathlib.Path(sys.argv[2]).write_text('\n'.join(tomllib.load(open(sys.argv[1], 'rb'))['project']['dependencies']) + '\n', encoding='utf-8')" $kernelProject $reqFile
  if ($LASTEXITCODE -ne 0) { throw "Failed to parse dependencies from python/mathskill/pyproject.toml" }
  # -I: packages in the user's home folder must not leak into the bundled app.
  & $pyExe -I -m pip install --no-cache-dir --no-warn-script-location --only-binary=:all: -r $reqFile
  if ($LASTEXITCODE -ne 0) { throw "pip install scientific stack failed" }
  Copy-Item $kernelProject $cachedProject -Force
}

Write-Host "==> [3/6] Fetching upstreams, Playwright headless shell, update key & Engine build"
if (-not $env:TSUNAMI_UPDATE_PUBLIC_KEY_FILE) {
  $env:TSUNAMI_ALLOW_MISSING_UPDATE_KEY = "1"
}
node scripts/fetch-upstream.mjs --build; if ($LASTEXITCODE -ne 0) { throw "fetch-upstream failed" }
npx.cmd playwright install --only-shell chromium; if ($LASTEXITCODE -ne 0) { throw "playwright install failed" }
if (-not (Test-Path (Join-Path $RootDir "engine\packages\coding-agent\dist\bundle\rpc-entry.js"))) {
  npm.cmd --prefix engine ci --ignore-scripts; if ($LASTEXITCODE -ne 0) { throw "engine npm ci failed" }
  npm.cmd --prefix engine run build:offline; if ($LASTEXITCODE -ne 0) { throw "engine build:offline failed" }
}

$env:TSUNAMI_SEARCH_TOOLS_SOURCE = $stDir
$env:TSUNAMI_PYTHON_BUNDLE_SOURCE = (Join-Path $pyRoot "python")
$env:TSUNAMI_TARGET_PLATFORM = "win32"
$env:TSUNAMI_TARGET_ARCH = "x64"

Write-Host "==> [4/6] Staging search tools, Python kernel, and update key"
npm.cmd run build:search-tools; if ($LASTEXITCODE -ne 0) { throw "build:search-tools failed" }
npm.cmd run build:python; if ($LASTEXITCODE -ne 0) { throw "build:python failed" }
npm.cmd run build:update-key; if ($LASTEXITCODE -ne 0) { throw "build:update-key failed" }

if (-not $SkipRebuildNative) {
  Write-Host "==> [5/6] Rebuilding Electron native addons & building app"
  npm.cmd run rebuild:electron; if ($LASTEXITCODE -ne 0) { throw "rebuild:electron failed" }
}
npm.cmd run build; if ($LASTEXITCODE -ne 0) { throw "npm run build failed" }

Write-Host "==> [6/6] Packaging Windows x64 NSIS installer via electron-builder"
npx.cmd electron-builder --win nsis --x64 --publish never
if ($LASTEXITCODE -ne 0) { throw "electron-builder failed" }

Write-Host "==> Done! Windows installer artifacts:"
Get-ChildItem (Join-Path $RootDir "dist") -Filter "TSUNAMI-Sci-*.exe*" | Format-Table Name, Length, LastWriteTime
