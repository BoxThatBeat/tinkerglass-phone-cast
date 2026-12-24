// H.264 Annex-B access units -> fragmented MP4 for Media Source Extensions.
// Runs in the browser (page.html) and in Node (check.mjs). One video track, timescale 1000,
// one sample per fragment, pts = dts (the stream is assumed to have no B-frames).

export function splitAnnexB(data) {
  const out = [];
  let i = 0, start = -1;
  const n = data.length;
  while (i + 2 < n) {
    if (data[i + 2] > 1) { i += 3; continue; }
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) {
      if (start >= 0) out.push(trim(data, start, i));
      start = i + 3;
      i += 3;
    } else i++;
  }
  if (start >= 0 && start < n) out.push(trim(data, start, n));
  return out;
}

function trim(data, start, end) {
  // a 4-byte start code leaves a zero before it; trailing zeros are never part of a NAL
  while (end > start + 1 && data[end - 1] === 0) end--;
  return data.subarray(start, end);
}

/** { width, height, codec } of an SPS NAL (header byte included). */
export function parseSps(sps) {
  const rbsp = [];
  for (let i = 1; i < sps.length; i++) {
    if (i + 2 < sps.length && sps[i] === 0 && sps[i + 1] === 0 && sps[i + 2] === 3) {
      rbsp.push(0, 0); i += 2;
    } else rbsp.push(sps[i]);
  }
  let pos = 0;
  const bit = () => { const b = (rbsp[pos >> 3] >> (7 - (pos & 7))) & 1; pos++; return b; };
  const bits = (k) => { let v = 0; while (k--) v = v * 2 + bit(); return v; };
  const ue = () => { let z = 0; while (bit() === 0 && z < 32) z++; return (2 ** z) - 1 + bits(z); };
  const se = () => { const v = ue(); return v & 1 ? (v + 1) / 2 : -v / 2; };

  const profile = bits(8); bits(8); bits(8); ue();
  let chroma = 1;
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
    chroma = ue();
    if (chroma === 3) bit();
    ue(); ue(); bit();
    if (bit()) {
      for (let i = 0; i < (chroma !== 3 ? 8 : 12); i++) {
        if (!bit()) continue;
        let last = 8, next = 8;
        for (let j = 0; j < (i < 6 ? 16 : 64); j++) {
          if (next !== 0) next = (last + se() + 256) % 256;
          last = next === 0 ? last : next;
        }
      }
    }
  }
  ue();
  const pocType = ue();
  if (pocType === 0) ue();
  else if (pocType === 1) { bit(); se(); se(); for (let k = ue(); k > 0; k--) se(); }
  ue(); bit();
  const wMbs = ue() + 1, hMap = ue() + 1;
  const frameMbsOnly = bit();
  if (!frameMbsOnly) bit();
  bit();
  let l = 0, r = 0, t = 0, b = 0;
  if (bit()) { l = ue(); r = ue(); t = ue(); b = ue(); }
  const cx = chroma === 0 || chroma === 3 ? 1 : 2;
  const cy = (chroma === 1 ? 2 : 1) * (2 - frameMbsOnly);
  const h2 = (x) => x.toString(16).padStart(2, "0");
  return {
    width: wMbs * 16 - (l + r) * cx,
    height: hMap * 16 * (2 - frameMbsOnly) - (t + b) * cy,
    codec: `avc1.${h2(sps[1])}${h2(sps[2])}${h2(sps[3])}`,
  };
}

const u32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
const u16 = (v) => [(v >>> 8) & 255, v & 255];
const str = (s) => [...s].map((c) => c.charCodeAt(0));

function box(type, ...parts) {
  let size = 8;
  for (const p of parts) size += p.length;
  const out = new Uint8Array(size);
  out.set(u32(size), 0); out.set(str(type), 4);
  let o = 8;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

const MATRIX = [...u32(0x10000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x10000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x40000000)];

/** ftyp + moov for one H.264 track. */
export function initSegment(sps, pps) {
  const { width, height } = parseSps(sps);
  const avcC = box("avcC", [1, sps[1], sps[2], sps[3], 0xff, 0xe1, ...u16(sps.length)], sps, [1, ...u16(pps.length)], pps);
  const avc1 = box("avc1",
    [0, 0, 0, 0, 0, 0, 0, 1, ...new Array(16).fill(0), ...u16(width), ...u16(height),
      ...u32(0x480000), ...u32(0x480000), ...u32(0), 0, 1, ...new Array(32).fill(0), 0, 0x18, 0xff, 0xff],
    avcC);
  const stbl = box("stbl",
    box("stsd", [...u32(0), ...u32(1)], avc1),
    box("stts", u32(0), u32(0)), box("stsc", u32(0), u32(0)),
    box("stsz", u32(0), u32(0), u32(0)), box("stco", u32(0), u32(0)));
  const minf = box("minf",
    box("vmhd", [...u32(1), 0, 0, 0, 0, 0, 0, 0, 0]),
    box("dinf", box("dref", [...u32(0), ...u32(1)], box("url ", u32(1)))),
    stbl);
  const mdia = box("mdia",
    box("mdhd", [...u32(0), ...u32(0), ...u32(0), ...u32(1000), ...u32(0), 0x55, 0xc4, 0, 0]),
    box("hdlr", [...u32(0), ...u32(0), ...str("vide"), ...new Array(12).fill(0), ...str("video"), 0]),
    minf);
  const tkhd = box("tkhd", [...u32(7), ...u32(0), ...u32(0), ...u32(1), ...u32(0), ...u32(0),
    ...u32(0), ...u32(0), 0, 0, 0, 0, 0, 0, 0, 0, ...MATRIX, ...u32(width << 16), ...u32(height << 16)]);
  const mvhd = box("mvhd", [...u32(0), ...u32(0), ...u32(0), ...u32(1000), ...u32(0), ...u32(0x10000),
    1, 0, 0, 0, ...new Array(8).fill(0), ...MATRIX, ...new Array(24).fill(0), ...u32(2)]);
  const moov = box("moov", mvhd, box("trak", tkhd, mdia),
    box("mvex", box("trex", [...u32(0), ...u32(1), ...u32(1), ...u32(0), ...u32(0), ...u32(0)])));
  const ftyp = box("ftyp", [...str("isom"), ...u32(0x200), ...str("isom"), ...str("iso6"), ...str("avc1"), ...str("mp41")]);
  const out = new Uint8Array(ftyp.length + moov.length);
  out.set(ftyp); out.set(moov, ftyp.length);
  return out;
}

/** moof + mdat for one access unit; `nals` without parameter sets and delimiters. */
export function fragment(seq, dts, duration, key, nals) {
  let size = 0;
  for (const n of nals) size += 4 + n.length;
  const payload = new Uint8Array(size);
  let o = 0;
  for (const n of nals) { payload.set(u32(n.length), o); payload.set(n, o + 4); o += 4 + n.length; }
  const flags = key ? 0x02000000 : 0x01010000;
  const make = (offset) => box("moof",
    box("mfhd", [...u32(0), ...u32(seq)]),
    box("traf",
      box("tfhd", [...u32(0x020000), ...u32(1)]),
      box("tfdt", [...u32(0), ...u32(dts)]),
      box("trun", [...u32(0x000701), ...u32(1), ...u32(offset), ...u32(duration), ...u32(size), ...u32(flags)])));
  const moof = make(make(0).length + 8);
  const mdat = box("mdat", payload);
  const out = new Uint8Array(moof.length + mdat.length);
  out.set(moof); out.set(mdat, moof.length);
  return out;
}

/**
 * Feed access units with a time stamp in ms; get MP4 pieces back. A frame's duration is the
 * distance to the next one, so each frame is held until its successor arrives and the
 * fragments are contiguous however unevenly the frames came in.
 */
export class Muxer {
  constructor() { this.seq = 1; this.dts = 0; this.held = null; this.info = null; this.sps = null; this.pps = null; }

  /** Returns { init?: Uint8Array, media?: Uint8Array }. */
  push(au, ts) {
    const out = {};
    const nals = [];
    let key = false;
    for (const n of splitAnnexB(au)) {
      const type = n[0] & 31;
      if (type === 7) this.sps = n.slice();
      else if (type === 8) this.pps = n.slice();
      else if (type !== 9) { nals.push(n); if (type === 5) key = true; }
    }
    if (!this.info) {
      if (!key || !this.sps || !this.pps) return out; // wait for a frame a decoder can start at
      this.info = parseSps(this.sps);
      out.init = initSegment(this.sps, this.pps);
    }
    if (this.held) {
      const d = Math.min(Math.max(Math.round(ts - this.held.ts), 1), 500);
      out.media = fragment(this.seq++, this.dts, d, this.held.key, this.held.nals);
      this.dts += d;
    }
    if (nals.length) this.held = { ts, key, nals: nals.map((n) => n.slice()) };
    return out;
  }
}
