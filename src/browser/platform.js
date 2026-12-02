'use strict';
/* global GM_getValue, GM_setValue, GM_deleteValue, GM_xmlhttpRequest, GM_download, GM_info, unsafeWindow */
// Browser platform shared by the three sites: script storage, transport (same-origin fetch and
// GM_xmlhttpRequest), and the three places files can go (folder API, receiver script, download manager).

const { fmtBytes } = require('../util');
const L = require('../layout');

const RECEIVER_SCRIPT = 'src/boku_sync_receiver.py';
const DOWNLOADS_FOLDER = 'boku-sync';
const COMMON_DEFAULTS = { receiverUrl: 'http://127.0.0.1:8765', receiverToken: '' };

const W = (typeof unsafeWindow !== 'undefined' && unsafeWindow) || window;

/* ---------------------------------------------------------------- storage */
// One userscript serves three sites, so every site keeps its values under its own prefix ("moodle:manifest").
function makeStore(ns) {
  const key = (k) => `${ns}:${k}`;
  return {
    get(k, d) { const v = GM_getValue(key(k)); return v === undefined || v === null ? d : v; },
    set(k, v) { GM_setValue(key(k), v); },
    del(k) { GM_deleteValue(key(k)); },
  };
}
// What is the same on every site: where the receiver listens ("config") and the course folders ("courses").
const commonStore = makeStore('common');
const loadCommon = () => Object.assign({}, COMMON_DEFAULTS, commonStore.get('config', null) || {});
const saveCommon = (common) => commonStore.set('config', common);

/* ---------------------------------------------------------------- transport */
const headersToObj = (h) => {
  const o = {}; if (!h) return o;
  if (typeof h.forEach === 'function') { h.forEach((v, k) => { o[String(k).toLowerCase()] = v; }); return o; }
  String(h).split(/\r?\n/).forEach((line) => { const i = line.indexOf(':'); if (i > 0) o[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim(); });
  return o;
};
function gmRequest(url, opts = {}) {
  return new Promise((resolve, reject) => {
    GM_xmlhttpRequest({
      method: opts.method || 'GET', url, headers: opts.headers || undefined, data: opts.body, responseType: opts.responseType || 'text',
      timeout: opts.timeout || 180000, anonymous: !!opts.anonymous,
      onload: (r) => resolve({ status: r.status, url: r.finalUrl || url, headers: headersToObj(r.responseHeaders), text: opts.responseType === 'blob' ? null : r.responseText, data: r.response }),
      onerror: (r) => reject(new Error(`network error${r && r.error ? `: ${r.error}` : ''}`)),
      ontimeout: () => reject(new Error('timeout')),
      onprogress: opts.onProgress ? (p) => opts.onProgress(p.loaded, p.total) : undefined,
    });
  });
}
async function nativeFetch(url, opts = {}) {
  return fetch(url, { method: opts.method || 'GET', headers: opts.headers || undefined, body: opts.body, credentials: 'same-origin', redirect: 'follow', cache: 'no-store', referrer: opts.referer || undefined });
}
async function readBody(res, onProgress, total, maxBytes) {
  if (!res.body || !onProgress) return res.blob();
  const reader = res.body.getReader(); const chunks = []; let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    chunks.push(value); loaded += value.byteLength;
    if (maxBytes && loaded > maxBytes) { reader.cancel(); throw new Error(`file larger than ${fmtBytes(maxBytes)}`); }
    onProgress(loaded, total);
  }
  return new Blob(chunks, { type: res.headers.get('content-type') || 'application/octet-stream' });
}
// The `env` the cores talk to. Requests marked `external` leave the site's origin and go through the userscript manager.
function makeEnv(store, extra = {}) {
  return Object.assign({
    async fetchText(url, opts = {}) {
      if (opts.external) return gmRequest(url, opts);
      const res = await nativeFetch(url, opts);
      return { status: res.status, url: res.url, headers: headersToObj(res.headers), text: await res.text() };
    },
    async fetchHead(url, opts = {}) {
      if (opts.external) return gmRequest(url, { ...opts, method: 'HEAD' });
      const res = await nativeFetch(url, { ...opts, method: 'HEAD' });
      return { status: res.status, url: res.url, headers: headersToObj(res.headers) };
    },
    async fetchBinary(url, opts = {}) {
      if (opts.external) { const r = await gmRequest(url, { ...opts, responseType: 'blob' }); return { status: r.status, url: r.url, headers: r.headers, data: r.data }; }
      const res = await nativeFetch(url, opts);
      const len = Number(res.headers.get('content-length') || 0);
      if (opts.maxBytes && len > opts.maxBytes) { try { await res.body.cancel(); } catch (e) { /* ignore */ } throw new Error(`file larger than ${fmtBytes(opts.maxBytes)}`); }
      const data = await readBody(res, opts.onProgress, len, opts.maxBytes);
      return { status: res.status, url: res.url, headers: headersToObj(res.headers), data };
    },
    parseHTML: (html) => new DOMParser().parseFromString(html, 'text/html'),
    storage: { get: async (k, d) => store.get(k, d), set: async (k, v) => store.set(k, v) },
    shared: { get: async (k, d) => commonStore.get(k, d), set: async (k, v) => commonStore.set(k, v) },
    sink: null,
  }, extra);
}

/* ---------------------------------------------------------------- IndexedDB (per site origin) */
// "kv" keeps the chosen folder handle, "cache" what a site wants to keep between runs (entries carry a `ts`).
const IDB = {
  open: () => new Promise((res, rej) => {
    const r = indexedDB.open('boku-sync', 1);
    r.onupgradeneeded = () => { const db = r.result; if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv'); if (!db.objectStoreNames.contains('cache')) db.createObjectStore('cache'); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }),
  async get(k, store = 'kv') { const db = await IDB.open(); return new Promise((res, rej) => { const t = db.transaction(store, 'readonly').objectStore(store).get(k); t.onsuccess = () => res(t.result); t.onerror = () => rej(t.error); }); },
  async set(k, v, store = 'kv') { const db = await IDB.open(); return new Promise((res, rej) => { const t = db.transaction(store, 'readwrite'); t.objectStore(store).put(v, k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); },
  async del(k, store = 'kv') { const db = await IDB.open(); return new Promise((res, rej) => { const t = db.transaction(store, 'readwrite'); t.objectStore(store).delete(k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); },
  async prune(store, maxAgeMs) {
    const db = await IDB.open(); const cutoff = Date.now() - maxAgeMs;
    return new Promise((res, rej) => { const t = db.transaction(store, 'readwrite'); const req = t.objectStore(store).openCursor(); req.onsuccess = () => { const c = req.result; if (!c) return; const v = c.value; if (!v || !v.ts || v.ts < cutoff) c.delete(); c.continue(); }; t.oncomplete = () => res(); t.onerror = () => rej(t.error); });
  },
};

/* ---------------------------------------------------------------- sinks */
// All sites write into the one sync root; the cores decide the paths below it (see src/layout.js).
class FsaSink {
  constructor(root) { this.root = root; this.kind = 'fsa'; this.canStat = true; }
  describe() { return `folder "${this.root.name}" (direct write)`; }
  split(p) { const parts = p.split('/').filter(Boolean); return { dirs: parts.slice(0, -1), name: parts[parts.length - 1] }; }
  async dir(dirs, create) { let d = this.root; for (const p of dirs) d = await d.getDirectoryHandle(p, { create }); return d; }
  async stat(p) { try { const { dirs, name } = this.split(p); const d = await this.dir(dirs, false); const f = await (await d.getFileHandle(name)).getFile(); return { size: f.size, mtime: Math.floor(f.lastModified / 1000) }; } catch (e) { return null; } }
  async writeBinary(p, data) {
    const { dirs, name } = this.split(p); const d = await this.dir(dirs, true);
    const fh = await d.getFileHandle(name, { create: true }); const w = await fh.createWritable();
    try { await w.write(data); } catch (e) { try { await w.abort(); } catch (e2) { /* ignore */ } throw e; }
    await w.close();
  }
  async writeText(p, text) { return this.writeBinary(p, new Blob([text], { type: 'text/plain' })); }
  async readText(p) { try { const { dirs, name } = this.split(p); const d = await this.dir(dirs, false); return await (await (await d.getFileHandle(name)).getFile()).text(); } catch (e) { return null; } }
}
class ReceiverSink {
  // root: the folder the receiver writes into (null: unknown); rootless: it has none yet;
  // canChoose: it can open a folder dialog on this computer.
  constructor(url, token) { this.url = url.replace(/\/+$/, ''); this.token = token || ''; this.kind = 'receiver'; this.canStat = true; this.root = null; this.rootless = false; this.canChoose = false; }
  describe() { return `receiver ${this.url}${this.root ? ` → ${this.root}` : ''}`; }
  async call(method, path, body) {
    const r = await gmRequest(`${this.url}${path}`, { method, body, headers: { 'X-Sync-Token': this.token }, timeout: 300000 });
    let j; try { j = JSON.parse(r.text); } catch (e) { throw new Error(`receiver: bad response (HTTP ${r.status})`); }
    if (r.status >= 400 || j.error) throw new Error(`receiver: ${j.error || `HTTP ${r.status}`}`);
    return j;
  }
  q(p) { return encodeURIComponent(p); }
  async ping() { const j = await this.call('GET', '/ping'); this.root = j.root || null; this.rootless = 'root' in j && !j.root; this.canChoose = !!j.canChoose; return j; }
  // The receiver opens the folder dialog of its computer: { picked, ticket } or { cancelled }. applyRoot makes the pick the root.
  async chooseRoot() { return this.call('POST', '/choose-root'); }
  async applyRoot(ticket) { const j = await this.call('POST', `/choose-root?ticket=${this.q(ticket)}`); this.root = j.root || null; this.rootless = !this.root; return j; }
  async stat(p) { const j = await this.call('GET', `/stat?path=${this.q(p)}`); return j.exists ? { size: j.size, mtime: j.mtime } : null; }
  async writeBinary(p, data) { await this.call('PUT', `/file?path=${this.q(p)}`, data); }
  async writeText(p, text) { await this.writeBinary(p, new Blob([text], { type: 'text/plain' })); }
  async readText(p) { const j = await this.call('GET', `/text?path=${this.q(p)}`); return j.exists ? j.text : null; }
  // Moves a folder (or file) inside the sync root; { moved: false } when there was nothing to move.
  async move(from, to) { return this.call('POST', `/move?from=${this.q(from)}&to=${this.q(to)}`); }
}
class GmDownloadSink {
  constructor() { this.kind = 'gmdownload'; this.canStat = false; this.subfolders = GM_info.downloadMode === 'browser'; }
  describe() { return this.subfolders ? `browser downloads folder › ${DOWNLOADS_FOLDER}/… (download API mode)` : 'browser downloads folder (flat file names; enable "download via browser API" in Violentmonkey settings to get subfolders)'; }
  name(p) { return this.subfolders ? `${DOWNLOADS_FOLDER}/${p}` : p.split('/').join(' - '); }
  dl(url, p) { return new Promise((res, rej) => GM_download({ url, name: this.name(p), onload: () => res(), onerror: (e) => rej(new Error(`download failed: ${e && e.error ? e.error : 'unknown'}${e && e.details ? ` (${JSON.stringify(e.details)})` : ''}`)), ontimeout: () => rej(new Error('download timeout')) })); }
  async saveFromUrl(p, url) { return this.dl(url, p); }
  async stat() { return null; }
  async writeBinary(p, data) {
    const blob = data instanceof Blob ? data : new Blob([data]);
    const dataUrl = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(fr.error); fr.readAsDataURL(blob); });
    await this.dl(dataUrl, p);
  }
  // octet-stream, so the browser keeps the given extension (.md/.json) instead of appending .txt
  async writeText(p, text) { return this.writeBinary(p, new Blob([text], { type: 'application/octet-stream' })); }
  async readText() { return null; }
}

// The folder API only exists in secure contexts (https) of Chromium-based browsers.
const hasFsa = typeof window.showDirectoryPicker === 'function' || typeof W.showDirectoryPicker === 'function';
const pickDirectory = () => (typeof window.showDirectoryPicker === 'function' ? window : W).showDirectoryPicker({ mode: 'readwrite', id: 'boku-sync' });
// Asks for the sync root. A folder that by its name lies inside a sync root is only taken after a confirmation. When
// the folder is another one than before, "rootChanged" tells the next run to take the sync state from that folder.
function confirmRoot(name) {
  const inside = L.insideSyncRoot(name);
  if (inside && !window.confirm(`"${name}" looks like ${inside} inside your sync root, not like the sync root itself.\n\nThe sync root is the folder that contains _sync/, _CHANGES.md and the semester folders. Press Cancel and choose that folder.\n\nUse "${name}" as the sync root anyway?`)) {
    throw new Error(`Folder "${name}" not used: it looks like ${inside}. Choose the folder that contains it (the sync root).`);
  }
  return inside;
}
async function chooseFolder() {
  const handle = await pickDirectory();
  const inside = confirmRoot(handle.name);
  let previous = null;
  try { previous = await IDB.get('root'); } catch (e) { /* ignore */ }
  let same = false;
  try { same = !!(previous && await previous.isSameEntry(handle)); } catch (e) { same = false; }
  await IDB.set('root', handle);
  if (inside) await IDB.set('rootConfirmed', handle.name); else await IDB.del('rootConfirmed').catch(() => {});
  if (!same) await IDB.set('rootChanged', true);
  return handle;
}

/* ---------------------------------------------------------------- the receiver's folder */
// Pages without the folder API (plain http like Bokuwiese, Firefox) choose the sync root through the receiver, which
// opens the folder dialog of the computer it runs on.
const makeReceiver = () => { const common = loadCommon(); return new ReceiverSink(common.receiverUrl || COMMON_DEFAULTS.receiverUrl, common.receiverToken); };
// { sink } when the receiver answers, else { url, error: 'token' | 'down', message }
async function probeReceiver() {
  const sink = makeReceiver();
  try { await sink.ping(); return { sink }; } catch (e) { return { url: sink.url, error: /bad token|HTTP 403/.test(e.message) ? 'token' : 'down', message: e.message }; }
}
// → { root, before, changed }; throws when the dialog was cancelled or cannot be opened.
async function chooseReceiverFolder(sink) {
  if (!sink.canChoose) throw new Error(`The receiver at ${sink.url} cannot open a folder dialog (it runs on another computer or finds no dialog program: zenity, kdialog or python3-tk). Set its folder with --root.`);
  const before = sink.root;
  const j = await sink.chooseRoot();
  if (j.cancelled || !j.ticket) throw new Error(`No folder chosen${before ? ` – still saving to ${before}` : ''}.`);
  confirmRoot(String(j.picked).split(/[\\/]/).filter(Boolean).pop() || String(j.picked));
  await sink.applyRoot(j.ticket);
  return { root: sink.root, before, changed: sink.root !== before };
}

// Builds the sink. `gesture` = called from a click (may prompt for the folder or its permission).
// want: 'auto' (folder → receiver → downloads) | 'fsa' | 'receiver' | 'gmdownload'
async function buildSink({ want = 'auto', gesture, log = () => {}, downloadsUsed = false, siteName = 'this site' }) {
  const common = loadCommon();
  if ((want === 'auto' || want === 'fsa') && hasFsa) {
    let handle = null;
    try { handle = await IDB.get('root'); } catch (e) { /* ignore */ }
    if (handle) {
      let perm = await handle.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted' && gesture) perm = await handle.requestPermission({ mode: 'readwrite' });
      if (perm === 'granted') return new FsaSink(handle);
      if (want === 'fsa' || !gesture) return null;
    } else if (want === 'fsa' || (want === 'auto' && gesture)) {
      if (!gesture) return null;
      return new FsaSink(await chooseFolder());
    }
  } else if (want === 'fsa') throw new Error('The folder API is not available on this page (it needs a Chromium-based browser and an https page). Use the receiver script or the downloads folder.');
  if (want === 'auto' || want === 'receiver') {
    const p = await probeReceiver(); const r = p.sink;
    if (r) {
      if (r.rootless) { // started without --root: the folder is picked here, like the folder picker on the https sites
        if (!gesture) { log('info', `The receiver at ${r.url} has no folder yet – press Sync (or "Choose folder…") to pick it.`); return null; }
        log('info', 'Choose the folder to sync into: a folder dialog is open on this computer (it may be behind the browser window).');
        await chooseReceiverFolder(r);
        log('info', `Folder chosen: ${r.root}`);
      }
      return r;
    }
    if (p.error === 'token') throw new Error(`The receiver at ${p.url} is running but rejects the token. Enter the same --token in Settings › Receiver token (it is "${common.receiverToken || ''}" now).`);
    if (want === 'receiver') throw new Error(`Receiver not reachable at ${p.url} (${p.message}). Start ${RECEIVER_SCRIPT} first.`);
    log('debug', `No receiver at ${p.url} (${p.message}) – using the browser downloads folder.`);
  }
  if (want === 'gmdownload' || (want === 'auto' && downloadsUsed)) return new GmDownloadSink();
  if (want === 'auto') {
    // The downloads folder cannot be read back: a run there knows nothing of the files in the sync root and fetches
    // everything as new. So "automatic" only ends up there when you say so (and afterwards without asking).
    if (!gesture) { log('info', `No folder and no receiver available – nothing synced. Start ${RECEIVER_SCRIPT}, or press Sync to use the downloads folder.`); return null; }
    if (window.confirm(`boku-sync (${siteName}): the receiver at ${common.receiverUrl || COMMON_DEFAULTS.receiverUrl} is not running${hasFsa ? '' : ' and this page cannot write into a folder'}.\n\nWithout it the files go into the browser's downloads folder (${DOWNLOADS_FOLDER}/…). Nothing can be read back from there, so files you already have in your sync folder are downloaded again.\n\nPress Cancel and start ${RECEIVER_SCRIPT} to sync into your sync folder.\nPress OK to use the downloads folder.`)) return new GmDownloadSink();
    throw new Error(`Not synced: the receiver is not running. Start ${RECEIVER_SCRIPT} and press Sync again.`);
  }
  return null;
}

module.exports = { W, RECEIVER_SCRIPT, makeStore, loadCommon, saveCommon, gmRequest, makeEnv, IDB, FsaSink, ReceiverSink, GmDownloadSink, hasFsa, chooseFolder, makeReceiver, probeReceiver, chooseReceiverFolder, buildSink };
