import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { makeGumBuilder } from './gums.js';

const MM = 1000; // model is in metres; render in millimetres
const $ = id => document.getElementById(id);

// Where plans come from: a provider set by the host page (the browser extension keeps them in its
// own storage), data embedded in the page (standalone build), or files under ./data/ (local server).
const embeddedJSON = id => { const el = $(id); return el ? JSON.parse(el.textContent) : null; };
const embeddedPlans = embeddedJSON('plans-data');
const provider = globalThis.planProvider || (embeddedPlans ? {
  list: async () => embeddedPlans,
  load: async id => embeddedJSON(`model-${id}`),
} : {
  list: async () => (await fetch('data/plans.json')).json(),
  load: async id => (await fetch(`data/${encodeURIComponent(id)}/model.json`)).json(),
});

const b64 = (s, T) => { const bin = atob(s); const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return new T(u8.buffer); };

// meshes arrive as base64 (converted json) or as typed arrays (packages read in the browser)
const floats = v => typeof v === 'string' ? b64(v, Float32Array) : v;
function geometry(v, i) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(floats(v).map(x => x * MM), 3));
  g.setIndex(new THREE.BufferAttribute(typeof i === 'string' ? b64(i, Uint32Array) : i, 1));
  g.computeVertexNormals();
  return g;
}

function poseAt(motion, s) {
  const keys = Object.keys(motion || {}).map(Number).sort((a, b) => a - b);
  const P = k => ({ p: new THREE.Vector3(...motion[k].position), q: new THREE.Quaternion(...motion[k].rotation) });
  if (!keys.length) return { p: new THREE.Vector3(), q: new THREE.Quaternion() };
  if (s <= keys[0]) return P(keys[0]);
  if (s >= keys.at(-1)) return P(keys.at(-1));
  for (let n = 0; n < keys.length - 1; n++) {
    const a = keys[n], b = keys[n + 1];
    if (s >= a && s <= b) {
      const t = (s - a) / (b - a), A = P(a), B = P(b);
      return { p: A.p.lerp(B.p, t), q: A.q.slerp(B.q, t) };
    }
  }
}
// rotation about pivot b, then translation p
function pivotMatrix(pose, basis) {
  const b = new THREE.Vector3(...basis).multiplyScalar(MM);
  return new THREE.Matrix4().makeTranslation(b.x + pose.p.x * MM, b.y + pose.p.y * MM, b.z + pose.p.z * MM)
    .multiply(new THREE.Matrix4().makeRotationFromQuaternion(pose.q))
    .multiply(new THREE.Matrix4().makeTranslation(-b.x, -b.y, -b.z));
}
const plainMatrix = pose => new THREE.Matrix4().makeTranslation(pose.p.x * MM, pose.p.y * MM, pose.p.z * MM)
  .multiply(new THREE.Matrix4().makeRotationFromQuaternion(pose.q));

// ---------- scene (shared by all plans) ----------
const host = $('view');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
host.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xf7f8fc);
const camera = new THREE.PerspectiveCamera(30, 1, 1, 3000);
camera.up.set(0, 0, 1);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
scene.add(new THREE.HemisphereLight(0xffffff, 0x9a918a, 1.0));
const keyLight = new THREE.DirectionalLight(0xffffff, 1.5); keyLight.position.set(30, 40, 90); camera.add(keyLight);
const fill = new THREE.DirectionalLight(0xffffff, 0.4); fill.position.set(-60, -10, 20); camera.add(fill);
scene.add(camera);

const toothMat = new THREE.MeshStandardMaterial({ color: 0xf4f0e6, roughness: 0.32 });
const attachMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.15, transparent: true, opacity: 0.55, emissive: 0x1c4f7a, emissiveIntensity: 0.25 });
const rampMat = new THREE.MeshStandardMaterial({ color: 0xbfe3cb, roughness: 0.3 });
// gums are generated (gums.js); their pink comes from vertex colours, lighter at the margin
const gumMat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.48, side: THREE.DoubleSide });

function resize() { const w = host.clientWidth, h = host.clientHeight; renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); }
addEventListener('resize', resize); resize();

const buildGum = makeGumBuilder(THREE);
const state = { jaw: 'both', attachments: true, ipr: true, ramps: false, numbers: false };
const slider = $('stage'), ticks = $('ticks');
let P = null;       // everything belonging to the plan on screen
let stage = 0;

// ---------- one plan ----------
function buildPlan(model) {
  const root = new THREE.Group(); scene.add(root);
  const jaw = {};
  for (const arch of ['upper', 'lower']) { const g = new THREE.Group(); g.matrixAutoUpdate = false; root.add(g); jaw[arch] = g; }

  const teeth = {};
  for (const t of model.teeth) {
    const grp = new THREE.Group(); grp.matrixAutoUpdate = false;
    const mesh = new THREE.Mesh(geometry(t.v, t.i), toothMat);
    mesh.geometry.computeBoundingBox();
    grp.add(mesh); jaw[t.arch].add(grp);
    teeth[t.id] = { ...t, grp, center: mesh.geometry.boundingBox.getCenter(new THREE.Vector3()) };
  }
  const attachments = [];
  for (const a of model.attachments) {
    const parent = teeth[a.parent]; if (!parent) continue;
    const m = new THREE.Mesh(geometry(a.v, a.i), attachMat);
    m.matrixAutoUpdate = false; m.userData.motion = a.motion;  // template meshes are placed by their pose
    m.userData.vis = a.visibility; parent.grp.add(m); attachments.push(m);
  }
  const ramps = [];
  for (const r of model.ramps) {
    const grp = new THREE.Group(); grp.matrixAutoUpdate = false; jaw[teeth[r.parent]?.arch || 'upper'].add(grp);
    const frames = Object.entries(r.frames).map(([s, f]) => { const m = new THREE.Mesh(geometry(f.v, f.i), rampMat); grp.add(m); return [Number(s), m]; })
      .sort((a, b) => a[0] - b[0]);
    ramps.push({ ...r, grp, frames });
  }
  // gums: regenerated every stage from each tooth's 10 gum-line control points
  const gums = [];
  for (const arch of ['upper', 'lower']) {
    const plane = model.jaw?.[arch]?.gingivaPlane;
    const list = Object.values(teeth).filter(t => t.arch === arch && t.lat).sort((a, b) => a.number - b.number)
      .map(t => ({ t, v: floats(t.lat.v), frames: t.lat.frames, lat: [...Array(10)].map(() => new THREE.Vector3()) }));
    if (!plane || list.length < 3) continue;
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), gumMat);
    jaw[arch].add(mesh); gums.push({ plane, list, mesh });
  }
  // HTML overlay labels for IPR and tooth numbers
  const overlay = [];
  for (const ipr of model.iprs) {
    const el = document.createElement('div'); el.className = 'ipr-label'; el.textContent = (ipr.amount / 10).toFixed(1);
    el.title = `${(ipr.amount / 10).toFixed(1)} mm IPR at aligner ${ipr.stage}`;
    document.body.appendChild(el); overlay.push({ el, kind: 'ipr', ipr });
  }
  for (const t of Object.values(teeth)) {
    const el = document.createElement('div'); el.className = 'tooth-label'; el.textContent = t.number;
    document.body.appendChild(el); overlay.push({ el, kind: 'num', t });
  }
  return { model, root, jaw, teeth, attachments, ramps, gums, overlay, N: model.stages, center: new THREE.Vector3(), radius: 1 };
}

function disposePlan(p) {
  scene.remove(p.root);
  p.root.traverse(o => o.geometry?.dispose());
  for (const o of p.overlay) o.el.remove();
}

const _q = new THREE.Vector3(), _b = new THREE.Vector3();
function updateGums(s) {
  for (const g of P.gums) {
    for (const e of g.list) {
      const n = e.frames.length; let i0 = 0;
      while (i0 < n - 1 && e.frames[i0 + 1] <= s) i0++;
      const i1 = Math.min(i0 + 1, n - 1), f = i1 === i0 ? 0 : THREE.MathUtils.clamp((s - e.frames[i0]) / (e.frames[i1] - e.frames[i0]), 0, 1);
      const pose = poseAt(e.t.motion, s); _b.fromArray(e.t.basis);
      for (let k = 0; k < 10; k++) {  // metres, tooth frame -> jaw frame
        e.lat[k].fromArray(e.v, (k * n + i0) * 3).lerp(_q.fromArray(e.v, (k * n + i1) * 3), f)
          .sub(_b).applyQuaternion(pose.q).add(_b).add(pose.p);
      }
    }
    const out = buildGum(g.plane, g.list), geo = g.mesh.geometry;
    for (let i = 0; i < out.position.length; i++) out.position[i] *= MM;
    if (geo.attributes.position?.count === out.position.length / 3) { geo.attributes.position.array.set(out.position); geo.attributes.position.needsUpdate = true; }
    else {  // the builder reuses its arrays, so the geometry keeps its own copy of the positions
      geo.setAttribute('position', new THREE.BufferAttribute(out.position.slice(), 3));
      geo.setAttribute('color', new THREE.BufferAttribute(out.color, 3));
      geo.setIndex(new THREE.BufferAttribute(out.index, 1));
    }
    geo.computeVertexNormals(); geo.computeBoundingSphere();
  }
}

function setStage(s) {
  if (!P) return;
  stage = s;
  for (const arch of ['upper', 'lower']) {
    const jm = P.model.jaw?.[arch] || {};
    P.jaw[arch].matrix.copy(pivotMatrix(poseAt(jm.motion, s), jm.basis || [0, 0, 0])).multiply(plainMatrix(poseAt(jm.articulator, s)));
  }
  for (const t of Object.values(P.teeth)) t.grp.matrix.copy(pivotMatrix(poseAt(t.motion, s), t.basis));
  for (const m of P.attachments) { const [a, b] = m.userData.vis || [-1e9, 1e9]; m.visible = state.attachments && s >= a && s < b; m.matrix.copy(plainMatrix(poseAt(m.userData.motion, s))); }
  for (const r of P.ramps) {
    const [a, b] = r.visibility || [-1e9, 1e9];
    r.grp.visible = state.ramps && s >= a && s < b;
    r.grp.matrix.copy(plainMatrix(poseAt(r.motion, s)));
    let pick = r.frames[0]?.[0];
    for (const [k] of r.frames) if (k <= s) pick = k;
    for (const [k, m] of r.frames) m.visible = k === pick;
  }
  updateGums(s);
  $('stagenum').textContent = Math.round(s);
}

const tmp = new THREE.Vector3(), tmp2 = new THREE.Vector3();
const worldCenter = (t, out) => out.copy(t.center).applyMatrix4(t.grp.matrixWorld);
function updateOverlay() {
  if (!P) return;
  scene.updateMatrixWorld();
  const rect = renderer.domElement.getBoundingClientRect();
  const project = (p, el) => {
    p.project(camera);
    const ok = p.z < 1 && Math.abs(p.x) < 1.05 && Math.abs(p.y) < 1.05;
    el.style.display = ok ? '' : 'none';
    if (ok) { el.style.left = `${rect.left + (p.x + 1) / 2 * rect.width}px`; el.style.top = `${rect.top + (1 - p.y) / 2 * rect.height}px`; }
  };
  for (const o of P.overlay) {
    if (o.kind === 'ipr') {
      const a = P.teeth[o.ipr.upperTooth], b = P.teeth[o.ipr.lowerTooth];
      const show = state.ipr && a && b && Math.round(stage) >= o.ipr.stage && P.jaw[a.arch].visible;
      if (!show) { o.el.style.display = 'none'; continue; }
      worldCenter(a, tmp).add(worldCenter(b, tmp2)).multiplyScalar(0.5);
      project(tmp, o.el);
    } else {
      if (!state.numbers || !P.jaw[o.t.arch].visible) { o.el.style.display = 'none'; continue; }
      project(worldCenter(o.t, tmp), o.el);
    }
  }
}

// ---------- camera ----------
function view(name) {
  const dirs = { front: [0, 1, 0.05], left: [-1, 0.45, 0.05], right: [1, 0.45, 0.05],
    upperOcc: [0, 0.12, -1], lowerOcc: [0, 0.12, 1] };
  // fit the model whether the window is wide or tall (phones)
  const d = P.radius * 1.55 * Math.max(1, 1.15 / camera.aspect);
  camera.position.copy(P.center).add(new THREE.Vector3(...dirs[name]).normalize().multiplyScalar(d));
  camera.up.set(0, 0, 1);
  if (name === 'upperOcc' || name === 'lowerOcc') camera.up.set(0, 1, 0);
  controls.target.copy(P.center); controls.update();
  document.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === name));
}
function setJaw(which) {
  state.jaw = which;
  P.jaw.upper.visible = which !== 'lower'; P.jaw.lower.visible = which !== 'upper';
  document.querySelectorAll('[data-jaw]').forEach(b => b.classList.toggle('on', b.dataset.jaw === which));
  // like the app: single-jaw buttons show the occlusal (biting-surface) view
  if (which === 'upper') view('upperOcc'); else if (which === 'lower') view('lowerOcc'); else view('front');
}
const zoom = f => { camera.position.sub(controls.target).multiplyScalar(f).add(controls.target); controls.update(); };

// ---------- plans ----------
const status = $('status'), picker = $('plan');
let plans = [];
const planLabel = p => `${p.label} · ${p.stages} aligners`;
const loadModel = id => provider.load(id);
async function showPlan(id) {
  setPlaying(false);
  status.style.display = ''; status.textContent = 'Loading model…';
  let model;
  try { model = await loadModel(id); if (!model) throw new Error('missing'); }
  catch (e) { status.textContent = `Could not load plan ${id}.`; throw e; }
  if (P) disposePlan(P);
  P = buildPlan(model);
  status.style.display = 'none';
  picker.value = id;
  slider.max = P.N; slider.value = 0; $('stagemax').textContent = P.N;
  const iprStages = new Set(model.iprs.map(i => i.stage));
  ticks.replaceChildren();
  for (let s = 0; s <= P.N; s++) { const i = document.createElement('i'); if (iprStages.has(s)) { i.className = 'ipr'; i.title = `IPR at aligner ${s}`; } ticks.appendChild(i); }
  setStage(0); scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(P.root);
  box.getCenter(P.center); P.radius = box.getSize(new THREE.Vector3()).length();
  setJaw(state.jaw);
  try { history.replaceState(null, '', `#${encodeURIComponent(id)}`); } catch { /* not allowed in some file viewers */ }
}

// ---------- controls ----------
document.querySelectorAll('[data-jaw]').forEach(b => b.onclick = () => P && setJaw(b.dataset.jaw));
document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => { if (!P) return; if (state.jaw !== 'both') setJaw('both'); view(b.dataset.view); });
document.querySelectorAll('[data-feature]').forEach(b => b.onclick = () => {
  const f = b.dataset.feature; state[f] = !state[f]; b.classList.toggle('on', state[f]); setStage(stage);
});
$('zin').onclick = () => zoom(0.8);
$('zout').onclick = () => zoom(1.25);
$('zfit').onclick = () => P && setJaw(state.jaw);
$('theme').onclick = () => {
  const dark = document.body.classList.toggle('dark');
  $('theme').classList.toggle('on', dark);
  scene.background = new THREE.Color(dark ? 0x171717 : 0xf7f8fc);
};
picker.onchange = () => showPlan(picker.value);

let playing = false, last = 0;
const playIcon = $('playicon');
function setPlaying(p) { playing = p; playIcon.innerHTML = p ? '<path d="M4 2h3v12H4zM9 2h3v12H9z"/>' : '<path d="M4 2l10 6-10 6z"/>'; }
$('play').onclick = () => { if (!P) return; if (!playing && +slider.value >= P.N) slider.value = 0; setPlaying(!playing); };
slider.oninput = () => { setPlaying(false); setStage(+slider.value); };
slider.onchange = () => { slider.value = Math.round(+slider.value); setStage(+slider.value); };
addEventListener('keydown', e => {
  if (!P || e.target === picker) return;
  if (e.key === 'ArrowRight') { slider.value = Math.min(P.N, Math.round(stage) + 1); setStage(+slider.value); }
  if (e.key === 'ArrowLeft') { slider.value = Math.max(0, Math.round(stage) - 1); setStage(+slider.value); }
  if (e.key === ' ') { e.preventDefault(); $('play').click(); }
});

renderer.setAnimationLoop(ts => {
  const dt = last ? Math.min((ts - last) / 1000, 0.1) : 0; last = ts;
  if (P && playing) { let s = +slider.value + dt * 2.5; if (s >= P.N) { s = P.N; setPlaying(false); } slider.value = s; setStage(s); }
  controls.update(); renderer.render(scene, camera); updateOverlay();
});

// refresh the picker; show the wanted plan, else the newest; with none, wait for an import
async function refreshPlans(want) {
  plans = await provider.list();
  picker.replaceChildren(...plans.map(p => new Option(planLabel(p), p.id)));
  picker.hidden = plans.length < 2 && !provider.importFile;
  for (const id of ['export', 'exporthtml', 'remove']) if ($(id)) $(id).disabled = !plans.length;
  if (!plans.length) {
    if (P) { disposePlan(P); P = null; }
    status.style.display = ''; status.textContent = provider.emptyText || 'No plans found — run tools/convert.py and serve this folder over http (see README).';
    return;
  }
  await showPlan(plans.some(p => p.id === want) ? want : plans.at(-1).id);
}

// import / export / delete, when the provider stores plans itself
if (provider.importFile) {
  $('manage').hidden = false;
  const file = $('file');
  $('import').onclick = () => file.click();
  file.onchange = async () => {
    let last;
    for (const f of file.files) {
      try { last = await provider.importFile(f); }
      catch (e) { alertBox(`${f.name}: ${e.message || e}`); }
    }
    file.value = '';
    if (last) await refreshPlans(last);
  };
  $('export').onclick = () => P && provider.exportPlan(picker.value);
  $('exporthtml').hidden = !provider.exportHTML;
  $('exporthtml').onclick = () => P && provider.exportHTML(picker.value);
  $('remove').onclick = async () => {
    const p = plans.find(x => x.id === picker.value); if (!p) return;
    if ($('remove').dataset.armed !== p.id) {       // second click confirms
      $('remove').dataset.armed = p.id; $('remove').textContent = 'Really delete?';
      setTimeout(() => { $('remove').dataset.armed = ''; $('remove').textContent = 'Delete'; }, 4000);
      return;
    }
    $('remove').dataset.armed = ''; $('remove').textContent = 'Delete';
    await provider.remove(p.id); await refreshPlans();
  };
  provider.onChange?.(id => refreshPlans(id));
}
function alertBox(text) { status.style.display = ''; status.textContent = text; setTimeout(() => { if (P) status.style.display = 'none'; }, 5000); }

try { await refreshPlans(decodeURIComponent(location.hash.slice(1)) || provider.initial); }
catch (e) { status.style.display = ''; status.textContent = 'Could not load plans (see README).'; throw e; }

// deep link: ?view=front|left|right|upper|lower&stage=<number>&zoom=<factor> (fractional stages allowed)
if (P) {
  const q = new URLSearchParams(location.search), v = q.get('view'), s = parseFloat(q.get('stage'));
  if (Number.isFinite(s)) { slider.value = THREE.MathUtils.clamp(s, 0, P.N); setStage(+slider.value); }
  if (v === 'upper' || v === 'lower') setJaw(v);
  else if (v === 'front' || v === 'left' || v === 'right') { setJaw('both'); view(v); }
  const z = parseFloat(q.get('zoom'));
  if (z > 0) zoom(1 / z);
}
