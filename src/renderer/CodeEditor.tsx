import { useEffect, useRef } from "react";
import { monaco } from "./monacoSetup";

export interface CodeEditorProps {
  projectId: string;
  path: string;
  /** Text on disk; applied to the model when `revision` changes. */
  text: string;
  revision: number;
  readOnly: boolean;
  wrap: boolean;
  onDirtyChange(path: string, dirty: boolean): void;
  onSave(path: string, text: string): Promise<boolean>;
}

/** Alternative version id of each model at its last load/save. */
const savedVersions = new Map<string, number>();
const loadedRevisions = new Map<string, number>();

export function modelUri(projectId: string, path: string): monaco.Uri {
  return monaco.Uri.from({
    scheme: "file",
    path: `/${encodeURIComponent(projectId)}/${path}`,
  });
}

/** Dispose the model of a closed tab so its unsaved text is dropped. */
export function disposeModel(projectId: string, path: string): void {
  const uri = modelUri(projectId, path);
  monaco.editor.getModel(uri)?.dispose();
  savedVersions.delete(uri.toString());
  loadedRevisions.delete(uri.toString());
}

/**
 * Record that `savedText` is now on disk. Returns true when the model still
 * holds exactly that text (i.e. it is clean).
 */
export function markModelSaved(
  projectId: string,
  path: string,
  savedText: string,
): boolean {
  const model = monaco.editor.getModel(modelUri(projectId, path));
  if (!model || model.getValue() !== savedText) return false;
  savedVersions.set(model.uri.toString(), model.getAlternativeVersionId());
  return true;
}

function currentTheme(): string {
  return document.documentElement.dataset.theme === "dark" ? "vs-dark" : "vs";
}

export default function CodeEditor({
  projectId,
  path,
  text,
  revision,
  readOnly,
  wrap,
  onDirtyChange,
  onSave,
}: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor>(undefined);
  const callbacks = useRef({ onDirtyChange, onSave });
  callbacks.current = { onDirtyChange, onSave };

  useEffect(() => {
    if (!hostRef.current) return;
    const editor = monaco.editor.create(hostRef.current, {
      automaticLayout: true,
      fontFamily: "'Cascadia Code', Consolas, 'Courier New', monospace",
      fontSize: 13,
      minimap: { enabled: true },
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      renderWhitespace: "selection",
      bracketPairColorization: { enabled: true },
      guides: { bracketPairs: true, indentation: true },
      stickyScroll: { enabled: true },
      theme: currentTheme(),
    });
    editorRef.current = editor;
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      const model = editor.getModel();
      if (!model || editor.getOption(monaco.editor.EditorOption.readOnly))
        return;
      const key = model.uri.toString();
      const version = model.getAlternativeVersionId();
      const value = model.getValue();
      const docPath = decodeURIComponent(
        model.uri.path.split("/").slice(2).join("/"),
      );
      void callbacks.current.onSave(docPath, value).then((ok) => {
        if (!ok || model.isDisposed()) return;
        savedVersions.set(key, version);
        callbacks.current.onDirtyChange(
          docPath,
          model.getAlternativeVersionId() !== version,
        );
      });
    });
    const themeObserver = new MutationObserver(() =>
      monaco.editor.setTheme(currentTheme()),
    );
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => {
      themeObserver.disconnect();
      editor.dispose();
      editorRef.current = undefined;
    };
  }, []);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const uri = modelUri(projectId, path);
    const key = uri.toString();
    let model = monaco.editor.getModel(uri);
    if (!model) {
      model = monaco.editor.createModel(text, undefined, uri);
      savedVersions.set(key, model.getAlternativeVersionId());
      loadedRevisions.set(key, revision);
    } else if (loadedRevisions.get(key) !== revision) {
      // Re-read from disk (e.g. after a conflict reload): replace the text.
      model.setValue(text);
      savedVersions.set(key, model.getAlternativeVersionId());
      loadedRevisions.set(key, revision);
      callbacks.current.onDirtyChange(path, false);
    }
    if (editor.getModel() !== model) editor.setModel(model);
    const listener = model.onDidChangeContent(() => {
      if (!model || model.isDisposed()) return;
      callbacks.current.onDirtyChange(
        path,
        model.getAlternativeVersionId() !== savedVersions.get(key),
      );
    });
    return () => listener.dispose();
  }, [projectId, path, text, revision]);

  useEffect(() => {
    editorRef.current?.updateOptions({
      readOnly,
      wordWrap: wrap ? "on" : "off",
    });
  }, [readOnly, wrap]);

  return <div ref={hostRef} className="code-editor-host" />;
}
