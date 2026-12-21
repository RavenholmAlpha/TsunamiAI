import { pathToFileURL } from "node:url";
import { app } from "electron";

const data = process.env.TSUNAMI_CANCELLATION_DATA;
const entry = process.env.TSUNAMI_CANCELLATION_MAIN;
if (!data || !entry)
  throw new Error("Dedicated cancellation fixture paths are required");
process.on("unhandledRejection", (error) => {
  console.error("UNHANDLED_REJECTION", error);
  app.exit(1);
});
// Tests do not need to take the screen.
if (process.platform === "darwin") app.setActivationPolicy("prohibited");
app.setPath("userData", data);
app.setPath("sessionData", data);
void import(pathToFileURL(entry).href).catch((error) => {
  console.error(error);
  app.exit(1);
});
