import fs from "node:fs";
import type { Language } from "../shared/contracts.js";

/**
 * Refuses to work in a project whose folder was moved, renamed or deleted, or
 * is on a disk that is not connected. What starts there regardless creates an
 * empty folder in its place, and the results end up where nobody looks.
 */
export function requireProjectFolder(
  rootPath: string,
  language: Language,
): void {
  try {
    if (fs.statSync(rootPath).isDirectory()) return;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // Only its absence is certain; a folder that may not be read is still there.
    if (code !== "ENOENT" && code !== "ENOTDIR") return;
  }
  throw Object.assign(
    new Error(
      language === "zh-CN"
        ? `找不到项目文件夹：${rootPath}。它可能被移动、改名或删除了，或者所在的磁盘没有连接。请把文件夹放回原处（或连接磁盘）后重试；如果它已经换了位置，请用“添加项目”打开新位置，原来的对话仍留在这个旧项目里。`
        : `The project folder is not there: ${rootPath}. It may have been moved, renamed or deleted, or its disk is not connected. Put the folder back (or connect the disk) and try again; if it is in a new place, open that with “Add project”, while the earlier conversations stay with this old project.`,
    ),
    { code: "PROJECT_FOLDER_MISSING" },
  );
}
