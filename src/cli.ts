import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import skillText from "../skill/browser-cli-for-agents/SKILL.md";
import { killTree } from "./daemon.ts";
import { gc, sessions } from "./gc.ts";
import * as ipc from "./ipc.ts";
import { ipcPath, sessionDir, validName } from "./paths.ts";
import { parseAllow } from "./policy.ts";

export interface Io {
  out(text: string): void;
  err(text: string): void;
  isTTY: boolean;
  stdin: () => Promise<string>;
  script: string;
}

const OPTIONS = {
  session: { type: "string", short: "s" },
  json: { type: "boolean" },
  headless: { type: "boolean" },
  "cdp-url": { type: "string" },
  chrome: { type: "string" },
  "allow-domains": { type: "string" },
  "idle-minutes": { type: "string" },
  yes: { type: "boolean" },
  "text-chars": { type: "string" },
  append: { type: "boolean" },
  stdin: { type: "boolean" },
  out: { type: "string" },
  table: { type: "boolean" },
  text: { type: "string" },
  ms: { type: "string" },
  timeout: { type: "string" },
  done: { type: "boolean" },
  all: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

export const COMMANDS: [string, string][] = [
  [
    "open URL [--headless] [--allow-domains a.com,b.com] [--cdp-url U]",
    "Start (or reuse) the session's browser and go to URL",
  ],
  ["state [--text-chars N]", "Generation, URL, title, numbered elements, then a text summary"],
  ["click N | input N TEXT [--append|--stdin] | select N VALUE", "Act on element N of the latest state"],
  ["key NAME | scroll [up|down|top|bottom]", "Press a key (Enter, Tab, ...), scroll the page"],
  ["screenshot [--out F] | extract [N] [--table]", "Save a PNG, read text or a table"],
  ["tabs [switch N | new [URL]] | wait [--text T | --ms N]", "Tabs and waiting"],
  ["upload N FILE...", "Set files on a file input, or answer a dynamic file chooser"],
  [
    "handoff MESSAGE [--timeout S] | handoff --done",
    "Pause so the human can finish a login or check in the visible window",
  ],
  ["sessions [gc | close --all]", "List sessions, reap orphans, close everything"],
  ["close", "Close this session's browser and daemon"],
  ["skill", "Print SKILL.md for agents"],
];

export const help = (): string =>
  [
    "Usage: bca [--session NAME] [--json] <command>",
    "",
    ...COMMANDS.map(([u, d]) => `  ${u.padEnd(62)} ${d}`),
    "",
    "Exit codes: 0 ok, 1 command failed, 2 usage, 3 no such session",
  ].join("\n");

async function confirm(io: Io, msg: string, yes: boolean | undefined): Promise<boolean> {
  if (yes) return true;
  if (!io.isTTY) {
    io.err(`${msg} Pass --yes to confirm.`);
    return false;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = await rl.question(`${msg} [y/N] `);
  rl.close();
  return /^y(es)?$/i.test(a.trim());
}

const token = (name: string): string => ipc.readToken(join(sessionDir(name), "token"));
const send = (
  name: string,
  cmd: string,
  args: Record<string, unknown> = {},
  timeoutMs?: number,
): Promise<unknown> => ipc.call(ipcPath(name), token(name), cmd, args, timeoutMs);

async function alive(name: string): Promise<boolean> {
  if (!existsSync(join(sessionDir(name), "token"))) return false;
  try {
    await send(name, "ping", {}, 3000);
    return true;
  } catch {
    return false;
  }
}

async function ensureDaemon(name: string, script: string): Promise<void> {
  if (await alive(name)) return;
  mkdirSync(sessionDir(name), { recursive: true });
  rmSync(join(sessionDir(name), "daemon.json"), { force: true });
  spawn(process.execPath, [script, "__daemon", name], { detached: true, stdio: "ignore" }).unref();
  for (let i = 0; i < 100; i++) {
    if (await alive(name)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("the session daemon did not start in 10 seconds");
}

export async function main(argv: string[], io: Io): Promise<number> {
  let parsed: ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (error) {
    io.err(`error: ${(error as Error).message}`);
    return 2;
  }
  const { values: v, positionals } = parsed;
  const [cmd, ...rest] = positionals;
  if (v.help || !cmd) {
    io.out(help());
    return cmd || v.help ? 0 : 2;
  }
  if (cmd === "skill") {
    io.out(skillText);
    return 0;
  }
  const name = v.session ?? "default";
  if (!validName(name)) {
    io.err("error: --session must be letters, digits, - or _ (max 41 characters)");
    return 2;
  }
  const show = (r: unknown): void =>
    io.out(v.json ? JSON.stringify(r, null, 2) : typeof r === "string" ? r : JSON.stringify(r));
  try {
    if (cmd === "sessions") {
      if (rest[0] === "gc") {
        const r = gc(killTree);
        io.out(`killed ${r.killed.length} orphaned browser(s), removed ${r.removed.length} dead session(s)`);
        for (const k of r.killed) io.out(`  killed ${k}`);
        return 0;
      }
      if (rest[0] === "close") {
        if (!v.all) throw new Error("usage: sessions close --all");
        if (!(await confirm(io, "Close every browser session?", v.yes))) return 1;
        for (const s of sessions().filter((x) => x.daemonAlive))
          await send(s.name, "close").catch(() => undefined);
        io.out("closing all sessions");
        return 0;
      }
      const list = sessions();
      if (v.json) io.out(JSON.stringify(list, null, 2));
      else
        io.out(
          list.length
            ? list
                .map(
                  (s) =>
                    `${s.name.padEnd(14)} daemon ${s.daemonAlive ? "up" : "dead"}  browser ${s.browserAlive ? "up" : "gone"}${s.info?.heartbeat ? `  heartbeat ${Math.round((Date.now() - s.info.heartbeat) / 1000)}s ago` : ""}`,
                )
                .join("\n")
            : "no sessions",
        );
      return 0;
    }
    if (cmd === "open") {
      const url = rest[0];
      if (!url) throw new Error("usage: bca open URL");
      if (
        v["cdp-url"] &&
        !(await confirm(
          io,
          "Attach to an already running browser? The agent will see and act on your tabs.",
          v.yes,
        ))
      )
        return 1;
      const fresh = !(await alive(name));
      await ensureDaemon(name, io.script);
      const r = fresh
        ? await send(name, "launch", {
            url,
            cdpUrl: v["cdp-url"],
            chrome: v.chrome,
            headless: v.headless ?? false,
            allowDomains: parseAllow(v["allow-domains"]),
            idleMinutes: v["idle-minutes"] ? Number(v["idle-minutes"]) : 15,
          })
        : await send(name, "open", { url });
      show(fresh ? { session: name, url, ...(r as object) } : r);
      return 0;
    }
    if (!(await alive(name))) {
      io.err(`error: no running session "${name}". Start one with: bca --session ${name} open URL`);
      return 3;
    }
    const idx = (s: string | undefined): number => {
      const n = Number(s);
      if (!Number.isInteger(n) || n < 1) throw new Error("an element number (from `state`) is required");
      return n;
    };
    switch (cmd) {
      case "state": {
        const r = await send(name, "state", {
          textChars: v["text-chars"] ? Number(v["text-chars"]) : 2000,
          json: v.json,
        });
        show(r);
        return 0;
      }
      case "click":
        show(await send(name, "click", { index: idx(rest[0]) }));
        return 0;
      case "input": {
        const text = v.stdin ? (await io.stdin()).replace(/\r?\n$/, "") : rest.slice(1).join(" ");
        show(await send(name, "input", { index: idx(rest[0]), text, clear: !v.append }));
        return 0;
      }
      case "select":
        show(await send(name, "select", { index: idx(rest[0]), value: rest.slice(1).join(" ") }));
        return 0;
      case "key":
        show(await send(name, "key", { key: rest[0] }));
        return 0;
      case "scroll":
        show(await send(name, "scroll", { direction: rest[0] ?? "down" }));
        return 0;
      case "screenshot":
        show(await send(name, "screenshot", { out: v.out }));
        return 0;
      case "extract": {
        const r = (await send(name, "extract", {
          ...(rest[0] ? { index: idx(rest[0]) } : {}),
          table: v.table,
        })) as { text: string };
        show(v.json ? r : r.text);
        return 0;
      }
      case "tabs": {
        const r = (await send(name, "tabs", {
          action: rest[0],
          index: rest[1] && rest[0] === "switch" ? Number(rest[1]) : undefined,
          url: rest[0] === "new" ? rest[1] : undefined,
        })) as { tabs: string[] };
        show(v.json ? r : r.tabs.join("\n"));
        return 0;
      }
      case "wait":
        show(await send(name, "wait", { text: v.text, ms: v.ms ? Number(v.ms) : undefined }, 60_000));
        return 0;
      case "upload":
        show(await send(name, "upload", { index: idx(rest[0]), files: rest.slice(1) }));
        return 0;
      case "handoff": {
        if (v.done) {
          await send(name, "handoff-done");
          io.out("handed back");
          return 0;
        }
        const msg = rest.join(" ") || "Please finish this step in the browser window";
        const secs = v.timeout ? Number(v.timeout) : 600;
        io.err(
          `HANDOFF: ${msg}\nFinish it in the browser window, then ${io.isTTY ? "press Enter here or " : ""}run: bca --session ${name} handoff --done`,
        );
        if (io.isTTY)
          void createInterface({ input: process.stdin })
            .question("")
            .then(() => send(name, "handoff-done").catch(() => undefined));
        await send(name, "handoff", { timeoutSec: secs }, (secs + 15) * 1000);
        io.out("handed back; run state to continue");
        return 0;
      }
      case "close":
        show(await send(name, "close"));
        return 0;
      default:
        io.err(`error: unknown command "${cmd}". Run bca --help`);
        return 2;
    }
  } catch (error) {
    io.err(`error: ${(error as Error).message}`);
    return 1;
  }
}
