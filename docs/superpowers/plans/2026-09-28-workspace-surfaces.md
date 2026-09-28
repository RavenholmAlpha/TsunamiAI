# TSUNAMI Workspace Surfaces Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the existing TSUNAMI project workspace into a unified three-region workbench with a real PTY terminal, native in-app browser, upgraded file/model panels, persisted per-turn change summaries, and image attachments delivered to models.

**Architecture:** Keep the Electron main process, Runtime Host, and React renderer boundaries. Add a renderer `RightDock` orchestrator for panel composition, a main-process `BrowserSurfaceManager` for `WebContentsView` tabs, and a Host PTY/attachment/change-summary layer behind typed contracts. Existing Playwright browser automation remains the agent backend and is surfaced as a separate preview state in the Browser Dock.

**Tech Stack:** Electron 38 `WebContentsView`, React 19, TypeScript 5.9, `node-pty`, `@xterm/xterm`, `@xterm/addon-fit`, Playwright, better-sqlite3, Vitest, Biome, electron-builder.

**Spec:** [docs/superpowers/specs/2026-09-28-workspace-surfaces-design.md](D:/codexproject/TsunamiAI/docs/superpowers/specs/2026-09-28-workspace-surfaces-design.md)

## Global Constraints

- The Electron main process owns the window, trusted renderer IPC, tray, and native views.
- The Runtime Host owns projects, sessions, model runs, tools, Git, Playwright browser automation, terminal lifetime, and persistence.
- The React renderer owns layout state, local interaction state, and presentation.
- The renderer never receives a `webContents` object and never enables Node integration for remote pages.
- Navigation allows `http:`, `https:`, and project-contained `file:` URLs only.
- PTY commands are raw interactive input from the user; agent shell tools retain the existing approval policy.
- Attachment reads verify the persisted content hash and enforce the existing size/type limits.
- Packaging runs `npm run rebuild:electron` before `electron-builder` so `node-pty` and `better-sqlite3` target the Electron ABI.
- The existing Playwright browser API, file mention API, and agent tool approval semantics remain available.

## Review Focus

- A terminal program sends ANSI control sequences, arrow keys, Ctrl-C, and resize events; xterm must render and forward them without line buffering. Test in Task 2 with a fake PTY and an interactive fixture.
- A browser navigation attempts a disallowed protocol, a project escape path, or a popup; main-process validation must reject it without changing the active view. Test in Task 3 with the URL policy and surface manager.
- A run creates, edits, stages, deletes, or leaves an untracked file; the persisted summary must report the correct path and line counts after refresh. Test in Task 5 with a temporary Git repository.
- An image is pasted, removed before send, sent to a non-image model, or tampered with on disk; the UI and Host must keep ownership, capability, and hash checks consistent. Test in Task 6.
- The Dock opens on a narrow window, changes panel while a run is active, or restores an invalid persisted panel; the layout must remain usable and fall back to a valid panel. Test in Task 1.

---

### Task 1: Shared right dock and workbench layout

**Files:**
- Create: `src/renderer/RightDock.tsx`
- Create: `src/renderer/rightDock.ts`
- Create: `tests/right-dock.test.tsx`
- Modify: `src/renderer/App.tsx` around the `view`, `rightPanel`, `workspace-body`, and `ContextPanel` rendering
- Modify: `src/renderer/styles.css` around `.workspace-body`, `.context-panel`, and shared control rules
- Modify: `src/renderer/AppIcons.tsx` to add any missing dock icons (`chat`, `browser`, `terminal`, `files`, `changes`, `runs`, `artifacts`)

**Interfaces:**
- `DockPanelId = "chat" | "terminal" | "files" | "browser" | "changes" | "runs" | "artifacts"`.
- `RightDockProps` consumes `activePanel`, `onPanelChange`, `onClose`, `width`, `onWidthChange`, `isNarrow`, `projectId`, `sessionId`, language, Host request callback, and Host event subscription.
- `rightDock.ts` produces `normalizeDockPanel(value: unknown): DockPanelId | undefined`, `nextDockPanel(current, requested): DockPanelId | undefined`, and `DOCK_PANEL_ORDER` for persistence and keyboard tests.
- Existing `FileExplorer`, `TerminalPanel`, `BrowserPanel`, and `ArtifactPanel` are rendered through adapters so they continue to receive their current typed callbacks.

- [ ] **Step 1: Write the failing Dock state tests.**

```tsx
it("normalizes an invalid persisted panel to the first available panel", () => {
  expect(normalizeDockPanel("unknown")).toBeUndefined();
  expect(nextDockPanel(undefined, "files")).toBe("files");
});

it("renders a labelled rail and the selected panel", () => {
  const html = renderToStaticMarkup(
    <RightDock {...fixtureProps} activePanel="files" />,
  );
  expect(html).toContain('aria-label="Files"');
  expect(html).toContain("file-explorer");
});
```

- [ ] **Step 2: Run the focused test to verify it fails.**

Run: `npx vitest run tests/right-dock.test.tsx`

Expected: FAIL because `RightDock` and the reducer functions do not exist.

- [ ] **Step 3: Implement the dock reducer and component.**

Use a `rightDockPanel` localStorage key and a `rightDockWidth` key. Render a rail with icon buttons, one active panel, a shared header/close affordance, a resize handle, and a narrow-window backdrop. `chat` initially renders a compact transcript view using the selected session data and forwards sends through the existing `sendMessage` callback; all other panels use existing components or their typed adapters. Keep the old `rightPanel` state as a compatibility alias only until the Dock is wired at the App boundary.

- [ ] **Step 4: Move workspace rendering behind `RightDock`.**

Replace the inline `{rightPanel && ...}` branch in `App.tsx` with `RightDock`. Map existing Changes/Files/Runs/Artifacts panel behavior to the new IDs, add Terminal and Browser entries, and persist panel selection. Keep the left sidebar state and responsive overlay behavior unchanged. Update CSS so the center column shrinks before the dock and the dock overlays below 800px.

- [ ] **Step 5: Run focused tests and the existing panel tests.**

Run: `npx vitest run tests/right-dock.test.tsx tests/new-panels.test.tsx tests/ui-responsive.test.ts`

Expected: PASS, except the known stale terminal selector assertion, which is fixed in Task 2.

- [ ] **Step 6: Commit the layout slice.**

```powershell
git add src/renderer/RightDock.tsx src/renderer/rightDock.ts src/renderer/App.tsx src/renderer/styles.css src/renderer/AppIcons.tsx tests/right-dock.test.tsx
git commit -m "feat: add unified right workspace dock"
```

### Task 2: PTY terminal runtime and xterm renderer

**Files:**
- Modify: `package.json`, `package-lock.json`
- Modify: `src/runtime/terminal.ts`
- Modify: `src/runtime/host.ts` terminal dispatch and method validation
- Modify: `src/shared/contracts.ts` HostMethod and terminal event contracts
- Modify: `src/renderer/TerminalPanel.tsx`
- Modify: `src/renderer/styles.css` terminal styles
- Modify: `tests/terminal-service.test.ts`
- Modify: `tests/new-panels.test.tsx`
- Create: `tests/terminal-panel.test.tsx`

**Interfaces:**
- `TerminalService` accepts an injected `PtyFactory` and stores `IPty` sessions by terminal ID.
- `TerminalStartInput` remains `{ projectId, cwd, cols?, rows? }`; one-shot `command` is removed from the interactive UI path but retained in a separate test-only helper if existing callers need it.
- `TerminalEvent` emits `terminal.output` with `{ terminalId, text }` and `terminal.exit` with `{ terminalId, exitCode, signal? }`.
- Add HostMethod `terminalResize`; Host dispatch validates integer `cols`/`rows` and calls `TerminalService.resize`.

- [ ] **Step 1: Add failing PTY lifecycle tests with a fake factory.**

```ts
it("writes raw input and resizes the PTY", () => {
  const pty = fakePty();
  const service = new TerminalService(emit, () => pty);
  const { terminalId } = service.start({ projectId: "p", cwd: tmpdir(), cols: 80, rows: 24 });
  expect(service.write(terminalId, "\u0003")).toBe(true);
  service.resize(terminalId, 120, 40);
  expect(pty.writes).toEqual(["\u0003"]);
  expect(pty.resizes).toEqual([[120, 40]]);
});
```

- [ ] **Step 2: Run the terminal tests to verify the PTY expectations fail.**

Run: `npx vitest run tests/terminal-service.test.ts`

Expected: FAIL because the service currently stores `ChildProcess` pipes and has no resize method.

- [ ] **Step 3: Install and configure the native terminal dependencies.**

Run: `npm install node-pty @xterm/xterm @xterm/addon-fit`.

Keep `npmRebuild: false` in electron-builder and add the native module to the existing Electron rebuild script. Confirm TypeScript includes the package types before editing the service.

- [ ] **Step 4: Replace pipe sessions with PTY sessions.**

Spawn PowerShell on Windows and `$SHELL`/`/bin/bash` on Unix with `name: "xterm-256color"`, `cols`, `rows`, and project `cwd`. Forward `onData` in bounded chunks, call `onExit`, implement `write`, `resize`, `kill`, and `disposeAll`, and retain the existing four-session/output/input limits. Use `taskkill /pid /t /f` on Windows and `pty.kill()` elsewhere.

- [ ] **Step 5: Extend Host and shared contracts.**

Add `terminalResize` to `HostMethod`, validate it in the Host request schema, and route it to `TerminalService.resize`. Keep terminal events on the existing `RunEvent` event channel so the renderer needs no second event transport.

- [ ] **Step 6: Replace the primary textarea terminal UI with xterm.**

Create one xterm instance per tab, attach the fit addon, subscribe output by terminal ID, call `terminalWrite` from `onData`, call `terminalResize` from a `ResizeObserver`, and dispose the instance when a tab closes. Keep a labelled textarea fallback only when the xterm constructor fails. Add a session reconnect/error indicator and retain clear/kill/new-tab actions.

- [ ] **Step 7: Update tests and the stale selector.**

Change `tests/new-panels.test.tsx` to assert `<textarea ... disabled>` for a projectless terminal. Add renderer tests for terminal tab creation, raw `onData` forwarding, and resize calls using mocked xterm modules.

- [ ] **Step 8: Run the terminal verification.**

Run: `npx vitest run tests/terminal-service.test.ts tests/terminal-panel.test.tsx tests/new-panels.test.tsx`

Expected: PASS with PTY lifecycle, renderer interaction, and accessibility coverage.

- [ ] **Step 9: Commit the terminal slice.**

```powershell
git add package.json package-lock.json src/runtime/terminal.ts src/runtime/host.ts src/shared/contracts.ts src/renderer/TerminalPanel.tsx src/renderer/styles.css tests/terminal-service.test.ts tests/terminal-panel.test.tsx tests/new-panels.test.tsx
git commit -m "feat: add interactive pty terminals"
```

### Task 3: Native browser surface and Browser Dock

**Files:**
- Create: `src/desktop/browser-surface.ts`
- Modify: `src/desktop/main.ts`
- Modify: `src/desktop/preload.ts`
- Modify: `src/shared/contracts.ts`
- Modify: `src/renderer/BrowserPanel.tsx`
- Modify: `src/renderer/RightDock.tsx`
- Modify: `src/renderer/styles.css`
- Create: `tests/browser-surface.test.ts`
- Modify: `tests/browser-live.test.ts`

**Interfaces:**
- `BrowserSurfaceManager` exposes `createTab`, `selectTab`, `closeTab`, `navigate`, `goBack`, `goForward`, `reload`, `setBounds`, `setVisible`, and `dispose`.
- `BrowserTabState` is `{ id, url, title, loading, canGoBack, canGoForward, error? }`.
- Preload exposes `browserSurface` methods with typed arguments and `onBrowserSurfaceEvent(listener)`; no `webContents` or arbitrary JavaScript API is exposed.
- `BrowserPanel` consumes the surface API plus the existing Host `browserOpen/browserAction/browserClose` API for the AI preview state.

- [ ] **Step 1: Write URL policy and lifecycle tests.**

```ts
it("rejects javascript URLs and file paths outside the project root", () => {
  expect(() => validateBrowserTarget("javascript:alert(1)", root)).toThrow();
  expect(() => validateBrowserTarget(path.join(root, "..", "secret.html"), root)).toThrow();
});

it("creates, selects, and closes tab state", () => {
  const manager = new BrowserSurfaceManager(fakeWindow(), root);
  const first = manager.createTab("https://example.com");
  const second = manager.createTab("https://example.org");
  manager.selectTab(first.id);
  manager.closeTab(second.id);
  expect(manager.state()).toMatchObject({ activeTabId: first.id, tabs: [first] });
});
```

- [ ] **Step 2: Run the browser surface tests to verify they fail.**

Run: `npx vitest run tests/browser-surface.test.ts`

Expected: FAIL because the manager and URL validator do not exist.

- [ ] **Step 3: Implement the main-process `BrowserSurfaceManager`.**

Create sandboxed `WebContentsView` instances with context isolation and no Node integration. Validate `http`, `https`, and project-root-contained `file` URLs before `loadURL`. Intercept popup requests and navigation redirects, update tab state from `did-start-loading`, `did-stop-loading`, `page-title-updated`, `did-navigate`, and `did-fail-load`, and send typed events to the trusted renderer. Attach/detach views through `mainWindow.contentView` and apply bounds in window coordinates.

- [ ] **Step 4: Add narrow preload/main IPC methods.**

Register trusted IPC handlers in `main.ts` for browser surface commands and forward state events. Add preload wrappers and shared types. On window close or app quit, call `BrowserSurfaceManager.dispose` and remove all views.

- [ ] **Step 5: Wire Browser Dock controls.**

Render tab strip, address input, back/forward/reload buttons, new/close tab buttons, loading state, and an error row. A `ResizeObserver` reports the browser content rectangle to the main process. Show a segmented `Web view`/`AI preview` mode; AI preview continues to call the Host `BrowserManager` and only accepts validated JPEG data URLs.

- [ ] **Step 6: Run browser tests and compile.**

Run: `npx vitest run tests/browser-surface.test.ts tests/browser-live.test.ts && npm run typecheck`

Expected: PASS; disallowed navigation never reaches `loadURL`, and the renderer has no remote-page execution API.

- [ ] **Step 7: Commit the browser slice.**

```powershell
git add src/desktop/browser-surface.ts src/desktop/main.ts src/desktop/preload.ts src/shared/contracts.ts src/renderer/BrowserPanel.tsx src/renderer/RightDock.tsx src/renderer/styles.css tests/browser-surface.test.ts tests/browser-live.test.ts
git commit -m "feat: add native browser workspace surface"
```

### Task 4: File explorer, model picker, and shared panel styling

**Files:**
- Create: `src/renderer/workspacePrimitives.tsx`
- Modify: `src/runtime/host.ts` with `listProjectTree`
- Modify: `src/shared/contracts.ts`
- Modify: `src/renderer/FileExplorer.tsx`
- Modify: `src/renderer/ModelPicker.tsx`
- Modify: `src/renderer/App.tsx` top-bar model switcher and composer integration
- Modify: `src/renderer/styles.css`
- Create: `tests/project-tree.test.ts`
- Create: `tests/model-picker.test.tsx`
- Modify: `tests/file-explorer.test.ts`

**Interfaces:**
- `ProjectTreeEntry` is `{ path, kind: "file" | "directory", size?: number, gitStatus?: "modified" | "added" | "deleted" | "untracked" | "ignored" }`.
- HostMethod `listProjectTree` accepts `{ projectId }` and returns `ProjectTreeEntry[]`; `listProjectFiles` remains a string-only compatibility endpoint.
- `ModelPicker` accepts `providers`, `activeId`, `language`, `label`, optional `onOpenManagement`, and `onChange`; it exposes a listbox with a roving active option.

- [ ] **Step 1: Write failing tree and picker interaction tests.**

```ts
it("keeps directories first and preserves Git status", () => {
  expect(buildProjectTree([{ path: "src/a.ts", kind: "file", gitStatus: "modified" }, { path: "src", kind: "directory" }])[0]?.kind).toBe("directory");
});

it("selects a model with ArrowDown and Enter", () => {
  const user = userEvent.setup();
  render(<ModelPicker {...fixtureProps} />);
  user.click(screen.getByRole("button", { name: /select model/i }));
  user.keyboard("{ArrowDown}{Enter}");
  expect(onChange).toHaveBeenCalledWith("provider-2");
});
```

- [ ] **Step 2: Run the focused tests to verify they fail.**

Run: `npx vitest run tests/project-tree.test.ts tests/model-picker.test.tsx tests/file-explorer.test.ts`

Expected: FAIL because the metadata endpoint, shared tree builder, and picker keyboard handling are not present.

- [ ] **Step 3: Add the Host project-tree endpoint.**

Walk the existing bounded project file list, classify directories and files, collect size and Git status, cap results at 20,000 entries, and return relative POSIX paths. Preserve the existing traversal skip list and reject paths outside the project root.

- [ ] **Step 4: Upgrade `FileExplorer`.**

Use the metadata endpoint, add persistent expanded-folder state, breadcrumbs, keyboard focus, status glyphs, search result count, copy-path/reveal actions, file size and line count, wrap control, and stale-data loading/error states. Keep binary refusal and the 512 KiB read cap. Route operating-system reveal through a new safe main/preload method rather than exposing shell access.

- [ ] **Step 5: Upgrade `ModelPicker` and replace the native top-bar select.**

Implement search, Arrow/Home/End/Enter/Escape handling, active option scroll-into-view, capability badges, context-window text, and a Settings > Models action. Use the component in both top bar and composer; preserve the existing `selectProvider` persistence callback.

- [ ] **Step 6: Add shared panel primitives and token cleanup.**

Move repeated panel header/button/empty-state styles into `workspacePrimitives.tsx` and CSS variables. Normalize dock, file, model, composer, and terminal control heights to the same token. Keep dark and light contrast checks passing and avoid introducing a new color family or gradients.

- [ ] **Step 7: Run focused UI tests.**

Run: `npx vitest run tests/project-tree.test.ts tests/model-picker.test.tsx tests/file-explorer.test.ts tests/appearance-contrast.test.ts`

Expected: PASS with keyboard and responsive style coverage.

- [ ] **Step 8: Commit the file/model slice.**

```powershell
git add src/renderer/workspacePrimitives.tsx src/runtime/host.ts src/shared/contracts.ts src/renderer/FileExplorer.tsx src/renderer/ModelPicker.tsx src/renderer/App.tsx src/renderer/styles.css tests/project-tree.test.ts tests/model-picker.test.tsx tests/file-explorer.test.ts
git commit -m "feat: refine project and model workspace panels"
```

### Task 5: Persisted per-run change summaries

**Files:**
- Modify: `src/runtime/store.ts` schema and run accessors
- Modify: `src/runtime/git.ts`
- Modify: `src/runtime/host.ts`
- Modify: `src/runtime/agent-engine.ts`
- Modify: `src/shared/contracts.ts`
- Modify: `src/renderer/App.tsx`
- Modify: `src/renderer/conversation.ts`
- Modify: `src/renderer/styles.css`
- Create: `tests/run-changes.test.ts`
- Modify: `tests/conversation.test.ts`

**Interfaces:**
- `RunChange` is `{ path: string, status: "modified" | "added" | "deleted" | "untracked", added: number, removed: number }`.
- `RuntimeStore.recordRunChanges(runId, changes)` persists rows in `run_changes`; `listRunChanges(runId?)` returns grouped changes.
- `collectRunChanges(rootPath, baseline, git)` returns bounded `RunChange[]` and counts untracked lines as additions.
- Run events add `run.changes` with `{ changes: RunChange[] }`; `RunSummary` gains optional `changes`.

- [ ] **Step 1: Write temporary Git repository tests.**

```ts
it("reports an edit, a new file, and a deletion with line counts", async () => {
  const baseline = await captureRunBaseline(root);
  await writeFile(join(root, "edited.ts"), "one\ntwo\nthree\n");
  await writeFile(join(root, "new.ts"), "a\nb\n");
  await rm(join(root, "deleted.ts"));
  const changes = await collectRunChanges(root, baseline);
  expect(changes).toEqual(expect.arrayContaining([
    { path: "edited.ts", status: "modified", added: 2, removed: 1 },
    { path: "new.ts", status: "untracked", added: 2, removed: 0 },
    { path: "deleted.ts", status: "deleted", added: 0, removed: 1 },
  ]));
});
```

- [ ] **Step 2: Run the test to verify it fails.**

Run: `npx vitest run tests/run-changes.test.ts`

Expected: FAIL because the baseline collector and persistence table do not exist.

- [ ] **Step 3: Add the additive `run_changes` schema and store methods.**

Create the table with `run_id`, `path`, `status`, `added`, and `removed` columns and a unique `(run_id, path)` key. Add indexes by run ID and load the rows into `RunSummary` without changing existing run rows.

- [ ] **Step 4: Implement baseline and delta collection.**

Capture tracked status and file line signatures before `AgentEngine.start`. After every terminal run state, call the collector once, include tracked/staged diff numstat, count bounded untracked files, and tolerate non-Git projects by returning an empty list. Store and emit the result even for failed/cancelled runs.

- [ ] **Step 5: Render the persisted summary.**

Extend transcript grouping to accept a run change map. Render a compact per-turn summary after the assistant message with total file count and added/removed totals, then expandable rows. Keep existing `parseToolCall` extraction for old sessions with no stored rows. Refresh the Changes Dock from the same persisted data.

- [ ] **Step 6: Run focused tests.**

Run: `npx vitest run tests/run-changes.test.ts tests/conversation.test.ts tests/message-window.test.ts`

Expected: PASS for Git changes, failed-run persistence, historical fallback, and grouped rendering.

- [ ] **Step 7: Commit the change-summary slice.**

```powershell
git add src/runtime/store.ts src/runtime/git.ts src/runtime/host.ts src/runtime/agent-engine.ts src/shared/contracts.ts src/renderer/App.tsx src/renderer/conversation.ts src/renderer/styles.css tests/run-changes.test.ts tests/conversation.test.ts
git commit -m "feat: persist per-run file change summaries"
```

### Task 6: Image thumbnails and model attachment delivery

**Files:**
- Modify: `src/shared/contracts.ts`
- Modify: `src/runtime/store.ts`
- Modify: `src/runtime/attachments.ts`
- Modify: `src/runtime/host.ts`
- Modify: `src/runtime/agent-engine.ts`
- Modify: `src/runtime/pi-adapter.ts` only if its typed run options need a narrowed image block type
- Modify: `src/renderer/App.tsx`
- Modify: `src/renderer/composerInput.ts`
- Modify: `src/renderer/MarkdownMessage.tsx` if message attachment rendering is added
- Modify: `src/renderer/styles.css`
- Create: `tests/attachment-flow.test.ts`
- Modify: `tests/browser-attachment.test.ts`
- Modify: `tests/composer-input.test.ts`

**Interfaces:**
- `ComposerAttachment` is `{ id: string, name: string, mimeType: string, sizeBytes: number, previewUrl: string }`.
- `sendMessage` accepts optional `attachmentIds: string[]`; Host returns a capability error before creating a run if the provider cannot accept images.
- `AttachmentService.readImage(id)` returns `{ id, name, mimeType, dataBase64, sizeBytes }` after ownership and hash checks.
- `AgentEngine.start` and `runWithPi` accept image blocks shaped as `{ type: "image", data: string, mimeType: string }`.

- [ ] **Step 1: Write attachment-flow tests.**

```ts
it("shows a pasted thumbnail and removes it without sending the id", async () => {
  const result = await attachComposerImage(pngFile, host);
  expect(result.previewUrl).toMatch(/^blob:/);
  removeComposerAttachment(result.id);
  expect(buildSendParams("look", attachments)).toEqual({ prompt: "look" });
});

it("passes owned images to Pi and rejects an unsupported provider", async () => {
  await expect(host.sendMessage({ attachmentIds: [owned.id], providerId: "text-only" })).rejects.toThrow(/image/i);
  const blocks = await host.resolveImageBlocks({ attachmentIds: [owned.id], providerId: "vision" });
  expect(blocks[0]).toMatchObject({ type: "image", mimeType: "image/png" });
});
```

- [ ] **Step 2: Run the focused tests to verify they fail.**

Run: `npx vitest run tests/attachment-flow.test.ts tests/composer-input.test.ts`

Expected: FAIL because attachments are currently stored as names and are not included in `sendMessage`.

- [ ] **Step 3: Add attachment ownership/link methods.**

Add a `message_attachments` table keyed by message ID and attachment ID. Add `readImage` with the existing hash verification and 25 MB limit. Keep raw base64 out of the message table and return metadata for the renderer.

- [ ] **Step 4: Thread attachment IDs through Host and AgentEngine.**

Validate each ID belongs to the selected session or project, resolve image blocks before a run is created, pass them to `PiAdapter.run({ message, images })`, and link the IDs to the persisted user message. Do not start a run when the provider capability is `images: false`.

- [ ] **Step 5: Implement stable composer thumbnails.**

Change `attachedFiles` to `ComposerAttachment[]`, create object URLs immediately for paste/drop, save the attachment record, revoke URLs on removal/unmount, and render a fixed-height thumbnail strip with remove buttons and upload errors. Include IDs in normal sends and queued follow-ups, and clear only after the Host accepts the message.

- [ ] **Step 6: Render attachment metadata after refresh.**

Load attachment summaries for the selected session and render safe image thumbnails in user message rows when data is available. Use a placeholder for unavailable or truncated data; never inject arbitrary MIME types or URLs.

- [ ] **Step 7: Run focused tests.**

Run: `npx vitest run tests/attachment-flow.test.ts tests/browser-attachment.test.ts tests/composer-input.test.ts tests/new-panels.test.tsx`

Expected: PASS for paste/drop, removal, ownership, hash validation, capability rejection, and Pi image blocks.

- [ ] **Step 8: Commit the attachment slice.**

```powershell
git add src/shared/contracts.ts src/runtime/store.ts src/runtime/attachments.ts src/runtime/host.ts src/runtime/agent-engine.ts src/runtime/pi-adapter.ts src/renderer/App.tsx src/renderer/composerInput.ts src/renderer/MarkdownMessage.tsx src/renderer/styles.css tests/attachment-flow.test.ts tests/browser-attachment.test.ts tests/composer-input.test.ts
git commit -m "feat: deliver image attachments with composer previews"
```

### Task 7: Integration polish, accessibility, and packaging verification

**Files:**
- Modify: `src/renderer/App.tsx`
- Modify: `src/renderer/RightDock.tsx`
- Modify: `src/renderer/BrowserPanel.tsx`
- Modify: `src/renderer/TerminalPanel.tsx`
- Modify: `src/renderer/FileExplorer.tsx`
- Modify: `src/renderer/ModelPicker.tsx`
- Modify: `src/renderer/styles.css`
- Modify: `README.md` with user-visible panel shortcuts and native dependency notes
- Create: `tests/workspace-integration.test.tsx`

- [ ] **Step 1: Add integration assertions for the complete workspace.**

Render the App with the browser fallback API and assert that the Dock can switch through Files, Terminal, Browser, Changes, and Artifacts without replacing the center transcript. Assert that a narrow viewport renders a backdrop and that every icon-only button has an accessible name.

- [ ] **Step 2: Run the integration test to verify any remaining gaps.**

Run: `npx vitest run tests/workspace-integration.test.tsx`

Expected: FAIL only for controls not yet wired or labels not yet present.

- [ ] **Step 3: Perform the visual and accessibility pass.**

Normalize all shared controls to the tokenized heights and spacing, remove duplicate native selects and panel borders, verify text truncation, add tooltips to unfamiliar icons, and preserve both dark and light contrast. Check the 1024x680 minimum window and a 390px narrow layout for overlap or clipped text.

- [ ] **Step 4: Run the full verification suite.**

Run in this order:

```powershell
npm run typecheck
npm run lint
npm test
npm run build
npm run rebuild:electron
npm run verify:packaged-host
```

Expected: every command exits 0. If Electron rebuild changes the local Node ABI, run `npm run rebuild:node` before any subsequent Node-only test run.

- [ ] **Step 5: Inspect the packaged app.**

Build the Windows installer with `npm run package`, launch it in a clean test profile, verify the Host starts, create a project terminal, open a native browser tab, paste an image, run a model turn, and confirm the per-turn change summary survives relaunch. Record the installer path and any platform limitations in the final report.

- [ ] **Step 6: Commit the integration slice.**

```powershell
git add src/renderer/App.tsx src/renderer/RightDock.tsx src/renderer/BrowserPanel.tsx src/renderer/TerminalPanel.tsx src/renderer/FileExplorer.tsx src/renderer/ModelPicker.tsx src/renderer/styles.css README.md tests/workspace-integration.test.tsx
git commit -m "chore: verify unified workspace surfaces"
```

## Plan Self-Review

- **Spec coverage:** Layout and styling are Task 1 and Task 7; PTY behavior is Task 2; native browser and AI preview are Task 3; file/model UI is Task 4; persisted changes are Task 5; attachments are Task 6; packaging and regression gates are Task 7.
- **Placeholder scan:** No `TODO`, `TBD`, or deferred implementation step is used. Every task identifies concrete files, interfaces, tests, commands, and expected outcomes.
- **Type consistency:** `DockPanelId`, `ProjectTreeEntry`, `RunChange`, and `ComposerAttachment` are defined before consumers. `terminalResize` is added before the renderer calls it. Browser surface methods are introduced in the manager before preload and panel wiring.
- **Review focus coverage:** The five failure modes in the Review Focus section have dedicated tests in Tasks 1, 2, 3, 5, and 6.

