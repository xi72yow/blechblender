// puppeteer "viewer portal": opens a normal browser window you browse in (permitted
// sites only). Ctrl+Click any image and the best-resolution version drops straight
// into inbox/ - no save dialog. the labelling loop (npm run label) picks up inbox/
// first. run: npm run inbox   (START_URL=... to open a page on start)
//
// image lookup is forgiving: the clicked node, an ancestor/descendant <img>, or a
// CSS background-image; for srcset it takes the highest-res candidate. bytes are
// fetched node-side (no CORS), with the page URL as referer so hotlinked CDNs serve.
// works across tabs (new windows get the hook too).
import puppeteer from "puppeteer";
import { writeFile, mkdir, readdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";

const INBOX = "inbox";
const EXT = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif", "image/avif": ".avif" };
const UA = "Mozilla/5.0 blechblender-inbox";
const sha1 = b => createHash("sha1").update(b).digest("hex");

await mkdir(INBOX, { recursive: true });
const seen = new Set();   // content hashes already in inbox -> re-clicks are no-ops
for (const f of await readdir(INBOX).catch(() => []))
  try { seen.add(sha1(await readFile(join(INBOX, f)))); } catch {}

// node side: fetch the image (no CORS, sends a referer) and write it to inbox/.
// the filename is the content hash only - anonymized, no source / original name /
// photo id (and content-addressed, so it self-dedups).
async function save(url, referer) {
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA, Referer: referer || url } });
    if (!r.ok) return { ok: false, msg: `HTTP ${r.status}` };
    const ct = (r.headers.get("content-type") || "").split(";")[0];
    if (!ct.startsWith("image/")) return { ok: false, msg: "kein Bild" };
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 500) return { ok: false, msg: "leer" };
    const h = sha1(buf);
    if (seen.has(h)) return { ok: true, dup: true };
    const nm = "inbox-" + h.slice(0, 12) + (EXT[ct] || ".jpg");
    await writeFile(join(INBOX, nm), buf); seen.add(h);
    console.log("saved", nm, `(${buf.length / 1024 | 0} kB)`);
    return { ok: true, name: nm };
  } catch (e) { return { ok: false, msg: String(e) }; }
}

// page side: Ctrl+Click -> resolve the best image url -> hand it to node
function inject() {
  if (window.__bbInboxHook) return;   // guard against double-install
  window.__bbInboxHook = true;
  const pickSrc = img => {
    if (img.srcset) {
      const c = img.srcset.split(",").map(s => { const q = s.trim().split(/\s+/); const d = q[1] || "";
        return { u: q[0], score: d.endsWith("w") ? parseInt(d) : d.endsWith("x") ? parseFloat(d) * 1e4 : 0 }; });
      c.sort((a, b) => b.score - a.score);
      if (c[0]?.u) return new URL(c[0].u, location.href).href;
    }
    return img.currentSrc || img.src;
  };
  const bestImage = el => {
    let img = el.closest("img");
    if (!img) for (let n = el, i = 0; n && i < 6; n = n.parentElement, i++) {
      const q = n.querySelector && n.querySelector("img"); if (q) { img = q; break; } }
    if (img && (img.currentSrc || img.src)) return pickSrc(img);
    for (let n = el, i = 0; n && i < 6; n = n.parentElement, i++) {
      const bg = getComputedStyle(n).backgroundImage;
      const m = bg && bg.match(/url\(["']?(.*?)["']?\)/);
      if (m && m[1] && !m[1].startsWith("data:")) return new URL(m[1], location.href).href;
    }
    return null;
  };
  const toast = (msg, ok) => { const d = document.createElement("div"); d.textContent = msg;
    d.style.cssText = "position:fixed;z-index:2147483647;left:50%;bottom:24px;transform:translateX(-50%);" +
      "padding:9px 15px;border-radius:9px;font:600 13px system-ui;color:#fff;pointer-events:none;" +
      "box-shadow:0 8px 24px rgba(0,0,0,.45);background:" + (ok ? "#0a8a5f" : "#c0392b");
    document.body.appendChild(d); setTimeout(() => d.remove(), 1700); };
  document.addEventListener("click", async e => {
    if (!e.ctrlKey || e.button !== 0) return;
    const url = bestImage(e.target);
    if (!url || url.startsWith("data:")) return;
    e.preventDefault(); e.stopPropagation();
    try {
      const out = await window.__bbInbox(url, location.href);
      toast(out?.dup ? "schon im inbox" : out?.ok ? "→ inbox: " + out.name : "Fehler: " + (out?.msg || "?"), !!out?.ok);
    } catch { toast("inbox-Fehler", false); }
  }, true);
}

// wire the hook into a page (initial page + every new tab)
async function setup(pg) {
  await pg.exposeFunction("__bbInbox", save).catch(() => {});   // ignore "already exposed"
  await pg.evaluateOnNewDocument(inject);
  await pg.evaluate(inject).catch(() => {});   // also arm the already-loaded document
}

const browser = await puppeteer.launch({
  headless: false, defaultViewport: null,
  userDataDir: ".viewer-profile",   // keep logins/session across runs
  args: ["--start-maximized"],
});
await setup((await browser.pages())[0] || await browser.newPage());
browser.on("targetcreated", async t => {
  const pg = await t.page().catch(() => null);
  if (pg) setup(pg).catch(() => {});
});

const START = process.env.START_URL || "";
if (START) { const p = (await browser.pages())[0]; await p.goto(START, { waitUntil: "domcontentloaded" }).catch(() => {}); }
console.log(`inbox viewer offen -> Strg+Klick auf ein Bild speichert es in ${INBOX}/  (Fenster schliessen = Ende)`);
browser.on("disconnected", () => process.exit(0));
