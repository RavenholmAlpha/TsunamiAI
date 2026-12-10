param([switch]$RunOwnedPrototype, [switch]$NodeCompatibility)
$ErrorActionPreference = 'Stop'
if (-not $RunOwnedPrototype) { throw 'Explicit -RunOwnedPrototype is required; creates only owned synthetic profile/directories.' }
$repo = Split-Path -Parent $PSScriptRoot
$out = Join-Path $repo 'output\maturity-improvement\isolation'
$root = Join-Path $out ('run-' + [guid]::NewGuid().ToString('N'))
$exe = Join-Path $out 'tsunami-isolation.exe'
$build = Get-Content -Raw -Encoding utf8 (Join-Path $out 'build-report.json') | ConvertFrom-Json
if ((Get-FileHash $exe -Algorithm SHA256).Hash -ne $build.sha256 -or (Get-FileHash (Join-Path $repo 'src/native/isolation/native-isolation.cpp') -Algorithm SHA256).Hash -ne $build.sourceSha256) { throw 'Stale native artifact: rebuild current source before executing' }
if (Test-Path -LiteralPath $root) { throw 'Refusing existing fixture directory' }
$metadata = [ordered]@{ at=(Get-Date -Format o); executableSha256=(Get-FileHash $exe -Algorithm SHA256).Hash; root=$root; osVersion=[Environment]::OSVersion.Version.ToString(); purpose='Synthetic LPAC prototype; not a production or packaging pass' }
$metadata | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $out 'native-run-metadata.json')
$nodeArgs = @()
if ($NodeCompatibility) {
    $node = 'C:\Program Files\nodejs\node.exe'
    if ((Get-Item $node).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Node source must not be a reparse point' }
    $metadata['nodeSource'] = $node
    $metadata['nodeSha256'] = (Get-FileHash $node -Algorithm SHA256).Hash
    $metadata['nodeSignatureStatus'] = [string](Get-AuthenticodeSignature $node).Status
    if ($metadata.nodeSignatureStatus -ne 'Valid') { throw 'Node source signature is not valid' }
    $nodeArgs += $node
}
$lines = @(& $exe --self-test $root @nodeArgs)
$nativeExit = $LASTEXITCODE
$lines | Set-Content -Encoding utf8 (Join-Path $out 'native-run.jsonl')
$lines | Write-Output
$metadata['exitCode'] = $nativeExit
$metadata['ownedRootAbsentAfterRun'] = -not (Test-Path -LiteralPath $root)
$metadata | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $out 'native-run-metadata.json')
if (-not $metadata.ownedRootAbsentAfterRun) { Write-Error "Owned fixture remains; inspect metadata and native log before cleanup: $root" }
exit $nativeExit
