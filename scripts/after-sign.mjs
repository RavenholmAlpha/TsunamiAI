import { spawnSync } from "node:child_process";
import path from "node:path";
import { Arch } from "electron-builder";

/** The afterSign hook of electron-builder: an app that does not work gets no installer. */
export function afterSign({ appOutDir, arch, electronPlatformName, packager }) {
  if (Arch[arch] !== process.arch)
    throw new Error(
      `Cannot build for ${Arch[arch]} on a computer with ${process.arch}: the native modules, the Python kernel and the browser in the package come from this computer.`,
    );
  const app =
    electronPlatformName === "darwin"
      ? path.join(appOutDir, `${packager.appInfo.productFilename}.app`)
      : appOutDir;
  const { status } = spawnSync(
    process.execPath,
    ["--import", "tsx", "tests/packaged-check.ts", app],
    { cwd: packager.projectDir, stdio: "inherit" },
  );
  if (status !== 0)
    throw new Error(
      "The packaged app did not pass its check, so no installer is built. The reasons are listed above.",
    );
}
