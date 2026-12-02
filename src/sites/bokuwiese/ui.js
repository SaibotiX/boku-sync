'use strict';
// Bokuwiese in the browser: page detection, the catalog/forum settings and the sync buttons.

const Core = require('./core');
const { createShell } = require('../../browser/shell');
const { RECEIVER_SCRIPT } = require('../../browser/platform');

function detect() {
  if (!/bokuwiese\.at$/i.test(location.hostname)) return false;
  return !!document.querySelector('.menu-wrapper-left a[href*="katalogliste"], form[name="userlogout"], a.logo[href*="bokuwiese"]') || /Bokuwiese/i.test(document.title);
}

const BUTTONS = `
    <button class="a" data-action="sync" data-run>Sync selected catalogs</button>
    <button class="a sec" data-action="syncthis" data-run style="display:none"></button>
    <button class="a sec" data-action="synccourse" data-run style="display:none">Sync this course</button>`;

const SETTINGS = `
    <h2>Catalogs (study programmes)</h2>
    <div class="row"><button class="a sec" data-action="loadcatalogs">Load catalogs</button><span class="muted">Tick the catalogs to mirror. Courses whose title matches one of your BOKUonline / Moodle courses go into that course's folder, the rest below "Bokuwiese (other courses)". "Courses…" lets you restrict a catalog to single courses (none ticked = all).</span></div>
    <div class="list" data-el="catalogs">–</div>
    <label><input type="checkbox" data-cfg="skipOldSections"> skip sections called "Alte LVs"</label>
    <h2>What to download</h2>
    <label><input type="checkbox" data-cfg="downloadPdf"> exam-question PDF of each course (Prüfungsfragen)</label>
    <label><input type="checkbox" data-cfg="downloadStudyAids"> uploaded files of each course (Lernhilfen)</label>
    <label><span class="l">Upload file names</span><select data-cfg="studyAidNaming"><option value="date">upload date + name (2026-01-31 Notes.pdf)</option><option value="plain">name only (Notes.pdf)</option></select></label>
    <label><span class="l">PDF file name</span><input type="text" data-cfg="pdfName" style="width:200px"><span class="muted">.pdf</span></label>
    <label><input type="checkbox" data-cfg="quickCheck"> quick check: skip a course's upload list when its count is unchanged</label>
    <label><input type="checkbox" data-cfg="redownloadMissing"> re-download files that were deleted locally</label>
    <label><span class="l">Max file size (MB)</span><input type="number" data-cfg="maxFileMB" min="1"></label>
    <label><span class="l">Parallel requests</span><input type="number" data-cfg="concurrency" min="1" max="6"></label>
    <h2>Forums (optional)</h2>
    <label><span class="l">Capture threads</span><select data-cfg="forums"><option value="none">no</option><option value="selected">from the ticked forums</option></select><span class="l" style="min-width:auto">newest topics per sub-forum</span><input type="number" data-cfg="forumMaxTopics" min="1"></label>
    <div class="list" data-el="forums">–</div>
    <label><span class="l">Skip sub-forums</span><input type="text" data-cfg="forumIgnore" placeholder="comma-separated names"></label>
    <div class="muted">Threads are saved as Markdown (all posts) under Bokuwiese (other courses)/&lt;Forum&gt;/_Forum/&lt;Sub-forum&gt;/. The public forums carry a lot of spam, which is why this is off by default.</div>
    <h2>Automatic sync</h2>
    <label><input type="checkbox" data-cfg="autoSync"> sync automatically when the start page is opened, at most every <input type="number" data-cfg="autoSyncHours" min="1"> hours</label>
    <div class="muted">Needs a saving mode that works without a click: the receiver script or the downloads folder.</div>
    <h2>Maintenance</h2>
    <div class="row"><button class="a sec" data-action="restore" data-run>Re-download missing files once</button><button class="a sec" data-action="dryrun" data-run>Dry run (plan only)</button><button class="a warn" data-action="reset">Reset sync state</button></div>
    <div class="muted">Reset forgets which files were downloaded. Existing uploads are adopted, PDFs are generated again.</div>`;

const CSS = `
  details.courses { margin: 2px 0 6px 24px; padding: 4px 8px; background: #f8fafc; }
  details.courses summary { font-weight: 500; font-size: 12px; color: #475569; }
  .coursesec { font-weight: 600; margin: 6px 0 2px; color: #334155; }
  .courserow { display: flex; gap: 6px; align-items: center; margin: 1px 0; font-size: 12px; }
  .courserow .n { color: #64748b; margin-left: auto; white-space: nowrap; }
`;

function start() {
  const loggedIn = Core.isLoggedInDoc(document);
  const userName = Core.userNameOf(document);
  const pageR = /katalogliste/.test(location.href) ? Core.param(location.href, 'r') : null;
  const pageCourse = /katalogliste/.test(location.href) ? (Core.param(location.href, 'lv') || Core.param(location.href, 'lvd')) : null;
  const totals = (report) => ({
    changes: report.catalogs.reduce((a, c) => a + c.new.length + c.updated.length + c.restored.length, 0),
    errors: report.errors.length + report.catalogs.reduce((a, c) => a + c.errors.length, 0),
  });

  const sh = createShell({
    id: 'bokuwiese', name: 'Bokuwiese', accent: '#4d7c0f', core: Core,
    buttonsHtml: BUTTONS, settingsHtml: SETTINGS, css: CSS,
    fsaLabel: 'folder on this computer (needs https)',
    noFsaInfo: `www.bokuwiese.at is a plain-http page, so the browser's own folder picker is not available here. Run ${RECEIVER_SCRIPT} and pick your sync folder with "Choose folder…" (the same folder as on Moodle and BOKUonline) – or use the downloads folder.`,
    normalizeConfig: (config) => { config.catalogs = config.catalogs || {}; config.forumIds = config.forumIds || {}; },
    progressLabel: (p) => p.catalog,
    importManifest: (j) => (j && j.catalogs ? Object.assign(Core.emptyManifest(), { catalogs: j.catalogs, forums: j.forums || {} }) : null),
    precheck: async () => { if (!loggedIn) throw new Error('You are not logged in on Bokuwiese. Log in, reload the page and press Sync again.'); },
    sync: async (opts, hooks) => {
      const saved = config.redownloadMissing;
      if (opts.restoreMissing) config.redownloadMissing = true;
      try {
        const syncOpts = { ...hooks, dryRun: !!opts.dryRun };
        if (opts.only) syncOpts.only = opts.only;
        const report = await Core.syncAll(env, config, syncOpts);
        return { report, ...totals(report) };
      } finally { config.redownloadMissing = saved; }
    },
  });
  const { config, saveConfig, env, state, store, el, $, log, escapeHtml } = sh;
  env.wwwroot = location.origin; env.navDoc = document;

  sh.setStatus(({ manifest, saving, lastRun }) => {
    const tracked = manifest ? Object.values(manifest.catalogs || {}).reduce((a, r) => a + Object.values(r.files || {}).filter((f) => !f.gone).length + Object.keys(r.pdf || {}).length, 0) : 0;
    const who = loggedIn ? `<span class="ok">logged in${userName ? ` as ${escapeHtml(userName)}` : ''}</span>` : '<span class="bad">not logged in – downloads need your Bokuwiese login</span>';
    const st = $('[data-action="syncthis"]'); st.style.display = pageR ? '' : 'none'; st.textContent = `Sync this catalog (${(pageR || '').toUpperCase()})`;
    $('[data-action="synccourse"]').style.display = pageR && pageCourse ? '' : 'none';
    return `${who} · ${saving}<br>${lastRun} · ${tracked} files tracked`;
  });

  const makeCtx = () => ({ env, config, site: Core.makeSite(env, config), log, shouldAbort: () => state.abort, progress: () => {} });
  function renderCatalogs(nav) {
    const box = el('catalogs'); box.innerHTML = '';
    if (!nav || !nav.catalogs.length) { box.textContent = 'No catalogs loaded.'; return; }
    for (const k of nav.catalogs) {
      const pref = config.catalogs[k.key] || {};
      const label = document.createElement('label');
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !!pref.enabled;
      const name = document.createElement('span'); name.textContent = `${k.name}${k.master ? ' (Master)' : ''}`; name.style.minWidth = '70px';
      const folder = document.createElement('input'); folder.type = 'text'; folder.placeholder = `folder: ${Core.sanitizeName(k.name)}`; folder.value = pref.folder || ''; folder.title = `Name of this catalog's folder below "Bokuwiese (other courses)/" (optional) – a name, not a path; where the files go is set by the receiver's --root`;
      const courseBtn = document.createElement('button'); courseBtn.className = 'a sec mini'; courseBtn.type = 'button';
      const nSel = Object.values(pref.courses || {}).filter(Boolean).length; courseBtn.textContent = nSel ? `Courses… (${nSel} ticked)` : 'Courses…';
      cb.addEventListener('change', () => { config.catalogs[k.key] = Object.assign({}, config.catalogs[k.key], { enabled: cb.checked }); saveConfig(); });
      folder.addEventListener('change', () => {
        let value = folder.value.trim();
        if (/[\\/]|^~|^[A-Za-z]:/.test(value)) { // a path: this field only names the catalog's folder
          value = (config.catalogs[k.key] || {}).folder || ''; folder.value = value;
          log('warn', `"Folder" of a catalog is only the name of its folder below "Bokuwiese (other courses)/", not a path – left unchanged. Where the files go is decided by the receiver (--root) or the downloads folder.`);
        }
        config.catalogs[k.key] = Object.assign({}, config.catalogs[k.key], { folder: value || null }); saveConfig();
      });
      label.append(cb, name, folder, courseBtn); box.appendChild(label);
      const det = document.createElement('details'); det.className = 'courses'; det.style.display = 'none';
      det.innerHTML = '<summary>Courses of this catalog</summary><div class="row"><input type="text" placeholder="filter…" style="width:160px"><button class="a sec mini" data-course="all">tick all shown</button><button class="a sec mini" data-course="none">untick all</button><span class="muted">none ticked = whole catalog</span></div><div class="courselist muted">loading…</div>';
      box.appendChild(det);
      courseBtn.addEventListener('click', async () => {
        det.style.display = ''; det.open = true;
        if (det.dataset.loaded) return;
        det.dataset.loaded = '1';
        try {
          const data = await Core.listCourses(makeCtx(), k);
          const listEl = det.querySelector('.courselist'); listEl.innerHTML = ''; listEl.classList.remove('muted');
          const rows = [];
          for (const sec of data.sections) {
            const h = document.createElement('div'); h.className = 'coursesec'; h.textContent = `${sec.name} (${sec.courses.length})`; listEl.appendChild(h);
            for (const course of sec.courses) {
              const key = Core.courseSelKey(sec, course);
              const row = document.createElement('label'); row.className = 'courserow';
              const c = document.createElement('input'); c.type = 'checkbox'; c.checked = !!(config.catalogs[k.key] && config.catalogs[k.key].courses && config.catalogs[k.key].courses[key]);
              const t = document.createElement('span'); t.textContent = course.name;
              const n = document.createElement('span'); n.className = 'n'; n.textContent = `${course.questionCount} PF · ${course.studyAidCount} LH`;
              c.addEventListener('change', () => {
                const pref2 = config.catalogs[k.key] = Object.assign({}, config.catalogs[k.key]); pref2.courses = Object.assign({}, pref2.courses); pref2.courses[key] = c.checked; if (!c.checked) delete pref2.courses[key];
                saveConfig(); const m = Object.values(pref2.courses).filter(Boolean).length; courseBtn.textContent = m ? `Courses… (${m} ticked)` : 'Courses…';
              });
              row.append(c, t, n); listEl.appendChild(row); rows.push({ row, c, name: course.name.toLowerCase(), key });
            }
          }
          det.querySelector('input[type=text]').addEventListener('input', (ev) => { const q = ev.target.value.toLowerCase(); for (const r of rows) r.row.style.display = !q || r.name.includes(q) ? '' : 'none'; });
          det.querySelectorAll('[data-course]').forEach((b) => b.addEventListener('click', () => {
            const all = b.getAttribute('data-course') === 'all';
            for (const r of rows) if (!all || r.row.style.display !== 'none') { r.c.checked = all; r.c.dispatchEvent(new Event('change')); }
          }));
        } catch (e) { det.querySelector('.courselist').textContent = `Could not load courses: ${e.message}`; }
      });
    }
  }
  function renderForums(nav) {
    const box = el('forums'); box.innerHTML = '';
    if (!nav || !nav.forums.length) { box.textContent = 'No forums loaded (use "Load catalogs").'; return; }
    for (const f of nav.forums) {
      const label = document.createElement('label');
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !!config.forumIds[f.id];
      const name = document.createElement('span'); name.textContent = `${f.name} forum`;
      cb.addEventListener('change', () => { config.forumIds[f.id] = cb.checked; saveConfig(); });
      label.append(cb, name); box.appendChild(label);
    }
  }
  async function loadCatalogs() {
    try {
      const nav = await Core.listCatalogs(makeCtx());
      state.nav = nav; store.set('nav', { catalogs: nav.catalogs, forums: nav.forums });
      renderCatalogs(nav); renderForums(nav);
      log('debug', `${nav.catalogs.length} catalogs, ${nav.forums.length} forums found`);
    } catch (e) { log('error', `Could not list catalogs: ${e.message}`); }
  }

  sh.setOnOpen(() => { if (!state.nav) loadCatalogs(); });
  Object.assign(sh.actions, {
    sync: () => sh.run({ gesture: true }),
    syncthis: () => sh.run({ gesture: true, only: { r: pageR } }),
    synccourse: () => sh.run({ gesture: true, only: { r: pageR, courseId: pageCourse } }),
    loadcatalogs: loadCatalogs,
    restore: () => sh.run({ gesture: true, restoreMissing: true }),
    dryrun: () => sh.run({ gesture: true, dryRun: true }),
    reset: () => sh.resetState('Forget all sync state (which files were downloaded)? Files on disk are kept.'),
  });

  sh.start();
  const cachedNav = store.get('nav', null); if (cachedNav && cachedNav.catalogs) { renderCatalogs(cachedNav); renderForums(cachedNav); }
  sh.autoSync({ applies: () => loggedIn && /^\/?$/.test(location.pathname), hint: 'click "Sync selected catalogs".' });
}

module.exports = { id: 'bokuwiese', detect, start };
