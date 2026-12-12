// Entry of the extension's viewer page: plans come from the extension's storage.
import { listPlans, loadModel, addPlan, planBytes, removePlan } from './store.js';

function download(parts, type, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(parts, { type })); a.download = name;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
function base64(buf) {
  const u8 = new Uint8Array(buf); let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
// "</" would end a script element early; "<\/" means the same inside JS strings and JSON
const script = (attrs, body) => `<script ${attrs}>${body.replaceAll('</', '<\\/')}</script>`;

// One self-contained html file: viewer + every stored plan (as its .wcc package)
async function buildHTML(current) {
  const [template, app] = await Promise.all(['standalone.html', 'standalone-app.js'].map(async f => (await fetch(f)).text()));
  const plans = await listPlans();
  const blocks = [script('type="application/json" id="plans-data"', JSON.stringify({ plans, initial: current }))];
  for (const p of plans) blocks.push(`<script type="application/octet-stream" id="wcc-${p.id}">${base64(await planBytes(p.id))}</script>`);
  blocks.push(script('type="module"', app));
  return template.replace('<!--DATA-->', () => blocks.join('\n'));
}

const ext = globalThis.chrome?.runtime?.id ? globalThis.chrome : null;
globalThis.planProvider = {
  list: listPlans,
  load: loadModel,
  emptyText: 'No plans yet. Open your treatment plan on my.invisalign.co.uk and press “Save 3D plan”, or import a .wcc file.',
  importFile: async file => addPlan(await file.arrayBuffer()),
  exportPlan: async id => { const bytes = await planBytes(id); if (bytes) download([bytes], 'application/zip', `treatment-plan-${id}.wcc`); },
  buildHTML,
  exportHTML: async id => download([await buildHTML(id)], 'text/html', 'aligner-plan-viewer.html'),
  remove: removePlan,
  // the background script tells open viewer tabs when it has saved a plan
  onChange: fn => ext?.runtime.onMessage.addListener((m, _sender, reply) => {
    if (m?.type !== 'plan-saved') return;
    reply({ ok: true });
    ext.tabs.getCurrent(tab => tab && ext.tabs.update(tab.id, { active: true }));
    if (m.id) fn(m.id);
  }),
};
await import('../viewer/app.js');
