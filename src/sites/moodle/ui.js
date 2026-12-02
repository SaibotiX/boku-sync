'use strict';
/* global GM_getResourceURL, GM */
// Moodle (BOKUlearn) in the browser: page detection, session key, what the course PDF needs from the browser
// (fonts, image decoding, a cache), the course list, the optional web-service token and the sync buttons.

const Core = require('./core');
const { createShell } = require('../../browser/shell');
const { W, IDB } = require('../../browser/platform');

const pageHtml = () => document.documentElement.innerHTML;

function detect() {
  if (!document.querySelector('body[id^="page-"]')) return false;
  if (W.M && W.M.cfg && W.M.cfg.wwwroot) return true;
  return /"wwwroot":"|M\.cfg\s*=|"sesskey":"/.test(pageHtml());
}

const BUTTONS = `
    <button class="a" data-action="sync" data-run>Sync selected courses</button>
    <button class="a sec" data-action="syncthis" data-run style="display:none">Sync this course</button>`;

const SETTINGS = `
    <h2>Courses</h2>
    <label><span class="l">Select</span><select data-cfg="courseSelection"><option value="inprogress">courses in progress (+ ticked ones)</option><option value="all">all enrolled courses</option><option value="manual">only ticked courses</option></select></label>
    <div class="row"><button class="a sec" data-action="loadcourses">Load course list</button><span class="muted">Tick to force-include, untick to exclude. The folder (a path below the sync root) is optional: courses find their course folder by themselves.</span></div>
    <div class="list" data-el="courses">–</div>
    <h2>What to download</h2>
    <label><span class="l">File names</span><select data-cfg="fileNaming"><option value="module">activity name + original extension</option><option value="original">original file name</option><option value="both">activity name - original name</option></select></label>
    <label><span class="l">Forums</span><select data-cfg="forums"><option value="all">all forums</option><option value="announcements">announcement forums only</option><option value="none">none</option></select><span class="l" style="min-width:auto">max discussions</span><input type="number" data-cfg="forumMaxDiscussions" min="1"></label>
    <label><span class="l">External links</span><select data-cfg="externalLinks"><option value="files">download when they point to a file</option><option value="none">list only</option></select></label>
    <label><input type="checkbox" data-cfg="skipVideos"> skip video / audio files</label>
    <label><input type="checkbox" data-cfg="skipInlineImages"> skip images embedded in texts</label>
    <label><input type="checkbox" data-cfg="sweepUnknownModules"> scan other activity types (workshop, glossary, …) for attachments</label>
    <label><input type="checkbox" data-cfg="quizInfo"> quizzes / tests: write an overview file per test (dates, rules, your attempts and grades – never the questions)</label>
    <label><input type="checkbox" data-cfg="deadlines"> collect deadlines from the course calendar (_DEADLINES.md and course index)</label>
    <label><input type="checkbox" data-cfg="coursePdf"> course PDF: one "&lt;course&gt; WebsiteData.pdf" per course with the complete course website – section texts, pages, forum posts, quiz overviews, registrations and other activity pages, with images and links (rewritten when the course changes)</label>
    <label><input type="checkbox" data-cfg="pdfImages"> include the images of the course website in the PDF</label>
    <label><input type="checkbox" data-cfg="deepCheck"> re-check known files for updates every run</label>
    <label><input type="checkbox" data-cfg="redownloadMissing"> re-download files that were deleted locally</label>
    <label><span class="l">Max file size (MB)</span><input type="number" data-cfg="maxFileMB" min="1"></label>
    <label><span class="l">Parallel requests</span><input type="number" data-cfg="concurrency" min="1" max="6"></label>
    <h2>Automatic sync</h2>
    <label><input type="checkbox" data-cfg="autoSync"> sync automatically when the dashboard is opened, at most every <input type="number" data-cfg="autoSyncHours" min="1"> hours</label>
    <div class="muted">Needs a saving mode that works without a click: a folder with permission "allow on every visit", the receiver script, or the downloads folder.</div>
    <h2>Web service token (optional, faster and more robust)</h2>
    <div class="muted" data-el="tokeninfo"></div>
    <label><span class="l">Username / password</span><input type="text" data-el="wsuser" autocomplete="off" placeholder="only for 'Get token with password'"><input type="password" data-el="wspass" autocomplete="new-password" style="width:45%"></label>
    <div class="row">
      <button class="a sec" data-action="tokenauto">Get token automatically</button>
      <button class="a sec" data-action="tokenpw">Get token with password</button>
      <button class="a sec" data-action="tokenpaste">Paste token</button>
      <button class="a sec" data-action="tokenremove">Remove</button>
    </div>
    <h2>Maintenance</h2>
    <div class="row"><button class="a sec" data-action="restore" data-run>Re-download missing files once</button><button class="a warn" data-action="reset">Reset sync state</button></div>
    <div class="muted">Reset forgets which files were downloaded. Existing files with matching size are adopted, others are downloaded again.</div>`;

function start() {
  function detectWwwroot() {
    if (W.M && W.M.cfg && W.M.cfg.wwwroot) return W.M.cfg.wwwroot;
    const m = /"wwwroot":"((?:\\\/|[^"\\])+)"/.exec(pageHtml());
    if (m) return m[1].replace(/\\\//g, '/');
    const path = location.pathname;
    const cut = path.search(/\/(my|course|mod|user|login)\//);
    return location.origin + (cut > 0 ? path.slice(0, cut) : '');
  }
  function detectSesskey() {
    if (W.M && W.M.cfg && W.M.cfg.sesskey) return W.M.cfg.sesskey;
    const m = /"sesskey":"([A-Za-z0-9]+)"/.exec(pageHtml()) || /[?&]sesskey=([A-Za-z0-9]+)/.exec(pageHtml());
    return m ? m[1] : null;
  }
  const onCoursePage = /\/course\/(view|section)\.php/.test(location.pathname);
  const currentCourseId = (() => { const m = /[?&]id=(\d+)/.exec(location.search); if (!m) return null; if (/\/course\/view\.php/.test(location.pathname)) return Number(m[1]); const b = document.body.className.match(/course-(\d+)/); return b ? Number(b[1]) : null; })();
  const totals = (report) => ({
    changes: report.courses.reduce((a, c) => a + c.new.length + c.updated.length + c.restored.length, 0),
    errors: report.errors.length + report.courses.reduce((a, c) => a + c.errors.length, 0),
  });

  const sh = createShell({
    id: 'moodle', name: 'Moodle', accent: '#0f766e', core: Core,
    buttonsHtml: BUTTONS, settingsHtml: SETTINGS,
    normalizeConfig: (config, saved) => { config.ws = Object.assign({}, Core.DEFAULT_CONFIG.ws, saved.ws || {}); },
    progressLabel: (p) => p.course,
    importManifest: (j) => (j && j.courses ? Object.assign(Core.emptyManifest(), { courses: j.courses }) : null),
    sync: async (opts, hooks) => {
      IDB.prune('cache', 120 * 86400000).catch(() => {});
      const saved = config.redownloadMissing;
      if (opts.restoreMissing) config.redownloadMissing = true;
      try {
        const syncOpts = { ...hooks };
        if (opts.courseId) {
          syncOpts.courseIds = [opts.courseId];
          const h1 = document.querySelector('.page-header-headings h1, h1');
          syncOpts.fallbackCourse = { id: opts.courseId, fullname: h1 ? h1.textContent.trim() : `Course ${opts.courseId}` };
        }
        let report = await Core.syncCourses(env, config, syncOpts);
        // The open course is not in the course list: sync it by its id and the title of the page.
        if (opts.courseId && !report.courses.length && !report.errors.length) report = await Core.syncCourses(env, config, { ...syncOpts, courses: [syncOpts.fallbackCourse] });
        return { report, ...totals(report) };
      } finally { config.redownloadMissing = saved; }
    },
  });
  const { config, saveConfig, env, state, el, $, log } = sh;
  state.courses = null;

  /* ---------------------------------------------------------------- course PDF support */
  async function loadFonts() { // the TrueType files declared as @resource (downloaded once by the userscript manager)
    const get = async (name) => {
      let url = null;
      if (typeof GM_getResourceURL === 'function') { try { url = GM_getResourceURL(name, false); } catch (e) { url = null; } if (!url) { try { url = GM_getResourceURL(name); } catch (e) { url = null; } } }
      if (!url && typeof GM !== 'undefined' && GM && typeof GM.getResourceUrl === 'function') url = await GM.getResourceUrl(name);
      if (!url) throw new Error(`resource ${name} not available (check the @resource lines in the script header)`);
      const res = await fetch(url); if (!res.ok) throw new Error(`resource ${name}: HTTP ${res.status}`);
      const buf = await res.arrayBuffer(); if (buf.byteLength < 10000) throw new Error(`resource ${name} is empty`);
      return buf;
    };
    const regular = await get('DejaVuSans');
    let bold = null; try { bold = await get('DejaVuSansBold'); } catch (e) { log('warn', `Bold PDF font not available: ${e.message}`); }
    return { regular, bold };
  }
  // Decodes any browser-supported image into what the PDF writer embeds: JPEG as-is (small enough), everything else via canvas.
  async function decodeImage(bytes, mime) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const isJpeg = /jpe?g/i.test(mime || '') || (u8[0] === 0xFF && u8[1] === 0xD8);
    const info = isJpeg ? Core.jpegInfo(u8) : null;
    if (info && info.w && info.h && (info.components === 3 || info.components === 1) && Math.max(info.w, info.h) <= 2000 && !info.progressive) return { kind: 'jpeg', data: u8, w: info.w, h: info.h, gray: info.components === 1 };
    const head = new TextDecoder('utf-8', { fatal: false }).decode(u8.subarray(0, 300));
    const type = mime && /^image\//.test(mime) ? mime : (isJpeg ? 'image/jpeg' : (u8[0] === 0x89 && u8[1] === 0x50 ? 'image/png' : (/<svg|<\?xml/i.test(head) ? 'image/svg+xml' : (u8[0] === 0x47 && u8[1] === 0x49 ? 'image/gif' : 'image/png'))));
    const url = URL.createObjectURL(new Blob([u8], { type }));
    try {
      const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('image cannot be decoded')); im.src = url; });
      const w = img.naturalWidth || 800; const h = img.naturalHeight || Math.round(w * 0.6);
      const scale = Math.min(1, 1600 / Math.max(w, h)); const cw = Math.max(1, Math.round(w * scale)); const ch = Math.max(1, Math.round(h * scale));
      const canvas = document.createElement('canvas'); canvas.width = cw; canvas.height = ch;
      const g = canvas.getContext('2d'); g.fillStyle = '#ffffff'; g.fillRect(0, 0, cw, ch); g.drawImage(img, 0, 0, cw, ch);
      if (isJpeg || cw * ch > 1.6e6) {
        const jb = await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('canvas export failed'))), 'image/jpeg', 0.85));
        return { kind: 'jpeg', data: new Uint8Array(await jb.arrayBuffer()), w: cw, h: ch, origW: w, origH: h };
      }
      const px = g.getImageData(0, 0, cw, ch).data; const stride = 1 + cw * 3; const rows = new Uint8Array(ch * stride);
      for (let y = 0; y < ch; y++) { // PNG "Up" predictor rows (filter byte 2): compresses well and is decoded by every PDF viewer
        const o = y * stride; rows[o] = 2;
        for (let x = 0; x < cw; x++) { const i = (y * cw + x) * 4; const j = i - cw * 4; rows[o + 1 + x * 3] = (px[i] - (y ? px[j] : 0)) & 255; rows[o + 2 + x * 3] = (px[i + 1] - (y ? px[j + 1] : 0)) & 255; rows[o + 3 + x * 3] = (px[i + 2] - (y ? px[j + 2] : 0)) & 255; }
      }
      return { kind: 'rgb', data: rows, w: cw, h: ch, origW: w, origH: h };
    } finally { URL.revokeObjectURL(url); }
  }
  // Decoded images and forum posts between runs (IndexedDB store "cache"; entries older than 120 days are pruned).
  const cache = {
    get: async (k) => { try { return await IDB.get(k, 'cache'); } catch (e) { return undefined; } },
    set: async (k, v) => { try { await IDB.set(k, Object.assign({ ts: Date.now() }, v), 'cache'); } catch (e) { /* cache is optional */ } },
    del: async (k) => { try { await IDB.del(k, 'cache'); } catch (e) { /* ignore */ } },
  };
  Object.assign(env, {
    wwwroot: detectWwwroot(), sesskey: detectSesskey(),
    deflate: typeof CompressionStream === 'function' ? async (u8) => new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer()) : null,
    loadFonts, decodeImage, cache,
  });

  sh.setStatus(({ manifest, saving, lastRun }) => {
    const tracked = manifest ? Object.values(manifest.courses || {}).reduce((a, c) => a + Object.keys(c.files || {}).length, 0) : 0;
    el('tokeninfo').textContent = config.ws && config.ws.token ? `Token stored for user id ${config.ws.userid} (${(config.ws.functions || []).length} functions available).` : 'No token. "Get token automatically" works on sites where the Moodle app may log in via the browser (common with SSO). Otherwise use your Moodle password once (not stored) or paste a token from Preferences › Security keys.';
    $('[data-action="syncthis"]').style.display = onCoursePage && currentCourseId ? '' : 'none';
    return `${saving}<br>${lastRun} · ${tracked} files tracked · ${config.ws && config.ws.token ? '<span class="ok">web service token active</span>' : 'no web service token (page parsing mode)'}`;
  });

  function renderCourses(courses) {
    const box = el('courses'); box.innerHTML = '';
    if (!courses || !courses.length) { box.textContent = 'No courses loaded.'; return; }
    for (const c of courses) {
      const pref = config.courses[c.id] || {};
      const cls = Core.classifyCourse(c);
      const label = document.createElement('label');
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = pref.enabled === true || (pref.enabled !== false && Core.selectCourses([c], config).length > 0);
      const name = document.createElement('span'); name.textContent = `${c.fullname}${cls !== 'inprogress' ? ` (${cls})` : ''}${c.hidden ? ' (hidden)' : ''}`; name.style.flex = '2';
      const folder = document.createElement('input'); folder.type = 'text'; folder.placeholder = Core.courseFolderFor(c, null, {}).folder; folder.value = pref.folder || ''; folder.title = 'Folder below the sync root (optional)';
      cb.addEventListener('change', () => { config.courses[c.id] = Object.assign({}, config.courses[c.id], { enabled: cb.checked }); saveConfig(); });
      folder.addEventListener('change', () => { config.courses[c.id] = Object.assign({}, config.courses[c.id], { folder: folder.value.trim() || null }); saveConfig(); });
      label.append(cb, name, folder); box.appendChild(label);
    }
  }
  async function loadCourses() {
    try {
      const moodle = Core.makeMoodle(env, config);
      const { courses, source } = await Core.listCourses({ moodle, env, config, log });
      state.courses = courses;
      renderCourses(courses);
      log('debug', `${courses.length} courses listed via ${source}`);
    } catch (e) { log('error', `Could not list courses: ${e.message}`); }
  }
  async function tokenFlow(kind) {
    const moodle = Core.makeMoodle(env, config);
    try {
      let token;
      if (kind === 'auto') token = await Core.obtainTokenViaLaunch(moodle);
      else if (kind === 'pw') {
        const username = el('wsuser').value.trim(); const password = el('wspass').value;
        if (!username || !password) { log('warn', 'Enter username and password in the fields above first (they are used once and not stored).'); return; }
        token = await Core.obtainTokenViaPassword(moodle, username, password);
        el('wspass').value = ''; el('wsuser').value = '';
      } else { token = (prompt('Paste the web service token (Preferences › Security keys › Moodle mobile web service):') || '').trim(); if (!token) return; }
      const info = await Core.validateToken(moodle, token);
      config.ws = { token: info.token, userid: info.userid, functions: info.functions };
      saveConfig();
      log('info', `Web service token stored (${info.sitename}, Moodle ${info.release}, user ${info.username}).`);
    } catch (e) { log('error', `Token setup failed: ${e.message}`); }
    sh.renderStatus();
  }

  sh.setOnOpen(() => { if (!state.courses) loadCourses(); });
  Object.assign(sh.actions, {
    sync: () => sh.run({ gesture: true }),
    syncthis: () => sh.run({ gesture: true, courseId: currentCourseId }),
    loadcourses: loadCourses,
    tokenauto: () => tokenFlow('auto'),
    tokenpw: () => tokenFlow('pw'),
    tokenpaste: () => tokenFlow('paste'),
    tokenremove: () => { config.ws = { token: null, userid: null, functions: null }; saveConfig(); sh.renderStatus(); },
    restore: () => sh.run({ gesture: true, restoreMissing: true }),
    reset: () => sh.resetState('Forget all sync state (which files were downloaded)? Files on disk are kept.'),
  });

  sh.start();
  sh.autoSync({ applies: () => /\/my\//.test(location.pathname), hint: 'click "Sync selected courses" (folder permission needs a click).' });
}

module.exports = { id: 'moodle', detect, start };
