'use strict';
// BOKUonline in the browser: page detection, the app's access token, the semester/course settings and the sync buttons.

const Core = require('./core');
const { createShell } = require('../../browser/shell');

function detect() {
  if (!/online\.boku\.ac\.at$/i.test(location.hostname)) return false;
  return /\/ee\/ui\/ca2\//.test(location.pathname) || /BOKUonline/i.test(document.title);
}

const BUTTONS = `
    <button class="a" data-action="sync" data-run>Sync registered courses</button>
    <button class="a sec" data-action="syncsem" data-run style="display:none"></button>
    <button class="a sec" data-action="synccourse" data-run style="display:none">Sync this course</button>`;

const SETTINGS = `
    <h2>Semesters</h2>
    <label><span class="l">Which semesters</span><select data-cfg="semesters"><option value="current">the current semester</option><option value="selected">the ticked semesters</option><option value="all">all semesters with registrations</option></select></label>
    <div class="row"><button class="a sec" data-action="loadsemesters">Load semesters</button><span class="muted">Tick semesters for the mode "ticked semesters". Each semester gets its own folder (e.g. 2026W).</span></div>
    <div class="list" data-el="semesters">–</div>
    <h2>Courses</h2>
    <div class="row"><button class="a sec" data-action="loadcourses">Load registered courses</button><span class="muted">Untick a course to leave it out (all courses of the chosen semesters are synced by default).</span></div>
    <div class="list" data-el="courses">–</div>
    <label><span class="l">Folder names</span><select data-cfg="folderNaming"><option value="number-title">number + title (ABCD1234 Example course)</option><option value="title">title only (Example course)</option></select></label>
    <h2>What to sync</h2>
    <label><input type="checkbox" data-cfg="courseInfo"> course information as _INDEX.md per course (overview, description, appointments, exam information, registration)</label>
    <label><input type="checkbox" data-cfg="coursePdf"> … and the same as bokuOnline.pdf per course</label>
    <label><input type="checkbox" data-cfg="downloadDocuments"> LV-Unterlagen (the download link in "Online Unterlagen") into &lt;course&gt;/BOKUonline/Unterlagen/</label>
    <label><input type="checkbox" data-cfg="dates"> dates into _DATES.json, _DATES.ics and _DEADLINES.md:</label>
    <label style="margin-left:24px"><input type="checkbox" data-cfg="datesIncludeExams"> exam dates with registration window and deregistration deadline</label>
    <label style="margin-left:24px"><input type="checkbox" data-cfg="datesIncludeCourseDeadlines"> course registration deadlines ("Abmeldung bis", "Anmeldung bis", "Platzvergabe ab")</label>
    <label style="margin-left:24px"><input type="checkbox" data-cfg="datesIncludeLectures"> lecture appointments of the registered group (category "appointment")</label>
    <label><input type="checkbox" data-cfg="redownloadMissing"> re-download documents that were deleted locally</label>
    <label><span class="l">Max file size (MB)</span><input type="number" data-cfg="maxFileMB" min="1"></label>
    <label><span class="l">Parallel requests</span><input type="number" data-cfg="concurrency" min="1" max="4"></label>
    <h2>Automatic sync</h2>
    <label><input type="checkbox" data-cfg="autoSync"> sync automatically when the start page or "Meine Lehrveranstaltungen" is opened, at most every <input type="number" data-cfg="autoSyncHours" min="1"> hours</label>
    <div class="muted">Needs a saving mode that works without a click: a folder with "Allow on every visit", the receiver script or the downloads folder.</div>
    <h2>Maintenance</h2>
    <div class="row"><button class="a sec" data-action="restore" data-run>Re-download missing files once</button><button class="a sec" data-action="dryrun" data-run>Dry run (plan only)</button><button class="a warn" data-action="reset">Reset sync state</button></div>
    <div class="muted">Reset forgets which files and dates were seen. Files on disk are kept; the next run reports everything as new.</div>`;

function start() {
  const wwwroot = `${location.origin}${(/^(\/[^/]+)\/ee\//.exec(location.pathname) || [])[1] || '/BOKUonline'}`;

  /* ---------------------------------------------------------------- token */
  // The app keeps its access token in localStorage under "<prefix>_co.login.accessToken"; "session" means cookie login.
  function findStoredToken() {
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && /(^|_)co\.login\.accessToken$/.test(k)) { const v = localStorage.getItem(k); if (v) return v.replace(/^"|"$/g, ''); }
      }
    } catch (e) { /* ignore */ }
    return null;
  }
  let runtimeToken = null;
  async function refreshToken() {
    const res = await fetch(`${wwwroot}/ee/rest/auth/token/refresh`, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: '' });
    if (res.status === 201 || res.status === 200) {
      let j = null; try { j = await res.json(); } catch (e) { /* ignore */ }
      const t = j && (j.accessToken || j.access_token || (j.resources && j.resources.accessToken));
      if (t) { runtimeToken = t; return t; }
    }
    return null;
  }
  const auth = { getToken: async () => runtimeToken || findStoredToken(), refreshToken };
  const hasToken = () => !!(runtimeToken || findStoredToken());

  /* ---------------------------------------------------------------- route of the SPA */
  function routeInfo() {
    const h = location.hash || '';
    const course = (/#\/slc\.tm\.cp\/student\/courses\/(\d+)/.exec(h) || [])[1];
    const my = /#\/slc\.tm\.cp\/student\/myCourses/.test(h);
    const semesterId = Core.param(h, 'objTermId');
    return { courseId: course ? Number(course) : null, myCourses: my, semesterId: semesterId ? Number(semesterId) : null, home: /#\/home/.test(h) || h === '' || h === '#/' };
  }

  const sh = createShell({
    id: 'bokuonline', name: 'BOKUonline', accent: '#0b2136', core: Core,
    buttonsHtml: BUTTONS, settingsHtml: SETTINGS,
    fsaLabel: 'folder on this computer',
    normalizeConfig: (config) => { config.selectedSemesters = config.selectedSemesters || {}; config.skipCourses = config.skipCourses || {}; },
    progressLabel: (p) => p.semester,
    importManifest: (j) => (j && j.semesters ? Object.assign(Core.emptyManifest(), { semesters: j.semesters }) : null),
    precheck: async () => {
      if (!hasToken()) { const t = await refreshToken().catch(() => null); if (!t) throw new Error('No BOKUonline access token found. Log in, wait until the page has loaded, then press Sync again.'); }
    },
    sync: async (opts, hooks) => {
      const syncOpts = { ...hooks, dryRun: !!opts.dryRun, restoreMissing: !!opts.restoreMissing };
      if (opts.semesterIds) syncOpts.semesterIds = opts.semesterIds;
      if (opts.courseIds) syncOpts.courseIds = opts.courseIds;
      const report = await Core.syncAll(env, config, syncOpts);
      const changes = report.semesters.reduce((a, c) => a + c.new.length + c.updated.length + c.restored.length, 0);
      const dates = report.semesters.reduce((a, c) => a + c.newEvents.length + c.changedEvents.length + c.removedEvents.length, 0);
      const errors = report.errors.length + report.semesters.reduce((a, c) => a + c.errors.length, 0);
      return { report, changes, errors, extra: `${dates} date change(s)`, badge: changes + dates, see: 'See _CHANGES.md and _DEADLINES.md in the target folder.' };
    },
  });
  const { config, saveConfig, env, state, store, el, $, log, escapeHtml } = sh;
  env.wwwroot = wwwroot; env.auth = auth;
  state.semesters = null; state.user = null; state.userChecked = false;

  sh.setStatus(({ manifest, saving, lastRun }) => {
    const tracked = manifest ? Object.values(manifest.semesters || {}).reduce((a, s) => a + Object.values(s.courses || {}).filter((c) => !c.gone).length, 0) : 0;
    const who = hasToken() ? `<span class="ok">logged in${state.user ? ` as ${escapeHtml(state.user)}` : ''}</span>` : '<span class="bad">no access token found – log in to BOKUonline (the token appears after the page loaded)</span>';
    const r = routeInfo();
    const ss = $('[data-action="syncsem"]'); ss.style.display = r.myCourses && r.semesterId ? '' : 'none'; ss.textContent = `Sync this semester${state.semesters ? ` (${(state.semesters.find((s) => s.id === r.semesterId) || {}).name || r.semesterId})` : ''}`;
    $('[data-action="synccourse"]').style.display = r.courseId ? '' : 'none';
    return `${who} · ${saving}<br>${lastRun} · ${tracked} courses tracked`;
  });

  const makeApi = () => Core.makeApi({ ...env, log }, config);
  function renderSemesters(semesters) {
    const box = el('semesters'); box.innerHTML = '';
    if (!semesters || !semesters.length) { box.textContent = 'No semesters loaded.'; return; }
    const now = new Date().toISOString().slice(0, 10);
    for (const s of semesters.filter((x) => !x.start || x.start <= now || x.current).slice(0, 16)) {
      const label = document.createElement('label');
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !!config.selectedSemesters[s.id];
      const name = document.createElement('span'); name.textContent = `${s.name}${s.current ? ' (current)' : ''}`;
      cb.addEventListener('change', () => { if (cb.checked) config.selectedSemesters[s.id] = true; else delete config.selectedSemesters[s.id]; saveConfig(); });
      label.append(cb, name); box.appendChild(label);
    }
  }
  async function loadSemesters() {
    try {
      const api = makeApi();
      state.semesters = Core.parseSemesters(await api.semestersStudent());
      store.set('semesters', state.semesters);
      renderSemesters(state.semesters); sh.renderStatus();
      log('debug', `${state.semesters.length} semesters, current: ${(Core.currentSemester(state.semesters) || {}).name || '?'}`);
    } catch (e) { log('error', `Could not load semesters: ${e.message}`); }
  }
  async function loadCourses() {
    const box = el('courses'); box.textContent = 'loading…';
    try {
      const api = makeApi();
      if (!state.semesters) state.semesters = Core.parseSemesters(await api.semestersStudent());
      const sems = Core.selectSemesters(state.semesters, config);
      box.innerHTML = '';
      for (const sem of sems) {
        const regs = await Core.listRegistrations(api, sem.id, log);
        const h = document.createElement('div'); h.style.fontWeight = '600'; h.style.margin = '6px 0 2px'; h.textContent = `${sem.name} (${regs.length})`; box.appendChild(h);
        for (const r of regs) {
          const label = document.createElement('label');
          const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !config.skipCourses[r.course.id];
          const name = document.createElement('span'); name.textContent = `${r.course.number || ''} ${r.course.title}${r.group ? ` – ${r.group.name}` : ''}`;
          cb.addEventListener('change', () => { if (cb.checked) delete config.skipCourses[r.course.id]; else config.skipCourses[r.course.id] = true; saveConfig(); });
          label.append(cb, name); box.appendChild(label);
        }
      }
      if (!box.childElementCount) box.textContent = 'No courses found for the chosen semesters.';
    } catch (e) { box.textContent = `Could not load courses: ${e.message}`; log('error', `Could not load courses: ${e.message}`); }
  }
  async function checkUser() {
    if (state.userChecked || !hasToken()) return;
    state.userChecked = true;
    try {
      const j = await makeApi().profile();
      const ident = j && (j.identityLibDto || j.ident || j.identity || (j.resources && j.resources[0]) || j);
      const name = ident && (ident.displayName || [ident.firstName, ident.lastName].filter(Boolean).join(' ') || ident.username || ident.name);
      if (name) { state.user = typeof name === 'string' ? name : String(name.value || ''); sh.renderStatus(); }
    } catch (e) { log('debug', `profile not readable: ${e.message}`); }
  }

  sh.setOnOpen(() => { checkUser(); if (!state.semesters) loadSemesters(); });
  Object.assign(sh.actions, {
    sync: () => sh.run({ gesture: true }),
    syncsem: () => { const r = routeInfo(); return sh.run({ gesture: true, semesterIds: r.semesterId ? [r.semesterId] : undefined }); },
    synccourse: () => { const r = routeInfo(); return sh.run({ gesture: true, courseIds: r.courseId ? [r.courseId] : undefined }); },
    loadsemesters: loadSemesters,
    loadcourses: loadCourses,
    restore: () => sh.run({ gesture: true, restoreMissing: true }),
    dryrun: () => sh.run({ gesture: true, dryRun: true }),
    reset: () => sh.resetState('Forget all sync state (which files and dates were seen)? Files on disk are kept.'),
  });

  sh.start();
  const cachedSemesters = store.get('semesters', null); if (cachedSemesters) { state.semesters = cachedSemesters; renderSemesters(cachedSemesters); }
  window.addEventListener('hashchange', sh.renderStatus);
  setTimeout(sh.renderStatus, 3000); // the token appears once the app has loaded
  // On the start page or on "Meine Lehrveranstaltungen"; the token needs a moment to appear.
  sh.autoSync({ applies: () => { const r = routeInfo(); return r.home || r.myCourses; }, wait: 4000, ready: hasToken, hint: 'click "Sync registered courses".' });
}

module.exports = { id: 'bokuonline', detect, start };
