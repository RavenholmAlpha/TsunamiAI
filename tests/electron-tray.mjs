// Run inside real Electron after `npm run build:electron`:
//   npx electron tests/electron-tray.mjs
// Verifies the tray icon is non-empty and a Tray with a context menu builds.
import { app, Menu, nativeImage, Tray } from "electron";
import { trayIcon } from "../dist-electron/desktop/tray-icon.js";

app.whenReady().then(() => {
  let ok = false;
  try {
    const icon = trayIcon(nativeImage);
    const size = icon.getSize();
    const bitmap = icon.toBitmap();
    const opaque = bitmap.filter(
      (_, i) => i % 4 === 3 && bitmap[i] === 0xff,
    ).length;
    const tray = new Tray(icon);
    tray.setToolTip("TSUNAMI");
    tray.setContextMenu(
      Menu.buildFromTemplate([{ label: "Show TSUNAMI" }, { label: "Quit" }]),
    );
    ok =
      !icon.isEmpty() &&
      size.width === 16 &&
      opaque > 100 &&
      !tray.isDestroyed();
    console.log(
      JSON.stringify({ ok, empty: icon.isEmpty(), size, opaquePixels: opaque }),
    );
    tray.destroy();
  } catch (error) {
    console.error(error);
  }
  app.exit(ok ? 0 : 1);
});
