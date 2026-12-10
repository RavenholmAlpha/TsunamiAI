/** Built-in tools selected by the desktop product, independent of Engine defaults. */
export function executionToolNames(
  platform: NodeJS.Platform = process.platform,
): string[] {
  return [
    "read",
    platform === "win32" ? "powershell" : "bash",
    "edit",
    "write",
    "grep",
    "find",
    "ls",
  ];
}
