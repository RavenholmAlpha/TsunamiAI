import type { Language } from "./contracts.js";

/** The risks that the Host gives as reasons for an approval. */
const CHINESE: Readonly<Record<string, string>> = {
  "The target is outside the project root.": "目标在项目文件夹之外。",
  "An external MCP server may read, modify or transmit data.":
    "外部 MCP 服务器可能读取、修改或外传数据。",
  "The command may have destructive or external side effects.":
    "这条命令可能删除内容，或影响到项目之外。",
  "The agent requested a mutating operation.": "这项操作会修改内容。",
  "This command can change files or run external programs.":
    "这条命令可能修改文件或运行外部程序。",
  "This writes a file in the project.": "会在项目中写入文件。",
  "Deletes the sub-agent worktree and branch, including uncommitted changes.":
    "删除子代理的工作区和分支，包括未提交的修改。",
  "Merges a sub-agent branch into the working tree.":
    "把子代理的分支合并到当前工作区。",
  "Copies source files into an immutable project snapshot and updates the LanceDB index.":
    "把原文件复制到文献库，并更新索引。",
  "Reads source files from the project or authorized external folders, copies them into the Global or Project Knowledge Base snapshot, and updates the LanceDB index.":
    "从项目或已授权的外部目录读取文献，复制到全局或项目文献库并更新索引。",
  "Scans files in read-only mode to update L0 discovery radar.":
    "只读扫描文件，更新文献雷达。",
  "Updates derived MethodCards in the project catalog.":
    "修改文献库中的方法卡。",
  "Executes a Python numerical/plotting script in the project directory (isolated subprocess, no OS sandbox).":
    "在项目文件夹中以独立进程运行 Python 脚本，没有系统沙箱隔离。",
};

export function approvalRisk(risk: string, language: Language): string {
  return (language === "zh-CN" && CHINESE[risk]) || risk;
}
