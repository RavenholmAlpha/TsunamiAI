import type { Language } from "../shared/contracts";

/** What the Host says about the files of a project before or after a rewind. */
export interface RewindResult {
  ok: boolean;
  message: string;
  removed: string[];
  restored: string[];
}

const SHOWN = 6;

function names(files: readonly string[], zh: boolean): string {
  const shown = files.slice(0, SHOWN).join(zh ? "、" : ", ");
  if (files.length <= SHOWN) return shown;
  return zh ? `${shown} 等` : `${shown} and ${files.length - SHOWN} more`;
}

/** The files can be the user's own work, so the question before a rewind names them. */
export function rewindQuestion(
  { removed, restored }: RewindResult,
  language: Language,
): string {
  const zh = language === "zh-CN";
  const count = (files: readonly string[]) =>
    zh
      ? `${files.length} 个文件`
      : `${files.length} ${files.length === 1 ? "file" : "files"}`;
  if (!removed.length && !restored.length)
    return zh ? "没有文件会改变。" : "No file would change.";
  return [
    removed.length &&
      (zh
        ? `将删除 ${count(removed)}：${names(removed, zh)}。`
        : `This deletes ${count(removed)}: ${names(removed, zh)}.`),
    restored.length &&
      (zh
        ? `将恢复 ${count(restored)}的旧内容：${names(restored, zh)}。`
        : `This puts back the old contents of ${count(restored)}: ${names(restored, zh)}.`),
    zh
      ? "其中可能有您自己的修改。现在的文件会先保存，之后可以撤销。"
      : "Your own changes can be among them. The present files are saved first, so you can undo this.",
  ]
    .filter(Boolean)
    .join(zh ? "" : " ");
}
