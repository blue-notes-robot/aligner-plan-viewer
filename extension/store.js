// Plans live in the extension's own IndexedDB as the original .wcc bytes plus a little metadata,
// so export gives back exactly what was downloaded and nothing leaves the browser.
import { parseWCC } from '../viewer/wcc.js';

const open = () => new Promise((ok, fail) => {
  const r = indexedDB.open('treatment-plans', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('plans', { keyPath: 'id' }); r.result.createObjectStore('kv'); };
  r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error);
});
const run = async (store, mode, fn) => {
  const db = await open();
  try { return await new Promise((ok, fail) => { const q = fn(db.transaction(store, mode).objectStore(store)); q.onsuccess = () => ok(q.result); q.onerror = () => fail(q.error); }); }
  finally { db.close(); }
};
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

export async function listPlans() {
  const all = await run('plans', 'readonly', s => s.getAll());
  return all.map(({ bytes, ...meta }) => meta).sort((a, b) => (a.date + a.added).localeCompare(b.date + b.added));
}
export async function addPlan(bytes, info = {}) {
  const u8 = new Uint8Array(bytes);
  const { date, stages } = parseWCC(u8);                       // also proves the file is a usable package
  const id = `${date || 'plan'}-${hex(await crypto.subtle.digest('SHA-256', u8)).slice(0, 8)}`;   // same file -> same plan
  const d = date ? new Date(`${date}T00:00:00`) : null;
  const label = info.label || (d ? `Plan ${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}` : 'Plan');
  await run('plans', 'readwrite', s => s.put({ id, label, date: date || '', stages, added: new Date().toISOString(), bytes: u8.buffer }));
  return id;
}
export const planBytes = async id => (await run('plans', 'readonly', s => s.get(id)))?.bytes;
export const loadModel = async id => { const b = await planBytes(id); return b ? parseWCC(new Uint8Array(b)).model : null; };
export const removePlan = id => run('plans', 'readwrite', s => s.delete(id));
