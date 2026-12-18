// Pilote de navigateur sans dépendance : lance chrome-headless-shell (WebGL logiciel SwiftShader) et le commande par le
// protocole Chrome DevTools (WebSocket natif de Node). Sert aux captures (tools/screens.sh), au smoke test, au contrôle
// des modules (tools/check.sh) et aux outils des agents (three_console, three_screenshot). Aucune installation npm.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** Premier navigateur trouvé : CHROME_BIN, .bin/chrome du jeu ou de l'usine, cache Playwright, chrome système. */
export function findChrome(root = process.cwd()) {
  const found = [];
  if (process.env.CHROME_BIN) found.push(process.env.CHROME_BIN);
  found.push(join(root, ".bin", "chrome"));
  const pw = join(homedir(), ".cache", "ms-playwright");
  if (existsSync(pw)) {
    for (const d of readdirSync(pw).sort().reverse()) {
      if (d.startsWith("chromium_headless_shell")) found.push(join(pw, d, "chrome-headless-shell-linux64", "chrome-headless-shell"));
    }
    for (const d of readdirSync(pw).sort().reverse()) {
      if (d.startsWith("chromium-")) found.push(join(pw, d, "chrome-linux64", "chrome"), join(pw, d, "chrome-linux", "chrome"));
    }
  }
  found.push("/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome");
  return found.find((p) => existsSync(p)) ?? null;
}

const FLAGS = [
  "--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars", "--mute-audio",
  "--no-first-run", "--disable-extensions", "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows", "--autoplay-policy=no-user-gesture-required",
  // WebGL sans GPU : ANGLE + SwiftShader (Vulkan logiciel).
  "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl",
  "--allow-file-access-from-files",
];

/** Une connexion DevTools à un onglet. */
export class Page {
  constructor(ws, targetId, browser) {
    this.ws = ws; this.targetId = targetId; this.browser = browser;
    this.nextId = 1; this.pending = new Map(); this.handlers = new Map();
    /** @type {{type: string, text: string, url?: string, line?: number}[]} */
    this.console = [];
    /** @type {string[]} */
    this.errors = [];
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (p) { this.pending.delete(msg.id); msg.error ? p.reject(new Error(`${p.method} : ${msg.error.message}`)) : p.resolve(msg.result); }
      } else if (msg.method) for (const h of this.handlers.get(msg.method) ?? []) h(msg.params);
    });
    ws.addEventListener("close", () => { for (const p of this.pending.values()) p.reject(new Error("connexion fermée")); this.pending.clear(); });
    this.on("Runtime.consoleAPICalled", (p) => {
      const text = p.args.map((a) => a.value ?? a.description ?? a.unserializableValue ?? a.type).join(" ");
      this.console.push({ type: p.type, text, url: p.stackTrace?.callFrames?.[0]?.url, line: p.stackTrace?.callFrames?.[0]?.lineNumber });
    });
    this.on("Runtime.exceptionThrown", (p) => {
      const d = p.exceptionDetails;
      const where = d.url ? ` (${d.url.replace(/^https?:\/\/[^/]+/, "")}:${(d.lineNumber ?? 0) + 1})` : "";
      this.errors.push(`${d.exception?.description?.split("\n")[0] ?? d.text}${where}`);
    });
    this.on("Log.entryAdded", (p) => {
      const e = p.entry;
      if (e.level === "error" || e.level === "warning") this.console.push({ type: e.level === "warning" ? "warning" : "error", text: e.text, url: e.url, line: e.lineNumber });
    });
  }
  on(method, fn) { (this.handlers.get(method) ?? this.handlers.set(method, []).get(method)).push(fn); }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject, method }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  /** Évalue une expression dans la page (promesses attendues) et renvoie sa valeur JSON. */
  async evaluate(expression) {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split("\n")[0] ?? r.exceptionDetails.text);
    return r.result.value;
  }
  async goto(url, { timeoutMs = 30000 } = {}) {
    let timer;
    const loaded = new Promise((res) => this.on("Page.loadEventFired", res));
    await this.send("Page.navigate", { url });
    try {
      await Promise.race([loaded, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`chargement de ${url} : délai dépassé`)), timeoutMs); })]);
    } finally {
      clearTimeout(timer);
    }
  }
  /** Capture PNG de la page entière (HUD DOM compris) ; écrit `file` si donné. */
  async screenshot(file) {
    const r = await this.send("Page.captureScreenshot", { format: "png", fromSurface: true });
    const buf = Buffer.from(r.data, "base64");
    if (file) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, buf); }
    return buf;
  }
  /** Appelle `handler(payload)` quand la page appelle `window.<name>(payload)` (liaison Runtime). */
  async bind(name, handler) {
    await this.send("Runtime.addBinding", { name });
    this.on("Runtime.bindingCalled", (p) => { if (p.name === name) void handler(p.payload); });
  }
  /** Messages console de niveau erreur ou avertissement + exceptions non attrapées. */
  problems({ warnings = true } = {}) {
    const out = this.console.filter((c) => c.type === "error" || (warnings && (c.type === "warning" || c.type === "warn"))).map((c) => `${c.type === "error" ? "erreur" : "avertissement"} : ${c.text}${c.url ? ` (${c.url.replace(/^https?:\/\/[^/]+/, "")}:${(c.line ?? 0) + 1})` : ""}`);
    return [...this.errors.map((e) => `exception : ${e}`), ...out];
  }
}

export class Browser {
  constructor(proc, port, userDir) { this.proc = proc; this.port = port; this.userDir = userDir; }
  /** Ouvre un onglet vide de la taille demandée. */
  async newPage({ width = 1280, height = 720 } = {}) {
    const r = await fetch(`http://127.0.0.1:${this.port}/json/new?about:blank`, { method: "PUT" });
    const t = await r.json();
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener("open", res); ws.addEventListener("error", () => rej(new Error("DevTools inaccessible"))); });
    const page = new Page(ws, t.id, this);
    await page.send("Runtime.enable"); await page.send("Page.enable"); await page.send("Log.enable");
    await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    return page;
  }
  async close() {
    try { this.proc.kill("SIGKILL"); } catch { /* déjà mort */ }
    await new Promise((res) => (this.proc.exitCode !== null ? res() : this.proc.once("exit", res)));
    try { rmSync(this.userDir, { recursive: true, force: true }); } catch { /* profil temporaire */ }
  }
}

/** Lance le navigateur (profil temporaire). `extra` : options Chrome supplémentaires. */
export async function launch({ root = process.cwd(), extra = [], width = 1280, height = 720 } = {}) {
  const bin = findChrome(root);
  if (!bin) throw new Error("navigateur introuvable : lance tools/setup.sh (CHROME_BIN, .bin/chrome ou cache Playwright)");
  const userDir = mkdtempSync(join(tmpdir(), "usine-chrome-"));
  const proc = spawn(bin, [...FLAGS, `--user-data-dir=${userDir}`, `--window-size=${width},${height}`, "--remote-debugging-port=0", ...extra, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const port = await new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error(`navigateur : DevTools muet après 20 s\n${buf.slice(-400)}`)), 20000);
    proc.stderr.on("data", (d) => {
      buf += d;
      const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(buf);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    });
    proc.once("exit", (c) => { clearTimeout(timer); reject(new Error(`navigateur arrêté (code ${c})\n${buf.slice(-400)}`)); });
  });
  return new Browser(proc, port, userDir);
}

/** Lance un navigateur, exécute `fn(browser)`, et le ferme dans tous les cas. */
export async function withBrowser(fn, opts) {
  const b = await launch(opts);
  try { return await fn(b); } finally { await b.close(); }
}
