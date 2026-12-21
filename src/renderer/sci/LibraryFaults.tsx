import type { Language } from "../../shared/contracts.js";
import type {
  SciKbStats,
  SciLibraryFault,
} from "../../shared/sci-contracts.js";
import { baseName, explainKernelError, faultText } from "./libraryTaskText";

/**
 * Says that the index of a library cannot be searched, and which papers are out of use because
 * one of their files is damaged; names the files and offers the repair. The rest of the library
 * is shown as usual around it.
 */
export function LibraryFaults({
  stats,
  name,
  language,
  onRebuild,
}: {
  stats: SciKbStats | undefined;
  /** Which library this is, where more than one is in view. */
  name?: string;
  language: Language;
  onRebuild: () => void;
}) {
  const zh = language === "zh-CN";
  const setAside = stats?.set_aside ?? [];
  const files = stats?.problems ?? [];
  const papers = Math.max(stats?.set_aside_count ?? 0, setAside.length);
  const others = Math.max(stats?.problems_count ?? 0, files.length);
  const damage = stats?.index_damage;
  const unsearchable = Boolean(damage);
  const unwritable = damage?.startsWith("Cannot write to the library folder");
  if (!papers && !files.length && !unsearchable) return null;
  const count = papers.toLocaleString(language);
  const other = others.toLocaleString(language);
  const text = [
    damage && unwritable
      ? zh
        ? `检索索引没有写完，暂时不能搜索：${explainKernelError(damage, language)}。`
        : `The search index could not be finished, so searching does not work for now. ${explainKernelError(damage, language)}.`
      : unsearchable
        ? zh
          ? "检索索引已损坏或与文件不一致，暂时不能搜索。文献、方法卡和雷达条目都还在，重建索引即可恢复。"
          : "The search index is damaged or does not match the files, so searching does not work for now. The papers, method cards and radar entries are all still there; rebuilding the index restores it."
        : "",
    papers
      ? zh
        ? `${count} 篇文献因文件损坏被搁置，不参与检索和引用；知识库其余内容照常可用。`
        : `${count} ${papers === 1 ? "paper is set aside because one of its files is damaged: it is" : "papers are set aside because a file of theirs is damaged: they are"} neither searched nor cited. The rest of the library works as before.`
      : "",
    files.length
      ? zh
        ? `${papers ? "另有" : "有"} ${other} 个文件有问题，不影响使用。`
        : `${other} ${papers ? "other " : ""}${others === 1 ? "file has" : "files have"} a problem that stops nothing.`
      : "",
  ]
    .filter(Boolean)
    .join(zh ? "" : " ");
  return (
    <div
      className={`sci-notice-banner${papers || unsearchable ? " err" : ""}`}
      role="group"
      aria-label={zh ? "知识库中的损坏" : "Damage in the library"}
    >
      <span>
        {name && <strong>{zh ? `${name}：` : `${name}: `}</strong>}
        {text}
      </span>
      <FaultList
        label={
          zh
            ? `查看被搁置的 ${count} 篇文献`
            : `Show the ${count} ${papers === 1 ? "paper" : "papers"} set aside`
        }
        faults={setAside}
        note={
          papers > setAside.length
            ? zh
              ? `这里只列出前 ${setAside.length} 篇。`
              : `Only the first ${setAside.length} are listed.`
            : undefined
        }
        language={language}
      />
      <FaultList
        label={
          zh
            ? `查看有问题的 ${other} 个文件`
            : `Show the ${other} ${others === 1 ? "file" : "files"} with a problem`
        }
        faults={files}
        note={
          others > files.length
            ? zh
              ? `这里只列出前 ${files.length} 个。`
              : `Only the first ${files.length} are listed.`
            : undefined
        }
        language={language}
      />
      {(unsearchable ||
        [...setAside, ...files].some(
          (fault) =>
            !fault.unreadable && !/^(profile|stray)_/.test(fault.problem),
        )) && (
        <button
          type="button"
          className="sci-mini-btn"
          style={{ marginTop: 6 }}
          onClick={onRebuild}
        >
          {zh ? "重建索引来修复" : "Rebuild the index to repair"}
        </button>
      )}
    </div>
  );
}

export function FaultList({
  label,
  faults,
  note,
  language,
}: {
  label: string;
  faults: SciLibraryFault[];
  note?: string;
  language: Language;
}) {
  if (!faults.length) return null;
  return (
    <details className="sci-task-details">
      <summary>{label}</summary>
      <ul tabIndex={0} aria-label={label}>
        {faults.map((fault) => (
          <li key={`${fault.problem} ${fault.file}`}>
            <strong>{baseName(fault.file)}</strong>
            <span>{faultText(fault, language)}</span>
            <small>{fault.file}</small>
          </li>
        ))}
      </ul>
      {note && <p className="sci-task-note">{note}</p>}
    </details>
  );
}
