type Params = Record<string, unknown>;
type Handler = (params: Params, sessionId?: string) => void;

interface Pending {
  resolve(v: unknown): void;
  reject(e: Error): void;
  method: string;
}

export class CdpError extends Error {}

/** A minimal Chrome DevTools Protocol client on the global WebSocket. Responses match by id, events by name and session. */
export class Cdp {
  private nextId = 0;
  private pending = new Map<number, Pending>();
  private handlers = new Map<string, Set<Handler>>();
  closed = false;

  private constructor(private ws: WebSocket) {
    ws.addEventListener("message", (e: MessageEvent) => this.onMessage(String(e.data)));
    ws.addEventListener("close", () => {
      this.closed = true;
      for (const p of this.pending.values()) p.reject(new CdpError(`connection closed during ${p.method}`));
      this.pending.clear();
    });
  }

  static connect(url: string, WS: typeof WebSocket = WebSocket): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const ws = new WS(url);
      ws.addEventListener("open", () => resolve(new Cdp(ws)), { once: true });
      ws.addEventListener("error", () => reject(new CdpError(`cannot connect to ${url}`)), { once: true });
    });
  }

  private onMessage(raw: string): void {
    let m: {
      id?: number;
      result?: unknown;
      error?: { message: string };
      method?: string;
      params?: Params;
      sessionId?: string;
    };
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (m.id !== undefined) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error) p.reject(new CdpError(`${p.method}: ${m.error.message}`));
      else p.resolve(m.result ?? {});
    } else if (m.method) for (const h of this.handlers.get(m.method) ?? []) h(m.params ?? {}, m.sessionId);
  }

  send<T = Params>(method: string, params: Params = {}, sessionId?: string): Promise<T> {
    if (this.closed) return Promise.reject(new CdpError("the browser connection is closed"));
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, method });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  on(event: string, h: Handler): () => void {
    const set = this.handlers.get(event) ?? new Set();
    set.add(h);
    this.handlers.set(event, set);
    return () => set.delete(h);
  }

  once(
    event: string,
    timeoutMs: number,
    match: (p: Params, s?: string) => boolean = () => true,
  ): Promise<Params> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new CdpError(`timed out waiting for ${event}`));
      }, timeoutMs);
      const off = this.on(event, (p, s) => {
        if (!match(p, s)) return;
        clearTimeout(timer);
        off();
        resolve(p);
      });
    });
  }

  close(): void {
    this.ws.close();
  }
}
