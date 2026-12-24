#!/usr/bin/env node
// Test relay: the goggles' H.264 liveview -> phones' browsers on this PC's network.
//
//   node relay.mjs --tg=/path/to/tinkerglass   # runs `pnpm tg screencast --stdout` in that checkout (goggles on USB)
//   node relay.mjs --file=sample-liveview.h264 --fps=45   # a recording instead, looped
//   <any H.264 Annex-B source> | node relay.mjs --stdin
//   add --port=8080 to any of them
//
// Then open http://<this PC's address>:8080 on the phone. No password, no encryption:
// anyone on this network can watch while it runs.
//
// /stream is a plain HTTP response that never ends, made of records:
//   u32 length (of what follows) | u32 time stamp, ms | u8 key frame | one Annex-B access unit

import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name, dflt) => {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : dflt;
};
const PORT = Number(arg("port", "8080"));
const FILE = arg("file");
const FPS = Number(arg("fps", "30"));
const BEHIND_MAX = 4 << 20; // bytes queued for one viewer before it skips to the next key frame

const clients = new Set();
let frames = 0, bytes = 0;

function broadcast(au, ts, key) {
  frames++; bytes += au.length;
  const head = Buffer.alloc(9);
  head.writeUInt32BE(au.length + 5, 0);
  head.writeUInt32BE(ts >>> 0, 4);
  head[8] = key ? 1 : 0;
  for (const c of clients) {
    if (c.waitKey || c.res.writableLength > BEHIND_MAX) {
      if (!key || c.res.writableLength > BEHIND_MAX) { if (!c.waitKey) c.skipped++; c.waitKey = true; continue; }
      c.waitKey = false;
    }
    c.res.write(head); c.res.write(au);
  }
}

// Byte stream -> access units. A new one starts at a delimiter, SEI or parameter set, or at a
// slice with first_mb_in_slice == 0, once the current one holds a slice.
class Splitter {
  constructor(emit) { this.emit = emit; this.buf = Buffer.alloc(0); this.au = []; this.vcl = false; this.key = false; this.scan = 0; }
  feed(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      const a = this.code(this.scan);
      if (a < 0) { this.scan = Math.max(this.first === undefined ? 0 : this.first + 3, this.buf.length - 3); return; }
      if (this.first === undefined) { this.first = a; this.scan = a + 3; continue; }
      this.nal(this.buf.subarray(this.first, a));
      this.buf = this.buf.subarray(a); this.first = 0; this.scan = 3;
    }
  }
  code(from) {
    const b = this.buf;
    for (let i = from; i + 2 < b.length; i++) if (b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 1) return i;
    return -1;
  }
  nal(n) { // starts with 00 00 01
    const type = n[3] & 31;
    const slice = type === 1 || type === 5;
    const starts = type >= 6 && type <= 9 || slice && (n[4] & 0x80) !== 0;
    if (this.vcl && starts) this.flush();
    this.au.push(n);
    if (slice) this.vcl = true;
    if (type === 5) this.key = true;
  }
  end() { if (this.first !== undefined && this.buf.length > this.first + 3) this.nal(this.buf.subarray(this.first)); this.flush(); }
  flush() {
    if (this.au.length) this.emit(Buffer.concat(this.au), this.key);
    this.au = []; this.vcl = false; this.key = false;
  }
}

const t0 = Date.now();
if (FILE) {
  const units = [];
  const s = new Splitter((au, key) => units.push({ au, key }));
  s.feed(readFileSync(FILE)); s.end();
  if (!units.some((u) => u.key)) { console.error(`${FILE}: no key frame found`); process.exit(1); }
  console.log(`${FILE}: ${units.length} frames, played in a loop at ${FPS} fps`);
  let i = 0, n = 0;
  const tick = () => {
    const u = units[i]; i = (i + 1) % units.length;
    broadcast(u.au, Math.round(n * 1000 / FPS), u.key);
    n++;
    setTimeout(tick, Math.max(0, t0 + n * 1000 / FPS - Date.now()));
  };
  tick();
} else {
  const s = new Splitter((au, key) => broadcast(au, Date.now() - t0, key));
  if (process.argv.includes("--stdin")) {
    process.stdin.on("data", (d) => s.feed(d));
    process.stdin.on("end", () => { console.error("the input ended"); process.exit(1); });
  } else {
    // NixOS: the usb package's prebuilt binary needs libudev on the loader path
    const env = { ...process.env };
    const nixLib = "/run/current-system/sw/lib";
    if (existsSync(`${nixLib}/libudev.so.1`)) env.LD_LIBRARY_PATH = [env.LD_LIBRARY_PATH, nixLib].filter(Boolean).join(":");
    const tg = arg("tg");
    if (!tg) { console.error("give one of: --tg=<tinkerglass checkout>, --file=<recording.h264>, --stdin"); process.exit(2); }
    const child = spawn("pnpm", ["tg", "screencast", "--stdout"], { cwd: tg, env, stdio: ["ignore", "pipe", "inherit"] });
    child.stdout.on("data", (d) => s.feed(d));
    child.on("exit", (code) => { console.error(`tg screencast ended (exit code ${code})`); process.exit(code ?? 1); });
    const stop = () => { child.kill("SIGINT"); };
    process.once("SIGINT", stop); process.once("SIGTERM", stop);
  }
}

const files = { "/": ["page.html", "text/html; charset=utf-8"], "/mux.js": ["mux.js", "text/javascript"] };
createServer((req, res) => {
  const path = (req.url ?? "/").split("?")[0];
  if (path === "/stream") {
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" });
    res.socket.setNoDelay(true);
    const c = { res, waitKey: true, skipped: 0 };
    clients.add(c);
    console.log(`viewer ${req.socket.remoteAddress} joined (${clients.size} watching)`);
    res.on("close", () => { clients.delete(c); console.log(`viewer left after ${c.skipped} skips to a key frame (${clients.size} watching)`); });
    return;
  }
  const f = files[path];
  if (!f) { res.writeHead(404).end("not found"); return; }
  res.writeHead(200, { "Content-Type": f[1], "Cache-Control": "no-store" }).end(readFileSync(join(here, f[0])));
}).listen(PORT, "0.0.0.0", () => {
  for (const list of Object.values(networkInterfaces()))
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) console.log(`open http://${a.address}:${PORT} on the phone`);
});

setInterval(() => {
  if (frames) console.log(`${(frames / 5).toFixed(1)} fps, ${(bytes * 8 / 5e6).toFixed(1)} Mbit/s, ${clients.size} watching`);
  frames = 0; bytes = 0;
}, 5000);
