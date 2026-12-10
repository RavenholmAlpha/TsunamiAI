/** A file open in the editor. `text`/`mtimeMs` describe the copy on disk. */
export interface OpenDoc {
  path: string;
  text: string;
  truncated: boolean;
  size: number;
  mtimeMs: number;
  /** Bumped when `text` was re-read from disk and the editor must reload it. */
  revision: number;
  dirty: boolean;
}

export interface ProjectEditorState {
  docs: OpenDoc[];
  active?: string;
}

// Lives outside React so switching dock panels or projects (which unmounts
// the explorer) keeps open tabs; Monaco models persist the unsaved text.
const states = new Map<string, ProjectEditorState>();

export function loadEditorState(projectId: string): ProjectEditorState {
  return states.get(projectId) ?? { docs: [] };
}

export function saveEditorState(
  projectId: string,
  state: ProjectEditorState,
): void {
  states.set(projectId, state);
}

export function hasUnsavedDocs(): boolean {
  for (const state of states.values())
    if (state.docs.some((doc) => doc.dirty)) return true;
  return false;
}
