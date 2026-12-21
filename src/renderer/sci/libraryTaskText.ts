import type { Language } from "../../shared/contracts.js";
import type {
  SciBatchIngestResult,
  SciDoctorReport,
  SciLibraryFault,
  SciLibraryTaskKind,
} from "../../shared/sci-contracts.js";
import { formatDuration, percent } from "../format";
import { boundDiagnostic, redactDiagnosticText } from "../ui/redactDiagnostic";
import { describeFailure } from "../ui/TechnicalErrorDetails";
import { isOver, type LibraryTask, taskState } from "./libraryTasks";

/** A Chinese and an English wording. */
type Wording = readonly [zh: string, en: string];

const TITLES: Record<SciLibraryTaskKind, Wording> = {
  batch_ingest: ["导入文献", "Import papers"],
  radar_scan: ["扫描雷达目录", "Radar scan"],
  card_extract: ["重新提取方法卡", "Method card extraction"],
  check: ["完整性校验", "Integrity check"],
  rebuild: ["重建索引", "Index rebuild"],
  embed: ["计算语义向量", "Embedding"],
};

const say = (wording: Wording, language: Language) =>
  wording[language === "zh-CN" ? 0 : 1];

export function taskKindTitle(
  kind: SciLibraryTaskKind,
  language: Language,
): string {
  return say(TITLES[kind], language);
}

export function taskTitle(task: LibraryTask, language: Language): string {
  return taskKindTitle(task.kind, language);
}

/** The last part of a path, as Windows or macOS writes it. */
export function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

/** What a task works on: the imported folder or files, or the library. */
export function taskSubject(
  task: LibraryTask,
  language: Language,
): string | undefined {
  if (!task.request) return undefined;
  const { sources, source, scope } = task.request.params;
  const zh = language === "zh-CN";
  const library = say(
    scope === "project"
      ? ["当前项目库", "Project library"]
      : scope === "global"
        ? ["全局知识库", "Global library"]
        : ["全局 + 项目", "Global + Project"],
    language,
  );
  const files = Array.isArray(sources) ? sources.map(String) : [];
  if (files.length)
    return `${
      files.length === 1
        ? baseName(files[0]!)
        : zh
          ? `${files.length} 个文件`
          : `${files.length} files`
    } → ${library}`;
  return typeof source === "string" ? baseName(source) : library;
}

export function phaseText(task: LibraryTask, language: Language): string {
  return say(phaseWording(task), language);
}

function phaseWording(task: LibraryTask): Wording {
  switch (taskState(task)) {
    case "starting":
      return ["正在启动", "Starting"];
    case "unknown":
      return ["正在读取任务状态", "Reading the state of the task"];
    case "queued":
      return ["等待前面的任务完成", "Waiting for the tasks before it"];
  }
  if (task.job?.cancel_requested)
    return [
      "正在停止，等待当前步骤结束",
      "Stopping as soon as the current step is done",
    ];
  switch (task.job?.progress?.phase) {
    case "scanning":
      return [
        "正在查找还没有入库的文献",
        "Looking for papers that are not in the library yet",
      ];
    case "extracting":
      return ["正在读取文献", "Reading papers"];
    case "checking":
      return [
        "正在逐篇核对原文件",
        "Comparing every paper with its source file",
      ];
    case "embedding":
      return ["正在计算语义向量", "Computing embeddings"];
    case "indexing":
      if (task.kind === "rebuild")
        return ["正在重建检索索引", "Rebuilding the search index"];
      if (task.kind === "check")
        return ["正在检查检索索引", "Checking the search index"];
      return ["正在更新检索索引", "Updating the search index"];
    default:
      return ["正在准备", "Preparing"];
  }
}

/**
 * What a screen reader hears. Between two ends it changes only with the phase and with every
 * quarter of the work, although the progress itself is read every second.
 */
export function announcement(task: LibraryTask, language: Language): string {
  const title = taskTitle(task, language);
  const zh = language === "zh-CN";
  const { done, total } = task.job?.progress ?? {};
  const quarter = Math.floor((percent(done, total) ?? 0) / 25) * 25;
  const text = isOver(task)
    ? taskSummary(task, language).text
    : phaseText(task, language) +
      (quarter ? (zh ? `，已完成 ${quarter}%` : `, ${quarter}% done`) : "");
  return `${title}${zh ? "：" : ": "}${text}`;
}

export interface TaskSummary {
  tone: "ok" | "warn" | "err";
  text: string;
  /** Details to unfold, such as the files that failed. */
  lists?: Array<{
    label: string;
    items: Array<{ source?: string; reason: string }>;
    note?: string;
  }>;
  /** Label of the button that starts the same task again, where that makes sense. */
  again?: string;
}

/** What became of a task that is over. */
export function taskSummary(
  task: LibraryTask,
  language: Language,
): TaskSummary {
  const zh = language === "zh-CN";
  const title = taskTitle(task, language);
  const isImport = task.kind === "batch_ingest";
  const resume = isImport
    ? zh
      ? "继续导入"
      : "Continue import"
    : zh
      ? "重新开始"
      : "Start again";
  const kept = zh
    ? "已经导入的文献都保留在知识库中，再次导入相同的文件或文件夹会从这里继续。"
    : "Papers already imported stay in the library; importing the same files or folder again continues from here.";
  switch (taskState(task)) {
    case "not_started": {
      const reason = explainKernelError(
        describeFailure(task.startError, language),
        language,
      ).replace(/[.。]$/, "");
      return {
        tone: "err",
        text: zh
          ? `${isImport ? "导入" : title}没有开始：${reason}`
          : `${isImport ? "The import" : title} did not start: ${reason}`,
        again: zh ? "重试" : "Try again",
      };
    }
    case "interrupted":
      return {
        tone: "warn",
        text: isImport
          ? zh
            ? `导入中断：科学计算内核重新启动了。${kept}`
            : `The import was interrupted because the scientific kernel restarted. ${kept}`
          : zh
            ? `${title}中断：科学计算内核重新启动了，需要重新开始。`
            : `${title} was interrupted because the scientific kernel restarted. Start it again to finish it.`,
        again: resume,
      };
    case "failed": {
      const reason = explainKernelError(
        boundDiagnostic(redactDiagnosticText(task.job?.error ?? ""), 600),
        language,
      ).replace(/[.。]$/, "");
      return {
        tone: "err",
        text: isImport
          ? zh
            ? `导入出错停止：${reason}。${kept}`
            : `The import stopped with an error: ${reason}. ${kept}`
          : zh
            ? `${title}没有完成：${reason}`
            : `${title} did not finish: ${reason}`,
        again: resume,
      };
    }
    case "cancelled":
      return {
        ...(task.job?.result
          ? finishedSummary(task, language)
          : { text: isImport ? neverStarted(zh) : unchanged(title, zh) }),
        tone: "warn",
        again: resume,
      };
    default:
      return finishedSummary(task, language);
  }
}

const neverStarted = (zh: boolean) =>
  zh
    ? "导入已取消，还没有开始。"
    : "The import was cancelled before it started.";
const unchanged = (title: string, zh: boolean) =>
  zh
    ? `${title}已停止，知识库原有的内容没有改变。`
    : `${title} stopped. What the library already holds is unchanged.`;

function finishedSummary(task: LibraryTask, language: Language): TaskSummary {
  const zh = language === "zh-CN";
  const result = task.job?.result ?? {};
  const number = (value: unknown) =>
    (typeof value === "number" ? value : 0).toLocaleString(language);
  const counted = (
    value: unknown,
    unit: string,
    one: string,
    many = `${one}s`,
  ) =>
    zh
      ? `${number(value)} ${unit}`
      : `${number(value)} ${value === 1 ? one : many}`;
  const contents = [
    { value: result.documents, unit: "篇文献", one: "paper" },
    {
      value: result.blocks ?? result.blocks_embedded,
      unit: "个文本块",
      one: "text block",
    },
    {
      value: result.method_cards ?? result.cards_embedded,
      unit: "张方法卡",
      one: "method card",
    },
    {
      value: result.radar_entries ?? result.radar_embedded,
      unit: "条雷达条目",
      one: "radar entry",
      many: "radar entries",
    },
  ]
    .filter((entry) => typeof entry.value === "number")
    .map((entry) => counted(entry.value, entry.unit, entry.one, entry.many))
    .join(zh ? "、" : ", ");

  switch (task.kind) {
    case "batch_ingest":
      return importSummary(
        result as unknown as SciBatchIngestResult,
        task.job?.elapsed_ms,
        language,
      );
    case "radar_scan": {
      const failed = failures(result.failed, undefined, language, (count) =>
        zh
          ? `查看无法读取的 ${count} 个文件`
          : `Show ${count} unreadable ${count === "1" ? "file" : "files"}`,
      );
      const links =
        typeof result.left_out_count === "number" ? result.left_out_count : 0;
      return {
        tone: failed ? "warn" : "ok",
        text:
          (result.cancelled ? (zh ? "扫描已停止。" : "Scan stopped. ") : "") +
          (zh
            ? `已扫描 ${number(result.scanned_files)} 个文件，雷达中现有 ${number(result.total_radar_entries)} 条。`
            : `Scanned ${counted(result.scanned_files, "", "file")}; the radar now holds ${counted(result.total_radar_entries, "", "entry", "entries")}.`) +
          (links
            ? zh
              ? `文件夹里有 ${number(links)} 个链接没有扫描。`
              : ` ${number(links)} ${links === 1 ? "link in the folder was" : "links in the folder were"} left out.`
            : ""),
        ...(failed ? { lists: [failed] } : {}),
      };
    }
    case "card_extract":
      return {
        tone: "ok",
        text: zh
          ? `方法卡已重新提取，共 ${number(result.cards_created)} 张。`
          : `Re-extracted ${counted(result.cards_created, "", "method card")}.`,
      };
    case "check":
      return checkSummary(result, language);
    case "rebuild":
      return rebuildSummary(result, contents, language);
    case "embed":
      return {
        tone: "ok",
        text: contents
          ? zh
            ? `语义向量已计算：${contents}。`
            : `Embeddings computed for ${contents}.`
          : zh
            ? "没有需要计算语义向量的内容。"
            : "There was nothing to compute embeddings for.",
      };
  }
}

/** So many kinds of files that an import left out are named. */
const MAX_KINDS = 5;

function importSummary(
  result: SciBatchIngestResult,
  elapsedMs: number | undefined,
  language: Language,
): TaskSummary {
  const zh = language === "zh-CN";
  const number = (value: number) => value.toLocaleString(language);
  const papers = (value: number) =>
    `${number(value)} ${value === 1 ? "paper" : "papers"}`;
  const files = (value: number) =>
    `${number(value)} ${value === 1 ? "file" : "files"}`;
  const {
    ingested_count: ingested,
    skipped_count: skipped,
    failed_count: failed,
  } = result;
  const copies = result.duplicate_count ?? 0;
  const leftOut = result.left_out_count ?? 0;
  const kinds = (result.left_out ?? []).slice(0, MAX_KINDS).map((entry) => {
    const count = number(entry.count);
    if (entry.kind === "symlink")
      return zh
        ? `链接 ${count} 个`
        : `${count} ${entry.count === 1 ? "link" : "links"}`;
    if (!entry.kind)
      return zh ? `无扩展名 ${count} 个` : `${count} without extension`;
    return zh ? `${entry.kind} ${count} 个` : `${count} ${entry.kind}`;
  });
  const others = (result.left_out?.length ?? 0) > MAX_KINDS;
  const notImported = leftOut
    ? zh
      ? `文件夹里另有 ${number(leftOut)} 个文件没有导入，因为类型不支持或只是链接：${kinds.join("、")}${others ? "等" : ""}。`
      : `${number(leftOut)} other ${leftOut === 1 ? "file" : "files"} in the folder ${leftOut === 1 ? "was left out because its type is not supported or it is a link" : "were left out because their type is not supported or they are links"}: ${kinds.join(", ")}${others ? " and others" : ""}.`
    : "";
  if (!ingested && !skipped && !failed && !result.cancelled)
    return {
      tone: "warn",
      text:
        (zh
          ? "没有找到可以导入的文件。支持 PDF、TeX、Markdown 和 TXT。"
          : "No files to import were found. PDF, TeX, Markdown and TXT are supported.") +
        (notImported && !zh ? " " : "") +
        notImported,
    };
  const counts = [
    ingested
      ? zh
        ? `已导入 ${number(ingested)} 篇文献`
        : `Imported ${papers(ingested)}`
      : skipped
        ? zh
          ? "没有新文献"
          : "No new papers"
        : zh
          ? "没有导入任何文献"
          : "No papers were imported",
    ...(skipped
      ? [
          zh
            ? `${number(skipped)} 篇之前已在库中`
            : `${number(skipped)} ${skipped === 1 ? "was" : "were"} already in the library`,
        ]
      : []),
    ...(copies
      ? [
          zh
            ? `${number(copies)} 个文件与本次导入的其他文件内容相同`
            : `${files(copies)} ${copies === 1 ? "was a copy" : "were copies"} of another file in this import`,
        ]
      : []),
    ...(failed
      ? [
          zh
            ? `${number(failed)} 个文件未能导入`
            : `${files(failed)} could not be imported`,
        ]
      : []),
  ];
  const sentences = [
    ...(result.cancelled
      ? [zh ? "导入已停止。" : "The import was stopped."]
      : []),
    counts.join(zh ? "，" : "; ") + (zh ? "。" : "."),
    result.cancelled
      ? zh
        ? `${ingested ? "已导入的文献会保留在知识库中，" : ""}再次导入相同的文件或文件夹会从这里继续。`
        : `${ingested ? "Imported papers stay in the library; importing" : "Importing"} the same files or folder again continues from here.`
      : ingested
        ? zh
          ? `新增 ${number(result.blocks_added)} 个文本块、${number(result.cards_created)} 张方法卡，用时${(elapsedMs ?? 0) < 1000 ? "不到 1 秒" : ` ${wholeSeconds(elapsedMs)}`}。`
          : `Added ${number(result.blocks_added)} text blocks and ${number(result.cards_created)} method cards in ${(elapsedMs ?? 0) < 1000 ? "less than a second" : wholeSeconds(elapsedMs)}.`
        : "",
    notImported,
    result.embedding_error
      ? zh
        ? `语义向量没有算出来：${explainKernelError(result.embedding_error, language)}。下次导入时会补算。`
        : `Their embeddings could not be computed: ${explainKernelError(result.embedding_error, language)}. The next import will add them.`
      : "",
  ];
  const unreadable = failures(result.failed, failed, language, (count) =>
    zh
      ? `查看未能导入的 ${count} 个文件`
      : `Show ${count} ${count === "1" ? "file" : "files"} that could not be imported`,
  );
  const empty = result.ingested.filter((paper) => paper.block_count === 0);
  const duplicates = result.duplicates ?? [];
  const lists = [
    ...(unreadable ? [unreadable] : []),
    ...(copies
      ? [
          {
            label: zh
              ? `查看内容重复的 ${number(copies)} 个文件`
              : `Show ${files(copies)} that ${copies === 1 ? "is a copy" : "are copies"} of another`,
            items: duplicates.map((copy) => {
              const original = baseName(copy.duplicate_of);
              return {
                source: copy.source,
                reason: zh
                  ? `与 ${original} 内容相同，只导入了 ${original}`
                  : `Same content as ${original}; only ${original} was imported`,
              };
            }),
            ...(copies > duplicates.length
              ? { note: firstListed(duplicates.length, language) }
              : {}),
          },
        ]
      : []),
    ...(empty.length
      ? [
          {
            label: zh
              ? `查看没有提取到文字的 ${number(empty.length)} 篇文献`
              : `Show ${papers(empty.length)} without any text`,
            items: empty.map((paper) => ({
              source: paper.source,
              reason: zh
                ? "可能是扫描件，检索不到它的内容"
                : "Possibly a scan; its contents cannot be searched",
            })),
          },
        ]
      : []),
  ];
  return {
    tone:
      unreadable || empty.length || !ingested || result.embedding_error
        ? "warn"
        : "ok",
    text: sentences.filter(Boolean).join(zh ? "" : " "),
    ...(lists.length ? { lists } : {}),
  };
}

/** Elapsed time without fractions, which would only flicker. */
export function wholeSeconds(ms: number | undefined): string {
  const whole = Math.floor((ms ?? 0) / 1000) * 1000;
  return whole ? formatDuration(whole) : "0s";
}

function failures(
  listed: unknown,
  total: number | undefined,
  language: Language,
  label: (count: string) => string,
): NonNullable<TaskSummary["lists"]>[number] | undefined {
  const failed = Array.isArray(listed)
    ? (listed as SciBatchIngestResult["failed"])
    : [];
  const count = Math.max(total ?? 0, failed.length);
  if (!count) return undefined;
  return {
    label: label(count.toLocaleString(language)),
    items: failed.map(({ source, error }) => ({
      source,
      reason: explainKernelError(error, language),
    })),
    ...(count > failed.length
      ? { note: firstListed(failed.length, language) }
      : {}),
  };
}

const firstListed = (count: number, language: Language) =>
  language === "zh-CN"
    ? `这里只列出前 ${count} 个。`
    : `Only the first ${count} are listed.`;

/** A paper that could not be compared with its source file; it need not be damaged. */
const UNCHECKED = /^could not check ([^:]+): (.+)$/s;

type Details = NonNullable<TaskSummary["lists"]>;

const faultsOf = (value: unknown): SciLibraryFault[] =>
  Array.isArray(value) ? (value as SciLibraryFault[]) : [];

/** What is wrong with a file of the library, by the kernel's name for it; $n is how much of it is missing. */
const FAULTS: Record<string, Wording> = {
  record_unreadable: ["文献记录文件已损坏", "its record file is damaged"],
  record_missing: ["文献记录文件不见了", "its record file is missing"],
  source_missing: ["保存的原文件不见了", "the stored source file is missing"],
  source_changed: [
    "保存的原文件被改动了",
    "the stored source file was changed",
  ],
  source_unreadable: [
    "保存的原文件无法打开",
    "the stored source file cannot be opened",
  ],
  source_name: [
    "旧版本保存原文件时用的文件名现在无法使用",
    "an earlier version stored the source file under a name that cannot be used",
  ],
  blocks_missing: ["文本块文件不见了", "its text blocks file is missing"],
  blocks_unreadable: ["文本块文件已损坏", "its text blocks file is damaged"],
  blocks_mismatch: [
    "文本块与文献记录不一致",
    "its text blocks are not those of its record",
  ],
  stray_file: [
    "这个文件不属于知识库中的任何文献，已被忽略",
    "this file belongs to no paper of the library and is ignored",
  ],
  cards_unreadable: [
    "部分方法卡无法读取，已略过",
    "some method cards cannot be read and are left out",
  ],
  cards_missing: ["有 $n 张方法卡不见了", "method cards are missing ($n)"],
  radar_unreadable: [
    "部分雷达条目无法读取，已略过",
    "some radar entries cannot be read and are left out",
  ],
  radar_missing: ["有 $n 条雷达条目不见了", "radar entries are missing ($n)"],
  outline_unreadable: [
    "文件无法读取，其中的内容会在需要时重新生成",
    "the file cannot be read; what it holds is derived again when needed",
  ],
  profile_unreadable: [
    "向量配置文件已损坏，暂时不使用它的语义向量",
    "the file of the embedding profile is damaged, so its embeddings are not used",
  ],
  vectors_unreadable: [
    "语义向量文件已损坏或缺少一部分",
    "the file with the embeddings is damaged or lacks some of them",
  ],
  settings_unreadable: [
    "知识库的设置文件已损坏，暂时使用默认设置",
    "the settings of the library are damaged, so the usual ones are used",
  ],
  review_unreadable: [
    "核查记录无法读取，没有计入",
    "the review cannot be read and does not count",
  ],
};

/** Said instead if the file only cannot be opened. */
const CANNOT_BE_OPENED: Wording = [
  "这个文件无法打开",
  "the file cannot be opened",
];

const ALLOW_ACCESS: Wording = [
  "请允许访问这个文件",
  "allow access to the file",
];
const REBUILD_REPAIRS: Wording = [
  "重建索引可以修复",
  "rebuilding the index repairs it",
];
const IMPORT_AGAIN: Wording = [
  "请用你手里的副本重新导入这篇文献",
  "import the paper again from your copy",
];
const PUT_BACK_OR_IMPORT: Wording = [
  "请把原文件放回原处，或者用你手里的副本重新导入这篇文献",
  "put the original file back in its place, or import the paper again from your copy",
];
/** What the user can do about each of them. */
const ADVICE: Record<string, Wording> = {
  record_unreadable: REBUILD_REPAIRS,
  record_missing: REBUILD_REPAIRS,
  source_missing: PUT_BACK_OR_IMPORT,
  source_changed: PUT_BACK_OR_IMPORT,
  source_unreadable: ALLOW_ACCESS,
  source_name: IMPORT_AGAIN,
  blocks_missing: REBUILD_REPAIRS,
  blocks_unreadable: REBUILD_REPAIRS,
  blocks_mismatch: REBUILD_REPAIRS,
  stray_file: ["不需要的话可以删除", "delete it if you do not need it"],
  cards_unreadable: [
    "重建索引会去掉它们（原来的文件会留一份），之后请重新提取方法卡",
    "rebuilding the index drops them (the file as it was is kept); then extract the method cards again",
  ],
  cards_missing: [
    "重建索引会重新提取能从原文提取的方法卡；AI 写的方法卡找不回来",
    "rebuilding the index extracts them again; those that the AI wrote cannot be brought back",
  ],
  radar_unreadable: [
    "重建索引会去掉它们（原来的文件会留一份），之后请重新扫描对应的文件夹",
    "rebuilding the index drops them (the file as it was is kept); then scan their folder again",
  ],
  radar_missing: [
    "请重新扫描对应的文件夹；不再需要的话重建一次索引即可",
    "scan their folder again, or rebuild the index if you do not need them",
  ],
  outline_unreadable: REBUILD_REPAIRS,
  profile_unreadable: [
    "请重新保存这个向量配置；不再需要的话可以删除这个文件",
    "save the profile again, or delete the file if you do not need it",
  ],
  vectors_unreadable: REBUILD_REPAIRS,
  settings_unreadable: REBUILD_REPAIRS,
  review_unreadable: [
    "重建索引会去掉它（原来的文件会留一份），之后请重新核查这个文本块",
    "rebuilding the index drops it (the file as it was is kept); then review the text block again",
  ],
};

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What is wrong with a file of the library and what its user can do, in sentences. */
export function faultText(fault: SciLibraryFault, language: Language): string {
  const zh = language === "zh-CN";
  const known = fault.unreadable ? CANNOT_BE_OPENED : FAULTS[fault.problem];
  const what = known
    ? say(known, language).replace(
        "$n",
        (fault.missing ?? 0).toLocaleString(language),
      )
    : fault.message;
  const advised = fault.not_repaired
    ? IMPORT_AGAIN
    : fault.unreadable
      ? ALLOW_ACCESS
      : ADVICE[fault.problem];
  const advice = advised ? say(advised, language) : fault.advice;
  const failed = fault.not_repaired
    ? explainKernelError(fault.not_repaired, language)
    : "";
  const subject = fault.document_id
    ? `${zh ? "文献" : "Paper"} ${fault.document_id}`
    : fault.block_id
      ? `${zh ? "文本块" : "Text block"} ${fault.block_id}`
      : "";
  if (zh)
    return `${subject && `${subject}：`}${what}。${failed ? `没能修复（${failed}）。` : ""}${advice}。`;
  return `${subject ? `${subject}: ${what}` : sentence(what)}. ${failed ? `It could not be repaired (${failed}). ` : ""}${sentence(advice)}.`;
}

/** The papers that are set aside and the other files with a problem, each as a list to unfold. */
function faultLists(
  setAside: SciLibraryFault[],
  files: SciLibraryFault[],
  language: Language,
): Details {
  const zh = language === "zh-CN";
  const items = (faults: SciLibraryFault[]) =>
    faults.map((fault) => ({
      source: fault.file,
      reason: faultText(fault, language),
    }));
  const papers = setAside.length.toLocaleString(language);
  const count = files.length.toLocaleString(language);
  return [
    ...(setAside.length
      ? [
          {
            label: zh
              ? `查看被搁置的 ${papers} 篇文献`
              : `Show the ${papers} ${setAside.length === 1 ? "paper" : "papers"} set aside`,
            items: items(setAside),
          },
        ]
      : []),
    ...(files.length
      ? [
          {
            label: zh
              ? `查看有问题的 ${count} 个文件`
              : `Show the ${count} ${files.length === 1 ? "file" : "files"} with a problem`,
            items: items(files),
          },
        ]
      : []),
  ];
}

/** Sentences on the files that stop nothing, after those on the papers that are set aside. */
function otherFiles(count: number, afterPapers: boolean, language: Language) {
  if (!count) return "";
  const files = count.toLocaleString(language);
  return language === "zh-CN"
    ? `${afterPapers ? "另有" : "有"} ${files} 个文件有问题，不影响使用。`
    : `${files} ${afterPapers ? "other " : ""}${count === 1 ? "file has" : "files have"} a problem that stops nothing.`;
}

function rebuildSummary(
  result: Record<string, unknown>,
  contents: string,
  language: Language,
): TaskSummary {
  const zh = language === "zh-CN";
  const list = (value: unknown) => (Array.isArray(value) ? value : []);
  const number = (count: number) => count.toLocaleString(language);
  const repaired = list(result.repaired) as Array<{
    document_id?: string;
    file: string;
    kept?: string;
  }>;
  const setAside = faultsOf(result.set_aside);
  const files = faultsOf(result.problems);
  const altered = list(result.altered).map(String);
  const unchecked = uncheckedPapers(
    list(result.unchecked).map(String),
    language,
  );
  const papers = (count: number) => (count === 1 ? "paper" : "papers");
  const lists: Details = [
    ...(repaired.length
      ? [
          {
            label: zh
              ? `查看修复的 ${number(repaired.length)} 个文件`
              : `Show the ${number(repaired.length)} repaired ${repaired.length === 1 ? "file" : "files"}`,
            items: repaired.map((fix) => ({
              source: fix.file,
              reason:
                (fix.document_id
                  ? zh
                    ? `文献 ${fix.document_id}：`
                    : `Paper ${fix.document_id}: `
                  : "") +
                (fix.kept
                  ? zh
                    ? `已去掉无法读取的部分，原来的文件保存在 ${fix.kept}。`
                    : `${fix.document_id ? "what" : "What"} could not be read was dropped; the file as it was is kept at ${fix.kept}.`
                  : zh
                    ? "已修复。"
                    : "repaired."),
            })),
          },
        ]
      : []),
    ...faultLists(setAside, files, language),
    ...(altered.length
      ? [
          {
            label: zh
              ? `查看文本块与原文件不一致的 ${number(altered.length)} 篇文献`
              : `Show the ${number(altered.length)} ${papers(altered.length)} whose text blocks do not match`,
            items: altered.map((source) => ({
              source,
              reason: zh
                ? "请用原文件重新导入这篇文献"
                : "Import the paper again from its original file",
            })),
          },
        ]
      : []),
    ...(unchecked.length ? [uncheckedList(unchecked, language)] : []),
  ];
  const sentences = zh
    ? [
        `索引已重建：${contents}。`,
        repaired.length ? `修复了 ${number(repaired.length)} 个文件。` : "",
        setAside.length
          ? `仍有 ${number(setAside.length)} 篇文献被搁置，其余内容照常可用。`
          : "",
        otherFiles(files.length, setAside.length > 0, language),
        altered.length
          ? `${number(altered.length)} 篇文献的文本块与原文件不一致，没能自动修复。`
          : "",
        unchecked.length ? `${number(unchecked.length)} 篇文献没能核对。` : "",
      ]
    : [
        `Index rebuilt: ${contents}.`,
        repaired.length
          ? `Repaired ${number(repaired.length)} ${repaired.length === 1 ? "file" : "files"}.`
          : "",
        setAside.length
          ? `${number(setAside.length)} ${setAside.length === 1 ? "paper is" : "papers are"} still set aside; the rest of the library works as before.`
          : "",
        otherFiles(files.length, setAside.length > 0, language),
        altered.length
          ? `The text blocks of ${number(altered.length)} ${altered.length === 1 ? "paper do not match its source file" : "papers do not match their source files"} and could not be repaired.`
          : "",
        unchecked.length
          ? `${number(unchecked.length)} ${papers(unchecked.length)} could not be checked.`
          : "",
      ];
  return {
    tone:
      setAside.length || files.length || altered.length || unchecked.length
        ? "warn"
        : "ok",
    text: sentences.filter(Boolean).join(zh ? "" : " "),
    ...(lists.length ? { lists } : {}),
  };
}

const uncheckedPapers = (issues: string[], language: Language) =>
  issues.flatMap((issue) => {
    const [, source, reason] = UNCHECKED.exec(issue) ?? [];
    return source && reason
      ? [{ source, reason: explainKernelError(reason, language) }]
      : [];
  });

const uncheckedList = (
  unchecked: ReturnType<typeof uncheckedPapers>,
  language: Language,
): Details[number] => ({
  label:
    language === "zh-CN"
      ? `查看没能核对的 ${unchecked.length.toLocaleString(language)} 篇文献`
      : `Show ${unchecked.length.toLocaleString(language)} ${unchecked.length === 1 ? "paper" : "papers"} that could not be checked`,
  items: unchecked,
});

function checkSummary(
  result: Record<string, unknown>,
  language: Language,
): TaskSummary {
  const zh = language === "zh-CN";
  const setAside = faultsOf(result.set_aside);
  const files = faultsOf(result.problems);
  // The kernel says these in the issues as well, for readers that know only those.
  const said = new Set(files.map((fault) => `${fault.file}: ${fault.message}`));
  const issues = (
    Array.isArray(result.issues) ? result.issues.map(String) : []
  ).filter(
    (issue) =>
      !(setAside.length && issue.startsWith("paper set aside: ")) &&
      !said.has(issue),
  );
  const unchecked = uncheckedPapers(issues, language);
  const problems = issues.filter((issue) => !UNCHECKED.test(issue));
  const count = problems.length.toLocaleString(language);
  const left = unchecked.length.toLocaleString(language);
  const onlyIndexes = problems.every((issue) =>
    /^(stale |unreadable index table)/.test(issue),
  );
  const papers = unchecked.length === 1 ? "paper" : "papers";
  const lists = [
    ...faultLists(setAside, files, language),
    ...(problems.length
      ? [
          {
            label: zh
              ? `查看 ${count} 个问题`
              : `Show ${count} ${problems.length === 1 ? "problem" : "problems"}`,
            items: problems.map((issue) => ({
              reason: reword(issue, ISSUES, language),
            })),
          },
        ]
      : []),
    ...(unchecked.length ? [uncheckedList(unchecked, language)] : []),
  ];
  if (setAside.length || files.length) {
    const aside = setAside.length.toLocaleString(language);
    const rebuildHelps =
      problems.length > 0 ||
      [...setAside, ...files].some(
        (fault) =>
          !fault.unreadable &&
          !/^(profile|source|stray)_|^radar_missing$/.test(fault.problem),
      );
    const sentences = zh
      ? [
          setAside.length
            ? `${aside} 篇文献因文件损坏被搁置，知识库其余内容照常可用。`
            : "",
          otherFiles(files.length, setAside.length > 0, language),
          problems.length ? `另外发现 ${count} 个问题。` : "",
          rebuildHelps ? "重建索引会修复能修复的部分。" : "",
          unchecked.length ? `另有 ${left} 篇文献没能核对。` : "",
        ]
      : [
          setAside.length
            ? `${aside} ${setAside.length === 1 ? "paper is set aside because one of its files is damaged" : "papers are set aside because a file of theirs is damaged"}; the rest of the library works as before.`
            : "",
          otherFiles(files.length, setAside.length > 0, language),
          problems.length
            ? `${count} more ${problems.length === 1 ? "problem was" : "problems were"} found.`
            : "",
          rebuildHelps
            ? "Rebuilding the index repairs what can be repaired."
            : "",
          unchecked.length ? `${left} ${papers} could not be checked.` : "",
        ];
    return {
      tone: setAside.length || problems.length ? "err" : "warn",
      text:
        (zh ? "校验完成：" : "Check finished: ") +
        sentences.filter(Boolean).join(zh ? "" : " "),
      lists,
    };
  }
  if (!problems.length)
    return {
      tone: unchecked.length ? "warn" : "ok",
      text: zh
        ? `校验完成，没有发现问题${unchecked.length ? `，但有 ${left} 篇文献没能核对` : ""}。`
        : `Check finished; no problems were found${unchecked.length ? `, but ${left} ${papers} could not be checked` : ""}.`,
      ...(lists.length ? { lists } : {}),
    };
  return {
    tone: "err",
    text: zh
      ? `校验完成，发现 ${count} 个问题。${onlyIndexes ? "重建索引就能修复。" : ""}${unchecked.length ? `另有 ${left} 篇文献没能核对。` : ""}`
      : `Check finished: ${count} ${problems.length === 1 ? "problem" : "problems"} found.${onlyIndexes ? " Rebuilding the index repairs this." : ""}${unchecked.length ? ` ${left} ${papers} could not be checked.` : ""}`,
    lists,
  };
}

/** Wordings of the kernel's messages; $1 stands for what the pattern captured. */
type Rewordings = ReadonlyArray<readonly [RegExp, ...Wording]>;

const ISSUES: Rewordings = [
  [
    /^source integrity: (.+)$/,
    "文献 $1：保存的原文件被改动或丢失",
    "Paper $1: the stored source file was changed or is missing",
  ],
  [
    /^block catalog integrity: (.+)$/,
    "文献 $1：文本块与原文件不一致",
    "Paper $1: its text blocks do not match the source file",
  ],
  [
    /^block source mismatch: (.+)$/,
    "文本块 $1 不属于所标注的原文件",
    "Text block $1 does not belong to the source file it names",
  ],
  [
    /^stale block index$/,
    "文本检索索引已过期",
    "The text search index is out of date",
  ],
  [
    /^stale method_cards index$/,
    "方法卡索引已过期",
    "The method card index is out of date",
  ],
  [/^stale radar index$/, "雷达索引已过期", "The radar index is out of date"],
  [
    /^unreadable index table: (.+)$/,
    "检索索引的数据表已损坏（$1）",
    "A table of the search index is damaged ($1)",
  ],
  [
    /^stale (?:card |radar )?vector index: (.+)$/,
    "向量配置 $1 的索引已过期",
    "The index of the embedding profile $1 is out of date",
  ],
];

const KERNEL_ERRORS: Rewordings = [
  [
    /^Sci sidecar method '\w+' timed out after \d+ms/,
    "科学计算内核正忙，没有及时答复。它可能正在导入文献或重建索引，请稍后重试",
    "The scientific kernel is busy and did not answer in time. It may be importing papers or rebuilding the index; try again in a moment",
  ],
  [
    /^The library folder does not exist: (.+)$/,
    "找不到知识库文件夹：$1。它可能被移动、改名或删除了，或者所在的磁盘没有连接。请把文件夹放回原处（或连接磁盘）后重试，也可以在设置中另选一个文件夹",
    "The library folder is not there: $1. It may have been moved, renamed or deleted, or its disk is not connected. Put the folder back (or connect the disk) and try again, or choose another folder in the settings",
  ],
  [
    /The library folder cannot be made: (.+)$/,
    "无法创建知识库文件夹 $1。请检查上一级文件夹是否允许写入、所在的磁盘是否已连接，或者另选一个文件夹",
    "The library folder $1 cannot be created. Check that the folder above it can be written to and that its disk is connected, or choose another folder",
  ],
  [
    /The library folder needs its complete path: (.+)$/,
    "知识库文件夹需要写完整路径（例如 /Users/…/library），不能只写 $1",
    "The library folder needs its complete path (such as /Users/…/library) instead of $1",
  ],
  [
    /Cannot write to the library folder (.+): Permission denied\. Nothing/,
    "没有写入知识库文件夹的权限（$1）。知识库已有的内容没有丢失，请检查这个文件夹的权限后再试",
    "There is no permission to write to the library folder ($1). Nothing the library held was lost; check the permissions of this folder and try again",
  ],
  [
    /Cannot write to the library folder (.+): No space left on device\. Nothing/,
    "知识库所在的磁盘已满，无法写入（$1）。知识库已有的内容没有丢失，请腾出空间后再试",
    "The disk of the library is full, so nothing can be written ($1). Nothing the library held was lost; free some space and try again",
  ],
  [
    /Cannot write to the library folder (.+): Operation not supported\. Nothing/,
    "知识库所在的磁盘（$1）的格式不支持检索索引，例如 ExFAT。知识库已有的内容没有丢失，请把知识库放在电脑自带的磁盘或 APFS 格式的磁盘上",
    "The search index cannot be written to a disk with the format of this one ($1), such as ExFAT. Nothing the library held was lost; keep the library on the built-in disk or on one with the APFS format",
  ],
  [
    /^Nothing was written, to keep what (\S+) holds/,
    "知识库中的文件 $1 现在无法打开。为了不丢失其中的内容，没有写入任何东西；请允许访问这个文件后再试",
    "The file $1 of the library cannot be opened. Nothing was written, so that what it holds is not lost; allow access to the file and try again",
  ],
  [
    /^catalog\/index integrity failed; run verify\/rebuild/,
    "检索索引已损坏或与文件不一致，暂时不能搜索。文献都还在：请在“内核”页重建索引",
    "The search index is damaged or does not match the files, so searching does not work for now. The papers are all still there: rebuild the index on the Vector tab",
  ],
  // Why a rebuild could not repair a paper, as part of a sentence.
  [
    /^its source files are missing as well$/,
    "它的原文件也不见了",
    "its source files are missing as well",
  ],
  [
    /^its text blocks cannot be read either$/,
    "它的文本块也无法读取",
    "its text blocks cannot be read either",
  ],
  [
    /^its text blocks are not those of its source files$/,
    "它的文本块与原文件不一致",
    "its text blocks are not those of its source files",
  ],
  [
    /^its source file reads differently now/,
    "从原文件读出的内容与导入时不同",
    "its source file reads differently now from when it was imported",
  ],
  [/^The file is empty/, "文件是空的", "The file is empty"],
  [
    /EOF marker not found|Stream has ended unexpectedly|[Ii]nvalid pdf header|Cannot read an empty file|startxref/,
    "PDF 已损坏或不完整",
    "The PDF is damaged or incomplete",
  ],
  [
    /File has not been decrypted|algorithm is required|is required for AES/,
    "PDF 有密码保护",
    "The PDF is protected by a password",
  ],
  [
    /^Unsupported file type: (\S+)/,
    "不支持 $1 文件",
    "$1 files are not supported",
  ],
  [
    /does not exist or is a symbolic link/,
    "文件不存在，或者只是一个链接",
    "The file does not exist or is only a link",
  ],
  [
    /Operation not permitted/,
    "系统不允许访问这个位置。在 macOS 上可到“系统设置 › 隐私与安全性 › 文件与文件夹”中允许",
    "The system does not allow access to this location. On macOS, allow it under System Settings › Privacy & Security › Files & Folders",
  ],
  [/Permission denied/, "没有读取权限", "There is no permission to read it"],
  [
    /codec can't decode/,
    "文本不是 UTF-8 编码",
    "The text is not encoded as UTF-8",
  ],
  [
    /^extraction took longer than (\d+) s/,
    "读取超过 $1 秒，已放弃",
    "Reading it took longer than $1 seconds",
  ],
  [
    /^extraction stopped unexpectedly/,
    "读取时程序崩溃，文件可能已损坏",
    "The reader crashed; the file may be damaged",
  ],
  [
    /^could not start the extraction process: (.+)$/s,
    "无法启动读取文献的程序（$1）",
    "The program that reads papers could not be started ($1)",
  ],
  [
    /^The library is busy/,
    "另一个任务或窗口正在修改知识库，请稍后再试",
    "Another task or window is changing the library; try again in a moment",
  ],
  [/^Not a regular file/, "这不是普通文件", "This is not a regular file"],
  [
    /^source changed during ingestion/,
    "文件在导入过程中被修改，请再导入一次",
    "The file was changed during the import; import it again",
  ],
  [/No space left on device/, "磁盘空间不足", "The disk is full"],
  [
    /Symbolic links are not allowed in radar scan/,
    "这个目录只是一个链接，请选择它指向的目录",
    "This folder is only a link; choose the folder it points to",
  ],
  [
    /No supported documents found for radar scan: 1 link was/,
    "没有找到可以扫描的文件（支持 PDF、TeX、Markdown 和 TXT）。文件夹里有 1 个链接没有扫描",
    "No files to scan were found (PDF, TeX, Markdown and TXT are supported). 1 link in the folder was left out",
  ],
  [
    /No supported documents found for radar scan: (\d+) links were/,
    "没有找到可以扫描的文件（支持 PDF、TeX、Markdown 和 TXT）。文件夹里有 $1 个链接没有扫描",
    "No files to scan were found (PDF, TeX, Markdown and TXT are supported). $1 links in the folder were left out",
  ],
  [
    /No supported documents found for radar scan/,
    "没有找到可以扫描的文件（支持 PDF、TeX、Markdown 和 TXT）",
    "No files to scan were found (PDF, TeX, Markdown and TXT are supported)",
  ],
  [
    /Radar source path does not exist/,
    "要扫描的目录不存在。它可能被移动、改名或删除了，或者所在的磁盘没有连接",
    "The folder to scan does not exist. It may have been moved, renamed or deleted, or its disk is not connected",
  ],
  [
    /Radar source path is outside project|not authorized for radar scans/,
    "这个目录还没有授权。请先点击“+ 授权目录”添加它或它的上级目录，然后重新扫描",
    "This folder is not authorized. Add it, or a folder above it, with “+ Authorize folder”, then scan again",
  ],
];

/** What the kernel's self-check found wrong: with the kernel itself, or only with the library. */
export function doctorFaults(
  report: SciDoctorReport | undefined,
  language: Language,
): string[] {
  const zh = language === "zh-CN";
  const sentence = (reason: string) =>
    explainKernelError(reason, language).replace(/[.。]$/, "") +
    (zh ? "。" : ".");
  return [
    ...(report?.error ? [sentence(report.error)] : []),
    ...(report?.global_kb_error
      ? [
          (zh ? "知识库不能使用：" : "The library cannot be used: ") +
            sentence(report.global_kb_error),
        ]
      : []),
  ];
}

/** The kernel reports errors in English; the frequent ones are explained in plain words. */
export function explainKernelError(
  message: string,
  language: Language,
): string {
  // A request that the kernel refuses names the kind of error first, a task does not.
  const said = message.replace(
    /^(?:MathSkillError|DamagedLibrary|InvalidId): /,
    "",
  );
  const [, paper, reason] = UNCHECKED.exec(said) ?? [];
  if (paper && reason)
    return language === "zh-CN"
      ? `文献 ${paper} 没能核对：${explainKernelError(reason, language)}`
      : `Paper ${paper} could not be checked: ${explainKernelError(reason, language)}`;
  return reword(said, KERNEL_ERRORS, language);
}

function reword(
  message: string,
  rewordings: Rewordings,
  language: Language,
): string {
  for (const [pattern, ...wording] of rewordings) {
    const match = pattern.exec(message);
    if (match) return say(wording, language).replace("$1", match[1] ?? "");
  }
  return message;
}
