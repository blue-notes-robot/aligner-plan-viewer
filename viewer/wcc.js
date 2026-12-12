// Read an Align WCC treatment package (zip of OpenCTM meshes + JSON) in the browser and turn it
// into the model the viewer draws. JavaScript twin of tools/ctm.py + tools/convert.py; meshes come
// out as typed arrays instead of base64.
import { unzipSync, strFromU8 } from 'fflate';
import LZMA from 'js-lzma';

// ---------- OpenCTM v5 (MG2) ----------
function lzmaBlock(dv, pos, outSize) {
  const packed = dv.getUint32(pos, true); pos += 4;
  const bytes = new Uint8Array(dv.buffer, dv.byteOffset + pos, 5 + packed);
  let p = 0, o = 0; const out = new Uint8Array(outSize);
  const props = { size: 5, readByte: () => bytes[p++] };
  const input = { readByte: () => bytes[p++] };
  LZMA.decompress(props, input, { writeByte: b => { out[o++] = b; } }, outSize);
  if (o !== outSize) throw new Error('bad LZMA size');
  return { out, next: pos + 5 + packed };
}
// packed arrays are byte planes (most significant first), laid out [plane][component][element]
function packedInts(dv, pos, count, size) {
  const { out, next } = lzmaBlock(dv, pos, count * size * 4), n = count * size;
  const v = new Uint32Array(n);
  for (let c = 0; c < size; c++) for (let e = 0; e < count; e++) {
    const k = c * count + e;
    v[e * size + c] = ((out[k] << 24) | (out[n + k] << 16) | (out[2 * n + k] << 8) | out[3 * n + k]) >>> 0;
  }
  return { v, next };
}
function restoreIndices(idx) {
  for (let i = 0; i < idx.length; i += 3) {
    if (i) idx[i] += idx[i - 3];
    idx[i + 2] += idx[i];
    if (i && idx[i] === idx[i - 3]) idx[i + 1] += idx[i - 2]; else idx[i + 1] += idx[i];
  }
  return idx;
}
export function readCTM(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const tag = p => String.fromCharCode(u8[p], u8[p + 1], u8[p + 2], u8[p + 3]);
  const expect = (p, t) => { if (tag(p) !== t) throw new Error(`expected ${t} at ${p}, got ${tag(p)}`); return p + 4; };
  let p = expect(0, 'OCTM');
  if (dv.getUint32(p, true) !== 5) throw new Error('unsupported OpenCTM version'); p += 4;
  if (tag(p) !== 'MG2\0') throw new Error(`unsupported OpenCTM method ${tag(p)}`); p += 4;
  const nv = dv.getUint32(p, true), nt = dv.getUint32(p + 4, true); p += 20;
  p += 4 + dv.getUint32(p, true);                      // comment
  p = expect(p, 'MG2H');
  const vprec = dv.getFloat32(p, true); p += 8;        // vertex precision, (normal precision skipped)
  const lo = [0, 1, 2].map(k => dv.getFloat32(p + 4 * k, true)), hi = [0, 1, 2].map(k => dv.getFloat32(p + 12 + 4 * k, true)); p += 24;
  const div = [0, 1, 2].map(k => dv.getUint32(p + 4 * k, true)); p += 12;
  p = expect(p, 'VERT'); const vert = packedInts(dv, p, nv, 3); p = expect(vert.next, 'GIDX');
  const gi = packedInts(dv, p, nv, 1); p = expect(gi.next, 'INDX');
  const index = restoreIndices(packedInts(dv, p, nt, 3).v);

  const iv = new Int32Array(vert.v.buffer), gd = new Int32Array(gi.v.buffer);   // deltas are signed
  const size = [0, 1, 2].map(k => (hi[k] - lo[k]) / div[k]);
  const position = new Float32Array(nv * 3);
  let g = 0, prevG = -1, dx = 0;
  for (let i = 0; i < nv; i++) {
    g += gd[i];
    const z = Math.floor(g / (div[0] * div[1])), rem = g - z * div[0] * div[1], y = Math.floor(rem / div[0]), x = rem - y * div[0];
    dx = (i && g === prevG) ? dx + iv[i * 3] : iv[i * 3];      // delta-x accumulates within a grid cell
    prevG = g;
    position[i * 3] = vprec * dx + lo[0] + x * size[0];
    position[i * 3 + 1] = vprec * iv[i * 3 + 1] + lo[1] + y * size[1];
    position[i * 3 + 2] = vprec * iv[i * 3 + 2] + lo[2] + z * size[2];
  }
  return { v: position, i: index };
}

// ---------- package -> model ----------
export function parseWCC(bytes) {
  const files = unzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const has = n => Object.prototype.hasOwnProperty.call(files, n);
  const J = n => JSON.parse(strFromU8(files[n]));
  const mesh = n => readCTM(files[n]);
  if (!has('teeth.json') || !has('jaws.json')) throw new Error('not a treatment package (teeth.json / jaws.json missing)');

  const teeth = J('teeth.json'), jaws = J('jaws.json')[0];
  const upperId = jaws.upper.id;
  const stages = Math.max(0, ...teeth.map(t => Math.max(...Object.keys(t.motion).map(Number))));
  const model = { stages, teeth: [], attachments: [], ramps: [], jaw: {}, iprs: [], meta: {} };
  for (const arch of ['upper', 'lower']) model.jaw[arch] = {
    motion: jaws[arch].motion || {}, basis: jaws[arch].basis || [0, 0, 0], gingivaPlane: jaws[arch].gingivaPlane,
    articulator: jaws[arch].extensions?.articulator?.motion || {} };

  // gum-line control points: 10 per tooth per stage, tooth-local, stored point-major
  let lats = {}, latVerts = null;
  if (has('gingiva.ctm') && has('gingiva.json')) {
    latVerts = mesh('gingiva.ctm').v;
    for (const l of J('gingiva.json').Lats) if (l.Lat) lats[l.Lat.parent] = l.Lat;
  }
  const known = new Set();
  for (const t of teeth) {
    const fn = `Tooth-${t.id}.ctm`; if (!has(fn)) continue;
    const m = mesh(fn), arch = t.parent === upperId ? 'upper' : 'lower';
    const out = { id: t.id, number: t.number, arch, basis: t.basis, motion: t.motion, pontic: !!t.isPontic, v: m.v, i: m.i };
    const lat = lats[t.id];
    if (lat && !t.isPontic) {
      const n = lat.frames.length;
      out.lat = { frames: lat.frames, v: latVerts.slice(lat.vert * 3, (lat.vert + 10 * n) * 3) };
    }
    model.teeth.push(out); known.add(t.id);
  }
  for (const a of has('attachments.json') ? J('attachments.json') : []) for (const side of ['AttachmentTop', 'AttachmentBottom']) {
    const fn = `Attachment-${a.id}-${side}.ctm`;
    if (has(fn) && known.has(a.parent)) model.attachments.push({ id: a.id, parent: a.parent, type: a.type, motion: a.motion || {}, visibility: a.visibility, ...mesh(fn) });
  }
  const index = has('ctm-index.json') ? J('ctm-index.json') : {};
  for (const r of has('biteRamps.json') ? J('biteRamps.json') : []) {
    const frames = {};
    (index[r.id]?.frames || []).forEach((fn, s) => { if (fn && has(fn)) frames[s] = mesh(fn); });
    model.ramps.push({ id: r.id, parent: r.parent, motion: r.motion, frames, visibility: r.visibility });
  }
  if (has('intervals.json')) model.iprs = J('intervals.json').iprs || [];

  // the package is stamped with the time it was exported: use that as the plan's date
  let date = null;
  const dv = new DataView(bytes.buffer || bytes, bytes.byteOffset || 0, bytes.byteLength);
  if (dv.getUint32(0, true) === 0x04034b50) {
    const d = dv.getUint16(12, true);
    date = `${1980 + (d >> 9)}-${String((d >> 5) & 15).padStart(2, '0')}-${String(d & 31).padStart(2, '0')}`;
  }
  return { model, date, stages };
}
