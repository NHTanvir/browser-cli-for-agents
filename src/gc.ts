import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { sessionDir, stateDir } from "./paths.ts";

export interface DaemonInfo {
  pid: number;
  browserPid?: number;
  owned?: boolean;
  heartbeat?: number;
  ready?: boolean;
  headless?: boolean;
}

export interface SessionStatus {
  name: string;
  daemonAlive: boolean;
  browserAlive: boolean;
  info: DaemonInfo | null;
}

export const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

export function readInfo(name: string): DaemonInfo | null {
  try {
    return JSON.parse(readFileSync(join(sessionDir(name), "daemon.json"), "utf8")) as DaemonInfo;
  } catch {
    return null;
  }
}

export function sessions(alive: (pid: number) => boolean = isAlive): SessionStatus[] {
  const root = join(stateDir(), "sessions");
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .sort()
    .map((name) => {
      const info = readInfo(name);
      return {
        name,
        info,
        daemonAlive: !!info && alive(info.pid),
        browserAlive: !!info?.browserPid && alive(info.browserPid),
      };
    });
}

/** A session whose daemon died but whose browser lives on is an orphan: kill the browser, then forget the session. */
export function gc(
  kill: (pid: number) => void,
  alive: (pid: number) => boolean = isAlive,
): { killed: string[]; removed: string[] } {
  const out = { killed: [] as string[], removed: [] as string[] };
  for (const s of sessions(alive)) {
    if (s.daemonAlive) continue;
    if (s.browserAlive && s.info?.owned && s.info.browserPid) {
      kill(s.info.browserPid);
      out.killed.push(`${s.name} (browser pid ${s.info.browserPid})`);
    }
    rmSync(sessionDir(s.name), { recursive: true, force: true });
    out.removed.push(s.name);
  }
  return out;
}
