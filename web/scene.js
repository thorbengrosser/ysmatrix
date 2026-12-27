// Scenes: small scripts that draw 64x64 graphics. SCENES.md describes the format.
import { COLORS, columns, encodeFrames, hexToRgb } from "./c3text.js?v=4";
import { ICONS } from "./c3icons.js?v=4";
import * as ys from "./ysmatrix.js?v=4";

const W = 64, H = 64;
export const MODES = ["gif", "live", "preload", "plan"];

// --- loading ----------------------------------------------------------------------------

/** Turn a scene file's text into a scene object. This runs the code: only load scenes you trust. */
export function compileScene(code) {
  const body = code.replace(/^[ \t]*export\s+default\s+/m, "return ");
  if (body === code) throw new Error('A scene file needs a line starting with "export default"');
  let scene;
  try { scene = new Function(`"use strict";\n${body}`)(); }
  catch (e) { throw new Error(`The scene has an error: ${e.message}`); }
  if (!scene || typeof scene !== "object") throw new Error("The scene must export an object");
  const modes = [scene.mode ?? "gif"].flat();
  const unknown = modes.find((m) => !MODES.includes(m));
  if (unknown || !modes.length) throw new Error(`Unknown mode "${unknown}". Use ${MODES.join(", ")}`);
  if (modes.includes("plan")) checkPlan(scene.plan);
  if (modes.some((m) => m !== "plan") && typeof scene.draw !== "function") throw new Error("The scene has no draw() function");
  return { ...scene, name: String(scene.name ?? "Unnamed scene"), modes, inputs: scene.inputs ?? {} };
}

// --- time -------------------------------------------------------------------------------

/** "2026-12-28T11:00" or "11:00" (today), in the phone's own time zone. */
export function parseTime(when, now = new Date()) {
  if (when instanceof Date) return when;
  const m = /^(\d{1,2}):(\d{2})$/.exec(when);
  const d = m ? new Date(now.getFullYear(), now.getMonth(), now.getDate(), +m[1], +m[2]) : new Date(when);
  if (Number.isNaN(d.getTime())) throw new Error(`"${when}" is not a time. Use 2026-12-28T11:00 or 11:00`);
  return d;
}

/** Time left: whole totals, never negative, plus a clock text such as 1:05:09 or 04:59. */
export function until(when, now = new Date()) {
  const ms = parseTime(when, now) - now, seconds = Math.max(0, Math.ceil(ms / 1000));
  const p = (n) => String(n).padStart(2, "0"), h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60;
  return { past: ms <= 0, seconds, minutes: Math.floor(seconds / 60), hours: h, days: Math.floor(seconds / 86400),
    clock: (h ? `${h}:` : "") + `${p(m)}:${p(seconds % 60)}` };
}

// --- drawing ----------------------------------------------------------------------------

const cache = new Map();
/** Any CSS-style hex or a 40C3 colour name as 0xRRGGBB. */
export function color(c) {
  if (cache.has(c)) return cache.get(c);
  const hex = c === "black" ? "#000000" : c === "white" ? "#ffffff" : COLORS[c] ?? c;
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`Unknown colour "${c}". Use ${Object.keys(COLORS).join(", ")}, black, white or #rrggbb`);
  cache.set(c, parseInt(hex.slice(1), 16));
  return cache.get(c);
}
const rgb = (v) => [v >> 16, (v >> 8) & 255, v & 255];

export class Canvas {
  constructor(still = false) { this.px = new Uint32Array(W * H); this.width = W; this.height = H; this.still = still; }

  clear(c = "black") { this.px.fill(color(c)); }
  pixel(x, y, c) { this.box(x, y, 1, 1, c); }

  box(x, y, w, h, c) {
    const v = color(c);
    x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
    for (let j = Math.max(0, y); j < Math.min(H, y + h); j++) {
      const a = Math.max(0, x), b = Math.min(W, x + w);
      if (b > a) this.px.fill(v, j * W + a, j * W + b);
    }
  }

  frame(x, y, w, h, c, thick = 1) {
    this.box(x, y, w, thick, c); this.box(x, y + h - thick, w, thick, c);
    this.box(x, y, thick, h, c); this.box(x + w - thick, y, thick, h, c);
  }

  circle(cx, cy, r, c) {
    for (let y = Math.ceil(cy - r); y <= cy + r; y++) {
      const dx = Math.sqrt(r * r - (y - cy) ** 2), a = Math.ceil(cx - dx), b = Math.floor(cx + dx);
      if (b >= a) this.box(a, y, b - a + 1, 1, c);
    }
  }

  line(x0, y0, x1, y1, c) {
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
    for (let i = 0; i <= n; i++) this.pixel(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, c);
  }

  /** Rows of characters; `colors` maps a character to a colour, anything else stays untouched. */
  sprite(rows, x, y, colors, scale = 1) {
    rows.forEach((row, j) => [...row].forEach((ch, i) => {
      if (colors[ch]) this.box(x + i * scale, y + j * scale, scale, scale, colors[ch]);
    }));
  }

  icon(name, x, y, c, scale = 1) {
    if (!ICONS[name]) throw new Error(`Unknown icon "${name}". Use ${Object.keys(ICONS).join(", ")}`);
    this.sprite(ICONS[name], x, y, { 1: c }, scale);
  }

  textWidth(text, size = 1) { return columns(String(text)).length * size; }

  /** `y` is the top of capital letters (10 x size tall). With align "center"/"right", `x` is that point. */
  text(text, x, y, c, { size = 1, align = "left" } = {}) {
    const cols = columns(String(text)), w = cols.length * size;
    const x0 = Math.round(align === "center" ? x - w / 2 : align === "right" ? x - w : x);
    if (x0 + w <= 0 || x0 >= W) return w;
    cols.forEach((col, i) => col.forEach((on, r) => { if (on) this.box(x0 + i * size, y + (r - 4) * size, size, size, c); }));
    return w;
  }

  /** Centred in the largest size (up to `max`) that fits; returns that size. */
  fit(text, y, c, { max = 3, width = W - 2 } = {}) {
    let size = max;
    while (size > 1 && this.textWidth(text, size) > width) size--;
    this.text(text, W / 2, y, c, { size, align: "center" });
    return size;
  }

  /** One line: centred if it fits, else scrolling (`speed` in pixels per second). Still pictures show the start. */
  scroll(text, y, c, t, { size = 1, speed = 24 } = {}) {
    const w = this.textWidth(text, size);
    if (w <= W) this.text(text, W / 2, y, c, { size, align: "center" });
    else this.text(text, this.still ? 1 : W - (Math.floor((t * speed) / size) * size) % (W + w), y, c, { size });
  }

  /** Word-wrapped small text, 12 px per line; cut off with ".." after `lines`. Returns lines used. */
  wrap(text, x, y, width, c, { lines = 2 } = {}) {
    const out = [];
    for (const word of String(text).split(/\s+/).filter(Boolean)) {
      const joined = out.length ? `${out.at(-1)} ${word}` : word;
      if (out.length && this.textWidth(joined) <= width) out[out.length - 1] = joined;
      else out.push(word);
    }
    const shown = out.slice(0, lines).map((line, i) => {
      const more = i === lines - 1 && out.length > lines;
      let s = more ? `${line}..` : line;
      while (this.textWidth(s) > width && s.length > 3) s = `${s.replace(/\.\.$/, "").slice(0, -1)}..`;
      return s;
    });
    shown.forEach((line, i) => this.text(line, x, y + i * 12, c));
    return shown.length;
  }

  /** The guide's marching row of squares, 5 px tall. */
  squares(y, c, t = 0) {
    const n = Math.floor(t * 8);
    for (let x = -8; x < W + 8; x += 8) this.box(x + (((n % 8) + 8) % 8), y, 5, 5, c);
  }
}

/** Draw one moment of a scene and return its canvas. */
export function drawAt(scene, { t = 0, now = new Date(), data = null, inputs = {}, mode = scene.modes[0] } = {}) {
  const g = new Canvas(mode === "preload");
  scene.draw({ g, t, now, data, inputs, mode, until: (when) => until(when, now) });
  return g.px;
}

// --- gif --------------------------------------------------------------------------------

export function sceneGif(scene, options = {}) {
  const fps = Math.min(20, Math.max(1, scene.fps ?? 10)), seconds = scene.seconds ?? 4;
  const count = Math.round(seconds * fps), start = options.now ?? new Date();
  if (!(count >= 1 && count <= 400)) throw new Error(`This GIF would have ${count} frames; the limit is 400. Lower seconds or fps`);
  const delay = Math.round(100 / fps), palette = new Map(), frames = [];
  for (let i = 0; i < count; i++) {
    const t = i / fps, px = drawAt(scene, { ...options, mode: "gif", t, now: new Date(+start + t * 1000) });
    frames.push(Uint8Array.from(px, (v) => {
      if (!palette.has(v)) palette.set(v, palette.size);
      return palette.get(v);
    }));
    if (palette.size > 256) throw new Error("The scene uses more than 256 colours, too many for a GIF");
  }
  return { data: encodeFrames(frames, [...palette.keys()].map(rgb), delay), count, seconds: (count * delay) / 100 };
}

// --- live -------------------------------------------------------------------------------

/**
 * Filled rectangles that turn `prev` into `next` (prev null = unknown screen). Only rectangles are
 * used: whether empty pixels of the panel's bitmap command are transparent is not proven.
 */
export function diffRects(prev, next) {
  const todo = new Uint8Array(W * H), rects = [];
  for (let i = 0; i < todo.length; i++) todo[i] = !prev || prev[i] !== next[i] ? 1 : 0;
  for (let i = 0; i < todo.length; i++) {
    if (!todo[i]) continue;
    const c = next[i], x = i % W, y = (i / W) | 0;
    let w = 1, h = 1;
    while (x + w < W && next[i + w] === c) w++;
    const rowOk = (j) => { for (let k = 0; k < w; k++) if (next[j * W + x + k] !== c) return false; return true; };
    while (y + h < H && rowOk(y + h)) h++;
    // shrink again to the part that really has changes
    let right = 0, bottom = 0;
    for (let j = 0; j < h; j++) for (let k = 0; k < w; k++) if (todo[(y + j) * W + x + k]) { right = Math.max(right, k); bottom = j; }
    for (let j = 0; j <= bottom; j++) todo.fill(0, (y + j) * W + x, (y + j) * W + x + right + 1);
    rects.push([x, y, x + right, y + bottom, rgb(c)]);
  }
  return rects;
}

const PER_FRAME = 60; // rectangles per Bluetooth frame: 900 bytes, like an upload chunk

/** Draws a scene on the panel until stop() is called or the connection drops. */
export class LiveSession {
  #stopped = false;
  #done = null;
  constructor(panel, scene, inputs, { onStatus = () => {}, load = null } = {}) {
    Object.assign(this, { panel, scene, inputs, onStatus, load, data: null, shown: null });
  }

  async start(data) {
    this.data = data;
    await this.panel.send(ys.power(true));
    await this.panel.send(ys.drawStart);
    await sleep(300);
    this.#done = this.#run();
  }

  redraw() { this.shown = null; }

  async stop() {
    this.#stopped = true;
    await this.#done;
    if (this.panel.connected) await this.panel.send(ys.drawEnd);
  }

  async #run() {
    const began = Date.now(), every = Math.max(5, this.scene.refresh ?? 60) * 1000;
    const gap = 1000 / Math.min(15, Math.max(0.2, this.scene.fps ?? 4));
    let loaded = Date.now(), loading = false, note = "";
    while (!this.#stopped) {
      const tick = Date.now();
      if (this.load && !loading && tick - loaded >= every) {
        loading = true;
        this.load().then((d) => { this.data = d; note = ""; }, (e) => { note = ` Last update failed: ${e.message}`; })
          .finally(() => { loading = false; loaded = Date.now(); });
      }
      try {
        const next = drawAt(this.scene, { t: (tick - began) / 1000, data: this.data, inputs: this.inputs, mode: "live" });
        const prev = this.shown, rects = diffRects(prev, next);
        for (let i = 0; i < rects.length && !this.#stopped; i += PER_FRAME) {
          await this.panel.send(rects.slice(i, i + PER_FRAME).flatMap((r) => ys.drawRect(...r)));
        }
        if (this.shown === prev) this.shown = next; // unless redraw() was asked for meanwhile
        this.onStatus(note);
      } catch (e) { this.#stopped = true; this.onStatus("", e); }
      await sleep(Math.max(10, gap - (Date.now() - tick)));
    }
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- preload ----------------------------------------------------------------------------

/**
 * Work out the pictures for a time sequence. Picture 0 covers the moment until the next step, the
 * others follow on the clock (`count`) or count back from `end`; the last one stays for `hold` seconds.
 */
export function preloadSteps(scene, { now = new Date(), data = null, inputs = {}, setup = 0 } = {}) {
  const every = scene.every ?? 60, hold = scene.hold ?? 3600;
  if (!(every >= 5 && every <= 3600 && Number.isInteger(every))) throw new Error("every must be 5 to 3600 whole seconds");
  if (!(hold >= 5 && hold <= 65535)) throw new Error("hold must be 5 to 65535 seconds");
  const step = every * 1000, zone = now.getTimezoneOffset() * 60000, ready = +now + setup * 1000;
  const first = Math.ceil((ready - zone) / step) * step + zone; // on local clock steps
  const endAt = typeof scene.end === "function" ? scene.end({ inputs, data, now }) : scene.end;
  let starts; // when picture 1, 2, ... appear
  if (scene.count) starts = Array.from({ length: scene.count - 1 }, (_, i) => first + i * step);
  else {
    if (!endAt) throw new Error("A preload scene needs count or end");
    const end = +parseTime(endAt, now), left = Math.floor((end - ready) / step);
    if (end <= +now) throw new Error("The end time has already passed");
    // Counting back from the end. Long waits get coarser steps far away, to save slots.
    const gap = (d) => (left <= 30 || d < 15 ? 1 : d < 60 ? 5 : d < 240 ? 30 : 60);
    starts = [];
    for (let d = 0; d <= Math.max(0, left); d += gap(d)) starts.unshift(end - d * step);
  }
  const count = starts.length + 1;
  const at = (i) => new Date(i ? starts[i - 1] : starts.length ? starts[0] - step : first);
  return { every, hold, first: new Date(starts[0] ?? first), count, at,
    draw: (i) => drawAt(scene, { now: at(i), data, inputs, mode: "preload" }),
    seconds: (i) => (i === count - 1 ? hold : Math.round((starts[i] - at(i)) / 1000)) };
}

export function still(px) {
  const out = new Uint8Array(W * H * 3);
  px.forEach((v, i) => out.set(rgb(v), i * 3));
  return ys.encodeStill(out, W, H);
}

/** Upload seconds to allow per picture. Generous, so that picture 0 is ready before the first step. */
export const PRELOAD_SETUP = 3;

/** Upload a sequence into `slots` and start it. Picture 0 goes last, timed to end on the first step. */
export async function runPreload(panel, plan, slots, { onProgress = () => {}, onStored = () => {} } = {}) {
  const order = [...Array(plan.count).keys()].slice(1).concat(0);
  for (let n = 0; n < order.length; n++) {
    const i = order[n], data = still(plan.draw(i)), key = ys.toHex(ys.contentKey(data));
    const seconds = i === 0 && plan.count > 1 ? Math.max(1, Math.round((plan.first - Date.now()) / 1000) - 1) : plan.seconds(i);
    await panel.upload(ys.graphicUpload(slots[i], data, W, H, { playSeconds: Math.min(65535, seconds) }), slots[i],
      (p) => onProgress((n + p) / order.length), false);
    onStored(slots[i], key);
  }
  const late = Math.max(0, Math.round((Date.now() - plan.first) / 1000));
  await panel.loop(slots.slice(0, plan.count));
  return { late };
}

// --- plan -------------------------------------------------------------------------------

function checkPlan(plan) {
  if (!Array.isArray(plan) || !plan.length) throw new Error('A plan scene needs plan: [{ at: "18:00", slot: 3 }]');
  for (const e of plan) {
    if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(e.at ?? "")) throw new Error(`"${e.at}" is not a time like 18:00`);
    if (e.slot !== undefined && !(Number.isInteger(e.slot) && e.slot >= 0 && e.slot < ys.MAX_SLOTS)) throw new Error(`Slot ${e.slot} must be 0 to 59`);
    if (e.brightness !== undefined) ys.brightness(e.brightness);
  }
}

/** What should show now: for slot and brightness each, the latest entry at or before `now` (else yesterday's last). */
export function planAt(plan, now = new Date()) {
  const mins = (e) => { const [h, m] = e.at.split(":"); return +h * 60 + +m; };
  const sorted = [...plan].sort((a, b) => mins(a) - mins(b)), n = now.getHours() * 60 + now.getMinutes();
  const pick = (k) => { const has = sorted.filter((e) => e[k] !== undefined); return (has.filter((e) => mins(e) <= n).at(-1) ?? has.at(-1))?.[k]; };
  return { slot: pick("slot"), brightness: pick("brightness") };
}

/** Same interface as LiveSession; switches stored slots and brightness by the clock. */
export class PlanSession {
  #timer = 0;
  #busy = Promise.resolve();
  constructor(panel, scene, inputs, { onStatus = () => {} } = {}) { Object.assign(this, { panel, scene, onStatus, last: {} }); }
  async start() { await this.#tick(); this.#timer = setInterval(() => { this.#busy = this.#busy.then(() => this.#tick()).catch((e) => { clearInterval(this.#timer); this.onStatus("", e); }); }, 5000); }
  redraw() {}
  async stop() { clearInterval(this.#timer); await this.#busy; }
  async #tick() {
    const want = planAt(this.scene.plan);
    if (want.brightness !== undefined && want.brightness !== this.last.brightness) await this.panel.send(ys.brightness(want.brightness));
    if (want.slot !== undefined && want.slot !== this.last.slot) await this.panel.show(want.slot);
    this.last = want;
    this.onStatus([want.slot !== undefined && ` Slot ${want.slot}`, want.brightness && ` brightness ${want.brightness}`].filter(Boolean).join(",") + ".");
  }
}
