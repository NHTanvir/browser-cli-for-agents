import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const NAMES = [
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
  "microsoft-edge",
  "chrome",
];
const PATHS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  String.raw`C:\Program Files\Google\Chrome\Application\chrome.exe`,
  String.raw`C:\Program Files (x86)\Google\Chrome\Application\chrome.exe`,
  String.raw`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`,
];

export function findChrome(env = process.env, exists: (p: string) => boolean = existsSync): string | null {
  if (env.BCA_CHROME && exists(env.BCA_CHROME)) return env.BCA_CHROME;
  const dirs = (env.PATH ?? "").split(process.platform === "win32" ? ";" : ":").filter(Boolean);
  for (const n of NAMES)
    for (const d of dirs)
      for (const ext of process.platform === "win32" ? [".exe", ""] : [""])
        if (exists(join(d, n + ext))) return join(d, n + ext);
  return PATHS.find((p) => exists(p)) ?? null;
}

export interface LaunchOptions {
  chrome?: string;
  headless: boolean;
  userDataDir: string;
}

/** Always a private profile and a random debugging port: nothing of the user's own browser is touched. */
export function chromeArgs(o: LaunchOptions): string[] {
  return [
    "--remote-debugging-port=0",
    `--user-data-dir=${o.userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    ...(o.headless ? ["--headless=new"] : []),
    "about:blank",
  ];
}

export interface Launched {
  proc: ChildProcess;
  pid: number;
  wsUrl: string;
}

export async function launch(o: LaunchOptions): Promise<Launched> {
  const chrome = o.chrome ?? findChrome();
  if (!chrome)
    throw new Error("Chrome, Edge or Chromium was not found; set BCA_CHROME or pass --chrome PATH");
  mkdirSync(o.userDataDir, { recursive: true });
  const proc = spawn(chrome, chromeArgs(o), { stdio: "ignore", detached: process.platform !== "win32" });
  proc.unref();
  const file = join(o.userDataDir, "DevToolsActivePort");
  for (let i = 0; i < 200; i++) {
    if (proc.exitCode !== null) throw new Error(`the browser exited immediately (code ${proc.exitCode})`);
    if (existsSync(file)) {
      const [port, path] = readFileSync(file, "utf8").split("\n");
      if (port && path) return { proc, pid: proc.pid as number, wsUrl: `ws://127.0.0.1:${port}${path}` };
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  proc.kill();
  throw new Error("the browser did not open a debugging port in 20 seconds");
}

/** `http://host:port` or `ws://...` of an already running browser. */
export async function resolveCdpUrl(url: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  if (url.startsWith("ws://") || url.startsWith("wss://")) return url;
  const res = await fetchImpl(`${url.replace(/\/$/, "")}/json/version`);
  const j = (await res.json()) as { webSocketDebuggerUrl?: string };
  if (!j.webSocketDebuggerUrl) throw new Error(`${url} did not return a webSocketDebuggerUrl`);
  return j.webSocketDebuggerUrl;
}
