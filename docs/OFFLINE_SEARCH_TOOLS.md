# Offline Search Tool Bundle

Windows x64 installers require reviewed rg.exe and fd.exe binaries plus their redistribution notices. No mutable latest-release downloads occur during packaging.

## Prepare a Reviewed Source

Place rg.exe, fd.exe, LICENSES.txt and manifest.json in a dedicated local directory. Obtain executables and license text from approved upstream release artifacts; verify publisher provenance/checksums before populating this directory. Do not copy arbitrary executables found on PATH.

Manifest shape (replace placeholders with actual SHA-256 hex digests):

```json
{
  "platform": "win32",
  "arch": "x64",
  "files": {
    "rg.exe": "<64 hex characters>",
    "fd.exe": "<64 hex characters>",
    "LICENSES.txt": "<64 hex characters>"
  }
}
```

Retain upstream version, release URL and verification evidence with the reviewed artifacts. The manifest is an integrity record, not a cryptographic publisher signature.

## Build

```powershell
$env:TSUNAMI_SEARCH_TOOLS_SOURCE='D:\reviewed-search-tools'
npm run build:search-tools
npm run package
```

The package command stages tools before rebuilding native modules or building the installer. It fails if source files, license notices, architecture, or hashes are missing/invalid. Staging additionally checks MZ/PE header bounds, x64 machine type, PE32+ format and executable/non-DLL flags. These are structural sanity checks, not proof of publisher authenticity or working executables. Installer resources contain upstream/search-tools. Runtime validates platform, architecture and executable hashes, then copies the binaries into the Engine agent directory's bin folder. This bypasses reliance on system PATH and permits Engine's offline mode.

Source development retains its existing PATH-based resolution. Tool-disabled runs do not load search resources.

## Required Release Verification

- Build an installer using the reviewed real binaries.
- On a clean Windows x64 account without rg/fd in PATH, disconnect network and execute native grep/find via Engine against a temporary repository.
- Check .gitignore handling and process cancellation.
- Corrupt a bundled binary and confirm startup fails with an integrity error.
- Sign and verify the installer/application distribution separately.

Round 8 only verifies synthetic bundle integrity and existing Engine startup regressions. No real binary bundle is present in the workspace; clean-machine execution and installer verification remain outstanding.
