import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";

export interface Request {
  token: string;
  id: number;
  cmd: string;
  args: Record<string, unknown>;
}

export interface Response {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export const newToken = (): string => randomBytes(32).toString("hex");

export function writeToken(file: string, token: string): void {
  writeFileSync(file, token, { mode: 0o600 });
  if (process.platform !== "win32") chmodSync(file, 0o600);
}

/** The token file must not be readable by anyone else (POSIX), or the daemon would trust a leaked secret. */
export function readToken(file: string): string {
  if (process.platform !== "win32" && (statSync(file).mode & 0o077) !== 0)
    throw new Error(`${file} is readable by other users; refusing to use it (chmod 600)`);
  return readFileSync(file, "utf8").trim();
}

const same = (a: string, b: string): boolean =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export type Handler = (cmd: string, args: Record<string, unknown>) => Promise<unknown>;

/** Newline-delimited JSON over a unix socket or named pipe. A request without the right token gets an error and no work is done. */
export function serve(path: string, token: string, handler: Handler): Promise<Server> {
  const server = createServer((sock: Socket) => {
    let buf = "";
    sock.on("data", (d) => {
      buf += d.toString("utf8");
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        nl = buf.indexOf("\n");
        void respond(line);
      }
    });
    sock.on("error", () => undefined);
    async function respond(line: string): Promise<void> {
      let req: Request;
      try {
        req = JSON.parse(line) as Request;
      } catch {
        sock.write(`${JSON.stringify({ id: 0, ok: false, error: "bad request" })}\n`);
        return;
      }
      if (typeof req.token !== "string" || !same(req.token, token)) {
        sock.write(`${JSON.stringify({ id: req.id ?? 0, ok: false, error: "missing or wrong token" })}\n`);
        return;
      }
      try {
        const result = await handler(req.cmd, req.args ?? {});
        sock.write(`${JSON.stringify({ id: req.id, ok: true, result })}\n`);
      } catch (error) {
        sock.write(`${JSON.stringify({ id: req.id, ok: false, error: (error as Error).message })}\n`);
      }
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      if (process.platform !== "win32") chmodSync(path, 0o600);
      resolve(server);
    });
  });
}

export function call(
  path: string,
  token: string,
  cmd: string,
  args: Record<string, unknown> = {},
  timeoutMs = 120_000,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const sock = connect(path);
    let buf = "";
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error(`the session did not answer ${cmd} in ${timeoutMs / 1000}s`));
    }, timeoutMs);
    sock.on("connect", () =>
      sock.write(`${JSON.stringify({ token, id: 1, cmd, args } satisfies Request)}\n`),
    );
    sock.on("data", (d) => {
      buf += d.toString("utf8");
      if (!buf.includes("\n")) return;
      clearTimeout(timer);
      sock.end();
      const res = JSON.parse(buf.slice(0, buf.indexOf("\n"))) as Response;
      if (res.ok) resolve(res.result);
      else reject(new Error(res.error));
    });
    sock.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}
