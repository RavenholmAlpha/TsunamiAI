# TSUNAMI Workspace Surfaces Upgrade

**Date:** 2026-09-28  
**Status:** Proposed design, approved in conversation for planning  
**Scope:** Renderer workspace composition, terminal runtime, browser surface, file explorer, model selection, turn change summaries, and image attachments

## 1. Intent and Success Criteria

TSUNAMI should feel like a compact coding workbench rather than a set of disconnected panels. A user must be able to keep a project conversation open while switching to a real project terminal, browsing files, inspecting a web page, or checking run changes without losing context.

The success criteria are:

- Opening a terminal from a project starts a real PTY in that project's root directory. Multiple terminals remain available in tabs, accept raw interactive input, resize correctly, and clean up when closed.
- A right-side dock can switch between chat, terminal, files, browser, changes, run details, and attachments. The dock has one sizing, focus, close, and responsive behavior across all panel types.
- The browser panel contains a real in-app web view backed by Electron `WebContentsView`. It supports navigation, back/forward, reload, tabs, local project previews, and safe external web navigation. The existing Host browser automation remains available to the agent for snapshots, actions, diagnostics, and screenshots.
- Files have a searchable, keyboard-accessible tree with status markers, a read-only preview, path actions, and stable loading/error states.
- Model selection is a reusable searchable popover with keyboard navigation, provider/model identity, capability indicators, and a clear route to model management. The same component is used in the top bar and composer.
- Each completed run shows the files changed in that turn and added/removed line counts. The summary survives refresh and is not dependent only on a transient renderer event.
- Pasted or dropped images show thumbnails before sending, can be removed, are stored through the attachment service, and are passed to image-capable models as image content.
- The visual system uses one compact dark-first workbench language with shared control heights, spacing, icon buttons, focus treatment, and panel headers. The existing light theme continues to work through the same tokens.

## 2. Existing Boundaries to Preserve

The existing process boundaries remain:

1. The Electron main process owns the window, trusted renderer IPC, tray, and native views.
2. The Runtime Host owns projects, sessions, model runs, tools, Git, Playwright browser automation, terminal lifetime, and persistence.
3. The React renderer owns layout state, local interaction state, and presentation.

The upgrade adds narrow contracts at those boundaries rather than moving credentials, arbitrary shell execution, or untrusted page code into the renderer. Existing `TerminalService`, `BrowserManager`, `FileExplorer`, `ModelPicker`, and conversation grouping utilities remain compatible where practical.

## 3. Workspace Composition

### 3.1 Layout model

The workspace becomes a three-region layout:

- **Left navigation:** existing activity bar and project/session tree. It remains resizable and becomes an overlay on narrow windows.
- **Center work area:** conversation transcript and composer. The center keeps ownership of the selected project/session and remains usable when a dock panel is open.
- **Right Dock:** a persistent rail plus one active panel. The rail uses icon buttons with tooltips and status badges. The active panel has a shared header, close button, and resize handle.

Dock panel IDs are `chat`, `terminal`, `files`, `browser`, `changes`, `runs`, and `artifacts`. The selected panel and width are persisted per installation, while a missing project automatically disables project-scoped panels and presents an actionable empty state. On narrow windows the dock is an overlay with a backdrop and Escape-to-close behavior.

The Dock is a renderer-only orchestrator. Panels communicate through typed callbacks for Host requests and event subscription; they do not call Electron or the Runtime Host directly. This keeps the panel UI testable and prevents panel-specific IPC from spreading through `App.tsx`.

### 3.2 Shared visual language

Add a small set of shared renderer primitives and tokens:

- `PanelHeader`, `IconButton`, `ToolbarButton`, `SegmentedControl`, `StatusDot`, `EmptyState`, and `ResizeHandle`.
- Tokens for surface levels, border contrast, text hierarchy, accent/state colors, control heights, radii, and spacing.
- One focus ring and one disabled treatment for buttons, inputs, selects, terminal controls, and dock items.
- Icon-only controls use the existing `AppIcon` set and always expose an accessible label and tooltip. Text is reserved for clear commands and panel titles.

The CSS should favor layout bands, dividers, and dense lists over nested cards. No new gradients or decorative surfaces are needed for the workbench.

## 4. Terminal Architecture

### 4.1 Runtime

Replace pipe-based shell sessions with `node-pty`. `TerminalService` owns a bounded map of PTY sessions. A session starts with the selected project's root as `cwd`, the platform shell as the executable, and the requested columns/rows. PTY output is emitted as raw text chunks; exit and error events include the terminal ID and project ID.

Extend the Host contract with:

- `terminalStart({ projectId, cols, rows })`
- `terminalWrite({ terminalId, data })`
- `terminalResize({ terminalId, cols, rows })`
- `terminalKill({ terminalId })`

The service enforces input/output/session limits, validates the project through the Host, kills process trees on Windows, and disposes all PTYs on Host shutdown. Tests inject a small PTY factory so lifecycle and bounds can be tested without depending on a specific interactive shell.

### 4.2 Renderer

Use `@xterm/xterm` with its fit addon inside `TerminalPanel`. Each tab owns an xterm instance and subscribes to events by terminal ID. `onData` writes raw bytes immediately, so prompts, Ctrl-C, arrow keys, ANSI colors, and full-screen programs work. Resize observers call `terminalResize` after fitting. New, close, kill, clear, and reconnect states are explicit. The old line-oriented textarea remains only as a fallback if xterm cannot initialize, and it is not the primary terminal path.

## 5. Browser Architecture

### 5.1 User-facing web view

The Electron main process owns a `BrowserSurfaceManager` with one `WebContentsView` per browser tab. Views are attached to the main `BrowserWindow` only while the browser dock is active, and their bounds are synchronized from a renderer `ResizeObserver` through narrow preload methods. The renderer never receives a `webContents` object and never enables Node integration for remote pages.

The browser IPC surface includes create/select/close tab, navigate, back, forward, reload, and set bounds. Main-process validation allows `http:`, `https:`, and project-contained `file:` URLs. New-window requests are converted into a new tab only after the same validation. Navigation state, title, loading state, and errors are sent back as typed events. A browser tab uses an isolated persistent partition so ordinary web storage survives app restarts without sharing TSUNAMI credentials.

### 5.2 Agent browser tools

The existing Runtime Host `BrowserManager` remains the agent-facing automation backend. It continues to provide typed `open`, `navigate`, `click`, `fill`, `wait`, `snapshot`, `content`, `frame`, and `screenshot` actions with URL validation and diagnostics. The Browser Dock has two clearly labelled states: the user web view and the agent preview. When the agent uses the Host browser, the dock can show its latest safe JPEG frame and diagnostics without exposing arbitrary page script execution to the renderer.

This keeps the AI tool loop independent from the UI view while making its visual result available in the same workbench. The two backends do not silently share cookies or DOM state.

## 6. File Explorer

Keep `listProjectFiles` as the lightweight path API used by mentions. Add a project-tree response for the dock that includes path, kind, size, and Git status where available. The tree is folders-first, searchable, keyboard navigable, and preserves expanded folders per project. Refresh is cancellable and shows stale data while a new listing is loading.

The preview header shows the relative path, language, byte size, line count, truncation state, and actions for copy path and reveal in the operating system. Binary files remain metadata-only. The viewer stays read-only; editing remains the agent's responsibility through the existing tools and diff view. Errors are local to the panel and do not replace the conversation.

## 7. Model Picker

Replace the remaining native quick-switch select with the shared `ModelPicker`. It groups enabled providers by protocol, supports type-to-search and Arrow/Home/End/Enter/Escape navigation, and marks the active model with a check state. Each option shows provider name, model ID, context window when known, image/tool/reasoning capabilities, and cached quota status when available. Opening the picker may refresh quota in the background but never blocks selection.

The top bar and composer use the same component and selection callback. A management action opens Settings > Models. The picker remains usable with no provider by showing a compact configuration action instead of an empty popover.

## 8. Run Changes and Conversation Presentation

At run start, the Host records a bounded working-tree baseline. When a run finishes, fails, or is cancelled, it computes the delta using Git numstat plus bounded line counts for new untracked files. The result is stored in an additive `run_changes` table keyed by run ID and emitted as a `run.changes` event. Stored rows contain relative path, status, added lines, and removed lines; file contents are not copied into the database.

`RunSummary` and the renderer snapshot gain an optional change summary. The conversation renders a compact per-turn row after the assistant response with total files, `+added`, `-removed`, and expandable file details. Existing tool-call diff parsing remains as a fallback for historical runs without persisted summaries. Changes also feed the Changes Dock and refresh its Git status badge.

## 9. Image Attachments

The composer tracks attachments as `{ id, name, mimeType, sizeBytes, previewUrl }` instead of names alone. Pasted and dropped images are validated client-side for type and size, converted to a short-lived object URL for the thumbnail, and saved through `attachData`. Each thumbnail has a remove button, accessible name, loading/error state, and a stable layout that cannot resize the composer unexpectedly.

Sending includes `attachmentIds`. The Host validates that each attachment belongs to the selected session or project, reads image bytes through `AttachmentService`, and passes Pi image blocks (`type: image`, base64 data, MIME type) to `PiAdapter.run`. Unsupported providers receive a clear capability error before a run starts. The link between the user message and attachments is persisted so the transcript can render image metadata after refresh without putting raw base64 in the message table.

## 10. Security and Failure Handling

- All new Host and preload methods validate method names, object shapes, IDs, bounds, and project ownership.
- PTY commands are raw interactive input from the user, while agent shell tools continue to use the existing approval policy. Terminal output is capped in memory and never interpreted as HTML.
- Remote browser content runs in a sandboxed, isolated `WebContentsView`. The renderer cannot execute remote page JavaScript or access its storage. Navigation and file paths are validated in the main process.
- Attachment reads verify the persisted content hash and enforce the existing size/type limits.
- Dock panels show per-panel errors with retry actions. A failed native view or PTY does not take down the React shell; the existing error boundary remains the last line of defense.

## 11. Testing and Packaging

Add focused tests for:

- PTY session start/write/resize/kill/dispose and process-tree cleanup behavior.
- Dock reducer state, responsive overlay behavior, panel focus, and persisted selection.
- Browser URL policy, tab lifecycle, bounds synchronization, and main-process navigation blocking.
- File tree metadata and keyboard filtering.
- Model picker search and keyboard selection.
- Run-change collection for modified, staged, deleted, and untracked files.
- Attachment thumbnail state, removal, ownership validation, and image blocks passed to Pi.
- Per-turn change rendering and historical fallback behavior.

Verification runs `npm run typecheck`, `npm run lint`, the focused tests, the full Vitest suite, `npm run build`, and the packaged Host smoke test. Packaging runs `npm run rebuild:electron` before `electron-builder`; native `node-pty` and `better-sqlite3` modules must both be rebuilt for the Electron ABI. The stale terminal test assertion will be updated to check the command textarea rather than an input element.

## 12. Delivery Order

Implementation is staged to keep each boundary reviewable:

1. Shared Dock shell, tokens, and panel state with existing panels moved behind it.
2. PTY runtime and xterm terminal, including resize and lifecycle tests.
3. Native BrowserSurfaceManager and Browser Dock controls; retain and expose Host AI preview.
4. File explorer and model picker UI upgrades.
5. Persisted run change summaries and conversation rendering.
6. Attachment thumbnails, ownership links, and image delivery to Pi.
7. Full visual pass, accessibility checks, regression suite, build, and installer verification.

The rollout does not remove the existing Playwright browser API, file mention API, or agent tool approval semantics. Each stage can be disabled behind a capability check if the host or packaged runtime is missing a required native dependency.

