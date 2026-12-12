// Runs on my.invisalign.co.uk: adds a "Save 3D plan" button. It asks the site (as the logged-in
// user, the same way the site's own page does) which plan is shared and for a viewer session, then
// hands the download to the extension. Nothing is sent anywhere else.
(() => {
  if (window.top !== window || document.getElementById('tp3d-save')) return;
  const DEFAULT_VIEWER = 'https://con-share-tx-plan-prd-eu.cwa.arc.aligntech.com/';
  const btn = document.createElement('button');
  btn.id = 'tp3d-save'; btn.textContent = 'Save 3D plan';
  btn.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;padding:10px 14px;border:0;border-radius:10px;' +
    'background:#1f8fd6;color:#fff;font:600 14px/1 system-ui,sans-serif;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.25)';
  const say = (text, ms) => { btn.textContent = text; if (ms) setTimeout(() => { btn.textContent = 'Save 3D plan'; btn.disabled = false; }, ms); };

  btn.onclick = async () => {
    // after the extension is reloaded or updated, a page that was already open loses its link to it
    if (!globalThis.chrome?.runtime?.id) { say('Extension was updated: reload this page, then try again', 8000); return; }
    btn.disabled = true; say('Looking for your plan…');
    try {
      const res = await fetch('/get_all_treatment_plans', { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? 'please log in first' : `plan list failed (${res.status})`);
      const data = (await res.json()).data;
      const plans = (Array.isArray(data) ? data : [data]).map(p => p?.attributes).filter(a => a?.asset_wcc_content && a.asset_wcc_content !== 'None');
      if (!plans.length) throw new Error('no 3D plan is shared with this account');
      let saved = 0;
      for (const a of plans) {
        say(`Saving plan ${saved + 1} of ${plans.length}…`);
        const viewer = a.cc_external_view && a.cc_external_view !== 'None' ? a.cc_external_view : DEFAULT_VIEWER;
        const sessid = crypto.randomUUID();
        const reg = await fetch('/registerClinkcheckToken?url=' + encodeURIComponent(viewer), { headers: { sessid } });
        if (!reg.ok) throw new Error(`could not start a viewer session (${reg.status})`);
        const out = await chrome.runtime.sendMessage({ type: 'save-plan', viewer, asset: a.asset_wcc_content, sessid });
        if (!out?.ok) throw new Error(out?.error || 'the extension did not answer');
        saved++;
      }
      say('Saved ✓', 3000);
    } catch (e) { say(`Could not save: ${e.message || e}`, 6000); }
  };
  document.body.appendChild(btn);
})();
