const { contextBridge } = require("electron");
contextBridge.exposeInMainWorld("independentBridgeProbe", {
  shape: (signal) => ({
    tag: Object.prototype.toString.call(signal),
    constructorName: signal?.constructor?.name,
    keys: Object.keys(signal ?? {}),
    aborted: signal?.aborted,
    addEventListenerType: typeof signal?.addEventListener,
    removeEventListenerType: typeof signal?.removeEventListener,
    abortType: typeof signal?.abort,
  }),
});
