import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:net";
import { join } from "node:path";
import * as act from "./actions.ts";
import { Cdp } from "./cdp.ts";
import * as ipc from "./ipc.ts";
import { launch, resolveCdpUrl } from "./launch.ts";
import { ipcPath, sessionDir } from "./paths.ts";
import { hostAllowed } from "./policy.ts";
import { formatState, type SnapResult, snapshotScript } from "./snapshot.ts";
import { upload } from "./upload.ts";

export function killTree(pid: number): void {
  if (process.platform === "win32")
    spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], { stdio: "ignore" });
  else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
  }
}

interface LaunchArgs {
  url?: string;
  cdpUrl?: string;
  chrome?: string;
  headless?: boolean;
  allowDomains?: string[];
  idleMinutes?: number;
}

export class Daemon {
  private cdp: Cdp | null = null;
  private page: act.Page | null = null;
  private server: Server | null = null;
  private allow: string[] = [];
  private browserPid = 0;
  private owned = false;
  private lastActivity = Date.now();
  private idleMs = 15 * 60_000;
  private handoff: { resolve(): void; reject(e: Error): void } | null = null;
  private timers: NodeJS.Timeout[] = [];

  constructor(private name: string) {}

  private dir = (): string => sessionDir(this.name);

  private writeInfo(extra: Record<string, unknown> = {}): void {
    const file = join(this.dir(), "daemon.json");
    let cur: Record<string, unknown> = {};
    try {
      cur = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      cur = {};
    }
    writeFileSync(
      file,
      JSON.stringify({
        ...cur,
        pid: process.pid,
        browserPid: this.browserPid || undefined,
        owned: this.owned,
        heartbeat: Date.now(),
        ...extra,
      }),
    );
  }

  async start(): Promise<void> {
    mkdirSync(this.dir(), { recursive: true });
    const token = ipc.newToken();
    ipc.writeToken(join(this.dir(), "token"), token);
    rmSync(ipcPath(this.name), { force: true });
    this.server = await ipc.serve(ipcPath(this.name), token, (cmd, args) => this.handle(cmd, args));
    this.writeInfo({ ready: true });
    this.timers.push(setInterval(() => this.tick(), 5000));
  }

  private tick(): void {
    this.writeInfo();
    if (this.cdp && Date.now() - this.lastActivity > this.idleMs) void this.shutdown("idle timeout");
  }

  async shutdown(_why: string): Promise<void> {
    for (const t of this.timers) clearInterval(t);
    try {
      if (this.owned && this.cdp && !this.cdp.closed)
        await Promise.race([this.cdp.send("Browser.close"), new Promise((r) => setTimeout(r, 2000))]);
    } catch {
      // the browser may already be gone
    }
    if (this.owned && this.browserPid) killTree(this.browserPid);
    this.server?.close();
    rmSync(ipcPath(this.name), { force: true });
    this.writeInfo({ ready: false, closed: true, browserPid: undefined });
    process.exit(0);
  }

  private async connect(a: LaunchArgs): Promise<void> {
    this.allow = a.allowDomains ?? [];
    this.idleMs = (a.idleMinutes ?? 15) * 60_000;
    let wsUrl: string;
    if (a.cdpUrl) wsUrl = await resolveCdpUrl(a.cdpUrl);
    else {
      const l = await launch({
        chrome: a.chrome,
        headless: a.headless ?? false,
        userDataDir: join(this.dir(), "profile"),
      });
      wsUrl = l.wsUrl;
      this.browserPid = l.pid;
      this.owned = true;
    }
    const cdp = await Cdp.connect(wsUrl);
    this.cdp = cdp;
    const targets = (
      await cdp.send<{ targetInfos: { targetId: string; type: string }[] }>("Target.getTargets")
    ).targetInfos.filter((t) => t.type === "page");
    const targetId =
      targets[0]?.targetId ??
      (await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" })).targetId;
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    this.page = { cdp, sessionId, gen: 0 };
    for (const d of ["Page", "Runtime", "DOM"]) await cdp.send(`${d}.enable`, {}, sessionId);
    if (this.allow.length) {
      await cdp.send(
        "Fetch.enable",
        { patterns: [{ urlPattern: "*", resourceType: "Document" }] },
        sessionId,
      );
      cdp.on("Fetch.requestPaused", (p, s) => {
        const url = String((p.request as { url: string }).url);
        void cdp
          .send(
            hostAllowed(url, this.allow) ? "Fetch.continueRequest" : "Fetch.failRequest",
            hostAllowed(url, this.allow)
              ? { requestId: p.requestId }
              : { requestId: p.requestId, errorReason: "BlockedByClient" },
            s ?? sessionId,
          )
          .catch(() => undefined);
      });
    }
    cdp.on("Target.targetDestroyed", () => undefined);
    const watch = setInterval(() => {
      if (cdp.closed) void this.shutdown("browser closed");
    }, 1000);
    this.timers.push(watch);
    this.writeInfo({ ready: true, headless: a.headless ?? false });
  }

  private need(): act.Page {
    if (!this.page) throw new Error("no browser yet: run `open` first");
    return this.page;
  }

  private async goto(url: string): Promise<string> {
    if (!/^(https?:|file:|about:)/.test(url))
      throw new Error("only http, https, file and about URLs can be opened");
    if (!hostAllowed(url, this.allow))
      throw new Error(
        `blocked by --allow-domains: ${new URL(url).hostname} is not in ${this.allow.join(", ")}`,
      );
    const p = this.need();
    const loaded = p.cdp
      .once("Page.loadEventFired", 30_000, (_x, s) => s === p.sessionId)
      .catch(() => undefined);
    const r = await p.cdp.send<{ errorText?: string }>("Page.navigate", { url }, p.sessionId);
    if (r.errorText) throw new Error(`navigation failed: ${r.errorText}`);
    await loaded;
    p.gen = 0;
    return url;
  }

  private async state(chars: number): Promise<SnapResult> {
    const p = this.need();
    p.gen += 1;
    return act.evaluate<SnapResult>(p, snapshotScript(p.gen, chars));
  }

  async handle(cmd: string, a: Record<string, unknown>): Promise<unknown> {
    this.lastActivity = Date.now();
    if (cmd === "ping") return { name: this.name, pid: process.pid };
    if (cmd === "launch") {
      await this.connect(a as LaunchArgs);
      if (a.url) await this.goto(String(a.url));
      return { browserPid: this.browserPid, attached: !this.owned };
    }
    if (cmd === "close") {
      setTimeout(() => void this.shutdown("close"), 50);
      return { closed: true };
    }
    const p = this.need();
    const index = Number(a.index);
    switch (cmd) {
      case "open":
        return { url: await this.goto(String(a.url)) };
      case "state": {
        const s = await this.state(Number(a.textChars ?? 2000));
        return a.json ? s : formatState(s);
      }
      case "click":
        return await act.click(p, await act.elementObject(p, index));
      case "input":
        await act.input(p, await act.elementObject(p, index), String(a.text ?? ""), a.clear !== false);
        return { typed: String(a.text ?? "").length };
      case "select":
        return { selected: await act.selectOption(p, await act.elementObject(p, index), String(a.value)) };
      case "key":
        await act.key(p, String(a.key));
        return { key: a.key };
      case "scroll":
        await act.scroll(p, (a.direction as "up" | "down" | "top" | "bottom") ?? "down");
        return { scrolled: a.direction ?? "down" };
      case "screenshot": {
        const file = String(a.out ?? join(this.dir(), `shot-${Date.now()}.png`));
        await act.screenshot(p, file);
        return { file };
      }
      case "extract":
        return {
          text: await act.extract(
            p,
            a.index === undefined ? null : await act.elementObject(p, index),
            a.table === true,
          ),
        };
      case "upload":
        return { message: await upload(p, await act.elementObject(p, index), (a.files as string[]) ?? []) };
      case "wait": {
        const until = Date.now() + Number(a.timeoutMs ?? 15000);
        if (typeof a.text === "string") {
          const expr = `document.body && document.body.innerText.includes(${JSON.stringify(a.text)})`;
          while (!(await act.evaluate<boolean>(p, expr))) {
            if (Date.now() > until) throw new Error(`timed out waiting for text "${a.text}"`);
            await new Promise((r) => setTimeout(r, 200));
          }
        } else await new Promise((r) => setTimeout(r, Number(a.ms ?? 500)));
        return { waited: true };
      }
      case "tabs": {
        const infos = (
          await p.cdp.send<{ targetInfos: { targetId: string; type: string; title: string; url: string }[] }>(
            "Target.getTargets",
          )
        ).targetInfos.filter((t) => t.type === "page");
        if (a.action === "switch") {
          const t = infos[Number(a.index) - 1];
          if (!t) throw new Error(`no tab ${a.index}`);
          await p.cdp.send("Target.activateTarget", { targetId: t.targetId });
          const { sessionId } = await p.cdp.send<{ sessionId: string }>("Target.attachToTarget", {
            targetId: t.targetId,
            flatten: true,
          });
          this.page = { cdp: p.cdp, sessionId, gen: 0 };
          for (const d of ["Page", "Runtime", "DOM"]) await p.cdp.send(`${d}.enable`, {}, sessionId);
        } else if (a.action === "new") {
          const { targetId } = await p.cdp.send<{ targetId: string }>("Target.createTarget", {
            url: "about:blank",
          });
          const { sessionId } = await p.cdp.send<{ sessionId: string }>("Target.attachToTarget", {
            targetId,
            flatten: true,
          });
          this.page = { cdp: p.cdp, sessionId, gen: 0 };
          for (const d of ["Page", "Runtime", "DOM"]) await p.cdp.send(`${d}.enable`, {}, sessionId);
          if (a.url) await this.goto(String(a.url));
        }
        return { tabs: infos.map((t, i) => `${i + 1}. ${t.title || "(untitled)"} ${t.url}`) };
      }
      case "handoff": {
        const wait = new Promise<void>((resolve, reject) => {
          this.handoff = { resolve, reject };
          setTimeout(
            () => reject(new Error(`handoff timed out after ${Number(a.timeoutSec ?? 600)}s`)),
            Number(a.timeoutSec ?? 600) * 1000,
          );
        });
        await wait;
        this.handoff = null;
        p.gen = 0;
        return { handedBack: true };
      }
      case "handoff-done":
        if (!this.handoff) throw new Error("no handoff is waiting");
        this.handoff.resolve();
        return { ok: true };
      default:
        throw new Error(`unknown command ${cmd}`);
    }
  }
}
