import type { SciSourceFilePayload } from "../../shared/sci-contracts.js";
import type { DockRequest } from "../RightDock";

/** Read a file of a library completely; an answer of the Host only holds a part of a large one. */
export async function readSourceFile(
  request: DockRequest,
  params: Record<string, unknown>,
): Promise<SciSourceFilePayload> {
  const file = (await request(
    "sciReadSourceFile",
    params,
  )) as SciSourceFilePayload;
  const parts = [file.base64];
  let offset = file.next_offset;
  while (offset !== undefined) {
    const part = (await request("sciReadSourceFile", {
      ...params,
      offset,
    })) as SciSourceFilePayload;
    parts.push(part.base64);
    offset = part.next_offset;
  }
  return { ...file, base64: file.base64 && parts.join("") };
}
