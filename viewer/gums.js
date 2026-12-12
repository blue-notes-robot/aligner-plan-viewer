// Procedural gum (gingiva) band for one dental arch.
//
// Input per tooth: the 10 gum-margin control points (a closed loop round the tooth neck) in the jaw
// frame. Points 0-4 lie on one face of the tooth and 5-9 on the opposite face, the loop turning
// round at the two between-teeth sides (4|5 and 9|0). Which face is the cheek side and which end
// faces the previous tooth is worked out from the arch itself, not assumed.
//
// The surface is a swept grid: "columns" run along the arch, each column is a cross-section
//   outer base -> outer wall -> outer crest (gum margin) -> bridge -> inner crest -> inner wall -> inner base
// plus a flat bottom strip on the base plane. Tooth columns sample a spline through the margin
// points (the bridge is hidden inside the crown neck); a few columns between neighbouring teeth
// form the papilla; a dome of extra columns closes each end of the arch. Only the crests follow the
// teeth exactly. A little way down, each wall settles onto a calm profile that runs from a smooth
// line just outside the crests to a smooth foot outline; both are offsets of a B-spline through
// the tooth centres, so the band stays calm while individual teeth move. Where the plane of a
// margin loop shows that a tooth leans (e.g. proclined incisors), the wall first follows the
// leaning neck so the root end of the crown stays covered. The grid topology depends only on the
// number of teeth; fewer than two teeth give an empty mesh.
//
// makeGumBuilder(THREE)(plane, teeth) -> { position, index, color }
//   plane  [nx, ny, nz, c]  base plane n.p + c = 0, teeth on the positive side (metres)
//   teeth  [{ lat: Vector3[10] }, ...] one arch, in order along the arch (metres, jaw frame)
//   position Float32Array xyz (metres, jaw frame); index Uint32Array; color Float32Array rgb (linear)
// The returned arrays are owned by the builder and reused by the next call with the same number of
// teeth: copy what you keep. index and color only depend on the number of teeth.

const SEG = 3;                  // columns per span between two margin points
const K = 4 * SEG + 1;          // columns per tooth
const GAP = 3;                  // columns between neighbouring teeth
const CAP = 7;                  // columns in each end dome
const WALL = 8;                 // wall rows below the crest, per side
const TOP = 2;                  // bridge rows between the two crests
const RING = 2 * WALL + 2 + TOP;
const ROW = RING + 2;           // + two bottom-strip vertices

const MM = 1e-3;
const MIN_GAP = 0.25 * MM;      // neighbouring crests are kept at least this far apart along the arch
const TUCK = 0.12 * MM;         // crest is pulled this far into the tooth neck so no ledge shows
const PAPILLA = 0.45 * MM;      // rise of the gum between two touching teeth
const EMINENCE = 0.3 * MM;      // extra root bulge below each tooth
const LEAN_MAX = 1.1;           // steepest neck lean followed (sideways per depth)
const LEAN_DEPTH = 3.2 * MM;    // depth over which the wall follows a leaning neck
const CALM_BY = 0.6;            // fraction of the wall height by which the margin's scallops have faded
const WALL_POW = 2.3;           // wall convexity (higher = leaves the crest flatter, fuller wall)
const TOOTH_SPAN = 0.8;         // share of a tooth's stretch of the arch taken by its own columns

const srgb = c => (c /= 255) <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
const RIM = [242, 164, 166].map(srgb), BODY = [226, 132, 138].map(srgb), FOOT = [205, 104, 114].map(srgb);

function makeState(nT) {
  const nMain = nT * K + (nT - 1) * GAP, nCol = nMain + 2 * CAP;
  const f = () => new Float64Array(nMain);
  const st = {
    nT, nMain, nCol,
    loc: new Float64Array(nT * 30), cen: new Float64Array(nT * 2),
    rev: new Uint8Array(nT), ctl: new Float64Array(7 * 3),
    px: new Float64Array(nT + 4), py: new Float64Array(nT + 4), pa: new Float64Array(nT + 4), pb: new Float64Array(nT + 4), pc2: new Float64Array(nT + 4), pd: new Float64Array(nT + 4), pe: new Float64Array(nT + 4), pf: new Float64Array(nT + 4),
    seg: new Int32Array(nMain), bw: new Float64Array(nMain * 4), dw: new Float64Array(nMain * 4),   // B-spline segment and weights per column
    ox: f(), oy: f(), oh: f(), ix: f(), iy: f(), ih: f(),       // crests (outer = cheek side)
    tw: f(), mx: f(), my: f(), tx: f(), ty: f(),                // tooth weight, centreline, tangent
    fox: f(), foy: f(), fix: f(), fiy: f(), sh: f(), si: f(), tmp: f(),
    lx: f(), ly: f(),                                           // sideways lean of the tooth necks
    cox: f(), coy: f(), cix: f(), ciy: f(),                     // calmed crest lines the walls settle onto
    ring: new Float64Array(nCol * ROW * 3),                      // local (x, y, height)
    position: new Float32Array(nCol * ROW * 3),
    color: new Float32Array(nCol * ROW * 3),
    index: new Uint32Array((nCol - 1) * RING * 6),
  };
  st.out = { position: st.position, index: st.index, color: st.color };
  // where each column sits along the arch, in units of teeth: a tooth takes the middle 0.8 of its unit
  for (let j = 0; j < nMain; j++) {
    const i = (j / (K + GAP)) | 0, k = j - i * (K + GAP);
    const sp = k < K ? i + (k / (K - 1) - 0.5) * TOOTH_SPAN : i + 0.5 * TOOTH_SPAN + (1 - TOOTH_SPAN) * (k - K + 1) / (GAP + 1);
    const i0 = Math.floor(sp), u = sp - i0, v = 1 - u, b = j * 4;
    st.seg[j] = i0 + 1;                                   // first of four control points in the padded arrays
    st.bw[b] = v * v * v / 6; st.bw[b + 1] = (3 * u * u * u - 6 * u * u + 4) / 6; st.bw[b + 2] = (-3 * u * u * u + 3 * u * u + 3 * u + 1) / 6; st.bw[b + 3] = u * u * u / 6;
    st.dw[b] = -v * v / 2; st.dw[b + 1] = (3 * u * u - 4 * u) / 2; st.dw[b + 2] = (-3 * u * u + 2 * u + 1) / 2; st.dw[b + 3] = u * u / 2;
  }
  // topology: column j -> j+1 along the arch, ring row r -> r+1 from the +side foot over the top
  let q = 0; const ix = st.index;
  for (let j = 0; j < nCol - 1; j++) {
    const a = j * ROW, b = a + ROW;
    for (let r = 0; r < RING - 1; r++) { ix[q++] = a + r; ix[q++] = b + r; ix[q++] = a + r + 1; ix[q++] = b + r; ix[q++] = b + r + 1; ix[q++] = a + r + 1; }
    const p = RING, m = RING + 1;   // bottom strip
    ix[q++] = a + p; ix[q++] = a + m; ix[q++] = b + p; ix[q++] = b + p; ix[q++] = a + m; ix[q++] = b + m;
  }
  // colours: light rim at the margin, darker towards the foot
  const col = st.color, put = (o, A, B, t) => { for (let c = 0; c < 3; c++) col[o + c] = A[c] + (B[c] - A[c]) * t; };
  for (let j = 0; j < nCol; j++) for (let r = 0; r < ROW; r++) {
    const o = (j * ROW + r) * 3;
    if (r >= RING) { put(o, FOOT, FOOT, 0); continue; }
    const d = r <= WALL ? WALL - r : r >= RING - 1 - WALL ? r - (RING - 1 - WALL) : 0;   // rows below the crest
    const t = wallT(d);
    if (t < 0.3) put(o, RIM, BODY, t / 0.3); else put(o, BODY, FOOT, (t - 0.3) / 0.7);
  }
  return st;
}

const wallT = d => Math.pow(d / WALL, 1.35);            // rows are denser near the crest
const smooth01 = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);

// in-place [1 2 1]/4 smoothing of an open sequence
function relax(a, tmp, n, passes) {
  for (let p = 0; p < passes; p++) {
    tmp[0] = (3 * a[0] + a[1]) * 0.25; tmp[n - 1] = (3 * a[n - 1] + a[n - 2]) * 0.25;
    for (let i = 1; i < n - 1; i++) tmp[i] = (a[i - 1] + 2 * a[i] + a[i + 1]) * 0.25;
    for (let i = 0; i < n; i++) a[i] = tmp[i];
  }
}

const EMPTY = { position: new Float32Array(0), index: new Uint32Array(0), color: new Float32Array(0) };

export function makeGumBuilder(THREE) {   // THREE is not needed; kept so the caller's wiring stays uniform
  const cache = new Map();

  return function build(plane, teeth) {
    const nT = teeth.length;
    if (nT < 2) return EMPTY;
    let S = cache.get(nT); if (!S) cache.set(nT, S = makeState(nT));
    const { nMain, nCol, loc, cen, rev, ctl, ox, oy, oh, ix, iy, ih, tw, mx, my, tx, ty, fox, foy, fix, fiy, sh, si, tmp, cox, coy, cix, ciy, lx, ly, px, py, pa, pb, pc2, pd, pe, pf, seg, bw, dw, ring, position } = S;

    // ---- local frame: (ex, ey) span the base plane, height = distance above it
    let nx = plane[0], ny = plane[1], nz = plane[2], pc = plane[3];
    const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl; pc /= nl;
    let ex, ey, ez;
    if (Math.abs(nx) < 0.9) { ex = 0; ey = nz; ez = -ny; } else { ex = -nz; ey = 0; ez = nx; }   // (1,0,0)xn or (0,1,0)xn
    const el = Math.hypot(ex, ey, ez); ex /= el; ey /= el; ez /= el;
    const fx = ny * ez - nz * ey, fy = nz * ex - nx * ez, fz = nx * ey - ny * ex;                   // n x e  (e x f = n)

    for (let i = 0; i < nT; i++) {
      const L = teeth[i].lat; let cx = 0, cy = 0;
      for (let k = 0; k < 10; k++) {
        const p = L[k], o = (i * 10 + k) * 3;
        const x = p.x * ex + p.y * ey + p.z * ez, y = p.x * fx + p.y * fy + p.z * fz;
        loc[o] = x; loc[o + 1] = y; loc[o + 2] = Math.max(p.x * nx + p.y * ny + p.z * nz + pc, 0.4 * MM);
        cx += x; cy += y;
      }
      cen[i * 2] = cx / 10; cen[i * 2 + 1] = cy / 10;
    }

    // ---- which end of each loop faces the previous tooth, and which face is the cheek side
    let gx = 0, gy = 0;
    for (let i = 0; i < nT; i++) { gx += cen[i * 2]; gy += cen[i * 2 + 1]; }
    gx /= nT; gy /= nT;
    let faceVote = 0, outVote = 0;
    for (let i = 0; i < nT; i++) {
      const a = Math.max(i - 1, 0), b = Math.min(i + 1, nT - 1);
      let dx = cen[b * 2] - cen[a * 2], dy = cen[b * 2 + 1] - cen[a * 2 + 1];
      const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
      const o = i * 30;
      // loop side 9|0 -> side 4|5 should run with the arch
      const sx = loc[o + 12] + loc[o + 15] - loc[o] - loc[o + 27], sy = loc[o + 13] + loc[o + 16] - loc[o + 1] - loc[o + 28];
      rev[i] = sx * dx + sy * dy < 0 ? 1 : 0;
      // side normal N = T x n = (dy, -dx): does face 0-4 lie on it, and does it point away from the arch centre?
      let ax = 0, ay = 0;
      for (let k = 0; k < 5; k++) { ax += loc[o + k * 3] - loc[o + (k + 5) * 3]; ay += loc[o + k * 3 + 1] - loc[o + (k + 5) * 3 + 1]; }
      faceVote += Math.sign(ax * dy - ay * dx);
      outVote += (cen[i * 2] - gx) * dy - (cen[i * 2 + 1] - gy) * dx;
    }
    const plusOuter = outVote >= 0;                         // +N side of the sweep is the cheek side
    const firstOuter = (faceVote >= 0) === plusOuter;        // points 0-4 are the cheek side

    // ---- tooth columns: Catmull-Rom through the five points of each face
    const face = (i, first, outX, outY, outH) => {
      const o = i * 30, r = rev[i];
      for (let k = 0; k < 5; k++) {   // in arch order
        const src = first ? (r ? 4 - k : k) : (r ? 5 + k : 9 - k), c = (k + 1) * 3, s = o + src * 3;
        ctl[c] = loc[s]; ctl[c + 1] = loc[s + 1]; ctl[c + 2] = loc[s + 2];
      }
      for (let c = 0; c < 3; c++) { ctl[c] = 2 * ctl[3 + c] - ctl[6 + c]; ctl[18 + c] = 2 * ctl[15 + c] - ctl[12 + c]; }
      const base = i * (K + GAP);
      for (let k = 0; k < K; k++) {
        const seg = Math.min((k / SEG) | 0, 3), t = k / SEG - seg, t2 = t * t, t3 = t2 * t, c = seg * 3;
        const w0 = -0.5 * t3 + t2 - 0.5 * t, w1 = 1.5 * t3 - 2.5 * t2 + 1, w2 = -1.5 * t3 + 2 * t2 + 0.5 * t, w3 = 0.5 * t3 - 0.5 * t2;
        outX[base + k] = w0 * ctl[c] + w1 * ctl[c + 3] + w2 * ctl[c + 6] + w3 * ctl[c + 9];
        outY[base + k] = w0 * ctl[c + 1] + w1 * ctl[c + 4] + w2 * ctl[c + 7] + w3 * ctl[c + 10];
        outH[base + k] = w0 * ctl[c + 2] + w1 * ctl[c + 5] + w2 * ctl[c + 8] + w3 * ctl[c + 11];
      }
    };
    for (let i = 0; i < nT; i++) {
      face(i, firstOuter, ox, oy, oh); face(i, !firstOuter, ix, iy, ih);
      const base = i * (K + GAP);
      // the margin loop lies across the tooth, so its normal tells which way the neck (and the root
      // under it) leans: sideways travel per unit of depth
      let ax = 0, ay = 0, ah = 0;
      for (let k = 0, o = i * 30; k < 10; k++) {
        const a = o + k * 3, b = o + ((k + 1) % 10) * 3;
        ax += (loc[a + 1] - loc[b + 1]) * (loc[a + 2] + loc[b + 2]); ay += (loc[a + 2] - loc[b + 2]) * (loc[a] + loc[b]); ah += (loc[a] - loc[b]) * (loc[a + 1] + loc[b + 1]);
      }
      const al = Math.hypot(ax, ay), lean = al > 1e-12 ? Math.min(al / Math.max(Math.abs(ah), 1e-12), LEAN_MAX) / al : 0;
      const ls = ah > 0 ? -lean : lean;                       // root end of the normal
      for (let k = 0; k < K; k++) {
        const j = base + k;
        lx[j] = ax * ls; ly[j] = ay * ls;
        tw[j] = Math.sin(Math.PI * k / (K - 1));
        // tuck both crests a little into the neck
        const dx = ix[j] - ox[j], dy = iy[j] - oy[j], d = Math.hypot(dx, dy), s = d > 6 * TUCK ? TUCK / d : 0;
        ox[j] += dx * s; oy[j] += dy * s; ix[j] -= dx * s; iy[j] -= dy * s;
      }
    }

    // ---- neighbours that overlap along the arch: slide their facing halves apart so the sweep never folds back
    for (let i = 0; i < nT - 1; i++) {
      let ax = cen[i * 2 + 2] - cen[i * 2], ay = cen[i * 2 + 3] - cen[i * 2 + 1];
      const al = Math.hypot(ax, ay) || 1; ax /= al; ay /= al;
      const a = i * (K + GAP) + K - 1, b = (i + 1) * (K + GAP);
      for (let side = 0; side < 2; side++) {
        const X = side ? ix : ox, Y = side ? iy : oy;
        const lack = MIN_GAP - ((X[b] - X[a]) * ax + (Y[b] - Y[a]) * ay);
        if (lack <= 0) continue;
        for (let k = 1; k < K; k++) {
          const w = 0.5 * lack * smooth01((2 * k) / (K - 1) - 1);
          if (w === 0) continue;
          X[a - (K - 1) + k] -= ax * w; Y[a - (K - 1) + k] -= ay * w;       // back half of the first tooth
          X[b + (K - 1) - k] += ax * w; Y[b + (K - 1) - k] += ay * w;       // front half of the next
        }
      }
    }

    // ---- columns between teeth: papilla
    for (let i = 0; i < nT - 1; i++) {
      const a = i * (K + GAP) + K - 1, b = a + GAP + 1;
      const span = 0.5 * (Math.hypot(ox[b] - ox[a], oy[b] - oy[a]) + Math.hypot(ix[b] - ix[a], iy[b] - iy[a]));
      const rise = PAPILLA * (1 - smooth01((span - 1.5 * MM) / (3 * MM)));   // none across a missing tooth
      for (let g = 1; g <= GAP; g++) {
        const j = a + g, w = g / (GAP + 1), up = rise * Math.sin(Math.PI * w);
        ox[j] = ox[a] + (ox[b] - ox[a]) * w; oy[j] = oy[a] + (oy[b] - oy[a]) * w; oh[j] = oh[a] + (oh[b] - oh[a]) * w + up;
        ix[j] = ix[a] + (ix[b] - ix[a]) * w; iy[j] = iy[a] + (iy[b] - iy[a]) * w; ih[j] = ih[a] + (ih[b] - ih[a]) * w + up;
        tw[j] = 0; lx[j] = lx[a] + (lx[b] - lx[a]) * w; ly[j] = ly[a] + (ly[b] - ly[a]) * w;
      }
    }
    relax(lx, tmp, nMain, 3); relax(ly, tmp, nMain, 3);

    // ---- centreline: a cubic B-spline over the tooth centres (smooth however crooked the teeth stand),
    // giving every column a reference point and the sideways direction N that points to the cheek
    const os = plusOuter ? 1 : -1;
    for (let i = 0; i < nT; i++) { px[i + 2] = cen[i * 2]; py[i + 2] = cen[i * 2 + 1]; }
    px[1] = 2 * px[2] - px[3]; py[1] = 2 * py[2] - py[3]; px[0] = 2 * px[1] - px[2]; py[0] = 2 * py[1] - py[2];
    px[nT + 2] = 2 * px[nT + 1] - px[nT]; py[nT + 2] = 2 * py[nT + 1] - py[nT];
    px[nT + 3] = 2 * px[nT + 2] - px[nT + 1]; py[nT + 3] = 2 * py[nT + 2] - py[nT + 1];
    for (let j = 0; j < nMain; j++) {
      const c = seg[j], b = j * 4, d = j * 4;
      mx[j] = bw[b] * px[c] + bw[b + 1] * px[c + 1] + bw[b + 2] * px[c + 2] + bw[b + 3] * px[c + 3];
      my[j] = bw[b] * py[c] + bw[b + 1] * py[c + 1] + bw[b + 2] * py[c + 2] + bw[b + 3] * py[c + 3];
      const dx = dw[d] * px[c] + dw[d + 1] * px[c + 1] + dw[d + 2] * px[c + 2] + dw[d + 3] * px[c + 3];
      const dy = dw[d] * py[c] + dw[d + 1] * py[c + 1] + dw[d + 2] * py[c + 2] + dw[d + 3] * py[c + 3];
      const dl = Math.hypot(dx, dy) || 1;
      tx[j] = os * dy / dl; ty[j] = -os * dx / dl;
    }

    // ---- calmed crest lines and foot outlines, both as smooth offsets of the centreline. Per tooth: how far
    // its crest reaches to either side, and how far beyond that the foot of the wall stands (more where the
    // wall is tall, more on the tongue side). A local allowance keeps a tooth that sticks out covered.
    for (let i = 0; i < nT; i++) {
      const base = i * (K + GAP); let eo = -1, ei = -1, ho = 0, hi = 0;
      for (let k = 0; k < K; k++) {
        const j = base + k;
        eo = Math.max(eo, (ox[j] - mx[j]) * tx[j] + (oy[j] - my[j]) * ty[j]);
        ei = Math.max(ei, (mx[j] - ix[j]) * tx[j] + (my[j] - iy[j]) * ty[j]);
        ho += oh[j]; hi += ih[j];
      }
      ho /= K; hi /= K;
      pa[i + 2] = eo; pb[i + 2] = ei; pe[i + 2] = ho; pf[i + 2] = hi;
      pc2[i + 2] = Math.min(Math.max(0.34 * ho, 0.9 * MM), 2.6 * MM);
      pd[i + 2] = Math.min(Math.max(0.62 * hi, 1.6 * MM), 4.6 * MM);
    }
    for (const a of [pa, pb, pc2, pd, pe, pf]) { a[0] = a[1] = a[2]; a[nT + 2] = a[nT + 3] = a[nT + 1]; }
    for (let j = 0; j < nMain; j++) {
      const c = seg[j], b = j * 4;
      const eo = bw[b] * pa[c] + bw[b + 1] * pa[c + 1] + bw[b + 2] * pa[c + 2] + bw[b + 3] * pa[c + 3];
      const ei = bw[b] * pb[c] + bw[b + 1] * pb[c + 1] + bw[b + 2] * pb[c + 2] + bw[b + 3] * pb[c + 3];
      fox[j] = eo; fix[j] = ei;
      sh[j] = Math.max((ox[j] - mx[j]) * tx[j] + (oy[j] - my[j]) * ty[j] - eo, 0);
      si[j] = Math.max((mx[j] - ix[j]) * tx[j] + (my[j] - iy[j]) * ty[j] - ei, 0);
    }
    relax(sh, tmp, nMain, 6); relax(si, tmp, nMain, 6);
    for (let j = 0; j < nMain; j++) {
      const c = seg[j], b = j * 4;
      const eo = fox[j] + 1.6 * sh[j], ei = fix[j] + 1.6 * si[j];
      const wO = eo + bw[b] * pc2[c] + bw[b + 1] * pc2[c + 1] + bw[b + 2] * pc2[c + 2] + bw[b + 3] * pc2[c + 3];
      const wI = ei + bw[b] * pd[c] + bw[b + 1] * pd[c + 1] + bw[b + 2] * pd[c + 2] + bw[b + 3] * pd[c + 3];
      cox[j] = mx[j] + tx[j] * eo; coy[j] = my[j] + ty[j] * eo;
      cix[j] = mx[j] - tx[j] * ei; ciy[j] = my[j] - ty[j] * ei;
      sh[j] = bw[b] * pe[c] + bw[b + 1] * pe[c + 1] + bw[b + 2] * pe[c + 2] + bw[b + 3] * pe[c + 3];     // calm crest heights
      si[j] = bw[b] * pf[c] + bw[b + 1] * pf[c + 1] + bw[b + 2] * pf[c + 2] + bw[b + 3] * pf[c + 3];
      fox[j] = mx[j] + tx[j] * wO; foy[j] = my[j] + ty[j] * wO;
      fix[j] = mx[j] - tx[j] * wI; fiy[j] = my[j] - ty[j] * wI;
    }

    // ---- fill the rings of the main columns (local x, y, height)
    for (let j = 0; j < nMain; j++) {
      const o = (j + CAP) * ROW * 3;
      for (let side = 0; side < 2; side++) {
        const outer = side === 0;
        const cx = outer ? ox[j] : ix[j], cy = outer ? oy[j] : iy[j], ch = outer ? oh[j] : ih[j];
        const bx = outer ? fox[j] : fix[j], by = outer ? foy[j] : fiy[j];
        const kx = outer ? cox[j] : cix[j], ky = outer ? coy[j] : ciy[j], kh = outer ? sh[j] : si[j];
        const bulge = EMINENCE * tw[j] * Math.min(1, ch / (5 * MM));
        const sgn = outer ? 1 : -1, lean = Math.max(sgn * (lx[j] * tx[j] + ly[j] * ty[j]), 0) * LEAN_DEPTH;
        const plus = outer === plusOuter;                    // this side runs up the start of the ring
        for (let d = 0; d <= WALL; d++) {                    // d rows below the crest
          const t = wallT(d), f = 1 - Math.pow(1 - t, WALL_POW), e = bulge * 4 * t * (1 - t) * (1 - t) * 1.6;
          // the wall starts on this column's own crest and settles onto the calm wall: a profile from the
          // calm crest line to the foot that depends on height only, so scallops and papillae leave no pleats
          const z = ch * (1 - t), fc = 1 - Math.pow(Math.min(z / kh, 1), WALL_POW), g = smooth01(t / CALM_BY);
          const dz = Math.min(ch * t / LEAN_DEPTH, 1), e2 = sgn * e + sgn * lean * 1.5 * dz * (1 - dz * dz / 3) * (1 - f);   // follow the leaning neck
          const r = plus ? WALL - d : RING - 1 - WALL + d, q = o + r * 3;
          const wx = cx + (bx - cx) * f, wy = cy + (by - cy) * f;
          ring[q] = wx + (kx + (bx - kx) * fc - wx) * g + tx[j] * e2; ring[q + 1] = wy + (ky + (by - ky) * fc - wy) * g + ty[j] * e2; ring[q + 2] = z;
        }
      }
      const a = o + WALL * 3, b = o + (WALL + TOP + 1) * 3;
      for (let k = 1; k <= TOP; k++) {
        const w = k / (TOP + 1), q = a + k * 3;
        ring[q] = ring[a] + (ring[b] - ring[a]) * w; ring[q + 1] = ring[a + 1] + (ring[b + 1] - ring[a + 1]) * w; ring[q + 2] = ring[a + 2] + (ring[b + 2] - ring[a + 2]) * w;
      }
    }

    // ---- end domes: the last ring shrinks towards its foot centre while sliding out along the arch
    for (let end = 0; end < 2; end++) {
      const jm = end ? nMain - 1 : 0, src = (jm + CAP) * ROW * 3, sgn = end ? 1 : -1;
      const p = src, m = src + (RING - 1) * 3;
      const cx = 0.5 * (ring[p] + ring[m]), cy = 0.5 * (ring[p + 1] + ring[m + 1]);
      const half = 0.5 * Math.hypot(ring[p] - ring[m], ring[p + 1] - ring[m + 1]);
      // sweep direction at the end: along the foot outline, i.e. perpendicular to the last ring
      let ux = -(ring[p + 1] - ring[m + 1]), uy = ring[p] - ring[m];
      const a0 = end ? nMain - 1 - 6 : 6;
      if ((ux * (mx[jm] - mx[a0]) + uy * (my[jm] - my[a0])) < 0) { ux = -ux; uy = -uy; }
      const ul = Math.hypot(ux, uy) || 1; ux /= ul; uy /= ul;
      const reach = Math.min(Math.max(0.8 * half, 2.5 * MM), 7 * MM);
      for (let e = 1; e <= CAP; e++) {
        const ang = e / CAP * Math.PI / 2, s = e === CAP ? 0 : Math.cos(ang), hs = Math.pow(s, 0.7), out = reach * Math.sin(ang);
        const dst = (jm + CAP + sgn * e) * ROW * 3;
        for (let r = 0; r < RING; r++) {
          const q = r * 3;
          ring[dst + q] = cx + (ring[src + q] - cx) * s + ux * out;
          ring[dst + q + 1] = cy + (ring[src + q + 1] - cy) * s + uy * out;
          ring[dst + q + 2] = ring[src + q + 2] * hs;
        }
      }
    }

    // ---- bottom strip duplicates, then back to the jaw frame
    for (let j = 0; j < nCol; j++) {
      const o = j * ROW * 3, p = o + RING * 3, m = p + 3, l = o + (RING - 1) * 3;
      ring[p] = ring[o]; ring[p + 1] = ring[o + 1]; ring[p + 2] = 0; ring[o + 2] = 0;
      ring[m] = ring[l]; ring[m + 1] = ring[l + 1]; ring[m + 2] = 0; ring[l + 2] = 0;
    }
    for (let q = 0, n = nCol * ROW * 3; q < n; q += 3) {
      const x = ring[q], y = ring[q + 1], h = ring[q + 2] - pc;
      position[q] = x * ex + y * fx + h * nx; position[q + 1] = x * ey + y * fy + h * ny; position[q + 2] = x * ez + y * fz + h * nz;
    }
    return S.out;
  };
}
