$ErrorActionPreference = 'Stop'
# Ignore ambient compiler/linker option injection for a reproducible local build.
foreach ($name in @('CL', '_CL_', 'LINK', '_LINK_', 'INCLUDE', 'LIB', 'LIBPATH')) { Remove-Item ('Env:' + $name) -ErrorAction SilentlyContinue }
$repo = Split-Path -Parent $PSScriptRoot
$vc = 'C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Tools\MSVC\14.44.35207'
$sdk = 'C:\Program Files (x86)\Windows Kits\10'
$version = '10.0.26100.0'
$compiler = Join-Path $vc 'bin\Hostx64\x64\cl.exe'
$out = Join-Path $repo 'output\maturity-improvement\isolation'
New-Item -ItemType Directory -Force -Path $out | Out-Null
$includes = @("$vc\include", "$sdk\Include\$version\ucrt", "$sdk\Include\$version\shared", "$sdk\Include\$version\um")
$libs = @("$vc\lib\x64", "$sdk\Lib\$version\ucrt\x64", "$sdk\Lib\$version\um\x64")
$exe = Join-Path $out 'tsunami-isolation.exe'
$argsList = @('/nologo', '/std:c++20', '/EHsc', '/W4', '/WX', '/MT', '/O2', '/Brepro', '/guard:cf', '/sdl', '/X')
foreach ($include in $includes) { $argsList += "/I$include" }
$argsList += @((Join-Path $repo 'src\native\isolation\native-isolation.cpp'), "/Fo$out\native-isolation.obj", "/Fe$exe", '/link', '/INCREMENTAL:NO', '/Brepro', '/DYNAMICBASE', '/NXCOMPAT', '/GUARD:CF')
foreach ($lib in $libs) { $argsList += "/LIBPATH:$lib" }
$argsList += @('userenv.lib', 'advapi32.lib', 'bcrypt.lib', 'kernel32.lib', 'ws2_32.lib', 'onecore.lib')
& $compiler @argsList
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$report = [ordered]@{ helperVersion='0.1.0-prototype'; productionReady=$false; compiler=$compiler; compilerVersion=(Get-Item $compiler).VersionInfo.FileVersion; sdk=$version; sha256=(Get-FileHash $exe -Algorithm SHA256).Hash; architecture='x64'; sourceSha256=(Get-FileHash (Join-Path $repo 'src/native/isolation/native-isolation.cpp') -Algorithm SHA256).Hash; compilerSha256=(Get-FileHash $compiler -Algorithm SHA256).Hash; runtime='static MSVC'; policy='LPAC, zero capability, suspended/token/Job before resume; synthetic fixture only' }
$report | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $out 'build-report.json')
$report | ConvertTo-Json
