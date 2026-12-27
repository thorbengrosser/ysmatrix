// Browser port of the parts of ysmatrix needed on a phone. Same names and bytes as the Python
// package; tests/test_web.py compares the two. See docs/protocol.md for the wire format.

// Full lowercase strings: Bluefy (iOS) rejects the 16-bit number form with a bare error "2".
const uuid = (short) => `0000${short}-0000-1000-8000-00805f9b34fb`;
export const SERVICE = uuid("fff0"), NOTIFY = uuid("fff1"), WRITE = uuid("fff2");
export const MAX_SLOTS = 60, CHUNK_SIZE = 960;

const u16 = (n) => [n & 255, (n >> 8) & 255];
const u32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const rd16 = (b, i) => b[i] | (b[i + 1] << 8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- frames ---------------------------------------------------------------------------

export function buildFrame(payload, sno, cls = 2, type = 0xc1) {
  const n = payload.length, f = new Uint8Array(n + 12);
  f.set([0xaa, 0x55, 0xff, 0xff, ...u16(n + 6), ...u16(sno), type, cls]);
  f.set(payload, 10);
  let sum = 0;
  for (let i = 0; i < n + 10; i++) sum += f[i];
  f.set(u16(sum), n + 10);
  return f;
}

/** First frame in `b`, null if incomplete, or false if `b` does not start with a valid frame. */
export function parseFrame(b) {
  if (b[0] !== 0xaa || (b.length > 1 && b[1] !== 0x55)) return false;
  if (b.length < 10) return null;
  const size = 6 + rd16(b, 4);
  if (size < 10 || size > 4096) return false;
  if (b.length < size) return null;
  let end = size;
  if (b[8] & 0x80) {
    end -= 2;
    let sum = 0;
    for (let i = 0; i < end; i++) sum += b[i];
    if (end < 10 || (sum & 0xffff) !== rd16(b, end)) return false;
  }
  return { sno: rd16(b, 6), type: b[8], cls: b[9], payload: b.slice(10, end), size };
}

export function tlv(tag, value) {
  const n = value.length;
  const len = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, ...u16(n)];
  return Uint8Array.from([tag, ...len, ...value]);
}

export function parseTlvs(p) {
  const out = [];
  for (let i = 0; i < p.length;) {
    const tag = p[i];
    let n = p[i + 1];
    i += 2;
    if (n === 0x81) n = p[i++];
    else if (n === 0x82) { n = rd16(p, i); i += 2; }
    out.push([tag, p.slice(i, i + n)]);
    i += n;
  }
  return out;
}

// --- payloads ---------------------------------------------------------------------------

export const power = (on) => [4, 2, 0, on ? 1 : 0];
export function brightness(level) {
  if (!(level >= 1 && level <= 15)) throw new Error("brightness must be 1-15");
  return [6, 2, 0, level];
}
export const setTime = (d) => [5, 9, ...u16(d.getFullYear() - 2000), d.getMonth() + 1, d.getDate(),
  d.getHours(), d.getMinutes(), d.getSeconds(), ...u16(d.getMilliseconds())];
export const play = (slot) => [54, 62, 1, slot, ...Array(MAX_SLOTS).keys()];
export const playLoop = (slots) => [54, 2 + slots.length, 0, 255, ...slots];
export const query = (tag, ...args) => [tag, args.length, ...args];

const prefix = (slot) => [9, 1, 1, 12, 1, slot];
const itemPrefix = (slot) => [...prefix(slot), 13, 1, 0, 14, 1, 0];

const create = (slot, w, h, loops, seconds) => [8, 2, 0, slot, ...prefix(slot),
  28, 6, 0, 0, ...u16(loops), ...u16(seconds), 13, 1, 0,
  29, 9, 0, 0, 0, 0, ...u16(w), ...u16(h), 0];

function chunks(slot, data) {
  const n = Math.max(1, Math.ceil(data.length / CHUNK_SIZE)), out = [];
  for (let i = 0; i < n; i++) {
    out.push([...itemPrefix(slot), 18, 7, ...u16(n), ...u16(i), ...u16(CHUNK_SIZE), 0,
      ...tlv(19, data.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE))]);
  }
  return out;
}

function commit(slot, data, timestamp) {
  const digits = (String(slot + 1) + "0000000").slice(0, 8);
  const pre = digits.match(/../g).map((x) => parseInt(x, 16));
  return tlv(53, [slot, ...pre, ...contentKey(data), ...u32(timestamp)]);
}

/** The 16-byte key stored with a slot; the panel reports it back, so content can be recognised. */
export function contentKey(data) {
  return md5(new TextEncoder().encode(Array.from(data, (b) => b.toString(16).padStart(2, "0")).join(" ")));
}
export const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

const now = () => Math.floor(Date.now() / 1000);

/** Every payload, in order, to store a YSTP01 picture or a raw GIF. */
export function graphicUpload(slot, data, w, h, { loops = 1, stay = 3, playSeconds = loops * stay, timestamp = now() } = {}) {
  return [create(slot, w, h, loops, playSeconds),
    [...itemPrefix(slot), 20, 3, 1, 13, stay, 17, 4, 0, 1, 0, 10],
    ...chunks(slot, data), commit(slot, data, timestamp)];
}

/** ASCII only: which other glyphs the panel has is unknown. */
export function textBody(text, { color = [255, 0, 0], background = [0, 0, 0], size = 16 } = {}) {
  if (/[^\x20-\x7e]/.test(text)) throw new Error("Text can only use plain ASCII letters, digits and symbols");
  return Uint8Array.from([3, 0, 0, 3, 1, 0, 0, ...color, ...background, 1, 1, 0, size,
    ...new TextEncoder().encode(text)]);
}

export function textUpload(slot, body, w, h, { scroll = true, speed = 9, size = 16, playSeconds = 10, timestamp = now() } = {}) {
  return [create(slot, w, h, 1, playSeconds),
    [...itemPrefix(slot), 20, 3, scroll ? 0 : 1, speed, 3, 17, 10, 0, 1, 0, 6, 1, 0, size, 0, ...u16(w)],
    ...chunks(slot, body), commit(slot, body, timestamp)];
}

/** Text the panel keeps updating itself, e.g. "{hh}:{mm}", in its own font. */
export function clockBody(format, options) {
  const fields = { YYYY: [4, 0], YY: [2, 0], MM: [2, 1], DD: [2, 2], hh: [2, 3], mm: [2, 4], ss: [2, 5] };
  const body = textBody("", options), out = [...body];
  for (const part of format.split(/(\{\w+\})/)) {
    const field = fields[part.slice(1, -1)];
    if (part.startsWith("{") && field) out.push(6, ...field);
    else out.push(...new TextEncoder().encode(part));
  }
  return Uint8Array.from(out);
}

// Live drawing: only renders immediately between drawStart and drawEnd.
export const drawStart = [48, 1, 144], drawEnd = [48, 1, 101];
export const drawRect = (x0, y0, x1, y1, [r, g, b]) => [50, 13, 1, r, g, b, 0, ...u16(x0), ...u16(y0), ...u16(x1), ...u16(y1)];

// --- pictures ---------------------------------------------------------------------------

/** One RGB page (w*h*3 bytes) as a YSTP01 blob. */
export function encodeStill(rgb, w, h) {
  const palette = new Map();
  for (let i = 0; i < rgb.length && palette.size <= 256; i += 3) {
    const c = (rgb[i] << 16) | (rgb[i + 1] << 8) | rgb[i + 2];
    if (!palette.has(c)) palette.set(c, palette.size);
  }
  const n = palette.size, bpp = n <= 2 ? 1 : n <= 4 ? 2 : n <= 16 ? 4 : n <= 256 ? 8 : 24;
  const head = [0x59, 0x53, 0x54, 0x50, 0x30, 0x31, ...u16(w), ...u16(h), 1, 0, ...u16(w), bpp];
  if (bpp === 24) return Uint8Array.from([...head, ...rgb]);
  const pal = new Uint8Array(3 << bpp);
  for (const [c, i] of palette) pal.set([c >> 16, (c >> 8) & 255, c & 255], 3 * i);
  const stride = (w * bpp + 7) >> 3, px = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 3, bit = x * bpp;
    px[y * stride + (bit >> 3)] |= palette.get((rgb[o] << 16) | (rgb[o + 1] << 8) | rgb[o + 2]) << (bit & 7);
  }
  return Uint8Array.from([...head, ...pal, ...px]);
}

/** Size, frame count and play time of a GIF, read from its blocks. Null if it is not a GIF. */
export function gifInfo(b) {
  if (String.fromCharCode(...b.slice(0, 3)) !== "GIF") return null;
  const info = { width: rd16(b, 6), height: rd16(b, 8), frames: 0, seconds: 0 };
  let i = 13 + (b[10] & 0x80 ? 3 << ((b[10] & 7) + 1) : 0), delay = 0;
  const skip = () => { while (b[i]) i += b[i] + 1; i++; };
  while (i < b.length && b[i] !== 0x3b) {
    if (b[i] === 0x21) {
      if (b[i + 1] === 0xf9) delay = rd16(b, i + 4);
      i += 2;
      skip();
    } else if (b[i] === 0x2c) {
      info.frames++;
      info.seconds += (delay || 10) / 100;
      i += 10 + (b[i + 9] & 0x80 ? 3 << ((b[i + 9] & 7) + 1) : 0) + 1;
      skip();
    } else break;
  }
  return info;
}

// --- MD5 (the browser has none; the panel stores this key but does not check it) -----------

export function md5(msg) {
  const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) | 0);
  const R = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  const buf = new Uint8Array(((msg.length + 8) >> 6) * 64 + 64);
  buf.set(msg);
  buf[msg.length] = 128;
  const view = new DataView(buf.buffer);
  view.setUint32(buf.length - 8, msg.length * 8, true);
  const s = [0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476];
  for (let p = 0; p < buf.length; p += 64) {
    let [a, b, c, d] = s;
    for (let i = 0; i < 64; i++) {
      const q = i >> 4;
      const f = [(b & c) | (~b & d), (d & b) | (~d & c), b ^ c ^ d, c ^ (b | ~d)][q];
      const g = [i, 5 * i + 1, 3 * i + 5, 7 * i][q] & 15;
      const t = (a + f + K[i] + view.getInt32(p + 4 * g, true)) | 0, r = R[q * 4 + (i & 3)];
      [a, d, c, b] = [d, c, b, (b + ((t << r) | (t >>> (32 - r)))) | 0];
    }
    [a, b, c, d].forEach((v, i) => { s[i] = (s[i] + v) | 0; });
  }
  return s.flatMap((v) => u32(v));
}

/** Name the failing step: Bluefy rejects with bare numbers instead of Error objects. */
async function step(name, promise) {
  try { return await promise; }
  catch (e) {
    if (e?.name === "NotFoundError" && name === "opening the device list") throw e;
    const hint = e === 2 || e === "2" ? " This also happens if you cancel, or if Bluetooth is off or not allowed for this browser." : "";
    throw new Error(`Failed while ${name} (${e?.message || String(e)}).${hint}`);
  }
}

// --- connection ---------------------------------------------------------------------------

export class Panel {
  writeSize = 180; // Web Bluetooth does not report the MTU; 180 fits what iPhones negotiate
  writeGap = 4; // ms between packets, so the phone's send queue does not overflow
  ackTimeout = 3000;
  ackRetries = 3;
  width = 64;
  height = 64;
  #sno = 0;
  #rx = new Uint8Array(0);
  #acks = new Map();
  #reply = null;
  #queue = Promise.resolve();

  constructor(device) { this.device = device; }

  static async request(bluetooth = navigator.bluetooth) {
    // The service is also a filter because Bluefy may only grant services listed there. Other
    // gadgets share this service, so check the name of what was picked.
    const device = await step("opening the device list", bluetooth.requestDevice({
      filters: [{ namePrefix: "YS" }, { namePrefix: "TL" }, { services: [SERVICE] }], optionalServices: [SERVICE],
    }));
    if (device.name && !/^(YS|TL)/.test(device.name)) throw new Error(`${device.name} is not a supported panel. Pick the one starting with YS or TL.`);
    return new Panel(device);
  }

  get connected() { return !!this.device.gatt?.connected; }

  async connect() {
    const server = await step("connecting", this.device.gatt.connect());
    await sleep(300); // iOS browsers can need a moment before services are visible
    const service = await step("finding the panel service", server.getPrimaryService(SERVICE));
    this.tx = await step("finding the write channel", service.getCharacteristic(WRITE));
    const notify = await step("finding the reply channel", service.getCharacteristic(NOTIFY));
    notify.addEventListener("characteristicvaluechanged", (e) => {
      const v = e.target.value;
      this.#onData(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
    });
    await step("turning on replies", notify.startNotifications());
  }

  disconnect() { this.device.gatt.disconnect(); }

  #onData(data) {
    let rx = new Uint8Array(this.#rx.length + data.length);
    rx.set(this.#rx);
    rx.set(data, this.#rx.length);
    while (rx.length) {
      const f = parseFrame(rx);
      if (f === null) break;
      if (f === false) { rx = rx.slice(1); continue; } // resynchronise on garbage
      rx = rx.slice(f.size);
      if ((f.cls === 0x82 || f.cls === 0x84) && f.payload.length) this.#acks.get(f.sno)?.(f.payload[0]);
      else if (f.cls === 0x83) this.#reply?.(f.payload);
    }
    this.#rx = rx;
  }

  async #write(frame) {
    for (let i = 0; i < frame.length; i += this.writeSize) {
      const part = frame.slice(i, i + this.writeSize);
      if (this.tx.writeValueWithoutResponse) await this.tx.writeValueWithoutResponse(part);
      else await this.tx.writeValue(part);
      await sleep(this.writeGap);
    }
  }

  #next() { return (this.#sno = (this.#sno % 0xffff) + 1); }

  /** Run one exchange at a time: the panel expects each ack before the next frame. */
  #exclusive(fn) {
    const run = this.#queue.then(fn);
    this.#queue = run.catch(() => {});
    return run;
  }

  send(payload) {
    return this.#exclusive(async () => {
      const sno = this.#next(), frame = buildFrame(payload, sno);
      for (let i = 0; i < this.ackRetries; i++) {
        if (!this.connected) throw new Error("The panel disconnected");
        const ack = new Promise((resolve) => {
          this.#acks.set(sno, resolve);
        });
        try {
          await this.#write(frame);
          const status = await Promise.race([ack, sleep(this.ackTimeout)]);
          if (status === 0) return;
          if (status !== undefined) throw new Error(status === 3 ? "This panel does not support that command" : `Panel error ${status}`);
        } finally { this.#acks.delete(sno); }
      }
      throw new Error("The panel did not answer");
    });
  }

  /** Reply value, or null when the panel sends an empty reply or none. */
  query(payload) {
    return this.#exclusive(async () => {
      const reply = new Promise((resolve) => {
        this.#reply = (p) => { if (!p.length || p[0] === payload[0]) resolve(p); };
      });
      try {
        await this.#write(buildFrame(payload, this.#next(), 3));
        const p = await Promise.race([reply, sleep(2000)]);
        return p?.length ? parseTlvs(p)[0][1] : null;
      } finally { this.#reply = null; }
    });
  }

  async info() {
    const v = await this.query(query(10));
    const [serial = "", model = "", firmware = ""] = v ? new TextDecoder().decode(v).split(",") : [];
    const p = await this.query(query(27));
    if (p?.length >= 8) { this.width = rd16(p, 1); this.height = rd16(p, 3); }
    return { serial, model, firmware, width: this.width, height: this.height };
  }

  async getBrightness() { return (await this.query(query(6)))?.at(-1) ?? null; }

  /** Used slots as a Map of number to content key (hex), or null if the panel did not answer for all. */
  async usedSlots() {
    const used = new Map();
    for (let s = 0; s < MAX_SLOTS; s += 10) {
      const v = await this.query(query(53, ...Array.from({ length: 10 }, (_, i) => s + i)));
      if (!v) return null;
      for (let i = 0; i + 21 <= v.length; i += 21) {
        if (v.slice(i + 1, i + 21).some((x) => x)) used.set(v[i], toHex(v.slice(i + 5, i + 21)));
      }
    }
    return used;
  }

  async show(slot) { await this.send(power(true)); await this.send(play(slot)); }
  async loop(slots) { await this.send(power(true)); await this.send(playLoop(slots)); }

  async upload(payloads, slot, onProgress = () => {}, show = true) {
    for (let i = 0; i < payloads.length; i++) {
      await this.send(payloads[i]);
      onProgress((i + 1) / payloads.length);
    }
    if (show) await this.show(slot);
  }
}
