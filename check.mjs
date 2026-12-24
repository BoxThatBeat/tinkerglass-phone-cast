// node check.mjs <relay url> <out.mp4> [frames]: read /stream, mux it as the page does, write an MP4.
import { writeFileSync } from "node:fs";
import { Muxer } from "./mux.js";

const [url, out, want = "150"] = process.argv.slice(2);
const res = await fetch(`${url}/stream`);
const reader = res.body.getReader();
const mux = new Muxer();
const parts = [];
let buf = new Uint8Array(0), n = 0;
outer: for (;;) {
  const { done, value } = await reader.read();
  if (done) break;
  const j = new Uint8Array(buf.length + value.length); j.set(buf); j.set(value, buf.length); buf = j;
  let o = 0;
  while (buf.length - o >= 4) {
    const dv = new DataView(buf.buffer, buf.byteOffset + o);
    const len = dv.getUint32(0);
    if (buf.length - o < 4 + len) break;
    const { init, media } = mux.push(buf.subarray(o + 9, o + 4 + len), dv.getUint32(4));
    if (init) parts.push(init);
    if (media) { parts.push(media); if (++n >= Number(want)) break outer; }
    o += 4 + len;
  }
  buf = buf.slice(o);
}
await reader.cancel();
writeFileSync(out, Buffer.concat(parts));
console.log(`${n} frames, ${JSON.stringify(mux.info)}`);
process.exit(0);
