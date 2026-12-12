// Entry of the exported single-file viewer: plans are embedded in the page as .wcc packages.
import { parseWCC } from '../viewer/wcc.js';

const json = id => JSON.parse(document.getElementById(id).textContent);
const bytes = id => Uint8Array.from(atob(document.getElementById(`wcc-${id}`).textContent.trim()), c => c.charCodeAt(0));
const info = json('plans-data');
globalThis.planProvider = {
  list: async () => info.plans,
  load: async id => parseWCC(bytes(id)).model,
  initial: info.initial,
};
await import('../viewer/app.js');
