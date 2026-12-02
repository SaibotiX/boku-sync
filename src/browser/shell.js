'use strict';
/* global GM_registerMenuCommand */
// The floating panel and the sync run that every site shares. A site (src/sites/<id>/ui.js) describes what is
// different – its buttons, its settings, how to start a sync – and gets everything else from here:
// configuration, the log, the progress bar, "where to save", folder permission handling, automatic sync.

const { VERSION, fmtDate } = require('../util');
const L = require('../layout');
const P = require('./platform');

const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const CSS = `
  :host { all: initial; }
  * { box-sizing: border-box; font-family: system-ui, sans-serif; font-size: 13px; color: #1e293b; }
  .btn { position: absolute; right: 0; bottom: 0; background: var(--accent); color: #fff; border: 0; border-radius: 999px; padding: 10px 16px; font-weight: 600; cursor: pointer; box-shadow: 0 4px 14px rgba(0,0,0,.25); white-space: nowrap; }
  .btn .badge { background: #f59e0b; color: #1e293b; border-radius: 999px; padding: 0 7px; margin-left: 6px; font-size: 11px; }
  .panel { display: none; position: absolute; right: 0; bottom: 48px; width: 500px; max-width: calc(100vw - 32px); max-height: 85vh; overflow: auto; background: #fff; border: 1px solid #cbd5e1; border-radius: 12px; box-shadow: 0 10px 40px rgba(0,0,0,.3); padding: 12px 14px 14px; }
  .panel.open { display: block; }
  h1 { font-size: 15px; margin: 0 0 6px; display: flex; align-items: center; gap: 8px; }
  h1 small { font-weight: 400; color: #64748b; }
  h1 .x { margin-left: auto; cursor: pointer; border: 0; background: none; font-size: 18px; color: #64748b; }
  h2 { font-size: 13px; margin: 14px 0 6px; text-transform: uppercase; letter-spacing: .04em; color: #475569; }
  .status { color: #475569; margin-bottom: 8px; line-height: 1.4; }
  .row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 6px 0; }
  button.a { background: var(--accent); color: #fff; border: 0; border-radius: 6px; padding: 7px 11px; cursor: pointer; font-weight: 600; }
  button.a.sec { background: #e2e8f0; color: #1e293b; }
  button.a.warn { background: #b91c1c; }
  button.a.mini { padding: 3px 8px; font-weight: 500; font-size: 12px; }
  button.a:disabled { opacity: .5; cursor: default; }
  .bar { height: 6px; background: #e2e8f0; border-radius: 3px; overflow: hidden; margin: 6px 0; }
  .bar i { display: block; height: 100%; width: 0; background: var(--accent); transition: width .2s; }
  .prog { color: #334155; min-height: 1.4em; }
  .log { font-family: ui-monospace, monospace; font-size: 11px; background: #0f172a; color: #e2e8f0; padding: 8px; border-radius: 6px; max-height: 220px; overflow: auto; white-space: pre-wrap; line-height: 1.35; }
  .log .w { color: #fbbf24; } .log .e { color: #f87171; } .log .i { color: #86efac; }
  .changes { max-height: 220px; overflow: auto; border: 1px solid #e2e8f0; border-radius: 6px; padding: 6px 8px; white-space: pre-wrap; font-size: 12px; }
  details { border: 1px solid #e2e8f0; border-radius: 8px; padding: 6px 10px; margin-top: 10px; }
  summary { cursor: pointer; font-weight: 600; }
  label { display: flex; gap: 6px; align-items: center; margin: 4px 0; }
  label span.l { min-width: 150px; color: #334155; }
  input[type=text], input[type=number], input[type=password], select { border: 1px solid #cbd5e1; border-radius: 5px; padding: 4px 6px; font-size: 12px; }
  input[type=text] { width: 100%; }
  input[type=number] { width: 70px; }
  .list { max-height: 280px; overflow: auto; border: 1px solid #e2e8f0; border-radius: 6px; padding: 4px 6px; }
  .list label { gap: 8px; }
  .list input[type=text] { flex: 1; }
  .muted { color: #64748b; font-size: 12px; }
  .ok { color: #15803d; } .bad { color: #b91c1c; }
`;

/*
 * spec = {
 *   id, name, accent, core,            site id ("moodle"), display name ("Moodle"), button colour, the site's core module
 *   normalizeConfig(config, saved)?,   repair nested defaults after loading
 *   buttonsHtml, settingsHtml, css?,   the site's sync buttons (mark them data-run) and its settings sections
 *   fsaLabel?, noFsaInfo?,             wording for the folder mode on this site
 *   progressLabel(p),                  which field of a progress event names the current unit (course, semester …)
 *   importManifest(json)?,             turn the sync state found in the target folder into stored sync state
 * }
 */
function createShell(spec) {
  const store = P.makeStore(spec.id);
  const loadConfig = () => {
    const config = JSON.parse(JSON.stringify(spec.core.DEFAULT_CONFIG));
    const saved = store.get('config', null);
    if (saved && typeof saved === 'object') Object.assign(config, saved);
    if (spec.normalizeConfig) spec.normalizeConfig(config, saved || {});
    return config;
  };
  const config = loadConfig();
  const saveConfig = () => store.set('config', config);
  const common = P.loadCommon();
  const env = P.makeEnv(store);
  const state = { running: false, abort: false, sink: null, probe: null };
  // Does this page save through the receiver (and so choose its folder there)? The downloads folder is only the fallback.
  const usesReceiver = () => config.sink === 'receiver' || ((config.sink || 'auto') === 'auto' && !P.hasFsa);

  /* ---------------------------------------------------------------- panel */
  const host = document.createElement('div');
  host.id = 'boku-sync-host';
  host.style.cssText = 'position:fixed;z-index:2147483000;right:16px;bottom:16px;';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
<style>${CSS.replace(/var\(--accent\)/g, spec.accent)}${spec.css || ''}</style>
<button class="btn" data-action="toggle">boku-sync · ${escapeHtml(spec.name)} <span class="badge" style="display:none"></span></button>
<div class="panel">
  <h1>boku-sync <small>${escapeHtml(spec.name)} · v${VERSION}</small><button class="x" data-action="toggle" title="Close">×</button></h1>
  <div class="status" data-el="status"></div>
  <div class="row">
    ${spec.buttonsHtml}
    <button class="a warn" data-action="stop" disabled>Stop</button>
    <button class="a sec" data-action="folder" style="display:none">Choose folder…</button>
  </div>
  <div class="bar"><i data-el="bar"></i></div>
  <div class="prog" data-el="prog"></div>
  <h2>Last changes</h2>
  <div class="changes" data-el="changes">–</div>
  <h2>Log</h2>
  <div class="log" data-el="log"></div>
  <details data-el="settings">
    <summary>Settings</summary>
    <h2>Where to save</h2>
    <label><span class="l">Mode</span><select data-cfg="sink"><option value="auto">automatic</option><option value="fsa">${escapeHtml(spec.fsaLabel || 'folder on this computer (Chromium browsers)')}</option><option value="receiver">receiver script (${P.RECEIVER_SCRIPT})</option><option value="gmdownload">browser downloads folder</option></select></label>
    <div class="muted" data-el="sinkinfo"></div>
    <label><span class="l">Receiver URL</span><input type="text" data-common="receiverUrl"></label>
    <label><span class="l">Receiver token</span><input type="text" data-common="receiverToken"></label>
    <div class="muted">One folder (or one receiver) holds all three sites: every course gets one folder, with a subfolder each for Moodle, BOKUonline and Bokuwiese. The receiver settings are shared by the three sites.</div>
    ${spec.settingsHtml}
  </details>
</div>`;
  document.documentElement.appendChild(host);
  const $ = (sel) => root.querySelector(sel);
  const el = (name) => root.querySelector(`[data-el="${name}"]`);
  const panel = $('.panel');
  const logEl = el('log');

  function log(level, msg) {
    const line = document.createElement('div');
    line.className = level === 'warn' ? 'w' : level === 'error' ? 'e' : level === 'info' ? 'i' : '';
    line.textContent = `${new Date().toLocaleTimeString()} ${msg}`;
    logEl.appendChild(line);
    while (logEl.childElementCount > 400) logEl.removeChild(logEl.firstChild);
    logEl.scrollTop = logEl.scrollHeight;
    if (level !== 'debug') console.log(`[boku-sync:${spec.id}] ${msg}`);
  }
  function setProgress(p) {
    const total = p.total || 0; const done = p.done || 0;
    el('bar').style.width = total ? `${Math.round((done / total) * 100)}%` : (p.phase === 'done' ? '100%' : '15%');
    el('prog').textContent = p.phase === 'done' ? '' : `${spec.progressLabel(p) || ''} · ${p.phase}${p.detail ? `: ${p.detail}` : ''}${total ? ` (${done}/${total})` : ''}`;
  }
  function setBadge(text) { const b = $('.btn .badge'); b.style.display = text ? '' : 'none'; b.textContent = text || ''; }
  function renderChanges(report) { el('changes').textContent = report ? spec.core.renderChanges(report).replace(/^## /, '') : '–'; }
  function renderSettings() {
    for (const input of root.querySelectorAll('[data-cfg]')) {
      const k = input.getAttribute('data-cfg');
      if (input.type === 'checkbox') input.checked = !!config[k]; else input.value = config[k] == null ? '' : config[k];
    }
    for (const input of root.querySelectorAll('[data-common]')) input.value = common[input.getAttribute('data-common')] || '';
  }
  // The status line: who is logged in (site), where the files go and how the last run went (shared).
  let statusFn = () => '';
  function renderStatus() {
    const manifest = store.get('manifest', null);
    const runs = manifest && manifest.runs ? manifest.runs : [];
    const last = runs.length ? runs[runs.length - 1] : null;
    const probe = usesReceiver() ? state.probe : null;
    let saving;
    if (state.sink) saving = `Saving to: <b>${escapeHtml(state.sink.describe())}</b>`;
    else if (probe && probe.sink) saving = probe.sink.rootless ? 'The receiver is running but has no folder yet – click <b>Choose folder…</b> and pick the folder that holds all your synced sites.' : `Saving to: <b>${escapeHtml(probe.sink.describe())}</b>`;
    else if (probe && probe.error === 'token') saving = `<span class="bad">The receiver at ${escapeHtml(probe.url)} rejects the token</span> – enter its --token under Settings › Receiver token.`;
    else if (probe) saving = `<span class="bad">The receiver is not running</span> – start <b>${P.RECEIVER_SCRIPT}</b>, then pick your folder with <b>Choose folder…</b>${store.get('lastSink', null) === 'gmdownload' && config.sink !== 'receiver' ? ' (until then: browser downloads folder)' : ''}.`;
    else saving = P.hasFsa ? 'No folder chosen yet – click <b>Sync</b> and pick the folder that holds all your synced sites.' : 'Saving via the receiver script (if it runs) or the browser downloads folder.';
    const lastRun = last ? `Last run: ${fmtDate(new Date(last.started))} · ${last.changes} change(s)${last.dates ? ` · ${last.dates} date change(s)` : ''}${last.errors ? ` · <span class="bad">${last.errors} error(s)</span>` : ''}` : 'Not synced yet';
    el('status').innerHTML = statusFn({ manifest, saving, lastRun });
    el('sinkinfo').textContent = P.hasFsa ? 'This page can write into a chosen folder directly (recommended).' : (spec.noFsaInfo || `This browser cannot write into a chosen folder. Run ${P.RECEIVER_SCRIPT} to get exact paths, or use the downloads folder.`);
    $('[data-action="folder"]').style.display = P.hasFsa || usesReceiver() ? '' : 'none';
  }
  // Asks the receiver where it writes, so the panel can say so before the first sync of this page.
  async function probe() {
    if (!usesReceiver() || state.running) return;
    state.probe = await P.probeReceiver();
    renderStatus();
  }

  root.addEventListener('change', (ev) => {
    const input = ev.target.closest('[data-cfg], [data-common]'); if (!input) return;
    const value = input.type === 'checkbox' ? input.checked : (input.type === 'number' ? Number(input.value) : input.value);
    if (input.hasAttribute('data-common')) { common[input.getAttribute('data-common')] = String(value).trim(); P.saveCommon(common); state.sink = null; state.probe = null; probe(); }
    else {
      const k = input.getAttribute('data-cfg');
      config[k] = value;
      if (k === 'sink') { state.sink = null; state.probe = null; probe(); } // build the sink again
      saveConfig();
    }
    renderStatus();
  });

  /* ---------------------------------------------------------------- sinks */
  const buildSink = (gesture) => P.buildSink({ want: config.sink || 'auto', gesture, log, downloadsUsed: store.get('lastSink', null) === 'gmdownload', siteName: spec.name });
  // A fresh install of the script (or a new browser profile) has no sync state, but the target folder may: every
  // run mirrors the state to _sync/<site>.json. Picking it up keeps the next run from reporting everything as new.
  // The sync state belongs to the folder, not to the browser: what _sync/<site>.json holds replaces the stored state
  // when another folder was chosen, when the saving mode changed (e.g. a run into the downloads folder, then the
  // receiver) or when the file is newer than anything this browser did (another browser, a repair). A folder
  // without state starts from nothing in the first two cases.
  // A receiver is one target per folder: choosing another folder there is a move like choosing another folder here.
  const sinkId = (sink) => (sink.kind === 'receiver' ? `receiver ${sink.url}${sink.root ? ` → ${sink.root}` : ''}` : sink.kind);
  const sameSink = (last, sink) => last === sinkId(sink);
  async function adoptManifest() {
    if (!spec.importManifest) return;
    const readable = state.sink.kind !== 'gmdownload'; // the downloads folder cannot be read back
    let rootChanged = false;
    if (state.sink.kind === 'fsa') { try { rootChanged = !!(await P.IDB.get('rootChanged')); } catch (e) { rootChanged = false; } }
    const settled = async () => { if (rootChanged) await P.IDB.del('rootChanged').catch(() => {}); };
    const lastSink = store.get('lastSink', null);
    const moved = rootChanged || (readable && !!lastSink && !sameSink(lastSink, state.sink));
    const current = store.get('manifest', null);
    const currentOk = !!(current && current.layout === L.LAYOUT);
    if (currentOk && !readable) return;
    const read = async (p) => { try { return JSON.parse(await state.sink.readText(p)); } catch (e) { return null; } };
    const found = await read(L.statePath(spec.id));
    if (found && found.layout === L.LAYOUT) {
      if (currentOk && !moved) {
        const lastRun = Array.isArray(current.runs) && current.runs.length ? current.runs[current.runs.length - 1] : null;
        const known = [lastRun && lastRun.finished, store.get('stateStamp', null)].filter(Boolean).sort().pop() || null;
        if (!found.generated || !known || found.generated <= known) return; // the stored state is as new as the folder's
      }
      if (!current && !moved && store.get('noAdopt', false)) return; // "Reset sync state" must not be undone
      const manifest = spec.importManifest(found);
      if (manifest) {
        if (currentOk && Array.isArray(current.runs) && Array.isArray(manifest.runs) && !manifest.runs.length) manifest.runs = current.runs;
        store.set('manifest', manifest); if (found.generated) store.set('stateStamp', found.generated);
        log('info', `Continuing from the sync state found in the target folder (${L.statePath(spec.id)}).`);
      }
      await settled();
      return;
    }
    if (currentOk && !moved) return;
    if (current) { store.del('manifest'); store.del('lastReport'); }
    if (readable) log('warn', `No sync state (${L.statePath(spec.id)}) in ${state.sink.describe()}: everything is downloaded as new. If your files are already somewhere, press Stop and choose the folder (or start the receiver) that holds them.`);
    await settled();
  }

  /* ---------------------------------------------------------------- one sync run */
  // opts: { gesture, dryRun, … } – passed on to spec.precheck(opts) and to
  // spec.sync(opts, { log, progress, shouldAbort }) → { report, changes, errors, extra?, see? }
  async function run(opts = {}) {
    if (state.running) return;
    state.running = true; state.abort = false;
    const runButtons = [...root.querySelectorAll('[data-run]')];
    runButtons.forEach((b) => { b.disabled = true; }); $('[data-action="stop"]').disabled = false;
    panel.classList.add('open');
    try {
      if (spec.precheck) await spec.precheck(opts);
      if (state.sink && state.sink.kind === 'fsa') {
        let perm = await state.sink.root.queryPermission({ mode: 'readwrite' });
        if (perm !== 'granted' && opts.gesture) perm = await state.sink.root.requestPermission({ mode: 'readwrite' });
        if (perm !== 'granted') state.sink = null;
      }
      if (state.sink && state.sink.kind === 'receiver') state.sink = null; // ask again: its folder may have been changed from another tab
      if (!state.sink) state.sink = await buildSink(!!opts.gesture);
      if (!state.sink) throw new Error(P.hasFsa ? 'No folder chosen. Click "Choose folder…" and select your target folder.' : `No saving method available. Start ${P.RECEIVER_SCRIPT} or choose the downloads folder in the settings.`);
      if (state.sink.kind === 'fsa') { // a folder that looks like one inside a sync root, e.g. the semester folder instead of the sync root
        const name = state.sink.root.name; const inside = L.insideSyncRoot(name);
        if (inside && (await P.IDB.get('rootConfirmed').catch(() => null)) !== name) { state.sink = null; throw new Error(`The chosen folder "${name}" looks like ${inside} inside your sync root, not like the sync root itself. Click "Choose folder…" and select the folder that contains _sync/ and _CHANGES.md.`); }
      }
      env.sink = state.sink;
      renderStatus();
      if (!opts.dryRun) await adoptManifest();
      const t0 = Date.now();
      const r = await spec.sync(opts, { log, progress: setProgress, shouldAbort: () => state.abort });
      if (!opts.dryRun) store.set('lastSink', sinkId(state.sink));
      const extra = r.extra ? `, ${r.extra}` : '';
      log(r.errors ? 'warn' : 'info', `Finished in ${((Date.now() - t0) / 1000).toFixed(0)}s: ${r.changes} change(s)${extra}, ${r.errors} error(s).${opts.dryRun ? ' (dry run)' : ` ${r.see || `See ${L.CHANGES_FILE} in the target folder.`}`}`);
      renderChanges(r.report);
      const news = r.badge == null ? r.changes : r.badge;
      setBadge(news ? `${news} new` : '');
      setProgress({ phase: 'done' });
    } catch (e) {
      log('error', e.message);
      setProgress({ phase: 'done' });
    } finally {
      state.running = false;
      runButtons.forEach((b) => { b.disabled = false; }); $('[data-action="stop"]').disabled = true;
      renderStatus();
    }
  }

  /* ---------------------------------------------------------------- actions */
  let onOpen = () => {};
  const actions = {
    toggle: () => { panel.classList.toggle('open'); if (panel.classList.contains('open')) { probe(); onOpen(); } },
    stop: () => { state.abort = true; log('warn', 'Stopping after the current downloads…'); },
    folder: async () => {
      if (state.running) throw new Error('A sync is running – stop it before choosing another folder.');
      if (!usesReceiver()) { const h = await P.chooseFolder(); state.sink = new P.FsaSink(h); env.sink = state.sink; log('info', `Folder chosen: ${h.name}`); renderStatus(); return; }
      // No folder API on this page (or the receiver is the chosen mode): the receiver shows the folder dialog.
      const p = await P.probeReceiver(); state.probe = p; renderStatus();
      if (p.error === 'token') throw new Error(`The receiver at ${p.url} rejects the token. Enter its --token under Settings › Receiver token, then choose the folder.`);
      if (!p.sink) throw new Error(`The receiver is not running at ${p.url}. Start it (python3 ${P.RECEIVER_SCRIPT}, or once: sh scripts/install-receiver-service.sh), then click "Choose folder…" again.`);
      log('info', 'A folder dialog is open on this computer (it may be behind the browser window)…');
      const c = await P.chooseReceiverFolder(p.sink);
      state.sink = p.sink; env.sink = state.sink;
      log('info', c.changed ? `Folder chosen: ${c.root}. The next sync continues from the sync state in that folder.` : `Folder unchanged: ${c.root}`);
      renderStatus();
    },
  };
  root.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-action]'); if (!btn) return;
    const fn = actions[btn.getAttribute('data-action')]; if (!fn) return;
    try { await fn(btn); } catch (e) { log('error', e.message); }
  });
  function resetState(question) {
    if (!confirm(question)) return;
    store.del('manifest'); store.del('lastReport'); store.set('noAdopt', true); // "forget" must not be undone by the state file in the folder
    renderStatus(); renderChanges(null); log('info', 'Sync state reset.');
  }

  // Runs a sync by itself when the page is one of the site's entry pages and the last run is old enough.
  // { applies(): bool, wait?: ms, ready?(): bool, hint }
  async function autoSync({ applies, wait = 0, ready = () => true, hint }) {
    if (!config.autoSync || !applies()) return;
    const manifest = store.get('manifest', null);
    const last = manifest && manifest.runs && manifest.runs.length ? Date.parse(manifest.runs[manifest.runs.length - 1].started) : 0;
    if (Date.now() - last < (config.autoSyncHours || 12) * 3600000) return;
    if (wait) await new Promise((res) => setTimeout(res, wait));
    if (!ready()) return;
    try {
      state.sink = await buildSink(false);
      if (!state.sink) { setBadge('sync due'); log('info', `Automatic sync is due – ${hint}`); return; }
      log('info', 'Automatic sync starting…');
      await run({ gesture: false });
    } catch (e) { log('warn', `Automatic sync skipped: ${e.message}`); }
  }

  function start() {
    renderSettings(); renderStatus(); renderChanges(store.get('lastReport', null));
    if (typeof GM_registerMenuCommand === 'function') GM_registerMenuCommand(`boku-sync (${spec.name}): open panel`, () => panel.classList.add('open'));
  }

  return {
    store, config, saveConfig, env, state, root, $, el, panel, log, escapeHtml, actions, hasFsa: P.hasFsa,
    setStatus: (fn) => { statusFn = fn; }, setOnOpen: (fn) => { onOpen = fn; },
    renderStatus, renderChanges, run, resetState, autoSync, start,
  };
}

module.exports = { createShell, escapeHtml };
