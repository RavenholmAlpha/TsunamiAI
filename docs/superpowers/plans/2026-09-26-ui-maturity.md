# TSUNAMI UI Maturity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make TSUNAMI feel like a mature desktop coding harness while preserving its existing warm-gray/dark surfaces, teal accent, compact density, TSUNAMI wordmark, and Windows-first shell.

**Architecture:** Keep the current shell and visual language. Add a small token layer and shared UI primitives, then improve the first-run workspace, navigation hierarchy, state visibility, localization, accessibility, and responsive behavior without introducing a new visual theme or dashboard aesthetic.

**Tech Stack:** React, TypeScript, Electron, CSS, Vitest, Playwright.

**Spec:** The current UI audit in the preceding conversation and `frontend-skill` utility-app guidance.

## Global Constraints

- Preserve the existing warm neutral palette, teal accent, TSUNAMI wordmark, titlebar, project tree, and compact desktop density.
- Do not add gradients, image-led marketing sections, dashboard card mosaics, or a second accent color.
- All user-visible text in product surfaces must use the existing Chinese/English copy system.
- Renderer remains presentation-only and continues to call Host through `window.tsunami`.
- Keep the app usable at 1280×800 and 1440×900, at 125% DPI, and with reduced-motion preferences.

## Review Focus

- A new user can identify the next action from the first screen without reading a marketing paragraph.
- Run, approval, waiting, failed, and disconnected states remain visible without relying on color alone.
- Chinese and English labels stay consistent across new and existing panels.
- Narrow desktop widths collapse Inspector/sidebar predictably without clipping Composer controls.
- Keyboard and screen-reader users can reach navigation, Composer, approvals, dialogs, and destructive actions.

### Task 1: Design tokens and shared primitives

**Files:** `src/renderer/styles.css`, new `src/renderer/ui/`

- [ ] Add aliases for `--border`, elevated surfaces, focus ring, semantic status colors, spacing, radii, and typography.
- [ ] Add shared `Button`, `IconButton`, `PanelHeader`, `ListRow`, `StatusBadge`, `EmptyState`, and `ConfirmDialog` primitives without changing the palette.
- [ ] Add tests for status labels, focus classes, and empty-state variants.

### Task 2: Shell and information hierarchy

**Files:** `src/renderer/App.tsx`, new `src/renderer/shell/`, `src/renderer/styles.css`

- [ ] Group navigation into Workspace, Automations, Integrations, Library, and Settings while retaining current entry points.
- [ ] Keep project/session tree as the primary left navigation and right Inspector as contextual tabs.
- [ ] Add a reusable Run Status Bar and Approval Center entry.
- [ ] Add keyboard navigation and focus-visible behavior for the shell.

### Task 3: First-run and Composer hierarchy

**Files:** `src/renderer/App.tsx`, `src/renderer/styles.css`, tests

- [ ] Replace the large empty-state slogan with a compact three-step setup flow while retaining the TSUNAMI wordmark.
- [ ] Simplify Composer into input, primary controls, and an expandable advanced row.
- [ ] Preserve slash commands, mode, permission, model, attachments, context meter, and IME handling.
- [ ] Add tests for setup states and disabled/ready Composer states.

### Task 4: Localization, state visibility, responsive and accessibility pass

**Files:** `src/renderer/App.tsx`, `src/renderer/McpSettings.tsx`, `src/renderer/GoalPanel.tsx`, `src/renderer/SchedulePanel.tsx`, `src/renderer/MemoryPanel.tsx`, `src/renderer/BrowserPanel.tsx`, `src/renderer/styles.css`

- [ ] Move hard-coded English in product panels into the existing copy map.
- [ ] Give run, approval, waiting, error, and connection states text plus icons, not color alone.
- [ ] Define sidebar/Inspector collapse breakpoints for 1280×800, 1024×768, and narrow windows.
- [ ] Add reduced-motion, focus trap, ESC close, minimum target size, and semantic labels.
- [ ] Run renderer tests, typecheck, Biome, renderer build, and Electron screenshots.

### Task 5: Run orientation bar and shell state visibility

**Files:** `src/renderer/App.tsx`, `src/renderer/styles.css`, renderer tests

- [x] Add a persistent run status strip below the topbar with running/waiting state, model, tokens, approval target, Run details, and Stop action.
- [x] Keep the strip in the existing surface hierarchy and teal/warning semantics.
- [x] Verify it renders only when a run or approval is active and remains usable at narrow widths.
