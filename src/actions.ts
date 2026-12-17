import { writeFileSync } from "node:fs";
import type { Cdp } from "./cdp.ts";
import { centreFn } from "./snapshot.ts";

export interface Page {
  cdp: Cdp;
  sessionId: string;
  /** The generation of the last `state` this daemon handed out. */
  gen: number;
}

interface EvalResult {
  result: { value?: unknown; objectId?: string; subtype?: string };
  exceptionDetails?: { text: string; exception?: { description?: string } };
}

export async function evaluate<T>(p: Page, expression: string): Promise<T> {
  const r = await p.cdp.send<EvalResult>(
    "Runtime.evaluate",
    { expression, returnByValue: true, awaitPromise: true },
    p.sessionId,
  );
  if (r.exceptionDetails)
    throw new Error(
      `page script failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`,
    );
  return r.result.value as T;
}

/** The element behind `[index]` of the latest state. An index from an older generation or an older document is refused. */
export async function elementObject(p: Page, index: number): Promise<string> {
  if (p.gen === 0) throw new Error("run `state` first: indices come from a state output");
  const now = await evaluate<number | null>(p, "window.__bca ? window.__bca.gen : null");
  if (now !== p.gen) throw new Error(`stale index: the page changed since state g${p.gen}; run state again`);
  const r = await p.cdp.send<EvalResult>(
    "Runtime.evaluate",
    { expression: `window.__bca.els[${Number(index) - 1}]`, returnByValue: false },
    p.sessionId,
  );
  if (!r.result.objectId || r.result.subtype === "null")
    throw new Error(`no element [${index}] in state g${p.gen}`);
  return r.result.objectId;
}

const callOn = <T>(p: Page, objectId: string, fn: string, args: unknown[] = []): Promise<T> =>
  p.cdp
    .send<EvalResult>(
      "Runtime.callFunctionOn",
      {
        objectId,
        functionDeclaration: fn,
        arguments: args.map((value) => ({ value })),
        returnByValue: true,
        awaitPromise: true,
      },
      p.sessionId,
    )
    .then((r) => {
      if (r.exceptionDetails)
        throw new Error(
          `page script failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`,
        );
      return r.result.value as T;
    });

export async function click(p: Page, objectId: string): Promise<{ x: number; y: number }> {
  const c = await callOn<{ x: number; y: number }>(p, objectId, centreFn);
  const at = { x: Math.round(c.x), y: Math.round(c.y), button: "left", clickCount: 1 };
  await p.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at }, p.sessionId);
  await p.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at }, p.sessionId);
  await p.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at }, p.sessionId);
  return { x: at.x, y: at.y };
}

export async function input(p: Page, objectId: string, text: string, clear: boolean): Promise<void> {
  await callOn(
    p,
    objectId,
    `function (clear) { this.focus(); if (clear && typeof this.select === "function") this.select(); else if (typeof this.setSelectionRange === "function") { const n = (this.value || "").length; this.setSelectionRange(n, n); } }`,
    [clear],
  );
  await p.cdp.send("Input.insertText", { text }, p.sessionId);
}

export async function selectOption(p: Page, objectId: string, value: string): Promise<string> {
  return callOn<string>(
    p,
    objectId,
    `function (v) { const o = Array.from(this.options || []).find((o) => o.value === v || o.textContent.trim().toLowerCase() === v.toLowerCase()); if (!o) throw new Error("no option " + v + "; options: " + Array.from(this.options || []).map((o) => o.textContent.trim()).join(", ")); this.value = o.value; this.dispatchEvent(new Event("input", { bubbles: true })); this.dispatchEvent(new Event("change", { bubbles: true })); return o.textContent.trim(); }`,
    [value],
  );
}

const KEYS: Record<string, { code: string; vk: number; text?: string }> = {
  Enter: { code: "Enter", vk: 13, text: "\r" },
  Tab: { code: "Tab", vk: 9 },
  Escape: { code: "Escape", vk: 27 },
  Backspace: { code: "Backspace", vk: 8 },
  ArrowDown: { code: "ArrowDown", vk: 40 },
  ArrowUp: { code: "ArrowUp", vk: 38 },
  ArrowLeft: { code: "ArrowLeft", vk: 37 },
  ArrowRight: { code: "ArrowRight", vk: 39 },
  PageDown: { code: "PageDown", vk: 34 },
  PageUp: { code: "PageUp", vk: 33 },
  Space: { code: "Space", vk: 32, text: " " },
};

export async function key(p: Page, name: string): Promise<void> {
  const k = KEYS[name === " " ? "Space" : name];
  if (!k) throw new Error(`unknown key "${name}"; known: ${Object.keys(KEYS).join(", ")}`);
  const base = {
    key: name === "Space" ? " " : name,
    code: k.code,
    windowsVirtualKeyCode: k.vk,
    nativeVirtualKeyCode: k.vk,
  };
  await p.cdp.send(
    "Input.dispatchKeyEvent",
    { type: k.text ? "keyDown" : "rawKeyDown", ...base, ...(k.text ? { text: k.text } : {}) },
    p.sessionId,
  );
  await p.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base }, p.sessionId);
}

export async function scroll(p: Page, direction: "up" | "down" | "top" | "bottom"): Promise<void> {
  const expr =
    direction === "top"
      ? "window.scrollTo(0,0)"
      : direction === "bottom"
        ? "window.scrollTo(0,document.documentElement.scrollHeight)"
        : `window.scrollBy(0,${direction === "down" ? "" : "-"}Math.round(window.innerHeight*0.8))`;
  await evaluate(p, expr);
}

export async function screenshot(p: Page, file: string): Promise<void> {
  const r = await p.cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png" }, p.sessionId);
  writeFileSync(file, Buffer.from(r.data, "base64"));
}

export async function extract(p: Page, objectId: string | null, table: boolean): Promise<string> {
  if (!objectId) return evaluate<string>(p, "document.body ? document.body.innerText : ''");
  return callOn<string>(
    p,
    objectId,
    table
      ? `function () { const t = this.closest("table") || this.querySelector("table"); if (!t) throw new Error("no table here"); return Array.from(t.querySelectorAll("tr")).map((r) => Array.from(r.children).map((c) => c.textContent.replace(/\\s+/g, " ").trim()).join(" | ")).join("\\n"); }`
      : `function () { return (this.innerText || this.value || this.textContent || "").trim(); }`,
  );
}
