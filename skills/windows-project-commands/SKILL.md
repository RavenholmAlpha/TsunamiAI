---
name: windows-project-commands
description: Run commands correctly on this Windows host, including PowerShell quoting and the native-module ABI switch between running tests and running the app. Load before running build, test, or packaging commands.
---

# Running commands on this host

`run_command` executes through PowerShell on Windows. Each call is a fresh process, so `cd` does not persist between calls.

## Quoting

- Prefer passing a single command string; avoid chaining with `&&`, which PowerShell does not accept the same way as sh.
- Quote paths containing spaces. Use the native `C:\...` form.

## Native module ABI

This project compiles `better-sqlite3` against either Node or Electron, and the two are not interchangeable:

- Running tests needs the Node build: `npm run rebuild:node`.
- Running the desktop app needs the Electron build: `npm run rebuild:electron`.

A `NODE_MODULE_VERSION` mismatch error means the wrong one is installed. It is an environment state, not a code defect - rebuild for the target you need, then restore the other when finished.

`require('better-sqlite3')` loads the addon lazily, so a bare require does not prove which ABI is present. Construct a `Database` to find out.
