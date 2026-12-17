import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { click, type Page } from "./actions.ts";

/**
 * A real <input type=file> gets its files directly. Anything else (a React button that opens a picker) is handled by
 * intercepting the file chooser, clicking, and answering the chooser with the files.
 */
export async function upload(p: Page, objectId: string, files: string[]): Promise<string> {
  const abs = files.map((f) => resolve(f));
  const missing = abs.filter((f) => !existsSync(f));
  if (missing.length) throw new Error(`file not found: ${missing.join(", ")}`);
  const isInput = await p.cdp
    .send<{ result: { value: boolean } }>(
      "Runtime.callFunctionOn",
      {
        objectId,
        functionDeclaration: 'function () { return this.tagName === "INPUT" && this.type === "file"; }',
        returnByValue: true,
      },
      p.sessionId,
    )
    .then((r) => r.result.value);
  if (isInput) {
    await p.cdp.send("DOM.setFileInputFiles", { objectId, files: abs }, p.sessionId);
    return `set ${abs.length} file(s) on the file input`;
  }
  await p.cdp.send("Page.setInterceptFileChooserDialog", { enabled: true }, p.sessionId);
  try {
    const opened = p.cdp.once(
      "Page.fileChooserOpened",
      10_000,
      (_x, s) => s === undefined || s === p.sessionId,
    );
    await click(p, objectId);
    const ev = await opened;
    await p.cdp.send("DOM.setFileInputFiles", { files: abs, backendNodeId: ev.backendNodeId }, p.sessionId);
    return `answered the file chooser with ${abs.length} file(s)`;
  } finally {
    await p.cdp
      .send("Page.setInterceptFileChooserDialog", { enabled: false }, p.sessionId)
      .catch(() => undefined);
  }
}
