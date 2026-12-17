export function hostAllowed(url: string, allow: string[]): boolean {
  if (allow.length === 0 || url === "about:blank") return true;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return allow.some((p) => {
    const a = p.toLowerCase().trim();
    return a.startsWith("*.")
      ? host === a.slice(2) || host.endsWith(a.slice(1))
      : host === a || host.endsWith(`.${a}`);
  });
}

export const parseAllow = (s: string | undefined): string[] =>
  s
    ? s
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean)
    : [];
