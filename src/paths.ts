import { createHash } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export function stateDir(): string {
  if (process.env.BCA_STATE) return process.env.BCA_STATE;
  if (process.platform === "win32")
    return join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "browser-cli-for-agents");
  return join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "browser-cli-for-agents");
}

export const sessionDir = (name: string): string => join(stateDir(), "sessions", name);

/** A short fixed path (unix sockets have a length limit) or a named pipe on Windows. */
export function ipcPath(name: string): string {
  const h = createHash("sha1").update(sessionDir(name)).digest("hex").slice(0, 12);
  return process.platform === "win32" ? `\\\\.\\pipe\\bca-${h}` : join(tmpdir(), `bca-${h}.sock`);
}

export const validName = (s: string): boolean => /^[A-Za-z0-9][A-Za-z0-9_-]{0,40}$/.test(s);
