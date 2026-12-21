import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  forgetTask,
  type LibraryTask,
  markTaskEnded,
  rememberedTasks,
  rememberTask,
} from "../src/renderer/sci/libraryTasks.js";
import {
  announcement,
  explainKernelError,
  phaseText,
  taskSummary,
  wholeSeconds,
} from "../src/renderer/sci/libraryTaskText.js";
import type {
  SciBatchIngestResult,
  SciJobRecord,
  SciLibraryTaskKind,
  SciTaskProgress,
} from "../src/shared/sci-contracts.js";

const importResult: SciBatchIngestResult = {
  kb_scope: "global",
  ingested: [],
  skipped: [],
  failed: [],
  ingested_count: 0,
  skipped_count: 0,
  failed_count: 0,
  blocks_added: 0,
  cards_created: 0,
  cancelled: false,
};

function task(
  kind: SciLibraryTaskKind,
  job: Partial<SciJobRecord> = {},
  extra: Partial<LibraryTask> = {},
): LibraryTask {
  return {
    id: "job-1",
    kind,
    job: {
      job_id: "job-1",
      kind,
      project_root: "/library",
      status: "succeeded",
      started_at: "2026-12-17T08:00:00Z",
      elapsed_ms: 725_400,
      ...job,
    },
    ...extra,
  };
}

const zh = (item: LibraryTask) => taskSummary(item, "zh-CN");
const en = (item: LibraryTask) => taskSummary(item, "en-US");

describe("what a finished library task says", () => {
  it("counts imported, known and failed papers and explains the failures", () => {
    const item = task("batch_ingest", {
      result: {
        ...importResult,
        ingested_count: 1180,
        skipped_count: 40,
        failed_count: 3,
        blocks_added: 24_123,
        cards_created: 12_900,
        failed: [
          {
            source: "/Users/me/papers/broken.pdf",
            error: "Stream has ended unexpectedly",
          },
          {
            source: "/Users/me/papers/notes.docx",
            error: "Unsupported file type: .docx",
          },
          {
            source: "/Users/me/papers/odd.pdf",
            error: "Something new happened",
          },
        ],
      } as unknown as Record<string, unknown>,
    });
    expect(zh(item)).toEqual({
      tone: "warn",
      text: "已导入 1,180 篇文献，40 篇之前已在库中，3 个文件未能导入。新增 24,123 个文本块、12,900 张方法卡，用时 12m 5s。",
      lists: [
        {
          label: "查看未能导入的 3 个文件",
          items: [
            {
              source: "/Users/me/papers/broken.pdf",
              reason: "PDF 已损坏或不完整",
            },
            {
              source: "/Users/me/papers/notes.docx",
              reason: "不支持 .docx 文件",
            },
            {
              source: "/Users/me/papers/odd.pdf",
              reason: "Something new happened",
            },
          ],
        },
      ],
    });
    expect(en(item).text).toBe(
      "Imported 1,180 papers; 40 were already in the library; 3 files could not be imported. Added 24,123 text blocks and 12,900 method cards in 12m 5s.",
    );
    expect(en(item).lists?.[0]?.items.map((entry) => entry.reason)).toEqual([
      "The PDF is damaged or incomplete",
      ".docx files are not supported",
      "Something new happened",
    ]);
  });

  it("names copies within an import, empty files and files it left out", () => {
    const item = task("batch_ingest", {
      result: {
        ...importResult,
        ingested_count: 2,
        blocks_added: 30,
        cards_created: 4,
        duplicate_count: 1,
        duplicates: [
          {
            source: "/papers/b copy.pdf",
            document_id: "b",
            duplicate_of: "/papers/b.pdf",
          },
        ],
        failed_count: 1,
        failed: [{ source: "/papers/empty.pdf", error: "The file is empty" }],
        left_out_count: 412,
        left_out: [
          { kind: ".png", count: 300 },
          { kind: ".docx", count: 60 },
          { kind: ".djvu", count: 40 },
          { kind: "symlink", count: 7 },
          { kind: "", count: 3 },
          { kind: ".aux", count: 1 },
          { kind: ".log", count: 1 },
        ],
      } as unknown as Record<string, unknown>,
    });
    expect(zh(item).text).toBe(
      "已导入 2 篇文献，1 个文件与本次导入的其他文件内容相同，1 个文件未能导入。新增 30 个文本块、4 张方法卡，用时 12m 5s。文件夹里另有 412 个文件没有导入，因为类型不支持或只是链接：.png 300 个、.docx 60 个、.djvu 40 个、链接 7 个、无扩展名 3 个等。",
    );
    expect(zh(item).tone).toBe("warn");
    expect(zh(item).lists).toEqual([
      {
        label: "查看未能导入的 1 个文件",
        items: [{ source: "/papers/empty.pdf", reason: "文件是空的" }],
      },
      {
        label: "查看内容重复的 1 个文件",
        items: [
          {
            source: "/papers/b copy.pdf",
            reason: "与 b.pdf 内容相同，只导入了 b.pdf",
          },
        ],
      },
    ]);
    expect(en(item).text).toBe(
      "Imported 2 papers; 1 file was a copy of another file in this import; 1 file could not be imported. Added 30 text blocks and 4 method cards in 12m 5s. 412 other files in the folder were left out because their type is not supported or they are links: 300 .png, 60 .docx, 40 .djvu, 7 links, 3 without extension and others.",
    );
    expect(en(item).lists?.map((list) => [list.label, list.items])).toEqual([
      [
        "Show 1 file that could not be imported",
        [{ source: "/papers/empty.pdf", reason: "The file is empty" }],
      ],
      [
        "Show 1 file that is a copy of another",
        [
          {
            source: "/papers/b copy.pdf",
            reason: "Same content as b.pdf; only b.pdf was imported",
          },
        ],
      ],
    ]);
  });

  it("says when the list of failures is cut", () => {
    const item = task("batch_ingest", {
      result: {
        ...importResult,
        ingested_count: 1,
        failed_count: 612,
        failed: Array.from({ length: 500 }, (_, index) => ({
          source: `/papers/${index}.pdf`,
          error: "Cannot read an empty file",
        })),
      } as unknown as Record<string, unknown>,
    });
    expect(zh(item).lists?.[0]).toMatchObject({
      label: "查看未能导入的 612 个文件",
      note: "这里只列出前 500 个。",
    });
    expect(en(item).lists?.[0]?.note).toBe("Only the first 500 are listed.");
  });

  it("points out papers without any text", () => {
    const item = task("batch_ingest", {
      result: {
        ...importResult,
        ingested_count: 2,
        blocks_added: 12,
        ingested: [
          {
            document_id: "a",
            title: "A",
            block_count: 12,
            cards_created: 0,
            source: "/papers/a.pdf",
          },
          {
            document_id: "scan",
            title: "Scan",
            block_count: 0,
            cards_created: 0,
            source: "/papers/scan.pdf",
          },
        ],
      } as unknown as Record<string, unknown>,
    });
    expect(zh(item).lists).toEqual([
      {
        label: "查看没有提取到文字的 1 篇文献",
        items: [
          {
            source: "/papers/scan.pdf",
            reason: "可能是扫描件，检索不到它的内容",
          },
        ],
      },
    ]);
  });

  it("distinguishes nothing new, nothing usable and nothing found", () => {
    const text = (result: Partial<SciBatchIngestResult>) =>
      zh(
        task("batch_ingest", {
          result: { ...importResult, ...result } as unknown as Record<
            string,
            unknown
          >,
        }),
      ).text;
    expect(text({ skipped_count: 40 })).toBe("没有新文献，40 篇之前已在库中。");
    expect(text({ failed_count: 2 })).toBe(
      "没有导入任何文献，2 个文件未能导入。",
    );
    expect(text({})).toBe(
      "没有找到可以导入的文件。支持 PDF、TeX、Markdown 和 TXT。",
    );
    expect(
      text({ left_out_count: 1, left_out: [{ kind: ".docx", count: 1 }] }),
    ).toBe(
      "没有找到可以导入的文件。支持 PDF、TeX、Markdown 和 TXT。文件夹里另有 1 个文件没有导入，因为类型不支持或只是链接：.docx 1 个。",
    );
  });

  it("says that a cancelled import kept its papers and can be continued", () => {
    const item = task("batch_ingest", {
      status: "cancelled",
      cancel_requested: true,
      result: {
        ...importResult,
        ingested_count: 320,
        blocks_added: 6000,
        cards_created: 3000,
        cancelled: true,
      } as unknown as Record<string, unknown>,
    });
    expect(zh(item)).toMatchObject({
      tone: "warn",
      text: "导入已停止。已导入 320 篇文献。已导入的文献会保留在知识库中，再次导入相同的文件或文件夹会从这里继续。",
      again: "继续导入",
    });
    expect(en(item)).toMatchObject({
      text: "The import was stopped. Imported 320 papers. Imported papers stay in the library; importing the same files or folder again continues from here.",
      again: "Continue import",
    });
  });

  it("says that a task cancelled while waiting never started", () => {
    expect(
      zh(task("batch_ingest", { status: "queued", cancel_requested: true }))
        .text,
    ).toBe("导入已取消，还没有开始。");
    expect(en(task("check", { status: "cancelled" })).text).toBe(
      "Integrity check stopped. What the library already holds is unchanged.",
    );
  });

  it("explains an import interrupted by a restart of the kernel", () => {
    const item: LibraryTask = {
      id: "job-1",
      kind: "batch_ingest",
      interrupted: true,
    };
    expect(zh(item)).toEqual({
      tone: "warn",
      text: "导入中断：科学计算内核重新启动了。已经导入的文献都保留在知识库中，再次导入相同的文件或文件夹会从这里继续。",
      again: "继续导入",
    });
    expect(en({ ...item, kind: "rebuild" })).toEqual({
      tone: "warn",
      text: "Index rebuild was interrupted because the scientific kernel restarted. Start it again to finish it.",
      again: "Start again",
    });
  });

  it("gives the reason of a failed task and of one that never started", () => {
    expect(
      zh(
        task("batch_ingest", {
          status: "failed",
          error: "OSError: [Errno 28] No space left on device",
        }),
      ),
    ).toEqual({
      tone: "err",
      text: "导入出错停止：磁盘空间不足。已经导入的文献都保留在知识库中，再次导入相同的文件或文件夹会从这里继续。",
      again: "继续导入",
    });
    const refused: LibraryTask = {
      id: "start-1",
      kind: "radar_scan",
      startError: new Error(
        'Error invoking remote method \'tsunami:request\': Error: Radar source path does not exist\n[TSUNAMI_REQUEST:{"code":"REQUEST_FAILED","outcome":"unknown","operationId":"op-1"}]',
      ),
    };
    expect(en(refused)).toEqual({
      tone: "err",
      text: "Radar scan did not start: The folder to scan does not exist. It may have been moved, renamed or deleted, or its disk is not connected",
      again: "Try again",
    });
    // The Host answers in both languages; the panel shows the one in use.
    const unauthorized: LibraryTask = {
      ...refused,
      startError: new Error(
        'Error invoking remote method \'tsunami:request\': Error: 这个目录还没有授权给雷达扫描。请先在文献面板点击“+ 授权目录”添加它或它的上级目录，然后重新扫描。 / This folder is not authorized for radar scans. Add it, or a folder above it, with “+ Authorize folder” in the literature panel, then scan again.\n[TSUNAMI_REQUEST:{"code":"REQUEST_FAILED","outcome":"not_started","operationId":"op-2"}]',
      ),
    };
    expect(zh(unauthorized).text).toBe(
      "扫描雷达目录没有开始：这个目录还没有授权。请先点击“+ 授权目录”添加它或它的上级目录，然后重新扫描",
    );
    expect(en(unauthorized).text).toBe(
      "Radar scan did not start: This folder is not authorized. Add it, or a folder above it, with “+ Authorize folder”, then scan again",
    );
    // The kernel says the same to a scan that reached it.
    expect(
      zh(
        task("radar_scan", {
          status: "failed",
          error:
            "MathSkillError: Radar source path is outside project: the user must authorize the folder first, with “+ 授权目录” / “+ Authorize folder” in the literature panel",
        }),
      ).text,
    ).toBe(
      "扫描雷达目录没有完成：这个目录还没有授权。请先点击“+ 授权目录”添加它或它的上级目录，然后重新扫描",
    );
  });

  it("says that the library folder cannot be written, and that nothing was lost", () => {
    const failed = (error: string) =>
      task("batch_ingest", { status: "failed", error });
    const denied = failed(
      "MathSkillError: Cannot write to the library folder /Users/me/Library/sci-global-kb: Permission denied. Nothing of the library was lost",
    );
    expect(zh(denied).text).toBe(
      "导入出错停止：没有写入知识库文件夹的权限（/Users/me/Library/sci-global-kb）。知识库已有的内容没有丢失，请检查这个文件夹的权限后再试。已经导入的文献都保留在知识库中，再次导入相同的文件或文件夹会从这里继续。",
    );
    expect(en(denied).text).toBe(
      "The import stopped with an error: There is no permission to write to the library folder (/Users/me/Library/sci-global-kb). Nothing the library held was lost; check the permissions of this folder and try again. Papers already imported stay in the library; importing the same files or folder again continues from here.",
    );
    const full = failed(
      "MathSkillError: Cannot write to the library folder /Volumes/Small/kb: No space left on device. Nothing of the library was lost",
    );
    expect(zh(full).text).toBe(
      "导入出错停止：知识库所在的磁盘已满，无法写入（/Volumes/Small/kb）。知识库已有的内容没有丢失，请腾出空间后再试。已经导入的文献都保留在知识库中，再次导入相同的文件或文件夹会从这里继续。",
    );
    expect(en(full).text).toBe(
      "The import stopped with an error: The disk of the library is full, so nothing can be written (/Volumes/Small/kb). Nothing the library held was lost; free some space and try again. Papers already imported stay in the library; importing the same files or folder again continues from here.",
    );
    const exfat =
      "Cannot write to the library folder /Volumes/Stick/kb: Operation not supported. Nothing of the library was lost";
    expect(explainKernelError(exfat, "zh-CN")).toBe(
      "知识库所在的磁盘（/Volumes/Stick/kb）的格式不支持检索索引，例如 ExFAT。知识库已有的内容没有丢失，请把知识库放在电脑自带的磁盘或 APFS 格式的磁盘上",
    );
    expect(explainKernelError(exfat, "en-US")).toBe(
      "The search index cannot be written to a disk with the format of this one (/Volumes/Stick/kb), such as ExFAT. Nothing the library held was lost; keep the library on the built-in disk or on one with the APFS format",
    );
  });

  it("explains what the kernel refused, whether or not it names the kind of error", () => {
    const failed = (error: string) =>
      en(task("batch_ingest", { status: "failed", error })).text;
    for (const kind of ["", "MathSkillError: "])
      expect(
        failed(`${kind}The library folder does not exist: /Volumes/Lab/kb`),
      ).toMatch(
        /^The import stopped with an error: The library folder is not there: \/Volumes\/Lab\/kb\. It may have been moved, renamed or deleted, or its disk is not connected\. Put the folder back \(or connect the disk\) and try again, or choose another folder in the settings\. /,
      );
    expect(failed("MathSkillError: The file is empty")).toMatch(
      /^The import stopped with an error: The file is empty\. /,
    );
    expect(
      failed(
        "DamagedLibrary: catalog/index integrity failed; run verify/rebuild (stale block index)",
      ),
    ).toMatch(
      /^The import stopped with an error: The search index is damaged or does not match the files/,
    );
    expect(
      failed(
        "DamagedLibrary: catalog/index integrity failed; run verify/rebuild (Cannot write to the library folder /Volumes/Small/kb: No space left on device. Nothing of the library was lost)",
      ),
    ).toMatch(
      /^The import stopped with an error: The disk of the library is full, so nothing can be written \(\/Volumes\/Small\/kb\)/,
    );
  });

  it.each([
    ["its source files are missing as well", "它的原文件也不见了"],
    ["its text blocks cannot be read either", "它的文本块也无法读取"],
    [
      "its text blocks are not those of its source files",
      "它的文本块与原文件不一致",
    ],
    [
      "its source file reads differently now from when it was imported",
      "从原文件读出的内容与导入时不同",
    ],
  ])("says in Chinese why a paper could not be repaired: %s", (why, said) => {
    expect(explainKernelError(why, "zh-CN")).toBe(said);
  });

  it("does not give the time of a short import in milliseconds", () => {
    const item = task("batch_ingest", {
      elapsed_ms: 412,
      result: {
        ...importResult,
        ingested_count: 2,
        blocks_added: 4,
        cards_created: 3,
      } as unknown as Record<string, unknown>,
    });
    expect(zh(item).text).toBe(
      "已导入 2 篇文献。新增 4 个文本块、3 张方法卡，用时不到 1 秒。",
    );
    expect(en(item).text).toBe(
      "Imported 2 papers. Added 4 text blocks and 3 method cards in less than a second.",
    );
    expect([wholeSeconds(412), wholeSeconds(1_900)]).toEqual(["0s", "1s"]);
  });

  it("says that the kernel is busy when it does not answer in time", () => {
    const late = "Sci sidecar method 'kb_stats' timed out after 60000ms";
    expect(explainKernelError(late, "zh-CN")).toBe(
      "科学计算内核正忙，没有及时答复。它可能正在导入文献或重建索引，请稍后重试",
    );
    expect(explainKernelError(late, "en-US")).toBe(
      "The scientific kernel is busy and did not answer in time. It may be importing papers or rebuilding the index; try again in a moment",
    );
  });

  it("says how many links a radar scan left out", () => {
    const scanned = task("radar_scan", {
      result: {
        batch_id: "default",
        scanned_files: 12,
        total_radar_entries: 2012,
        failed: [],
        left_out: [{ kind: "symlink", count: 3 }],
        left_out_count: 3,
        cancelled: false,
      },
    });
    expect(zh(scanned)).toEqual({
      tone: "ok",
      text: "已扫描 12 个文件，雷达中现有 2,012 条。文件夹里有 3 个链接没有扫描。",
    });
    expect(en(scanned).text).toBe(
      "Scanned 12 files; the radar now holds 2,012 entries. 3 links in the folder were left out.",
    );
    expect(
      zh(
        task("radar_scan", {
          status: "failed",
          error:
            "MathSkillError: No supported documents found for radar scan: 1 link was left out",
        }),
      ).text,
    ).toBe(
      "扫描雷达目录没有完成：没有找到可以扫描的文件（支持 PDF、TeX、Markdown 和 TXT）。文件夹里有 1 个链接没有扫描",
    );
    expect(
      en(
        task("radar_scan", {
          status: "failed",
          error: "MathSkillError: No supported documents found for radar scan",
        }),
      ).text,
    ).toBe(
      "Radar scan did not finish: No files to scan were found (PDF, TeX, Markdown and TXT are supported)",
    );
  });

  it("says that the papers were imported although their embeddings failed", () => {
    const item = task("batch_ingest", {
      result: {
        ...importResult,
        ingested_count: 2,
        blocks_added: 30,
        cards_created: 4,
        profile_id: "local",
        embedding_error: "No space left on device",
      } as unknown as Record<string, unknown>,
    });
    expect(zh(item)).toEqual({
      tone: "warn",
      text: "已导入 2 篇文献。新增 30 个文本块、4 张方法卡，用时 12m 5s。语义向量没有算出来：磁盘空间不足。下次导入时会补算。",
    });
    expect(en(item).text).toBe(
      "Imported 2 papers. Added 30 text blocks and 4 method cards in 12m 5s. Their embeddings could not be computed: The disk is full. The next import will add them.",
    );
  });

  it("tells papers that could not be checked from damaged ones", () => {
    const unchecked = [
      "could not check smith-2020: extraction took longer than 600 s",
      "could not check weber-2021: Permission denied. macOS may be denying access",
    ];
    expect(
      zh(task("check", { result: { ok: false, issues: unchecked } })),
    ).toEqual({
      tone: "warn",
      text: "校验完成，没有发现问题，但有 2 篇文献没能核对。",
      lists: [
        {
          label: "查看没能核对的 2 篇文献",
          items: [
            { source: "smith-2020", reason: "读取超过 600 秒，已放弃" },
            { source: "weber-2021", reason: "没有读取权限" },
          ],
        },
      ],
    });
    const both = task("check", {
      result: { ok: false, issues: ["stale block index", unchecked[0]] },
    });
    expect(zh(both)).toMatchObject({
      tone: "err",
      text: "校验完成，发现 1 个问题。重建索引就能修复。另有 1 篇文献没能核对。",
    });
    expect(zh(both).lists).toHaveLength(2);
    expect(en(both).text).toBe(
      "Check finished: 1 problem found. Rebuilding the index repairs this. 1 paper could not be checked.",
    );
  });

  it("names the papers that are set aside and what to do about each", () => {
    const blocks = {
      document_id: "smith-2020",
      file: "catalog/blocks/smith-2020.jsonl",
      problem: "blocks_unreadable",
      message:
        "the text blocks of the paper cannot be read (line 11: Unterminated string)",
      advice: "rebuild the index to repair it",
    };
    const source = {
      document_id: "weber-2021",
      file: "sources/weber-2021/weber.pdf",
      problem: "source_missing",
      message: "the stored source file is missing",
      advice:
        "put the original file back in its place, or import the paper again from your copy",
    };
    const copy = {
      file: "catalog/method-cards/smith-2020 2.jsonl",
      problem: "stray_file",
      message: "the file belongs to no paper of the library and is ignored",
      advice: "delete it if you do not need it",
    };
    const checked = task("check", {
      result: {
        ok: false,
        issues: [
          `paper set aside: smith-2020: ${blocks.file}: ${blocks.message}`,
          `paper set aside: weber-2021: ${source.file}: ${source.message}`,
          `${copy.file}: ${copy.message}`,
        ],
        set_aside: [blocks, source],
        problems: [copy],
      },
    });
    expect(zh(checked)).toEqual({
      tone: "err",
      text: "校验完成：2 篇文献因文件损坏被搁置，知识库其余内容照常可用。另有 1 个文件有问题，不影响使用。重建索引会修复能修复的部分。",
      lists: [
        {
          label: "查看被搁置的 2 篇文献",
          items: [
            {
              source: "catalog/blocks/smith-2020.jsonl",
              reason: "文献 smith-2020：文本块文件已损坏。重建索引可以修复。",
            },
            {
              source: "sources/weber-2021/weber.pdf",
              reason:
                "文献 weber-2021：保存的原文件不见了。请把原文件放回原处，或者用你手里的副本重新导入这篇文献。",
            },
          ],
        },
        {
          label: "查看有问题的 1 个文件",
          items: [
            {
              source: "catalog/method-cards/smith-2020 2.jsonl",
              reason:
                "这个文件不属于知识库中的任何文献，已被忽略。不需要的话可以删除。",
            },
          ],
        },
      ],
    });
    expect(en(checked).text).toBe(
      "Check finished: 2 papers are set aside because a file of theirs is damaged; the rest of the library works as before. 1 other file has a problem that stops nothing. Rebuilding the index repairs what can be repaired.",
    );
    expect(en(checked).lists?.[0]?.items[1]?.reason).toBe(
      "Paper weber-2021: the stored source file is missing. Put the original file back in its place, or import the paper again from your copy.",
    );

    const rebuilt = task("rebuild", {
      result: {
        ok: true,
        documents: 1233,
        blocks: 25_013,
        method_cards: 13_330,
        radar_entries: 2000,
        repaired: [
          { document_id: "smith-2020", file: blocks.file },
          {
            file: "catalog/radar/entries.jsonl",
            kept: "catalog/damaged/radar/entries.jsonl",
          },
        ],
        set_aside: [
          {
            document_id: "weber-2021",
            file: "catalog/documents/weber-2021.json",
            problem: "record_missing",
            message: "the record of the paper is missing",
            not_repaired: "its text blocks cannot be read either",
            advice: "import the paper again from your copy",
          },
        ],
        problems: [copy],
        altered: ["lee-2019"],
        unchecked: [
          "could not check kim-2018: extraction took longer than 600 s",
        ],
      },
    });
    expect(zh(rebuilt)).toEqual({
      tone: "warn",
      text: "索引已重建：1,233 篇文献、25,013 个文本块、13,330 张方法卡、2,000 条雷达条目。修复了 2 个文件。仍有 1 篇文献被搁置，其余内容照常可用。另有 1 个文件有问题，不影响使用。1 篇文献的文本块与原文件不一致，没能自动修复。1 篇文献没能核对。",
      lists: [
        {
          label: "查看修复的 2 个文件",
          items: [
            { source: blocks.file, reason: "文献 smith-2020：已修复。" },
            {
              source: "catalog/radar/entries.jsonl",
              reason:
                "已去掉无法读取的部分，原来的文件保存在 catalog/damaged/radar/entries.jsonl。",
            },
          ],
        },
        {
          label: "查看被搁置的 1 篇文献",
          items: [
            {
              source: "catalog/documents/weber-2021.json",
              reason:
                "文献 weber-2021：文献记录文件不见了。没能修复（它的文本块也无法读取）。请用你手里的副本重新导入这篇文献。",
            },
          ],
        },
        {
          label: "查看有问题的 1 个文件",
          items: [
            {
              source: copy.file,
              reason:
                "这个文件不属于知识库中的任何文献，已被忽略。不需要的话可以删除。",
            },
          ],
        },
        {
          label: "查看文本块与原文件不一致的 1 篇文献",
          items: [{ source: "lee-2019", reason: "请用原文件重新导入这篇文献" }],
        },
        {
          label: "查看没能核对的 1 篇文献",
          items: [{ source: "kim-2018", reason: "读取超过 600 秒，已放弃" }],
        },
      ],
    });
    expect(en(rebuilt).text).toBe(
      "Index rebuilt: 1,233 papers, 25,013 text blocks, 13,330 method cards, 2,000 radar entries. Repaired 2 files. 1 paper is still set aside; the rest of the library works as before. 1 other file has a problem that stops nothing. The text blocks of 1 paper do not match its source file and could not be repaired. 1 paper could not be checked.",
    );
  });

  it("does not call a file damaged that only cannot be opened", () => {
    const locked = {
      file: "catalog/method-cards/smith-2020.jsonl",
      document_id: "smith-2020",
      problem: "cards_unreadable",
      unreadable: true,
      message: "the file cannot be opened ([Errno 13] Permission denied)",
      advice: "allow access to the file",
    };
    const checked = task("check", {
      result: {
        ok: false,
        issues: [`${locked.file}: ${locked.message}`],
        problems: [locked],
      },
    });
    expect(zh(checked)).toEqual({
      tone: "warn",
      text: "校验完成：有 1 个文件有问题，不影响使用。",
      lists: [
        {
          label: "查看有问题的 1 个文件",
          items: [
            {
              source: locked.file,
              reason: "文献 smith-2020：这个文件无法打开。请允许访问这个文件。",
            },
          ],
        },
      ],
    });
    expect(en(checked).lists?.[0]?.items[0]?.reason).toBe(
      "Paper smith-2020: the file cannot be opened. Allow access to the file.",
    );

    const refused = `MathSkillError: Nothing was written, to keep what ${locked.file} holds: ${locked.message}`;
    expect(explainKernelError(refused, "zh-CN")).toBe(
      "知识库中的文件 catalog/method-cards/smith-2020.jsonl 现在无法打开。为了不丢失其中的内容，没有写入任何东西；请允许访问这个文件后再试",
    );
    expect(explainKernelError(refused, "en-US")).toBe(
      "The file catalog/method-cards/smith-2020.jsonl of the library cannot be opened. Nothing was written, so that what it holds is not lost; allow access to the file and try again",
    );
  });

  it.each([
    [
      "profile_unreadable",
      "向量配置文件已损坏，暂时不使用它的语义向量。请重新保存这个向量配置；不再需要的话可以删除这个文件。",
      false,
    ],
    [
      "vectors_unreadable",
      "语义向量文件已损坏或缺少一部分。重建索引可以修复。",
      true,
    ],
    [
      "cards_missing",
      "有 2,000 张方法卡不见了。重建索引会重新提取能从原文提取的方法卡；AI 写的方法卡找不回来。",
      true,
    ],
    [
      "radar_missing",
      "有 2,000 条雷达条目不见了。请重新扫描对应的文件夹；不再需要的话重建一次索引即可。",
      false,
    ],
    [
      "settings_unreadable",
      "知识库的设置文件已损坏，暂时使用默认设置。重建索引可以修复。",
      true,
    ],
    [
      "review_unreadable",
      "核查记录无法读取，没有计入。重建索引会去掉它（原来的文件会留一份），之后请重新核查这个文本块。",
      true,
    ],
  ])(
    "says what is wrong with a file and whether a rebuild helps: %s",
    (problem, reason, repairs) => {
      const fault = {
        file: "catalog/a.json",
        problem,
        message: "",
        advice: "",
        missing: 2000,
      };
      expect(
        zh(
          task("check", {
            result: { ok: false, issues: [], problems: [fault] },
          }),
        ),
      ).toEqual({
        tone: "warn",
        text: `校验完成：有 1 个文件有问题，不影响使用。${repairs ? "重建索引会修复能修复的部分。" : ""}`,
        lists: [
          {
            label: "查看有问题的 1 个文件",
            items: [{ source: "catalog/a.json", reason }],
          },
        ],
      });
    },
  );

  it("says that rebuilding repairs an index table that cannot be read", () => {
    const checked = task("check", {
      result: {
        ok: false,
        issues: ["unreadable index table: failed to fill whole buffer"],
      },
    });
    expect(zh(checked)).toEqual({
      tone: "err",
      text: "校验完成，发现 1 个问题。重建索引就能修复。",
      lists: [
        {
          label: "查看 1 个问题",
          items: [
            { reason: "检索索引的数据表已损坏（failed to fill whole buffer）" },
          ],
        },
      ],
    });
  });

  it("explains why a task could not work on the library", () => {
    const reason = (error: string) =>
      zh(task("rebuild", { status: "failed", error })).text;
    expect(
      reason(
        "The library is busy: another task or window is still changing it. Try again in a moment",
      ),
    ).toBe("重建索引没有完成：另一个任务或窗口正在修改知识库，请稍后再试");
    expect(
      reason(
        "could not start the extraction process: [Errno 35] Resource temporarily unavailable",
      ),
    ).toBe(
      "重建索引没有完成：无法启动读取文献的程序（[Errno 35] Resource temporarily unavailable）",
    );
    expect(
      reason("could not check smith-2020: extraction took longer than 600 s"),
    ).toBe(
      "重建索引没有完成：文献 smith-2020 没能核对：读取超过 600 秒，已放弃",
    );
  });

  it("describes check, rebuild, radar, cards and embedding in sentences", () => {
    expect(zh(task("check", { result: { ok: true, issues: [] } }))).toEqual({
      tone: "ok",
      text: "校验完成，没有发现问题。",
    });
    const damaged = task("check", {
      result: {
        ok: false,
        issues: [
          "source integrity: smith-2020",
          "stale block index",
          "stale radar vector index: local",
        ],
      },
    });
    expect(zh(damaged)).toEqual({
      tone: "err",
      text: "校验完成，发现 3 个问题。",
      lists: [
        {
          label: "查看 3 个问题",
          items: [
            { reason: "文献 smith-2020：保存的原文件被改动或丢失" },
            { reason: "文本检索索引已过期" },
            { reason: "向量配置 local 的索引已过期" },
          ],
        },
      ],
    });
    expect(
      en(
        task("check", { result: { ok: false, issues: ["stale radar index"] } }),
      ).text,
    ).toBe(
      "Check finished: 1 problem found. Rebuilding the index repairs this.",
    );
    expect(
      zh(
        task("rebuild", {
          result: {
            ok: true,
            documents: 1234,
            blocks: 25_033,
            method_cards: 13_339,
            radar_entries: 2000,
          },
        }),
      ).text,
    ).toBe(
      "索引已重建：1,234 篇文献、25,033 个文本块、13,339 张方法卡、2,000 条雷达条目。",
    );
    expect(
      zh(
        task("radar_scan", {
          result: {
            batch_id: "default",
            scanned_files: 640,
            total_radar_entries: 2000,
            parse_quality_counts: {},
            failed: [
              { source: "/a.pdf", error: "File has not been decrypted" },
            ],
            cancelled: false,
          },
        }),
      ),
    ).toEqual({
      tone: "warn",
      text: "已扫描 640 个文件，雷达中现有 2,000 条。",
      lists: [
        {
          label: "查看无法读取的 1 个文件",
          items: [{ source: "/a.pdf", reason: "PDF 有密码保护" }],
        },
      ],
    });
    expect(
      en(task("card_extract", { result: { cards_created: 13_339, cards: [] } }))
        .text,
    ).toBe("Re-extracted 13,339 method cards.");
    expect(
      zh(
        task("embed", {
          result: {
            profile_id: "local",
            blocks_embedded: 25_033,
            cards_embedded: 13_339,
          },
        }),
      ).text,
    ).toBe("语义向量已计算：25,033 个文本块、13,339 张方法卡。");
    expect(zh(task("embed", { result: { profile_id: "local" } })).text).toBe(
      "没有需要计算语义向量的内容。",
    );
  });
});

describe("what a running library task says", () => {
  const running = (
    kind: SciLibraryTaskKind,
    progress?: SciTaskProgress,
    extra: Partial<SciJobRecord> = {},
  ) => task(kind, { status: "running", progress, ...extra });

  it("names the phase in plain language", () => {
    expect(phaseText(running("batch_ingest"), "zh-CN")).toBe("正在准备");
    expect(
      phaseText(running("batch_ingest", { phase: "scanning" }), "zh-CN"),
    ).toBe("正在查找还没有入库的文献");
    expect(
      phaseText(running("batch_ingest", { phase: "extracting" }), "en-US"),
    ).toBe("Reading papers");
    expect(phaseText(running("rebuild", { phase: "indexing" }), "zh-CN")).toBe(
      "正在重建检索索引",
    );
    expect(phaseText(running("check", { phase: "indexing" }), "en-US")).toBe(
      "Checking the search index",
    );
    expect(phaseText(task("check", { status: "queued" }), "zh-CN")).toBe(
      "等待前面的任务完成",
    );
    expect(
      phaseText(
        running("batch_ingest", undefined, { cancel_requested: true }),
        "zh-CN",
      ),
    ).toBe("正在停止，等待当前步骤结束");
  });

  it("is announced only when the phase or the quarter changes", () => {
    const heard = new Set<string>();
    for (let done = 0; done <= 1234; done++)
      heard.add(
        announcement(
          running("batch_ingest", { phase: "extracting", total: 1234, done }),
          "zh-CN",
        ),
      );
    expect([...heard]).toEqual([
      "导入文献：正在读取文献",
      "导入文献：正在读取文献，已完成 25%",
      "导入文献：正在读取文献，已完成 50%",
      "导入文献：正在读取文献，已完成 75%",
      "导入文献：正在读取文献，已完成 100%",
    ]);
    expect(
      announcement(
        task("check", { result: { ok: true, issues: [] } }),
        "en-US",
      ),
    ).toBe("Integrity check: Check finished; no problems were found.");
  });
});

describe("tasks remembered across a reload", () => {
  const values = new Map<string, string>();
  beforeEach(() => {
    values.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const folder = {
    method: "sciBatchIngest",
    params: { sources: ["/papers"], scope: "global" },
  } as const;

  it("keeps how a task was started until it is dismissed", () => {
    rememberTask("job-1", folder);
    expect(rememberedTasks("p1")).toEqual([
      { jobId: "job-1", request: folder, ended: false },
    ]);
    markTaskEnded("job-1");
    expect(rememberedTasks("p1")).toEqual([
      { jobId: "job-1", request: folder, ended: true },
    ]);
    forgetTask("job-1");
    expect(rememberedTasks("p1")).toEqual([]);
  });

  it("shows tasks on a project's own library only in that project", () => {
    rememberTask("job-1", {
      method: "sciBatchIngest",
      params: { projectId: "p1", sources: ["/papers"], scope: "project" },
    });
    expect(rememberedTasks("p1")).toHaveLength(1);
    expect(rememberedTasks("p2")).toEqual([]);
    expect(rememberedTasks(undefined)).toEqual([]);
  });

  it("ignores unreadable storage", () => {
    values.set("tsunami_sci_library_tasks", "{broken");
    expect(rememberedTasks("p1")).toEqual([]);
    values.set("tsunami_sci_library_tasks", '{"a":1}');
    expect(rememberedTasks("p1")).toEqual([]);
  });
});
