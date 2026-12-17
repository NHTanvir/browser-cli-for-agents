/** The script injected with Runtime.evaluate. It numbers interactive elements and stores them under window.__bca with the daemon's generation. */
export const snapshotScript = (gen: number, textChars: number): string => `(() => {
  const SEL = "a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=checkbox], [role=tab], [contenteditable=''], [contenteditable=true], [tabindex]:not([tabindex='-1'])";
  const norm = (s) => (s || "").replace(/\\s+/g, " ").trim();
  const hidden = (el) => { const st = el.ownerDocument.defaultView.getComputedStyle(el); return el.hidden || st.display === "none" || st.visibility === "hidden"; };
  const role = (el) => {
    const r = el.getAttribute("role"); if (r) return r;
    const t = el.tagName.toLowerCase(), ty = (el.getAttribute("type") || "text").toLowerCase();
    if (t === "a") return "link"; if (t === "button" || t === "summary") return "button"; if (t === "select") return "combobox"; if (t === "textarea") return "textbox";
    if (t === "input") return ty === "checkbox" || ty === "radio" ? ty : ["submit", "button", "reset", "image"].includes(ty) ? "button" : "textbox";
    return el.hasAttribute("contenteditable") ? "textbox" : "generic";
  };
  const name = (el) => {
    let n = norm(el.getAttribute("aria-label")); if (n) return n;
    const by = el.getAttribute("aria-labelledby"); if (by) { n = norm(by.split(/\\s+/).map((i) => (el.ownerDocument.getElementById(i) || {}).textContent).join(" ")); if (n) return n; }
    if (el.id) for (const l of el.ownerDocument.querySelectorAll("label")) if (l.getAttribute("for") === el.id) { n = norm(l.textContent); if (n) return n; }
    const w = el.closest("label"); if (w && w !== el) { n = norm(w.textContent); if (n) return n; }
    const ty = (el.getAttribute("type") || "").toLowerCase();
    if (el.tagName === "INPUT" && ["submit", "button", "reset"].includes(ty)) return norm(el.value) || ty;
    return norm(el.getAttribute("placeholder")) || norm(el.getAttribute("title")) || norm(el.getAttribute("alt")) || norm(el.textContent).slice(0, 80);
  };
  const out = [], els = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll("*")) {
      if (els.length >= 300) return;
      if (el.matches(SEL) && !hidden(el)) els.push(el);
      if (el.shadowRoot) walk(el.shadowRoot);
      if (el.tagName === "IFRAME") { try { if (el.contentDocument) walk(el.contentDocument); } catch (e) {} }
    }
  };
  walk(document);
  els.forEach((el, k) => out.push({ i: k + 1, role: role(el), name: name(el), password: el.tagName === "INPUT" && el.type === "password", value: el.tagName === "INPUT" && el.type !== "password" && el.value ? el.value.slice(0, 60) : undefined }));
  window.__bca = { gen: ${gen}, els };
  const text = norm(document.body ? document.body.innerText : "").slice(0, ${textChars});
  return { gen: ${gen}, url: location.href, title: document.title, elements: out, text };
})()`;

export interface SnapEl {
  i: number;
  role: string;
  name: string;
  password: boolean;
  value?: string;
}

export interface SnapResult {
  gen: number;
  url: string;
  title: string;
  elements: SnapEl[];
  text: string;
}

/** `g3 https://... "Title"`, the numbered elements, then a size-capped text summary. */
export function formatState(s: SnapResult): string {
  const els = s.elements
    .map(
      (e) =>
        `[${e.i}] ${e.role} "${e.name}"${e.password ? " (password)" : ""}${e.value ? ` value="${e.value}"` : ""}`,
    )
    .join("   ");
  return `g${s.gen} ${s.url} "${s.title}"\n${els || "(no interactive elements)"}\n\n${s.text}`;
}

/** Runs with `this` = the element: scrolls it into view and returns the centre in top-level viewport coordinates. */
export const centreFn = `function () {
  this.scrollIntoView({ block: "center", inline: "center" });
  const r = this.getBoundingClientRect(); let x = r.left + r.width / 2, y = r.top + r.height / 2, w = this.ownerDocument.defaultView;
  while (w && w.frameElement) { const f = w.frameElement.getBoundingClientRect(); x += f.left; y += f.top; w = w.parent; }
  return { x, y, w: r.width, h: r.height };
}`;
