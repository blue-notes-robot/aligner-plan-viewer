// Downloads the plan package (the page itself is not allowed to: cross-origin) and stores it.
import { addPlan } from './store.js';

const VIEWER_HOST = /^https:\/\/con-share-tx-plan-prd-eu\.cwa\.arc\.aligntech\.com$/;
const viewerUrl = id => chrome.runtime.getURL('index.html') + (id ? `#${encodeURIComponent(id)}` : '');

// an open viewer tab shows the new plan and comes to the front itself; otherwise open one
async function openViewer(id) {
  const seen = await chrome.runtime.sendMessage({ type: 'plan-saved', id }).catch(() => null);
  if (!seen?.ok) await chrome.tabs.create({ url: viewerUrl(id) });
}

async function savePlan({ viewer, asset, sessid, label }) {
  const origin = new URL(viewer).origin;
  if (!VIEWER_HOST.test(origin) || !/^\/shares\/[\w-]+\/assets\/[\w-]+\/content$/.test(asset) || !/^[\w-]{36}$/.test(sessid)) throw new Error('unexpected plan address');
  const r = await fetch(`${origin}/treatment_plan_video_wcc?url=${encodeURI(asset)}&sessid=${sessid}&gatewayRegion=`);
  if (!r.ok) throw new Error(`download failed (${r.status})`);
  const id = await addPlan(await r.arrayBuffer(), { label });
  return id;
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.type !== 'save-plan' || !sender.tab?.url?.startsWith('https://my.invisalign.co.uk/')) return;
  savePlan(msg).then(async id => { reply({ ok: true, id }); await openViewer(id); }, e => reply({ ok: false, error: String(e.message || e) }));
  return true;   // reply asynchronously
});
chrome.action.onClicked.addListener(() => openViewer());
