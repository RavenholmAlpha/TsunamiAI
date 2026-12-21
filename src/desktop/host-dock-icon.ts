import { app } from "electron";

// macOS gives every Electron process an icon in the Dock and an entry in the
// app switcher. For the Host that was a second, seemingly useless copy of the
// app, and quitting it there ended all work in the background. main.ts imports
// this first, so that the icon is gone before the rest of the app has loaded.
if (process.platform === "darwin" && process.argv.includes("--host"))
  app.setActivationPolicy("prohibited");
