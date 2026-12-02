// ==UserScript==
// @name         boku-sync (unofficial)
// @namespace    https://github.com/SaibotiX/boku-sync
// @version      2.2.0
// @description  Unofficial tool for users of BOKU's public systems. Saves BOKUlearn (Moodle) courses (materials, forums, quiz overviews, deadlines, one PDF per course website), BOKUonline courses (course information, LV-Unterlagen, exam dates and deadlines as _DATES.json / _DATES.ics) and Bokuwiese catalogs (Prüfungsfragen PDFs and Lernhilfen) into one local folder with one folder per course, and reports what is new.
// @author       SaibotiX
// @license      MIT
// @match        https://learn.boku.ac.at/my/*
// @match        https://learn.boku.ac.at/course/view.php*
// @match        https://learn.boku.ac.at/course/section.php*
// @match        https://online.boku.ac.at/*
// @match        http://www.bokuwiese.at/*
// @match        https://www.bokuwiese.at/*
// @match        http://bokuwiese.at/*
// @match        https://bokuwiese.at/*
// @run-at       document-idle
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_xmlhttpRequest
// @grant        GM_download
// @grant        GM_registerMenuCommand
// @grant        GM_info
// @grant        GM_getResourceURL
// @grant        unsafeWindow
// @connect      *
// @resource     DejaVuSans https://cdn.jsdelivr.net/npm/dejavu-fonts-ttf@2.37.3/ttf/DejaVuSans.ttf
// @resource     DejaVuSansBold https://cdn.jsdelivr.net/npm/dejavu-fonts-ttf@2.37.3/ttf/DejaVuSans-Bold.ttf
// ==/UserScript==

/*
 * boku-sync 2.2.0: GENERATED FILE, do not edit. Edit the modules under src/ and run `node scripts/build.js`.
 *
 *   src/util.js                  helpers shared by the three site cores
 *   src/layout.js                where things go in the sync root: one folder per course, the files all sites write
 *   src/sites/<site>/core.js     what a site offers and how it is mirrored (no browser needed; runs under Node.js)
 *   src/sites/<site>/ui.js       page detection, settings and buttons of a site
 *   src/browser/platform.js      storage, transport, the three places files can go (folder, receiver, downloads)
 *   src/browser/shell.js         the floating panel and the sync run all sites share
 */

(function () {
'use strict';

const __modules = {};
const __cache = {};
function __require(id) {
  if (!__cache[id]) { const module = { exports: {} }; __cache[id] = module; __modules[id](module, module.exports); }
  return __cache[id].exports;
}

/* ====================================================================================== */
/* util.js                                                                                */
/* ====================================================================================== */
__modules['util.js'] = function (module, exports) {
// Helpers shared by the three site cores (Moodle, BOKUonline, Bokuwiese). Environment-independent:
// nothing in here touches the DOM of the page, the userscript API or the file system.

const VERSION = '2.2.0'; // one version for the whole script (header, panel, manifests, generated files)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad2 = (n) => String(n).padStart(2, '0');
const nowIso = () => new Date().toISOString();
function fmtDate(d) {
  if (!d) return '';
  const t = d instanceof Date ? d : new Date(typeof d === 'number' && d < 1e12 ? d * 1000 : d);
  if (isNaN(t.getTime())) return '';
  return `${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(t.getDate())} ${pad2(t.getHours())}:${pad2(t.getMinutes())}`;
}
function fmtBytes(n) {
  if (n == null || isNaN(n)) return '?';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
function hashString(s) { // FNV-1a 32 bit, hex
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
function sanitizeName(name, maxLen = 110) {
  let s = String(name == null ? '' : name).normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (s.length > maxLen) {
    s = s.slice(0, maxLen);
    const cut = s.lastIndexOf(' ');
    if (cut > maxLen - 30) s = s.slice(0, cut);
    s = s.replace(/[\s.,;:\-–—(\[]+$/g, '').trim();
  }
  return s || 'untitled';
}
function sanitizeFileName(name, maxLen = 140) {
  const { stem, ext } = splitExt(name);
  const cleanStem = sanitizeName(stem, maxLen - ext.length - 1);
  return ext ? `${cleanStem}.${ext}` : cleanStem;
}
function splitExt(filename) {
  const m = /^(.*?)(?:\.([A-Za-z0-9]{1,8}))?$/.exec(filename || '');
  return { stem: m ? m[1] : filename, ext: (m && m[2] ? m[2] : '').toLowerCase() };
}
function extOf(nameOrUrl) {
  try { const u = new URL(nameOrUrl); return splitExt(decodeURIComponent(u.pathname.split('/').pop() || '')).ext; }
  catch (e) { return splitExt(nameOrUrl).ext; }
}
function fileNameFromUrl(url) {
  try { const u = new URL(url); const last = u.pathname.split('/').filter(Boolean).pop() || ''; return decodeURIComponent(last.replace(/\+/g, '%20')); }
  catch (e) { return ''; }
}
function joinPath(...parts) {
  return parts.filter((p) => p != null && p !== '').join('/').replace(/\/+/g, '/').replace(/^\//, '');
}
const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico', 'tif', 'tiff'];
function isImageName(name) { return IMAGE_EXTENSIONS.includes(extOf(name)); }
function uniquePath(used, path) {
  if (!used.has(path.toLowerCase())) { used.add(path.toLowerCase()); return path; }
  const { stem, ext } = splitExt(path);
  for (let i = 2; i < 1000; i++) {
    const cand = ext ? `${stem} (${i}).${ext}` : `${stem} (${i})`;
    if (!used.has(cand.toLowerCase())) { used.add(cand.toLowerCase()); return cand; }
  }
  return path;
}
async function runPool(tasks, limit, shouldAbort) {
  const results = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      if (shouldAbort && shouldAbort()) return;
      const i = next++;
      try { results[i] = await tasks[i](); } catch (e) { results[i] = { error: e }; }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit || 1, tasks.length)) }, worker));
  return results;
}
function absUrl(href, base) { try { return new URL(String(href).replace(/&amp;/g, '&'), base).href; } catch (e) { return null; } }
function contentDispositionName(headers) {
  const cd = (headers || {})['content-disposition'] || '';
  const m = /filename\*=(?:UTF-8'')?([^;]+)/i.exec(cd) || /filename="?([^";]+)"?/i.exec(cd);
  if (!m) return null;
  try { return decodeURIComponent(m[1].trim().replace(/^"|"$/g, '')); } catch (e) { return m[1].trim(); }
}
function dataSize(data) { return data && data.size != null ? data.size : (data && data.byteLength != null ? data.byteLength : null); }
async function peekText(data, n = 3000) {
  try {
    if (data && typeof data.slice === 'function' && typeof data.text === 'function') return await data.slice(0, n).text();
    if (data && data.byteLength != null) return new TextDecoder('utf-8').decode(new Uint8Array(data.slice ? data.slice(0, n) : data, 0, Math.min(n, data.byteLength)));
  } catch (e) { /* ignore */ }
  return '';
}
// Retries a failing request with a growing pause. A lost session is never retried; `giveUp(error)` lets a
// site name further errors that a second attempt cannot fix.
async function withRetry(fn, tries = 2, delay = 1500, giveUp = null) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) { last = e; if (e.name === 'SessionExpiredError' || (giveUp && giveUp(e))) throw e; if (i < tries - 1) await sleep(delay * (i + 1)); }
  }
  throw last;
}

module.exports = { VERSION, sleep, pad2, nowIso, fmtDate, fmtBytes, hashString, sanitizeName, sanitizeFileName, splitExt, extOf, fileNameFromUrl, joinPath, IMAGE_EXTENSIONS, isImageName, uniquePath, runPool, withRetry, absUrl, contentDispositionName, dataSize, peekText };
};

/* ====================================================================================== */
/* layout.js                                                                              */
/* ====================================================================================== */
__modules['layout.js'] = function (module, exports) {
// Where things go in the sync root. The three sites share one tree with one folder per course:
//
//   <root>/
//   ├── _CHANGES.md, _DEADLINES.md            written by all sites (one run block / one section per site)
//   ├── _sync/                                sync state: <site>.json per site, courses.json (the course folders)
//   ├── 2026W/ABCD1234 Example course/        one folder per course …
//   │   ├── Moodle/  BOKUonline/  Bokuwiese/  … with one subfolder per site
//   ├── Moodle (other courses)/               Moodle courses that are not a course (LV) of a semester
//   └── Bokuwiese (other courses)/            catalog courses you are not registered for
//
// A course is identified by semester and number ("2026W/ABCD1234"); BOKUonline and Moodle both know these.
// Bokuwiese only knows titles, so its courses are matched by title against the courses the other two found.
// Environment-independent like the cores: only env.sink and the optional env.shared (storage all sites see).

const { sanitizeName, joinPath } = __require('util.js');

const LAYOUT = 2; // stored in every sync state; state of another layout is not continued
const SITE_DIR = { moodle: 'Moodle', bokuonline: 'BOKUonline', bokuwiese: 'Bokuwiese' };
const OTHER_DIR = { moodle: 'Moodle (other courses)', bokuwiese: 'Bokuwiese (other courses)' };
const STATE_DIR = '_sync';
const COURSES_FILE = `${STATE_DIR}/courses.json`;
const CHANGES_FILE = '_CHANGES.md';
const DEADLINES_FILE = '_DEADLINES.md';
const statePath = (siteId) => `${STATE_DIR}/${siteId}.json`;

/* ---------------------------------------------------------------- course folders */
// courses = { "2026W/ABCD1234": { semester, number, title, folder: "2026W/ABCD1234 Example course" } }
const courseKey = (semester, number) => `${semester}/${number}`;
function defaultCourseFolder({ semester, number, title }) {
  return joinPath(sanitizeName(semester, 30), `${sanitizeName(number, 20)} ${sanitizeName(title || 'Course', 90)}`);
}
// The shared folder of a course. The first site that meets a course names the folder (`preferred`, or number
// + title); every later run of any site gets that folder back, also when the title changed meanwhile.
function courseFolder(courses, info, preferred) {
  const key = courseKey(info.semester, info.number);
  const known = courses[key];
  if (known) { if (info.titleIsOfficial && info.title) known.title = info.title; return known.folder; }
  courses[key] = { semester: info.semester, number: info.number, title: info.title || '', folder: preferred || defaultCourseFolder(info) };
  return courses[key].folder;
}

// BOKUlearn names the Moodle course of a course (LV) "<number> <title> (<type>) - <semester>",
// e.g. "ABCD1234 Example course (VO) - 2026W". Anything else is not an LV course.
const LV_TYPES = 'NP|PI|VO|VU|VS|VX|VY|VZ|UE|UX|US|UY|SE|EX|PJ|PR|KV|KO|PP|PV|RE|SL|SU|TU|MT|AG|IP|FL';
function parseMoodleCourseName(fullname) {
  const m = /^([A-Z]{2,6}\d{4,8})\s+(.+?)\s+-\s+(\d{4}[WS])$/.exec(String(fullname || '').trim());
  if (!m) return null;
  const t = new RegExp(`^(.*\\S)\\s+\\((${LV_TYPES})\\)$`).exec(m[2]);
  return { number: m[1], title: t ? t[1] : m[2], type: t ? t[2] : null, semester: m[3] };
}

// Bokuwiese may write "VO Uebung" for "Übung": compare letters and digits only, umlauts spelled out.
function normTitle(s) {
  return String(s == null ? '' : s).normalize('NFC').toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '');
}
// The known course a Bokuwiese course name belongs to, or null. The type prefix ("VO ") is ignored; when the
// full title finds nothing, a trailing bracket like "(XY)" is ignored on both sides. Of a course that exists
// in several semesters the latest one is taken.
function matchCourseByTitle(courses, name) {
  const bare = String(name || '').trim().replace(/^[A-Z]{2}\s+(?=\S)/, '');
  const noBracket = (s) => String(s || '').replace(/\s*\([^)]*\)\s*$/, '');
  const list = Object.values(courses || {});
  const latest = (wanted, titleOf) => (wanted ? list.filter((c) => normTitle(titleOf(c.title)) === wanted).sort((a, b) => (a.semester < b.semester ? 1 : a.semester > b.semester ? -1 : 0))[0] : null) || null;
  return latest(normTitle(bare), (t) => t) || latest(normTitle(noBracket(bare)), noBracket);
}

// What a folder name says about a folder that was picked as the sync root: null, or what it looks like when it is a
// folder *inside* a sync root (picking "2026W" instead of its parent downloads everything again one level too deep).
function insideSyncRoot(name) {
  const n = String(name || '').trim();
  if (/^\d{4}[WS]$/.test(n)) return 'a semester folder';
  if (Object.values(SITE_DIR).includes(n)) return 'the subfolder of one site';
  if (Object.values(OTHER_DIR).includes(n) || n === STATE_DIR) return 'a folder of the sync root';
  if (/^[A-Z]{2,6}\d{4,8} \S/.test(n)) return 'a course folder';
  return null;
}

// The course folders live in the storage all sites share (in the browser) and in _sync/courses.json (so a new
// browser sees them too). What is on disk wins: the files are there.
async function loadCourses(env) {
  let stored = null; let onDisk = null;
  if (env.shared) { try { stored = await env.shared.get('courses', null); } catch (e) { stored = null; } }
  try { const text = await env.sink.readText(COURSES_FILE); if (text) onDisk = JSON.parse(text).courses; } catch (e) { onDisk = null; }
  return Object.assign({}, stored || {}, onDisk || {});
}
async function saveCourses(env, courses) {
  if (env.shared) await env.shared.set('courses', courses);
  if (env.sink.kind !== 'gmdownload') await env.sink.writeText(COURSES_FILE, JSON.stringify({ layout: LAYOUT, courses }, null, 1)); // the downloads folder cannot be read back
}

/* ---------------------------------------------------------------- files all sites write */
const CHANGES_HEAD = '# boku-sync change log\n\nNewest run first; every run names its site. NEW = first download or first version, UPDATED = changed on the site, RESTORED = re-downloaded, DATE = a date seen for the first time, CHANGED = a date moved or changed status, REMOVED = a date is no longer listed.\n\n';
const CHANGES_KEEP = 300; // run blocks
// Puts the block of one run ("## <date> — …") on top of the common change log.
async function writeChanges(sink, siteId, block) {
  const old = (await sink.readText(CHANGES_FILE).catch(() => null)) || CHANGES_HEAD;
  const [headPart, ...rest] = old.split(/\n(?=## )/);
  const blocks = rest.slice(0, CHANGES_KEEP - 1);
  const mine = block.replace(/^## /, `## ${SITE_DIR[siteId]} · `);
  await sink.writeText(CHANGES_FILE, `${headPart.trimEnd()}\n\n${mine}\n${blocks.length ? blocks.join('\n') : ''}`.replace(/\n{3,}/g, '\n\n'));
}
// _DEADLINES.md has one section per site; a run replaces its own section and keeps the others.
const DEADLINE_SITES = ['bokuonline', 'moodle'];
const sectionRe = () => /<!-- boku-sync:([a-z]+) -->\n([\s\S]*?)\n<!-- \/boku-sync:\1 -->/g;
function mergeDeadlines(old, siteId, md) {
  const sections = {};
  for (const m of String(old || '').matchAll(sectionRe())) sections[m[1]] = m[2];
  const lines = String(md).split('\n');
  const title = /^# /.test(lines[0]) ? lines.shift().slice(2) : 'Dates';
  sections[siteId] = `## ${SITE_DIR[siteId] || siteId}: ${title}\n${lines.join('\n').replace(/^(#{2,5}) /gm, '#$1 ').trimEnd()}`;
  const out = ['# Deadlines and dates', '', 'One section per site, rewritten by every sync run of that site.', ''];
  for (const id of [...DEADLINE_SITES, ...Object.keys(sections).filter((k) => !DEADLINE_SITES.includes(k))]) {
    if (sections[id]) out.push(`<!-- boku-sync:${id} -->`, sections[id], `<!-- /boku-sync:${id} -->`, '');
  }
  return out.join('\n');
}
async function writeDeadlines(sink, siteId, md) {
  const old = await sink.readText(DEADLINES_FILE).catch(() => null);
  await sink.writeText(DEADLINES_FILE, mergeDeadlines(old, siteId, md));
}

module.exports = { LAYOUT, SITE_DIR, OTHER_DIR, STATE_DIR, COURSES_FILE, CHANGES_FILE, DEADLINES_FILE, CHANGES_HEAD, CHANGES_KEEP, statePath,
  courseKey, defaultCourseFolder, insideSyncRoot, courseFolder, parseMoodleCourseName, normTitle, matchCourseByTitle, loadCourses, saveCourses,
  writeChanges, mergeDeadlines, writeDeadlines };
};

/* ====================================================================================== */
/* sites/moodle/core.js                                                                   */
/* ====================================================================================== */
__modules['sites/moodle/core.js'] = function (module, exports) {
/*
 * Moodle (BOKUlearn) core
 * =======================
 * Course discovery, page parsing, download planning, the course PDF ("<course> WebsiteData.pdf"), index and
 * change-log writing. Environment-independent: the browser part (ui.js) drives it through an `env`
 * object (fetchText/fetchHead/fetchBinary, parseHTML, storage,
 * sink, and for the PDF: deflate, loadFonts, decodeImage, cache).
 */

const U = __require('util.js');
const L = __require('layout.js');
const { sleep, pad2, nowIso, fmtDate, fmtBytes, hashString, sanitizeName, sanitizeFileName, splitExt, extOf, fileNameFromUrl, joinPath, isImageName, uniquePath, runPool, VERSION } = U;

const DEFAULT_CONFIG = {
  courseSelection: 'inprogress',   // 'inprogress' | 'all' | 'manual'
  courses: {},                     // courseId -> { enabled: bool|null, folder: string|null (path below the sync root) }
  fileNaming: 'module',            // 'module' | 'original' | 'both'
  sink: 'auto',                    // 'auto' | 'fsa' | 'receiver' | 'gmdownload'
  maxFileMB: 300,
  skipVideos: true,
  videoExtensions: ['mp4', 'mkv', 'mov', 'avi', 'webm', 'm4v', 'mp3', 'wav', 'm4a', 'flac', 'ogg', 'wmv'],
  skipInlineImages: true,          // images embedded in texts/labels/pages are not downloaded
  forums: 'all',                   // 'all' | 'announcements' | 'none'
  forumMaxDiscussions: 30,
  externalLinks: 'files',          // 'files' (download links that point to files) | 'none'
  sweepUnknownModules: true,       // scan view pages of other activity types for attachments
  quizInfo: true,                  // one overview .md per quiz/test (dates, rules, your attempts, grades) – never the questions
  deadlines: true,                 // collect calendar dates (quiz closes, assignments due, course events) into _DEADLINES.md and the course index
  coursePdf: true,                 // one '<course> WebsiteData.pdf' per course: the course page and every activity page (texts, images, links, posts, overviews)
  pdfImages: true,                 // embed the images of the course website in that PDF
  deepCheck: true,                 // re-check known files for updates on every run (HEAD requests)
  redownloadMissing: false,        // re-download files that were synced before but are missing locally
  concurrency: 2,
  autoSync: false,
  autoSyncHours: 12,
  ws: { token: null, userid: null, functions: null },
};

const FILE_EXTENSIONS = ['pdf', 'ppt', 'pptx', 'pps', 'ppsx', 'odp', 'doc', 'docx', 'odt', 'rtf', 'xls', 'xlsx', 'ods', 'csv',
  'txt', 'md', 'tex', 'bib', 'zip', 'rar', '7z', 'gz', 'tgz', 'tar', 'ipynb', 'epub', 'djvu', 'xml', 'json', 'r', 'py', 'm',
  'mat', 'sav', 'dta', 'svg', 'png', 'jpg', 'jpeg', 'gif', 'mp4', 'mp3', 'webm', 'mov', 'avi', 'mkv', 'm4a', 'wav', 'ogg'];
const MIME_EXT = {
  'application/pdf': 'pdf', 'application/vnd.ms-powerpoint': 'ppt', 'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/msword': 'doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.oasis.opendocument.text': 'odt', 'application/vnd.oasis.opendocument.presentation': 'odp',
  'application/vnd.oasis.opendocument.spreadsheet': 'ods', 'application/zip': 'zip', 'application/x-zip-compressed': 'zip',
  'application/x-rar-compressed': 'rar', 'application/x-7z-compressed': '7z', 'application/gzip': 'gz', 'text/csv': 'csv',
  'text/plain': 'txt', 'application/epub+zip': 'epub', 'image/png': 'png', 'image/jpeg': 'jpg', 'video/mp4': 'mp4', 'audio/mpeg': 'mp3',
};
// Activity types whose view page must not be fetched automatically (could start attempts / launches).
const NO_SWEEP_MODTYPES = ['lesson', 'lti', 'chat', 'bigbluebuttonbn', 'zoom', 'teams', 'subsection', 'label', 'forum', 'page',
  'book', 'assign', 'resource', 'folder', 'url', 'scorm', 'h5pactivity', 'attendance'];
const MOD_TAGS = { resource: 'File', folder: 'Folder', url: 'Link', page: 'Page', book: 'Book', assign: 'Assignment', forum: 'Forum',
  label: 'Text', quiz: 'Quiz', lesson: 'Lesson', workshop: 'Workshop', glossary: 'Glossary', wiki: 'Wiki', choice: 'Choice',
  feedback: 'Feedback', data: 'Database', scorm: 'Learning package', h5pactivity: 'Interactive content', lti: 'External tool', chat: 'Chat',
  survey: 'Survey', bigbluebuttonbn: 'Video conference', zoom: 'Video conference', subsection: 'Subsection', imscp: 'Content package',
  pdfannotator: 'PDF annotation', lightboxgallery: 'Gallery', publication: 'Publication', kalvidres: 'Video',
  opencast: 'Video', questionnaire: 'Questionnaire', attendance: 'Attendance', checklist: 'Checklist' };

/* ----------------------------------------------------------------------------- utils */

function fmtDay(d) { return fmtDate(d).slice(0, 10); }
function stripQuery(url) { return String(url).split('#')[0].split('?')[0]; }
function normalizeFileUrl(u) { // webservice file URL -> session URL, never keep tokens
  return String(u).replace('/webservice/pluginfile.php/', '/pluginfile.php/').replace(/([?&])token=[^&#]*&?/g, '$1').replace(/[?&]$/, '');
}
function sameStem(a, b) {
  const norm = (s) => sanitizeName(s).toLowerCase().replace(/[\s_\-]+/g, '');
  return norm(a) === norm(b);
}
function looksLikeFileUrl(url) {
  const ext = extOf(url);
  return !!ext && FILE_EXTENSIONS.includes(ext);
}
function decodeEntities(s, env) {
  if (!s || s.indexOf('&') === -1) return s || '';
  try { return env.parseHTML(`<!doctype html><body><div id="x">${s}</div>`).getElementById('x').textContent; }
  catch (e) { return s; }
}
function uniqueIn(used, folder, rel) { // uniqueness is checked on the full path, the relative part is returned
  const full = uniquePath(used, joinPath(folder, rel));
  return folder ? full.slice(folder.length + 1) : full;
}
function textOf(el, keepBadges = false) {
  if (!el) return '';
  const clone = el.cloneNode(true);
  clone.querySelectorAll(keepBadges ? '.accesshide, .visually-hidden, .sr-only, script, style' : '.accesshide, .visually-hidden, .sr-only, script, style, .badge, .activitybadge').forEach((n) => n.remove());
  return clone.textContent.replace(/\s+/g, ' ').trim();
}
function timeFromEl(el) { // <time data-timestamp="…" datetime="…"> (core/time_element, userdate_htmltime) → unix seconds or null
  if (!el) return null;
  const ts = Number(el.getAttribute('data-timestamp'));
  if (ts > 0) return ts;
  const dt = (el.getAttribute('datetime') || '').trim().replace(/([+-]\d{2})(\d{2})$/, '$1:$2'); // +0200 → +02:00 for Date.parse
  const ms = dt ? Date.parse(dt) : NaN;
  return isNaN(ms) ? null : Math.floor(ms / 1000);
}
function blockTextOf(el) { // like textOf, but with " · " between block-level parts (completion dropdowns, badge lists)
  if (!el) return '';
  const clone = el.cloneNode(true);
  clone.querySelectorAll('.accesshide, .visually-hidden, .sr-only, script, style').forEach((n) => n.remove());
  clone.querySelectorAll('div, p, li, h1, h2, h3, h4, h5, h6, dt, dd, tr, br').forEach((n) => n.insertAdjacentText('beforebegin', ' \u0001 '));
  return clone.textContent.replace(/\s+/g, ' ').split('\u0001').map((x) => x.trim()).filter(Boolean).join(' · ');
}
function escHtml(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function completionLabel(state) { // Moodle completion states: 0 incomplete, 1 complete, 2 complete (pass), 3 complete (fail)
  if (state === 1 || state === 2) return 'completed';
  if (state === 3) return 'completed (failed)';
  if (state === 0) return 'not completed';
  return '';
}

/* -------------------------------------------------------------------- html -> markdown */
function htmlToMarkdown(root, baseUrl) {
  if (!root) return '';
  const lines = [];
  let cur = '';
  const flush = () => { const t = cur.replace(/[ \t]+/g, ' ').split('\n').map((x) => x.trim()).join('\n').trim(); if (t) lines.push(t); cur = ''; };
  const abs = (href) => { try { return normalizeFileUrl(new URL(href, baseUrl).href); } catch (e) { return href; } };
  const walk = (node, ctx) => {
    if (node.nodeType === 3) { cur += node.nodeValue.replace(/\s+/g, ' '); return; }
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toLowerCase();
    const cls = node.getAttribute('class') || '';
    if (['script', 'style', 'noscript', 'button', 'svg', 'input', 'select', 'textarea', 'nav', 'form'].includes(tag)) return;
    if (/\b(accesshide|visually-hidden|sr-only|activity-actions|bulkselect|actions|dropdown-menu|hidden)\b/.test(cls)) return;
    if (node.getAttribute('aria-hidden') === 'true' || node.hidden) return;
    switch (tag) {
      case 'br': cur += '\n'; return;
      case 'hr': flush(); lines.push('---'); return;
      case 'img': {
        const alt = node.getAttribute('alt') || '';
        const src = node.getAttribute('src') || '';
        if (src && !src.startsWith('data:') && !/\/theme\/image\.php|\/pix\/|user\/icon|\/icon\//.test(src)) cur += ` ![${alt}](${abs(src)}) `;
        return;
      }
      case 'a': {
        const href = node.getAttribute('href');
        const before = cur; cur = '';
        for (const c of node.childNodes) walk(c, ctx);
        const text = cur.trim(); cur = before;
        if (href && !href.startsWith('#') && !href.startsWith('javascript:')) cur += text ? ` [${text}](${abs(href)}) ` : ` <${abs(href)}> `;
        else cur += text;
        return;
      }
      case 'strong': case 'b': { const b = cur; cur = ''; for (const c of node.childNodes) walk(c, ctx); const t = cur.trim(); cur = b + (t ? ` **${t}** ` : ''); return; }
      case 'em': case 'i': { const b = cur; cur = ''; for (const c of node.childNodes) walk(c, ctx); const t = cur.trim(); cur = b + (t ? ` *${t}* ` : ''); return; }
      case 'code': { if (ctx.pre) break; const b = cur; cur = ''; for (const c of node.childNodes) walk(c, ctx); const t = cur.trim(); cur = b + (t ? ` \`${t}\` ` : ''); return; }
      case 'pre': { flush(); lines.push('```'); lines.push(node.textContent.replace(/\s+$/, '')); lines.push('```'); return; }
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
        flush(); const b = cur; cur = ''; for (const c of node.childNodes) walk(c, ctx); const t = cur.trim(); cur = b;
        if (t) lines.push(`${'#'.repeat(Math.min(6, Number(tag[1]) + (ctx.headingOffset || 0)))} ${t}`); return;
      }
      case 'ul': case 'ol': {
        flush(); let i = 0;
        for (const li of node.children) {
          if (li.tagName.toLowerCase() !== 'li') { walk(li, ctx); continue; }
          i++; const b = cur; cur = '';
          const sub = [];
          for (const c of li.childNodes) {
            if (c.nodeType === 1 && /^(ul|ol)$/i.test(c.tagName)) { sub.push(c); continue; }
            walk(c, ctx);
          }
          const t = cur.replace(/[ \t]+/g, ' ').trim(); cur = b;
          lines.push(`${'  '.repeat(ctx.depth || 0)}${tag === 'ol' ? `${i}.` : '-'} ${t}`);
          for (const s of sub) { const before = lines.length; walk(s, { ...ctx, depth: (ctx.depth || 0) + 1 }); void before; }
        }
        return;
      }
      case 'table': {
        flush();
        const rows = [...node.querySelectorAll('tr')];
        rows.forEach((tr, ri) => {
          const cells = [...tr.children].map((td) => { const b = cur; cur = ''; for (const c of td.childNodes) walk(c, ctx); const t = cur.replace(/\s+/g, ' ').trim(); cur = b; return t.replace(/\|/g, '\\|'); });
          lines.push(`| ${cells.join(' | ')} |`);
          if (ri === 0) lines.push(`| ${cells.map(() => '---').join(' | ')} |`);
        });
        return;
      }
      case 'blockquote': { flush(); const b = lines.length; for (const c of node.childNodes) walk(c, ctx); flush(); for (let i = b; i < lines.length; i++) lines[i] = `> ${lines[i]}`; return; }
      case 'p': case 'div': case 'section': case 'article': case 'li': case 'tr': case 'header': case 'footer': case 'dd': case 'dt': case 'figure': case 'figcaption': case 'details': case 'summary':
        flush(); for (const c of node.childNodes) walk(c, ctx); flush(); return;
      default: break;
    }
    for (const c of node.childNodes) walk(c, ctx);
  };
  walk(root, {});
  flush();
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trim();
}

function pluginfileLinksIn(root, baseUrl) { // [{url, text}]
  const out = []; const seen = new Set();
  if (!root) return out;
  for (const a of root.querySelectorAll('a[href]')) {
    let href = a.getAttribute('href') || '';
    if (!/pluginfile\.php\//.test(href)) continue;
    try { href = normalizeFileUrl(new URL(href, baseUrl).href); } catch (e) { continue; }
    const key = stripQuery(href);
    if (seen.has(key)) continue; seen.add(key);
    out.push({ url: href, text: textOf(a) });
  }
  return out;
}
// Returns the redirect target ('' if unknown) when an HTML file is only a stub of a web page package, else null.
function webPackageTarget(html) {
  if (!html || html.length > 16384) return null;
  const m = /<meta[^>]+http-equiv=["']?refresh["']?[^>]*content=["'][^"']*?url=([^"'\s>]+)/i.exec(html);
  if (m) return m[1];
  if (/<frameset[\s>]/i.test(html)) return '';
  const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (text.length < 40 && (/<iframe[\s>]/i.test(html) || /location\.(href|replace)/.test(html) || html.length < 1024)) return '';
  return null;
}
function isJunkPluginfile(url) {
  return /\/(user\/icon|core_admin\/logo|core_admin\/logocompact|theme\/|core_h5p\/|core_question\/|badges\/|user\/draft)\//.test(url) || /\/pluginfile\.php\/\d+\/user\//.test(url);
}

/* ------------------------------------------------------------------ moodle access */
class SessionExpiredError extends Error { constructor() { super('Moodle session expired – please log in again and restart the sync.'); this.name = 'SessionExpiredError'; } }
const withRetry = U.withRetry;
class NoAccessError extends Error { constructor(what) { super(`no access${what ? ` (${what})` : ''} – enrolment required or content restricted`); this.name = 'NoAccessError'; } }

function encodeWsParams(params, value, prefix) {
  if (Array.isArray(value)) value.forEach((v, i) => encodeWsParams(params, v, `${prefix}[${i}]`));
  else if (value && typeof value === 'object') Object.keys(value).forEach((k) => encodeWsParams(params, value[k], prefix ? `${prefix}[${k}]` : k));
  else if (value !== undefined && value !== null) params.append(prefix, String(value));
}

function makeMoodle(env, config) {
  const root = env.wwwroot.replace(/\/+$/, '');
  const url = (path) => (/^https?:\/\//i.test(path) ? path : `${root}/${String(path).replace(/^\/+/, '')}`);
  const isOwnUrl = (u) => String(u).startsWith(root + '/');
  const checkSession = (res) => {
    if (!res) return;
    if (res.url && /\/enrol\/index\.php/.test(res.url)) throw new NoAccessError('redirected to enrolment page');
    if (res.url && /\/login\/(index\.php|$)/.test(res.url) && !/\/login\/token\.php/.test(res.url)) throw new SessionExpiredError();
    if (typeof res.text === 'string' && res.text.length < 400000 && /<body[^>]*\bid="page-login-index"/.test(res.text)) throw new SessionExpiredError();
  };

  async function getText(path, opts = {}) {
    const res = await env.fetchText(url(path), opts);
    if (!opts.external) checkSession(res);
    return res;
  }
  async function getDoc(path, opts = {}) {
    const res = await getText(path, opts);
    if (res.status >= 400) throw new Error(`HTTP ${res.status} for ${path}`);
    return { doc: env.parseHTML(res.text), res };
  }
  async function head(path, opts = {}) {
    const res = await env.fetchHead(url(path), opts);
    if (!opts.external) checkSession(res);
    return res;
  }
  async function ajax(method, args) {
    if (!env.sesskey) throw new Error('No sesskey available for AJAX call');
    const res = await env.fetchText(url(`lib/ajax/service.php?sesskey=${encodeURIComponent(env.sesskey)}&info=${method}`), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([{ index: 0, methodname: method, args }]),
    });
    checkSession(res);
    if (res.status !== 200) throw new Error(`AJAX ${method}: HTTP ${res.status}`);
    let arr; try { arr = JSON.parse(res.text); } catch (e) { throw new Error(`AJAX ${method}: invalid JSON`); }
    const r = Array.isArray(arr) ? arr[0] : arr;
    if (!r || r.error) throw new Error(`AJAX ${method}: ${(r && r.exception && (r.exception.message || r.exception.errorcode)) || (r && typeof r.error === 'string' ? r.error : 'error')}`);
    return r.data;
  }
  async function ws(fn, args, tokenOverride) {
    const token = tokenOverride || (config.ws && config.ws.token);
    if (!token) throw new Error('No web service token');
    const params = new URLSearchParams();
    params.set('wstoken', token); params.set('wsfunction', fn); params.set('moodlewsrestformat', 'json');
    encodeWsParams(params, args || {}, '');
    const res = await env.fetchText(url('webservice/rest/server.php'), {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: params.toString(),
    });
    if (res.status !== 200) throw new Error(`WS ${fn}: HTTP ${res.status}`);
    let data; try { data = JSON.parse(res.text); } catch (e) {
      const i = res.text.search(/[\[{]/);
      try { data = JSON.parse(i >= 0 ? res.text.slice(i) : ''); } catch (e2) { throw new Error(`WS ${fn}: invalid JSON (${res.text.slice(0, 80).replace(/\s+/g, ' ')})`); }
    }
    if (data && data.exception) { const err = new Error(`WS ${fn}: ${data.message || data.errorcode}`); err.errorcode = data.errorcode; throw err; }
    return data;
  }
  const hasWs = () => !!(config.ws && config.ws.token);
  const wsHas = (fn) => hasWs() && (!config.ws.functions || config.ws.functions.includes(fn));
  // Convert a webservice file URL to the normal session URL and strip tokens.
  const sessionFileUrl = normalizeFileUrl;
  return { root, url, isOwnUrl, getText, getDoc, head, ajax, ws, hasWs, wsHas, sessionFileUrl };
}

/* --------------------------------------------------------------- token acquisition */
async function obtainTokenViaLaunch(moodle) {
  // Works when the site allows app login "via a browser window" (typical for SSO sites) or right after login.
  const passport = `${Math.random()}`.slice(2, 12) + '.' + `${Math.random()}`.slice(2, 8);
  const res = await moodle.getText(`admin/tool/mobile/launch.php?service=moodle_mobile_app&passport=${passport}&urlscheme=moodlemobile&confirmed=1`);
  const m = /moodlemobile:\/\/token=([A-Za-z0-9+/=]+)/.exec(res.text);
  if (!m) {
    const err = /class="errormessage">([^<]*)/.exec(res.text);
    throw new Error(`Launch page gave no token${err ? ` (${err[1].trim()})` : ''}`);
  }
  let decoded;
  try { decoded = (typeof atob === 'function' ? atob(m[1]) : Buffer.from(m[1], 'base64').toString('utf8')); } catch (e) { throw new Error('Could not decode token'); }
  const parts = decoded.split(':::');
  if (parts.length < 2 || !/^[a-f0-9]{32}$/.test(parts[1])) throw new Error('Unexpected token format');
  return parts[1];
}
async function obtainTokenViaPassword(moodle, username, password) {
  const body = new URLSearchParams({ username, password, service: 'moodle_mobile_app' }).toString();
  const res = await moodle.getText('login/token.php', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  let data; try { data = JSON.parse(res.text); } catch (e) { throw new Error('token.php returned no JSON'); }
  if (!data.token) throw new Error(data.error || data.errorcode || 'No token returned');
  return data.token;
}
async function validateToken(moodle, token) {
  const info = await moodle.ws('core_webservice_get_site_info', {}, token);
  return { token, userid: info.userid, username: info.username, sitename: info.sitename, release: info.release,
    functions: (info.functions || []).map((f) => f.name) };
}

/* ------------------------------------------------------------------ course discovery */
function classifyCourse(c, now = Date.now() / 1000) {
  if (c.startdate && c.startdate > now) return 'future';
  if (c.enddate && c.enddate < now) return 'past';
  return 'inprogress';
}
async function listCourses(ctx) {
  const { moodle, env, config } = ctx;
  const normalize = (c) => ({
    id: Number(c.id), fullname: decodeEntities(c.fullname || c.displayname || c.shortname || `Course ${c.id}`, env).trim(),
    shortname: decodeEntities(c.shortname || '', env).trim(), startdate: c.startdate || 0, enddate: c.enddate || 0,
    hidden: !!c.hidden, category: decodeEntities(c.coursecategory || '', env), url: c.viewurl || moodle.url(`course/view.php?id=${c.id}`),
  });
  const errors = [];
  let empty = null;
  for (const classification of ['allincludinghidden', 'all']) {
    try {
      const data = await moodle.ajax('core_course_get_enrolled_courses_by_timeline_classification', { offset: 0, limit: 0, classification, sort: 'fullname' });
      if (data && Array.isArray(data.courses) && data.courses.length) return { courses: data.courses.map(normalize), source: 'ajax' };
      if (data && Array.isArray(data.courses)) empty = { courses: [], source: 'ajax' };
    } catch (e) { errors.push(e.message); if (e instanceof SessionExpiredError) throw e; }
  }
  if (moodle.hasWs() && config.ws.userid) {
    try {
      const data = await moodle.ws('core_enrol_get_users_courses', { userid: config.ws.userid });
      if (Array.isArray(data)) return { courses: data.map(normalize), source: 'ws' };
    } catch (e) { errors.push(e.message); }
  }
  // DOM fallback: course links on the dashboard and "My courses" pages.
  const found = new Map();
  for (const page of ['my/courses.php', 'my/', 'course/index.php']) {
    try {
      const { doc } = await moodle.getDoc(page);
      for (const a of doc.querySelectorAll('a[href*="course/view.php?id="]')) {
        const m = /course\/view\.php\?id=(\d+)/.exec(a.getAttribute('href'));
        const name = textOf(a);
        if (m && name && !found.has(Number(m[1]))) found.set(Number(m[1]), normalize({ id: m[1], fullname: name }));
      }
    } catch (e) { errors.push(e.message); }
    if (found.size) break;
  }
  if (found.size) return { courses: [...found.values()], source: 'dom' };
  if (empty) return empty;
  throw new Error(`Could not list courses: ${errors.join('; ')}`);
}
function selectCourses(courses, config) {
  const mode = config.courseSelection || 'inprogress';
  return courses.filter((c) => {
    const pref = config.courses && config.courses[c.id];
    if (pref && pref.enabled === true) return true;
    if (pref && pref.enabled === false) return false;
    if (mode === 'manual') return false;
    if (mode === 'all') return true;
    return !c.hidden && classifyCourse(c) === 'inprogress';
  });
}

/* ------------------------------------------------------------- course page parsing */
function parseCoursePageDom(doc, baseUrl) {
  const sections = [];
  const decodeAttr = (s) => { try { const t = doc.createElement('textarea'); t.innerHTML = s; return t.value; } catch (e) { return s; } }; // Moodle escapes data-sectionname twice
  const byEl = new Map();
  for (const li of doc.querySelectorAll('li.section')) {
    const numAttr = li.getAttribute('data-number') ?? li.getAttribute('data-sectionid');
    const idm = /section-(\d+)/.exec(li.id || '');
    const number = numAttr != null && numAttr !== '' ? Number(numAttr) : (idm ? Number(idm[1]) : null);
    const id = li.getAttribute('data-id') ? Number(li.getAttribute('data-id')) : null;
    // The title element first; in Moodle 4.x the whole header carries data-for="section_title" and would add the collapse controls.
    const nameEl = li.querySelector('.sectionname, h3.section-title, .section-title') || li.querySelector('[data-for="section_title"] a[href], [data-for="section_title"]');
    const attrName = li.getAttribute('data-sectionname') || '';
    const name = (attrName.indexOf('&') >= 0 ? decodeAttr(attrName) : attrName) || textOf(nameEl) || (li.getAttribute('aria-label') || '').trim() || (number != null ? `Section ${number}` : 'Section');
    const summaryEl = li.querySelector('.summarytext, .summary');
    const availEl = li.querySelector('.section_availability, .section-availability');
    const parentAct = li.parentElement && li.parentElement.closest('li.activity');
    const parentSecEl = parentAct ? parentAct.closest('li.section') : null;
    const sec = { id, number, name, summaryHtml: summaryEl ? summaryEl.innerHTML : '', summaryEl, isSummaryOnly: li.classList.contains('section-summary'),
      availabilityHtml: availEl && textOf(availEl) ? availEl.innerHTML : '', current: li.classList.contains('current'),
      parentEl: parentSecEl, parentCmEl: parentAct, el: li, cms: [] };
    sections.push(sec); byEl.set(li, sec);
  }
  for (const sec of sections) { sec.parentNumber = sec.parentEl && byEl.get(sec.parentEl) ? byEl.get(sec.parentEl).number : null; sec.parentId = sec.parentEl && byEl.get(sec.parentEl) ? byEl.get(sec.parentEl).id : null; }
  for (const li of doc.querySelectorAll('li.activity')) {
    const secEl = li.closest('li.section'); const sec = secEl ? byEl.get(secEl) : null;
    if (!sec) continue;
    const mt = /\bmodtype_([a-z0-9_]+)/.exec(li.className || '');
    const idm = /module-(\d+)/.exec(li.id || '');
    const id = li.getAttribute('data-id') ? Number(li.getAttribute('data-id')) : (idm ? Number(idm[1]) : null);
    const a = li.querySelector('.activityname a[href], .activity-instance a[href], .activityinstance a[href], a.aalink[href]');
    const item = li.querySelector('.activity-item');
    const nameEl = li.querySelector('.instancename') || li.querySelector('.activityname');
    const name = textOf(nameEl) || (item && item.getAttribute('data-activityname')) || '';
    const descEl = li.querySelector('.activity-description, .contentafterlink');
    const altEl = li.querySelector('.activity-altcontent, .contentwithoutlink');
    const modname = mt ? mt[1] : 'unknown';
    // Extras shown on the course page: restriction text, completion state, file type badge, activity dates.
    const availEl = li.querySelector('.availabilityinfo, [data-region="availabilityinfo"], .isrestricted');
    const complEl = li.querySelector('[data-region="completion-info"], .activity-completion, .autocompletion, .togglecompletion');
    const datesEl = li.querySelector('[data-region="activity-dates"], .activity-dates');
    const badgeEl = li.querySelector('.activitybadge');
    let completionState = null;
    if (complEl) {
      if (complEl.querySelector('[data-toggletype="manual:undo"], img[src*="completion-auto-y"], img[src*="completion-manual-y"], img[src*="completion-auto-pass"]')) completionState = 1;
      else if (complEl.querySelector('img[src*="completion-auto-fail"]')) completionState = 3;
      else if (complEl.querySelector('[data-toggletype="manual:mark-done"], img[src*="completion-auto-n"], img[src*="completion-manual-n"]')) completionState = 0;
      else {
        const rules = [...complEl.querySelectorAll('.automatic-completion-conditions > *')];
        if (rules.length) completionState = rules.some((x) => /alert-danger/.test(x.className)) ? 3 : (rules.every((x) => /alert-success/.test(x.className)) ? 1 : 0);
        else {
          const btn = complEl.querySelector('.completion-dropdown button, button.dropdown-toggle');
          const label = textOf(btn, true);
          if (btn && /btn-success/.test(btn.className)) completionState = 1;
          else if (/^(erledigt|done|completed|abgeschlossen|fertig)$/i.test(label)) completionState = 1;
          else if (/^(zu erledigen|to do|offen|nicht abgeschlossen)$/i.test(label)) completionState = 0;
        }
      }
    }
    const completionText = complEl && !complEl.querySelector('[data-toggletype]') ? blockTextOf(complEl) : ''; // the manual button is a label, not a status
    sec.cms.push({ id, modname, name: name || (modname === 'label' ? 'Text' : `Activity ${id}`), url: a ? new URL(a.getAttribute('href'), baseUrl).href : null,
      descriptionHtml: descEl ? descEl.innerHTML : '', labelHtml: modname === 'label' && altEl ? altEl.innerHTML : '',
      descriptionEl: descEl, labelEl: modname === 'label' ? altEl : null, inlineHtml: modname === 'folder' ? li.innerHTML : '',
      uservisible: !!(a || modname === 'label' || modname === 'subsection') && !li.classList.contains('dimmed'), restricted: !!availEl,
      availabilityHtml: availEl ? availEl.innerHTML : '', completionText, completionState,
      datesHtml: datesEl ? datesEl.innerHTML : '', badge: badgeEl ? (badgeEl.textContent || '').replace(/\s+/g, ' ').trim() : '', el: li });
  }
  return sections;
}

/* -------------------------------------------------------------- structure collection */
// Result: { sections: [{ id, number, name, summaryHtml, parentId, cms: [cm], uservisible }], mode }
async function collectCourseStructure(ctx, course) {
  const { moodle, env, config } = ctx;
  if (moodle.wsHas('core_course_get_contents')) {
    try { return await collectViaWs(ctx, course); }
    catch (e) { ctx.log('warn', `${course.fullname}: web service failed (${e.message}), falling back to page parsing`); }
  }
  return collectViaScrape(ctx, course);
}

async function collectViaWs(ctx, course) {
  const { moodle, env } = ctx;
  const data = await moodle.ws('core_course_get_contents', { courseid: course.id, options: [{ name: 'includestealthmodules', value: 1 }] });
  if (!Array.isArray(data)) throw new Error('unexpected response');
  const sections = data.map((s, i) => ({
    id: Number(s.id), number: s.section != null ? s.section : 99 + i, name: decodeEntities(s.name, env).trim() || (s.section != null ? `Section ${s.section}` : 'Other activities'), summaryHtml: s.summary || '',
    uservisible: s.uservisible !== false, component: s.component || null, itemid: s.itemid || null, parentId: null, availabilityHtml: s.availabilityinfo || '',
    cms: (s.modules || []).map((m) => ({
      id: Number(m.id), modname: m.modname, name: decodeEntities(m.name, env), url: m.url || null, instance: m.instance, contextid: m.contextid,
      descriptionHtml: m.description || '', labelHtml: m.modname === 'label' ? (m.description || '') : '',
      uservisible: m.uservisible !== false, restricted: !!m.availabilityinfo, contents: m.contents || null, contentsinfo: m.contentsinfo || null,
      customdata: m.customdata, noviewlink: !!m.noviewlink,
      completionState: m.completiondata && m.completiondata.state != null ? Number(m.completiondata.state) : null,
      tracked: m.completiondata && m.completiondata.istrackeduser != null ? !!m.completiondata.istrackeduser : null,
      completionText: m.completiondata && Array.isArray(m.completiondata.details) ? m.completiondata.details.map((d) => `${d.rulevalue && d.rulevalue.status ? 'Done' : 'To do'}: ${decodeEntities((d.rulevalue && d.rulevalue.description) || d.rulename || '', env)}`).join(', ') : '',
      datesHtml: Array.isArray(m.dates) ? m.dates.map((d) => `<div><strong>${escHtml(d.label)}</strong> ${fmtDate(d.timestamp)}</div>`).join('') : '',
      availabilityHtml: m.availabilityinfo || '', badge: '',
    })),
  }));
  // Delegated sections (Moodle 4.5+ subsections): link to the parent section.
  const byItem = new Map();
  for (const s of sections) for (const cm of s.cms) if (cm.modname === 'subsection') {
    let sid = null; try { sid = Number(JSON.parse(cm.customdata || '{}').sectionid); } catch (e) { /* ignore */ }
    byItem.set(`inst:${cm.instance}`, s); if (sid) byItem.set(`sid:${sid}`, s);
    cm.delegateSectionId = sid || null;
  }
  for (const s of sections) {
    if (s.component === 'mod_subsection') {
      const parent = byItem.get(`sid:${s.id}`) || byItem.get(`inst:${s.itemid}`);
      if (parent) s.parentId = parent.id;
    }
  }
  return { sections, mode: 'ws' };
}

async function collectViaScrape(ctx, course) {
  const { moodle, env, config } = ctx;
  let state = null;
  try {
    const raw = await moodle.ajax('core_courseformat_get_state', { courseid: course.id });
    state = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch (e) { if (e instanceof SessionExpiredError) throw e; ctx.log('debug', `${course.fullname}: no course state API (${e.message})`); }

  const { doc } = await moodle.getDoc(`course/view.php?id=${course.id}`);
  if (!course.category) { // category path from the breadcrumb when the course listing did not provide one
    const crumbs = [...doc.querySelectorAll('#page-navbar .breadcrumb-item, .breadcrumb .breadcrumb-item')].map((x) => textOf(x)).filter(Boolean);
    if (crumbs.length) course.category = crumbs.join(' › ');
  }
  const domSections = parseCoursePageDom(doc, moodle.root);
  const domByNumber = new Map(domSections.map((s) => [s.number, s]));
  const domById = new Map(domSections.filter((s) => s.id != null).map((s) => [s.id, s]));

  let sections;
  if (state && Array.isArray(state.section) && Array.isArray(state.cm)) {
    const cmById = new Map(state.cm.map((c) => [Number(c.id), c]));
    sections = state.section.map((s) => ({
      id: Number(s.id), number: s.number, name: decodeEntities(s.title || s.rawtitle || `Section ${s.number}`, env), summaryHtml: '',
      uservisible: true, parentId: s.parentsectionid ? Number(s.parentsectionid) : null, component: s.component || null, sectionurl: s.sectionurl || null, hasRestrictions: !!s.hasrestrictions, current: !!s.current, availabilityHtml: '',
      cms: (s.cmlist || []).map((cid) => cmById.get(Number(cid))).filter(Boolean).map((c) => ({
        id: Number(c.id), modname: c.module, name: decodeEntities(c.name, env), url: c.url || null, descriptionHtml: '', labelHtml: '',
        uservisible: c.uservisible !== false, restricted: !!c.hascmrestrictions, delegateSectionId: c.delegatesectionid ? Number(c.delegatesectionid) : null,
        completionState: c.completionstate != null ? Number(c.completionstate) : null, tracked: c.istrackeduser != null ? !!c.istrackeduser : null, completionText: '', availabilityHtml: '', datesHtml: '', badge: '',
      })),
    }));
    // Merge descriptions / label text and summaries from the DOM; fetch sections that are not rendered on the main page.
    for (const sec of sections) {
      let dsec = domById.get(sec.id) || domByNumber.get(sec.number);
      if ((!dsec || dsec.isSummaryOnly) && sec.cms.length) {
        const target = sec.sectionurl || moodle.url(`course/view.php?id=${course.id}&section=${sec.number}`);
        try {
          const { doc: sdoc } = await moodle.getDoc(target);
          const ss = parseCoursePageDom(sdoc, moodle.root);
          dsec = ss.find((x) => x.id === sec.id) || ss.find((x) => x.number === sec.number) || dsec;
        } catch (e) { ctx.log('warn', `${course.fullname}: could not load section "${sec.name}" (${e.message})`); }
      }
      if (!dsec) continue;
      sec.summaryHtml = dsec.summaryHtml || ''; sec.availabilityHtml = dsec.availabilityHtml || '';
      const dcm = new Map(dsec.cms.map((c) => [c.id, c]));
      for (const cm of sec.cms) {
        const d = dcm.get(cm.id); if (!d) continue;
        cm.descriptionHtml = d.descriptionHtml; cm.labelHtml = d.labelHtml; cm.url = cm.url || d.url; cm.inlineHtml = d.inlineHtml || '';
        cm.availabilityHtml = d.availabilityHtml || ''; cm.completionText = d.completionText || ''; if (cm.completionState == null) cm.completionState = d.completionState; cm.datesHtml = d.datesHtml || ''; cm.badge = d.badge || '';
      }
    }
  } else {
    // Old Moodle (< 4.0): DOM only. Load "summary only" sections (one-section-per-page layouts).
    sections = [];
    for (const dsec of domSections) {
      let src = dsec;
      if (dsec.isSummaryOnly && dsec.number != null) {
        try {
          const { doc: sdoc } = await moodle.getDoc(`course/view.php?id=${course.id}&section=${dsec.number}`);
          const ss = parseCoursePageDom(sdoc, moodle.root).filter((x) => !x.isSummaryOnly);
          src = ss.find((x) => x.number === dsec.number) || ss[0] || dsec;
        } catch (e) { ctx.log('warn', `${course.fullname}: could not load section ${dsec.number} (${e.message})`); }
      }
      sections.push({ id: src.id != null ? src.id : -(dsec.number + 1), number: src.number, name: src.name, summaryHtml: src.summaryHtml, uservisible: true, availabilityHtml: src.availabilityHtml || '', current: !!src.current,
        parentId: dsec.parentId != null ? dsec.parentId : (dsec.parentNumber != null ? -(dsec.parentNumber + 1) : null), cms: src.cms.map((c) => ({ ...c })) });
    }
  }
  return { sections, mode: 'scrape' };
}

/* ------------------------------------------------------------- folders and naming */
// Where a course goes in the sync root: the course of a course (LV) ("ABCD1234 Example course (VO) - 2026W")
// into the Moodle subfolder of the folder that course shares with BOKUonline and Bokuwiese, any other course
// below "Moodle (other courses)". A folder set in the settings is taken as it is (a path below the sync root).
function courseFolderFor(course, config, courses) {
  const label = sanitizeName(course.fullname || course.shortname || `Course ${course.id}`);
  const pref = config && config.courses && config.courses[course.id];
  const own = pref && pref.folder ? String(pref.folder).split(/[\\/]+/).map((p) => p.trim()).filter((p) => p && p !== '.' && p !== '..').map((p) => sanitizeName(p)).join('/') : '';
  if (own) return { label, folder: own };
  const lv = L.parseMoodleCourseName(course.fullname);
  if (lv) return { label, folder: joinPath(L.courseFolder(courses || {}, lv), L.SITE_DIR.moodle) };
  return { label, folder: joinPath(L.OTHER_DIR.moodle, label) };
}
const inCourse = (course, path) => (path.startsWith(`${course.folder}/`) ? path.slice(course.folder.length + 1) : path); // path relative to the course's Moodle folder
function assignFolders(ctx, course, sections) {
  const byId = new Map(sections.map((s) => [s.id, s]));
  Object.assign(course, courseFolderFor(course, ctx.config, ctx.courses)); // course.folder, course.label
  const folderOf = (sec, depth = 0) => {
    if (sec.folder) return sec.folder;
    const parent = sec.parentId != null ? byId.get(sec.parentId) : null;
    if (parent && depth < 5) sec.folder = joinPath(folderOf(parent, depth + 1), sanitizeName(sec.name));
    else sec.folder = `${pad2(sec.number != null ? sec.number : 0)} ${sanitizeName(sec.name)}`;
    return sec.folder;
  };
  sections.forEach((s) => folderOf(s));
}
function nameForFile(ctx, cm, filename) {
  const clean = sanitizeFileName(filename || 'file');
  const mode = ctx.config.fileNaming || 'module';
  if (mode === 'original' || !cm || !cm.name) return clean;
  const { stem, ext } = splitExt(clean);
  let modName = sanitizeName(cm.name);
  if (ext && modName.toLowerCase().endsWith(`.${ext}`)) modName = modName.slice(0, -(ext.length + 1));
  if (sameStem(modName, stem)) return clean;
  if (mode === 'both') return ext ? `${modName} - ${stem}.${ext}` : `${modName} - ${stem}`;
  return ext ? `${modName}.${ext}` : `${modName} - ${stem}`;
}
const modTag = (modname) => MOD_TAGS[modname] || (modname ? modname.charAt(0).toUpperCase() + modname.slice(1) : 'Activity');

/* --------------------------------------------------------------- module handlers */
// Each handler returns { items: [item], entry } where
//   item  = { kind: 'file'|'text', path, url?, external?, size?, mtime?, text?, title?, cmId }
//   entry = { cm, tag, title, link, desc, files: [path], notes: [string], children?: [...] }

function fileItem(ctx, course, section, cm, path, url, extra = {}) {
  return { kind: 'file', cmId: cm ? cm.id : null, path: joinPath(course.folder, section.folder, path), url, size: extra.size != null ? Number(extra.size) : null,
    mtime: extra.mtime || null, external: !!extra.external, source: extra.source || (cm ? cm.modname : 'section') };
}
function textItem(course, section, cm, path, text, extra = {}) {
  return { kind: 'text', cmId: cm ? cm.id : null, path: joinPath(course.folder, section.folder, path), text, source: extra.source || (cm ? cm.modname : 'section'), mtime: extra.mtime || null };
}
function entryFor(cm, extra = {}) {
  return { cm, tag: modTag(cm.modname), title: cm.name, link: cm.url, desc: extra.desc || '', files: extra.files || [], notes: extra.notes || [], links: extra.links || [], info: extra.info || [],
    descHtml: extra.descHtml != null ? extra.descHtml : (cm.descriptionHtml || (cm.modname === 'label' ? cm.labelHtml : '') || ''), parts: [] }; // descHtml/parts feed the course PDF
}
function shouldSkipFile(ctx, name, size) {
  const ext = extOf(name);
  if (ctx.config.skipVideos && (ctx.config.videoExtensions || []).includes(ext)) return `skipped video/audio (${ext})`;
  if (size != null && ctx.config.maxFileMB && size > ctx.config.maxFileMB * 1024 * 1024) return `skipped, larger than ${ctx.config.maxFileMB} MB (${fmtBytes(size)})`;
  return null;
}
// Collect pluginfile links embedded in rich text (labels, descriptions, pages) into file items.
function embeddedFiles(ctx, course, section, cm, rootEl, subfolder, entry, used) {
  const items = [];
  if (!rootEl) return items;
  for (const { url, text } of pluginfileLinksIn(rootEl, ctx.moodle.root)) {
    if (isJunkPluginfile(url)) continue;
    const fname = fileNameFromUrl(url) || sanitizeName(text) || 'file';
    if (ctx.config.skipInlineImages && isImageName(fname)) continue;
    const skip = shouldSkipFile(ctx, fname, null);
    if (skip) { entry.notes.push(`${fname}: ${skip}`); continue; }
    const rel = uniqueIn(used, section.folder, joinPath(subfolder, sanitizeFileName(fname)));
    items.push(fileItem(ctx, course, section, cm, rel, url, { source: `${cm ? cm.modname : 'section'}-embedded` }));
    entry.files.push(joinPath(section.folder, rel));
  }
  return items;
}
async function getCmDoc(ctx, cm, path) { // module page fetch with one retry if another page came back
  let r = await ctx.moodle.getDoc(path);
  const ok = (d) => !d.body || !/\bcmid-\d+\b/.test(d.body.className) || d.body.classList.contains(`cmid-${cm.id}`);
  if (!ok(r.doc) || (r.doc.body && /^page-course-view/.test(r.doc.body.id || ''))) { await sleep(500); r = await ctx.moodle.getDoc(path); }
  return r;
}
function parseEl(ctx, html) {
  if (!html) return null;
  return ctx.env.parseHTML(`<!doctype html><body><div id="r">${html}</div>`).getElementById('r');
}
function descriptionMd(ctx, cm) {
  const el = parseEl(ctx, cm.descriptionHtml || cm.labelHtml);
  return el ? htmlToMarkdown(el, ctx.moodle.root) : '';
}
async function resolveResourceFile(ctx, cm) { // -> { url, filename, size, mtime } via session
  const { moodle } = ctx;
  const base = `mod/resource/view.php?id=${cm.id}`;
  try {
    const res = await moodle.head(`${base}&redirect=1`);
    if (res.status < 400 && /\/pluginfile\.php\//.test(res.url)) {
      const h = res.headers || {};
      return { url: res.url, filename: fileNameFromUrl(res.url), size: h['content-length'] ? Number(h['content-length']) : null,
        mtime: h['last-modified'] ? Math.floor(new Date(h['last-modified']).getTime() / 1000) : null };
    }
  } catch (e) { if (e instanceof SessionExpiredError) throw e; }
  const { doc } = await getCmDoc(ctx, cm, `${base}&forceview=1`);
  const cand = doc.querySelector('.resourceworkaround a[href], #resourceobject[src], #resourceobject[data], object[data], iframe[src], img.resourceimage[src], video source[src], audio source[src], a[href*="pluginfile.php"]');
  const href = cand && (cand.getAttribute('href') || cand.getAttribute('src') || cand.getAttribute('data'));
  if (!href) throw new Error('could not find the file of this resource');
  const url = new URL(href, moodle.root).href;
  let size = null, mtime = null;
  try { const h = (await moodle.head(url)).headers || {}; size = h['content-length'] ? Number(h['content-length']) : null; mtime = h['last-modified'] ? Math.floor(new Date(h['last-modified']).getTime() / 1000) : null; } catch (e) { /* ignore */ }
  return { url, filename: fileNameFromUrl(url), size, mtime };
}

/* ------------------------------------------------------- module page parsers (pure) */
// Intro, dates and completion of a module view page: Moodle 4.x activity header, 3.x generalbox intro.
function parseActivityHeader(doc, baseUrl) {
  // Moodle 4.x renders the activity header (description, dates, completion) as a sibling of div[role="main"] inside #region-main.
  const main = doc.querySelector('#region-main') || doc.querySelector('div[role="main"]') || doc.body;
  const header = main.querySelector('.activity-header') || main;
  const introEl = header.querySelector('.activity-description, #intro') || main.querySelector('#intro, [data-region="intro"], .box.generalbox.intro');
  const datesEl = header.querySelector('[data-region="activity-dates"], .activity-dates') || main.querySelector('[data-region="activity-dates"], .activity-dates');
  const complEl = header.querySelector('[data-region="completion-info"]') || main.querySelector('[data-region="completion-info"]');
  let dates = [];
  if (datesEl) {
    dates = [...datesEl.querySelectorAll('div')].filter((d) => d.querySelector('strong') && !d.querySelector('div')).map((d) => textOf(d)).filter(Boolean);
    if (!dates.length && textOf(datesEl)) dates = [textOf(datesEl)];
  }
  const introClone = introEl ? introEl.cloneNode(true) : null;
  if (introClone) introClone.querySelectorAll('[data-region="activity-dates"], .activity-dates, [data-region="activity-information"]').forEach((x) => x.remove());
  // Manual completion renders a button ("Als erledigt kennzeichnen" / "Erledigt"): report the state, not the button label.
  const completionText = !complEl ? '' : complEl.querySelector('[data-toggletype="manual:mark-done"]') ? 'not completed (manual)' : complEl.querySelector('[data-toggletype="manual:undo"]') ? 'completed (manual)' : blockTextOf(complEl);
  return { main, introEl, introMd: introClone ? htmlToMarkdown(introClone, baseUrl) : '', dates, completionText };
}

function introHtmlOf(ctx, h) { // cleaned HTML of an activity description (for the course PDF)
  if (!h || !h.introEl) return '';
  const el = parseEl(ctx, h.introEl.innerHTML); if (!el) return '';
  el.querySelectorAll('[data-region="activity-dates"], .activity-dates, [data-region="activity-information"]').forEach((x) => x.remove());
  cleanContent(el);
  return el.innerHTML.trim();
}

// mod/quiz/view.php: everything a student sees except the questions (which are never opened).
function parseQuizView(doc, baseUrl) {
  const h = parseActivityHeader(doc, baseUrl);
  const main = h.main;
  const info = [...main.querySelectorAll('.quizinfo p, .quizinfo li')].map((p) => textOf(p)).filter(Boolean);
  const preventMessages = [...main.querySelectorAll('.quizattempt p, .quizattempt .alert, .quizattempt .notification')].map((p) => textOf(p)).filter(Boolean);
  const btn = main.querySelector('.quizstartbuttondiv button, .quizstartbuttondiv [type="submit"]');
  const attemptButton = btn ? ((btn.getAttribute('value') || '').trim() || textOf(btn)) : '';
  const attempts = [];
  for (const card of main.querySelectorAll('.card')) { // Moodle 4.4+: one card per attempt
    const title = card.querySelector('.card-title');
    const table = card.querySelector('table.quizreviewsummary');
    if (!title || (!table && !card.querySelector('a[href*="review.php"]'))) continue;
    const fields = [];
    if (table) {
      for (const tr of table.querySelectorAll('tr')) {
        const th = tr.querySelector('th'); const td = tr.querySelector('td');
        if (!th || !td || th.querySelector('img') || td.querySelector('a[href*="/user/"]')) continue; // skip the "who" row
        const k = textOf(th); const v = textOf(td);
        if (k || v) fields.push(k ? `${k}: ${v}`.replace(/\s+/g, ' ').trim() : v);
      }
    }
    attempts.push({ name: textOf(title), fields });
  }
  if (!attempts.length) { // Moodle < 4.4: summary table
    const t = main.querySelector('table.quizattemptsummary');
    if (t) {
      const heads = [...t.querySelectorAll('thead th')].map((x) => textOf(x));
      for (const tr of t.querySelectorAll('tbody tr')) {
        const cells = [...tr.children].map((x) => textOf(x));
        if (!cells.length || tr.querySelector('th')) continue;
        attempts.push({ name: heads[0] && cells[0] ? `${heads[0]} ${cells[0]}` : `Attempt ${attempts.length + 1}`, fields: cells.slice(1).map((c, i) => (c ? (heads[i + 1] ? `${heads[i + 1]}: ${c}` : c) : '')).filter(Boolean) });
      }
    }
  }
  const resultEl = main.querySelector('#feedback, .quizgradefeedback');
  const resultMd = resultEl ? htmlToMarkdown(resultEl, baseUrl) : '';
  const resultHtml = resultEl ? cleanContent(resultEl.cloneNode(true)).innerHTML : '';
  const gradeLine = resultEl ? textOf(resultEl.querySelector('h2, h3, h4')) : '';
  return { introEl: h.introEl, introMd: h.introMd, dates: h.dates, completionText: h.completionText, info, preventMessages, attemptButton, attempts, resultMd, resultHtml, gradeLine };
}

// mod/forum/view.php: the discussion list (Moodle 3.8+ table; older markup as fallback) plus the forum intro.
function parseForumView(doc, baseUrl) {
  const h = parseActivityHeader(doc, baseUrl);
  const main = h.main;
  const discussions = []; const seen = new Set();
  let forumId = null;
  for (const row of main.querySelectorAll('[data-region="discussion-list-item"], tr.discussion')) {
    const a = row.querySelector('.topic a[href*="discuss.php"], a[href*="discuss.php?d="]');
    const m = a && /discuss\.php\?d=(\d+)/.exec(a.getAttribute('href') || '');
    const id = Number(row.getAttribute('data-discussionid')) || (m ? Number(m[1]) : null);
    if (!id || seen.has(id)) continue; seen.add(id);
    forumId = forumId || Number(row.getAttribute('data-forumid')) || null;
    const subject = (a && ((a.getAttribute('title') || '').trim() || textOf(a))) || `Discussion ${id}`;
    const times = [...row.querySelectorAll('time')].map(timeFromEl).filter(Boolean);
    let latestPostId = null;
    for (const l of row.querySelectorAll('a[href*="#p"]')) { const pm = /#p(\d+)/.exec(l.getAttribute('href') || ''); if (pm) latestPostId = Math.max(latestPostId || 0, Number(pm[1])); }
    let replies = null;
    for (const td of row.querySelectorAll('td')) { const sp = td.querySelector(':scope > span'); if (sp && /^\d+$/.test(textOf(sp))) { replies = Number(textOf(sp)); break; } }
    const authorEl = row.querySelector('td.author .author-info div') || row.querySelector('td.author');
    const lockedEl = row.querySelector('[data-region="locked-label"]');
    discussions.push({ id, subject, timemodified: times.length ? Math.max(...times) : null, timecreated: times.length ? Math.min(...times) : null, replies, latestPostId,
      author: textOf(authorEl), pinned: /\bpinned\b/.test(row.className || ''), locked: !!(lockedEl && !lockedEl.hasAttribute('hidden')) });
  }
  if (!discussions.length) { // "single simple discussion" forums show their one discussion right on the forum page
    const arts = [...main.querySelectorAll('article[data-post-id]')];
    const perma = arts.length ? main.querySelector('a[href*="discuss.php?d="]') : null;
    const pm = perma && /discuss\.php\?d=(\d+)/.exec(perma.getAttribute('href') || '');
    if (pm) {
      const times = arts.flatMap((a) => [...a.querySelectorAll('time')].map(timeFromEl)).filter(Boolean);
      seen.add(Number(pm[1]));
      discussions.push({ id: Number(pm[1]), subject: textOf(arts[0].querySelector('h3, h4')) || `Discussion ${pm[1]}`, timemodified: times.length ? Math.max(...times) : null, timecreated: times.length ? Math.min(...times) : null,
        replies: arts.length - 1, latestPostId: null, author: textOf(arts[0].querySelector('a[href*="user/view.php"], a[href*="user/profile.php"]')), pinned: false, locked: false });
    }
  }
  if (!discussions.length) {
    for (const a of main.querySelectorAll('a[href*="discuss.php?d="]')) {
      const m = /discuss\.php\?d=(\d+)/.exec(a.getAttribute('href') || '');
      if (!m || seen.has(Number(m[1]))) continue;
      seen.add(Number(m[1]));
      const row = a.closest('tr, li, article, .discussion');
      const times = row ? [...row.querySelectorAll('time')].map(timeFromEl).filter(Boolean) : [];
      discussions.push({ id: Number(m[1]), subject: (a.getAttribute('title') || '').trim() || textOf(a) || `Discussion ${m[1]}`, timemodified: times.length ? Math.max(...times) : null, timecreated: null, replies: null, latestPostId: null, author: '', pinned: false, locked: false });
    }
  }
  if (!forumId) {
    const f = main.querySelector('input[name="f"], input[name="forum"]');
    if (f && Number(f.getAttribute('value'))) forumId = Number(f.getAttribute('value'));
    const l = main.querySelector('a[href*="post.php?forum="], a[href*="subscribe.php?id="]');
    const lm = l && /(?:forum|id)=(\d+)/.exec(l.getAttribute('href') || '');
    if (!forumId && lm) forumId = Number(lm[1]);
  }
  return { introEl: h.introEl, introMd: h.introMd, dates: h.dates, completionText: h.completionText, discussions, forumId };
}

// mod/forum/discuss.php: posts of one discussion (nested / flat / threaded display modes).
function parseDiscussionPage(doc, baseUrl, fallbackSubject) {
  const main = doc.querySelector('div[role="main"]') || doc.body;
  const nodes = [...main.querySelectorAll('article[data-post-id], div.forumpost[id^="p"]')];
  const posts = []; const seenIds = new Set();
  for (const n of nodes) {
    const pid = n.getAttribute('data-post-id') || (n.id || '').replace(/^p/, ''); if (pid && seenIds.has(pid)) continue; if (pid) seenIds.add(pid);
    const header = n.querySelector('header, .header, .topic');
    const subject = textOf(n.querySelector('h3, h4, .post-subject, .subject'));
    const authorEl = (header || n).querySelector('a[href*="user/view.php"], a[href*="user/profile.php"], .author a, [data-region="author"], .author');
    const timeEl = (header || n).querySelector('time');
    const body = n.querySelector('.post-content-container, .content-alignment-container, .posting, .content .posting, .body-content-container, .content');
    const attachments = [];
    for (const { url, text } of pluginfileLinksIn(n, baseUrl)) if (/\/mod_forum\/attachment\//.test(url)) attachments.push({ name: fileNameFromUrl(url) || text, url });
    const bodyClone = body ? body.cloneNode(true) : null;
    if (bodyClone) bodyClone.querySelectorAll('article, .attachments, .attachedimages, [data-region="replies-container"], .post-actions').forEach((x) => x.remove());
    // Parent post: the enclosing article in nested display modes, else the "parent" action link.
    const parentArt = n.parentElement ? n.parentElement.closest('article[data-post-id]') : null;
    const parentLink = parentArt ? null : n.querySelector('a[href*="discuss.php"][href*="parent="]');
    const pm = parentLink && /parent=(\d+)/.exec(parentLink.getAttribute('href') || '');
    if (bodyClone) cleanContent(bodyClone);
    posts.push({ id: pid ? Number(pid) : null, author: textOf(authorEl), time: timeFromEl(timeEl), subject,
      md: bodyClone ? htmlToMarkdown(bodyClone, baseUrl) : '', html: bodyClone ? bodyClone.innerHTML : '', attachments, parentId: parentArt ? Number(parentArt.getAttribute('data-post-id')) : (pm ? Number(pm[1]) : null) });
  }
  if (!posts.length) posts.push({ id: null, author: '', time: null, subject: fallbackSubject || '', md: htmlToMarkdown(main, baseUrl), attachments: [], parentId: null });
  return { subject: posts[0].subject || fallbackSubject || '', posts, source: 'page' };
}

const HANDLERS = {
  async resource(ctx, course, section, cm, used) {
    const entry = entryFor(cm, { desc: descriptionMd(ctx, cm) });
    const badgeExt = String(cm.badge || '').trim().toLowerCase(); // file type badge on the course page, e.g. MP4
    if (badgeExt && ctx.config.skipVideos && (ctx.config.videoExtensions || []).includes(badgeExt)) { entry.notes.push(`skipped video/audio (${badgeExt.toUpperCase()} file)`); return { items: [], entry }; }
    let f;
    if (cm.contents && cm.contents.length) {
      const main = cm.contents.find((c) => c.type === 'file') || cm.contents[0];
      f = { url: ctx.moodle.sessionFileUrl(main.fileurl), filename: main.filename, size: main.filesize, mtime: main.timemodified };
    } else {
      f = await resolveResourceFile(ctx, cm);
    }
    const skip = shouldSkipFile(ctx, f.filename, f.size);
    if (skip) { entry.notes.push(`${f.filename}: ${skip}`); entry.link = f.url; return { items: [], entry }; }
    if (/^html?$/.test(extOf(f.filename)) && (f.size == null || f.size < 16384)) {
      // An uploaded web page package (e.g. a lecture-recording player) has a tiny index.html that only redirects.
      try {
        const r = await ctx.moodle.getText(f.url);
        const target = webPackageTarget(r.text);
        if (target !== null) {
          let abs = ''; try { abs = target ? new URL(target, f.url).href : ''; } catch (e) { abs = target; }
          entry.link = cm.url || f.url;
          entry.notes.push(`web page package (e.g. lecture recording player) – open it in Moodle${abs ? `, player: ${abs}` : ''}`);
          return { items: [], entry };
        }
      } catch (e) { if (e instanceof SessionExpiredError) throw e; }
    }
    const rel = uniqueIn(used, section.folder, nameForFile(ctx, cm, f.filename));
    entry.files.push(joinPath(section.folder, rel));
    return { items: [fileItem(ctx, course, section, cm, rel, f.url, { size: f.size, mtime: f.mtime })], entry };
  },

  async folder(ctx, course, section, cm, used) {
    const entry = entryFor(cm, { desc: descriptionMd(ctx, cm) });
    const sub = sanitizeName(cm.name);
    const items = [];
    let files = [];
    if (cm.contents) {
      files = cm.contents.filter((c) => c.type === 'file').map((c) => ({ url: ctx.moodle.sessionFileUrl(c.fileurl), rel: joinPath(String(c.filepath || '/').replace(/^\/+/, ''), c.filename), size: c.filesize, mtime: c.timemodified }));
    } else {
      const { doc, res } = await getCmDoc(ctx, cm, `mod/folder/view.php?id=${cm.id}`);
      let scope = doc.querySelector('.foldertree') || doc.querySelector('div[role="main"]') || doc.querySelector('#region-main') || doc.body;
      if (/course\/(view|section)\.php/.test(res.url || '')) { // folder shown inline on the course page: use its tree from there
        const li = doc.querySelector(`li.activity[data-id="${cm.id}"], #module-${cm.id}`);
        scope = li || parseEl(ctx, cm.inlineHtml || '') || scope;
      }
      if (!scope.querySelector('a[href*="/mod_folder/content/"]') && cm.inlineHtml) scope = parseEl(ctx, cm.inlineHtml) || scope;
      for (const { url } of pluginfileLinksIn(scope, ctx.moodle.root)) {
        if (!/\/mod_folder\/content\//.test(url)) continue;
        const m = /\/mod_folder\/content\/\d+\/(.*)$/.exec(stripQuery(url));
        const rel = m ? decodeURIComponent(m[1]) : fileNameFromUrl(url);
        files.push({ url, rel, size: null, mtime: null });
      }
    }
    // Uploaded zip folders often contain one top-level directory named like the folder itself: collapse it.
    const tops = new Set(files.map((f) => f.rel.split('/').filter(Boolean).length > 1 ? f.rel.split('/').filter(Boolean)[0] : ''));
    const collapse = tops.size === 1 && [...tops][0] && sameStem([...tops][0], cm.name);
    for (const f of files) {
      if (collapse) f.rel = f.rel.split('/').filter(Boolean).slice(1).join('/');
      const parts = f.rel.split('/').filter(Boolean).map((p) => sanitizeName(p));
      const fname = sanitizeFileName(parts.pop() || 'file');
      const skip = shouldSkipFile(ctx, fname, f.size);
      if (skip) { entry.notes.push(`${f.rel}: ${skip}`); continue; }
      const rel = uniqueIn(used, section.folder, joinPath(sub, ...parts, fname));
      entry.files.push(joinPath(section.folder, rel));
      items.push(fileItem(ctx, course, section, cm, rel, f.url, { size: f.size, mtime: f.mtime }));
    }
    if (!files.length) entry.notes.push('folder is empty or could not be read');
    return { items, entry };
  },

  async url(ctx, course, section, cm, used) {
    const entry = entryFor(cm, { desc: descriptionMd(ctx, cm) });
    let target = null;
    if (cm.contents && cm.contents.length) target = cm.contents[0].fileurl;
    if (!target) {
      const { doc } = await getCmDoc(ctx, cm, `mod/url/view.php?id=${cm.id}&forceview=1`);
      const cand = doc.querySelector('.urlworkaround a[href], #resourceobject[src], #resourceobject[data], object[data], iframe[src], .resourcecontent a[href], img.resourceimage[src]');
      target = cand && (cand.getAttribute('href') || cand.getAttribute('src') || cand.getAttribute('data'));
    }
    if (!target) { entry.notes.push('could not determine the link target'); return { items: [], entry }; }
    try { target = new URL(target, ctx.moodle.root).href; } catch (e) { /* keep */ }
    entry.link = target;
    entry.links.push(target);
    if (ctx.config.externalLinks === 'none') return { items: [], entry };
    const internal = ctx.moodle.isOwnUrl(target) && /\/pluginfile\.php\//.test(target);
    let ext = extOf(target);
    let size = null; let mtime = null;
    if (!internal && !looksLikeFileUrl(target)) {
      // Unknown external link: one HEAD request (cached in the manifest) decides whether it is a downloadable file.
      const cache = ctx.manifest.links[target];
      if (cache && Date.now() - cache.checkedAt < 30 * 86400000) {
        if (!cache.isFile) return { items: [], entry };
        ext = cache.ext || ext;
      } else {
        let info = { isFile: false, ext: '', checkedAt: Date.now() };
        try {
          const res = await ctx.moodle.head(target, { external: true });
          const ct = String((res.headers || {})['content-type'] || '').split(';')[0].trim().toLowerCase();
          const cd = String((res.headers || {})['content-disposition'] || '');
          if (res.status < 400 && ct && !/^text\/html|^application\/xhtml|^text\/plain$/.test(ct) && !/^image\//.test(ct) && !/^video\//.test(ct)) {
            info.isFile = true;
            info.ext = MIME_EXT[ct] || extOf(res.url) || (/filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(cd) ? splitExt(decodeURIComponent(/filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(cd)[1])).ext : '') || 'bin';
            size = (res.headers || {})['content-length'] ? Number((res.headers || {})['content-length']) : null;
          }
        } catch (e) { ctx.log('debug', `HEAD ${target} failed: ${e.message}`); }
        ctx.manifest.links[target] = info;
        if (!info.isFile) return { items: [], entry };
        ext = info.ext;
      }
    }
    if (internal || looksLikeFileUrl(target) || ext) {
      const fname = internal ? fileNameFromUrl(target) : `${sanitizeName(cm.name)}.${ext || extOf(target) || 'bin'}`;
      const skip = shouldSkipFile(ctx, fname, size);
      if (skip) { entry.notes.push(`${fname}: ${skip}`); return { items: [], entry }; }
      const rel = uniqueIn(used, section.folder, internal ? nameForFile(ctx, cm, fname) : sanitizeFileName(fname));
      entry.files.push(joinPath(section.folder, rel));
      return { items: [fileItem(ctx, course, section, cm, rel, target, { external: !internal, size, mtime })], entry };
    }
    return { items: [], entry };
  },

  async page(ctx, course, section, cm, used) {
    const entry = entryFor(cm, { desc: descriptionMd(ctx, cm) });
    const { doc, res } = await getCmDoc(ctx, cm, `mod/page/view.php?id=${cm.id}`);
    const main = doc.querySelector('div[role="main"]') || doc.querySelector('#region-main') || doc.body;
    const content = cleanContent(main.querySelector('.box.generalbox, .page-content, [data-region="page-content"]') || main);
    const name = sanitizeName(cm.name);
    const items = embeddedFiles(ctx, course, section, cm, content, name, entry, used);
    const html = wrapHtml(ctx, cm.name, res.url, content.innerHTML, [{ label: 'Course', value: course.fullname }, { label: 'Section', value: section.name }]);
    entry.parts.push({ html: content.innerHTML });
    const rel = uniqueIn(used, section.folder, `${name}.html`);
    entry.files.unshift(joinPath(section.folder, rel));
    items.unshift(textItem(course, section, cm, rel, html));
    return { items, entry };
  },

  async book(ctx, course, section, cm, used) {
    const entry = entryFor(cm, { desc: descriptionMd(ctx, cm) });
    const name = sanitizeName(cm.name);
    let bodyHtml = null; let srcUrl = null; let contentEl = null;
    try {
      const { doc, res } = await ctx.moodle.getDoc(`mod/book/tool/print/index.php?id=${cm.id}`);
      const el = doc.querySelector('div.book, .book_content, div[role="main"]') || null;
      if (el && (doc.querySelector('.book_chapter') || /book_chapter|book_content/.test(el.innerHTML))) {
        cleanContent(el);
        contentEl = el; bodyHtml = el.innerHTML; srcUrl = res.url;
      }
    } catch (e) { ctx.log('debug', `book print tool not available for ${cm.name}: ${e.message}`); }
    if (!bodyHtml) { // Fallback: walk the chapters.
      const { doc, res } = await ctx.moodle.getDoc(`mod/book/view.php?id=${cm.id}`);
      srcUrl = res.url;
      const ids = []; const seen = new Set();
      for (const a of doc.querySelectorAll('a[href*="chapterid="]')) { const m = /chapterid=(\d+)/.exec(a.getAttribute('href')); if (m && !seen.has(m[1])) { seen.add(m[1]); ids.push(m[1]); } }
      const parts = [];
      const wrapper = ctx.env.parseHTML('<!doctype html><body><div id="all"></div>').getElementById('all');
      for (const id of ids) {
        try {
          const { doc: cdoc } = await ctx.moodle.getDoc(`mod/book/view.php?id=${cm.id}&chapterid=${id}`);
          const main = cdoc.querySelector('div[role="main"] .box.generalbox, .book_content, div[role="main"]') || cdoc.body;
          const title = textOf(cdoc.querySelector('div[role="main"] h3, div[role="main"] h2, .book_chapter_title'));
          parts.push(`<section class="book_chapter"><h2>${title}</h2>${main.innerHTML}</section>`);
        } catch (e) { parts.push(`<p><em>Chapter ${id} could not be loaded: ${e.message}</em></p>`); }
      }
      wrapper.innerHTML = parts.join('\n'); cleanContent(wrapper); contentEl = wrapper; bodyHtml = wrapper.innerHTML;
    }
    const items = embeddedFiles(ctx, course, section, cm, contentEl, name, entry, used);
    const html = wrapHtml(ctx, cm.name, srcUrl, bodyHtml, [{ label: 'Course', value: course.fullname }, { label: 'Section', value: section.name }]);
    entry.parts.push({ html: bodyHtml });
    const rel = uniqueIn(used, section.folder, `${name}.html`);
    entry.files.unshift(joinPath(section.folder, rel));
    items.unshift(textItem(course, section, cm, rel, html));
    return { items, entry };
  },

  async assign(ctx, course, section, cm, used) {
    const entry = entryFor(cm, { desc: descriptionMd(ctx, cm) });
    const name = sanitizeName(cm.name);
    const { doc, res } = await getCmDoc(ctx, cm, `mod/assign/view.php?id=${cm.id}`);
    const main = doc.querySelector('#region-main') || doc.querySelector('div[role="main"]') || doc.body;
    const h = parseActivityHeader(doc, ctx.moodle.root);
    entry.descHtml = introHtmlOf(ctx, h) || entry.descHtml;
    const md = [];
    md.push(`# ${cm.name}`); md.push(''); md.push(`Assignment in **${course.fullname}** › ${section.name}  `); md.push(`Source: ${res.url}  `); md.push(`Captured: ${fmtDate(new Date())}`); md.push('');
    const cal = eventLinesFor(ctx, cm);
    if (h.dates.length || cal.length || h.completionText) { for (const dl of [...h.dates, ...cal]) md.push(`- ${dl}`); if (h.completionText) md.push(`- Completion: ${h.completionText}`); md.push(''); entry.info.push(...h.dates, ...cal); }
    const introMd = h.introMd || entry.desc;
    if (introMd) { md.push('## Description'); md.push(''); md.push(introMd); md.push(''); }
    // Attachments: intro files only (not the student's own submissions).
    const items = [];
    const scope = parseEl(ctx, main.innerHTML);
    for (const { url, text } of pluginfileLinksIn(scope, ctx.moodle.root)) {
      if (!/\/mod_assign\/(introattachment|intro)\//.test(url)) continue;
      const fname = fileNameFromUrl(url) || sanitizeName(text) || 'file';
      if (ctx.config.skipInlineImages && isImageName(fname) && !/introattachment/.test(url)) continue;
      const skip = shouldSkipFile(ctx, fname, null);
      if (skip) { entry.notes.push(`${fname}: ${skip}`); continue; }
      const rel = uniqueIn(used, section.folder, joinPath(name, sanitizeFileName(fname)));
      entry.files.push(joinPath(section.folder, rel));
      items.push(fileItem(ctx, course, section, cm, rel, url));
    }
    if (items.length) { md.push('## Attachments'); md.push(''); for (const it of items) md.push(`- ${it.path.split('/').pop()}`); md.push(''); }
    const rel = uniqueIn(used, section.folder, `${name}.md`);
    entry.files.unshift(joinPath(section.folder, rel));
    items.unshift(textItem(course, section, cm, rel, md.join('\n')));
    return { items, entry };
  },

  async quiz(ctx, course, section, cm, used) {
    if (ctx.config.quizInfo === false) return handleGeneric(ctx, course, section, cm, used);
    const entry = entryFor(cm, { desc: descriptionMd(ctx, cm) });
    const name = sanitizeName(cm.name);
    const { doc, res } = await getCmDoc(ctx, cm, `mod/quiz/view.php?id=${cm.id}`);
    const q = parseQuizView(doc, ctx.moodle.root);
    entry.descHtml = introHtmlOf(ctx, q) || entry.descHtml;
    const items = embeddedFiles(ctx, course, section, cm, q.introEl, name, entry, used);
    if (!entry.desc && q.introMd) entry.desc = q.introMd;
    const cal = eventLinesFor(ctx, cm);
    const facts = [...q.dates, ...cal, ...q.info];
    if (q.attemptButton) facts.push(`Attempt available: ${q.attemptButton}`);
    facts.push(...q.preventMessages);
    if (q.completionText) facts.push(`Completion: ${q.completionText}`);
    entry.parts.push({ facts: ['Overview only: dates, rules, your attempts and grades. The questions themselves are not included.', ...facts] });
    if (q.attempts.length) entry.parts.push({ title: 'Your attempts', blocks: [{ type: 'list', ordered: false, start: 1, items: q.attempts.map((a) => [{ type: 'paragraph', runs: [{ text: a.name, bold: true }, { text: a.fields.length ? ` — ${a.fields.join(' · ')}` : '' }] }]) }] });
    if (q.resultHtml) entry.parts.push({ title: 'Result', html: q.resultHtml });
    const md = [`# ${cm.name}`, '', `Quiz/Test in **${course.fullname}** › ${section.name}  `, `Source: ${res.url}  `, `Captured: ${fmtDate(new Date())}`, '',
      '_Overview only: dates, rules, your attempts and grades. The questions themselves are not downloaded – open the quiz in Moodle._', ''];
    if (facts.length) { md.push('## Overview', ''); for (const f of facts) md.push(`- ${f}`); md.push(''); }
    if (q.introMd) md.push('## Description', '', q.introMd, '');
    if (q.attempts.length) { md.push('## Your attempts', ''); for (const a of q.attempts) md.push(`- **${a.name}**${a.fields.length ? ` — ${a.fields.join(' · ')}` : ''}`); md.push(''); }
    if (q.resultMd) md.push('## Result', '', q.resultMd, '');
    if (items.length) { md.push('## Attachments', ''); for (const it of items) md.push(`- ${it.path.split('/').pop()}`); md.push(''); }
    const rel = uniqueIn(used, section.folder, `${name}.md`);
    entry.files.unshift(joinPath(section.folder, rel));
    items.unshift(textItem(course, section, cm, rel, md.join('\n'), { source: 'quiz' }));
    entry.info.push(...q.dates, ...cal);
    if (q.attemptButton) entry.info.push(`Attempt available: ${q.attemptButton}`);
    if (q.attempts.length) entry.info.push(`${q.attempts.length} attempt(s) made${q.gradeLine ? ` · ${q.gradeLine}` : ''}`);
    else if (q.gradeLine) entry.info.push(q.gradeLine);
    return { items, entry };
  },

  async forum(ctx, course, section, cm, used) {
    const entry = entryFor(cm, { desc: descriptionMd(ctx, cm) });
    const mode = ctx.config.forums || 'all';
    if (mode === 'none') return { items: [], entry };
    const isAnnouncements = /announce|ankündig|nachrichten|news|aktuelles|mitteilung/i.test(cm.name);
    if (mode === 'announcements' && !isAnnouncements) { entry.notes.push('not synced (only announcement forums are synced)'); return { items: [], entry }; }
    const name = sanitizeName(cm.name);
    const max = ctx.config.forumMaxDiscussions || 30;
    const pdfWanted = ctx.config.coursePdf !== false;
    const discKey = (d) => `${d.timemodified || ''}|${d.latestPostId || ''}|${d.replies == null ? '' : d.replies}`;
    let discussions = []; // { id, subject, timemodified, replies, latestPostId, author }
    let listed = false;
    if (cm.instance && ctx.moodle.wsHas('mod_forum_get_forum_discussions')) {
      try {
        const data = await ctx.moodle.ws('mod_forum_get_forum_discussions', { forumid: cm.instance, sortorder: -1, page: 0, perpage: max });
        discussions = (data.discussions || []).map((d) => ({ id: Number(d.discussion), subject: decodeEntities(d.name, ctx.env), timemodified: d.timemodified || null,
          replies: d.numreplies != null ? Number(d.numreplies) : null, latestPostId: null, author: decodeEntities(d.userfullname || '', ctx.env), pinned: !!d.pinned, locked: !!d.locked }));
        listed = true;
      } catch (e) { ctx.log('debug', `forum WS failed for ${cm.name}: ${e.message}`); }
    }
    if (!listed) {
      const { doc } = await getCmDoc(ctx, cm, `mod/forum/view.php?id=${cm.id}`);
      const parsed = parseForumView(doc, ctx.moodle.root);
      entry.descHtml = introHtmlOf(ctx, parsed) || entry.descHtml;
      discussions = parsed.discussions.slice(0, max);
      if (parsed.forumId && !cm.instance) cm.instance = parsed.forumId;
      if (!entry.desc && parsed.introMd) entry.desc = parsed.introMd;
    }
    const items = [];
    let fetched = 0;
    for (const d of discussions) {
      const known = ctx.manifest.discussions[d.id];
      let unchanged = !!(known && known.path && ((d.timemodified && known.timemodified === d.timemodified)
        || (!d.timemodified && d.latestPostId && known.latestPostId === d.latestPostId && known.replies === d.replies)));
      if (unchanged && ctx.config.redownloadMissing && ctx.sink.canStat && !(await ctx.sink.stat(known.path).catch(() => null))) unchanged = false;
      const cached = unchanged && pdfWanted ? await ctx.cache.get(`disc:${d.id}`).catch(() => null) : null;
      if (unchanged && pdfWanted && !(cached && cached.key === discKey(d))) unchanged = false; // the PDF needs the posts: fetch them once more
      if (unchanged) {
        if (cached) entry.parts.push({ discussion: cached });
        entry.files.push(inCourse(course, known.path));
        for (const a of known.attachments || []) { used.add(joinPath(section.folder, a.rel).toLowerCase()); items.push(fileItem(ctx, course, section, cm, a.rel, a.url, { size: a.size, mtime: a.mtime, source: 'forum-attachment' })); entry.files.push(joinPath(section.folder, a.rel)); }
        continue;
      }
      try {
        const thread = await fetchDiscussion(ctx, cm, d);
        fetched++;
        const first = thread.posts[0];
        const day = first && first.time ? fmtDay(first.time) : (d.timecreated ? fmtDay(d.timecreated) : (d.timemodified ? fmtDay(d.timemodified) : 'undated'));
        const base = sanitizeName(`${day} ${thread.subject || d.subject}`);
        const rel = uniqueIn(used, section.folder, joinPath(name, `${base}.md`));
        entry.files.push(joinPath(section.folder, rel));
        const byId = new Map(thread.posts.filter((p) => p.id).map((p) => [p.id, p]));
        const attachments = [];
        const md = [`# ${thread.subject || d.subject}`, '', `Forum: **${cm.name}** · Course: ${course.fullname}  `, `Source: ${ctx.moodle.url(`mod/forum/discuss.php?d=${d.id}`)}  `,
          `${thread.posts.length} post(s)${d.replies != null ? `, ${d.replies} repl${d.replies === 1 ? 'y' : 'ies'}` : ''}${d.pinned ? ' · pinned' : ''}${d.locked ? ' · locked' : ''}`, ''];
        const discPosts = [];
        for (const p of thread.posts) {
          const dp = { id: p.id, parentId: p.parentId, author: p.author, time: p.time, subject: p.subject, html: p.html || '', md: p.html ? '' : (p.md || ''), attachments: [] };
          discPosts.push(dp);
          md.push(`## ${p.author || 'unknown'} — ${p.time ? fmtDate(p.time) : ''}${p.subject && p.subject !== thread.subject ? ` — ${p.subject}` : ''}`);
          const parent = p.parentId && byId.get(p.parentId);
          if (parent && parent !== first) md.push(`_Reply to ${parent.author || 'a post'} (${parent.time ? fmtDate(parent.time) : ''})_`);
          md.push(''); md.push(p.md || ''); md.push('');
          for (const att of p.attachments) {
            const fname = sanitizeFileName(att.name || fileNameFromUrl(att.url) || 'attachment');
            const skip = shouldSkipFile(ctx, fname, att.size);
            if (skip) { md.push(`- Attachment ${fname}: ${skip}`); dp.attachments.push({ name: fname, url: att.url }); continue; }
            const arel = uniqueIn(used, section.folder, joinPath(name, `${base} - ${fname}`));
            items.push(fileItem(ctx, course, section, cm, arel, att.url, { size: att.size, mtime: att.mtime, source: 'forum-attachment' }));
            entry.files.push(joinPath(section.folder, arel));
            attachments.push({ rel: arel, url: att.url, size: att.size != null ? att.size : null, mtime: att.mtime || null });
            dp.attachments.push({ name: fname, rel: arel, url: att.url });
            md.push(`- Attachment: [${fname}](${encodeURI(arel.split('/').pop())})`);
          }
          md.push('');
        }
        const disc = { id: d.id, key: discKey(d), subject: thread.subject || d.subject, replies: d.replies != null ? d.replies : null, pinned: !!d.pinned, locked: !!d.locked, url: ctx.moodle.url(`mod/forum/discuss.php?d=${d.id}`), posts: discPosts };
        entry.parts.push({ discussion: disc });
        if (pdfWanted) await ctx.cache.set(`disc:${d.id}`, disc).catch(() => {});
        items.push(textItem(course, section, cm, rel, md.join('\n'), { mtime: d.timemodified, discussionId: d.id }));
        ctx.manifest.discussions[d.id] = { timemodified: d.timemodified || null, latestPostId: d.latestPostId || null, replies: d.replies != null ? d.replies : null,
          path: joinPath(course.folder, section.folder, rel), subject: d.subject, source: thread.source || null, attachments };
      } catch (e) { if (e instanceof SessionExpiredError) throw e; entry.notes.push(`discussion "${d.subject}" failed: ${e.message}`); }
    }
    const newest = discussions.map((d) => d.timemodified).filter(Boolean).sort((a, b) => b - a)[0];
    entry.info.push(`${discussions.length} discussion(s)${newest ? `, latest post ${fmtDate(newest)}` : ''}${fetched ? `, ${fetched} fetched` : ''}`);
    return { items, entry };
  },

  async label(ctx, course, section, cm, used) {
    const el = parseEl(ctx, cm.labelHtml || cm.descriptionHtml);
    const entry = entryFor(cm, { desc: el ? htmlToMarkdown(el, ctx.moodle.root) : '' });
    entry.title = '';
    const items = embeddedFiles(ctx, course, section, cm, el, '', entry, used);
    if (el) for (const a of el.querySelectorAll('a[href]')) { const h = a.getAttribute('href'); if (h && /^https?:/.test(h) && !/pluginfile\.php/.test(h)) entry.links.push(h); }
    return { items, entry };
  },

  async subsection(ctx, course, section, cm) { return { items: [], entry: null }; },
};

async function handleGeneric(ctx, course, section, cm, used) {
  const entry = entryFor(cm, { desc: descriptionMd(ctx, cm) });
  const items = [];
  // Files linked from the description shown on the course page.
  items.push(...embeddedFiles(ctx, course, section, cm, parseEl(ctx, cm.descriptionHtml), sanitizeName(cm.name), entry, used));
  if (!ctx.config.sweepUnknownModules || NO_SWEEP_MODTYPES.includes(cm.modname) || !cm.url || !cm.uservisible) return { items, entry };
  try {
    const { doc } = await getCmDoc(ctx, cm, cm.url);
    const main = doc.querySelector('#region-main') || doc.querySelector('div[role="main"]') || doc.body;
    const h = parseActivityHeader(doc, ctx.moodle.root);
    entry.info.push(...h.dates, ...eventLinesFor(ctx, cm)); if (h.completionText) entry.info.push(`Completion: ${h.completionText}`); if (!entry.desc && h.introMd) entry.desc = h.introMd;
    entry.descHtml = introHtmlOf(ctx, h) || entry.descHtml;
    if (ctx.config.coursePdf !== false) { // the page content itself (registrations, choices, glossaries, …) goes into the course PDF
      const mh = captureMainHtml(ctx, doc, cm);
      if (mh) { entry.parts.push({ html: mh.length > 600000 ? mh.slice(0, 600000) : mh }); if (mh.length > 600000) entry.notes.push('page content truncated in the course PDF (very long page)'); }
    }
    for (const { url, text } of pluginfileLinksIn(main, ctx.moodle.root)) {
      if (isJunkPluginfile(url) || !new RegExp(`/mod_${cm.modname}/`).test(url)) continue;
      if (/\/(submission|submissions|response|responses|attempt)\//.test(url)) continue; // other users' or own submissions
      const fname = fileNameFromUrl(url) || sanitizeName(text) || 'file';
      if (ctx.config.skipInlineImages && isImageName(fname)) continue;
      if (items.some((i) => stripQuery(i.url) === stripQuery(url))) continue;
      const skip = shouldSkipFile(ctx, fname, null);
      if (skip) { entry.notes.push(`${fname}: ${skip}`); continue; }
      const rel = uniqueIn(used, section.folder, joinPath(sanitizeName(cm.name), sanitizeFileName(fname)));
      entry.files.push(joinPath(section.folder, rel));
      items.push(fileItem(ctx, course, section, cm, rel, url, { source: `${cm.modname}-sweep` }));
    }
  } catch (e) { if (e instanceof SessionExpiredError) throw e; entry.notes.push(`view page not readable: ${e.message}`); }
  return { items, entry };
}

async function fetchDiscussion(ctx, cm, d) { // -> { subject, posts: [{ id, author, time, subject, md, attachments: [{name, url, size, mtime}], parentId }], source }
  const { moodle, env } = ctx;
  const fromApi = (data, source) => {
    const posts = (data && data.posts ? data.posts : []).map((p) => ({
      id: Number(p.id) || null, parentId: p.parentid ? Number(p.parentid) : null,
      author: p.author && p.author.fullname ? decodeEntities(p.author.fullname, env) : '', time: p.timecreated || null, subject: decodeEntities(p.subject || '', env),
      md: htmlToMarkdown(parseEl(ctx, p.message || ''), moodle.root), html: p.message || '',
      attachments: (p.attachments || []).map((a) => ({ name: a.filename, url: moodle.sessionFileUrl(a.url || a.fileurl), size: a.filesize, mtime: a.timemodified })),
    }));
    return posts.length ? { subject: posts[0].subject || d.subject, posts, source } : null;
  };
  // 1. Session AJAX: mod_forum_get_discussion_posts is AJAX-enabled (Moodle 3.8+) and – unlike opening discuss.php – does not mark posts as read.
  if (env.sesskey) {
    try { const r = fromApi(await moodle.ajax('mod_forum_get_discussion_posts', { discussionid: d.id, sortby: 'created', sortdirection: 'ASC' }), 'ajax'); if (r) return r; }
    catch (e) { if (e instanceof SessionExpiredError) throw e; ctx.log('debug', `discussion ${d.id}: AJAX failed (${e.message}), trying the web service / page`); }
  }
  // 2. Token web service.
  if (moodle.wsHas('mod_forum_get_discussion_posts')) {
    try { const r = fromApi(await moodle.ws('mod_forum_get_discussion_posts', { discussionid: d.id, sortby: 'created', sortdirection: 'ASC' }), 'ws'); if (r) return r; }
    catch (e) { ctx.log('debug', `discussion WS failed (${e.message}), parsing page`); }
  }
  // 3. The discussion page itself (marks the posts as read in Moodle, like a normal visit).
  const { doc } = await moodle.getDoc(`mod/forum/discuss.php?d=${d.id}`);
  return parseDiscussionPage(doc, moodle.root, d.subject);
}

function cleanContent(el) { // remove scripts, navigation and print chrome from captured content
  if (!el) return el;
  el.querySelectorAll('script, noscript, style, .hidden-print, .activity-navigation, [data-region="activity-navigation"], .stickyfooter, .book_info, .book_title, .bulkselect, .activity-actions').forEach((x) => x.remove());
  // Moodle generates one-time ids (uniqid) on every page load, e.g. action_link0123456789abcd; drop them.
  const volatile = (v) => /^[A-Za-z_-]*[0-9a-f]{13,}$|^yui_3_|^random[0-9a-f]+$/.test(v || '');
  for (const n of el.querySelectorAll('[id]')) if (volatile(n.getAttribute('id'))) n.removeAttribute('id');
  for (const a of ['for', 'aria-controls', 'aria-labelledby', 'aria-describedby', 'data-target']) for (const n of el.querySelectorAll(`[${a}]`)) if (volatile(n.getAttribute(a).replace(/^#/, ''))) n.removeAttribute(a);
  return el;
}
function wrapHtml(ctx, title, sourceUrl, bodyHtml, metas) {
  const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const abs = bodyHtml.replace(/(src|href)=("|')(?!https?:|data:|#|mailto:)([^"']+)\2/g, (m, a, q, v) => { try { return `${a}=${q}${new URL(v, ctx.moodle.root).href}${q}`; } catch (e) { return m; } });
  const metaHtml = metas.map((m) => `<span><b>${esc(m.label)}:</b> ${esc(m.value)}</span>`).join(' · ');
  return `<!doctype html>\n<html><head><meta charset="utf-8"><title>${esc(title)}</title>\n<style>body{font-family:system-ui,sans-serif;max-width:900px;margin:2rem auto;padding:0 1rem;line-height:1.5}.meta{color:#666;font-size:.9rem;border-bottom:1px solid #ddd;padding-bottom:.5rem;margin-bottom:1rem}img{max-width:100%}</style>\n</head><body>\n<h1>${esc(title)}</h1>\n<div class="meta">${metaHtml} · <b>Source:</b> <a href="${esc(sourceUrl)}">${esc(sourceUrl)}</a> · <b>Captured:</b> ${esc(fmtDate(new Date()))}</div>\n${abs}\n</body></html>`;
}

/* ------------------------------------------------------------------ PDF: fonts */
// Minimal TrueType reader: glyph lookup (cmap 4/12), advance widths (hmtx), metrics, composite glyph components and a
// structural subset (keeps glyph ids, drops unused outlines and all tables a PDF viewer does not need).
class TrueTypeFont {
  constructor(buf) {
    const data = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    this.data = data; this.dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const dv = this.dv;
    if (dv.getUint32(0) === 0x74746366) throw new Error('TrueType collections are not supported'); // 'ttcf'
    this.tables = {};
    const num = dv.getUint16(4);
    for (let i = 0; i < num; i++) { const o = 12 + i * 16; const tag = String.fromCharCode(data[o], data[o + 1], data[o + 2], data[o + 3]); this.tables[tag] = { off: dv.getUint32(o + 8), len: dv.getUint32(o + 12) }; }
    for (const t of ['head', 'hhea', 'hmtx', 'maxp', 'loca', 'glyf']) if (!this.tables[t]) throw new Error(`font has no ${t} table (CFF/OpenType fonts are not supported)`);
    const head = this.tables.head.off;
    this.unitsPerEm = dv.getUint16(head + 18) || 1000;
    this.bbox = [dv.getInt16(head + 36), dv.getInt16(head + 38), dv.getInt16(head + 40), dv.getInt16(head + 42)];
    this.indexToLocFormat = dv.getInt16(head + 50);
    this.numGlyphs = dv.getUint16(this.tables.maxp.off + 4);
    const hhea = this.tables.hhea.off;
    this.ascent = dv.getInt16(hhea + 4); this.descent = dv.getInt16(hhea + 6); this.lineGap = dv.getInt16(hhea + 8);
    this.numberOfHMetrics = dv.getUint16(hhea + 34);
    const hmtx = this.tables.hmtx.off;
    this.advances = new Uint16Array(this.numGlyphs);
    let last = 0;
    for (let g = 0; g < this.numGlyphs; g++) { if (g < this.numberOfHMetrics) last = dv.getUint16(hmtx + g * 4); this.advances[g] = last; }
    this.capHeight = 0; this.italicAngle = 0;
    if (this.tables['OS/2'] && this.tables['OS/2'].len >= 90 && dv.getUint16(this.tables['OS/2'].off) >= 2) this.capHeight = dv.getInt16(this.tables['OS/2'].off + 88);
    if (!this.capHeight) this.capHeight = Math.round(this.ascent * 0.78);
    if (this.tables.post) this.italicAngle = dv.getInt32(this.tables.post.off + 4) / 65536;
    this.cmap = this.tables.cmap ? this._parseCmap() : new Map();
    this.postscriptName = this._psName();
  }
  _psName() {
    const t = this.tables.name; if (!t) return 'Font';
    const dv = this.dv; const count = dv.getUint16(t.off + 2); const strOff = t.off + dv.getUint16(t.off + 4);
    let best = null;
    for (let i = 0; i < count; i++) {
      const o = t.off + 6 + i * 12; const pid = dv.getUint16(o); const nid = dv.getUint16(o + 6); const len = dv.getUint16(o + 8); const so = dv.getUint16(o + 10);
      if (nid !== 6) continue;
      let s = '';
      if (pid === 3) { for (let k = 0; k < len; k += 2) s += String.fromCharCode(dv.getUint16(strOff + so + k)); } else { for (let k = 0; k < len; k++) s += String.fromCharCode(this.data[strOff + so + k]); }
      if (s) { best = s; if (pid === 3) break; }
    }
    return (best || 'Font').replace(/[^A-Za-z0-9_.-]/g, '');
  }
  _parseCmap() {
    const dv = this.dv; const base = this.tables.cmap.off; const n = dv.getUint16(base + 2);
    const subs = [];
    for (let i = 0; i < n; i++) { const o = base + 4 + i * 8; subs.push({ pid: dv.getUint16(o), eid: dv.getUint16(o + 2), off: base + dv.getUint32(o + 4) }); }
    const score = (s) => (s.pid === 3 && s.eid === 10 ? 4 : s.pid === 0 && s.eid === 4 ? 3 : s.pid === 3 && s.eid === 1 ? 2 : s.pid === 0 ? 1 : 0);
    subs.sort((a, b) => score(b) - score(a));
    const map = new Map();
    for (const s of subs) {
      const fmt = dv.getUint16(s.off);
      if (fmt === 4) {
        const segX2 = dv.getUint16(s.off + 6); const ends = s.off + 14; const starts = ends + segX2 + 2; const deltas = starts + segX2; const ranges = deltas + segX2;
        for (let seg = 0; seg < segX2 / 2; seg++) {
          const end = dv.getUint16(ends + seg * 2); const start = dv.getUint16(starts + seg * 2); const delta = dv.getUint16(deltas + seg * 2); const ro = dv.getUint16(ranges + seg * 2);
          if (start === 0xFFFF) continue;
          for (let c = start; c <= end && c !== 0xFFFF; c++) {
            let g;
            if (ro === 0) g = (c + delta) & 0xFFFF;
            else { const addr = ranges + seg * 2 + ro + (c - start) * 2; if (addr + 1 >= this.data.length) continue; g = dv.getUint16(addr); if (g) g = (g + delta) & 0xFFFF; }
            if (g && !map.has(c)) map.set(c, g);
          }
        }
      } else if (fmt === 12) {
        const groups = dv.getUint32(s.off + 12);
        for (let i = 0; i < groups; i++) { const o = s.off + 16 + i * 12; const sc = dv.getUint32(o), ec = dv.getUint32(o + 4), sg = dv.getUint32(o + 8); if (ec - sc > 65536) continue; for (let c = sc; c <= ec; c++) if (!map.has(c)) map.set(c, sg + (c - sc)); }
      }
      if (map.size && score(s) >= 2) break; // a full character map was found; the remaining tables add nothing
    }
    return map;
  }
  gid(cp) { return this.cmap.get(cp) || 0; }
  has(cp) { return this.cmap.has(cp); }
  advance(gid) { return gid < this.numGlyphs ? this.advances[gid] : 0; }
  glyphRange(gid) {
    const loca = this.tables.loca.off; let a, b;
    if (this.indexToLocFormat === 0) { a = this.dv.getUint16(loca + gid * 2) * 2; b = this.dv.getUint16(loca + gid * 2 + 2) * 2; } else { a = this.dv.getUint32(loca + gid * 4); b = this.dv.getUint32(loca + gid * 4 + 4); }
    return [this.tables.glyf.off + a, Math.max(0, b - a)];
  }
  components(gid) { // glyph ids referenced by a composite glyph
    const [off, len] = this.glyphRange(gid); const out = [];
    if (len < 10 || this.dv.getInt16(off) >= 0) return out;
    let p = off + 10;
    for (;;) {
      const flags = this.dv.getUint16(p); out.push(this.dv.getUint16(p + 2)); p += 4;
      p += flags & 0x0001 ? 4 : 2;
      if (flags & 0x0008) p += 2; else if (flags & 0x0040) p += 4; else if (flags & 0x0080) p += 8;
      if (!(flags & 0x0020)) break;
    }
    return out;
  }
  // Subset: glyph ids stay the same (so CIDToGIDMap can be /Identity), unused outlines are dropped, glyphs above the
  // highest used id are cut off and only the tables a PDF consumer needs are kept.
  subset(usedGids) {
    const used = new Set([0]);
    const stack = [...usedGids];
    while (stack.length) { const g = stack.pop(); if (g == null || g >= this.numGlyphs || used.has(g)) continue; used.add(g); stack.push(...this.components(g)); }
    const n = Math.max(...used) + 1;
    const dv = this.dv; const src = this.data;
    // glyf + loca
    const loca = new Uint8Array((n + 1) * 4); const ldv = new DataView(loca.buffer);
    const parts = []; let glyfLen = 0;
    for (let g = 0; g < n; g++) {
      ldv.setUint32(g * 4, glyfLen);
      if (!used.has(g)) continue;
      const [off, len] = this.glyphRange(g);
      if (!len) continue;
      const padded = (len + 3) & ~3; const chunk = new Uint8Array(padded); chunk.set(src.subarray(off, off + len)); parts.push(chunk); glyfLen += padded;
    }
    ldv.setUint32(n * 4, glyfLen);
    const glyf = new Uint8Array(glyfLen || 4); let p = 0; for (const c of parts) { glyf.set(c, p); p += c.length; }
    // hmtx: full longHorMetric for every kept glyph
    const hmtx = new Uint8Array(n * 4); const hdv = new DataView(hmtx.buffer); const srcH = this.tables.hmtx.off;
    for (let g = 0; g < n; g++) {
      hdv.setUint16(g * 4, this.advances[g]);
      const lsb = g < this.numberOfHMetrics ? dv.getInt16(srcH + g * 4 + 2) : dv.getInt16(srcH + this.numberOfHMetrics * 4 + (g - this.numberOfHMetrics) * 2);
      hdv.setInt16(g * 4 + 2, lsb);
    }
    const copy = (tag) => new Uint8Array(src.subarray(this.tables[tag].off, this.tables[tag].off + this.tables[tag].len)); // a real copy (Node Buffers share memory on slice)
    const head = copy('head'); new DataView(head.buffer).setUint32(8, 0); new DataView(head.buffer).setInt16(50, 1);
    const hhea = copy('hhea'); new DataView(hhea.buffer).setUint16(34, n);
    const maxp = copy('maxp'); new DataView(maxp.buffer).setUint16(4, n);
    const tables = [['glyf', glyf], ['head', head], ['hhea', hhea], ['hmtx', hmtx], ['loca', loca], ['maxp', maxp]];
    for (const t of ['cvt ', 'fpgm', 'prep']) if (this.tables[t] && this.tables[t].len) tables.push([t, copy(t)]);
    tables.sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const numTables = tables.length;
    let entrySelector = 0; while ((2 << entrySelector) <= numTables) entrySelector++;
    const searchRange = (1 << entrySelector) * 16;
    const dirLen = 12 + numTables * 16;
    let total = dirLen; for (const [, d] of tables) total += (d.length + 3) & ~3;
    const out = new Uint8Array(total); const odv = new DataView(out.buffer);
    odv.setUint32(0, 0x00010000); odv.setUint16(4, numTables); odv.setUint16(6, searchRange); odv.setUint16(8, entrySelector); odv.setUint16(10, numTables * 16 - searchRange);
    const checksum = (arr, start, len) => { let s = 0; for (let i = 0; i < len; i += 4) s = (s + (((arr[start + i] || 0) << 24) | ((arr[start + i + 1] || 0) << 16) | ((arr[start + i + 2] || 0) << 8) | (arr[start + i + 3] || 0))) >>> 0; return s; };
    let off = dirLen; let headOff = 0;
    tables.forEach(([tag, d], i) => {
      const e = 12 + i * 16;
      for (let k = 0; k < 4; k++) out[e + k] = tag.charCodeAt(k);
      out.set(d, off);
      odv.setUint32(e + 4, checksum(out, off, d.length)); odv.setUint32(e + 8, off); odv.setUint32(e + 12, d.length);
      if (tag === 'head') headOff = off;
      off += (d.length + 3) & ~3;
    });
    odv.setUint32(headOff + 8, (0xB1B0AFBA - checksum(out, 0, out.length)) >>> 0);
    return out;
  }
}

// Characters without a glyph are replaced by a readable equivalent instead of being dropped.
// Symbols that render as pictographs are written as code points (left-right arrow, small square, heavy check mark,
// black star, trade mark, copyright and registered signs).
const cp = (n) => String.fromCodePoint(n);
const TRANSLIT = { '→': '->', '←': '<-', [cp(0x2194)]: '<->', '⇒': '=>', '⇐': '<=', '⇔': '<=>', '−': '-', '‐': '-', '‑': '-', '‒': '-', '–': '-', '—': '--', '―': '-',
  '≤': '<=', '≥': '>=', '≠': '!=', '≈': '~', '×': 'x', '·': '.', '•': '-', '◦': '-', [cp(0x25AA)]: '-', '■': '-', '●': '-', '○': 'o', '✓': 'v', [cp(0x2714)]: 'v', '✗': 'x', '✘': 'x', [cp(0x2605)]: '*', '☆': '*',
  '…': '...', '€': 'EUR', [cp(0x2122)]: 'TM', [cp(0x00A9)]: '(c)', [cp(0x00AE)]: '(R)', '′': "'", '″': '"', '‹': '<', '›': '>', '«': '<<', '»': '>>', '„': '"', '“': '"', '”': '"', '‚': "'", '‘': "'", '’': "'",
  'ł': 'l', 'Ł': 'L', 'đ': 'd', 'Đ': 'D', 'ı': 'i', 'ħ': 'h', 'ŧ': 't', 'ß': 'ss', 'ø': 'o', 'Ø': 'O', 'æ': 'ae', 'Æ': 'AE', 'œ': 'oe', 'Œ': 'OE', 'þ': 'th', 'ð': 'd', 'µ': 'u',
  '°': ' deg', '²': '2', '³': '3', '¹': '1', '½': '1/2', '¼': '1/4', '¾': '3/4', '±': '+/-', '÷': '/', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', '　': ' ',
  'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬀ': 'ff', 'ﬃ': 'ffi', 'ﬄ': 'ffl', '№': 'No.', '‰': '0/00', '∞': 'inf', '∑': 'Sum', '√': 'sqrt', '∅': '0', '∈': 'in', '¬': '!', '¶': 'P', '†': '+', '‡': '++' };
const GREEK = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma sigma tau upsilon phi chi psi omega'.split(' ');
GREEK.forEach((name, i) => { const lower = 0x3B1 + i; TRANSLIT[String.fromCharCode(lower)] = TRANSLIT[String.fromCharCode(lower)] || name; const upper = 0x391 + i; if (i !== 17) TRANSLIT[String.fromCharCode(upper)] = TRANSLIT[String.fromCharCode(upper)] || name.charAt(0).toUpperCase() + name.slice(1); });

// Replace characters the font cannot show. `has(cp)` tells whether the face has a glyph.
function fitText(text, has) {
  let out = ''; let plain = true;
  for (const ch of text) { const cp = ch.codePointAt(0); if (cp < 0x80 ? (cp < 0x20 && cp !== 0x09) : !has(cp)) { plain = false; break; } }
  if (plain) return text;
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === 0x09) { out += ' '; continue; }
    if (cp < 0x20 || (cp >= 0x7F && cp < 0xA0) || (cp >= 0x200B && cp <= 0x200F) || (cp >= 0x2060 && cp <= 0x206F) || (cp >= 0xFE00 && cp <= 0xFE0F) || cp === 0xFEFF || cp === 0xAD) continue;
    if (has(cp)) { out += ch; continue; }
    const t = TRANSLIT[ch];
    if (t != null && [...t].every((c) => has(c.codePointAt(0)))) { out += t; continue; }
    const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
    if (base && base !== ch && [...base].every((c) => has(c.codePointAt(0)))) { out += base; continue; }
    if (cp >= 0x10000 || (cp >= 0x2600 && cp <= 0x27BF) || (cp >= 0x1F000)) continue; // emoji and pictographs are dropped
    out += has(0x3F) ? '?' : '';
  }
  return out;
}

// WinAnsiEncoding (cp1252) for the standard-font fallback.
const WINANSI_HIGH = [0x20AC, 0, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, 0, 0x017D, 0, 0, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0, 0x017E, 0x0178];
const WINANSI = new Map(); for (let c = 0x20; c < 0x7F; c++) WINANSI.set(c, c); WINANSI_HIGH.forEach((cp, i) => { if (cp) WINANSI.set(cp, 0x80 + i); }); for (let c = 0xA0; c <= 0xFF; c++) WINANSI.set(c, c);
// Helvetica metrics from the Adobe Core 14 AFM files (license: APAFML; copyright and trademark notices in
// src/sites/ADOBE-AFM-NOTICE.txt).
// Advance widths of Helvetica / Helvetica-Bold for WinAnsi codes 32..255, in 1/1000 em.
const STD_WIDTHS = {
  Helvetica: '278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584,0,556,0,222,556,333,1000,556,556,333,1000,667,333,1000,0,611,0,0,222,222,333,333,350,556,1000,333,1000,500,333,944,0,500,667,278,333,556,556,556,556,260,556,333,737,370,556,584,333,737,333,400,584,333,333,333,556,537,278,333,333,365,556,834,834,834,611,667,667,667,667,667,667,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,500,556,556,556,556,278,278,278,278,556,556,556,556,556,556,556,584,611,556,556,556,556,500,556,500',
  'Helvetica-Bold': '278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584,0,556,0,278,556,500,1000,556,556,333,1000,667,333,1000,0,611,0,0,278,278,500,500,350,556,1000,333,1000,556,333,944,0,500,667,278,333,556,556,556,556,280,556,333,737,370,556,584,333,737,333,400,584,333,333,333,611,556,278,333,333,365,556,834,834,834,611,722,722,722,722,722,722,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,556,556,556,556,556,278,278,278,278,611,611,611,611,611,611,611,584,611,611,611,611,611,556,611,556',
};
// A font face as used by the layout: measures and encodes text, remembers what was used, emits its PDF objects.
class FontFace {
  constructor(ttf, label, bold) {
    this.ttf = ttf || null; this.bold = !!bold; this.label = label;
    if (ttf) {
      const s = 1000 / ttf.unitsPerEm;
      this.ascent = ttf.ascent * s; this.descent = ttf.descent * s; this.capHeight = ttf.capHeight * s;
      this.used = new Set([0]); this.cidToUni = new Map();
      this.has = (cp) => ttf.has(cp);
    } else {
      this.std = bold ? 'Helvetica-Bold' : 'Helvetica';
      this.widths = STD_WIDTHS[this.std].split(',').map(Number);
      this.ascent = 718; this.descent = -207; this.capHeight = 718;
      this.has = (cp) => WINANSI.has(cp);
    }
  }
  fit(text) { return fitText(text, this.has); }
  width(text, size) { // text must already be fitted
    let w = 0;
    if (this.ttf) { const s = size / this.ttf.unitsPerEm; for (const ch of text) w += this.ttf.advance(this.ttf.gid(ch.codePointAt(0))) * s; }
    else { const s = size / 1000; for (const ch of text) { const code = WINANSI.get(ch.codePointAt(0)); w += (code != null ? this.widths[code - 32] : 500) * s; } }
    return w;
  }
  encode(text) { // -> PDF string operand for Tj
    if (this.ttf) {
      let hex = '';
      for (const ch of text) { const cp = ch.codePointAt(0); const g = this.ttf.gid(cp); this.used.add(g); if (!this.cidToUni.has(g)) this.cidToUni.set(g, cp); hex += g.toString(16).padStart(4, '0'); }
      return `<${hex}>`;
    }
    let s = '';
    for (const ch of text) {
      const code = WINANSI.get(ch.codePointAt(0)); const b = code == null ? 0x3F : code;
      if (b === 0x28 || b === 0x29 || b === 0x5C) s += `\\${String.fromCharCode(b)}`; else if (b < 0x20 || b > 0x7E) s += `\\${b.toString(8).padStart(3, '0')}`; else s += String.fromCharCode(b);
    }
    return `(${s})`;
  }
  // Writes the font objects, returns the id of the font dictionary.
  emit(pdf) {
    if (!this.ttf) return pdf.add(`<< /Type /Font /Subtype /Type1 /BaseFont /${this.std} /Encoding /WinAnsiEncoding >>`);
    const ttf = this.ttf; const s = 1000 / ttf.unitsPerEm;
    const program = ttf.subset(this.used);
    const fileId = pdf.add({ dict: `<< /Length1 ${program.length} >>`, stream: program });
    const name = `MSYNC+${ttf.postscriptName}${this.bold ? '' : ''}`;
    const descId = pdf.add(`<< /Type /FontDescriptor /FontName /${name} /Flags ${this.bold ? 4 | 262144 : 4} /FontBBox [${ttf.bbox.map((v) => Math.round(v * s)).join(' ')}] /ItalicAngle ${ttf.italicAngle || 0} /Ascent ${Math.round(this.ascent)} /Descent ${Math.round(this.descent)} /CapHeight ${Math.round(this.capHeight)} /StemV ${this.bold ? 140 : 80} /FontFile2 ${fileId} 0 R >>`);
    const gids = [...this.used].sort((a, b) => a - b);
    const W = []; // runs of consecutive glyph ids
    for (let i = 0; i < gids.length;) { let j = i; const ws = []; while (j < gids.length && gids[j] === gids[i] + (j - i)) { ws.push(Math.round(ttf.advance(gids[j]) * s)); j++; } W.push(`${gids[i]} [${ws.join(' ')}]`); i = j; }
    const cidId = pdf.add(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descId} 0 R /DW 1000 /W [${W.join(' ')}] /CIDToGIDMap /Identity >>`);
    const pairs = [...this.cidToUni.entries()].filter(([g]) => g).sort((a, b) => a[0] - b[0]);
    const chunks = [];
    for (let i = 0; i < pairs.length; i += 100) {
      const part = pairs.slice(i, i + 100).map(([g, cp]) => `<${g.toString(16).padStart(4, '0')}> <${cp > 0xFFFF ? (0xD800 + ((cp - 0x10000) >> 10)).toString(16).padStart(4, '0') + (0xDC00 + ((cp - 0x10000) & 0x3FF)).toString(16).padStart(4, '0') : cp.toString(16).padStart(4, '0')}>`);
      chunks.push(`${part.length} beginbfchar\n${part.join('\n')}\nendbfchar`);
    }
    const cmap = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${chunks.join('\n')}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n`;
    const toUniId = pdf.add({ dict: '<< >>', stream: new TextEncoder().encode(cmap) });
    return pdf.add(`<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H /DescendantFonts [${cidId} 0 R] /ToUnicode ${toUniId} 0 R >>`);
  }
}

/* ------------------------------------------------------------------ PDF: object writer */
// Text strings for dictionaries (titles, outline entries): plain (…) when ASCII, UTF-16BE with BOM otherwise.
function pdfTextString(s) {
  s = String(s == null ? '' : s);
  if (/^[\x20-\x7e]*$/.test(s)) return `(${s.replace(/[\\()]/g, (m) => `\\${m}`)})`;
  let hex = 'FEFF';
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).padStart(4, '0');
  return `<${hex}>`;
}
// URIs must be ASCII: percent-encode everything that is not a valid URI character, keep existing %XX escapes.
function pdfUriString(u) {
  const enc = String(u == null ? '' : u).replace(/[^A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]/g, (c) => encodeURIComponent(c));
  return `(${enc.replace(/[\\()]/g, (m) => `\\${m}`)})`;
}
const pdfNum = (n) => (Math.round(n * 100) / 100).toString();
// Collects numbered objects and serialises them with a classic cross-reference table (PDF 1.4, maximum viewer compatibility).
class PdfWriter {
  constructor() { this.objects = [null]; }
  alloc() { this.objects.push(null); return this.objects.length - 1; }
  set(id, body) { this.objects[id] = body; return id; }
  add(body) { return this.set(this.alloc(), body); }
  // body: string (any direct object) or { dict: '<< … >>', stream: Uint8Array|string, raw?: true } (raw = already filtered, do not deflate)
  async build({ rootId, infoId, deflate, fileId }) {
    const enc = new TextEncoder();
    const chunks = []; let offset = 0;
    const push = (u8) => { chunks.push(u8); offset += u8.length; };
    const pushStr = (s) => push(enc.encode(s));
    push(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // %PDF-1.4 + binary marker
    const offsets = [];
    for (let id = 1; id < this.objects.length; id++) {
      const body = this.objects[id]; offsets[id] = offset;
      if (body == null) { pushStr(`${id} 0 obj\nnull\nendobj\n`); continue; }
      if (typeof body === 'string') { pushStr(`${id} 0 obj\n${body}\nendobj\n`); continue; }
      let data = body.stream instanceof Uint8Array ? body.stream : enc.encode(String(body.stream));
      let filter = '';
      if (!body.raw && deflate && data.length > 64) { try { const z = await deflate(data); if (z && z.length < data.length) { data = z; filter = ' /Filter /FlateDecode'; } } catch (e) { /* keep uncompressed */ } }
      const dict = `${String(body.dict).trim().replace(/>>\s*$/, '')} /Length ${data.length}${filter} >>`;
      pushStr(`${id} 0 obj\n${dict}\nstream\n`); push(data); pushStr('\nendstream\nendobj\n');
    }
    const xref = offset; const n = this.objects.length;
    let x = `xref\n0 ${n}\n0000000000 65535 f \n`;
    for (let id = 1; id < n; id++) x += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
    const fid = String(fileId || '').replace(/[^0-9a-f]/gi, '').padEnd(32, '0').slice(0, 32);
    x += `trailer\n<< /Size ${n} /Root ${rootId} 0 R${infoId ? ` /Info ${infoId} 0 R` : ''} /ID [<${fid}> <${fid}>] >>\nstartxref\n${xref}\n%%EOF\n`;
    pushStr(x);
    const out = new Uint8Array(offset); let p = 0; for (const c of chunks) { out.set(c, p); p += c.length; }
    return out;
  }
}

/* ------------------------------------------------------------------ PDF: HTML -> block model */
// Block model (what the layout renders):
//   { type:'heading', level:1-6, runs, id?, toc?, breakBefore? }   { type:'paragraph', runs, align?, indent? }
//   { type:'list', ordered, start, items:[Block[]] }               { type:'table', rows:[{ header, cells:[{ blocks, header, colspan }] }] }
//   { type:'image', src, alt, width?, height?, link? }              { type:'rule' }   { type:'code', text }   { type:'quote', blocks }
// Run: { text, bold?, italic?, underline?, strike?, sup?, sub?, code?, small?, muted?, link?: { kind:'external'|'moodle'|'file'|'internal'|'mailto', href?, dest?, moodle? }, br?: true }
const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg', 'canvas', 'button', 'input', 'select', 'textarea', 'option', 'optgroup', 'datalist', 'meter', 'progress', 'head', 'title', 'meta', 'link', 'map', 'area', 'base', 'param', 'track', 'nav', 'dialog']);
const SKIP_CLASS_RE = /(^|\s)(accesshide|visually-hidden|visually-hidden-focusable|sr-only|sr-only-focusable|d-none|hidden|invisible|dropdown-menu|modal|tooltip|popover|activity-navigation|collapsible-actions|form-label-addon|invalid-feedback|form-control-feedback|stickyfooter|hidden-print|print-hidden|no-print|activity-actions|bulkselect|icon|fa|moodle-actionmenu|action-menu|commands|editing_move|tertiary-navigation|secondary-navigation|breadcrumb|courseindex|drawer|toggle-display|skip-main|skiplinks|collapseexpand|expandall|collapseall|expanded-icon|collapsed-icon|navbar|page-header-headings|ftoggler|availabilityinfo|activity-dates|completion-info|activitybadge|afterlink|activity-altcontent-hide|js-only|hide)(\s|$)/;
const ICON_SRC_RE = /\/theme\/image\.php|\/pix\/|\/user\/icon|\/icon\/|emoticon|smiley|\/badges\/|spacer\.gif|^data:,|^data:image\/[a-z+]+;base64,.{0,200}$/i;
const INLINE_FMT = { b: 'bold', strong: 'bold', i: 'italic', em: 'italic', cite: 'italic', var: 'italic', dfn: 'italic', u: 'underline', ins: 'underline', s: 'strike', del: 'strike', strike: 'strike', sup: 'sup', sub: 'sub', code: 'code', kbd: 'code', samp: 'code', tt: 'code', small: 'small' };
const YT_RE = /^https?:\/\/(?:www\.)?(?:youtube(?:-nocookie)?\.com\/(?:embed|v)\/|youtu\.be\/)([A-Za-z0-9_-]{6,})/;

function isHiddenEl(el, tag) {
  if (el.hasAttribute('hidden')) return true;
  const cls = el.getAttribute('class') || '';
  if (cls && SKIP_CLASS_RE.test(cls)) return true;
  const style = el.getAttribute('style') || '';
  if (style && /display\s*:\s*none|visibility\s*:\s*hidden/i.test(style)) return true;
  if (el.getAttribute('aria-hidden') === 'true' && (tag === 'i' || tag === 'img' || tag === 'svg' || (tag === 'span' && (el.textContent || '').trim().length <= 2))) return true;
  if (tag === 'label' && (el.hasAttribute('for') || el.querySelector('input, select, textarea'))) return true; // labels of form controls
  return false;
}
function isIconImage(el, src) {
  if (!src || ICON_SRC_RE.test(src)) return true;
  if (/(^|\s)(icon|emoticon|smiley|activityicon)(\s|$)/.test(el.getAttribute('class') || '')) return true;
  const w = Number(el.getAttribute('width')) || 0; const h = Number(el.getAttribute('height')) || 0;
  return (w && w <= 24) || (h && h <= 24);
}
function runsFmtKey(r) { return `${r.bold ? 1 : 0}${r.italic ? 1 : 0}${r.underline ? 1 : 0}${r.strike ? 1 : 0}${r.sup ? 1 : 0}${r.sub ? 1 : 0}${r.code ? 1 : 0}${r.small ? 1 : 0}${r.muted ? 1 : 0}${r.link ? JSON.stringify(r.link) : ''}`; }
function trimRuns(runs) {
  const out = runs.filter((r) => r.br || r.text);
  while (out.length && !out[0].br) { out[0].text = out[0].text.replace(/^\s+/, ''); if (out[0].text) break; out.shift(); }
  while (out.length && out[0].br) out.shift();
  while (out.length) {
    const last = out[out.length - 1];
    if (last.br) { out.pop(); continue; }
    last.text = last.text.replace(/\s+$/, ''); if (last.text) break; out.pop();
  }
  return out;
}
function runsText(runs) { return (runs || []).map((r) => (r.br ? '\n' : r.text)).join(''); }
function displayUrl(u, max = 90) { let s = String(u).replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''); if (s.length > max) s = `${s.slice(0, max - 1)}…`; return s; }

// Converts a DOM subtree into blocks. opts: { resolveLink(absHref, el) -> link|null, minHeadingLevel (default 4), showUrls (default true) }
function htmlToBlocks(root, baseUrl, opts = {}) {
  if (!root) return [];
  const resolveLink = opts.resolveLink || ((href) => ({ kind: 'external', href }));
  const minLevel = opts.minHeadingLevel || 4;
  const showUrls = opts.showUrls !== false;
  const abs = (u) => { try { return new URL(u, baseUrl).href; } catch (e) { return u; } };
  const stack = [[]];
  const cur = () => stack[stack.length - 1];
  let runs = null; let pAttrs = null;
  const flush = () => {
    if (runs) { const r = trimRuns(runs); if (r.length) cur().push(Object.assign({ type: 'paragraph', runs: r }, pAttrs || {})); }
    runs = null; pAttrs = null;
  };
  const addText = (text, fmt) => {
    if (!text) return;
    if (!runs) runs = [];
    const last = runs[runs.length - 1];
    if (text.startsWith(' ') && (!last || last.br || /\s$/.test(last.text))) text = text.replace(/^\s+/, '');
    if (!text) return;
    if (last && !last.br && runsFmtKey(last) === runsFmtKey(fmt)) last.text += text; else runs.push(Object.assign({ text }, fmt));
  };
  const addBr = (fmt) => { if (runs && runs.length) runs.push(Object.assign({ text: '', br: true }, fmt)); };
  const container = (fn) => { flush(); stack.push([]); fn(); flush(); return stack.pop(); };
  const linkFor = (href, el) => {
    if (!href) return null;
    href = href.trim();
    if (!href || href.startsWith('#') || /^javascript:/i.test(href)) return null;
    if (/^mailto:/i.test(href)) return { kind: 'mailto', href };
    if (/^(tel|sms):/i.test(href)) return null;
    const a = abs(href);
    return resolveLink(a, el) || { kind: 'external', href: a };
  };
  const mediaLine = (label, url, fmt) => {
    if (!url) return;
    flush();
    const yt = YT_RE.exec(url); if (yt) url = `https://www.youtube.com/watch?v=${yt[1]}`;
    runs = [Object.assign({ text: `${label}: ` }, fmt, { bold: true }), Object.assign({ text: displayUrl(url, 120) }, fmt, { link: linkFor(url) })];
    flush();
  };
  const walk = (node, fmt) => {
    if (node.nodeType === 3) { addText(node.nodeValue.replace(/\s+/g, ' '), fmt); return; }
    if (node.nodeType !== 1) return;
    const el = node; const tag = el.tagName.toLowerCase();
    if (SKIP_TAGS.has(tag) || isHiddenEl(el, tag)) { if (!/^(script|style|noscript|template|head|title|meta|link|base|param|track)$/.test(tag)) addText(' ', fmt); return; } // a space keeps texts around skipped controls apart
    if ((tag === 'span' || tag === 'a' || tag === 'label') && el.hasAttribute('class') && el.previousSibling && el.previousSibling.nodeType === 1) addText(' ', fmt); // styled inline siblings are separate items ("Angemeldet: 15/50" "In Warteliste 0")
    const children = () => { for (const c of el.childNodes) walk(c, fmt); };
    if (INLINE_FMT[tag]) { const f = Object.assign({}, fmt); f[INLINE_FMT[tag]] = true; for (const c of el.childNodes) walk(c, f); return; }
    switch (tag) {
      case 'br': addBr(fmt); return;
      case 'wbr': addText('​', fmt); return;
      case 'hr': flush(); cur().push({ type: 'rule' }); return;
      case 'q': addText('"', fmt); children(); addText('"', fmt); return;
      case 'img': {
        const src = el.getAttribute('src') || el.getAttribute('data-src') || '';
        if (isIconImage(el, src)) return;
        flush();
        const w = Number(el.getAttribute('width')) || null; const h = Number(el.getAttribute('height')) || null;
        const srcAbs = /^data:/i.test(src) ? src : (opts.resolveImage ? opts.resolveImage(abs(src)) : abs(src));
        cur().push({ type: 'image', src: srcAbs, alt: (el.getAttribute('alt') || '').trim(), width: w, height: h, link: fmt.link || null });
        return;
      }
      case 'a': {
        const link = linkFor(el.getAttribute('href'), el);
        const f = link ? Object.assign({}, fmt, { link }) : fmt;
        const before = runs ? runs.length : 0;
        for (const c of el.childNodes) walk(c, f);
        if (link && showUrls && link.kind === 'external' && runs) {
          const text = runsText(runs.slice(before)).trim();
          const norm = (s) => s.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '').toLowerCase();
          if (text && norm(text) !== norm(link.href) && !norm(link.href).startsWith(norm(text))) addText(` (${displayUrl(link.href)})`, Object.assign({}, fmt, { muted: true, small: true }));
        }
        return;
      }
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
        const n = Number(tag[1]); const level = Math.min(6, minLevel + (n <= 2 ? 0 : n === 3 ? 1 : 2));
        flush(); runs = []; for (const c of el.childNodes) walk(c, fmt);
        const r = trimRuns(runs || []); runs = null; pAttrs = null;
        if (r.length) cur().push({ type: 'heading', level, runs: r });
        return;
      }
      case 'pre': { flush(); const text = (el.textContent || '').replace(/\s+$/, '').replace(/^\n/, ''); if (text) cur().push({ type: 'code', text }); return; }
      case 'blockquote': { const blocks = container(children); if (blocks.length) cur().push({ type: 'quote', blocks }); return; }
      case 'ul': case 'ol': {
        const items = [];
        flush();
        for (const li of el.children) {
          if (li.tagName.toLowerCase() !== 'li') { // a list nested directly inside a list (common editor markup) continues the previous item
            const extra = container(() => walk(li, fmt));
            if (extra.length) { if (items.length && /^(ul|ol)$/i.test(li.tagName)) items[items.length - 1].push(...extra); else items.push(extra); }
            continue;
          }
          if (isHiddenEl(li, 'li')) continue;
          const blocks = container(() => { for (const c of li.childNodes) walk(c, fmt); });
          items.push(blocks);
        }
        if (items.length) cur().push({ type: 'list', ordered: tag === 'ol', start: Number(el.getAttribute('start')) || 1, items });
        return;
      }
      case 'table': {
        const rows = []; let captionBlocks = [];
        const cap = [...el.children].find((c) => c.tagName.toLowerCase() === 'caption');
        if (cap) captionBlocks = container(() => { for (const c of cap.childNodes) walk(c, Object.assign({}, fmt, { bold: true })); });
        const trs = [];
        const collect = (parent, inHead) => { for (const c of parent.children) { const t = c.tagName.toLowerCase(); if (t === 'tr') trs.push([c, inHead]); else if (t === 'thead' || t === 'tbody' || t === 'tfoot') collect(c, t === 'thead'); } };
        collect(el, false);
        for (const [tr, inHead] of trs) {
          if (isHiddenEl(tr, 'tr')) continue;
          const cells = [];
          for (const td of tr.children) {
            const t = td.tagName.toLowerCase(); if (t !== 'td' && t !== 'th') continue;
            const blocks = container(() => { for (const c of td.childNodes) walk(c, fmt); });
            cells.push({ blocks, header: inHead || t === 'th', colspan: Math.max(1, Number(td.getAttribute('colspan')) || 1) });
          }
          if (cells.length) rows.push({ header: inHead || cells.every((c) => c.header), cells });
        }
        flush();
        cur().push(...captionBlocks);
        if (rows.length === 1 && rows[0].cells.length === 1) cur().push(...rows[0].cells[0].blocks); // layout table used as a box
        else if (rows.length) cur().push({ type: 'table', rows });
        return;
      }
      case 'iframe': case 'embed': { const src = el.getAttribute('src') || ''; if (src && !/^about:|^javascript:/i.test(src)) mediaLine(YT_RE.test(abs(src)) || /video|player/i.test(src) ? 'Embedded video' : 'Embedded content', abs(src), fmt); return; }
      case 'object': { const d = el.getAttribute('data'); if (d) mediaLine('Embedded content', abs(d), fmt); else children(); return; }
      case 'video': case 'audio': {
        const s = el.getAttribute('src') || (el.querySelector('source[src]') || { getAttribute: () => '' }).getAttribute('src') || '';
        if (s) mediaLine(tag === 'video' ? 'Video' : 'Audio', abs(s), fmt);
        for (const c of el.childNodes) if (c.nodeType === 1 && !/^(source|track)$/i.test(c.tagName)) walk(c, fmt); // fallback text
        return;
      }
      case 'dt': { flush(); for (const c of el.childNodes) walk(c, Object.assign({}, fmt, { bold: true })); flush(); return; }
      case 'dd': { flush(); pAttrs = { indent: 14 }; const saved = pAttrs; for (const c of el.childNodes) walk(c, fmt); if (runs && !pAttrs) pAttrs = saved; flush(); return; }
      case 'summary': case 'legend': { flush(); for (const c of el.childNodes) walk(c, Object.assign({}, fmt, { bold: true })); flush(); return; }
      case 'li': case 'tr': case 'td': case 'th': case 'caption': case 'thead': case 'tbody': case 'tfoot': case 'colgroup': case 'col':
        flush(); children(); flush(); return;
      default: break;
    }
    // Moodle form rows (static items): "Label: value" on one line.
    const cls = el.getAttribute('class') || '';
    if (/(^|\s)fitem(\s|$)/.test(cls)) {
      const lab = el.querySelector('.col-form-label, .fitemtitle, label'); const val = el.querySelector('.felement, .form-control-static, .fstatic');
      if (lab && val) {
        flush();
        const labelRuns = container(() => { for (const c of lab.childNodes) walk(c, Object.assign({}, fmt, { bold: true })); });
        const valBlocks = container(() => { for (const c of val.childNodes) walk(c, fmt); });
        const lt = labelRuns.filter((b) => b.type === 'paragraph').flatMap((b) => b.runs);
        if (valBlocks.length === 1 && valBlocks[0].type === 'paragraph') { runs = [...lt, { text: ': ', bold: true }, ...valBlocks[0].runs]; flush(); }
        else { if (lt.length) { runs = [...lt, { text: ':', bold: true }]; flush(); } for (const b of valBlocks) { if (b.type === 'paragraph') b.indent = (b.indent || 0) + 14; cur().push(b); } }
        return;
      }
    }
    const isBlock = /^(p|div|section|article|header|footer|main|aside|address|fieldset|form|figure|figcaption|center|details|body|html|output)$/.test(tag);
    if (isBlock) {
      flush();
      const style = el.getAttribute('style') || '';
      const align = /text-align\s*:\s*(center|right)/i.exec(style) || (/(^|\s)text-center(\s|$)/.test(cls) ? [0, 'center'] : null) || (tag === 'center' ? [0, 'center'] : null);
      if (align) pAttrs = { align: align[1] };
      const saved = pAttrs;
      children();
      if (runs && !pAttrs) pAttrs = saved;
      flush();
      return;
    }
    children();
  };
  walk(root, {});
  flush();
  return stack[0];
}
// Text of blocks (for comparing them).
function blocksText(blocks) {
  const out = [];
  const walk = (bs) => { for (const b of bs || []) {
    if (b.type === 'heading' || b.type === 'paragraph') out.push(runsText(b.runs));
    else if (b.type === 'list') b.items.forEach((it) => walk(it));
    else if (b.type === 'table') b.rows.forEach((r) => r.cells.forEach((c) => walk(c.blocks)));
    else if (b.type === 'quote') walk(b.blocks);
    else if (b.type === 'code') out.push(b.text);
    else if (b.type === 'image') out.push(`[image ${b.alt || ''} ${b.src.slice(0, 120)}]`);
  } };
  walk(blocks);
  return out.join('\n');
}

/* ------------------------------------------------------------------ PDF: layout engine */
const PDF_PAGE = { w: 595.28, h: 841.89, left: 56, right: 56, top: 60, bottom: 58 }; // A4, points
const PDF_STYLE = { body: 10, lead: 1.32, small: 8.5, table: 9, code: 8.5, para: 4, h: { 1: [20, 0, 10], 2: [15, 16, 6], 3: [12.5, 12, 4], 4: [11, 9, 3], 5: [10.5, 7, 2], 6: [10, 6, 2] } }; // h: size, space before, space after
const PDF_COLOR = { text: '0 g', muted: '0.42 g', link: '0.05 0.27 0.65 rg', rule: '0.72 G', shade: '0.95 g', thead: '0.92 g', quote: '0.8 g' };
const pdfDate = (d) => { const p = (x) => String(x).padStart(2, '0'); const off = -d.getTimezoneOffset(); const sign = off >= 0 ? '+' : '-'; return `D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${sign}${p(Math.floor(Math.abs(off) / 60))}'${p(Math.abs(off) % 60)}'`; };

class PdfRenderer {
  // opts: { faces: { regular, bold }, images: Map<src, decodedImage>, footerLeft }
  constructor(opts) {
    this.faces = opts.faces; this.images = opts.images || new Map(); this.footerLeft = opts.footerLeft || '';
    this.pages = []; this.page = null; this.dests = new Map(); this.outline = []; this.imageNames = new Map(); this.forceBold = false;
    this.contentW = PDF_PAGE.w - PDF_PAGE.left - PDF_PAGE.right; this.contentH = PDF_PAGE.h - PDF_PAGE.top - PDF_PAGE.bottom; this.topY = PDF_PAGE.h - PDF_PAGE.top;
  }
  newPage() { this.page = { paged: true, index: this.pages.length, ops: [], annots: [], y: this.topY, bottom: PDF_PAGE.bottom }; this.pages.push(this.page); return this.page; }
  fragment(width) { return { paged: false, ops: [], annots: [], dests: [], y: 0, bottom: -Infinity, width }; }
  atTop(f) { return f.paged ? f.y >= this.topY - 0.5 : f.y >= -0.5; }
  ensure(f, h) { return f.paged && f.y - h < f.bottom && !this.atTop(f) ? this.newPage() : f; }
  setDest(f, id) { if (f.paged) this.dests.set(id, { page: f.index, y: f.y }); else f.dests.push({ id, y: f.y }); }
  addLink(f, link, x, y, w, h) {
    if (!link || w <= 0) return;
    const last = f.annots[f.annots.length - 1];
    if (last && last.link === link && Math.abs(last.rect[1] - y) < 0.5 && Math.abs(last.rect[2] - x) < 1.5) { last.rect[2] = x + w; return; }
    f.annots.push({ link, rect: [x, y, x + w, y + h] });
  }
  paste(f, frag, x, yTop) {
    f.ops.push(`q 1 0 0 1 ${pdfNum(x)} ${pdfNum(yTop)} cm`, ...frag.ops, 'Q');
    for (const a of frag.annots) f.annots.push({ link: a.link, rect: [a.rect[0] + x, a.rect[1] + yTop, a.rect[2] + x, a.rect[3] + yTop] });
    for (const d of frag.dests) { if (f.paged) this.dests.set(d.id, { page: f.index, y: d.y + yTop }); else f.dests.push({ id: d.id, y: d.y + yTop }); }
  }
  runFont(run, base) {
    const face = run.bold || this.forceBold ? this.faces.bold : this.faces.regular;
    let size = base; if (run.small) size *= 0.85; if (run.sup || run.sub) size *= 0.72; if (run.code) size *= 0.92;
    return { face, size };
  }
  tokenize(runs, base) { // -> [{ text, w, run, face, size } | { space } | { br }]
    const tokens = [];
    for (const run of runs) {
      if (run.br) { tokens.push({ br: true }); continue; }
      const { face, size } = this.runFont(run, base);
      for (const part of String(run.text || '').split(/(\s+)/)) {
        if (!part) continue;
        if (/^\s+$/.test(part)) { tokens.push({ space: true, text: ' ', w: face.width(' ', size), run, face, size }); continue; }
        for (const word of part.split('​')) {
          const soft = word.split('­');
          soft.forEach((piece, si) => {
            const bits = piece.split(/(?<=[-\/–])(?=.)/);
            bits.forEach((bit, bi) => { const text = face.fit(bit); if (!text) return; tokens.push({ text, w: face.width(text, size), run, face, size, hyph: si < soft.length - 1 && bi === bits.length - 1 }); });
          });
        }
      }
    }
    return tokens;
  }
  breakLines(tokens, width) {
    const lines = []; let line = []; let w = 0;
    const finish = () => {
      while (line.length && line[line.length - 1].space) { w -= line[line.length - 1].w; line.pop(); }
      const last = line[line.length - 1];
      if (last && last.hyph) { const hy = last.face.fit('-'); const hw = last.face.width(hy, last.size); line[line.length - 1] = Object.assign({}, last, { text: last.text + hy, w: last.w + hw }); w += hw; }
      lines.push({ items: line, w }); line = []; w = 0;
    };
    for (const t of tokens) {
      if (t.br) { finish(); continue; }
      if (t.space) { if (line.length) { line.push(t); w += t.w; } continue; }
      if (w + t.w > width + 0.01 && line.length) finish();
      if (t.w > width + 0.01) { // a word longer than the line: split it by characters
        let rest = t.text;
        while (rest) {
          let k = rest.length;
          while (k > 1 && t.face.width(rest.slice(0, k), t.size) > width) k = Math.max(1, Math.floor(k * 0.8));
          while (k < rest.length && t.face.width(rest.slice(0, k + 1), t.size) <= width) k++;
          const piece = rest.slice(0, k); rest = rest.slice(k);
          const pw = t.face.width(piece, t.size);
          if (line.length && w + pw > width + 0.01) finish();
          line.push(Object.assign({}, t, { text: piece, w: pw, hyph: false })); w += pw;
          if (rest) finish();
        }
        continue;
      }
      line.push(t); w += t.w;
    }
    if (line.length || !lines.length) finish();
    return lines;
  }
  lineHeight(line, base) { const size = line.items.reduce((m, t) => Math.max(m, t.size || 0), base); return { size, h: size * PDF_STYLE.lead }; }
  drawText(f, text, x, y, face, size, run) {
    const color = run.link ? PDF_COLOR.link : run.muted ? PDF_COLOR.muted : PDF_COLOR.text;
    const w = face.width(text, size);
    const rise = run.sup ? size * 0.45 : run.sub ? -size * 0.22 : 0;
    if (run.code) f.ops.push(`q ${PDF_COLOR.shade} ${pdfNum(x - 1)} ${pdfNum(y - 0.22 * size)} ${pdfNum(w + 2)} ${pdfNum(size * 1.1)} re f Q`);
    const pos = run.italic ? `1 0 0.2 1 ${pdfNum(x)} ${pdfNum(y + rise)} Tm` : `${pdfNum(x)} ${pdfNum(y + rise)} Td`;
    f.ops.push(`BT /${face.label} ${pdfNum(size)} Tf ${pos} ${color} ${face.encode(text)} Tj ET`);
    const lw = Math.max(0.4, size * 0.045);
    if (run.underline || run.link) f.ops.push(`q ${color} ${pdfNum(x)} ${pdfNum(y - 0.16 * size)} ${pdfNum(w)} ${pdfNum(lw)} re f Q`);
    if (run.strike) f.ops.push(`q ${color} ${pdfNum(x)} ${pdfNum(y + 0.3 * size)} ${pdfNum(w)} ${pdfNum(lw)} re f Q`);
    if (run.link) this.addLink(f, run.link, x, y - 0.25 * size, w, size * 1.1);
    return w;
  }
  drawLine(f, line, x, width, align, base) {
    const { size, h } = this.lineHeight(line, base);
    const baseline = f.y - (h - size) / 2 - 0.78 * size;
    let cx = align === 'center' ? x + (width - line.w) / 2 : align === 'right' ? x + width - line.w : x;
    for (let i = 0; i < line.items.length;) {
      const t = line.items[i]; let text = t.text; let w = t.w; let j = i + 1;
      while (j < line.items.length && line.items[j].run === t.run && line.items[j].face === t.face && line.items[j].size === t.size) { text += line.items[j].text; w += line.items[j].w; j++; }
      this.drawText(f, text, cx, baseline, t.face, t.size, t.run);
      cx += w; i = j;
    }
    f.y -= h;
  }
  placeParagraph(f, block, x, w, base, opts = {}) {
    const indent = block.indent || 0; x += indent; w = Math.max(20, w - indent);
    const lines = this.breakLines(this.tokenize(block.runs, base), w);
    for (const line of lines) { f = this.ensure(f, this.lineHeight(line, base).h); this.drawLine(f, line, x, w, block.align, base); }
    f.y -= opts.after != null ? opts.after : (opts.tight ? 1.5 : PDF_STYLE.para);
    return f;
  }
  placeHeading(f, block, x, w) {
    const [size, before, after] = PDF_STYLE.h[block.level] || PDF_STYLE.h[6];
    const runs = block.runs.map((r) => Object.assign({}, r, { bold: block.level <= 5 ? true : r.bold, italic: block.level === 6 ? true : r.italic }));
    const lines = this.breakLines(this.tokenize(runs, size), w);
    const h = lines.length * size * PDF_STYLE.lead;
    if (f.paged && !this.atTop(f)) {
      if (block.breakBefore === 'hard' || (block.breakBefore === 'soft' && f.y - f.bottom < 0.45 * this.contentH)) f = this.newPage();
      else if (f.y - (before + h + after + 2.2 * PDF_STYLE.body * PDF_STYLE.lead) < f.bottom) f = this.newPage(); // keep with next
    }
    if (!this.atTop(f)) f.y -= before;
    if (block.id) this.setDest(f, block.id);
    if (block.toc && block.id) this.outline.push({ title: runsText(block.runs), level: block.level, id: block.id });
    for (const line of lines) this.drawLine(f, line, x, w, null, size);
    if (block.level === 2) { f.y -= 1; f.ops.push(`q ${PDF_COLOR.rule} 0.6 w ${pdfNum(x)} ${pdfNum(f.y)} m ${pdfNum(x + w)} ${pdfNum(f.y)} l S Q`); }
    f.y -= after;
    return f;
  }
  placeList(f, block, x, w, base, opts = {}) {
    const indent = block.ordered ? 22 : 15;
    let num = block.start || 1;
    for (const item of block.items) {
      const marker = block.ordered ? `${num}.` : '•'; num++;
      const lh = base * PDF_STYLE.lead;
      f = this.ensure(f, lh);
      const face = this.faces.regular; const mt = face.fit(marker); const mw = face.width(mt, base);
      f.ops.push(`BT /${face.label} ${pdfNum(base)} Tf ${pdfNum(x + indent - 5 - mw)} ${pdfNum(f.y - (lh - base) / 2 - 0.78 * base)} Td ${PDF_COLOR.text} ${face.encode(mt)} Tj ET`);
      if (item.length) f = this.placeBlocks(f, item, x + indent, w - indent, base, Object.assign({}, opts, { tight: true })); else f.y -= lh;
      f.y -= 1;
    }
    f.y -= opts.tight ? 1 : PDF_STYLE.para - 1;
    return f;
  }
  placeQuote(f, block, x, w, base, opts) {
    const start = f; const y0 = f.y;
    f = this.placeBlocks(f, block.blocks, x + 12, w - 12, base, opts);
    const bar = (fr, top, bottom) => fr.ops.push(`q ${PDF_COLOR.quote} ${pdfNum(x + 2)} ${pdfNum(bottom)} 2 ${pdfNum(Math.max(0, top - bottom))} re f Q`);
    if (f === start) bar(f, y0, f.y + 2); else { bar(start, y0, start.bottom); bar(f, this.topY, f.y + 2); }
    f.y -= 2;
    return f;
  }
  placeCode(f, block, x, w, base) {
    const size = PDF_STYLE.code; const face = this.faces.regular; const pad = 4; const lh = size * 1.3; const maxW = w - 2 * pad;
    const lines = [];
    for (let ln of block.text.split('\n')) {
      ln = face.fit(ln.replace(/\t/g, '    ')) || ' ';
      while (face.width(ln, size) > maxW && ln.length > 1) { let k = ln.length; while (k > 1 && face.width(ln.slice(0, k), size) > maxW) k = Math.max(1, Math.floor(k * 0.9)); lines.push(ln.slice(0, k)); ln = ln.slice(k); }
      lines.push(ln);
    }
    for (const ln of lines) {
      f = this.ensure(f, lh);
      f.ops.push(`q ${PDF_COLOR.shade} ${pdfNum(x)} ${pdfNum(f.y - lh)} ${pdfNum(w)} ${pdfNum(lh)} re f Q`, `BT /${face.label} ${pdfNum(size)} Tf ${pdfNum(x + pad)} ${pdfNum(f.y - lh + 0.32 * size)} Td ${PDF_COLOR.text} ${face.encode(ln)} Tj ET`);
      f.y -= lh;
    }
    f.y -= PDF_STYLE.para;
    return f;
  }
  placeRule(f, x, w) { f = this.ensure(f, 10); f.ops.push(`q ${PDF_COLOR.rule} 0.5 w ${pdfNum(x)} ${pdfNum(f.y - 5)} m ${pdfNum(x + w)} ${pdfNum(f.y - 5)} l S Q`); f.y -= 10; return f; }
  imageName(src) { let name = this.imageNames.get(src); if (!name) { name = `Im${this.imageNames.size + 1}`; this.imageNames.set(src, name); } return name; }
  placeImage(f, block, x, w, base) {
    const img = this.images.get(block.src);
    if (!img || img.kind === 'failed') {
      const why = img && img.reason ? ` not available (${img.reason})` : '';
      const runs = [{ text: `[Image${why}${block.alt ? `: ${block.alt}` : ''}]`, muted: true, small: true }];
      if (!/^data:/i.test(block.src)) runs.push({ text: ` ${displayUrl(block.src, 100)}`, muted: true, small: true, link: { kind: 'external', href: block.src } });
      return this.placeParagraph(f, { type: 'paragraph', runs }, x, w, base);
    }
    const srcW = img.origW || img.w; const srcH = img.origH || img.h;
    let iw = (block.width || srcW) * 0.75; let ih = block.width && block.height ? block.height * 0.75 : iw * srcH / srcW;
    const maxH = this.contentH - 24;
    if (iw > w) { ih *= w / iw; iw = w; }
    if (ih > maxH) { iw *= maxH / ih; ih = maxH; }
    if (iw < 6 || ih < 6) return f;
    f = this.ensure(f, ih + 4);
    f.ops.push(`q ${pdfNum(iw)} 0 0 ${pdfNum(ih)} ${pdfNum(x)} ${pdfNum(f.y - ih)} cm /${this.imageName(block.src)} Do Q`);
    if (block.link) this.addLink(f, block.link, x, f.y - ih, iw, ih);
    f.y -= ih + 3;
    if (block.alt && /\s/.test(block.alt) && !/\.(png|jpe?g|gif|svg|webp)$/i.test(block.alt)) f = this.placeParagraph(f, { type: 'paragraph', runs: [{ text: block.alt, muted: true, small: true }] }, x, w, base, { after: 2 });
    f.y -= PDF_STYLE.para - 2;
    return f;
  }
  measureBlocks(blocks, base) { // { min, max } content widths (unbreakable word / single line)
    let min = 0, max = 0;
    for (const b of blocks || []) {
      if (b.type === 'paragraph' || b.type === 'heading') {
        const size = b.type === 'heading' ? (PDF_STYLE.h[b.level] || PDF_STYLE.h[6])[0] : base;
        let lineW = 0; for (const t of this.tokenize(b.runs, size)) { if (t.br) { max = Math.max(max, lineW); lineW = 0; continue; } lineW += t.w; if (!t.space) min = Math.max(min, t.w); }
        max = Math.max(max, lineW + (b.indent || 0)); min = Math.max(min, Math.min(min + (b.indent || 0), lineW + (b.indent || 0)));
      } else if (b.type === 'list') { for (const it of b.items) { const m = this.measureBlocks(it, base); min = Math.max(min, m.min + 22); max = Math.max(max, m.max + 22); } }
      else if (b.type === 'quote') { const m = this.measureBlocks(b.blocks, base); min = Math.max(min, m.min + 12); max = Math.max(max, m.max + 12); }
      else if (b.type === 'table') { const cw = this.tableColumns(b, base); const s = (a) => a.reduce((x, y) => x + y, 0); min = Math.max(min, s(cw.min)); max = Math.max(max, s(cw.max)); }
      else if (b.type === 'code') { const face = this.faces.regular; for (const ln of b.text.split('\n')) { const lw = face.width(face.fit(ln), PDF_STYLE.code) + 8; max = Math.max(max, lw); min = Math.max(min, Math.min(lw, 60)); } }
      else if (b.type === 'image') { const img = this.images.get(b.src); const iw = img && img.kind !== 'failed' ? Math.min((b.width || img.origW || img.w) * 0.75, 180) : 60; min = Math.max(min, Math.min(iw, 60)); max = Math.max(max, iw); }
    }
    return { min, max };
  }
  tableColumns(block, base) {
    const pad = 3; const ncols = Math.max(1, ...block.rows.map((r) => r.cells.reduce((a, c) => a + (c.colspan || 1), 0)));
    const min = new Array(ncols).fill(0); const max = new Array(ncols).fill(0);
    for (const row of block.rows) {
      let c = 0;
      for (const cell of row.cells) {
        const span = Math.min(cell.colspan || 1, ncols - c); if (span < 1) break;
        const saved = this.forceBold; this.forceBold = !!cell.header;
        const m = this.measureBlocks(cell.blocks, PDF_STYLE.table); this.forceBold = saved;
        for (let k = 0; k < span; k++) { min[c + k] = Math.max(min[c + k], (m.min + 2 * pad) / span); max[c + k] = Math.max(max[c + k], (m.max + 2 * pad) / span); }
        c += span;
      }
    }
    return { min, max, ncols };
  }
  placeTable(f, block, x, w, base, opts = {}) {
    const pad = 3; const size = PDF_STYLE.table;
    const { min, max, ncols } = this.tableColumns(block, base);
    const sum = (a) => a.reduce((p, q) => p + q, 0);
    const sMin = sum(min); const sMax = sum(max);
    let widths;
    if (sMax <= w) widths = max.map((v) => v + (w - sMax) * (sMax ? v / sMax : 1 / ncols));
    else if (sMin <= w) widths = max.map((v, i) => min[i] + (w - sMin) * ((v - min[i]) / ((sMax - sMin) || 1)));
    else widths = min.map((v) => v * w / sMin);
    const renderRow = (row) => {
      const cells = []; let c = 0;
      for (const cell of row.cells) {
        const span = Math.min(cell.colspan || 1, ncols - c); if (span < 1) break;
        const cw = sum(widths.slice(c, c + span));
        const frag = this.fragment(cw - 2 * pad);
        const saved = this.forceBold; this.forceBold = !!cell.header;
        this.placeBlocks(frag, cell.blocks, 0, cw - 2 * pad, size, { tight: true });
        this.forceBold = saved;
        cells.push({ frag, w: cw, header: !!cell.header, h: -frag.y + 2 * pad - (cell.blocks.length ? 1.5 : 0) });
        c += span;
      }
      const h = Math.max(size * PDF_STYLE.lead + 2 * pad, ...cells.map((k) => k.h));
      return { cells, h, header: !!row.header };
    };
    const drawRow = (fr, r) => {
      const top = fr.y; let cx = x;
      for (const k of r.cells) {
        if (k.header) fr.ops.push(`q ${PDF_COLOR.thead} ${pdfNum(cx)} ${pdfNum(top - r.h)} ${pdfNum(k.w)} ${pdfNum(r.h)} re f Q`);
        fr.ops.push(`q ${PDF_COLOR.rule} 0.5 w ${pdfNum(cx)} ${pdfNum(top - r.h)} ${pdfNum(k.w)} ${pdfNum(r.h)} re S Q`);
        this.paste(fr, k.frag, cx + pad, top - pad);
        cx += k.w;
      }
      fr.y -= r.h;
      return fr;
    };
    const headers = []; for (const r of block.rows) { if (!r.header) break; headers.push(r); }
    const headerRenders = headers.map(renderRow);
    f.y -= 2;
    for (let i = 0; i < block.rows.length; i++) {
      const row = block.rows[i];
      const r = i < headers.length ? headerRenders[i] : renderRow(row);
      if (f.paged && r.h > this.contentH - 20) { // a row taller than a page: stack its cells
        for (let k = 0; k < row.cells.length; k++) {
          const label = headers.length && headers[0].cells[k] ? runsText((headers[0].cells[k].blocks.find((b) => b.type === 'paragraph') || { runs: [] }).runs) : '';
          if (label) f = this.placeParagraph(f, { type: 'paragraph', runs: [{ text: label, bold: true }] }, x + 6, w - 6, size, { tight: true });
          f = this.placeBlocks(f, row.cells[k].blocks, x + 6, w - 6, size, { tight: true });
        }
        f = this.placeRule(f, x, w);
        continue;
      }
      const before = f; f = this.ensure(f, r.h);
      if (f !== before && i >= headers.length) for (const hr of headerRenders) f = drawRow(f, hr);
      f = drawRow(f, r);
    }
    f.y -= opts.tight ? 3 : PDF_STYLE.para + 2;
    return f;
  }
  placeBlocks(f, blocks, x, w, base, opts = {}) {
    for (const b of blocks || []) {
      switch (b.type) {
        case 'heading': f = this.placeHeading(f, b, x, w); break;
        case 'paragraph': f = this.placeParagraph(f, b, x, w, base, opts); break;
        case 'list': f = this.placeList(f, b, x, w, base, opts); break;
        case 'table': f = this.placeTable(f, b, x, w, base, opts); break;
        case 'image': f = this.placeImage(f, b, x, w, base); break;
        case 'rule': f = this.placeRule(f, x, w); break;
        case 'code': f = this.placeCode(f, b, x, w, base); break;
        case 'quote': f = this.placeQuote(f, b, x, w, base, opts); break;
        default: break;
      }
    }
    return f;
  }
  placeTocLine(f, entry) {
    const size = entry.level <= 2 ? 10 : 9.5; const face = entry.level <= 2 ? this.faces.bold : this.faces.regular; const rf = this.faces.regular;
    const indent = entry.level <= 2 ? 0 : 16; const numW = rf.width('999', size) + 4; const left = PDF_PAGE.left; const right = PDF_PAGE.w - PDF_PAGE.right;
    const full = face.fit(entry.title); const avail = this.contentW - indent - numW - 8;
    let t = full; const ell = face.fit('…');
    while (t && face.width(t, size) > avail) { t = t.slice(0, -2).replace(/\s+$/, ''); }
    if (t !== full) t = `${t}${ell}`;
    const lh = size * 1.5; f = this.ensure(f, lh);
    const baseline = f.y - (lh - size) / 2 - 0.78 * size; const x = left + indent; const tw = face.width(t, size);
    f.ops.push(`BT /${face.label} ${pdfNum(size)} Tf ${pdfNum(x)} ${pdfNum(baseline)} Td ${PDF_COLOR.text} ${face.encode(t)} Tj ET`);
    if (right - numW - (x + tw + 4) > 12) f.ops.push(`q ${PDF_COLOR.rule} 0.5 w [1 2] 0 d ${pdfNum(x + tw + 4)} ${pdfNum(baseline + 1)} m ${pdfNum(right - numW)} ${pdfNum(baseline + 1)} l S Q`);
    f.ops.push(() => { const d = this.dests.get(entry.id); const s = rf.fit(d ? String(d.page + 1) : '?'); return `BT /${rf.label} ${pdfNum(size)} Tf ${pdfNum(right - rf.width(s, size))} ${pdfNum(baseline)} Td ${PDF_COLOR.text} ${rf.encode(s)} Tj ET`; });
    this.addLink(f, { kind: 'internal', dest: entry.id }, x, baseline - 0.25 * size, right - x, size * 1.2);
    f.y -= lh;
    return f;
  }
  // doc: { title, meta: [{ label, value, link? }], legend, blocks, toc (default true) }
  render(doc) {
    this.pages = []; this.outline = []; this.dests = new Map();
    let f = this.newPage();
    f = this.placeBlocks(f, doc.blocks, PDF_PAGE.left, this.contentW, PDF_STYLE.body);
    const body = this.pages;
    this.pages = []; f = this.newPage();
    f = this.placeHeading(f, { type: 'heading', level: 1, runs: [{ text: doc.title }] }, PDF_PAGE.left, this.contentW);
    for (const m of doc.meta || []) f = this.placeParagraph(f, { type: 'paragraph', runs: [{ text: `${m.label}: `, bold: true, small: true, muted: true }, { text: m.value, small: true, muted: !m.link, link: m.link || null }] }, PDF_PAGE.left, this.contentW, PDF_STYLE.body, { after: 1 });
    if (doc.legend) { f.y -= 4; f = this.placeParagraph(f, { type: 'paragraph', runs: [{ text: doc.legend, small: true, muted: true }] }, PDF_PAGE.left, this.contentW, PDF_STYLE.body); }
    if (doc.toc !== false && this.outline.length) {
      f = this.placeHeading(f, { type: 'heading', level: 2, runs: [{ text: doc.tocTitle || 'Contents' }] }, PDF_PAGE.left, this.contentW);
      for (const e of this.outline) f = this.placeTocLine(f, e);
    }
    const front = this.pages;
    for (const d of this.dests.values()) d.page += front.length;
    this.pages = [...front, ...body];
    this.pages.forEach((p, i) => { p.index = i; });
    return this;
  }
  footerOps(pageNo, total) {
    const face = this.faces.regular; const size = 8; const y = PDF_PAGE.bottom - 24;
    const right = face.fit(`Page ${pageNo} of ${total}`); const rw = face.width(right, size);
    const full = face.fit(this.footerLeft || ''); let left = full; const maxW = this.contentW - rw - 20;
    while (left && face.width(left, size) > maxW) left = left.slice(0, -2);
    if (left !== full) left = `${left.replace(/\s+$/, '')}${face.fit('…')}`;
    const ops = [`q ${PDF_COLOR.rule} 0.5 w ${pdfNum(PDF_PAGE.left)} ${pdfNum(y + 11)} m ${pdfNum(PDF_PAGE.w - PDF_PAGE.right)} ${pdfNum(y + 11)} l S Q`];
    if (left) ops.push(`BT /${face.label} ${pdfNum(size)} Tf ${pdfNum(PDF_PAGE.left)} ${pdfNum(y)} Td ${PDF_COLOR.muted} ${face.encode(left)} Tj ET`);
    ops.push(`BT /${face.label} ${pdfNum(size)} Tf ${pdfNum(PDF_PAGE.w - PDF_PAGE.right - rw)} ${pdfNum(y)} Td ${PDF_COLOR.muted} ${face.encode(right)} Tj ET`);
    return ops;
  }
  emitImage(pdf, img) {
    const base = `/Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /BitsPerComponent 8`;
    if (img.kind === 'jpeg') return pdf.add({ dict: `<< ${base} /ColorSpace /${img.gray ? 'DeviceGray' : 'DeviceRGB'} /Filter /DCTDecode${img.cmyk ? ' /Decode [1 0 1 0 1 0 1 0]' : ''} >>`, stream: img.data, raw: true });
    if (img.kind === 'rgbz') return pdf.add({ dict: `<< ${base} /ColorSpace /DeviceRGB /Filter /FlateDecode /DecodeParms << /Predictor 12 /Colors 3 /BitsPerComponent 8 /Columns ${img.w} >> >>`, stream: img.data, raw: true });
    return pdf.add({ dict: `<< ${base} /ColorSpace /DeviceRGB >>`, stream: img.data }); // raw RGB rows (no predictor), the writer may deflate it
  }
  emitOutline(pdf, pageIds) {
    const entries = this.outline.filter((e) => this.dests.has(e.id));
    if (!entries.length) return null;
    const rootId = pdf.alloc(); const items = []; let lastTop = null;
    for (const e of entries) { const node = { id: pdf.alloc(), e, children: [] }; if (e.level <= 2 || !lastTop) { items.push(node); lastTop = node; } else lastTop.children.push(node); }
    const emitList = (nodes, parentId) => nodes.forEach((node, i) => {
      const d = this.dests.get(node.e.id);
      const parts = [`/Title ${pdfTextString(node.e.title)}`, `/Parent ${parentId} 0 R`, `/Dest [${pageIds[d.page]} 0 R /XYZ 0 ${pdfNum(Math.min(PDF_PAGE.h, d.y + 8))} 0]`];
      if (i > 0) parts.push(`/Prev ${nodes[i - 1].id} 0 R`); if (i < nodes.length - 1) parts.push(`/Next ${nodes[i + 1].id} 0 R`);
      if (node.children.length) { parts.push(`/First ${node.children[0].id} 0 R /Last ${node.children[node.children.length - 1].id} 0 R /Count -${node.children.length}`); emitList(node.children, node.id); }
      pdf.set(node.id, `<< ${parts.join(' ')} >>`);
    });
    emitList(items, rootId);
    pdf.set(rootId, `<< /Type /Outlines /First ${items[0].id} 0 R /Last ${items[items.length - 1].id} 0 R /Count ${items.length} >>`);
    return rootId;
  }
  // opts: { deflate(Uint8Array) -> Promise<Uint8Array>, meta: { title, author?, subject, keywords, creator }, fileId }
  async build(opts = {}) {
    const pdf = new PdfWriter();
    const catalogId = pdf.alloc(); const pagesId = pdf.alloc(); const resId = pdf.alloc();
    const pageIds = this.pages.map(() => pdf.alloc()); const total = this.pages.length;
    const xobjs = [];
    for (const [src, name] of this.imageNames) { const img = this.images.get(src); if (img) xobjs.push(`/${name} ${this.emitImage(pdf, img)} 0 R`); }
    const enc = new TextEncoder();
    this.pages.forEach((p, i) => {
      const content = [...p.ops, ...this.footerOps(i + 1, total)].map((op) => (typeof op === 'function' ? op() : op)).filter(Boolean).join('\n');
      const contentId = pdf.add({ dict: '<< >>', stream: enc.encode(content) });
      const annots = [];
      for (const a of p.annots) {
        const rect = `[${a.rect.map(pdfNum).join(' ')}]`;
        if (a.link.kind === 'internal') { const d = this.dests.get(a.link.dest); if (d) annots.push(pdf.add(`<< /Type /Annot /Subtype /Link /Rect ${rect} /Border [0 0 0] /Dest [${pageIds[d.page]} 0 R /XYZ 0 ${pdfNum(Math.min(PDF_PAGE.h, d.y + 8))} 0] >>`)); continue; }
        if (a.link.href) annots.push(pdf.add(`<< /Type /Annot /Subtype /Link /Rect ${rect} /Border [0 0 0] /A << /S /URI /URI ${pdfUriString(a.link.href)} >> >>`));
      }
      pdf.set(pageIds[i], `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${pdfNum(PDF_PAGE.w)} ${pdfNum(PDF_PAGE.h)}] /Resources ${resId} 0 R /Contents ${contentId} 0 R${annots.length ? ` /Annots [${annots.map((id) => `${id} 0 R`).join(' ')}]` : ''} >>`);
    });
    const fonts = [this.faces.regular, this.faces.bold].map((face) => `/${face.label} ${face.emit(pdf)} 0 R`);
    pdf.set(resId, `<< /ProcSet [/PDF /Text /ImageB /ImageC] /Font << ${fonts.join(' ')} >>${xobjs.length ? ` /XObject << ${xobjs.join(' ')} >>` : ''} >>`);
    pdf.set(pagesId, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${total} >>`);
    const outlinesId = this.emitOutline(pdf, pageIds);
    pdf.set(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R${outlinesId ? ` /Outlines ${outlinesId} 0 R /PageMode /UseOutlines` : ''} >>`);
    const m = opts.meta || {}; const date = pdfDate(new Date());
    const infoId = pdf.add(`<< /Title ${pdfTextString(m.title || '')} ${m.author ? `/Author ${pdfTextString(m.author)} ` : ''}/Subject ${pdfTextString(m.subject || '')} /Keywords ${pdfTextString(m.keywords || '')} /Creator ${pdfTextString(m.creator || '')} /Producer ${pdfTextString(m.creator || '')} /CreationDate (${date}) /ModDate (${date}) >>`);
    return pdf.build({ rootId: catalogId, infoId, deflate: opts.deflate, fileId: opts.fileId });
  }
}

/* ------------------------------------------------------------------ PDF: the course document */
const PDF_FORMAT_VERSION = 2; // bump to re-generate all course PDFs after layout changes
// Page chrome that is not content: navigation, action menus, the page title (rendered by the PDF writer), footers.
const PAGE_CHROME_SELECTOR = '#page-header, .page-header-headings, .secondary-navigation, .tertiary-navigation, .activity-navigation, [data-region="activity-navigation"], .breadcrumb, nav, .fitem_actionbuttons, .form-buttons, .stickyfooter, .hidden-print, #maincontent, .comment-area, .modal, .dropdown-menu, .singlebutton, .urlselect, .groupselector, .activity-actions, [data-region="blocks-column"], .block_settings, .skiplinks, .tooltip, .popover, .overlay-icon-container, .loading-icon, .drawer, #page-footer, footer, .activity-header, [data-for="page-activity-header"], .box.boxaligncenter.quizattempt, .notifications, .collapsible-actions';
// Main content of a module page as clean HTML (no scripts, chrome or volatile ids), without the activity title/header.
function captureMainHtml(ctx, doc, cm) {
  const main = doc.querySelector('#region-main') || doc.querySelector('div[role="main"], [role="main"]') || doc.body;
  const el = parseEl(ctx, main ? main.innerHTML : '');
  if (!el) return '';
  cleanContent(el);
  el.querySelectorAll(PAGE_CHROME_SELECTOR).forEach((x) => x.remove());
  if (cm && cm.name) for (const h of el.querySelectorAll('h1, h2, h3')) { if (sameStem(textOf(h), cm.name)) { h.remove(); break; } }
  return el.innerHTML.trim();
}
function hashStrong(s) { // two FNV-1a variants -> 64 bit hex
  let a = 0x811c9dc5, b = 0x9747b28c;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193) >>> 0; b = Math.imul(b ^ ((c * 31) & 0xffff), 0x01000193) >>> 0; }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}
const encodeRelPath = (p) => String(p).split('/').map(encodeURIComponent).join('/');
// JPEG dimensions and component count from the SOF marker (for embedding JPEG data as-is).
function jpegInfo(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length < 4 || b[0] !== 0xFF || b[1] !== 0xD8) return null;
  let p = 2;
  while (p + 9 < b.length) {
    if (b[p] !== 0xFF) { p++; continue; }
    const m = b[p + 1];
    if (m === 0xD8 || (m >= 0xD0 && m <= 0xD7) || m === 0x01 || m === 0xFF) { p += 2; continue; }
    const len = (b[p + 2] << 8) | b[p + 3];
    if ((m >= 0xC0 && m <= 0xC3) || (m >= 0xC5 && m <= 0xC7) || (m >= 0xC9 && m <= 0xCB) || (m >= 0xCD && m <= 0xCF)) {
      return { w: (b[p + 7] << 8) | b[p + 8], h: (b[p + 5] << 8) | b[p + 6], components: b[p + 9], progressive: m === 0xC2 || m === 0xC6 || m === 0xCA || m === 0xCE };
    }
    if (m === 0xDA) break;
    p += 2 + len;
  }
  return null;
}
function decodeDataUri(src) {
  const m = /^data:([^;,]+)?((?:;[^;,]+)*),(.*)$/s.exec(src); if (!m) return null;
  const mime = m[1] || 'text/plain'; const b64 = /;base64/i.test(m[2] || '');
  try {
    if (b64) { const bin = typeof atob === 'function' ? atob(m[3]) : Buffer.from(m[3], 'base64').toString('binary'); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return { mime, bytes: out }; }
    return { mime, bytes: new TextEncoder().encode(decodeURIComponent(m[3])) };
  } catch (e) { return null; }
}
function memCache() { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); } }; }
function collectImageSrcs(blocks, out = new Set()) {
  for (const b of blocks || []) {
    if (b.type === 'image' && b.src) out.add(b.src);
    else if (b.type === 'list') b.items.forEach((it) => collectImageSrcs(it, out));
    else if (b.type === 'table') b.rows.forEach((r) => r.cells.forEach((c) => collectImageSrcs(c.blocks, out)));
    else if (b.type === 'quote') collectImageSrcs(b.blocks, out);
  }
  return out;
}
// Fetches and decodes the images of a document (session for Moodle files, GM request for external ones), with a cache.
async function loadDocImages(ctx, blocks) {
  const images = new Map(); const srcs = [...collectImageSrcs(blocks)].slice(0, 400);
  const maxBytes = 12 * 1024 * 1024;
  const decode = async (bytes, mime) => {
    if (ctx.env.decodeImage) return ctx.env.decodeImage(bytes, mime);
    const info = /jpe?g/i.test(mime) || (bytes[0] === 0xFF && bytes[1] === 0xD8) ? jpegInfo(bytes) : null;
    if (info && info.w && info.h && (info.components === 1 || info.components === 3) && !info.progressive) return { kind: 'jpeg', data: bytes, w: info.w, h: info.h, gray: info.components === 1 };
    return null;
  };
  const tasks = srcs.map((src) => async () => {
    try {
      const key = `img:${src.length > 300 ? `data:${hashStrong(src)}` : src}`;
      const cached = await ctx.cache.get(key);
      if (cached && cached.kind) { images.set(src, cached); return; }
      const fail = (reason, permanent) => { images.set(src, { kind: 'failed', reason, permanent: !!permanent }); ctx.log('info', `image not embedded: ${src.slice(0, 110)} (${reason})`); };
      let bytes, mime = '';
      if (/^data:/i.test(src)) { const d = decodeDataUri(src); if (!d) return fail('cannot be decoded', true); bytes = d.bytes; mime = d.mime; }
      else {
        const external = !ctx.moodle.isOwnUrl(src);
        const res = await ctx.env.fetchBinary(src, { external, maxBytes });
        if (res.status >= 400) return fail(`HTTP ${res.status}`, res.status < 500 && res.status !== 429 && res.status !== 408); // 404/403: missing on the site
        if (!res.data) return fail('empty response', false);
        mime = String((res.headers || {})['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (/^text\/html/.test(mime)) return fail('not an image (HTML page)', false);
        bytes = res.data instanceof Uint8Array ? res.data : (res.data instanceof ArrayBuffer ? new Uint8Array(res.data) : new Uint8Array(await res.data.arrayBuffer()));
        if (!bytes.length) return fail('empty file', false);
        if (bytes.length > maxBytes) return fail(`larger than ${fmtBytes(maxBytes)}`, true);
      }
      let img = await decode(bytes, mime);
      if (!img) return fail(ctx.env.decodeImage ? 'cannot be decoded' : 'no image decoder outside the browser', true);
      if (img.kind === 'rgb') { // predictor rows from the canvas: compress now, cache the compressed form
        if (ctx.env.deflate) { try { img = { kind: 'rgbz', data: await ctx.env.deflate(img.data), w: img.w, h: img.h, origW: img.origW, origH: img.origH }; } catch (e) { /* keep raw */ } }
        if (img.kind === 'rgb') { const stride = 1 + img.w * 3; const raw = new Uint8Array(img.w * 3 * img.h); for (let y = 0; y < img.h; y++) raw.set(img.data.subarray(y * stride + 1, y * stride + stride), y * img.w * 3); img = { kind: 'rgbraw', data: raw, w: img.w, h: img.h, origW: img.origW, origH: img.origH }; }
      }
      images.set(src, img);
      try { await ctx.cache.set(key, Object.assign({ ts: Date.now() }, img)); } catch (e) { /* cache is optional */ }
    } catch (e) { if (e instanceof SessionExpiredError) throw e; images.set(src, { kind: 'failed', reason: e.message || 'error', permanent: /larger than/.test(e.message || '') }); ctx.log('info', `image not embedded: ${src.slice(0, 110)} (${e.message})`); }
  });
  const results = await runPool(tasks, ctx.config.concurrency || 2, ctx.shouldAbort);
  for (const r of results) if (r && r.error instanceof SessionExpiredError) throw r.error;
  return images;
}
async function pdfFaces(ctx) {
  if (ctx.pdfFonts === undefined) {
    ctx.pdfFonts = null;
    try {
      const f = ctx.env.loadFonts ? await ctx.env.loadFonts() : null;
      if (f && f.regular) ctx.pdfFonts = { regular: new TrueTypeFont(f.regular), bold: f.bold ? new TrueTypeFont(f.bold) : null };
    } catch (e) { ctx.log('warn', `PDF font not available (${e.message}); using the built-in Helvetica (fewer characters, e.g. no Greek letters)`); }
    if (!ctx.pdfFonts) ctx.log('debug', 'course PDF: no TrueType font loaded, using Helvetica');
  }
  const r = ctx.pdfFonts && ctx.pdfFonts.regular; const b = ctx.pdfFonts && (ctx.pdfFonts.bold || ctx.pdfFonts.regular);
  return { regular: new FontFace(r || null, 'F1', false), bold: new FontFace(b || null, 'F2', true) };
}
function fileLinkRuns(path, moodleUrl, label) {
  const name = String(path).split('/').pop();
  const runs = [{ text: label || name, link: { kind: 'file', href: encodeRelPath(path), path } }];
  if (moodleUrl) runs.push({ text: ' (Moodle)', muted: true, small: true, link: { kind: 'moodle', href: moodleUrl } });
  return runs;
}
// Builds the block model of one course: course page (sections, labels, descriptions) plus the captured activity pages.
function buildCourseDoc(ctx, course, model, cmf, events, items) {
  const root = ctx.moodle.root;
  const urlToPath = new Map(); for (const it of items || []) if (it.kind === 'file' && it.url) urlToPath.set(fileKey(normalizeFileUrl(it.url)), inCourse(course, it.path));
  const pathToUrl = new Map(); for (const it of items || []) if (it.kind === 'file' && it.url) pathToUrl.set(inCourse(course, it.path), it.url);
  const cmIds = new Set(); const secByNumber = new Map(); const secIds = new Set();
  for (const sm of model) { secIds.add(sm.section.id); if (sm.section.number != null) secByNumber.set(sm.section.number, sm.section.id); for (const slot of sm.entries) if (slot.result && slot.result.entry && slot.cm.modname !== 'label') cmIds.add(slot.cm.id); }
  const resolveLink = (href) => {
    const clean = normalizeFileUrl(href);
    if (/\/pluginfile\.php\//.test(clean)) { const p = urlToPath.get(fileKey(clean)); if (p) return { kind: 'file', href: encodeRelPath(p), path: p, moodle: clean }; }
    if (ctx.moodle.isOwnUrl(clean)) {
      const m = /\/mod\/[a-z0-9_]+\/view\.php\?(?:[^#]*&)?id=(\d+)/.exec(clean); if (m && cmIds.has(Number(m[1]))) return { kind: 'internal', dest: `cm-${m[1]}` };
      const s = /\/course\/(?:view|section)\.php\?(?:[^#]*&)?id=(\d+)(?:&section=(\d+))?(?:#section-(\d+))?/.exec(clean);
      if (s && Number(s[1]) === Number(course.id) && (s[2] || s[3]) && secByNumber.has(Number(s[2] || s[3]))) return { kind: 'internal', dest: `sec-${secByNumber.get(Number(s[2] || s[3]))}` };
      const sid = /\/course\/section\.php\?id=(\d+)/.exec(clean); if (sid && secIds.has(Number(sid[1]))) return { kind: 'internal', dest: `sec-${sid[1]}` };
      return { kind: 'moodle', href: clean };
    }
    return { kind: 'external', href: clean };
  };
  const toBlocks = (html, minLevel) => { const el = parseEl(ctx, html || ''); return el ? htmlToBlocks(el, root, { resolveLink, resolveImage: normalizeFileUrl, minHeadingLevel: minLevel || 4 }) : []; };
  const P = (runs, extra) => Object.assign({ type: 'paragraph', runs: Array.isArray(runs) ? runs : [{ text: String(runs) }] }, extra || {});
  const H = (level, runs, extra) => Object.assign({ type: 'heading', level, runs: Array.isArray(runs) ? runs : [{ text: String(runs) }] }, extra || {});
  const noteRuns = (t, fmt = { muted: true, italic: true, small: true }) => { // plain text, URLs become links
    const out = []; const re = /https?:\/\/[^\s)]+/g; let last = 0; let m;
    while ((m = re.exec(t))) { if (m.index > last) out.push(Object.assign({ text: t.slice(last, m.index) }, fmt)); out.push(Object.assign({ text: m[0] }, fmt, { link: resolveLink(m[0]) })); last = m.index + m[0].length; }
    if (last < t.length) out.push(Object.assign({ text: t.slice(last) }, fmt));
    return out;
  };
  const blocks = [];
  if (events && events.length) {
    const now = Date.now() / 1000;
    blocks.push(H(2, 'Deadlines and dates', { id: 'deadlines', toc: true }));
    blocks.push(P([{ text: 'From the course calendar: quiz opens/closes, assignments due, course events. Passed dates are struck through.', muted: true, small: true }]));
    const items = events.map((e) => {
      const passed = e.timesort < now - 86400; const what = e.name || e.activity || 'event';
      const kinds = { course: 'course event', user: 'personal event', site: 'site event', category: 'category event', group: 'group event' };
      const kind = e.modname ? modTag(e.modname) : (kinds[e.type] || e.typeText || e.type || '');
      const runs = [{ text: `${fmtDate(e.time)}${e.duration && e.duration < 86400 * 7 ? `–${fmtDate(e.time + e.duration).slice(11)}` : ''} · `, bold: !passed, strike: passed, muted: passed }, { text: what, strike: passed, muted: passed, link: e.url ? resolveLink(e.url) : null }];
      if (kind) runs.push({ text: ` (${kind})`, muted: true, small: true, strike: passed }); if (e.location) runs.push({ text: ` · ${e.location}`, muted: passed, strike: passed });
      return [P(runs)];
    });
    blocks.push({ type: 'list', ordered: false, start: 1, items });
  }
  for (const secModel of model) {
    const s = secModel.section;
    blocks.push(H(2, s.folder || s.name, { id: `sec-${s.id}`, toc: true, breakBefore: 'soft' }));
    if (s.availabilityHtml) { const t = textOf(parseEl(ctx, s.availabilityHtml)); if (t) blocks.push(P(noteRuns(`Restriction: ${t}`))); }
    if (s.summaryHtml) blocks.push(...toBlocks(s.summaryHtml));
    const sfiles = (secModel.summaryFiles || []).map((f) => [P(fileLinkRuns(f, pathToUrl.get(f), null))]);
    if (sfiles.length) blocks.push({ type: 'list', ordered: false, start: 1, items: sfiles });
    for (const n of secModel.summaryNotes || []) blocks.push(P(noteRuns(n)));
    if (!secModel.entries.length && !s.summaryHtml) blocks.push(P(noteRuns('no activities')));
    for (const slot of secModel.entries) {
      const cm = slot.cm; const r = slot.result; const e = r && r.entry;
      if (!e) {
        if (cm.modname === 'subsection') { const target = cm.delegateSectionId && secIds.has(cm.delegateSectionId) ? { kind: 'internal', dest: `sec-${cm.delegateSectionId}` } : null; blocks.push(P([{ text: 'Subsection: ', bold: true }, { text: cm.name, link: target }, { text: target ? ' (see its own section)' : '', muted: true, small: true }])); }
        continue;
      }
      if (cm.modname === 'label') {
        blocks.push(...toBlocks(e.descHtml || cm.labelHtml || cm.descriptionHtml));
        const lf = e.files.map((f) => [P(fileLinkRuns(f, pathToUrl.get(f), null))]); if (lf.length) blocks.push({ type: 'list', ordered: false, start: 1, items: lf });
        for (const n of e.notes) blocks.push(P(noteRuns(n)));
        continue;
      }
      blocks.push(H(3, [{ text: e.title || cm.name }, { text: `  [${e.tag}]`, muted: true, small: true }], { id: `cm-${cm.id}`, toc: true }));
      const meta = [];
      if (cm.url) meta.push({ text: 'Open in Moodle', small: true, link: { kind: 'moodle', href: cm.url } });
      const hasFacts = (e.parts || []).some((p) => p.facts); // quiz: dates and rules are listed below, not repeated here
      const cms = cmStatusLines(ctx, cm).filter((x) => !/^Restriction:/.test(x)); const hasCompl = cms.some((x) => /^Completion:/.test(x));
      const status = [...new Set([...(hasFacts ? [] : e.info || []).filter((x) => !(hasCompl && /^Completion:/.test(x))), ...cms])];
      for (const line of status) { if (meta.length) meta.push({ text: '  ·  ', muted: true, small: true }); meta.push({ text: line.replace(/, \d+ fetched$/, ''), small: true, muted: true }); }
      if (e.link && (cm.modname === 'url' || (e.link !== cm.url && !e.files.length))) { /* a link that is not just the activity itself */ if (meta.length) meta.push({ text: '  ·  ', muted: true, small: true }); meta.push({ text: 'Link: ', small: true, bold: true }); meta.push({ text: displayUrl(e.link, 120), small: true, link: resolveLink(e.link) }); }
      if (meta.length) blocks.push(P(meta));
      if (cm.uservisible === false) blocks.push(P(noteRuns('Not accessible (restricted or hidden)')));
      if (cm.availabilityHtml) { // restriction as Moodle shows it, with its links
        const rb = toBlocks(cm.availabilityHtml).filter((b) => b.type === 'paragraph' || b.type === 'list');
        const small = (bs) => bs.forEach((b) => { if (b.type === 'paragraph') b.runs.forEach((r) => { r.small = true; if (!r.link) r.muted = true; }); else if (b.type === 'list') b.items.forEach(small); });
        small(rb);
        if (rb.length && rb[0].type === 'paragraph') rb[0].runs.unshift({ text: 'Restriction: ', bold: true, small: true, muted: true });
        blocks.push(...rb);
      }
      const partBlocks = (e.parts || []).map((p) => (p.html ? toBlocks(p.html) : null));
      let descBlocks = e.descHtml ? toBlocks(e.descHtml) : (e.desc ? [P(e.desc)] : []);
      if (descBlocks.length && partBlocks.some(Boolean)) { // some modules (feedback, choice) repeat the description inside the page
        const dt = blocksText(descBlocks).replace(/\s+/g, ' ').trim();
        if (dt.length > 20 && partBlocks.some((pb) => pb && blocksText(pb).replace(/\s+/g, ' ').includes(dt))) descBlocks = [];
      }
      blocks.push(...descBlocks);
      const hasDiscussions = (e.parts || []).some((p) => p.discussion); // forum: files are listed with their posts
      if (e.files.length && !hasDiscussions) blocks.push({ type: 'list', ordered: false, start: 1, items: e.files.map((f) => [P(fileLinkRuns(f, pathToUrl.get(f), null))]) });
      for (const [pi, part] of (e.parts || []).entries()) {
        if (part.title) blocks.push(H(4, part.title));
        if (part.facts && part.facts.length) blocks.push({ type: 'list', ordered: false, start: 1, items: part.facts.map((t) => [P([{ text: t }])]) });
        if (part.html) blocks.push(...(partBlocks[pi] || []));
        if (part.blocks) blocks.push(...part.blocks);
        if (part.discussion) {
          const d = part.discussion;
          blocks.push(H(4, [{ text: d.subject || `Discussion ${d.id}` }], { id: `disc-${d.id}` }));
          const dm = [{ text: `${d.posts.length} post(s)${d.replies != null ? `, ${d.replies} repl${d.replies === 1 ? 'y' : 'ies'}` : ''}${d.pinned ? ' · pinned' : ''}${d.locked ? ' · locked' : ''}`, muted: true, small: true }];
          if (d.url) dm.push({ text: '  ·  ', muted: true, small: true }, { text: 'Open in Moodle', small: true, link: { kind: 'moodle', href: d.url } });
          blocks.push(P(dm));
          const byId = new Map(d.posts.filter((p) => p.id).map((p) => [p.id, p])); const first = d.posts[0];
          for (const p of d.posts) {
            const parent = p.parentId && byId.get(p.parentId);
            const head = [{ text: p.author || 'unknown', bold: true }, { text: `  ${p.time ? fmtDate(p.time) : ''}`, muted: true, small: true }];
            if (p.subject && p.subject !== d.subject) head.push({ text: `  ${p.subject}`, small: true });
            if (parent && parent !== first) head.push({ text: `  (reply to ${parent.author || 'a post'})`, muted: true, small: true });
            blocks.push(P(head, { indent: p !== first && parent && parent !== first ? 12 : 0 }));
            const body = p.html ? toBlocks(p.html) : (p.md ? [P(p.md)] : []);
            for (const b of body) if (b.type === 'paragraph' && parent && parent !== first) b.indent = (b.indent || 0) + 12;
            blocks.push(...body);
            if (p.attachments && p.attachments.length) blocks.push({ type: 'list', ordered: false, start: 1, items: p.attachments.map((a) => [P(a.rel ? fileLinkRuns(a.rel, a.url, a.name) : [{ text: a.name || 'attachment', link: a.url ? { kind: 'moodle', href: a.url } : null }])]) });
          }
        }
      }
      for (const n of e.notes) if (!/^not accessible/.test(n)) blocks.push(P(noteRuns(n)));
    }
  }
  const meta = [{ label: 'Moodle course', value: ctx.moodle.url(`course/view.php?id=${course.id}`), link: { kind: 'moodle', href: ctx.moodle.url(`course/view.php?id=${course.id}`) } }];
  if (course.shortname) meta.push({ label: 'Short name', value: course.shortname });
  if (course.category) meta.push({ label: 'Category', value: course.category });
  meta.push({ label: 'Local folder', value: course.folder });
  meta.push({ label: 'Generated', value: `${fmtDate(new Date())} by boku-sync ${VERSION}` });
  const legend = 'This document mirrors the Moodle course page and the pages behind its activities: section texts, descriptions, pages and books, forum discussions, quiz overviews, assignments, registrations and other activity pages, including images. Downloaded files are not embedded: a file name is a link to the file in the folders next to this PDF, "(Moodle)" opens the original. External links show their address. The PDF is rewritten whenever the course content changes.';
  return { title: course.fullname, meta, legend, blocks, tocTitle: 'Contents' };
}
// Writes "<course's Moodle folder>/<course name> WebsiteData.pdf" when the course content changed since the last run.
async function writeCoursePdf(ctx, course, model, cmf, events, items, cr) {
  const doc = buildCourseDoc(ctx, course, model, cmf, events, items);
  const path = joinPath(course.folder, `${sanitizeName(course.label, 90)} WebsiteData.pdf`);
  const hash = hashStrong(`${PDF_FORMAT_VERSION}\n${doc.title}\n${JSON.stringify(doc.blocks)}`);
  const known = cmf.texts[path];
  const exists = ctx.sink.canStat ? await ctx.sink.stat(path).catch(() => null) : (known ? { size: 1 } : null);
  const unchanged = !!(known && known.hash === hash && exists);
  const retry = unchanged && known.imagesRetry > 0 && (known.imageAttempts || 0) < 3; // images that failed for transient reasons: try again (3 runs)
  if (unchanged && !retry) return null;
  ctx.progress({ phase: 'pdf', course: course.fullname, detail: retry ? 'retrying images of the course PDF' : 'building course PDF' });
  const images = ctx.config.pdfImages !== false ? await loadDocImages(ctx, doc.blocks) : new Map();
  const loaded = [...images.values()].filter((i) => i.kind !== 'failed').length;
  const imagesRetry = [...images.values()].filter((i) => i.kind === 'failed' && !i.permanent).length;
  if (retry && loaded <= (known.imagesLoaded || 0)) { known.imageAttempts = (known.imageAttempts || 0) + 1; known.imagesRetry = imagesRetry; return null; } // nothing gained: keep the PDF
  const faces = await pdfFaces(ctx);
  const renderer = new PdfRenderer({ faces, images, footerLeft: course.fullname });
  renderer.render(doc);
  const bytes = await renderer.build({ deflate: ctx.env.deflate || null, fileId: hash, meta: { title: `${course.fullname} – website data`, creator: `boku-sync ${VERSION}`,
    subject: `Mirror of the Moodle course page and activity pages of ${course.fullname}`, keywords: `boku-sync; course ${course.id}; ${ctx.moodle.root}; content ${hash}` } });
  await ctx.sink.writeBinary(path, typeof Blob !== 'undefined' ? new Blob([bytes], { type: 'application/pdf' }) : bytes);
  cmf.texts[path] = { hash, updatedAt: nowIso(), source: 'pdf', pages: renderer.pages.length, bytes: bytes.length, imagesLoaded: loaded, imagesRetry, imageAttempts: retry ? (known.imageAttempts || 0) + 1 : 0 };
  const rec = { path, size: bytes.length, source: 'pdf' };
  if (!known) cr.new.push(rec); else if (exists) cr.updated.push(rec); else cr.restored.push(rec);
  cr.texts++;
  ctx.log('info', `${known ? 'UPDATED' : 'NEW'}  ${rec.path} (${renderer.pages.length} pages, ${fmtBytes(bytes.length)}, ${loaded} images${images.size - loaded ? `, ${images.size - loaded} not available` : ''})`);
  return { path: rec.path, pages: renderer.pages.length, bytes: bytes.length };
}

/* ------------------------------------------------------------- calendar / deadlines */
// Action events (quiz opens/closes, assignment due, …) and upcoming course events via the session AJAX API (no token needed).
async function collectCourseEvents(ctx, course) {
  const { moodle, env } = ctx;
  const now = Math.floor(Date.now() / 1000);
  const byId = new Map();
  const add = (ev) => {
    if (!ev || !ev.id || byId.has(Number(ev.id))) return;
    if (ev.course && ev.course.id != null && Number(ev.course.id) !== Number(course.id)) return;
    const timesort = Number(ev.timesort || ev.timestart) || 0;
    if (!timesort) return;
    byId.set(Number(ev.id), { id: Number(ev.id), name: decodeEntities(ev.name || '', env).trim(), time: Number(ev.timestart) || timesort, timesort, duration: Number(ev.timeduration) || 0,
      type: ev.eventtype || '', typeText: ev.normalisedeventtypetext ? decodeEntities(ev.normalisedeventtypetext, env) : '', modname: ev.modulename || '',
      activity: ev.activityname ? decodeEntities(ev.activityname, env) : '', cmUrl: ev.url || ev.viewurl || '', url: (ev.action && ev.action.url) || ev.url || ev.viewurl || '',
      actionName: ev.action && ev.action.name ? decodeEntities(ev.action.name, env) : '', actionable: ev.action ? !!ev.action.actionable : null, overdue: !!ev.overdue,
      location: ev.location ? decodeEntities(ev.location, env) : '', cmId: cmIdOfEvent(ev) });
  };
  let after = 0;
  for (let page = 0; page < 4; page++) {
    const data = await moodle.ajax('core_calendar_get_action_events_by_course', { courseid: course.id, timesortfrom: now - 30 * 86400, timesortto: now + 400 * 86400, aftereventid: after, limitnum: 50 });
    const list = (data && Array.isArray(data.events)) ? data.events : [];
    list.forEach(add);
    if (list.length < 50 || !data.lastid) break;
    after = data.lastid;
  }
  try { // plain course events (lectures, exam dates typed in by the teacher) within the user's calendar look-ahead
    const up = await moodle.ajax('core_calendar_get_calendar_upcoming_view', { courseid: course.id, categoryid: 0 });
    ((up && up.events) || []).forEach(add);
  } catch (e) { if (e instanceof SessionExpiredError) throw e; ctx.log('debug', `${course.fullname}: upcoming events not available (${e.message})`); }
  return [...byId.values()].sort((a, b) => a.timesort - b.timesort);
}
function cmIdOfEvent(ev) { // course module the event belongs to (quiz close, assignment due, …)
  if (!ev.modulename) return null;
  for (const u of [ev.url, ev.viewurl, ev.action && ev.action.url]) { const m = /\/mod\/[a-z0-9_]+\/view\.php\?id=(\d+)/.exec(u || ''); if (m) return Number(m[1]); }
  return null;
}
function eventLinesFor(ctx, cm) { // calendar dates of one activity, e.g. "2026-01-31 23:59 · Assignment 1 is due"
  return (ctx.courseEvents || []).filter((e) => e.cmId && cm && e.cmId === cm.id).map((e) => `Calendar: ${fmtDate(e.time)} · ${e.name}`);
}
function eventLine(e, withCourse) {
  const what = e.name || e.activity || 'event';
  const kinds = { course: 'course event', user: 'personal event', site: 'site event', category: 'category event', group: 'group event' };
  const kind = e.modname ? modTag(e.modname) : (kinds[e.type] || e.typeText || e.type || '');
  return `${fmtDate(e.time)}${e.duration && e.duration < 86400 * 7 ? `–${fmtDate(e.time + e.duration).slice(11)}` : ''} · ${withCourse ? `**${withCourse}** · ` : ''}${what}${kind ? ` (${kind})` : ''}${e.location ? ` · ${e.location}` : ''}${e.url ? ` → ${e.url}` : ''}`;
}
function renderDeadlines(manifest, nowSec = Date.now() / 1000) {
  const L = ['# Deadlines and dates', '', `Generated: ${fmtDate(new Date(nowSec * 1000))} · from the Moodle calendar of the synced courses (quiz opens/closes, assignments due, course events).`, ''];
  const all = [];
  for (const c of Object.values(manifest.courses || {})) {
    if (!Array.isArray(c.events) || !c.lastSync || Date.parse(c.lastSync) < nowSec * 1000 - 90 * 86400000) continue;
    for (const e of c.events) all.push({ ...e, course: c.name });
  }
  all.sort((a, b) => a.timesort - b.timesort);
  const upcoming = all.filter((e) => e.timesort >= nowSec - 86400);
  const past = all.filter((e) => e.timesort < nowSec - 86400);
  L.push('## Upcoming', '');
  if (upcoming.length) for (const e of upcoming) L.push(`- ${eventLine(e, e.course)}`); else L.push('_none_');
  L.push('');
  if (past.length) { L.push('## Recently passed', ''); for (const e of past.slice(-30).reverse()) L.push(`- ${eventLine(e, e.course)}`); L.push(''); }
  return L.join('\n');
}

/* ------------------------------------------------------------------ sync engine */
function emptyManifest() { return { version: 1, layout: L.LAYOUT, courses: {}, links: {}, discussions: {}, runs: [] }; }
function courseManifest(manifest, course) {
  const m = manifest.courses[course.id] || (manifest.courses[course.id] = { files: {}, texts: {} });
  m.name = course.fullname; m.folder = course.folder;
  return m;
}
function fileKey(url) {
  return stripQuery(url).replace(/\/mod_folder\/content\/\d+\//, '/mod_folder/content/0/');
}

// Decide what to do with a file item: 'new' | 'updated' | 'restore' | 'skip'
async function planFile(ctx, cmf, item) {
  const key = fileKey(item.url);
  const known = cmf.files[key];
  const local = await ctx.sink.stat(item.path).catch(() => null);
  const oldPathEntry = !known && Object.values(cmf.files).find((f) => f.path === item.path);
  const changed = (a, b) => a != null && b != null && Number(a) !== Number(b);
  if (!item.size && !item.mtime && known && ctx.config.deepCheck && !item.external) {
    // No metadata from the listing: ask the server (HEAD) for size and modification time.
    try {
      const res = await ctx.moodle.head(item.url);
      const h = res.headers || {};
      if (res.status < 400) { item.size = h['content-length'] ? Number(h['content-length']) : item.size; item.mtime = h['last-modified'] ? Math.floor(new Date(h['last-modified']).getTime() / 1000) : item.mtime; }
    } catch (e) { ctx.log('debug', `HEAD failed for ${item.path}: ${e.message}`); }
  }
  if (!known) {
    if (local && !oldPathEntry) {
      if (item.size == null || local.size === item.size) return { action: 'adopt', key, local }; // file already present (for example a manual download)
      return { action: 'updated', key, local };
    }
    if (local && oldPathEntry && item.size != null && local.size === item.size) return { action: 'adopt', key, local };
    return { action: 'new', key, local };
  }
  const metaChanged = changed(known.size, item.size) || changed(known.mtime, item.mtime);
  if (ctx.sink.canStat) {
    // The section or activity was renamed or renumbered on the site: the file belongs at the new path. Checked before
    // "missing locally" – otherwise the state would point to a path where no file is (the old copy stays where it was).
    if (!local && known.path !== item.path && known.status === 'done') return { action: 'new', key, local, reason: 'moved' };
    if (!local) return { action: ctx.config.redownloadMissing || known.status !== 'done' ? 'restore' : 'skip', key, local, reason: 'missing locally' };
    if (metaChanged) return { action: 'updated', key, local };
    return { action: 'skip', key, local };
  }
  if (known.status !== 'done') return { action: 'restore', key, local };
  if (metaChanged || known.path !== item.path) return { action: 'updated', key, local };
  return { action: 'skip', key, local };
}

async function downloadFile(ctx, item, onProgress) {
  if (ctx.sink.saveFromUrl) {
    await ctx.sink.saveFromUrl(item.path, item.url);
    return { size: item.size };
  }
  const res = await ctx.env.fetchBinary(item.url, { external: item.external, onProgress, maxBytes: ctx.config.maxFileMB ? ctx.config.maxFileMB * 1024 * 1024 : 0 });
  if (!item.external && res.url && /\/enrol\/index\.php/.test(res.url)) throw new NoAccessError('redirected to enrolment page');
  if (!item.external && res.url && /\/login\/(index\.php|$)/.test(res.url)) throw new SessionExpiredError();
  if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
  const ct = String((res.headers || {})['content-type'] || '').toLowerCase();
  if (!item.external && /text\/html/.test(ct) && !/\.html?$/i.test(item.path)) throw new Error('server returned an HTML page instead of the file (no access?)');
  await ctx.sink.writeBinary(item.path, res.data);
  const size = res.data.size != null ? res.data.size : (res.data.byteLength != null ? res.data.byteLength : item.size);
  const h = res.headers || {};
  return { size, headerSize: h['content-length'] ? Number(h['content-length']) : null, headerMtime: h['last-modified'] ? Math.floor(new Date(h['last-modified']).getTime() / 1000) || null : null };
}

async function syncCourse(ctx, course, report) {
  const { config, manifest } = ctx;
  const cr = { id: course.id, name: course.fullname, folder: null, mode: null, new: [], updated: [], restored: [], adopted: 0, unchanged: 0, texts: 0, errors: [], notes: [], files: 0, newEvents: [] };
  report.courses.push(cr);
  ctx.progress({ phase: 'structure', course: course.fullname });
  const struct = await collectCourseStructure(ctx, course);
  cr.mode = struct.mode;
  const sections = struct.sections.filter((s) => s.uservisible !== false);
  assignFolders(ctx, course, sections);
  cr.folder = course.folder;
  const cmf = courseManifest(manifest, course);
  // Calendar: deadlines and dates of this course (one or two AJAX requests), fetched first so that quiz / assignment
  // files can show them even when the course hides activity dates; new ones are reported in _CHANGES.md.
  let events = Array.isArray(cmf.events) ? cmf.events : [];
  if (config.deadlines !== false) {
    try { events = await collectCourseEvents(ctx, course); }
    catch (e) { if (e instanceof SessionExpiredError) throw e; ctx.log('debug', `${course.fullname}: calendar not available (${e.message})`); }
  }
  const knownEvents = new Set((cmf.events || []).map((e) => e.id));
  cr.newEvents = events.filter((e) => !knownEvents.has(e.id));
  cmf.events = events;
  ctx.courseEvents = events;
  const used = new Set();
  const items = [];
  const model = [];
  // Expand all modules (a few requests each) with limited concurrency.
  const jobs = [];
  for (const section of sections) {
    const secModel = { section, entries: [] };
    model.push(secModel);
    if (section.summaryHtml) {
      const el = parseEl(ctx, section.summaryHtml);
      secModel.summary = el ? htmlToMarkdown(el, ctx.moodle.root) : '';
      const pseudo = { cm: null, files: [], notes: [], links: [] };
      items.push(...embeddedFiles(ctx, course, section, null, el, '', pseudo, used));
      secModel.summaryFiles = pseudo.files; secModel.summaryNotes = pseudo.notes;
    }
    for (const cm of section.cms) {
      const slot = { cm, result: null };
      secModel.entries.push(slot);
      jobs.push(async () => {
        if (ctx.shouldAbort()) return;
        ctx.progress({ phase: 'scan', course: course.fullname, detail: cm.name });
        if (cm.uservisible === false) {
          const why = cm.availabilityHtml ? htmlToMarkdown(parseEl(ctx, cm.availabilityHtml), ctx.moodle.root).replace(/\s*\n\s*/g, ' ').trim() : '';
          slot.result = { items: [], entry: { ...entryFor(cm, { desc: descriptionMd(ctx, cm) }), notes: [`not accessible (restricted or hidden)${why ? `: ${why}` : ''}`] } };
          return;
        }
        const handler = HANDLERS[cm.modname] || handleGeneric;
        try {
          slot.result = await withRetry(() => handler(ctx, course, section, cm, used));
        } catch (e) {
          if (e instanceof SessionExpiredError) throw e;
          slot.result = { items: [], entry: { ...entryFor(cm, { desc: descriptionMd(ctx, cm) }), notes: [`ERROR: ${e.message}`] } };
          cr.errors.push(`${section.name} / ${cm.name}: ${e.message}`);
          ctx.log('warn', `${course.fullname} › ${cm.name}: ${e.message}`);
        }
      });
    }
  }
  const jobResults = await runPool(jobs, config.concurrency || 3, ctx.shouldAbort);
  for (const r of jobResults) if (r && r.error instanceof SessionExpiredError) throw r.error;
  if (ctx.shouldAbort()) throw new Error('aborted');
  for (const secModel of model) for (const slot of secModel.entries) if (slot.result) items.push(...slot.result.items);

  // Plan file downloads.
  const fileItems = items.filter((i) => i.kind === 'file');
  const textItems = items.filter((i) => i.kind === 'text');
  cr.files = fileItems.length;
  ctx.progress({ phase: 'plan', course: course.fullname, detail: `${fileItems.length} files` });
  const plans = await runPool(fileItems.map((item) => async () => ({ item, plan: await planFile(ctx, cmf, item) })), config.concurrency || 3, ctx.shouldAbort);
  const toDownload = [];
  const seenKeys = new Set();
  for (const p of plans) {
    if (!p || p.error) { cr.errors.push(`planning failed: ${p && p.error ? p.error.message : '?'}`); continue; }
    const { item, plan } = p;
    seenKeys.add(plan.key);
    const entry = cmf.files[plan.key] || (cmf.files[plan.key] = { firstSeen: nowIso() });
    Object.assign(entry, { path: item.path, url: item.url, size: item.size, mtime: item.mtime, lastSeen: nowIso(), cmId: item.cmId, source: item.source, gone: false });
    if (plan.action === 'skip') { cr.unchanged++; continue; }
    if (plan.action === 'adopt') { entry.status = 'done'; entry.downloadedAt = entry.downloadedAt || nowIso(); cr.adopted++; continue; }
    toDownload.push({ item, plan, entry });
  }
  // Download.
  let done = 0; let bytes = 0;
  const dl = toDownload.map(({ item, plan, entry }) => async () => {
    if (ctx.shouldAbort()) return;
    ctx.progress({ phase: 'download', course: course.fullname, detail: item.path.split('/').pop(), done, total: toDownload.length, bytes });
    try {
      const r = await withRetry(() => downloadFile(ctx, item, (loaded, total) => ctx.progress({ phase: 'download', course: course.fullname, detail: `${item.path.split('/').pop()} ${fmtBytes(loaded)}${total ? ' / ' + fmtBytes(total) : ''}`, done, total: toDownload.length, bytes })));
      entry.status = 'done'; entry.downloadedAt = nowIso(); entry.bytes = r.size != null ? r.size : null;
      // Remember what the server reports (Content-Length / Last-Modified) rather than the received byte count: later HEAD checks compare against that.
      if (item.size == null) entry.size = r.headerSize != null ? r.headerSize : r.size;
      if (item.mtime == null && r.headerMtime) entry.mtime = r.headerMtime;
      bytes += r.size || 0; done++;
      const rec = { path: item.path, size: entry.bytes || entry.size, source: item.source };
      if (plan.action === 'new') cr.new.push(rec); else if (plan.action === 'updated') cr.updated.push(rec); else cr.restored.push(rec);
      ctx.log('info', `${plan.action.toUpperCase()}  ${item.path}${entry.size ? ` (${fmtBytes(entry.size)})` : ''}`);
    } catch (e) {
      if (e instanceof SessionExpiredError) throw e;
      entry.status = 'error'; entry.error = e.message;
      cr.errors.push(`${item.path}: ${e.message}`);
      ctx.log('warn', `FAILED ${item.path}: ${e.message}`);
    }
  });
  const dlResults = await runPool(dl, config.concurrency || 3, ctx.shouldAbort);
  for (const r of dlResults) if (r && r.error instanceof SessionExpiredError) throw r.error;
  // Texts (pages, books, assignments, discussions): write when changed.
  for (const t of textItems) {
    if (ctx.shouldAbort()) break;
    const key = t.path;
    const body = t.text.replace(/Captured:(?:<\/b>)?\s*[0-9: -]+/g, '').replace(/\b(?:action_link|random|single_button|yui_3_|id_)[0-9a-f_]{8,}/g, ''); // ignore timestamps and one-time ids
    const hash = hashString(body);
    const known = cmf.texts[key];
    const exists = ctx.sink.canStat ? await ctx.sink.stat(t.path).catch(() => null) : (known ? { size: 1 } : null);
    if (known && known.hash === hash && exists) continue;
    try {
      await ctx.sink.writeText(t.path, t.text);
      cmf.texts[key] = { hash, updatedAt: nowIso(), cmId: t.cmId, source: t.source };
      cr.texts++;
      const rec = { path: t.path, source: t.source, text: true };
      if (!known) cr.new.push(rec); else if (exists) cr.updated.push(rec); else cr.restored.push(rec);
      ctx.log('info', `${known ? 'UPDATED' : 'NEW'}  ${t.path}`);
    } catch (e) { cr.errors.push(`${t.path}: ${e.message}`); }
  }
  // Course PDF: the course page plus every captured activity page as one document, rewritten when the content changed.
  if (config.coursePdf !== false && !ctx.shouldAbort()) {
    try { await writeCoursePdf(ctx, course, model, cmf, events, items, cr); }
    catch (e) { if (e instanceof SessionExpiredError) throw e; cr.errors.push(`course PDF: ${e.message}`); ctx.log('warn', `${course.fullname}: course PDF failed: ${e.message}`); }
  }
  // Prune manifest entries of files that disappeared from the course (keep for history, mark).
  for (const [k, f] of Object.entries(cmf.files)) if (!seenKeys.has(k) && f.lastSeen && f.lastSeen < report.started) { f.gone = true; }
  // Course index.
  try { await ctx.sink.writeText(joinPath(course.folder, '_INDEX.md'), renderCourseIndex(ctx, course, model, cmf, events)); }
  catch (e) { cr.errors.push(`index: ${e.message}`); }
  cmf.lastSync = nowIso();
  cr.notes = model.flatMap((s) => s.entries.filter((x) => x.result && x.result.entry).flatMap((x) => x.result.entry.notes.map((n) => `${x.cm.name}: ${n}`)));
  return cr;
}

function cmStatusLines(ctx, cm) { // completion, restriction and dates as Moodle shows them on the course page
  const parts = [];
  if (cm.tracked !== false && cm.completionState != null) {
    const detail = cm.completionText ? ` (${cm.completionText})` : ''; // Moodle's own wording, e.g. "Zu erledigen: Bewertung erhalten"
    parts.push(`Completion: ${completionLabel(cm.completionState)}${detail}`);
  } else if (cm.completionText && cm.tracked !== false) parts.push(`Completion: ${cm.completionText}`);
  if (cm.availabilityHtml && cm.uservisible !== false) {
    const t = htmlToMarkdown(parseEl(ctx, cm.availabilityHtml), ctx.moodle.root).replace(/\s*\n\s*/g, ' ').trim();
    if (t) parts.push(`Restriction: ${t}`);
  }
  if (cm.datesHtml) {
    const el = parseEl(ctx, cm.datesHtml);
    if (el) for (const d of [...el.querySelectorAll('div')].filter((x) => x.querySelector('strong') && !x.querySelector('div'))) { const t = textOf(d); if (t) parts.push(t); }
  }
  return parts;
}

function renderCourseIndex(ctx, course, model, cmf, events = []) {
  const L = [];
  L.push(`# ${course.fullname}`); L.push('');
  L.push(`Moodle course: ${ctx.moodle.url(`course/view.php?id=${course.id}`)}  `);
  if (course.category) L.push(`Category: ${course.category}  `);
  const pdfKey = Object.keys(cmf.texts || {}).find((k) => /WebsiteData\.pdf$/.test(k));
  if (pdfKey) L.push(`Website PDF: \`${inCourse(course, pdfKey)}\` – the course page and every activity page (texts, images, links, posts) as one document  `);
  L.push(`Synced: ${fmtDate(new Date())} · ${Object.values(cmf.files).filter((f) => !f.gone).length} files tracked`); L.push('');
  L.push('Legend: each activity is listed with its type in brackets, its local file(s) in backticks and its description as shown in Moodle; completion and restrictions as Moodle shows them to you.'); L.push('');
  if (events.length) {
    const now = Date.now() / 1000;
    const upcoming = events.filter((e) => e.timesort >= now - 86400);
    const past = events.filter((e) => e.timesort < now - 86400);
    L.push('## Deadlines and dates'); L.push('');
    if (!upcoming.length) L.push('- _no upcoming dates in the course calendar_');
    for (const e of upcoming) L.push(`- ${eventLine(e)}`);
    for (const e of past.slice(-10)) L.push(`- ~~${eventLine(e)}~~ (passed)`);
    L.push('');
  }
  for (const secModel of model) {
    const s = secModel.section;
    L.push(`## ${s.folder}${s.current ? ' (current section)' : ''}`); L.push('');
    if (s.availabilityHtml) { const t = htmlToMarkdown(parseEl(ctx, s.availabilityHtml), ctx.moodle.root).replace(/\s*\n\s*/g, ' ').trim(); if (t) { L.push(`_Restriction: ${t}_`); L.push(''); } }
    if (secModel.summary) { L.push(secModel.summary.split('\n').map((x) => `> ${x}`).join('\n')); L.push(''); }
    if ((secModel.summaryFiles && secModel.summaryFiles.length) || (secModel.summaryNotes && secModel.summaryNotes.length)) {
      for (const f of secModel.summaryFiles || []) L.push(`- [File in section text] \`${f}\``);
      for (const n of secModel.summaryNotes || []) L.push(`- _File in section text: ${n}_`);
      L.push('');
    }
    if (!secModel.entries.length && !secModel.summary) L.push('_no activities_');
    for (const slot of secModel.entries) {
      const r = slot.result; const cm = slot.cm;
      if (!r || !r.entry) { if (cm.modname === 'subsection') L.push(`- [Subsection] **${cm.name}** → see its own section below`); continue; }
      const e = r.entry;
      if (cm.modname === 'label') {
        L.push('');
        if (e.desc) L.push(e.desc.replace(/^(#{1,6}) /gm, (m, h) => `${'#'.repeat(Math.max(3, Math.min(6, h.length + 1)))} `));
        for (const f of e.files) L.push(`- [File in text] \`${f}\``);
        for (const n of e.notes) L.push(`- _${n}_`);
        L.push('');
        continue;
      }
      let head = `- [${e.tag}] **${e.title}**`;
      if (e.files.length === 1) head += ` → \`${e.files[0]}\``;
      L.push(head);
      if (e.files.length > 1) { for (const f of e.files) L.push(`  - \`${f}\``); }
      if (e.link && !(e.files.length && cm.modname !== 'url')) L.push(`  - Link: ${e.link}`);
      else if (cm.modname === 'url' && e.link) L.push(`  - Link: ${e.link}`);
      const cms = cmStatusLines(ctx, cm); const hasCompl = cms.some((x) => /^Completion:/.test(x));
      const infoLines = [...new Set([...(e.info || []).filter((x) => !(hasCompl && /^Completion:/.test(x))), ...cms])];
      for (const i of infoLines) L.push(`  - ${i}`);
      if (e.desc) L.push(e.desc.split('\n').map((x) => `  > ${x}`).join('\n'));
      for (const n of e.notes) L.push(`  - _${n}_`);
    }
    L.push('');
  }
  return L.join('\n');
}

function renderChanges(report) {
  const L = [];
  const total = report.courses.reduce((a, c) => a + c.new.length + c.updated.length + c.restored.length, 0);
  const errs = report.courses.reduce((a, c) => a + c.errors.length, 0);
  const dates = report.courses.reduce((a, c) => a + ((c.newEvents && c.newEvents.length) || 0), 0);
  L.push(`## ${fmtDate(new Date(report.started))} — ${total} change(s)${dates ? `, ${dates} new date(s)` : ''}${errs ? `, ${errs} error(s)` : ''}`);
  L.push('');
  for (const c of report.courses) {
    const ne = c.newEvents || [];
    if (!c.new.length && !c.updated.length && !c.restored.length && !c.errors.length && !ne.length) continue;
    L.push(`### ${c.name}`);
    for (const f of c.new) L.push(`- NEW      ${f.path}${f.size ? ` (${fmtBytes(f.size)})` : ''}`);
    for (const f of c.updated) L.push(`- UPDATED  ${f.path}${f.size ? ` (${fmtBytes(f.size)})` : ''}`);
    for (const f of c.restored) L.push(`- RESTORED ${f.path}`);
    for (const e of ne) L.push(`- DATE     ${eventLine(e)}`);
    for (const e of c.errors) L.push(`- ERROR    ${e}`);
    L.push('');
  }
  if (!total && !errs && !dates) { L.push('No changes.'); L.push(''); }
  return L.join('\n');
}

async function syncCourses(env, config, options = {}) {
  const log = options.log || ((lvl, msg) => console.log(`[boku-sync:moodle:${lvl}] ${msg}`));
  const stored = await env.storage.get('manifest', null);
  const manifest = Object.assign(emptyManifest(), stored && stored.layout === L.LAYOUT ? stored : {}); // state of another folder layout is not continued
  manifest.links = manifest.links || {}; manifest.discussions = manifest.discussions || {}; manifest.courses = manifest.courses || {};
  const moodle = makeMoodle(env, config);
  const courseFolders = await L.loadCourses(env);
  const ctx = { env, config, moodle, manifest, courses: courseFolders, sink: env.sink, cache: env.cache || memCache(), log, progress: options.progress || (() => {}), shouldAbort: options.shouldAbort || (() => false) };
  const report = { started: nowIso(), finished: null, courses: [], errors: [] };
  const saveManifest = () => env.storage.set('manifest', manifest);
  try {
    let courses;
    if (options.courses && options.courses.length) courses = options.courses;
    else {
      const listed = await listCourses(ctx);
      courses = selectCourses(listed.courses, config);
      report.allCourses = listed.courses;
      if (options.courseIds) {
        courses = listed.courses.filter((c) => options.courseIds.includes(c.id));
        if (!courses.length) log('warn', `Requested course id(s) ${options.courseIds.join(', ')} not found in your course list (${listed.courses.length} courses via ${listed.source}).`);
      } else if (!courses.length) log('warn', `No course selected (${listed.courses.length} enrolled courses found). Check the course selection in the settings.`);
    }
    log('info', `Syncing ${courses.length} course(s) → ${env.sink.describe ? env.sink.describe() : env.sink.kind}`);
    for (const course of courses) {
      if (ctx.shouldAbort()) break;
      try {
        await syncCourse(ctx, course, report);
      } catch (e) {
        if (e instanceof SessionExpiredError || e.message === 'aborted') throw e;
        report.errors.push(`${course.fullname}: ${e.message}`);
        log('error', `${course.fullname}: ${e.message}`);
      }
      await saveManifest();
    }
  } catch (e) {
    report.errors.push(e.message);
    log('error', e.message);
  }
  report.finished = nowIso();
  try {
    await L.saveCourses(env, courseFolders);
    await L.writeChanges(env.sink, 'moodle', renderChanges(report));
    await env.sink.writeText(L.statePath('moodle'), JSON.stringify({ generated: report.finished, version: VERSION, layout: L.LAYOUT, courses: manifest.courses }, null, 1));
    if (config.deadlines !== false) await L.writeDeadlines(env.sink, 'moodle', renderDeadlines(manifest));
  } catch (e) { log('warn', `could not write change log: ${e.message}`); }
  manifest.runs = [...(manifest.runs || []).slice(-19), { started: report.started, finished: report.finished,
    changes: report.courses.reduce((a, c) => a + c.new.length + c.updated.length + c.restored.length, 0), errors: report.errors.length + report.courses.reduce((a, c) => a + c.errors.length, 0) }];
  await saveManifest();
  await env.storage.set('lastReport', report);
  return report;
}

module.exports = { VERSION, DEFAULT_CONFIG, NoAccessError, webPackageTarget, courseFolderFor, syncCourses, listCourses, selectCourses, classifyCourse, makeMoodle, obtainTokenViaLaunch, obtainTokenViaPassword, validateToken,
  collectCourseStructure, parseCoursePageDom, htmlToMarkdown, sanitizeName, sanitizeFileName, fmtBytes, fmtDate, SessionExpiredError, emptyManifest, renderChanges, joinPath,
  parseActivityHeader, parseQuizView, parseForumView, parseDiscussionPage, renderDeadlines, timeFromEl, collectCourseEvents, textOf, blockTextOf,
  htmlToBlocks, blocksText, PdfRenderer, PdfWriter, FontFace, TrueTypeFont, fitText, captureMainHtml, buildCourseDoc, jpegInfo, hashStrong, PDF_FORMAT_VERSION, planFile };
};

/* ====================================================================================== */
/* sites/bokuonline/core.js                                                               */
/* ====================================================================================== */
__modules['sites/bokuonline/core.js'] = function (module, exports) {
/*
 * BOKUonline core
 * ===============
 * Covers BOKUonline (https://online.boku.ac.at/BOKUonline), room
 * "Meine Lehrveranstaltungen".
 *
 * How the site works (from the code of the "ca2" desktop app and the public endpoints):
 *   The pages are a single-page app; all data comes from a REST API under <root>/ee/rest/… that answers
 *   JSON when asked with "Accept: application/json". Protected endpoints want a bearer token.
 *   The app keeps that token in localStorage ("<prefix>_co.login.accessToken") and renews it with
 *   POST <root>/ee/rest/auth/token/refresh (cookie session) → 201 { accessToken }.
 *     GET slc.lib.tm/semesters/student                        semesters, the current one has isSelected  (public)
 *     GET slc.tm.cp/student/myCourses?$filter=termId-eq=<semesterId>&$orderBy=title=ascnf&$skip=0&$top=50
 *                                                             registrations[]: course, courseGroupId, courseGroupName,
 *                                                             courseGroupRegistrationStatusType.key, deregistrationEnd, examOfferLink …  (token)
 *     GET slc.tm.cp/student/courses/<id>                      course detail incl. description, exam information,
 *                                                             "Online Unterlagen" (url groups; documents when logged in)  (public)
 *     GET slc.tm.cp/student/courseGroups/firstGroups/<id>     groups with all appointments (dates, rooms, status)  (public)
 *     GET slc.tm.cp/student/courseGroups/remainingGroups/<id>
 *     GET slc.xm.exr/exExamOffer?$filter=courseId-eq=<id>&$orderBy=exExamDate=ascnf
 *                                                             exam dates with registration window, deregistration
 *                                                             deadline, room, examiner, your registration state  (token)
 *     GET <root>/pl/ui/$ctx/LV_TX.wbDisplaySemplanDoc?pStpSplDsNr=<documentId>
 *                                                             the LV-Unterlagen download ("Link" button next to LV-Unterlagen)  (session)
 *
 * Environment-independent (REST access, parsing, model, dates/ICS, index and change-log writing); the
 * browser part (ui.js) drives it through an `env` object.
 */

const U = __require('util.js');
const L = __require('layout.js');
const { pad2, nowIso, fmtDate, fmtBytes, hashString, sanitizeName, sanitizeFileName, splitExt, extOf, fileNameFromUrl, joinPath, uniquePath, runPool, absUrl, contentDispositionName, dataSize, peekText, VERSION } = U;

const DEFAULT_ROOT = 'https://online.boku.ac.at/BOKUonline';
const TIMEZONE = 'Europe/Vienna';
const DATES_SCHEMA = 'boku-sync.dates/1';
const COURSE_PDF_NAME = 'bokuOnline.pdf'; // the course information (_INDEX.md) as PDF, next to it

const DEFAULT_CONFIG = {
  semesters: 'current',            // 'current' (the semester BOKUonline marks as current) | 'selected' (ticked below) | 'all' (back to the first semester with registrations)
  selectedSemesters: {},           // semester id -> true (for 'selected')
  skipCourses: {},                 // course id -> true to leave a course out
  folderNaming: 'number-title',    // 'number-title' => "ABCD1234 Example course" | 'title' => "Example course"
  courseInfo: true,                // write _INDEX.md per course (overview, description, appointments, exam information, documents)
  coursePdf: true,                 // also write the same course information as bokuOnline.pdf (needs courseInfo)
  downloadDocuments: true,         // LV-Unterlagen (the download link next to "LV-Unterlagen" in the course description)
  dates: true,                     // collect exam dates, registration windows, deadlines and appointments into _DATES.json / _DATES.ics / _DEADLINES.md
  datesIncludeExams: true,         // exam dates + their registration window and deregistration deadline
  datesIncludeCourseDeadlines: true, // "Abmeldung bis", "Anmeldung bis", "Platzvergabe ab" of the course registration
  datesIncludeLectures: true,      // every appointment of the group you are registered in (category "appointment")
  sink: 'auto',                    // 'auto' | 'fsa' | 'receiver' | 'gmdownload'
  maxFileMB: 100,
  concurrency: 2,
  redownloadMissing: false,        // re-download documents that were synced before but are missing locally
  autoSync: false,
  autoSyncHours: 12,
};

const FILE_EXTENSIONS = ['pdf', 'ppt', 'pptx', 'pps', 'ppsx', 'odp', 'doc', 'docx', 'odt', 'rtf', 'xls', 'xlsx', 'ods', 'csv',
  'txt', 'md', 'zip', 'rar', '7z', 'gz', 'tgz', 'tar', 'epub', 'xml', 'json', 'png', 'jpg', 'jpeg', 'gif', 'mp4', 'mp3', 'ics'];
const MIME_EXT = {
  'application/pdf': 'pdf', 'application/vnd.ms-powerpoint': 'ppt', 'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/msword': 'doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.oasis.opendocument.text': 'odt', 'application/vnd.oasis.opendocument.presentation': 'odp',
  'application/vnd.oasis.opendocument.spreadsheet': 'ods', 'application/zip': 'zip', 'application/x-zip-compressed': 'zip',
  'application/rtf': 'rtf', 'text/plain': 'txt', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'text/calendar': 'ics',
};
const GERMAN_MONTHS = { januar: 1, jänner: 1, jan: 1, februar: 2, feb: 2, märz: 3, maerz: 3, mär: 3, april: 4, apr: 4, mai: 5, juni: 6, jun: 6, juli: 7, jul: 7, august: 8, aug: 8, september: 9, sep: 9, sept: 9, oktober: 10, okt: 10, november: 11, nov: 11, dezember: 12, dez: 12 };

// Registration status of a course group – keys as the app's template uses them.
const REG_STATUS_TEXT = { FIX: 'Fixed place assigned', WL: 'Waiting list', VOE: 'Place reserved', BW: 'Place requested' };
// Registration state of an exam offer (xm-exam-state component).
const EXAM_STATE_TEXT = {
  NOT_REGISTERED: 'Not registered', REGISTERED: 'Registered', REGISTERED_WAITING_LIST: 'Waiting list', REGISTERED_PRELIMINARY: 'Provisionally registered',
  REGISTERED_COMPULSORY: 'Registered (compulsory)', REGISTERED_PRELIMINARY_COMPULSORY: 'Provisionally registered (compulsory)',
  REGISTRATION_IN_PROCESS: 'Registration in progress', DE_REGISTRATION_IN_PROCESS: 'Deregistration in progress', REGISTERED_AHESN: 'Registered (other institution)',
};
// Kinds of dates written to _DATES.json (documented in the file itself).
const EVENT_KINDS = {
  'exam': { label: 'Exam', category: 'exam' },
  'exam-registration-start': { label: 'Exam registration opens', category: 'deadline' },
  'exam-registration-deadline': { label: 'Exam registration deadline', category: 'deadline' },
  'exam-deregistration-deadline': { label: 'Exam deregistration deadline', category: 'deadline' },
  'course-registration-deadline': { label: 'Course registration deadline', category: 'deadline' },
  'course-deregistration-deadline': { label: 'Course deregistration deadline', category: 'deadline' },
  'course-allocation': { label: 'Course place allocation', category: 'deadline' },
  'lecture': { label: 'Course appointment', category: 'appointment' },
};

/* ----------------------------------------------------------------------------- utils */

function param(url, name) {
  const m = new RegExp(`[?&#;]${name.replace(/\$/g, '\\$')}=([^&#;]*)`).exec(String(url || '').replace(/&amp;/g, '&'));
  return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : null;
}
function looksLikeFileUrl(url) { const ext = extOf(url); return !!ext && FILE_EXTENSIONS.includes(ext); }
function textOf(el) {
  if (!el) return '';
  const clone = el.cloneNode(true);
  clone.querySelectorAll('script, style, .sr-only, mat-icon').forEach((n) => n.remove());
  return clone.textContent.replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
}
function escMd(s) { return String(s == null ? '' : s).replace(/\r/g, '').replace(/\|/g, '\\|'); }
function oneLine(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
function decodeHtmlEntities(s) {
  return String(s == null ? '' : s).replace(/&(amp|lt|gt|quot|#39|apos|nbsp|#(\d+));/g, (m, name, num) => {
    if (num) return String.fromCodePoint(Number(num));
    return { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' }[name] || m;
  });
}
// Multi-line text from BOKUonline (plain text with \n, sometimes HTML) -> Markdown-ish text.
function textToMarkdown(s) {
  let t = String(s == null ? '' : s);
  if (/<[a-z][\s\S]*>/i.test(t)) {
    t = t.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h\d)>/gi, '\n').replace(/<li[^>]*>/gi, '- ').replace(/<[^>]+>/g, '');
  }
  t = decodeHtmlEntities(t).replace(/\r/g, '').replace(/\t/g, '  ').replace(/[ ]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return t;
}

/* ------------------------------------------------------------------ dates and time zone */
// BOKUonline sends wall-clock times of TIMEZONE without an offset ("2026-01-31T12:00:00") or
// typed values ({ coType: "datetime", value: "…" }). Everything below works on wall-clock parts and
// computes the UTC offset with Intl so the output is right wherever the script runs.
const tzFormatters = {};
function tzOffsetMinutes(tz, utcMs) { // minutes east of UTC at the given instant
  const dtf = tzFormatters[tz] || (tzFormatters[tz] = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  const p = {}; for (const x of dtf.formatToParts(new Date(utcMs))) p[x.type] = x.value;
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second));
  return Math.round((asUtc - utcMs) / 60000);
}
function wallToUtcMs(parts, tz = TIMEZONE) { // { y, mo, d, h, mi, s } in tz -> epoch ms
  const guess = Date.UTC(parts.y, parts.mo - 1, parts.d, parts.h || 0, parts.mi || 0, parts.s || 0);
  let off = tzOffsetMinutes(tz, guess);
  let ms = guess - off * 60000;
  const off2 = tzOffsetMinutes(tz, ms);
  if (off2 !== off) ms = guess - off2 * 60000;
  return ms;
}
function utcMsToWall(ms, tz = TIMEZONE) {
  const off = tzOffsetMinutes(tz, ms);
  const d = new Date(ms + off * 60000);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(), offset: off };
}
function fmtOffset(min) { const sign = min < 0 ? '-' : '+'; const a = Math.abs(min); return `${sign}${pad2(Math.floor(a / 60))}:${pad2(a % 60)}`; }
// CO value -> raw string ("2026-01-31T12:00:00", "2026-01-31", "12:00", …) or null
function coValue(v) {
  if (v == null) return null;
  if (typeof v === 'object') {
    if ('value' in v) return v.value == null ? null : String(v.value);
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v.toISOString();
    return null;
  }
  if (typeof v === 'number') return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  return String(v);
}
// "2026-01-31T12:00:00[.000][Z|+01:00]" | "2026-01-31" | "31.01.2026[, 12:00]" | "31. Januar 2026" -> wall-clock parts (TIMEZONE) or null
function parseWall(input) {
  const s = coValue(input);
  if (!s) return null;
  const str = s.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(str);
  if (m) {
    const parts = { y: Number(m[1]), mo: Number(m[2]), d: Number(m[3]), h: m[4] != null ? Number(m[4]) : null, mi: m[5] != null ? Number(m[5]) : null, s: m[6] != null ? Number(m[6]) : 0, hasTime: m[4] != null };
    if (m[7] && parts.hasTime) { // explicit offset: convert to TIMEZONE wall time
      const offMin = m[7] === 'Z' ? 0 : (m[7][0] === '-' ? -1 : 1) * (Number(m[7].slice(1, 3)) * 60 + Number(m[7].slice(-2)));
      const ms = Date.UTC(parts.y, parts.mo - 1, parts.d, parts.h, parts.mi, parts.s) - offMin * 60000;
      const w = utcMsToWall(ms); return { y: w.y, mo: w.mo, d: w.d, h: w.h, mi: w.mi, s: w.s, hasTime: true };
    }
    return parts;
  }
  m = /^(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})(?:[,\s]+(\d{1,2})[:.](\d{2}))?/.exec(str);
  if (m) return { y: Number(m[3]), mo: Number(m[2]), d: Number(m[1]), h: m[4] != null ? Number(m[4]) : null, mi: m[5] != null ? Number(m[5]) : null, s: 0, hasTime: m[4] != null };
  m = /^(\d{1,2})\.\s*([A-Za-zäöüÄÖÜ]+)\.?\s+(\d{4})(?:[,\s]+(\d{1,2}):(\d{2}))?/.exec(str);
  if (m && GERMAN_MONTHS[m[2].toLowerCase()]) return { y: Number(m[3]), mo: GERMAN_MONTHS[m[2].toLowerCase()], d: Number(m[1]), h: m[4] != null ? Number(m[4]) : null, mi: m[5] != null ? Number(m[5]) : null, s: 0, hasTime: m[4] != null };
  const t = Date.parse(str);
  if (!isNaN(t)) { const w = utcMsToWall(t); return { y: w.y, mo: w.mo, d: w.d, h: w.h, mi: w.mi, s: w.s, hasTime: true }; }
  return null;
}
// "12:00" | "12:00:00" | "2026-01-31T12:00:00" | {value} -> "12:00" or null
function parseTime(input) {
  const s = coValue(input);
  if (!s) return null;
  let m = /(?:^|T| )(\d{1,2}):(\d{2})(?::\d{2})?\s*$/.exec(s.trim());
  if (m) return `${pad2(m[1])}:${m[2]}`;
  const w = parseWall(s);
  return w && w.hasTime ? `${pad2(w.h)}:${pad2(w.mi)}` : null;
}
function wallToIso(parts, withTime = true) {
  if (!parts) return null;
  const day = `${parts.y}-${pad2(parts.mo)}-${pad2(parts.d)}`;
  if (!withTime || !parts.hasTime) return day;
  const ms = wallToUtcMs(parts);
  return `${day}T${pad2(parts.h)}:${pad2(parts.mi)}:${pad2(parts.s || 0)}${fmtOffset(tzOffsetMinutes(TIMEZONE, ms))}`;
}
function wallToMs(parts) { return parts ? wallToUtcMs({ ...parts, h: parts.hasTime ? parts.h : 0, mi: parts.hasTime ? parts.mi : 0, s: parts.hasTime ? parts.s || 0 : 0 }) : null; }
function combineDateTime(dateInput, timeStr) {
  const w = parseWall(dateInput);
  if (!w) return null;
  const t = parseTime(timeStr);
  if (t) return { y: w.y, mo: w.mo, d: w.d, h: Number(t.slice(0, 2)), mi: Number(t.slice(3, 5)), s: 0, hasTime: true };
  return w.hasTime ? w : { ...w, hasTime: false };
}
// ISO string (with offset or date only) -> wall parts
function isoToWall(iso) { return parseWall(iso); }
function fmtWall(parts, withTime = true) { // ISO 8601 style: "2026-01-31 12:00"
  if (!parts) return '';
  const s = `${parts.y}-${pad2(parts.mo)}-${pad2(parts.d)}`;
  return withTime && parts.hasTime ? `${s} ${pad2(parts.h)}:${pad2(parts.mi)}` : s;
}
function fmtIsoWall(iso, withTime = true) { return fmtWall(isoToWall(iso), withTime); }
// Language-dependent value of the API ({ value, translations }) -> string ('' when empty)
function lang(v, preferred) {
  if (v == null) return '';
  if (typeof v !== 'object') return String(v);
  const list = v.translations && Array.isArray(v.translations.translation) ? v.translations.translation : [];
  const pick = (code) => { const t = list.find((x) => x.lang === code && x.value != null && String(x.value).trim() !== ''); return t ? String(t.value) : null; };
  if (preferred) { const t = pick(preferred); if (t) return t; }
  if (v.value != null && String(v.value).trim() !== '') return String(v.value);
  // German first: the course titles must match the ones BOKUlearn and Bokuwiese show, which are German.
  return pick('de') || pick('en') || (list.find((x) => x.value) || {}).value || '';
}
// Deep search helpers for API responses whose exact wrapper is not known for sure.
function deepFind(obj, pred, depth = 0, seen = new Set()) {
  if (obj == null || typeof obj !== 'object' || depth > 12 || seen.has(obj)) return null;
  seen.add(obj);
  if (pred(obj)) return obj;
  for (const v of Array.isArray(obj) ? obj : Object.values(obj)) { const r = deepFind(v, pred, depth + 1, seen); if (r) return r; }
  return null;
}
function deepFindAll(obj, pred, out = [], depth = 0, seen = new Set()) {
  if (obj == null || typeof obj !== 'object' || depth > 12 || seen.has(obj)) return out;
  seen.add(obj);
  if (pred(obj)) { out.push(obj); return out; }
  for (const v of Array.isArray(obj) ? obj : Object.values(obj)) deepFindAll(v, pred, out, depth + 1, seen);
  return out;
}
function collectLinks(obj) { // every { rel, href, name, key } link object in a response
  return deepFindAll(obj, (o) => typeof o.href === 'string' && (o.rel != null || o.name != null));
}
function personName(identity) {
  if (!identity) return '';
  if (identity.lastName || identity.firstName) return [identity.lastName, identity.firstName].filter(Boolean).join(', ');
  return lang(identity.name) || lang(identity.displayName) || identity.fullName || '';
}

/* ------------------------------------------------------------------ site access */
class SessionExpiredError extends Error { constructor(what) { super(`Not logged in on BOKUonline${what ? ` (${what})` : ''} – log in again and restart the sync.`); this.name = 'SessionExpiredError'; } }
// A 4xx answer (except "too many requests") will not get better by asking again.
const withRetry = (fn, tries, delay) => U.withRetry(fn, tries, delay, (e) => e.status && e.status < 500 && e.status !== 429);
class NoTokenError extends SessionExpiredError { constructor(what) { super(what || 'no access token'); this.name = 'NoTokenError'; } }

const LOGIN_PAGE_MARKERS = /Bitte melden Sie sich an|id-page-not_identified|wbAnmeldung|login\.boku\.ac\.at|auth\.boku\.ac\.at|name="j_username"|SAMLRequest/;
const FAKE_SESSION_TOKEN = 'session';

// BOKUonline URL builder bits: query keys are sorted; "matrix" values are "k=v;k2=v2"; $-chars stay unencoded.
function coQuery(params) {
  const keys = Object.keys(params).filter((k) => params[k] != null && params[k] !== '').sort();
  const enc = (s) => encodeURIComponent(String(s)).replace(/%24/g, '$').replace(/%3D/g, '=').replace(/%2C/g, ',').replace(/%3B/g, ';').replace(/%40/g, '@');
  const ser = (v) => (typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).sort().map((k) => `${enc(k)}=${enc(v[k])}`).join(';') : enc(v));
  return keys.length ? `?${keys.map((k) => `${enc(k)}=${ser(params[k])}`).join('&')}` : '';
}

// REST access with bearer token. env.fetchText(url, opts) / env.fetchBinary / env.auth { getToken(), refreshToken() }.
function makeApi(env, config) {
  const root = (env.wwwroot || DEFAULT_ROOT).replace(/\/+$/, '');
  const rest = `${root}/ee/rest`;
  const auth = env.auth || { getToken: async () => null, refreshToken: async () => null };
  let token;
  let tokenLoaded = false;
  const log = env.log || (() => {});
  async function currentToken(force) {
    if (!tokenLoaded || force) { try { token = await auth.getToken(); } catch (e) { token = null; } tokenLoaded = true; }
    return token;
  }
  async function refresh() {
    let t = null;
    try { t = await auth.refreshToken(); } catch (e) { log('debug', `token refresh failed: ${e.message}`); }
    if (t) { token = t; tokenLoaded = true; }
    return t;
  }
  const bearerHeaders = (t) => (t && t !== FAKE_SESSION_TOKEN ? { Authorization: `Bearer ${t}` } : {});
  // GET JSON; protected endpoints get the bearer token, a 401 triggers one token refresh and a retry.
  async function getJson(url, opts = {}) {
    const full = /^https?:\/\//i.test(url) ? url : `${rest}/${String(url).replace(/^\/+/, '')}`;
    let t = await currentToken(false);
    const doFetch = async (tok) => env.fetchText(full, { method: 'GET', headers: { Accept: 'application/json', 'Accept-Language': 'de', /* German titles, as on the other BOKU sites */ ...bearerHeaders(tok) }, timeout: opts.timeout || 60000 });
    let res = await doFetch(t);
    if (res.status === 401 && !opts.anonymousOk) {
      const nt = await refresh();
      if (nt && nt !== t) res = await doFetch(nt);
      if (res.status === 401) {
        const err = new SessionExpiredError(t || nt ? 'the access token was rejected' : 'no access token – open BOKUonline, log in and reload the page');
        err.status = 401; throw err;
      }
    }
    if (res.status >= 400) {
      let msg = `HTTP ${res.status}`;
      try { const j = JSON.parse(res.text); const d = deepFind(j, (o) => typeof o.message === 'string'); if (d) msg += `: ${d.message}`; } catch (e) { /* ignore */ }
      const err = new Error(`${msg} for ${full.replace(root, '')}`); err.status = res.status; throw err;
    }
    try { return JSON.parse(res.text); }
    catch (e) {
      if (LOGIN_PAGE_MARKERS.test(res.text || '')) throw new SessionExpiredError('the server sent the login page');
      throw new Error(`no JSON from ${full.replace(root, '')} (${(res.headers || {})['content-type'] || 'unknown type'})`);
    }
  }
  // Binary download with the session cookies (document links of the classic pages); the bearer token does no harm.
  async function getBinary(url, opts = {}) {
    const t = await currentToken(false);
    const res = await env.fetchBinary(url, { ...opts, method: 'GET', headers: { ...(opts.headers || {}), ...bearerHeaders(t) } });
    if (res.url && /login|wbAnmeldung|SAML|auth\.boku/i.test(res.url) && !/online\.boku\.ac\.at\/BOKUonline\/pl/.test(res.url)) throw new SessionExpiredError('redirected to the login page');
    return res;
  }
  const appUrl = (route) => `${root}/ee/ui/ca2/app/desktop/#/${String(route).replace(/^\/+/, '')}`;
  const api = {
    root, rest, appUrl, getJson, getBinary, currentToken, refresh,
    semestersStudent: () => getJson('slc.lib.tm/semesters/student', { anonymousOk: true }),
    myCourses: (semesterId, skip = 0, top = 50) => getJson(`slc.tm.cp/student/myCourses${coQuery({ $filter: { 'termId-eq': semesterId }, $orderBy: { title: 'ascnf' }, $skip: skip, $top: top })}`),
    courseDetail: (id) => getJson(`slc.tm.cp/student/courses/${encodeURIComponent(id)}`, { anonymousOk: true }),
    courseGroupsFirst: (id) => getJson(`slc.tm.cp/student/courseGroups/firstGroups/${encodeURIComponent(id)}`, { anonymousOk: true }),
    courseGroupsRemaining: (id) => getJson(`slc.tm.cp/student/courseGroups/remainingGroups/${encodeURIComponent(id)}`, { anonymousOk: true }),
    examOffers: (courseId) => getJson(`slc.xm.exr/exExamOffer${coQuery({ $filter: { 'courseId-eq': courseId }, $orderBy: { exExamDate: 'ascnf' } })}`),
    profile: () => getJson('brm.lib.dtop.home/v1/desktop/profile'),
    courseUrl: (id) => appUrl(`slc.tm.cp/student/courses/${id}`),
    courseExamsUrl: (id) => appUrl(`slc.tm.cp/student/courses/${id}?$scrollTo=toc_examInformation`),
    myCoursesUrl: (semesterId) => appUrl(`slc.tm.cp/student/myCourses?$ctx=&objTermId=${semesterId}`),
    documentUrl: (documentId) => `${root}/pl/ui/$ctx/LV_TX.wbDisplaySemplanDoc?pStpSplDsNr=${encodeURIComponent(documentId)}`,
    config,
  };
  return api;
}

/* ------------------------------------------------------------------ parsing: REST responses */
// slc.lib.tm/semesters/student -> [{ id, key: '26W', name: '2026W', short: '2026 W', start, end, current }] newest first
function parseSemesters(json) {
  const list = Array.isArray(json) ? json : (json && (json.semesters || json.resources)) || deepFindAll(json, (o) => o.semesterDesignation != null && o.id != null);
  const out = [];
  for (const s of list) {
    if (!s || s.id == null) continue;
    const name = lang(s.semesterDesignation) || lang(s.shortName).replace(/\s+/g, '') || String(s.key || s.id);
    out.push({ id: Number(s.id), key: s.key || null, name, short: lang(s.shortName) || name, start: coValue(s.startOfAcademicSemester), end: coValue(s.endOfAcademicSemester), current: !!s.isSelected, type: s.semesterType || null });
  }
  out.sort((a, b) => (b.start || '').localeCompare(a.start || '') || b.id - a.id);
  return out;
}
function currentSemester(semesters, today = new Date()) {
  const flagged = semesters.find((s) => s.current);
  if (flagged) return flagged;
  const d = today.toISOString().slice(0, 10);
  return semesters.find((s) => s.start && s.end && s.start <= d && s.end >= d) || semesters[0] || null;
}
// One course (CpCourseDto or a lighter copy of it) -> { id, number, title, titleEn, type, typeName, ects, sst, semester, lecturers, organisation, languages, eLearning }
function parseCourseDto(c) {
  if (!c) return null;
  const number = (c.courseNumber && (c.courseNumber.courseNumber || c.courseNumber.databaseValue)) || (typeof c.courseNumber === 'string' ? c.courseNumber : null) || c.displayCourseNumber || null;
  const sem = c.semesterDto || null;
  const sst = (Array.isArray(c.courseNormConfigs) ? c.courseNormConfigs : []).find((n) => /SST/i.test(n.key || '') || /Semesterstunden/i.test(lang(n.name)));
  return {
    id: c.id != null ? Number(c.id) : null,
    number: number ? String(number) : null,
    title: lang(c.courseTitle) || c.title || '',
    titleEn: lang(c.courseTitle, 'en') || '',
    type: c.courseTypeDto ? (c.courseTypeDto.key || lang(c.courseTypeDto.courseTypeShortName)) : (c.courseType || null),
    typeName: c.courseTypeDto ? lang(c.courseTypeDto.courseTypeName) : '',
    ects: c.ectsCredits != null ? c.ectsCredits : null,
    sst: sst ? sst.value : null,
    semester: sem ? { id: sem.id != null ? Number(sem.id) : null, key: sem.key || null, name: lang(sem.semesterDesignation) || lang(sem.shortName).replace(/\s+/g, ''), short: lang(sem.shortName), start: coValue(sem.startOfAcademicSemester), end: coValue(sem.endOfAcademicSemester) } : null,
    lecturers: (Array.isArray(c.lectureships) ? c.lectureships : []).map((l) => ({ name: personName(l.identityLibDto), function: (l.teachingFunction && (lang(l.teachingFunction.name) || l.teachingFunction.key)) || '', url: l.identityLibDto && l.identityLibDto.businessCardLink ? l.identityLibDto.businessCardLink.href : null })).filter((l) => l.name),
    organisation: c.organisationResponsibleDto ? { name: lang(c.organisationResponsibleDto.name), short: c.organisationResponsibleDto.identificationName || '', url: c.organisationResponsibleDto.orgPageLink ? c.organisationResponsibleDto.orgPageLink.href : null } : null,
    languages: (Array.isArray(c.courseLanguageDtos) ? c.courseLanguageDtos : []).map((l) => lang(l.languageDto && l.languageDto.name)).filter(Boolean),
    examinationMethod: lang(c.examinationMethodName),
    eLearning: !!c.eLearningActive,
  };
}
// slc.tm.cp/student/myCourses -> { total, links, registrations: [{ course, group, statusKey, statusText, registrationEnd, deregistrationEnd, allocationDate, study, partialAssessments, examOfferUrl, hasExamDates, ... }] }
function parseMyCourses(json) {
  const list = (json && (json.registrations || json.courseGroupRegistrations || json.resources)) || deepFindAll(json, (o) => o.course && typeof o.course === 'object' && o.course.id != null && (o.courseGroup || o.regCourseGroupStatTypeKey != null));
  const links = collectLinks(json && json.links ? { links: json.links } : json);
  const regs = [];
  for (const r of Array.isArray(list) ? list : []) {
    const course = parseCourseDto(r.course || r.cpCourseDto || r);
    if (!course || course.id == null) continue;
    const st = r.courseGroupRegistrationStatusType || r.regCourseGroupStatType || null;
    const statusKey = (st && (st.key || st.id)) || r.regCourseGroupStatTypeKey || (r.courseGroupRegistration && r.courseGroupRegistration.statusKey) || null;
    const statusName = st ? (lang(st.name) || lang(st.shortName) || lang(st.label) || '') : '';
    const examLink = r.examOfferLink && r.examOfferLink.href ? r.examOfferLink.href : null;
    const groupId = r.courseGroupId != null ? Number(r.courseGroupId) : (r.courseGroup && r.courseGroup.id != null ? Number(r.courseGroup.id) : null);
    const groupName = r.courseGroupName != null ? lang(r.courseGroupName) : (r.courseGroup ? (lang(r.courseGroup.name) || '') : '');
    regs.push({
      course,
      group: groupId != null || groupName ? { id: groupId, name: groupName, bookmarkId: r.courseGroupBookmarkId != null ? r.courseGroupBookmarkId : null } : null,
      statusKey: statusKey != null ? String(statusKey) : null, statusText: statusName || (statusKey ? (REG_STATUS_TEXT[statusKey] || String(statusKey)) : ''),
      registrationFlag: r.registrationFlag === true, deregistrationFlag: r.deregistrationFlag === true,
      registrationEnd: wallToIso(parseWall(r.registrationEnd)), deregistrationEnd: wallToIso(parseWall(r.deregistrationEnd)), allocationDate: wallToIso(parseWall(r.allocationDate)),
      study: r.studyProgramme ? { identifier: r.studyProgramme.studyIdentifier || '', name: lang(r.studyProgramme.studyName) } : null,
      partialAssessments: r.partialAssessmentCount != null ? Number(r.partialAssessmentCount) : null,
      examOfferUrl: examLink, hasExamDates: r.examOfferLink ? !!examLink : null,
      eLearning: r.eLearningInfo != null ? r.eLearningInfo : null,
      foreign: r.foreignInstanceDto ? lang(r.foreignInstanceDto.name) : null,
    });
  }
  return { total: json && json.totalCount != null ? Number(json.totalCount) : regs.length, links, registrations: regs };
}
// slc.tm.cp/student/courses/<id> -> { course, description: {...}, exam: {...}, urlGroups: [{ name, items: [{ name, url, documentId, downloadUrl }] }], links, sameCourses }
function parseCourseDetail(json, api) {
  const res = json && Array.isArray(json.resource) ? json.resource[0] : null;
  const detail = (res && res.content && (res.content.cpCourseDetailDto || res.content)) || deepFind(json, (o) => o.cpCourseDto) || null;
  if (!detail || !detail.cpCourseDto) return null;
  const links = collectLinks(json);
  const course = parseCourseDto(detail.cpCourseDto);
  const d = detail.cpCourseDescriptionDto || {};
  const add = d.additionalInformation || {};
  const urlGroups = [];
  for (const g of Array.isArray(add.cpCourseUrlGroupDtos) ? add.cpCourseUrlGroupDtos : []) {
    const items = [];
    for (const u of Array.isArray(g.courseUrlDtoList) ? g.courseUrlDtoList : []) {
      const documentId = u.documentId != null ? String(u.documentId) : null;
      let downloadUrl = null;
      if (documentId) {
        const l = links.find((x) => String(x.key) === documentId && /wbDisplaySemplanDoc|Doc|document|download/i.test(x.href)) || links.find((x) => String(x.key) === documentId && !/business-card|courses\/\d+$|course-registration|organisations/.test(x.href));
        downloadUrl = l ? l.href : (api ? api.documentUrl(documentId) : null);
        if (!l) items.guessedUrl = true;
      }
      items.push({ id: u.id != null ? u.id : null, name: lang(u.name) || (u.url ? u.url : `Document ${documentId || ''}`.trim()), url: u.url || null, documentId, downloadUrl, guessed: documentId && !links.some((x) => String(x.key) === documentId), sort: u.sorting != null ? u.sorting : 0 });
    }
    items.sort((a, b) => a.sort - b.sort);
    urlGroups.push({ name: lang(g.groupName) || 'Links', items, sort: g.sorting != null ? g.sorting : 0 });
  }
  urlGroups.sort((a, b) => a.sort - b.sort);
  const statLink = links.find((l) => /examStatistics/.test(l.href || ''));
  return {
    course,
    description: {
      content: textToMarkdown(lang(d.courseContent)), previousKnowledge: textToMarkdown(lang(d.previousKnowledge)), objective: textToMarkdown(lang(d.courseObjective)),
      teachingMethod: textToMarkdown(lang(d.teachingMethod)), participation: textToMarkdown(lang(d.courseRegistrationInfo)),
      literature: textToMarkdown(lang(add.recommendedLiterature)), comments: textToMarkdown(lang(add.comments)),
    },
    exam: {
      assessmentScheme: textToMarkdown(lang(d.assessmentScheme)), examinationMethod: course.examinationMethod, numberOfExams: textToMarkdown(lang(d.numberOfExams)),
      registrationNote: textToMarkdown(lang(d.examRegistration)), display: detail.displayExamInformation !== false, statisticsUrl: statLink ? statLink.href : (api && course.id != null ? api.appUrl(`slc.xm.exs/examStatistics/${course.id}`) : null),
    },
    urlGroups,
    links,
    sameCourses: (Array.isArray(detail.sameCourseDtos) ? detail.sameCourseDtos : []).map(parseCourseDto).filter((c) => c && c.id != null),
  };
}
// courseGroups/firstGroups + remainingGroups -> [{ id, name, standard, lecturers, appointments: [...], series: [...] }]
function parseCourseGroups(jsons, api) {
  const groups = [];
  for (const json of [].concat(jsons || [])) {
    const list = (json && (json.courseGroupDtos || json.resources)) || deepFindAll(json, (o) => Array.isArray(o.appointmentDtos) && o.id != null);
    for (const g of Array.isArray(list) ? list : []) {
      if (!g || g.id == null || groups.some((x) => x.id === Number(g.id))) continue;
      const appointments = [];
      for (const a of Array.isArray(g.appointmentDtos) ? g.appointmentDtos : []) {
        const start = parseWall(a.timestampFrom); const end = parseWall(a.timestampTo);
        if (!start) continue;
        appointments.push({
          id: a.id != null ? Number(a.id) : null, start: wallToIso(start), end: wallToIso(end), weekday: [].concat(a.weekday || []).map((w) => (w && (lang(w.langDataType, 'en') || lang(w.name, 'en') || w.key)) || '').filter(Boolean).join(', ') || weekdayOf(start),
          type: (a.appointmentEventTypeDto && (lang(a.appointmentEventTypeDto.name) || a.appointmentEventTypeDto.key)) || '', typeKey: (a.appointmentEventTypeDto && a.appointmentEventTypeDto.key) || '',
          location: a.resourceName || '', locationUrl: a.resourceUrl ? (api ? resourceUrlAbs(api, a.resourceUrl) : a.resourceUrl) : null,
          status: a.appointmentStatusType || 'CONFIRMED', seriesId: a.appointmentSeriesId != null ? Number(a.appointmentSeriesId) : null,
          comment: a.comment ? oneLine(lang(a.comment)) : '', lecturers: (Array.isArray(a.appointmentLectureshipDto) ? a.appointmentLectureshipDto : []).map((l) => personName(l.identityLibDto)).filter(Boolean),
          interGroup: a.interGroupFlag === 'J',
        });
      }
      appointments.sort((x, y) => x.start.localeCompare(y.start));
      const series = [];
      for (const s of Array.isArray(g.appointmentSeriesDtos) ? g.appointmentSeriesDtos : []) {
        series.push({ id: s.id != null ? Number(s.id) : null, weekday: [].concat(s.weekday || []).map((w) => (w && (lang(w.langDataType, 'en') || lang(w.name, 'en') || w.key)) || '').filter(Boolean).join(', '), begin: wallToIso(parseWall(s.seriesBegin), false), end: wallToIso(parseWall(s.seriesEnd), false), timeFrom: parseTime(s.seriesBeginTime), timeTo: parseTime(s.seriesEndTime), location: s.resourceName || '' });
      }
      groups.push({ id: Number(g.id), name: lang(g.name) || g.name || 'Group', standard: g.standardgroupFlag === 'J' || /^Standardgruppe$/i.test(lang(g.name) || ''),
        lecturers: (Array.isArray(g.lectureshipDtos) ? g.lectureshipDtos : []).map((l) => ({ name: personName(l.identityLibDto), function: (l.teachingFunction && (lang(l.teachingFunction.name) || l.teachingFunction.key)) || '' })).filter((l) => l.name),
        appointments, series, places: g.confirmedPlaces != null ? g.confirmedPlaces : null, maxPlaces: g.maxNumberOfParticipants != null ? g.maxNumberOfParticipants : null });
    }
  }
  return groups;
}
function resourceUrlAbs(api, url) {
  if (!url) return null;
  if (/^https?:/i.test(url)) return url;
  if (url.startsWith('/app/desktop/')) return `${api.root}/ee/ui/ca2${url}`;
  if (url.startsWith('#/')) return api.appUrl(url.slice(2));
  return absUrl(url, `${api.root}/`);
}
// slc.xm.exr/exExamOffer?$filter=courseId-eq=<id> -> [{ id, courseId, date, startTime, endTime, start, end, location, examiners, registrationStart, registrationEnd, deregistrationEnd, state, stateText, ... }]
function parseExamOffers(json, courseId) {
  const list = (json && (json.examOffers || json.resources)) || deepFindAll(json, (o) => o.examDate != null && (o.registrationState != null || o.examStart != null || o.examPersons != null));
  const out = [];
  for (const o of Array.isArray(list) ? list : []) {
    if (!o || o.examDate == null) continue;
    const date = parseWall(o.examDate);
    if (!date) continue;
    const startTime = parseTime(o.examStart) || (date.hasTime ? `${pad2(date.h)}:${pad2(date.mi)}` : null);
    const endTime = parseTime(o.examEnd);
    const start = startTime ? combineDateTime(o.examDate, startTime) : { ...date, hasTime: false };
    const end = endTime ? combineDateTime(o.examDate, endTime) : null;
    const apps = Array.isArray(o.appointments) ? o.appointments : [];
    const personal = apps.find((a) => a.personalAppointment === true);
    const locs = (personal ? [personal] : apps).map((a) => ({ name: a.displayName || a.resourceName || a.name || '', url: a.url && a.url.href ? a.url.href : (typeof a.url === 'string' ? a.url : null) })).filter((a) => a.name);
    const examiners = [];
    for (const p of Array.isArray(o.examPersons) ? o.examPersons : []) {
      const role = String(p.functionName || p.role || '').replace(/^\$.*?_/, '').replace(/_/g, ' ');
      for (const i of Array.isArray(p.identities) ? p.identities : (p.identityLibDto ? [p.identityLibDto] : [])) { const n = personName(i); if (n) examiners.push({ name: n, role, url: i.businessCardLink ? i.businessCardLink.href : null }); }
    }
    const idRaw = o.id != null ? o.id : (o.examId != null ? o.examId : (o.exExamId != null ? o.exExamId : (o.detailLink && o.detailLink.key) || null));
    const id = idRaw != null ? String(idRaw) : `h${hashString(`${courseId}|${wallToIso(start)}|${locs.map((l) => l.name).join(',')}`)}`;
    out.push({
      id, courseId: o.courseId != null ? Number(o.courseId) : (courseId != null ? Number(courseId) : null),
      courseNumber: o.displayCourseNumber || null, courseName: lang(o.courseName) || null, semester: lang(o.courseSemesterShortName) || null,
      date: wallToIso(date, false), startTime, endTime, start: wallToIso(start), end: end ? wallToIso(end) : null,
      location: locs.map((l) => l.name).join('; '), locationUrl: locs.length && locs[0].url ? locs[0].url : null, locationUndefined: !locs.length,
      examiners, organisation: lang(o.organisationLibName) || '', organisationShort: o.identificationName || '',
      registrationStart: wallToIso(parseWall(o.registrationDateStart)), registrationEnd: wallToIso(parseWall(o.registrationDateEnd)),
      deregistrationEnd: wallToIso(parseWall(o.deRegistrationEnd || o.deregistrationEnd)), autoRegisterUntil: wallToIso(parseWall(o.autoRegisterUntil)),
      state: o.registrationState || null, stateText: o.registrationState ? (EXAM_STATE_TEXT[o.registrationState] || o.registrationState) : '',
      action: o.detailLink && o.detailLink.name ? o.detailLink.name : null, actionUrl: o.detailLink && o.detailLink.href ? o.detailLink.href : null,
      type: translateKey(o.examType), mode: translateKey(o.examMode), info: textToMarkdown(lang(o.examInformation)), dateInfo: textToMarkdown(lang(o.examDateInformation)),
      participants: o.numberOfParticipants != null ? Number(o.numberOfParticipants) : null, maxParticipants: o.maxNumberOfParticipants != null ? Number(o.maxNumberOfParticipants) : null,
      waitingListPosition: o.waitingListPosition != null ? Number(o.waitingListPosition) : null,
    });
  }
  out.sort((a, b) => a.start.localeCompare(b.start));
  return out;
}
// i18n keys of the API ("$slc_xm_…_schriftlich") are not resolvable offline; keep readable words only.
function translateKey(v) {
  const s = lang(v);
  if (!s) return '';
  if (s.startsWith('$')) { const tail = s.split('_').pop(); return tail && tail.length > 2 ? tail : ''; }
  return s;
}

/* ------------------------------------------------------------------ parsing: rendered pages (fallback) */
// "Meine Lehrveranstaltungen" page as rendered by the app -> registrations (same shape as parseMyCourses, less data)
function parseMyCoursesPage(doc, baseUrl) {
  const out = [];
  const semText = textOf(doc.querySelector('slc-semester-chooser .mat-mdc-select-value, slc-semester-chooser mat-select, #semesterChooser2'));
  const semName = (semText || '').replace(/\s+/g, '');
  for (const entry of doc.querySelectorAll('ca-list-entry, .list-entry')) {
    const a = entry.querySelector('a[href*="/student/courses/"]');
    if (!a) continue;
    const id = Number((/\/student\/courses\/(\d+)/.exec(a.getAttribute('href') || '') || [])[1]);
    if (!id || out.some((r) => r.course.id === id)) continue;
    const number = textOf(entry.querySelector('slc-course-number, .course-number'));
    const title = textOf(entry.querySelector('.list-entry-title')) || textOf(a);
    const center = entry.querySelector('.center') || entry;
    const text = textOf(center);
    const group = (/-\s*((?:Standard)?[Gg]ruppe[^|]*?)\s*(?:NP|VO|UE|PI|VS|VU|SE|EX|PR|KS|PJ|VX|AG|FS|LU|KV|IP|RE|VR|UX|XX)\s*\|/.exec(text) || /-\s*(Standardgruppe|Gruppe\s*\d+)/.exec(text) || [])[1] || '';
    const tm = /\b(NP|VO|UE|PI|VS|VU|SE|EX|PR|KS|PJ|VX|AG|FS|LU|KV|IP|RE|VR|UX)\s*\|\s*([\d.,]+)\s*SSt/.exec(text);
    const study = (/Studium:\s*(.+?)(?:\s+Abmeldung bis|\s*$)/.exec(text) || [])[1] || '';
    const dereg = (/Abmeldung bis\s*(\d{1,2}\.\d{1,2}\.\d{4})/.exec(text) || [])[1];
    const statusEl = entry.querySelector('.course-registrationstatus .ca-status, tm-status-course-group-registration .label');
    const examA = entry.querySelector('.exam-offer-link a[href]');
    const examText = textOf(entry.querySelector('.exam-offer-link'));
    out.push({
      course: { id, number: number || null, title, titleEn: '', type: tm ? tm[1] : null, typeName: '', ects: null, sst: tm ? tm[2].replace(',', '.') : null, semester: semName ? { id: null, key: null, name: semName, short: semText } : null, lecturers: [], organisation: null, languages: [], examinationMethod: '', eLearning: false },
      group: group ? { id: null, name: group.trim() } : null,
      statusKey: null, statusText: textOf(statusEl), registrationFlag: false, deregistrationFlag: false,
      registrationEnd: null, deregistrationEnd: dereg ? wallToIso(parseWall(dereg), false) : null, allocationDate: null,
      study: study ? { identifier: (/^([A-Z]{1,3}\s*\d{3}(?:\s*\d{3})*)/.exec(study) || [])[1] || '', name: study } : null,
      partialAssessments: (/Teilbeurteilungen:\s*(\d+)/.exec(text) || [])[1] != null ? Number((/Teilbeurteilungen:\s*(\d+)/.exec(text) || [])[1]) : null,
      examOfferUrl: examA ? absUrl(examA.getAttribute('href'), baseUrl) : null, hasExamDates: examA ? true : (/Keine Prüfungstermine/i.test(examText) ? false : null),
      eLearning: null, foreign: null,
    });
  }
  return { semesterName: semName || null, registrations: out, total: out.length };
}
// Course detail page as rendered -> exam offers (from the "Prüfungstermine und Anmeldung" block) and documents
function parseCourseDetailPage(doc, baseUrl) {
  const offers = [];
  const courseId = Number((/\/student\/courses\/(\d+)/.exec((doc.querySelector('a[href*="/student/courses/"]') || {}).getAttribute ? doc.querySelector('a[href*="/student/courses/"]').getAttribute('href') : '') || [])[1]) || null;
  const title = textOf(doc.querySelector('[data-test="tm-course-detail.page.overview-section.course-title"] .col-md-8, ca-entry[data-test*="course-title"] .col-md-8')) || (doc.title || '').split(' - ')[0].replace(/^Lehrveranstaltungen\s*\/\s*/, '').trim();
  for (const li of doc.querySelectorAll('xm-exam-offer-list-entry')) {
    const day = textOf(li.querySelector('.appointment-day'));
    const my = textOf(li.querySelector('.appointment-month-year'));
    const m = /^([A-Za-zäöü]+)\.?\s+(\d{4})$/.exec(my);
    if (!day || !m || !GERMAN_MONTHS[m[1].toLowerCase()]) continue;
    const dateParts = { y: Number(m[2]), mo: GERMAN_MONTHS[m[1].toLowerCase()], d: Number(day), h: null, mi: null, s: 0, hasTime: false };
    const first = textOf(li.querySelector('.first-column'));
    const times = /(\d{1,2}:\d{2})\s*(?:-\s*(\d{1,2}:\d{2}))?/.exec(first.replace(day, '').replace(my, ''));
    const startTime = times ? times[1].padStart(5, '0') : null; const endTime = times && times[2] ? times[2].padStart(5, '0') : null;
    const start = startTime ? { ...dateParts, h: Number(startTime.slice(0, 2)), mi: Number(startTime.slice(3)), hasTime: true } : dateParts;
    const end = endTime ? { ...dateParts, h: Number(endTime.slice(0, 2)), mi: Number(endTime.slice(3)), hasTime: true } : null;
    const location = textOf(li.querySelector('slc-exam-location .appointment-location, .appointment-location'));
    const examiners = [...li.querySelectorAll('xm-businesscard-link a, .businesscard-link a')].map((a) => ({ name: textOf(a), role: 'Examiner', url: absUrl(a.getAttribute('href'), baseUrl) })).filter((e) => e.name);
    const second = textOf(li.querySelector('.second-column'));
    const reg = /Anmeldezeitraum\s*(\d{1,2}\.\d{1,2}\.\d{4}(?:,\s*\d{1,2}:\d{2})?)\s*-\s*(\d{1,2}\.\d{1,2}\.\d{4}(?:,\s*\d{1,2}:\d{2})?)/.exec(second);
    const dereg = /Abmeldung bis\s*(\d{1,2}\.\d{1,2}\.\d{4}(?:,\s*\d{1,2}:\d{2})?)/.exec(second);
    const stateText = textOf(li.querySelector('xm-exam-state'));
    const stateKey = Object.keys(EXAM_STATE_TEXT).find((k) => EXAM_STATE_TEXT[k] === stateText) || null;
    const org = textOf(li.querySelector('.businesscards-container'));
    offers.push({
      id: `h${hashString(`${courseId}|${wallToIso(start)}|${location}`)}`, courseId, courseNumber: null, courseName: title || null, semester: null,
      date: wallToIso(dateParts, false), startTime, endTime, start: wallToIso(start), end: end ? wallToIso(end) : null,
      location: /noch nicht festgelegt/i.test(location) ? '' : location, locationUrl: null, locationUndefined: /noch nicht festgelegt/i.test(location) || !location,
      examiners, organisation: (/Organisation\s*(?:\[[^\]]*\]\s*)?(.*)$/.exec(org) || [])[1] || '', organisationShort: (/\[\s*([^\]]+?)\s*\]/.exec(org) || [])[1] || '',
      registrationStart: reg ? wallToIso(parseWall(reg[1])) : null, registrationEnd: reg ? wallToIso(parseWall(reg[2])) : null,
      deregistrationEnd: dereg ? wallToIso(parseWall(dereg[1])) : null, autoRegisterUntil: null,
      state: stateKey, stateText, action: null, actionUrl: null, type: '', mode: '', info: textOf(li.querySelector('.informationOrButton')), dateInfo: '',
      participants: null, maxParticipants: null, waitingListPosition: null,
    });
  }
  const documents = [];
  for (const a of doc.querySelectorAll('tm-course-additional-info a[href*="wbDisplaySemplanDoc"], a[href*="pStpSplDsNr"]')) {
    const href = absUrl(a.getAttribute('href'), baseUrl);
    const documentId = param(href, 'pStpSplDsNr');
    const label = textOf(a.closest('.elements') || a.parentElement).replace(/\s*Link\s*$/, '') || 'Course documents';
    if (documentId && !documents.some((d) => d.documentId === documentId)) documents.push({ documentId, name: label, downloadUrl: href, url: null, guessed: false });
  }
  const links = [...doc.querySelectorAll('tm-course-additional-info a[href]')].filter((a) => !/wbDisplaySemplanDoc/.test(a.getAttribute('href') || '')).map((a) => ({ name: textOf(a) || a.getAttribute('title') || '', url: absUrl(a.getAttribute('href'), baseUrl) }));
  return { courseId, title, offers, documents, links };
}
// The LV-Unterlagen link may answer with a page listing several files instead of one file: collect file links.
function parseDocumentListPage(doc, baseUrl) {
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href') || '';
    if (/^(javascript:|#|mailto:)/i.test(href)) continue;
    const u = absUrl(href, baseUrl);
    if (!u || seen.has(u)) continue;
    const text = textOf(a) || a.getAttribute('title') || '';
    const isDoc = /wbDisplaySemplanDoc|wbGetFile|wbDownload|wbShowDoc|DocFile|pFileNr|pDokNr|\/doc\/|download/i.test(u) || looksLikeFileUrl(u);
    if (!isDoc) continue;
    if (/wbDisplaySemplanDoc\?pStpSplDsNr=\d+$/.test(u) && !/[&;]/.test(u.split('?')[1] || '') && !text) continue;
    seen.add(u);
    out.push({ url: u, name: text || fileNameFromUrl(u) || `File ${out.length + 1}`, size: null });
  }
  return out;
}

/* ------------------------------------------------------------------ course model */
// Name of a course's folder inside its semester folder (the folder it shares with Moodle and Bokuwiese).
function courseFolderName(course, config) {
  const title = sanitizeName(course.title || `Course ${course.id}`, 90);
  if ((config && config.folderNaming) === 'title' || !course.number) return title;
  return `${sanitizeName(course.number, 20)} ${title}`;
}
// Everything known about one registered course, from the registration list entry, the detail, the groups and the exam offers.
function buildCourseModel({ registration, detail, groups, offers, api, semester, config }) {
  const reg = registration || {};
  const course = Object.assign({}, detail && detail.course ? detail.course : {}, reg.course || {});
  if (detail && detail.course) { // the detail is the richer source for descriptive fields
    for (const k of ['lecturers', 'organisation', 'languages', 'typeName', 'ects', 'sst', 'titleEn', 'examinationMethod']) if (detail.course[k] != null && detail.course[k] !== '' && !(Array.isArray(detail.course[k]) && !detail.course[k].length)) course[k] = detail.course[k];
  }
  const sem = semester || course.semester || (reg.course && reg.course.semester) || null;
  const semesterFolder = sanitizeName((sem && (sem.name || sem.key)) || 'Unknown semester', 30);
  const courseFolder = joinPath(semesterFolder, courseFolderName(course, config)); // the course's shared folder; syncCourse() asks the course registry
  const folder = joinPath(courseFolder, L.SITE_DIR.bokuonline);                     // what this site writes goes below it
  const allGroups = Array.isArray(groups) ? groups : [];
  let myGroup = null;
  if (reg.group && reg.group.id != null) myGroup = allGroups.find((g) => g.id === reg.group.id) || null;
  if (!myGroup && reg.group && reg.group.name) myGroup = allGroups.find((g) => g.name === reg.group.name) || null;
  if (!myGroup) myGroup = allGroups.find((g) => g.standard) || (allGroups.length === 1 ? allGroups[0] : null);
  const documents = [];
  const links = [];
  for (const g of detail && detail.urlGroups ? detail.urlGroups : []) for (const it of g.items) {
    if (it.documentId) documents.push({ documentId: it.documentId, name: it.name, group: g.name, downloadUrl: it.downloadUrl, guessed: !!it.guessed });
    else if (it.url) links.push({ name: it.name, url: it.url, group: g.name });
  }
  return {
    id: course.id, number: course.number || null, title: course.title || '', titleEn: course.titleEn || '', type: course.type || null, typeName: course.typeName || '',
    ects: course.ects != null ? course.ects : null, sst: course.sst != null ? course.sst : null, languages: course.languages || [], lecturers: course.lecturers || [], organisation: course.organisation || null,
    semester: sem ? { id: sem.id != null ? sem.id : null, key: sem.key || null, name: sem.name || sem.key || '', short: sem.short || sem.name || '', start: sem.start || null, end: sem.end || null } : null,
    semesterFolder, courseFolder, folder,
    registration: registration ? {
      group: reg.group ? reg.group.name : '', groupId: reg.group ? reg.group.id : null, statusKey: reg.statusKey || null, statusText: reg.statusText || '',
      registrationEnd: reg.registrationEnd || null, deregistrationEnd: reg.deregistrationEnd || null, allocationDate: reg.allocationDate || null,
      study: reg.study || null, partialAssessments: reg.partialAssessments, examOfferUrl: reg.examOfferUrl || null, hasExamDates: reg.hasExamDates, foreign: reg.foreign || null,
    } : null,
    description: detail ? detail.description : null,
    exam: detail ? detail.exam : null,
    links, documents,
    groups: allGroups, myGroupId: myGroup ? myGroup.id : null,
    examOffers: Array.isArray(offers) ? offers : [],
    urls: api && course.id != null ? { detail: api.courseUrl(course.id), exams: api.courseExamsUrl(course.id) } : { detail: null, exams: null },
    sameCourses: detail ? detail.sameCourses : [],
  };
}

/* ------------------------------------------------------------------ dates (events) */
// Builds the calendar-ready events of a course. Each event:
// { uid, kind, category, title, description, start, end, allDay, location, locationUrl, url, status, people, course: { id, number, title, type, semester, folder }, related, sourceId }
function buildEvents(model, config = DEFAULT_CONFIG) {
  const ev = [];
  const cref = { id: model.id, number: model.number, title: model.title, type: model.type, semester: model.semester ? model.semester.name : null, folder: model.courseFolder };
  const label = `${model.number ? `${model.number} ` : ''}${model.title}`;
  const push = (e) => { const kind = EVENT_KINDS[e.kind] || { category: 'other' }; ev.push({ category: kind.category, allDay: false, end: null, location: '', locationUrl: null, url: model.urls.detail, status: null, people: [], related: null, description: '', ...e, course: cref }); };
  if (config.datesIncludeExams !== false) {
    for (const o of model.examOffers) {
      const base = `exam-${model.id}-${o.id}`;
      const when = o.start ? isoToWall(o.start) : null;
      const dateText = when ? fmtWall(when, false) : '';
      const descLines = [`Course: ${label}`];
      if (o.examiners.length) descLines.push(`Examiner: ${o.examiners.map((x) => x.name).join(', ')}`);
      if (o.registrationStart || o.registrationEnd) descLines.push(`Registration period: ${o.registrationStart ? fmtIsoWall(o.registrationStart) : '?'} – ${o.registrationEnd ? fmtIsoWall(o.registrationEnd) : '?'}`);
      if (o.deregistrationEnd) descLines.push(`Deregistration until: ${fmtIsoWall(o.deregistrationEnd)}`);
      if (o.stateText) descLines.push(`Status: ${o.stateText}`);
      if (o.type) descLines.push(`Exam type: ${o.type}`);
      if (o.info) descLines.push(o.info);
      if (o.dateInfo) descLines.push(o.dateInfo);
      const examUid = `${base}@boku-sync`;
      push({ uid: examUid, kind: 'exam', title: `Exam ${model.title}${o.type ? ` (${o.type})` : ''}`, start: o.start, end: o.end, allDay: !when || !when.hasTime, location: o.location || (o.locationUndefined ? 'Location not yet set' : ''), locationUrl: o.locationUrl,
        url: model.urls.exams || model.urls.detail, status: o.state, statusText: o.stateText, people: o.examiners.map((x) => x.name), description: descLines.join('\n'),
        related: { registrationStart: o.registrationStart, registrationEnd: o.registrationEnd, deregistrationEnd: o.deregistrationEnd }, sourceId: `exExamOffer:${o.id}` });
      const sub = (kind, suffix, iso, title) => iso && push({ uid: `${base}-${suffix}@boku-sync`, kind, title, start: iso, allDay: !isoToWall(iso).hasTime, url: model.urls.exams || model.urls.detail, status: o.state, statusText: o.stateText,
        description: `${EVENT_KINDS[kind].label} for the exam on ${dateText}${o.startTime ? `, ${o.startTime}` : ''} – ${label}${o.stateText ? `\nStatus: ${o.stateText}` : ''}`, related: { exam: examUid, examStart: o.start }, sourceId: `exExamOffer:${o.id}` });
      sub('exam-registration-start', 'reg-start', o.registrationStart, `Registration opens: exam ${model.title} (${dateText})`);
      sub('exam-registration-deadline', 'reg-end', o.registrationEnd, `Registration deadline: exam ${model.title} (${dateText})`);
      sub('exam-deregistration-deadline', 'dereg-end', o.deregistrationEnd, `Deregistration deadline: exam ${model.title} (${dateText})`);
    }
  }
  if (config.datesIncludeCourseDeadlines !== false && model.registration) {
    const r = model.registration;
    const groupNote = r.group ? ` – ${r.group}` : '';
    if (r.deregistrationEnd) push({ uid: `course-dereg-${model.id}@boku-sync`, kind: 'course-deregistration-deadline', title: `Course deregistration deadline: ${model.title}`, start: r.deregistrationEnd, allDay: !isoToWall(r.deregistrationEnd).hasTime, description: `Deregistration from the course ${label}${groupNote} possible until ${fmtIsoWall(r.deregistrationEnd)}.${r.statusText ? `\nStatus: ${r.statusText}` : ''}`, status: r.statusKey, statusText: r.statusText, sourceId: `registration:${model.id}:${r.groupId || ''}` });
    if (r.registrationEnd) push({ uid: `course-reg-${model.id}@boku-sync`, kind: 'course-registration-deadline', title: `Course registration deadline: ${model.title}`, start: r.registrationEnd, allDay: !isoToWall(r.registrationEnd).hasTime, description: `Registration for the course ${label}${groupNote} possible until ${fmtIsoWall(r.registrationEnd)}.`, status: r.statusKey, statusText: r.statusText, sourceId: `registration:${model.id}:${r.groupId || ''}` });
    if (r.allocationDate) push({ uid: `course-alloc-${model.id}@boku-sync`, kind: 'course-allocation', title: `Course place allocation: ${model.title}`, start: r.allocationDate, allDay: !isoToWall(r.allocationDate).hasTime, description: `Place allocation for the course ${label}${groupNote} from ${fmtIsoWall(r.allocationDate)}.`, status: r.statusKey, statusText: r.statusText, sourceId: `registration:${model.id}:${r.groupId || ''}` });
  }
  if (config.datesIncludeLectures !== false) {
    const group = model.groups.find((g) => g.id === model.myGroupId) || null;
    const groupsForEvents = group ? [group] : (model.groups.length === 1 ? model.groups : model.groups.filter((g) => g.standard));
    for (const g of groupsForEvents) for (const a of g.appointments) {
      const typeNote = a.type && !/^Abhaltung$/i.test(a.type) ? ` (${a.type})` : '';
      const status = a.status === 'CANCELLED' ? 'CANCELLED' : (a.status === 'RESCHEDULED' ? 'RESCHEDULED' : 'CONFIRMED');
      push({ uid: `lecture-${model.id}-${a.id}@boku-sync`, kind: 'lecture', title: `${model.type ? `${model.type} ` : ''}${model.title}${typeNote}${status === 'CANCELLED' ? ' – CANCELLED' : ''}`, start: a.start, end: a.end, allDay: false,
        location: a.location, locationUrl: a.locationUrl, status, statusText: status === 'CANCELLED' ? 'cancelled' : (status === 'RESCHEDULED' ? 'rescheduled' : ''), people: a.lecturers,
        description: [`${label}${model.groups.length > 1 ? ` – ${g.name}` : ''}`, a.type ? `Type: ${a.type}` : '', a.comment ? `Note: ${a.comment}` : ''].filter(Boolean).join('\n'), sourceId: `appointment:${a.id}`, appointmentType: a.type || null, group: g.name });
    }
  }
  return ev;
}
const eventSignature = (e) => [e.start, e.end, e.title, e.location, e.status || '', e.allDay ? 'd' : 't'].join('|');
function eventSortKey(e) { return `${e.start || ''}|${e.kind}|${e.uid}`; }

// iCalendar text for a list of events (times in TIMEZONE with a VTIMEZONE block).
function icsEscape(s) { return String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[,;]/g, (m) => `\\${m}`); }
function icsFold(line) {
  const bytes = []; let cur = ''; let len = 0;
  for (const ch of line) {
    const l = Buffer_byteLength(ch);
    if (len + l > 73) { bytes.push(cur); cur = ' '; len = 1; }
    cur += ch; len += l;
  }
  bytes.push(cur);
  return bytes.join('\r\n');
}
function Buffer_byteLength(ch) { const c = ch.codePointAt(0); return c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; }
function icsDateTime(iso) { const w = isoToWall(iso); if (!w) return null; return w.hasTime ? `${w.y}${pad2(w.mo)}${pad2(w.d)}T${pad2(w.h)}${pad2(w.mi)}${pad2(w.s || 0)}` : `${w.y}${pad2(w.mo)}${pad2(w.d)}`; }
function icsNextDay(iso) { const w = isoToWall(iso); const d = new Date(Date.UTC(w.y, w.mo - 1, w.d + 1)); return `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}`; }
// The daylight-saving rules of TIMEZONE (Central European Time).
const VTIMEZONE_BLOCK = ['BEGIN:VTIMEZONE', `TZID:${TIMEZONE}`, `X-LIC-LOCATION:${TIMEZONE}`,
  'BEGIN:DAYLIGHT', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'TZNAME:CEST', 'DTSTART:19700329T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT',
  'BEGIN:STANDARD', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'TZNAME:CET', 'DTSTART:19701025T030000', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD', 'END:VTIMEZONE'];
function renderIcs(events, { name = 'BOKUonline', now = new Date() } = {}) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:-//boku-sync//${VERSION}//EN`, 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${icsEscape(name)}`, `X-WR-TIMEZONE:${TIMEZONE}`, ...VTIMEZONE_BLOCK];
  for (const e of [...events].sort((a, b) => eventSortKey(a).localeCompare(eventSortKey(b)))) {
    if (!e.start) continue;
    const allDay = e.allDay || !isoToWall(e.start).hasTime;
    L.push('BEGIN:VEVENT');
    L.push(`UID:${e.uid}`);
    L.push(`DTSTAMP:${stamp}`);
    if (allDay) { L.push(`DTSTART;VALUE=DATE:${icsDateTime(e.start)}`); L.push(`DTEND;VALUE=DATE:${e.end && isoToWall(e.end) && icsDateTime(e.end) > icsDateTime(e.start) ? icsNextDay(e.end) : icsNextDay(e.start)}`); }
    else { L.push(`DTSTART;TZID=${TIMEZONE}:${icsDateTime(e.start)}`); if (e.end && isoToWall(e.end) && isoToWall(e.end).hasTime) L.push(`DTEND;TZID=${TIMEZONE}:${icsDateTime(e.end)}`); }
    L.push(`SUMMARY:${icsEscape(e.title)}`);
    const desc = [e.description, e.statusText && !/Status:/.test(e.description || '') ? `Status: ${e.statusText}` : '', e.url ? `BOKUonline: ${e.url}` : ''].filter(Boolean).join('\n');
    if (desc) L.push(`DESCRIPTION:${icsEscape(desc)}`);
    if (e.location) L.push(`LOCATION:${icsEscape(e.location)}`);
    if (e.url) L.push(`URL:${e.url.replace(/[\r\n]/g, '')}`);
    L.push(`CATEGORIES:${['BOKUonline', e.kind, e.category].map(icsEscape).join(',')}`);
    L.push(`STATUS:${e.removed || e.status === 'CANCELLED' ? 'CANCELLED' : (e.status === 'RESCHEDULED' ? 'TENTATIVE' : 'CONFIRMED')}`);
    if (e.removed) L.push(`X-BOKUONLINE-SYNC-REMOVED:${icsEscape(e.removedAt || '')}`);
    L.push(`X-BOKUONLINE-SYNC-KIND:${e.kind}`);
    if (e.course && e.course.number) L.push(`X-BOKUONLINE-SYNC-COURSE:${icsEscape(`${e.course.number} ${e.course.title}`)}`);
    L.push('END:VEVENT');
  }
  L.push('END:VCALENDAR');
  return L.map(icsFold).join('\r\n') + '\r\n';
}
// The machine-readable date file (_DATES.json). Schema is in the file itself.
function renderDatesJson(events, { now = new Date(), root = DEFAULT_ROOT } = {}) {
  const sorted = [...events].sort((a, b) => eventSortKey(a).localeCompare(eventSortKey(b)));
  const data = {
    schema: DATES_SCHEMA,
    generated: now.toISOString(),
    generator: `boku-sync ${VERSION}`,
    timezone: TIMEZONE,
    source: { system: 'BOKUonline', url: root },
    description: `Dates of the courses in "Meine Lehrveranstaltungen". start/end are ISO 8601 with the UTC offset of ${TIMEZONE} (date only when allDay). category: deadline = a point in time something must be done by, exam = exam date, appointment = lecture appointment. related links deadlines to their exam (uid). removed = true: the date disappeared from BOKUonline (e.g. exam cancelled) – kept for 60 days.`,
    kinds: Object.fromEntries(Object.entries(EVENT_KINDS).map(([k, v]) => [k, v.label])),
    count: sorted.length,
    events: sorted.map((e) => ({
      uid: e.uid, kind: e.kind, category: e.category, title: e.title, start: e.start, end: e.end || null, allDay: !!e.allDay,
      location: e.location || '', locationUrl: e.locationUrl || null, url: e.url || null, status: e.status || null, statusText: e.statusText || '',
      people: e.people || [], description: e.description || '', course: e.course, related: e.related || null, sourceId: e.sourceId || null,
      appointmentType: e.appointmentType || null, group: e.group || null,
      firstSeen: e.firstSeen || null, lastSeen: e.lastSeen || null, removed: !!e.removed, removedAt: e.removedAt || null,
    })),
  };
  return JSON.stringify(data, null, 1);
}
function eventLine(e, withCourse = true) {
  const w = isoToWall(e.start);
  const when = w ? (w.hasTime ? `${fmtWall(w)}${e.end && isoToWall(e.end) && isoToWall(e.end).hasTime ? `–${pad2(isoToWall(e.end).h)}:${pad2(isoToWall(e.end).mi)}` : ''}` : fmtWall(w, false)) : '?';
  const kind = (EVENT_KINDS[e.kind] || {}).label || e.kind;
  return `${when} · ${withCourse && e.course ? `**${e.course.number ? `${e.course.number} ` : ''}${e.course.title}** · ` : ''}${e.kind === 'lecture' ? kind : e.title}${e.kind === 'lecture' && e.appointmentType && !/Abhaltung/i.test(e.appointmentType) ? ` (${e.appointmentType})` : ''}${e.location ? ` · ${e.location}` : ''}${e.statusText ? ` · ${e.statusText}` : ''}${e.removed ? ' · REMOVED (no longer in BOKUonline)' : ''}`;
}
function renderDeadlines(events, { now = new Date() } = {}) {
  const nowMs = now.getTime();
  const L = ['# Dates and deadlines', '', `Generated: ${fmtDate(now)} · from BOKUonline "Meine Lehrveranstaltungen" (exam dates, registration windows, deregistration deadlines, lecture appointments). Machine-readable: _DATES.json, calendar import: _DATES.ics.`, ''];
  const ms = (e) => wallToMs(isoToWall(e.start)) || 0;
  const live = events.filter((e) => !e.removed);
  const upcoming = live.filter((e) => ms(e) >= nowMs - 86400000).sort((a, b) => ms(a) - ms(b));
  const past = live.filter((e) => ms(e) < nowMs - 86400000).sort((a, b) => ms(b) - ms(a));
  const removed = events.filter((e) => e.removed);
  const deadlines = upcoming.filter((e) => e.category === 'deadline');
  const exams = upcoming.filter((e) => e.category === 'exam');
  const lectures = upcoming.filter((e) => e.category === 'appointment');
  L.push('## Deadlines (upcoming)', ''); if (deadlines.length) for (const e of deadlines) L.push(`- ${eventLine(e)}`); else L.push('_none_'); L.push('');
  L.push('## Exams (upcoming)', ''); if (exams.length) for (const e of exams) L.push(`- ${eventLine(e)}`); else L.push('_none_'); L.push('');
  if (lectures.length) { L.push('## Course appointments (next 14 days)', ''); for (const e of lectures.filter((x) => ms(x) <= nowMs + 14 * 86400000)) L.push(`- ${eventLine(e)}`); L.push(''); }
  if (removed.length) { L.push('## Removed (no longer listed in BOKUonline)', ''); for (const e of removed) L.push(`- ${eventLine(e)}`); L.push(''); }
  const recent = past.filter((e) => e.category !== 'appointment').slice(0, 30);
  if (recent.length) { L.push('## Recently passed', ''); for (const e of recent) L.push(`- ${eventLine(e)}`); L.push(''); }
  return L.join('\n');
}

/* ------------------------------------------------------------------ Markdown renderers */
function mdField(label, value) { const v = value == null ? '' : String(value).trim(); return v ? `- **${label}:** ${v.includes('\n') ? `\n  ${v.replace(/\n/g, '\n  ')}` : v}` : null; }
function mdSection(title, lines) { const body = lines.filter((l) => l != null); while (body.length && body[body.length - 1] === '') body.pop(); return body.some((l) => l !== '') ? [`## ${title}`, '', ...body, ''] : []; }
function renderCourseIndex(model, { docs = {}, now = new Date() } = {}) {
  const L = [];
  const m = model;
  L.push(`# ${m.number ? `${m.number} ` : ''}${m.title}${m.type ? ` (${m.type})` : ''}`); L.push('');
  L.push(`Semester: ${m.semester ? m.semester.name : '?'}  `);
  if (m.urls.detail) L.push(`Source: ${m.urls.detail}  `);
  L.push(`Synced: ${fmtDate(now)}`); L.push('');
  L.push(...mdSection('Overview', [
    mdField('Title', m.title + (m.titleEn && m.titleEn !== m.title ? ` / ${m.titleEn}` : '')), mdField('Number', m.number), mdField('Type', m.typeName ? `${m.typeName}${m.type ? ` (${m.type})` : ''}` : m.type),
    mdField('Semester hours', m.sst), mdField('Credits', m.ects), mdField('Language of instruction', m.languages.join(', ')), mdField('Offered in semester', m.semester ? m.semester.name : ''),
    mdField('Organisation', m.organisation ? `${m.organisation.name}${m.organisation.url ? ` (${m.organisation.url})` : ''}` : ''),
    mdField('People involved', m.lecturers.map((l) => `${l.name}${l.function ? ` (${l.function})` : ''}`).join('; ')),
  ]));
  if (m.registration) {
    const r = m.registration;
    L.push(...mdSection('Registration', [
      mdField('Group', r.group), mdField('Status', r.statusText || r.statusKey), mdField('Study programme', r.study ? `${r.study.identifier ? `${r.study.identifier} ` : ''}${r.study.name}`.trim() : ''),
      mdField('Deregistration until', r.deregistrationEnd ? fmtIsoWall(r.deregistrationEnd) : ''), mdField('Registration until', r.registrationEnd ? fmtIsoWall(r.registrationEnd) : ''), mdField('Place allocation from', r.allocationDate ? fmtIsoWall(r.allocationDate) : ''),
      mdField('Partial assessments', r.partialAssessments != null ? String(r.partialAssessments) : ''), mdField('Exam dates', r.hasExamDates === false ? 'none' : (r.hasExamDates ? 'available (see below)' : '')),
    ]));
  }
  if (m.description) {
    const d = m.description;
    L.push(...mdSection('Description', [
      mdField('Content', d.content), mdField('Prerequisites', d.previousKnowledge), mdField('Objective', d.objective), mdField('Teaching and learning method', d.teachingMethod),
      mdField('Participation criteria and registration', d.participation), mdField('Recommended literature', d.literature), mdField('Note', d.comments),
    ]));
  }
  if (m.links.length || m.documents.length) {
    const lines = [];
    for (const l of m.links) lines.push(`- ${l.group ? `${l.group}: ` : ''}[${l.name}](${l.url})`);
    for (const d of m.documents) {
      const e = docs[d.documentId] || {};
      const files = Array.isArray(e.files) && e.files.length ? e.files : (e.path ? [{ path: e.path, name: e.name, size: e.size }] : []);
      lines.push(`- ${d.group ? `${d.group}: ` : ''}${d.name} (Download: ${d.downloadUrl}${d.guessed ? ', link constructed from the document id' : ''})${e.status === 'error' ? ` _(download failed: ${e.error})_` : ''}`);
      for (const f of files) lines.push(`  - → \`${relPath(f.path, m.folder)}\`${f.size ? ` (${fmtBytes(f.size)})` : ''}`);
    }
    L.push(...mdSection('Online documents', lines));
  }
  if (m.groups.length) {
    const lines = [];
    for (const g of m.groups) {
      if (lines.length) lines.push('');
      lines.push(`### ${g.name}${g.id === m.myGroupId ? ' (registered group)' : ''}`);
      if (g.lecturers.length) lines.push(`Lecturers: ${g.lecturers.map((l) => l.name).join(', ')}  `);
      for (const s of g.series) lines.push(`- Series: ${s.weekday}${s.timeFrom ? `, ${s.timeFrom}${s.timeTo ? ` - ${s.timeTo}` : ''}` : ''}${s.begin ? ` from ${fmtIsoWall(s.begin, false)}` : ''}${s.end ? ` until ${fmtIsoWall(s.end, false)}` : ''}${s.location ? ` · ${s.location}` : ''}`);
      if (g.appointments.length) {
        lines.push(''); lines.push('| Date | Time | Type | Location | Status |'); lines.push('| --- | --- | --- | --- | --- |');
        for (const a of g.appointments) {
          const s = isoToWall(a.start); const e = a.end ? isoToWall(a.end) : null;
          lines.push(`| ${a.weekday ? `${String(a.weekday).slice(0, 2)}. ` : ''}${fmtWall(s, false)} | ${s.hasTime ? `${pad2(s.h)}:${pad2(s.mi)}` : ''}${e && e.hasTime ? ` - ${pad2(e.h)}:${pad2(e.mi)}` : ''} | ${escMd(a.type)} | ${escMd(a.location)} | ${a.status === 'CONFIRMED' ? '' : escMd(a.status)}${a.comment ? ` ${escMd(a.comment)}` : ''} |`);
        }
      } else lines.push('- _no appointments_');
      lines.push('');
    }
    L.push(...mdSection('Appointments and groups', lines));
  }
  if (m.exam) {
    const x = m.exam;
    const lines = [mdField('Assessment scheme', [x.examinationMethod, x.assessmentScheme].filter(Boolean).join('\n')), mdField('Number of exam dates', x.numberOfExams), mdField('Note', x.registrationNote), mdField('Exam statistics', x.statisticsUrl)];
    if (m.examOffers.length) {
      lines.push(''); lines.push('### Exam dates and registration'); lines.push('');
      for (const o of m.examOffers) {
        const s = isoToWall(o.start);
        lines.push(`- **${fmtWall(s, false)}${o.startTime ? `, ${o.startTime}${o.endTime ? ` - ${o.endTime}` : ''}` : ''}**${o.type ? ` · ${o.type}` : ''} · ${o.location || 'Location not yet set'}`);
        if (o.examiners.length) lines.push(`  - Examiner: ${o.examiners.map((e) => e.name).join(', ')}${o.organisation ? ` · ${o.organisationShort ? `[${o.organisationShort}] ` : ''}${o.organisation}` : ''}`);
        if (o.registrationStart || o.registrationEnd) lines.push(`  - Registration period: ${o.registrationStart ? fmtIsoWall(o.registrationStart) : '?'} - ${o.registrationEnd ? fmtIsoWall(o.registrationEnd) : '?'}`);
        if (o.deregistrationEnd) lines.push(`  - Deregistration until: ${fmtIsoWall(o.deregistrationEnd)}`);
        if (o.autoRegisterUntil) lines.push(`  - Automatic registration until: ${fmtIsoWall(o.autoRegisterUntil)}`);
        lines.push(`  - Status: ${o.stateText || o.state || '?'}${o.waitingListPosition != null ? ` (waiting list position ${o.waitingListPosition})` : ''}${o.participants != null ? ` · Participants: ${o.participants}${o.maxParticipants != null ? ` / ${o.maxParticipants}` : ''}` : ''}`);
        if (o.info) lines.push(`  - ${oneLine(o.info)}`);
        if (o.dateInfo) lines.push(`  - ${oneLine(o.dateInfo)}`);
      }
    } else if (m.registration && m.registration.hasExamDates === false) lines.push('', '_No exam dates._');
    else if (m.examOffersUnavailable) lines.push('', `_Exam dates could not be read: ${m.examOffersUnavailable}_`);
    L.push(...mdSection('Exam information', lines));
  }
  if (m.sameCourses && m.sameCourses.length > 1) L.push(...mdSection('Same course in other semesters', m.sameCourses.filter((c) => c.id !== m.id).map((c) => `- ${c.number ? `${c.number} ` : ''}${c.title}${c.semester ? ` (${c.semester.name})` : ''}${c.lecturers.length ? ` · ${c.lecturers.map((l) => l.name).join(', ')}` : ''}`)));
  return L.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}
function relPath(p, folder) { return p && folder && p.startsWith(`${folder}/`) ? p.slice(folder.length + 1) : p; }
function renderSemesterIndex(semester, models, { now = new Date(), url = null } = {}) {
  const L = [`# ${semester.name} – registered courses`, ''];
  if (url) L.push(`Source: ${url}  `);
  L.push(`Synced: ${fmtDate(now)} · ${models.length} course(s)`); L.push('');
  L.push('| Number | Title | Type | Hours | Credits | Group | Status | Deregistration until | Exam dates | Folder |');
  L.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  // The course titles come from the German-language BOKU site, so they are sorted with German collation.
  for (const m of [...models].sort((a, b) => (a.title || '').localeCompare(b.title || '', 'de'))) {
    const r = m.registration || {};
    const exams = m.examOffers.length ? m.examOffers.map((o) => fmtIsoWall(o.start, false)).join(', ') : (r.hasExamDates === false ? 'none' : (m.examOffersUnavailable ? '?' : '-'));
    L.push(`| ${escMd(m.number || '')} | ${escMd(m.title)} | ${escMd(m.type || '')} | ${escMd(m.sst || '')} | ${m.ects != null ? m.ects : ''} | ${escMd(r.group || '')} | ${escMd(r.statusText || '')} | ${r.deregistrationEnd ? fmtIsoWall(r.deregistrationEnd, false) : ''} | ${escMd(exams)} | \`${escMd(relPath(m.courseFolder || m.folder, m.semesterFolder))}\` |`);
  }
  L.push('');
  return L.join('\n');
}
/* ------------------------------------------------------------------ PDF renderer (bokuOnline.pdf) */
// A small, dependency-free Markdown → PDF writer for the Markdown this script produces: headings, lines,
// nested "- " lists (with indented continuation lines), pipe tables, **bold**, _italic_, `code`, [links](url)
// and bare URLs (clickable). Uses the PDF standard fonts (a sans-serif and a monospace face) in WinAnsi encoding – that
// covers German text; characters outside it are approximated ("→" becomes "->", accents are dropped, else "?").
// Helvetica metrics from the Adobe Core 14 AFM files (license: APAFML; copyright and trademark notices in
// src/sites/ADOBE-AFM-NOTICE.txt).
const PDF_WIDTHS = { // glyph widths (1/1000 em) of WinAnsi codes 32..255
  R: '278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584,0,556,0,222,556,333,1000,556,556,333,1000,667,333,1000,0,611,0,0,222,222,333,333,350,556,1000,333,1000,500,333,944,0,500,667,278,333,556,556,556,556,260,556,333,737,370,556,584,333,737,333,400,584,333,333,333,556,537,278,333,333,365,556,834,834,834,611,667,667,667,667,667,667,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,500,556,556,556,556,278,278,278,278,556,556,556,556,556,556,556,584,611,556,556,556,556,500,556,500',
  B: '278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584,0,556,0,278,556,500,1000,556,556,333,1000,667,333,1000,0,611,0,0,278,278,500,500,350,556,1000,333,1000,556,333,944,0,500,667,278,333,556,556,556,556,280,556,333,737,370,556,584,333,737,333,400,584,333,333,333,611,556,278,333,333,365,556,834,834,834,611,722,722,722,722,722,722,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,556,556,556,556,556,278,278,278,278,611,611,611,611,611,611,611,584,611,611,611,611,611,556,611,556',
};
const PDF_FONTS = { R: { id: 'F1', name: 'Helvetica', w: 'R' }, B: { id: 'F2', name: 'Helvetica-Bold', w: 'B' }, I: { id: 'F3', name: 'Helvetica-Oblique', w: 'R' }, C: { id: 'F4', name: 'Courier', w: null } };
const WIN_ANSI_EXTRA = { 0x20AC: 128, 0x201A: 130, 0x0192: 131, 0x201E: 132, 0x2026: 133, 0x2020: 134, 0x2021: 135, 0x02C6: 136, 0x2030: 137, 0x0160: 138, 0x2039: 139, 0x0152: 140, 0x017D: 142,
  0x2018: 145, 0x2019: 146, 0x201C: 147, 0x201D: 148, 0x2022: 149, 0x2013: 150, 0x2014: 151, 0x02DC: 152, 0x2122: 153, 0x0161: 154, 0x203A: 155, 0x0153: 156, 0x017E: 158, 0x0178: 159 };
// Symbols that render as pictographs are written as code points (left-right arrow, heavy check mark).
const PDF_SUBST = { '→': '->', '←': '<-', '⇒': '=>', [String.fromCodePoint(0x2194)]: '<->', '≤': '<=', '≥': '>=', '≠': '!=', '≈': '~', '−': '-', '‐': '-', '‑': '-', ' ': ' ', ' ': ' ', ' ': ' ', '​': '', '﻿': '', '\t': '    ', '✓': 'x', [String.fromCodePoint(0x2714)]: 'x', '…': '...' };
let pdfWidthCache = null;
function pdfEncode(s) { // → binary string of WinAnsi codes
  let out = '';
  for (const ch of String(s == null ? '' : s)) {
    const c = ch.codePointAt(0);
    if ((c >= 32 && c < 127) || (c >= 160 && c <= 255)) out += ch;
    else if (WIN_ANSI_EXTRA[c]) out += String.fromCharCode(WIN_ANSI_EXTRA[c]);
    else if (ch in PDF_SUBST) out += PDF_SUBST[ch];
    else if (c < 32) out += ' ';
    else {
      const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
      out += base && base !== ch && /^[\x20-\x7e\xa0-\xff]+$/.test(base) ? base : '?';
    }
  }
  return out;
}
function pdfTextWidth(enc, font, size) {
  if (!pdfWidthCache) pdfWidthCache = { R: PDF_WIDTHS.R.split(',').map(Number), B: PDF_WIDTHS.B.split(',').map(Number) };
  const f = PDF_FONTS[font] || PDF_FONTS.R;
  if (!f.w) return enc.length * 0.6 * size;
  const w = pdfWidthCache[f.w]; let sum = 0;
  for (let i = 0; i < enc.length; i++) { const c = enc.charCodeAt(i); sum += c >= 32 ? (w[c - 32] || 556) : 0; }
  return sum * size / 1000;
}
// Inline Markdown → runs [{ t, font, url }] (t still the original characters).
function mdInlineRuns(text, base = 'R') {
  const runs = [];
  const unesc = (s) => s.replace(/\\([|\\`*_[\]])/g, '$1');
  const push = (t, font, url) => { if (t) runs.push({ t: unesc(t), font, url: url || null }); };
  const re = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|(^|[\s(])_(.+?)_(?=$|[\s.,;:)!?])|(https?:\/\/[^\s<>|]+)/g;
  let last = 0; let m;
  while ((m = re.exec(text))) {
    push(text.slice(last, m.index), base);
    if (m[1] != null) push(m[1], 'B');
    else if (m[2] != null) push(m[2], 'C');
    else if (m[3] != null) push(m[3], base, m[4]);
    else if (m[6] != null) { push(m[5], base); push(m[6], base === 'B' ? 'B' : 'I'); }
    else if (m[7] != null) {
      let url = m[7].replace(/[.,;:!?]+$/, '');
      while (url.endsWith(')') && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length) url = url.slice(0, -1).replace(/[.,;:!?]+$/, '');
      push(url, base, url); last = m.index + url.length; re.lastIndex = last; continue;
    }
    last = re.lastIndex;
  }
  push(text.slice(last), base);
  return runs;
}
// Word-wrap runs into lines of at most maxW points: [{ segs: [{ t (encoded), font, url, w }], w }]
function pdfWrap(runs, size, maxW) {
  const lines = []; let line = { segs: [], w: 0 }; let space = null;
  const addSeg = (t, font, url) => {
    const w = pdfTextWidth(t, font, size); const prev = line.segs[line.segs.length - 1];
    if (prev && prev.font === font && prev.url === url) { prev.t += t; prev.w += w; } else line.segs.push({ t, font, url, w });
    line.w += w;
  };
  const breakLine = () => { lines.push(line); line = { segs: [], w: 0 }; space = null; };
  for (const r of runs) {
    for (const piece of pdfEncode(r.t).split(/( +)/)) {
      if (!piece) continue;
      if (piece[0] === ' ') { if (line.segs.length) space = { font: r.font, url: r.url }; continue; }
      const ww = pdfTextWidth(piece, r.font, size);
      const sw = space ? pdfTextWidth(' ', space.font, size) : 0;
      if (line.segs.length && line.w + sw + ww > maxW) breakLine();
      if (space) { addSeg(' ', space.font, space.url === r.url ? r.url : null); space = null; }
      if (ww <= maxW) { addSeg(piece, r.font, r.url); continue; }
      let chunk = ''; // a word longer than the line (long URLs): break anywhere
      for (const ch of piece) {
        if (chunk && line.w + pdfTextWidth(chunk + ch, r.font, size) > maxW) { addSeg(chunk, r.font, r.url); breakLine(); chunk = ''; }
        chunk += ch;
      }
      if (chunk) addSeg(chunk, r.font, r.url);
    }
  }
  if (line.segs.length || !lines.length) lines.push(line);
  return lines;
}
function pdfNum(n) { return String(Math.round(n * 100) / 100); }
function pdfHex(enc) { let h = ''; for (let i = 0; i < enc.length; i++) h += enc.charCodeAt(i).toString(16).padStart(2, '0'); return `<${h}>`; }
function pdfUtf16Hex(s) { let h = 'FEFF'; for (let i = 0; i < s.length; i++) h += s.charCodeAt(i).toString(16).padStart(4, '0'); return `<${h}>`; }
function pdfUrlString(url) { return `(${encodeURI(decodeURIComponentSafe(url)).replace(/[\\()]/g, (c) => `\\${c}`)})`; }
function decodeURIComponentSafe(s) { try { return decodeURI(s); } catch (e) { return s; } }
// Markdown text → PDF file bytes (Uint8Array, A4).
function renderMarkdownPdf(md, { title = '' } = {}) {
  const PW = 595.28; const PH = 841.89; const M = 50; const BOTTOM = 56; const CW = PW - 2 * M;
  const pages = []; let page = null; let y = 0;
  const newPage = () => { page = { ops: [], links: [] }; pages.push(page); y = PH - M; };
  const ensure = (h) => { if (!page || (y - h < BOTTOM && y < PH - M - 1)) { newPage(); return true; } return false; };
  const drawLine = (ln, x, baseline, size, color = '0 g') => {
    let cx = x;
    for (const s of ln.segs) {
      const f = PDF_FONTS[s.font] || PDF_FONTS.R;
      page.ops.push(`${s.url ? '0 0.27 0.6 rg' : color} BT /${f.id} ${pdfNum(size)} Tf ${pdfNum(cx)} ${pdfNum(baseline)} Td ${pdfHex(s.t)} Tj ET`);
      if (s.url && s.t.trim()) page.links.push({ rect: [cx, baseline - size * 0.25, cx + s.w, baseline + size * 0.85], url: s.url });
      cx += s.w;
    }
  };
  const text = (runs, { x = M, size = 10, width = CW - (x - M), color, gapAfter = 0 } = {}) => {
    const lh = size * 1.38;
    for (const ln of pdfWrap(runs, size, width)) { ensure(lh); drawLine(ln, x, y - size, size, color); y -= lh; }
    y -= gapAfter;
  };
  const table = (rows) => {
    const size = 8.5; const pad = 3; const lh = size * 1.3;
    const n = Math.max(...rows.map((r) => r.length));
    const cells = rows.map((r, ri) => Array.from({ length: n }, (_, ci) => mdInlineRuns((r[ci] || '').trim(), ri === 0 ? 'B' : 'R')));
    const nat = Array(n).fill(0); const min = Array(n).fill(0);
    for (const r of cells) r.forEach((runs, ci) => {
      let total = 0;
      for (const run of runs) {
        const enc = pdfEncode(run.t); total += pdfTextWidth(enc, run.font, size);
        for (const word of enc.split(/ +/)) min[ci] = Math.max(min[ci], Math.min(pdfTextWidth(word, run.font, size), CW / n));
      }
      nat[ci] = Math.max(nat[ci], total);
    });
    const avail = CW - 2 * pad * n; const sumN = nat.reduce((a, b) => a + b, 0); const sumM = min.reduce((a, b) => a + b, 0);
    let w;
    if (sumN <= avail) w = nat.map((v) => v + (avail - sumN) / n);
    else if (sumM <= avail) w = nat.map((v, i) => min[i] + (v - min[i]) * (avail - sumM) / Math.max(1, sumN - sumM));
    else w = min.map((v) => v * avail / sumM);
    w = w.map((v) => v + 2 * pad);
    const drawRow = (r, header) => {
      const wrapped = r.map((runs, ci) => pdfWrap(runs, size, w[ci] - 2 * pad));
      const h = Math.max(...wrapped.map((l) => l.length)) * lh + 2 * pad;
      if (ensure(h) && !header && rows.length > 1) drawRow(cells[0], true);
      let x = M;
      wrapped.forEach((lines, ci) => {
        page.ops.push(`${header ? '0.92 g' : '1 g'} ${pdfNum(x)} ${pdfNum(y - h)} ${pdfNum(w[ci])} ${pdfNum(h)} re f 0.65 G 0.4 w ${pdfNum(x)} ${pdfNum(y - h)} ${pdfNum(w[ci])} ${pdfNum(h)} re S`);
        lines.forEach((ln, li) => drawLine(ln, x + pad, y - pad - li * lh - size, size));
        x += w[ci];
      });
      y -= h;
    };
    drawRow(cells[0], true);
    for (const r of cells.slice(1)) drawRow(r, false);
    y -= 4;
  };
  const lines = String(md || '').replace(/\r/g, '').split('\n');
  let listIndent = null; // x of the text of the last list item (for indented continuation lines)
  newPage();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\s+$/, '');
    if (!line.trim()) { y -= 4; continue; }
    let m;
    if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
      const lvl = m[1].length; const size = [17, 13.5, 11.5, 10.5, 10, 10][lvl - 1];
      listIndent = null;
      if (y < PH - M - 1) y -= lvl === 1 ? 6 : 8;
      ensure(size * 1.4 + 30); // keep a heading with the first lines below it
      text(mdInlineRuns(m[2], 'B'), { size, gapAfter: lvl <= 2 ? 3 : 1 });
      if (lvl <= 2) { page.ops.push(`0.7 G ${lvl === 1 ? 0.9 : 0.5} w ${pdfNum(M)} ${pdfNum(y + 1)} m ${pdfNum(PW - M)} ${pdfNum(y + 1)} l S`); y -= 5; }
      continue;
    }
    if (/^\s*\|/.test(line)) {
      const rows = [];
      for (; i < lines.length && /^\s*\|/.test(lines[i]); i++) {
        const cells = lines[i].trim().replace(/^\|/, '').replace(/(^|[^\\])\|$/, '$1').split(/(?<!\\)\|/);
        if (cells.every((c) => /^\s*:?-+:?\s*$/.test(c))) continue;
        rows.push(cells);
      }
      i--; listIndent = null;
      if (rows.length) table(rows);
      continue;
    }
    if ((m = line.match(/^( *)[-*] (.*)$/))) {
      const lvl = Math.floor(m[1].length / 2); const bx = M + 4 + lvl * 14; listIndent = bx + 10;
      const size = 10; ensure(size * 1.38);
      const bullet = pdfEncode(lvl === 0 ? '•' : (lvl === 1 ? '–' : '·'));
      page.ops.push(`0.35 g BT /F1 ${size} Tf ${pdfNum(bx)} ${pdfNum(y - size)} Td ${pdfHex(bullet)} Tj ET`);
      text(mdInlineRuns(m[2].trim()), { x: listIndent, size });
      continue;
    }
    if (/^ {2,}\S/.test(line) && listIndent != null) { text(mdInlineRuns(line.trim()), { x: listIndent }); continue; }
    listIndent = null;
    text(mdInlineRuns(line.trim()));
  }
  // footer: title and page numbers
  const foot = pdfEncode(title).slice(0, 90);
  pages.forEach((p, idx) => {
    const num = pdfEncode(`Page ${idx + 1} / ${pages.length}`);
    p.ops.push(`0.45 g BT /F1 8 Tf ${pdfNum(M)} 30 Td ${pdfHex(foot)} Tj ET BT /F1 8 Tf ${pdfNum(PW - M - pdfTextWidth(num, 'R', 8))} 30 Td ${pdfHex(num)} Tj ET`);
  });
  // assemble the file
  const objs = [null, null];
  const add = (s) => { objs.push(s); return objs.length; };
  const fontIds = Object.values(PDF_FONTS).map((f) => [f.id, add(`<< /Type /Font /Subtype /Type1 /BaseFont /${f.name} /Encoding /WinAnsiEncoding >>`)]);
  const fontRes = `<< ${fontIds.map(([id, o]) => `/${id} ${o} 0 R`).join(' ')} >>`;
  const kids = [];
  for (const p of pages) {
    const stream = p.ops.join('\n');
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    const annots = p.links.map((l) => add(`<< /Type /Annot /Subtype /Link /Rect [${l.rect.map(pdfNum).join(' ')}] /Border [0 0 0] /A << /S /URI /URI ${pdfUrlString(l.url)} >> >>`));
    kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /Font ${fontRes} >> /Contents ${content} 0 R${annots.length ? ` /Annots [${annots.map((a) => `${a} 0 R`).join(' ')}]` : ''} >>`));
  }
  objs[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const info = add(`<< /Title ${pdfUtf16Hex(title)} /Producer (boku-sync ${VERSION}) >>`);
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'; const offsets = [];
  objs.forEach((o, idx) => { offsets.push(out.length); out += `${idx + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
  return bytes;
}
function renderChanges(report) {
  const L = [];
  const sum = (k) => report.semesters.reduce((a, c) => a + (c[k] ? c[k].length : 0), 0);
  const total = sum('new') + sum('updated') + sum('restored');
  const dates = sum('newEvents') + sum('changedEvents') + sum('removedEvents');
  const errs = report.errors.length + sum('errors');
  L.push(`## ${fmtDate(new Date(report.started))} — ${total} change(s)${dates ? `, ${dates} date change(s)` : ''}${errs ? `, ${errs} error(s)` : ''}${report.dryRun ? ' (dry run, nothing written)' : ''}`);
  L.push('');
  for (const c of report.semesters) {
    if (!c.new.length && !c.updated.length && !c.restored.length && !c.errors.length && !(c.newEvents || []).length && !(c.changedEvents || []).length && !(c.removedEvents || []).length) continue;
    L.push(`### ${c.name}`);
    const note = (f) => `${f.size ? ` (${fmtBytes(f.size)})` : ''}${f.note ? ` – ${f.note}` : ''}`;
    for (const f of c.new) L.push(`- NEW      ${f.path}${note(f)}`);
    for (const f of c.updated) L.push(`- UPDATED  ${f.path}${note(f)}`);
    for (const f of c.restored) L.push(`- RESTORED ${f.path}${note(f)}`);
    for (const e of c.newEvents || []) L.push(`- DATE     ${eventLine(e)}`);
    for (const e of c.changedEvents || []) L.push(`- CHANGED  ${eventLine(e)}${e.was ? ` (was: ${e.was})` : ''}`);
    for (const e of c.removedEvents || []) L.push(`- REMOVED  ${eventLine(e)}`);
    for (const e of c.errors) L.push(`- ERROR    ${e}`);
    L.push('');
  }
  for (const e of report.errors) L.push(`- ERROR    ${e}`);
  if (!total && !dates && !errs) { L.push('No changes.'); L.push(''); }
  return L.join('\n');
}

/* ------------------------------------------------------------------ sync engine */
function emptyManifest() { return { version: 1, layout: L.LAYOUT, semesters: {}, runs: [] }; }
function semesterManifest(manifest, semester) {
  const m = manifest.semesters[semester.id] || (manifest.semesters[semester.id] = { courses: {} });
  m.courses = m.courses || {};
  m.name = semester.name; m.key = semester.key; m.folder = sanitizeName(semester.name, 30);
  return m;
}
// Looks at a download response: { html } when the server sent a page, else { size, ct, filename }.
async function classifyResponse(res, maxBytes) {
  if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
  const ct = String((res.headers || {})['content-type'] || '').toLowerCase();
  const size = dataSize(res.data);
  const head = (ct.includes('text/html') || ct.includes('text/plain') || !ct || (size != null && size < 200000)) ? await peekText(res.data, 4000) : '';
  if (/<!doctype html|<html[\s>]|<head[\s>]|<body[\s>]/i.test(head)) return { html: await peekText(res.data, 2 * 1024 * 1024), ct };
  if (size != null && size < 16) throw new Error(`empty response (${size} bytes)`);
  if (maxBytes && size != null && size > maxBytes) throw new Error(`file larger than ${fmtBytes(maxBytes)}`);
  return { size, ct, filename: contentDispositionName(res.headers) };
}
function fileNameFor(doc, r, fallbackIndex) {
  let name = r.filename || '';
  if (!name) { name = sanitizeName(doc.name || 'Unterlagen', 80); const ext = MIME_EXT[(r.ct || '').split(';')[0].trim()] || ''; if (ext) name = `${name}.${ext}`; }
  name = sanitizeFileName(name);
  if (!splitExt(name).ext) { const ext = MIME_EXT[(r.ct || '').split(';')[0].trim()]; if (ext) name = `${name}.${ext}`; }
  if (fallbackIndex != null && fallbackIndex > 0) { const { stem, ext } = splitExt(name); name = ext ? `${stem} (${fallbackIndex + 1}).${ext}` : `${stem} (${fallbackIndex + 1})`; }
  return name;
}
// Downloads one "LV-Unterlagen" entry. The link usually returns the file itself; when it returns a page
// listing several files, every file link of that page is fetched. Returns [{ path, name, size, ct }].
async function downloadDocument(ctx, model, doc, onProgress) {
  const { api, config } = ctx;
  const maxBytes = config.maxFileMB ? config.maxFileMB * 1024 * 1024 : 0;
  const folder = joinPath(model.folder, 'Unterlagen');
  const res = await withRetry(() => api.getBinary(doc.downloadUrl, { maxBytes, onProgress, referer: api.courseUrl(model.id) }));
  const r = await classifyResponse(res, maxBytes);
  const files = [];
  if (!r.html) {
    const path = joinPath(folder, fileNameFor(doc, r));
    await ctx.sink.writeBinary(path, res.data);
    files.push({ path, name: r.filename || doc.name, size: r.size, ct: r.ct });
    return files;
  }
  if (LOGIN_PAGE_MARKERS.test(r.html)) throw new SessionExpiredError('the server sent the login page instead of the document');
  const page = ctx.env.parseHTML(r.html);
  const items = parseDocumentListPage(page, doc.downloadUrl).filter((it) => it.url !== doc.downloadUrl).slice(0, 50);
  if (!items.length) {
    const err = new Error('server returned a page without file links instead of the document');
    err.html = r.html; throw err;
  }
  const used = new Set();
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const r2res = await withRetry(() => api.getBinary(it.url, { maxBytes, onProgress, referer: doc.downloadUrl }));
    const r2 = await classifyResponse(r2res, maxBytes);
    if (r2.html) { ctx.log('debug', `${model.title}: ${it.url} is a page, skipped`); continue; }
    const base = r2.filename || (looksLikeFileUrl(it.url) ? fileNameFromUrl(it.url) : `${sanitizeName(it.name, 80)}${MIME_EXT[(r2.ct || '').split(';')[0].trim()] ? `.${MIME_EXT[(r2.ct || '').split(';')[0].trim()]}` : ''}`);
    const path = uniquePath(used, joinPath(folder, sanitizeFileName(base)));
    await ctx.sink.writeBinary(path, r2res.data);
    files.push({ path, name: it.name, size: r2.size, ct: r2.ct, url: it.url });
  }
  if (!files.length) { const err = new Error('the document page linked no downloadable file'); err.html = r.html; throw err; }
  return files;
}

// Which semesters to sync.
function selectSemesters(semesters, config, options = {}) {
  if (options.semesterIds && options.semesterIds.length) return semesters.filter((s) => options.semesterIds.map(Number).includes(s.id));
  const mode = config.semesters || 'current';
  if (mode === 'selected') { const sel = semesters.filter((s) => config.selectedSemesters && config.selectedSemesters[s.id]); if (sel.length) return sel; }
  if (mode === 'all') return semesters.filter((s) => !s.start || s.start <= new Date(Date.now() + 400 * 86400000).toISOString().slice(0, 10));
  const cur = currentSemester(semesters);
  return cur ? [cur] : [];
}
// All registrations of one semester (paged).
async function listRegistrations(api, semesterId, log) {
  const regs = [];
  let skip = 0;
  const top = 50;
  let total = null;
  for (let page = 0; page < 40; page++) {
    const json = await withRetry(() => api.myCourses(semesterId, skip, top));
    const parsed = parseMyCourses(json);
    regs.push(...parsed.registrations);
    total = parsed.total;
    if (parsed.registrations.length < top || regs.length >= (total || 0)) break;
    skip += top;
  }
  if (log && total != null && total !== regs.length) log('debug', `semester ${semesterId}: server reports ${total} registrations, received ${regs.length}`);
  return regs;
}
// Loads detail, groups and exam offers of a course and builds the model.
async function loadCourse(ctx, registration, semester) {
  const { api, config } = ctx;
  const id = registration.course.id;
  const detailJson = await withRetry(() => api.courseDetail(id));
  const detail = parseCourseDetail(detailJson, api);
  let groups = [];
  try {
    const first = await withRetry(() => api.courseGroupsFirst(id));
    let rest = null;
    const firstParsed = parseCourseGroups([first], api);
    if (first && first.totalCount != null && Number(first.totalCount) > firstParsed.length) { try { rest = await withRetry(() => api.courseGroupsRemaining(id)); } catch (e) { ctx.log('debug', `${registration.course.title}: remaining groups not readable (${e.message})`); } }
    groups = parseCourseGroups([first, rest].filter(Boolean), api);
  } catch (e) { if (e instanceof SessionExpiredError) throw e; ctx.log('debug', `${registration.course.title}: groups not readable (${e.message})`); }
  let offers = [];
  let offersError = null;
  if (config.dates !== false && config.datesIncludeExams !== false && !(registration.hasExamDates === false && !ctx.forceExamOffers)) {
    try { offers = parseExamOffers(await withRetry(() => api.examOffers(id)), id); }
    catch (e) { if (e instanceof SessionExpiredError && !ctx.allowAnonymous) throw e; offersError = e.message; ctx.log(e instanceof SessionExpiredError ? 'debug' : 'warn', `${registration.course.title}: exam dates not readable (${e.message})`); }
  }
  const model = buildCourseModel({ registration, detail, groups, offers, api, semester, config });
  if (offersError) model.examOffersUnavailable = offersError;
  return model;
}
// One course: write index, download documents, diff dates.
async function syncCourse(ctx, semester, sm, registration, cr) {
  const { config } = ctx;
  const model = await loadCourse(ctx, registration, semester);
  const cm = sm.courses[model.id] || (sm.courses[model.id] = { firstSeen: nowIso(), documents: {}, events: {} });
  cm.documents = cm.documents || {}; cm.events = cm.events || {};
  if (model.number) {
    // the folder this course shares with Moodle and Bokuwiese; once named it stays (e.g. renamed title)
    model.courseFolder = L.courseFolder(ctx.courses, { semester: model.semesterFolder, number: model.number, title: model.title, titleIsOfficial: true }, model.courseFolder);
    model.folder = joinPath(model.courseFolder, L.SITE_DIR.bokuonline);
  } else if (cm.folder && cm.folder !== model.folder && cm.folder.startsWith(`${model.semesterFolder}/`)) {
    // a course without number: keep the folder it had before so files are not duplicated
    ctx.log('debug', `${model.title}: keeping folder ${cm.folder}`); model.folder = cm.folder;
    model.courseFolder = cm.folder.endsWith(`/${L.SITE_DIR.bokuonline}`) ? cm.folder.slice(0, -(L.SITE_DIR.bokuonline.length + 1)) : cm.folder;
  }
  Object.assign(cm, { number: model.number, title: model.title, type: model.type, folder: model.folder, group: model.registration ? model.registration.group : null, status: model.registration ? model.registration.statusText : null, lastSeen: nowIso(), url: model.urls.detail });
  // documents
  if (config.downloadDocuments !== false) {
    const seen = new Set();
    for (const doc of model.documents) {
      seen.add(doc.documentId);
      const known = cm.documents[doc.documentId] || (cm.documents[doc.documentId] = { firstSeen: nowIso() });
      Object.assign(known, { name: doc.name, url: doc.downloadUrl, lastSeen: nowIso(), gone: false });
      let need = known.status !== 'done';
      if (!need && ctx.sink.canStat) {
        const files = Array.isArray(known.files) && known.files.length ? known.files : (known.path ? [{ path: known.path }] : []);
        const missing = [];
        for (const f of files) { const st = await ctx.sink.stat(f.path).catch(() => null); if (!st) missing.push(f.path); }
        if (missing.length && (config.redownloadMissing || ctx.restoreMissing)) need = true;
      }
      if (!need) { cr.unchanged++; continue; }
      const action = known.status === 'done' ? 'restored' : (known.status === 'error' ? 'new' : 'new');
      if (ctx.dryRun) { cr[action === 'restored' ? 'restored' : 'new'].push({ path: joinPath(model.folder, 'Unterlagen', sanitizeName(doc.name)), planned: true, note: 'course documents' }); continue; }
      ctx.progress({ phase: 'download', semester: semester.name, detail: `${model.title}: ${doc.name}` });
      try {
        const files = await downloadDocument(ctx, model, doc, (loaded, total) => ctx.progress({ phase: 'download', semester: semester.name, detail: `${model.title}: ${doc.name} ${fmtBytes(loaded)}${total ? ' / ' + fmtBytes(total) : ''}` }));
        known.status = 'done'; known.downloadedAt = nowIso(); known.files = files.map((f) => ({ path: f.path, name: f.name, size: f.size })); known.path = files[0].path; known.size = files.reduce((a, f) => a + (f.size || 0), 0); delete known.error;
        for (const f of files) { cr[action].push({ path: f.path, size: f.size, note: `course documents: ${doc.name}` }); ctx.log('info', `${action.toUpperCase()}  ${f.path}`); }
      } catch (e) {
        if (e instanceof SessionExpiredError) throw e;
        known.status = 'error'; known.error = e.message;
        cr.errors.push(`${model.folder}/Unterlagen (${doc.name}): ${e.message}`);
        ctx.log('warn', `FAILED ${model.title} – ${doc.name}: ${e.message}`);
      }
    }
    for (const [id, d] of Object.entries(cm.documents)) if (!seen.has(id) && !d.gone) { d.gone = true; d.goneAt = nowIso(); }
  }
  // dates
  if (config.dates !== false) {
    const events = buildEvents(model, config);
    const seen = new Set();
    for (const e of events) {
      seen.add(e.uid);
      const known = cm.events[e.uid];
      const sig = eventSignature(e);
      if (!known) { cm.events[e.uid] = { firstSeen: nowIso(), lastSeen: nowIso(), sig, event: e }; cr.newEvents.push(e); }
      else {
        if (known.removed) { delete known.removed; delete known.removedAt; }
        if (known.sig !== sig) { cr.changedEvents.push({ ...e, was: known.event ? `${fmtIsoWall(known.event.start)}${known.event.location && known.event.location !== e.location ? ` · ${known.event.location}` : ''}${known.event.statusText && known.event.statusText !== e.statusText ? ` · ${known.event.statusText}` : ''}` : '' }); }
        Object.assign(known, { lastSeen: nowIso(), sig, event: e });
      }
    }
    for (const [uid, k] of Object.entries(cm.events)) {
      if (seen.has(uid) || k.removed) continue;
      k.removed = true; k.removedAt = nowIso();
      if (k.event) cr.removedEvents.push({ ...k.event, removed: true, removedAt: k.removedAt });
    }
    // forget removed events after 60 days
    for (const [uid, k] of Object.entries(cm.events)) if (k.removed && k.removedAt && Date.parse(k.removedAt) < Date.now() - 60 * 86400000) delete cm.events[uid];
  }
  // course index
  if (config.courseInfo !== false) {
    const md = renderCourseIndex(model, { docs: cm.documents });
    const hash = hashString(md.replace(/^Synced: .*$/m, ''));
    const path = joinPath(model.folder, '_INDEX.md');
    const exists = ctx.sink.canStat ? await ctx.sink.stat(path).catch(() => null) : (cm.indexHash ? { size: 1 } : null);
    const wroteMd = cm.indexHash !== hash || !exists;
    if (wroteMd) {
      if (!ctx.dryRun) await ctx.sink.writeText(path, md);
      const rec = { path, text: true, planned: ctx.dryRun, note: 'course information' };
      if (!cm.indexHash) cr.new.push(rec); else if (exists) cr.updated.push(rec); else cr.restored.push(rec);
      if (!ctx.dryRun) { cm.indexHash = hash; cm.indexWrittenAt = nowIso(); }
      ctx.log('info', `${!cm.indexHash || !exists ? 'NEW' : 'UPDATED'}  ${path}`);
    } else cr.unchanged++;
    // the same content as PDF – rewritten together with _INDEX.md, or alone when it is missing
    if (config.coursePdf !== false) {
      const pdfPath = joinPath(model.folder, COURSE_PDF_NAME);
      const pdfExists = ctx.sink.canStat ? await ctx.sink.stat(pdfPath).catch(() => null) : (cm.pdfHash ? { size: 1 } : null);
      if (cm.pdfHash !== hash || !pdfExists) {
        if (!ctx.dryRun) {
          const bytes = renderMarkdownPdf(md, { title: `${model.number ? `${model.number} ` : ''}${model.title}` });
          await ctx.sink.writeBinary(pdfPath, typeof Blob === 'function' ? new Blob([bytes], { type: 'application/pdf' }) : bytes.buffer);
        }
        if (!wroteMd) { // written together with _INDEX.md it rides along with that entry; alone it gets its own
          const rec = { path: pdfPath, planned: ctx.dryRun, note: 'course information (PDF)' };
          if (!cm.pdfHash) cr.new.push(rec); else if (pdfExists) cr.updated.push(rec); else cr.restored.push(rec);
        }
        if (!ctx.dryRun) cm.pdfHash = hash;
        ctx.log('info', `${pdfExists ? 'UPDATED' : 'NEW'}  ${pdfPath}`);
      }
    }
  }
  cr.courses++;
  return model;
}
// Events of every course in the manifest (live and recently removed).
function collectManifestEvents(manifest) {
  const out = [];
  for (const sm of Object.values(manifest.semesters || {})) for (const cm of Object.values(sm.courses || {})) for (const k of Object.values(cm.events || {})) {
    if (!k.event) continue;
    out.push({ ...k.event, firstSeen: k.firstSeen, lastSeen: k.lastSeen, removed: !!k.removed, removedAt: k.removedAt || null });
  }
  return out;
}
async function syncSemester(ctx, semester, report, options) {
  const { api, config, manifest } = ctx;
  const cr = { id: semester.id, key: semester.key, name: semester.name, folder: sanitizeName(semester.name, 30), courses: 0, new: [], updated: [], restored: [], unchanged: 0, errors: [], notes: [], newEvents: [], changedEvents: [], removedEvents: [] };
  report.semesters.push(cr);
  ctx.progress({ phase: 'list', semester: semester.name });
  const sm = semesterManifest(manifest, semester);
  let regs;
  if (options.courseIds && options.courseIds.length && options.anonymous) {
    regs = [];
    for (const id of options.courseIds) {
      const detail = parseCourseDetail(await withRetry(() => api.courseDetail(id)), api);
      if (detail) regs.push({ course: detail.course, group: null, statusKey: null, statusText: '', registrationEnd: null, deregistrationEnd: null, allocationDate: null, study: null, partialAssessments: null, examOfferUrl: null, hasExamDates: null });
    }
  } else {
    regs = await listRegistrations(api, semester.id, ctx.log);
    if (options.courseIds && options.courseIds.length) {
      const wanted = options.courseIds.map(Number);
      regs = regs.filter((r) => wanted.includes(r.course.id));
      for (const id of wanted) if (!regs.some((r) => r.course.id === id)) { // not registered (any more): read-only, like the anonymous mode
        const detail = parseCourseDetail(await withRetry(() => api.courseDetail(id)), api);
        if (detail && detail.course.semester && Number(detail.course.semester.id) === Number(semester.id)) { regs.push({ course: detail.course, group: null, statusKey: null, statusText: '', registrationEnd: null, deregistrationEnd: null, allocationDate: null, study: null, partialAssessments: null, examOfferUrl: null, hasExamDates: null }); cr.notes.push(`${detail.course.number || ''} ${detail.course.title}: not in "Meine Lehrveranstaltungen", read as a course without registration`); }
      }
    }
  }
  regs = regs.filter((r) => !(config.skipCourses && config.skipCourses[r.course.id]));
  if (ctx.limit) regs = regs.slice(0, ctx.limit);
  cr.registrations = regs.length;
  ctx.log('info', `${semester.name}: ${regs.length} registration(s)`);
  const models = [];
  const seenCourses = new Set();
  const jobs = regs.map((reg) => async () => {
    if (ctx.shouldAbort()) return null;
    ctx.progress({ phase: 'course', semester: semester.name, detail: reg.course.title });
    seenCourses.add(String(reg.course.id));
    const model = await syncCourse(ctx, semester, sm, reg, cr);
    models.push(model);
    return model;
  });
  const results = await runPool(jobs, config.concurrency || 2, ctx.shouldAbort);
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (r && r.error) { if (r.error instanceof SessionExpiredError || r.error.message === 'aborted') throw r.error; cr.errors.push(`${regs[i].course.title}: ${r.error.message}`); ctx.log('warn', `${regs[i].course.title}: ${r.error.message}`); }
  }
  if (ctx.shouldAbort()) throw new Error('aborted');
  // courses that are no longer in the list (deregistered) are kept but marked
  if (!options.courseIds) for (const [id, cm] of Object.entries(sm.courses)) if (!seenCourses.has(id) && !cm.gone) { cm.gone = true; cm.goneAt = nowIso(); cr.notes.push(`${cm.number || ''} ${cm.title || id}: no longer in the list (deregistered?)`); }
  if (!ctx.dryRun && models.length && !options.courseIds) {
    try { await ctx.sink.writeText(joinPath(cr.folder, '_INDEX.md'), renderSemesterIndex(semester, models, { url: api.myCoursesUrl(semester.id) })); }
    catch (e) { cr.errors.push(`index: ${e.message}`); }
  }
  sm.lastSync = nowIso();
  return cr;
}
// Entry point. options: { log, progress, shouldAbort, dryRun, semesterIds, courseIds, anonymous, restoreMissing, limit }
async function syncAll(env, config, options = {}) {
  const log = options.log || ((lvl, msg) => console.log(`[boku-sync:bokuonline:${lvl}] ${msg}`));
  const stored = await env.storage.get('manifest', null);
  const manifest = Object.assign(emptyManifest(), stored && stored.layout === L.LAYOUT ? stored : {}); // state of another folder layout is not continued
  manifest.semesters = manifest.semesters || {}; manifest.runs = manifest.runs || [];
  const api = makeApi({ ...env, log }, config);
  const courseFolders = await L.loadCourses(env);
  const ctx = { env, config, api, manifest, courses: courseFolders, sink: env.sink, log, dryRun: !!options.dryRun, allowAnonymous: !!options.anonymous, restoreMissing: !!options.restoreMissing, limit: options.limit || 0,
    progress: options.progress || (() => {}), shouldAbort: options.shouldAbort || (() => false) };
  const report = { started: nowIso(), finished: null, semesters: [], errors: [], dryRun: !!options.dryRun };
  const saveManifest = () => (ctx.dryRun ? Promise.resolve() : env.storage.set('manifest', manifest));
  try {
    const semesters = parseSemesters(await withRetry(() => api.semestersStudent()));
    report.semesterList = semesters;
    if (!semesters.length) throw new Error('no semesters received from BOKUonline');
    let selected;
    if (options.courseIds && options.courseIds.length && !(options.semesterIds && options.semesterIds.length)) {
      // a single course may belong to another semester than the configured one: take the semester from its detail
      const ids = new Set();
      for (const id of options.courseIds) { try { const d = parseCourseDetail(await withRetry(() => api.courseDetail(id)), api); if (d && d.course.semester && d.course.semester.id != null) ids.add(Number(d.course.semester.id)); } catch (e) { log('warn', `course ${id}: ${e.message}`); } }
      selected = ids.size ? semesters.filter((x) => ids.has(x.id)) : selectSemesters(semesters, config, options);
    } else selected = selectSemesters(semesters, config, options);
    if (!selected.length) throw new Error('no semester selected');
    log('info', `Syncing ${selected.map((s) => s.name).join(', ')} → ${env.sink && env.sink.describe ? env.sink.describe() : (env.sink ? env.sink.kind : 'nowhere')}${ctx.dryRun ? ' (dry run)' : ''}`);
    let emptyStreak = 0; let seenAny = false;
    for (const semester of selected) {
      if (ctx.shouldAbort()) break;
      try {
        const cr = await syncSemester(ctx, semester, report, options);
        if (cr.registrations) { seenAny = true; emptyStreak = 0; } else emptyStreak++;
        if ((config.semesters || 'current') === 'all' && !options.semesterIds && seenAny && emptyStreak >= 3) { log('info', 'three semesters without registrations – stopping'); break; }
      } catch (e) {
        if (e instanceof SessionExpiredError || e.message === 'aborted') throw e;
        report.errors.push(`${semester.name}: ${e.message}`);
        log('error', `${semester.name}: ${e.message}`);
      }
      await saveManifest();
    }
  } catch (e) {
    report.errors.push(e.message);
    log('error', e.message);
  }
  report.finished = nowIso();
  if (!ctx.dryRun) {
    try {
      if (config.dates !== false) {
        const events = collectManifestEvents(manifest);
        await env.sink.writeText('_DATES.json', renderDatesJson(events, { root: api.root }));
        await env.sink.writeText('_DATES.ics', renderIcs(events.filter((e) => !e.removed || (e.removedAt && Date.parse(e.removedAt) > Date.now() - 14 * 86400000))));
        await L.writeDeadlines(env.sink, 'bokuonline', renderDeadlines(events));
      }
      await L.saveCourses(env, courseFolders);
      await L.writeChanges(env.sink, 'bokuonline', renderChanges(report));
      await env.sink.writeText(L.statePath('bokuonline'), JSON.stringify({ generated: report.finished, version: VERSION, layout: L.LAYOUT, semesters: manifest.semesters }, null, 1));
    } catch (e) { log('warn', `could not write the summary files: ${e.message}`); }
    manifest.runs = [...manifest.runs.slice(-19), { started: report.started, finished: report.finished,
      changes: report.semesters.reduce((a, c) => a + c.new.length + c.updated.length + c.restored.length, 0),
      dates: report.semesters.reduce((a, c) => a + c.newEvents.length + c.changedEvents.length + c.removedEvents.length, 0),
      errors: report.errors.length + report.semesters.reduce((a, c) => a + c.errors.length, 0) }];
    await saveManifest();
    await env.storage.set('lastReport', { ...report, semesterList: undefined });
  }
  return report;
}

module.exports = { VERSION, DEFAULT_CONFIG, DEFAULT_ROOT, TIMEZONE, DATES_SCHEMA, EVENT_KINDS, REG_STATUS_TEXT, EXAM_STATE_TEXT, SessionExpiredError, NoTokenError, FAKE_SESSION_TOKEN,
  makeApi, coQuery, syncAll, selectSemesters, listRegistrations, loadCourse, buildCourseModel, buildEvents, eventSignature, collectManifestEvents,
  parseSemesters, currentSemester, parseCourseDto, parseMyCourses, parseCourseDetail, parseCourseGroups, parseExamOffers, parseMyCoursesPage, parseCourseDetailPage, parseDocumentListPage,
  renderIcs, renderDatesJson, renderDeadlines, renderCourseIndex, renderSemesterIndex, renderMarkdownPdf, renderChanges, eventLine, courseFolderName,
  parseWall, parseTime, wallToIso, isoToWall, fmtWall, fmtIsoWall, tzOffsetMinutes, lang, coValue, textToMarkdown, sanitizeName, sanitizeFileName, fmtBytes, fmtDate, param, joinPath, hashString, textOf, emptyManifest };
};

/* ====================================================================================== */
/* sites/bokuwiese/core.js                                                                */
/* ====================================================================================== */
__modules['sites/bokuwiese/core.js'] = function (module, exports) {
/*
 * Bokuwiese core
 * ==============
 * What www.bokuwiese.at offers per study programme ("Richtung", one catalog each, key <r>):
 *   katalogliste?r=<r>&ebe=start                       → sections (Bachelor, Wahlfächer, Alte LVs, …)
 *   katalogliste?ebe=section&r=<r>&section=<s>         → every course (LV) with
 *        "PDF ( n )"       = n exam-question entries, rendered on demand into one PDF
 *        "n LERNHILFEN"    = n uploaded files (scripts, summaries, old exams …)
 *        "Neueste: dd.mm.yyyy" = date of the newest exam-question entry
 *   katalogliste?ebe=lernhilfe&r=<r>&lv=<course key>   → list of the uploads (name, date, download form)
 *   katalogliste?ebe=pffile&r=<r>&lvd=<course key>&done=1 → page that POSTs katalog?navi=download (the PDF)
 *   lernkatalog-masterstudien (served as HTTP 404!)    → chooser with the master catalogs
 *   Downloads need a logged-in session; the lists are public. Every download arrives with the web page
 *   appended after the file bytes (site bug); splitFileAndPage() cuts it off.
 *
 * Environment-independent (discovery, parsing, planning, downloading, index and change-log writing); the
 * browser part (ui.js) drives it through an `env` object.
 */

const U = __require('util.js');
const L = __require('layout.js');
const { pad2, nowIso, fmtDate, fmtBytes, hashString, splitExt, extOf, fileNameFromUrl, joinPath, uniquePath, runPool, absUrl, contentDispositionName, VERSION } = U;

const DEFAULT_ROOT = 'http://www.bokuwiese.at';

const DEFAULT_CONFIG = {
  catalogs: {},                    // catalog key -> { enabled: bool, folder: string|null, courses: { '<section>/<course key>': true } }
  skipOldSections: false,          // skip sections called "Alte LVs"
  downloadPdf: true,               // the generated exam-question PDF per course
  downloadStudyAids: true,         // the uploaded files per course
  studyAidNaming: 'date',          // 'date' => "2026-01-31 Name.docx" | 'plain' => "Name.docx"
  pdfName: 'Prüfungsfragen',       // file name (without extension) of the exam-question PDF
  sink: 'auto',                    // 'auto' | 'fsa' | 'receiver' | 'gmdownload'
  maxFileMB: 50,
  concurrency: 2,
  quickCheck: true,                // skip a course's upload list when its count did not change
  redownloadMissing: false,        // re-download files that were synced before but are missing locally
  forums: 'none',                  // 'none' | 'selected'
  forumIds: {},                    // top-level forum id -> enabled
  forumMaxTopics: 20,              // newest topics per sub-forum
  forumIgnore: 'Offtopic',         // comma-separated sub-forum names to skip
  autoSync: false,
  autoSyncHours: 24,
};

const FILE_EXTENSIONS = ['pdf', 'ppt', 'pptx', 'pps', 'ppsx', 'odp', 'doc', 'docx', 'odt', 'rtf', 'xls', 'xlsx', 'ods', 'csv',
  'txt', 'md', 'zip', 'rar', '7z', 'gz', 'tgz', 'tar', 'epub', 'xml', 'json', 'png', 'jpg', 'jpeg', 'gif'];
const MIME_EXT = {
  'application/pdf': 'pdf', 'application/vnd.ms-powerpoint': 'ppt', 'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/msword': 'doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.oasis.opendocument.text': 'odt', 'application/vnd.oasis.opendocument.presentation': 'odp',
  'application/vnd.oasis.opendocument.spreadsheet': 'ods', 'application/zip': 'zip', 'application/x-zip-compressed': 'zip',
  'application/rtf': 'rtf', 'text/plain': 'txt', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif',
};
const GERMAN_MONTHS = { januar: 1, jänner: 1, februar: 2, märz: 3, maerz: 3, april: 4, mai: 5, juni: 6, juli: 7, august: 8, september: 9, oktober: 10, november: 11, dezember: 12 };

/* ----------------------------------------------------------------------------- utils */

// Some uploads were stored with UTF-8 bytes read as Latin-1 ("PruÌ\u0088fung"); undo that when it decodes cleanly.
function repairMojibake(s) {
  const str = String(s || '');
  if (!/[\u0080-\u00ff]/.test(str) || /[^\u0000-\u00ff]/.test(str) || typeof TextDecoder === 'undefined') return str;
  try {
    const fixed = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(str, (c) => c.charCodeAt(0)));
    return fixed && !/\ufffd/.test(fixed) ? fixed : str;
  } catch (e) { return str; }
}
function sanitizeName(name, maxLen = 110) {
  let s = repairMojibake(name).normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (s.length > maxLen) {
    s = s.slice(0, maxLen);
    const cut = s.lastIndexOf(' ');
    if (cut > maxLen - 30) s = s.slice(0, cut);
    s = s.replace(/[\s.,;:\-–—(\[]+$/g, '').trim();
  }
  return s || 'untitled';
}
function sanitizeFileName(name, maxLen = 140) {
  const { stem, ext } = splitExt(name);
  const cleanStem = sanitizeName(stem, maxLen - ext.length - 1);
  return ext ? `${cleanStem}.${ext}` : cleanStem;
}
function param(url, name) {
  // The site writes its links as "katalogliste&ebe=section&r=<r>&section=<s>" (ampersands in the path) as
  // well as "katalogliste?ebe=lernhilfedl&r=<r>&d=…"; both are accepted here.
  const m = new RegExp(`[?&]${name}=([^&#]*)`).exec(String(url || '').replace(/&amp;/g, '&'));
  return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : null;
}
function looksLikeFileUrl(url) { const ext = extOf(url); return !!ext && FILE_EXTENSIONS.includes(ext); }
function textOf(el) {
  if (!el) return '';
  const clone = el.cloneNode(true);
  clone.querySelectorAll('script, style').forEach((n) => n.remove());
  return clone.textContent.replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
}
function ownText(el) { // text of the element's own text nodes only
  if (!el) return '';
  return [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join(' ').replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
}
// "31.01.2026" -> "2026-01-31"; returns null when it is not a date
function isoFromDotDate(s) {
  const m = /(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})/.exec(s || '');
  return m ? `${m[3]}-${pad2(m[2])}-${pad2(m[1])}` : null;
}
// "31.01.2026 - 12:00" or "31. Januar 2026 - 12:00" -> "2026-01-31 12:00"
function parseSiteDateTime(s) {
  const str = String(s || '').replace(/ /g, ' ').trim();
  let m = /(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})(?:\s*-\s*(\d{1,2}):(\d{2}))?/.exec(str);
  if (m) return `${m[3]}-${pad2(m[2])}-${pad2(m[1])}${m[4] ? ` ${pad2(m[4])}:${m[5]}` : ''}`;
  m = /(\d{1,2})\.\s*([A-Za-zäöüÄÖÜ]+)\s+(\d{4})(?:\s*-\s*(\d{1,2}):(\d{2}))?/.exec(str);
  if (m && GERMAN_MONTHS[m[2].toLowerCase()]) return `${m[3]}-${pad2(GERMAN_MONTHS[m[2].toLowerCase()])}-${pad2(m[1])}${m[4] ? ` ${pad2(m[4])}:${m[5]}` : ''}`;
  return null;
}

/* -------------------------------------------------------------------- html -> markdown */
function htmlToMarkdown(root, baseUrl) {
  if (!root) return '';
  const lines = [];
  let cur = '';
  const flush = () => { const t = cur.replace(/[ \t]+/g, ' ').trim(); if (t) lines.push(t); cur = ''; };
  const abs = (href) => { try { return new URL(href, baseUrl).href; } catch (e) { return href; } };
  const walk = (node, ctx) => {
    if (node.nodeType === 3) { cur += node.nodeValue.replace(/ /g, ' ').replace(/\s+/g, ' '); return; }
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toLowerCase();
    const cls = node.getAttribute('class') || '';
    if (['script', 'style', 'noscript', 'button', 'svg', 'input', 'select', 'textarea', 'nav', 'form', 'iframe'].includes(tag)) return;
    if (/\b(hidden|element-invisible)\b/.test(cls)) return;
    if (node.getAttribute('aria-hidden') === 'true' || node.hidden) return;
    switch (tag) {
      case 'br': cur += '\n'; return;
      case 'hr': flush(); lines.push('---'); return;
      case 'img': {
        const alt = node.getAttribute('alt') || '';
        const src = node.getAttribute('src') || '';
        if (src && !src.startsWith('data:') && !/\/pictures\/picture-|\/misc\/|\/themes\//.test(src)) cur += ` ![${alt}](${abs(src)}) `;
        return;
      }
      case 'a': {
        const href = node.getAttribute('href');
        const before = cur; cur = '';
        for (const c of node.childNodes) walk(c, ctx);
        const text = cur.trim(); cur = before;
        if (href && !href.startsWith('#') && !href.startsWith('javascript:')) cur += text ? ` [${text}](${abs(href)}) ` : ` <${abs(href)}> `;
        else cur += text;
        return;
      }
      case 'strong': case 'b': { const b = cur; cur = ''; for (const c of node.childNodes) walk(c, ctx); const t = cur.trim(); cur = b + (t ? ` **${t}** ` : ''); return; }
      case 'em': case 'i': { const b = cur; cur = ''; for (const c of node.childNodes) walk(c, ctx); const t = cur.trim(); cur = b + (t ? ` *${t}* ` : ''); return; }
      case 'code': { if (ctx.pre) break; const b = cur; cur = ''; for (const c of node.childNodes) walk(c, ctx); const t = cur.trim(); cur = b + (t ? ` \`${t}\` ` : ''); return; }
      case 'pre': { flush(); lines.push('```'); lines.push(node.textContent.replace(/\s+$/, '')); lines.push('```'); return; }
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
        flush(); const b = cur; cur = ''; for (const c of node.childNodes) walk(c, ctx); const t = cur.trim(); cur = b;
        if (t) lines.push(`${'#'.repeat(Math.min(6, Number(tag[1]) + (ctx.headingOffset || 0)))} ${t}`); return;
      }
      case 'ul': case 'ol': {
        flush(); let i = 0;
        for (const li of node.children) {
          if (li.tagName.toLowerCase() !== 'li') { walk(li, ctx); continue; }
          i++; const b = cur; cur = '';
          const sub = [];
          for (const c of li.childNodes) {
            if (c.nodeType === 1 && /^(ul|ol)$/i.test(c.tagName)) { sub.push(c); continue; }
            walk(c, ctx);
          }
          const t = cur.replace(/[ \t]+/g, ' ').trim(); cur = b;
          lines.push(`${'  '.repeat(ctx.depth || 0)}${tag === 'ol' ? `${i}.` : '-'} ${t}`);
          for (const s of sub) walk(s, { ...ctx, depth: (ctx.depth || 0) + 1 });
        }
        return;
      }
      case 'table': {
        flush();
        const rows = [...node.querySelectorAll('tr')];
        rows.forEach((tr, ri) => {
          const cells = [...tr.children].map((td) => { const b = cur; cur = ''; for (const c of td.childNodes) walk(c, ctx); const t = cur.replace(/\s+/g, ' ').trim(); cur = b; return t.replace(/\|/g, '\\|'); });
          lines.push(`| ${cells.join(' | ')} |`);
          if (ri === 0) lines.push(`| ${cells.map(() => '---').join(' | ')} |`);
        });
        return;
      }
      case 'blockquote': { flush(); const b = lines.length; for (const c of node.childNodes) walk(c, ctx); flush(); for (let i = b; i < lines.length; i++) lines[i] = `> ${lines[i]}`; return; }
      case 'p': case 'div': case 'section': case 'article': case 'li': case 'tr': case 'header': case 'footer': case 'dd': case 'dt': case 'figure': case 'figcaption': case 'details': case 'summary':
        flush(); for (const c of node.childNodes) walk(c, ctx); flush(); return;
      default: break;
    }
    for (const c of node.childNodes) walk(c, ctx);
  };
  walk(root, {});
  flush();
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trim();
}

/* ------------------------------------------------------------------ site access */
class SessionExpiredError extends Error { constructor(what) { super(`Not logged in on Bokuwiese${what ? ` (${what})` : ''} – log in again and restart the sync.`); this.name = 'SessionExpiredError'; } }
const withRetry = U.withRetry;

const LOGIN_MARKERS = /id="user-login"|name="user_login"|Bitte logge dich ein|user\/login\?destination=/;

function makeSite(env, config) {
  const root = (env.wwwroot || DEFAULT_ROOT).replace(/\/+$/, '');
  const url = (path) => (/^https?:\/\//i.test(path) ? path : `${root}/${String(path).replace(/^\/+/, '')}`);
  const isOwnUrl = (u) => /^https?:\/\/(www\.)?bokuwiese\.at(\/|$)/i.test(String(u));
  const checkSession = (res, requireLogin) => {
    if (!res) return;
    if (res.url && /\/user\/login(\?|$)/.test(res.url)) throw new SessionExpiredError('redirected to the login page');
    if (requireLogin && typeof res.text === 'string' && !/name="?userlogout"?/.test(res.text) && LOGIN_MARKERS.test(res.text)) throw new SessionExpiredError();
  };
  async function getText(path, opts = {}) {
    const res = await env.fetchText(url(path), opts);
    if (!opts.external) checkSession(res, opts.requireLogin);
    return res;
  }
  async function getDoc(path, opts = {}) {
    const res = await getText(path, opts);
    if (res.status >= 400) throw new Error(`HTTP ${res.status} for ${path}`);
    return { doc: env.parseHTML(res.text), res };
  }
  async function postDoc(path, fields, opts = {}) {
    const body = new URLSearchParams(fields || {}).toString();
    const res = await env.fetchText(url(path), { ...opts, method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    checkSession(res, opts.requireLogin);
    if (res.status >= 400) throw new Error(`HTTP ${res.status} for ${path}`);
    return { doc: env.parseHTML(res.text), res };
  }
  async function postBinary(path, fields, opts = {}) {
    const body = new URLSearchParams(fields || {}).toString();
    const res = await env.fetchBinary(url(path), { ...opts, method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    if (res.url && /\/user\/login(\?|$)/.test(res.url)) throw new SessionExpiredError('redirected to the login page');
    return res;
  }
  async function getBinary(path, opts = {}) {
    const res = await env.fetchBinary(url(path), { ...opts, method: 'GET' });
    if (res.url && /\/user\/login(\?|$)/.test(res.url)) throw new SessionExpiredError('redirected to the login page');
    return res;
  }
  const startUrl = (r) => url(`katalogliste?r=${encodeURIComponent(r)}&ebe=start`);
  const sectionUrl = (r, s) => url(`katalogliste?ebe=section&r=${encodeURIComponent(r)}&section=${encodeURIComponent(s)}`);
  const studyAidUrl = (r, course) => url(`katalogliste?ebe=lernhilfe&r=${encodeURIComponent(r)}&lv=${encodeURIComponent(course)}`);
  const pdfPageUrl = (r, lvd) => url(`katalogliste?ebe=pffile&r=${encodeURIComponent(r)}&lvd=${encodeURIComponent(lvd)}&done=1`);
  return { root, url, isOwnUrl, getText, getDoc, postDoc, postBinary, getBinary, startUrl, sectionUrl, studyAidUrl, pdfPageUrl, config };
}

/* ------------------------------------------------------------------ page parsing */
// Login state of a page: logged-in pages carry the logout form in the top bar.
function isLoggedInDoc(doc) {
  return !!(doc && doc.querySelector('form[name="userlogout"], form[action$="/logout"]'));
}
function userNameOf(doc) {
  const img = doc && doc.querySelector('img[alt^="Bild von "], img[title^="Bild von "]');
  if (img) return (img.getAttribute('alt') || img.getAttribute('title')).replace(/^Bild von\s*/, '').trim();
  return null;
}
// Left navigation: study programmes (catalogs) and the top-level forums.
function parseNav(doc, baseUrl) {
  const out = { catalogs: [], forums: [], masterUrl: null, loggedIn: isLoggedInDoc(doc), user: userNameOf(doc) };
  const menu = doc.querySelector('.menu-wrapper-left') || doc.querySelector('.navigation-left') || doc.body;
  if (!menu) return out;
  let head = '';
  const seen = new Set();
  for (const el of menu.querySelectorAll('.menu-wrapper-left-headlines, a.link, a')) {
    if (el.classList.contains('menu-wrapper-left-headlines')) { head = textOf(el).toLowerCase(); continue; }
    const href = el.getAttribute('href') || '';
    const u = absUrl(href, baseUrl); if (!u) continue;
    const name = textOf(el);
    if (/katalogliste/.test(href) && param(href, 'r') && /ebe=start/.test(href)) {
      const key = param(href, 'r').toLowerCase();
      if (!seen.has(`k:${key}`)) { seen.add(`k:${key}`); out.catalogs.push({ key, name: name || key.toUpperCase(), url: u }); }
    } else if (/lernkatalog-masterstudien/.test(href)) {
      out.masterUrl = u;
    } else if (/\/forum\/(\d+)/.test(href) && (head === 'foren' || head === '')) {
      const id = Number(/\/forum\/(\d+)/.exec(href)[1]);
      if (!seen.has(`f:${id}`)) { seen.add(`f:${id}`); out.forums.push({ id, name: name || `Forum ${id}`, url: u }); }
    }
  }
  return out;
}
// /lernkatalog-masterstudien -> [{ key, name, url, master: true }]
// The page is delivered with HTTP status 404 ("Die Seite wurde nicht gefunden") but still contains the
// chooser; programmes without a catalog are rendered as <a class="master-section-katalog empty"> without href.
function parseMasterPage(doc, baseUrl) {
  const out = [];
  let links = [...doc.querySelectorAll('a.master-section-katalog[href], .master-section-katalog-wrapper a[href]')];
  if (!links.length) links = [...(doc.querySelector('.content-box') || doc.body).querySelectorAll('a[href*="katalogliste"][href*="ebe=start"]')].filter((a) => !a.closest('.navigation-left, .menu-wrapper-left'));
  for (const a of links) {
    const href = a.getAttribute('href') || ''; const key = param(href, 'r');
    if (!key || !/katalogliste/.test(href) || out.some((k) => k.key === key.toLowerCase())) continue;
    out.push({ key: key.toLowerCase(), name: textOf(a) || key, url: absUrl(href, baseUrl), master: true });
  }
  return out;
}
// katalogliste?r=<r>&ebe=start  -> { name, sections: [{id, name, url}], totals: {questions, studyAids} }
function parseCatalogStart(doc, baseUrl) {
  const box = doc.querySelector('.katalogliste') || doc.body;
  const headline = textOf(box.querySelector('.headline'));
  const name = headline.replace(/\s*-\s*Katalog\s*$/i, '').trim() || null;
  const sections = [];
  for (const a of box.querySelectorAll('a.section[href], .overview a[href*="section="]')) {
    const href = a.getAttribute('href'); const id = param(href, 'section');
    if (!id || sections.some((s) => s.id === id)) continue;
    sections.push({ id, name: textOf(a) || id, url: absUrl(href, baseUrl) });
  }
  const totals = { questions: null, studyAids: null };
  for (const d of box.querySelectorAll('.katalog-count > div, .katalog-count div')) {
    const t = textOf(d); const n = (/(\d+)\s*$/.exec(t) || [])[1];
    if (/Pr(ü|ue)fungsfragen/i.test(t) && n != null) totals.questions = Number(n);
    else if (/Lernhilfen/i.test(t) && n != null) totals.studyAids = Number(n);
  }
  return { name, sections, totals };
}
// katalogliste?ebe=section&r=<r>&section=<s> -> [{ id, name, group, newest, questionCount, studyAidCount, pdfUrl, studyAidListUrl }]
function parseSectionPage(doc, baseUrl) {
  const box = doc.querySelector('.katalogliste .overview') || doc.querySelector('.katalogliste') || doc.body;
  const courses = [];
  let group = null;
  for (const el of box.querySelectorAll('.section-headline, .lv-row')) {
    if (el.classList.contains('section-headline')) { group = textOf(el) || null; continue; }
    const name = textOf(el.querySelector('.lv-name'));
    const left = textOf(el.querySelector('.left-wrapper'));
    const newest = isoFromDotDate((/Neueste:\s*(\d{1,2}\.\d{1,2}\.\d{4})/.exec(left) || [])[1] || '');
    const pdfA = el.querySelector('a.pdf[href], a[href*="ebe=pffile"]');
    const studyAidLink = el.querySelector('a.lernhilfe[href], a[href*="ebe=lernhilfe"]');
    const questionCount = pdfA ? Number((/\(\s*(\d+)\s*\)/.exec(textOf(pdfA)) || [])[1] || 0) : 0;
    const studyAidCount = studyAidLink ? Number((/(\d+)\s*LERNHILFE/i.exec(textOf(studyAidLink)) || [])[1] || 0) : 0;
    const formInput = el.querySelector('form input[name="lv"]');
    const id = (studyAidLink && param(studyAidLink.getAttribute('href'), 'lv')) || (pdfA && param(pdfA.getAttribute('href'), 'lvd')) || (formInput && formInput.value) || null;
    if (!id && !name) continue;
    courses.push({ id: id || sanitizeName(name), name: name || id, group, newest, questionCount, studyAidCount,
      pdfUrl: pdfA ? absUrl(pdfA.getAttribute('href'), baseUrl) : null, studyAidListUrl: studyAidLink ? absUrl(studyAidLink.getAttribute('href'), baseUrl) : null });
  }
  return courses;
}
function formFields(form) {
  const fields = {};
  if (!form) return fields;
  for (const inp of form.querySelectorAll('input[name], select[name], textarea[name]')) {
    if (inp.type === 'file' || inp.type === 'submit' || inp.type === 'button') continue;
    fields[inp.getAttribute('name')] = inp.value != null ? inp.value : (inp.getAttribute('value') || '');
  }
  return fields;
}
// katalogliste?ebe=lernhilfe&r=<r>&lv=<course key> -> { courseName, loginRequired, files: [{ d, file, name, date, isoDate, action, fields }] }
function parseStudyAidPage(doc, baseUrl) {
  const box = doc.querySelector('.katalogliste') || doc.body;
  const courseName = textOf(box.querySelector('.lernhilfe-lv')) || null;
  const files = [];
  const seen = new Set();
  const wrappers = [...box.querySelectorAll('.lernhilfenliste-wrapper')];
  for (const form of box.querySelectorAll('form[class*="lernhilfe-download-"]')) {
    if (form.classList.contains('lernhilfe-download-action')) continue;
    const action = absUrl(form.getAttribute('action') || '', baseUrl);
    const cls = [...form.classList].find((c) => /^lernhilfe-download-[0-9a-f]{8,}$/i.test(c));
    const d = (cls && cls.replace(/^lernhilfe-download-/, '')) || param(action, 'd');
    if (!d || seen.has(d)) continue;
    seen.add(d);
    const fields = formFields(form);
    // the visible entry (name + date) follows the form
    let wrap = form.nextElementSibling;
    while (wrap && !wrap.classList.contains('lernhilfenliste-wrapper')) { if (wrap.tagName === 'FORM') { wrap = null; break; } wrap = wrap.nextElementSibling; }
    if (!wrap) wrap = wrappers.shift() || null; else { const i = wrappers.indexOf(wrap); if (i >= 0) wrappers.splice(0, i + 1); }
    const name = textOf(wrap && wrap.querySelector('.lernhilfen-filename')) || String(fields.file || '').replace(/^\d+_/, '') || `study-aid-${d.slice(0, 8)}`;
    const dateText = textOf(wrap && wrap.querySelector('.lernhilfen-datum'));
    const date = (/(\d{1,2}\.\d{1,2}\.\d{4})/.exec(dateText) || [])[1] || null;
    files.push({ d, file: fields.file || null, name, date, isoDate: isoFromDotDate(date), action, fields });
  }
  const loginRequired = !files.length && /Bitte logge dich ein/.test(box.innerHTML || '');
  return { courseName, files, loginRequired: loginRequired || /onclick="alert\('Bitte logge dich ein/.test(box.innerHTML || '') };
}
// The intermediate pages carry one form whose submission returns the file.
function parseDownloadForm(doc, baseUrl, kind) {
  const sel = kind === 'pdf' ? 'form.pdf-download-form, form[action*="navi=download"]' : 'form.lernhilfe-download-action, form[action*="lernhilfedl"][action*="done=1"]';
  const form = doc.querySelector(sel);
  if (!form) return null;
  return { action: absUrl(form.getAttribute('action') || '', baseUrl), fields: formFields(form) };
}

/* ------------------------------------------------------------------ forum parsing */
// /forum/<id> -> sub-forums [{ id, name, url, topics, posts, lastText }]
function parseForumIndex(doc, baseUrl) {
  const out = [];
  for (const tr of doc.querySelectorAll('table.forum-table tbody tr, table[id^="forum-"] tbody tr')) {
    const a = tr.querySelector('.forum-details .name a[href], td a[href*="/forum/"]');
    if (!a) continue;
    const m = /\/forum\/(\d+)/.exec(a.getAttribute('href') || ''); if (!m) continue;
    const id = Number(m[1]); if (out.some((f) => f.id === id)) continue;
    const topicsEl = tr.querySelector('td.topics .num-topics, td.topics');
    const topics = Number((ownText(topicsEl) || textOf(topicsEl)).replace(/\D.*$/, '') || 0);
    const posts = Number((textOf(tr.querySelector('td.posts')) || '').replace(/\D/g, '') || 0);
    const last = tr.querySelector('td.last-reply');
    out.push({ id, name: textOf(a), url: absUrl(a.getAttribute('href'), baseUrl), description: textOf(tr.querySelector('.forum-details .description')) || '',
      topics, posts, lastText: last ? textOf(last) : '', lastDate: last ? parseSiteDateTime(textOf(last).match(/\d{1,2}\.\d{1,2}\.\d{4}(?:\s*-\s*\d{1,2}:\d{2})?/)) : null });
  }
  return out;
}
// /forum/<id> -> { topics: [{ url, title, replies, author, created, lastReply, sticky }], nextUrl }
function parseForumTopics(doc, baseUrl) {
  const topics = [];
  for (const tr of doc.querySelectorAll('table.forum-topics tbody tr')) {
    const a = tr.querySelector('td.title a[href], td a[href*="/content/"], td a[href*="/node/"]');
    if (!a) continue;
    const created = textOf(tr.querySelector('td.created'));
    const last = textOf(tr.querySelector('td.last-reply'));
    topics.push({
      url: absUrl(a.getAttribute('href'), baseUrl), title: textOf(a),
      replies: Number((/(\d+)/.exec(textOf(tr.querySelector('td.replies'))) || [])[1] || 0),
      author: textOf(tr.querySelector('td.created a')) || ((/von\s+(.+?)\s*(?:\d{1,2}\.\d{1,2}\.\d{4}|$)/.exec(created) || [])[1] || '').trim(), created: parseSiteDateTime(created) || null,
      lastReply: /n\/v/i.test(last) ? null : (parseSiteDateTime(last) || null), lastText: last,
      sticky: /\bsticky\b/.test(tr.className) && !/notsticky/.test(tr.className),
    });
  }
  const next = doc.querySelector('.pager-next a[href], li.pager-next a[href]');
  return { topics, nextUrl: next ? absUrl(next.getAttribute('href'), baseUrl) : null };
}
// /content/<slug> -> { title, crumbs: [names], posts: [{ num, author, authorUrl, date, bodyEl, attachments: [{name, url}] }] }
function parseTopicPage(doc, baseUrl) {
  const crumbs = [...doc.querySelectorAll('.breadcrumbs a')].map((a) => textOf(a)).filter(Boolean);
  let title = textOf(doc.querySelector('.top-post .forum-comment-right .left b, .top-post .forum-comment-right b'));
  if (!title) title = (doc.title || '').split('|')[0].trim();
  const posts = [];
  for (const block of doc.querySelectorAll('.forum-comment')) {
    const meta = block.querySelector('.postmeta');
    const authorA = meta && meta.querySelector('a.left, a[href*="/user/"]');
    const dateText = meta ? textOf(meta.querySelector('.right')) : '';
    const body = block.querySelector('.fulltext .content, .content');
    const num = textOf(meta && meta.querySelector('.post-num')) || (posts.length ? `#${posts.length}` : '#0');
    const attachments = [];
    if (body) for (const a of body.querySelectorAll('a[href]')) {
      const u = absUrl(a.getAttribute('href'), baseUrl);
      if (u && /\/sites\/default\/files\//.test(u) && looksLikeFileUrl(u)) attachments.push({ name: fileNameFromUrl(u), url: u });
    }
    posts.push({ num, author: textOf(authorA), authorUrl: authorA ? absUrl(authorA.getAttribute('href'), baseUrl) : null,
      date: parseSiteDateTime(dateText) || null, dateText: dateText.replace(/#\d+\s*$/, '').trim(), bodyEl: body || null, attachments });
  }
  return { title, crumbs, posts };
}

/* ------------------------------------------------------------------ discovery */
// Study programmes (catalogs) and top-level forums, from the navigation of any page (plus the
// "Masterstudien" page when it is reachable, which links to further catalogs).
async function listCatalogs(ctx) {
  const { site, env } = ctx;
  let nav = null;
  if (env.navDoc) { try { nav = parseNav(env.navDoc, site.root); } catch (e) { nav = null; } }
  if (!nav || !nav.catalogs.length) { const { doc } = await site.getDoc('/'); nav = parseNav(doc, site.root); }
  if (nav.masterUrl) {
    try {
      const res = await site.getText(nav.masterUrl); // answers 404 but carries the chooser, so no status check
      for (const k of parseMasterPage(env.parseHTML(res.text), site.root)) if (!nav.catalogs.some((x) => x.key === k.key)) nav.catalogs.push(k);
    } catch (e) { ctx.log('debug', `Masterstudien page not readable (${e.message})`); }
  }
  // Never probe catalog keys that are not linked anywhere: unknown keys make the server hang.
  return nav;
}
function selectCatalogs(catalogs, config) {
  return catalogs.filter((k) => config.catalogs && config.catalogs[k.key] && config.catalogs[k.key].enabled);
}
// Sections and courses of one catalog (used by the UI for the course picker and by the sync).
async function listCourses(ctx, catalog) {
  const { site } = ctx;
  const { doc } = await site.getDoc(catalog.url || site.startUrl(catalog.key));
  const start = parseCatalogStart(doc, site.root);
  const sections = [];
  for (const s of start.sections) {
    if (ctx.shouldAbort && ctx.shouldAbort()) break;
    const page = await site.getDoc(s.url || site.sectionUrl(catalog.key, s.id));
    sections.push({ ...s, courses: parseSectionPage(page.doc, site.root) });
  }
  return { name: start.name || catalog.name, totals: start.totals, sections };
}
const courseSelKey = (section, course) => `${section.id}/${course.id}`;
function courseSelected(pref, section, course) {
  const sel = pref && pref.courses ? Object.keys(pref.courses).filter((k) => pref.courses[k]) : [];
  if (!sel.length) return true;
  return !!pref.courses[courseSelKey(section, course)];
}

/* ------------------------------------------------------------------ sync engine */
function emptyManifest() { return { version: 1, layout: L.LAYOUT, catalogs: {}, forums: {}, runs: [] }; }
// Uploads are keyed per course ("<courseId>:<hash>"): the same upload can be listed in several courses and
// gets a local copy in each.
const fileKey = (courseId, d) => `${courseId}:${d}`;
function catalogManifest(manifest, catalog) {
  const m = manifest.catalogs[catalog.key] || (manifest.catalogs[catalog.key] = { courses: {}, pdf: {}, files: {} });
  m.courses = m.courses || {}; m.pdf = m.pdf || {}; m.files = m.files || {};
  m.name = catalog.name;
  return m;
}
// The site has a quirk: after sending a file it keeps rendering its web page, so every download arrives as
// "<file bytes><page>" (the page starts with "<body" because the head was already consumed). Small files
// therefore look like pages when only their beginning is inspected. Split the two apart on the byte level.
async function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (data && typeof data.arrayBuffer === 'function') return new Uint8Array(await data.arrayBuffer());
  if (data && data.byteLength != null) return new Uint8Array(data);
  return new Uint8Array(0);
}
function findBytes(u8, str, from = 0) {
  const n = str.length; const first = str.charCodeAt(0);
  outer: for (let i = Math.max(0, from); i <= u8.length - n; i++) {
    if (u8[i] !== first) continue;
    for (let j = 1; j < n; j++) if (u8[i + j] !== str.charCodeAt(j)) continue outer;
    return i;
  }
  return -1;
}
function rfindBytes(u8, str) {
  const n = str.length; const first = str.charCodeAt(0);
  outer: for (let i = u8.length - n; i >= 0; i--) {
    if (u8[i] !== first) continue;
    for (let j = 1; j < n; j++) if (u8[i + j] !== str.charCodeAt(j)) continue outer;
    return i;
  }
  return -1;
}
const PAGE_START = ['<!DOCTYPE html', '<!doctype html', '<html', '<HTML', '<body', '<BODY'];
const FILE_SIGNATURES = ['%PDF-', 'PK\u0003\u0004', 'ÐÏ\u0011à', '{\\rtf', 'ÿØÿ', '\u0089PNG', 'GIF8', 'Rar!', '7z¼¯', '\u001f\u008b', 'SQLite', 'BM'];
const decodeBytes = (u8) => { try { return new TextDecoder('utf-8').decode(u8); } catch (e) { return ''; } };
// -> { page: string } when the response is a web page, else { file: Uint8Array, pageAppended: bool }
function splitFileAndPage(u8) {
  let r = splitOnce(u8);
  for (let i = 0; i < 5 && r.pageAppended; i++) { // the page is sometimes appended more than once
    const again = splitOnce(r.file);
    if (!again.pageAppended) break;
    r = again;
  }
  return r;
}
function splitOnce(u8) {
  let lead = 0; // the site's pages start with a byte-order mark and blank lines, in any order
  for (;;) {
    if (lead < u8.length && lead < 64 && (u8[lead] === 0x20 || u8[lead] === 0x0a || u8[lead] === 0x0d || u8[lead] === 0x09)) { lead++; continue; }
    if (u8[lead] === 0xef && u8[lead + 1] === 0xbb && u8[lead + 2] === 0xbf) { lead += 3; continue; }
    break;
  }
  if (PAGE_START.some((m) => findBytes(u8, m, lead) === lead)) return { page: decodeBytes(u8) };
  const endTag = rfindBytes(u8, '</html>');
  if (endTag < 0 || endTag < u8.length - 64) return { file: u8, pageAppended: false };
  let cut = -1;
  for (const m of PAGE_START) { const i = rfindBytes(u8, m); if (i > 0 && (cut < 0 || i < cut)) cut = i; }
  if (cut <= 0) return { file: u8, pageAppended: false };
  let end = cut;
  const pre = '\t \n\t \n\t'; // whitespace the page template emits before <body>
  if (end >= pre.length && findBytes(u8.subarray(end - pre.length, end), pre) === 0) end -= pre.length;
  else { let k = 0; while (k < 8 && end > 0 && (u8[end - 1] === 0x20 || u8[end - 1] === 0x09 || u8[end - 1] === 0x0a || u8[end - 1] === 0x0d)) { end--; k++; } }
  const file = u8.subarray(0, end);
  const signed = FILE_SIGNATURES.some((sig) => findBytes(file, sig, 0) === 0);
  if (!signed && file.length < 4096 && /<(br|b|p|div|span|h\d|strong|em)[\s>\/]/i.test(decodeBytes(file))) return { page: decodeBytes(u8) }; // e.g. a server warning + page
  return { file, pageAppended: true };
}
// Looks at a download response: returns { html } when the server sent a page, else { size, ct, filename, data }.
async function classifyResponse(res, item) {
  if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
  const ct = String((res.headers || {})['content-type'] || '').toLowerCase();
  const u8 = await toBytes(res.data);
  const split = splitFileAndPage(u8);
  if (split.page != null) return { html: split.page, ct };
  const file = split.file;
  const size = file.length;
  if (size < 16) throw new Error(`empty response (${size} bytes${size ? `: ${JSON.stringify(decodeBytes(file))}` : ''})`);
  if (item.maxBytes && size > item.maxBytes) throw new Error(`file larger than ${fmtBytes(item.maxBytes)}`);
  const isBlob = typeof Blob !== 'undefined' && res.data instanceof Blob;
  const data = isBlob ? new Blob([file], { type: res.data.type || 'application/octet-stream' }) : file.slice().buffer;
  return { size, ct, filename: contentDispositionName(res.headers), data, pageAppended: split.pageAppended };
}
async function verifyFileResponse(res, item) {
  const r = await classifyResponse(res, item);
  if (r.html) {
    if (LOGIN_MARKERS.test(r.html) || !/name="?userlogout"?/.test(r.html)) throw new SessionExpiredError('the server sent a page instead of the file');
    throw new Error('server returned an HTML page instead of the file');
  }
  return r;
}
// The download pages of the site are launcher pages: a form (auto-submitted by the site's script) or a link
// leads to the next hop until the file itself arrives. Find that next hop in a page.
function findNextDownloadStep(doc, baseUrl, prev, item) {
  const same = (step) => step.url === prev.url && step.method === prev.method && JSON.stringify(step.fields || {}) === JSON.stringify(prev.fields || {});
  const inChrome = (el) => !!el.closest('.navigation-left, .menu-wrapper-left, header, .navbar, .footer, .right.fb');
  // 1. forms of the catalog module (not the site search, not the per-file list forms, not upload/entry forms)
  const forms = [...doc.querySelectorAll('form[action]')].filter((f) => {
    const act = absUrl(f.getAttribute('action'), baseUrl) || '';
    const ident = `${f.className} ${f.getAttribute('name') || ''} ${f.id || ''}`;
    if (/search-block-form|userlogout|katalog-form-(neu|search)-|lernhilfe-upload-form|user-login/.test(ident)) return false;
    if (/^lernhilfe-download-[0-9a-f]{8,}$/i.test(f.className.trim())) return false;
    return /katalog/.test(act) && !/user\/login/.test(act);
  });
  const score = (f) => { const act = absUrl(f.getAttribute('action'), baseUrl) || ''; return (/download/i.test(f.className) ? 4 : 0) + (/navi=download/.test(act) ? 3 : 0) + (/done=1/.test(act) ? 2 : 0) + (/lernhilfedl|pffile/.test(act) ? 1 : 0); };
  forms.sort((a, b) => score(b) - score(a));
  for (const f of forms) {
    const step = { method: (f.getAttribute('method') || 'GET').toUpperCase(), url: absUrl(f.getAttribute('action'), baseUrl), fields: formFields(f), via: `form ${f.className || f.getAttribute('name') || ''}`.trim() };
    if (!same(step)) return step;
  }
  // 2. meta refresh
  const meta = doc.querySelector('meta[http-equiv="refresh" i][content]');
  if (meta) { const m = /url\s*=\s*['"]?([^'"]+)/i.exec(meta.getAttribute('content') || ''); if (m) { const step = { method: 'GET', url: absUrl(m[1].trim(), baseUrl), via: 'meta refresh' }; if (!same(step)) return step; } }
  // 3. links / frames that point to the file or to a download endpoint
  const stored = item.file ? String(item.file) : null;
  const isTarget = (u) => !!u && ((stored && (u.endsWith(stored) || u.includes(encodeURIComponent(stored)))) || /\/sites\/default\/files\//.test(u) || /navi=download|lernhilfedl[^#]*done=1|[?&]dl=1|download\.php/.test(u) || looksLikeFileUrl(u));
  const onSite = (u) => /^https?:\/\/(?:[^/]*\.)?bokuwiese\.at(?:[/:?#]|$)/i.test(u || '');
  for (const el of doc.querySelectorAll('a[href], iframe[src], frame[src], embed[src], object[data]')) {
    if (inChrome(el)) continue;
    const u = absUrl(el.getAttribute('href') || el.getAttribute('src') || el.getAttribute('data'), baseUrl);
    if (!u || !/^https?:/.test(u) || (!onSite(u) && !looksLikeFileUrl(u))) continue; // other sites only when they serve a file
    const text = textOf(el);
    if (isTarget(u) || (/klicke|hier|download/i.test(text) && /bokuwiese\.at/.test(u) && !/katalogliste\?r=|ebe=start|\/forum|\/user\//.test(u))) {
      const step = { method: 'GET', url: u, via: `link "${text || el.tagName.toLowerCase()}"` }; if (!same(step)) return step;
    }
  }
  // 4. inline scripts and onclick handlers that navigate somewhere
  const codes = [...doc.querySelectorAll('script:not([src])')].map((x) => x.textContent || '').concat([...doc.querySelectorAll('[onclick], [onload]')].map((x) => `${x.getAttribute('onclick') || ''};${x.getAttribute('onload') || ''}`));
  for (const code of codes) {
    const m = /(?:location(?:\.href)?\s*=|window\.open\s*\(|location\.replace\s*\()\s*['"]([^'"]+)['"]/.exec(code);
    if (m) { const step = { method: 'GET', url: absUrl(m[1], baseUrl), via: 'script' }; if (step.url && onSite(step.url) && !same(step)) return step; } // scripts of other sites (ads, statistics) are ignored
  }
  return null;
}
// Runs a download chain starting at `first` ({ method, url, fields }) until a file arrives (max 4 hops).
async function followDownloadChain(ctx, item, first, onProgress) {
  const { site } = ctx;
  let step = first;
  const trail = [];
  for (let hop = 0; hop < 4; hop++) {
    const opts = { onProgress, maxBytes: item.maxBytes, referer: trail.length ? trail[trail.length - 1] : undefined };
    const res = step.method === 'POST' ? await site.postBinary(step.url, step.fields, opts) : await site.getBinary(step.url, opts);
    trail.push(`${step.method} ${step.url}`);
    const r = await classifyResponse(res, item);
    if (!r.html) {
      ctx.log('debug', `${item.path}: file after ${trail.length} hop(s)${r.pageAppended ? ', trailing page removed' : ''}`);
      await ctx.sink.writeBinary(item.path, r.data);
      return { size: r.size, filename: r.filename, ct: r.ct };
    }
    const doc = ctx.env.parseHTML(r.html);
    if (!isLoggedInDoc(doc) && LOGIN_MARKERS.test(r.html)) throw new SessionExpiredError('the server sent the login page instead of the file');
    const next = findNextDownloadStep(doc, site.root, step, item);
    if (!next) {
      const err = new Error(`server returned an HTML page instead of the file (${trail.join(' → ')})`);
      err.html = r.html; err.trail = trail;
      throw err;
    }
    ctx.log('debug', `${item.path}: hop ${hop + 1} via ${next.via}: ${next.method} ${next.url}`);
    step = next;
  }
  const err = new Error(`download chain too long (${trail.join(' → ')})`); err.trail = trail; throw err;
}
// --- exam-question PDF: open the "&done=1" launcher page (logged in), submit its form.
async function downloadPdf(ctx, item, onProgress) {
  return followDownloadChain(ctx, item, { method: 'GET', url: item.pageUrl, fields: {} }, onProgress);
}
// --- one study aid (Lernhilfe): POST the list form (opens the download page), then follow its form(s) to the file.
async function downloadStudyAid(ctx, item, onProgress) {
  return followDownloadChain(ctx, item, { method: 'POST', url: item.action, fields: item.fields }, onProgress);
}
function shouldSkipFile(ctx, name, size) {
  if (size != null && ctx.config.maxFileMB && size > ctx.config.maxFileMB * 1024 * 1024) return `skipped, larger than ${ctx.config.maxFileMB} MB (${fmtBytes(size)})`;
  return null;
}
function studyAidFileName(ctx, f) {
  let name = sanitizeFileName(f.name || f.file || 'study-aid');
  if (!splitExt(name).ext && f.file && splitExt(f.file).ext) name = `${name}.${splitExt(f.file).ext}`;
  if ((ctx.config.studyAidNaming || 'date') === 'date' && f.isoDate) name = `${f.isoDate} ${name}`;
  return name;
}

// Decide what to do with a file item: new | updated | restore | adopt | skip
async function planItem(ctx, known, item) {
  const local = ctx.sink.canStat ? await ctx.sink.stat(item.path).catch(() => null) : null;
  if (!known) {
    if (local && item.kind === 'studyaid') return { action: 'adopt', local };     // already there (for example a manual download)
    return { action: 'new', local };
  }
  if (item.kind === 'pdf' && known.fingerprint !== item.fingerprint) return { action: 'updated', local, reason: `was ${known.fingerprint || '?'}` };
  if (known.status === 'error' && (known.failures || 0) >= 3 && known.failedVersion === VERSION && !ctx.config.redownloadMissing && !local) return { action: 'skip', local, reason: 'unavailable' };
  if (ctx.sink.canStat) {
    if (!local) return { action: ctx.config.redownloadMissing || known.status !== 'done' ? 'restore' : 'skip', local, reason: 'missing locally' };
    if (known.status !== 'done') return { action: 'adopt', local }; // the file is there although an earlier attempt failed
    return { action: 'skip', local };
  }
  if (known.status !== 'done') return { action: 'restore', local };
  return { action: 'skip', local };
}

// --- one catalog (study programme)
async function syncCatalog(ctx, catalog, report, only) {
  const { config, manifest, site } = ctx;
  const pref = (config.catalogs && config.catalogs[catalog.key]) || {};
  const cr = { key: catalog.key, name: catalog.name, folder: null, courses: 0, pdfs: 0, files: 0, new: [], updated: [], restored: [], adopted: 0, unchanged: 0, skippedCourses: 0, errors: [], notes: [], unavailable: [] };
  report.catalogs.push(cr);
  ctx.progress({ phase: 'structure', catalog: catalog.name });
  const rm = catalogManifest(manifest, catalog);
  const { doc } = await site.getDoc(catalog.url || site.startUrl(catalog.key));
  const start = parseCatalogStart(doc, site.root);
  catalog.name = start.name || catalog.name;
  cr.name = catalog.name;
  catalog.folder = joinPath(L.OTHER_DIR.bokuwiese, sanitizeName(pref.folder || catalog.name || catalog.key.toUpperCase()));
  cr.folder = catalog.folder;
  rm.name = catalog.name; rm.folder = catalog.folder; rm.totals = start.totals; rm.url = catalog.url || site.startUrl(catalog.key);
  const model = []; // [{ section, courses: [{ course, folder, pdf: entry|null, files: [...] }] }]
  const items = [];
  const usedFolders = ctx.usedCourseFolders || new Set();
  // Where a course goes (path below the sync root): when its title matches one of your courses, into the Bokuwiese
  // subfolder of the folder that course shares with BOKUonline and Moodle, else <catalog>/<section>/<course>.
  // The folder a course already has is kept as long as it is still in the right place.
  const courseFolderOf = (section, course, groups) => {
    const known = (rm.courses[course.id] && rm.courses[course.id].folder) || null;
    const match = L.matchCourseByTitle(ctx.courses, course.name);
    const sectionFolder = joinPath(catalog.folder, sanitizeName(section.name));
    const within = match ? match.folder : sectionFolder;
    if (known && known.startsWith(`${within}/`) && !usedFolders.has(known.toLowerCase())) { usedFolders.add(known.toLowerCase()); return { folder: known, movedFrom: null }; }
    const base = match ? joinPath(match.folder, L.SITE_DIR.bokuwiese) : joinPath(sectionFolder, groups.size > 1 && course.group ? sanitizeName(course.group) : '', sanitizeName(course.name));
    return { folder: uniquePath(usedFolders, base), movedFrom: known };
  };
  // A course that now belongs somewhere else (it became one of your courses) takes its files along – where the
  // saving mode can move folders (receiver). Otherwise it stays where its files are.
  const relocate = async (course, to, from) => {
    const stay = () => { usedFolders.delete(to.toLowerCase()); usedFolders.add(from.toLowerCase()); return from; };
    if (usedFolders.has(from.toLowerCase())) return to; // another course has that folder now
    if (ctx.dryRun || !ctx.sink.move) return stay();
    let moved = true;
    try { await ctx.sink.move(from, to); } catch (e) {
      // The folder the course belongs in is already there (an earlier run filled it): use it, whatever is in the other one stays.
      if (!/target exists/.test(e.message)) { ctx.log('debug', `${course.name}: could not move ${from} to ${to} (${e.message}) – keeping the folder`); return stay(); }
      moved = false;
    }
    for (const store of [rm.pdf, rm.files]) for (const f of Object.values(store)) if (f.course === course.id && f.path && f.path.startsWith(`${from}/`)) f.path = `${to}${f.path.slice(from.length)}`;
    if (moved) { cr.notes.push(`${course.name}: moved to ${to}`); ctx.log('info', `MOVED    ${from} → ${to}`); }
    else ctx.log('info', `${course.name}: ${to} exists already – using it (${from} is left as it is)`);
    return to;
  };
  // 1. structure: sections -> courses
  for (const section of start.sections) {
    if (ctx.shouldAbort()) throw new Error('aborted');
    if (config.skipOldSections && /alte\s+lvs?/i.test(section.name)) { cr.notes.push(`section "${section.name}" skipped (setting)`); continue; }
    ctx.progress({ phase: 'structure', catalog: catalog.name, detail: section.name });
    const page = await site.getDoc(section.url || site.sectionUrl(catalog.key, section.id));
    let courses = parseSectionPage(page.doc, site.root);
    if (ctx.limitPerSection) courses = courses.slice(0, ctx.limitPerSection);
    const groups = new Set(courses.map((l) => l.group).filter(Boolean));
    const secModel = { section, courses: [] };
    model.push(secModel);
    for (const course of courses) {
      if (only && only.courseId && course.id !== only.courseId) continue;
      if (!only && !courseSelected(pref, section, course)) continue;
      const placed = courseFolderOf(section, course, groups);
      const folder = placed.movedFrom && placed.movedFrom !== placed.folder ? await relocate(course, placed.folder, placed.movedFrom) : placed.folder;
      const courseState = rm.courses[course.id] || (rm.courses[course.id] = { firstSeen: nowIso() });
      Object.assign(courseState, { name: course.name, section: section.id, sectionName: section.name, folder, questionCount: course.questionCount, newest: course.newest, lastSeen: nowIso() });
      secModel.courses.push({ course, folder, courseState, pdf: null, files: [], fromManifest: false });
      cr.courses++;
    }
  }
  // 2. per course: PDF item + study aid list (fetched with limited concurrency)
  const jobs = [];
  for (const secModel of model) for (const slot of secModel.courses) {
    const { course, folder, courseState } = slot;
    const courseFolder = folder;
    if (config.downloadPdf && course.questionCount > 0) {
      slot.pdf = { kind: 'pdf', key: course.id, r: catalog.key, courseId: course.id, path: joinPath(courseFolder, `${sanitizeName(config.pdfName || 'Prüfungsfragen')}.pdf`),
        pageUrl: course.pdfUrl ? `${course.pdfUrl}${/done=1/.test(course.pdfUrl) ? '' : '&done=1'}` : site.pdfPageUrl(catalog.key, course.id),
        fingerprint: `${course.questionCount}|${course.newest || '-'}`, label: `${course.questionCount} entries, newest ${course.newest || '?'}`, courseName: course.name, maxBytes: config.maxFileMB ? config.maxFileMB * 1024 * 1024 : 0 };
      items.push(slot.pdf);
    }
    if (!config.downloadStudyAids) continue;
    const knownFiles = Object.entries(rm.files).filter(([, f]) => f.course === course.id && !f.gone);
    const allDone = knownFiles.every(([, f]) => f.status === 'done');
    if (course.studyAidCount === 0 && !knownFiles.length) continue;
    if (config.quickCheck && !config.redownloadMissing && courseState.studyAidsScanned && courseState.studyAidCount === course.studyAidCount && knownFiles.length === course.studyAidCount && allDone) {
      slot.fromManifest = true; cr.skippedCourses++; cr.unchanged += knownFiles.length;
      slot.files = knownFiles.map(([k, f]) => ({ d: f.d || k.split(':').pop(), key: k, name: f.name, date: f.date, path: f.path, known: true }));
      continue;
    }
    jobs.push(async () => {
      if (ctx.shouldAbort()) return;
      ctx.progress({ phase: 'scan', catalog: catalog.name, detail: course.name });
      const page = await withRetry(() => site.getDoc(course.studyAidListUrl || site.studyAidUrl(catalog.key, course.id)));
      const parsed = parseStudyAidPage(page.doc, site.root);
      if (parsed.loginRequired && !parsed.files.length && course.studyAidCount > 0) throw new SessionExpiredError('upload list hidden');
      const used = new Set();
      const pending = [];
      for (const f of parsed.files) {
        const known = rm.files[fileKey(course.id, f.d)];
        const it = { kind: 'studyaid', key: fileKey(course.id, f.d), d: f.d, r: catalog.key, courseId: course.id, courseName: course.name, name: f.name, file: f.file, date: f.date, isoDate: f.isoDate,
          action: f.action || site.url(`katalogliste?ebe=lernhilfedl&r=${encodeURIComponent(catalog.key)}&d=${f.d}`), fields: Object.keys(f.fields).length ? f.fields : { file: f.file, course: course.id },
          path: null, maxBytes: config.maxFileMB ? config.maxFileMB * 1024 * 1024 : 0 };
        if (known && known.path && known.path.startsWith(`${courseFolder}/`)) { it.path = known.path; used.add(known.path.toLowerCase()); } else pending.push(it);
        slot.files.push(it);
      }
      for (const it of pending) it.path = uniquePath(used, joinPath(courseFolder, 'Lernhilfen', studyAidFileName(ctx, it)));
      courseState.studyAidCount = course.studyAidCount; courseState.studyAidsScanned = nowIso();
      if (parsed.files.length !== course.studyAidCount) ctx.log('debug', `${course.name}: list shows ${parsed.files.length} uploads, overview says ${course.studyAidCount}`);
      return slot.files;
    });
  }
  const jobResults = await runPool(jobs, config.concurrency || 2, ctx.shouldAbort);
  for (const r of jobResults) if (r && r.error) { if (r.error instanceof SessionExpiredError) throw r.error; cr.errors.push(`upload list: ${r.error.message}`); ctx.log('warn', `${catalog.name}: ${r.error.message}`); }
  if (ctx.shouldAbort()) throw new Error('aborted');
  for (const secModel of model) for (const slot of secModel.courses) if (!slot.fromManifest) items.push(...slot.files);
  // 3. plan
  const fileItems = items.filter((i) => i.kind === 'studyaid');
  cr.files = fileItems.length;
  cr.pdfs = items.filter((i) => i.kind === 'pdf').length;
  ctx.progress({ phase: 'plan', catalog: catalog.name, detail: `${cr.pdfs} PDFs, ${fileItems.length} uploads` });
  const seenFiles = new Set();
  const plans = await runPool(items.map((item) => async () => {
    const known = item.kind === 'pdf' ? rm.pdf[item.key] : rm.files[item.key];
    return { item, known, plan: await planItem(ctx, known, item) };
  }), config.concurrency || 2, ctx.shouldAbort);
  const toDownload = [];
  for (const p of plans) {
    if (!p || p.error) { cr.errors.push(`planning failed: ${p && p.error ? p.error.message : '?'}`); continue; }
    const { item, plan } = p;
    const store = item.kind === 'pdf' ? rm.pdf : rm.files;
    const entry = store[item.key] || (store[item.key] = { firstSeen: nowIso() });
    if (item.kind === 'pdf') Object.assign(entry, { path: item.path, course: item.courseId, courseName: item.courseName, lastSeen: nowIso(), gone: false });
    else { seenFiles.add(item.key); Object.assign(entry, { d: item.d, path: item.path, course: item.courseId, name: item.name, file: item.file, date: item.date, lastSeen: nowIso(), gone: false }); }
    if (plan.action === 'skip') { if (plan.reason === 'unavailable') cr.unavailable.push(`${item.path}: ${entry.error || 'download failed'} (${entry.failures} attempts)`); else cr.unchanged++; continue; }
    if (plan.action === 'adopt') { entry.status = 'done'; entry.downloadedAt = entry.downloadedAt || nowIso(); entry.size = plan.local ? plan.local.size : entry.size; delete entry.error; delete entry.failures; delete entry.failedVersion; cr.adopted++; continue; }
    toDownload.push({ item, plan, entry });
  }
  if (ctx.dryRun) {
    for (const { item, plan } of toDownload) { const rec = { path: item.path, planned: true, note: item.kind === 'pdf' ? item.label : '' }; (plan.action === 'new' ? cr.new : plan.action === 'updated' ? cr.updated : cr.restored).push(rec); ctx.log('info', `PLAN ${plan.action.toUpperCase()}  ${item.path}`); }
  } else {
    // 4. download
    let done = 0;
    const dl = toDownload.map(({ item, plan, entry }) => async () => {
      if (ctx.shouldAbort()) return;
      const fname = item.path.split('/').pop();
      const prog = (loaded, total) => ctx.progress({ phase: 'download', catalog: catalog.name, detail: `${fname} ${fmtBytes(loaded)}${total ? ' / ' + fmtBytes(total) : ''}`, done, total: toDownload.length });
      ctx.progress({ phase: 'download', catalog: catalog.name, detail: fname, done, total: toDownload.length });
      try {
        const r = await withRetry(() => (item.kind === 'pdf' ? downloadPdf(ctx, item, prog) : downloadStudyAid(ctx, item, prog)));
        entry.status = 'done'; entry.downloadedAt = nowIso(); delete entry.error; delete entry.failures; if (r.size != null) entry.size = r.size; if (item.kind === 'pdf') entry.fingerprint = item.fingerprint;
        done++;
        const rec = { path: item.path, size: entry.size, note: item.kind === 'pdf' ? item.label : '' };
        if (plan.action === 'new') cr.new.push(rec); else if (plan.action === 'updated') cr.updated.push(rec); else cr.restored.push(rec);
        ctx.log('info', `${plan.action.toUpperCase()}  ${item.path}${entry.size ? ` (${fmtBytes(entry.size)})` : ''}`);
      } catch (e) {
        if (e instanceof SessionExpiredError) throw e;
        entry.status = 'error'; entry.error = e.message; entry.failedAt = nowIso();
        entry.failures = entry.failedVersion === VERSION ? (entry.failures || 0) + 1 : 1; entry.failedVersion = VERSION; // a new version gets fresh attempts
        cr.errors.push(`${item.path}: ${e.message}${entry.failures >= 3 ? ' – giving up, see _INDEX.md (a "Re-download missing files once" run retries)' : ''}`);
        ctx.log('warn', `FAILED ${item.path}: ${e.message}`);
      }
    });
    const dlResults = await runPool(dl, config.concurrency || 2, ctx.shouldAbort);
    for (const r of dlResults) if (r && r.error instanceof SessionExpiredError) throw r.error;
  }
  // 5. bookkeeping: uploads that vanished from a re-scanned course are marked (kept for history)
  for (const secModel of model) for (const slot of secModel.courses) if (!slot.fromManifest) {
    for (const [k, f] of Object.entries(rm.files)) if (f.course === slot.course.id && !seenFiles.has(k) && !f.gone) { f.gone = true; f.goneAt = nowIso(); }
  }
  const changed = cr.new.length + cr.updated.length + cr.restored.length > 0;
  if (!ctx.dryRun && (ctx.sink.kind !== 'gmdownload' || changed || !rm.lastSync)) {
    try { await ctx.sink.writeText(joinPath(catalog.folder, '_INDEX.md'), renderCatalogIndex(ctx, catalog, start, model, rm)); }
    catch (e) { cr.errors.push(`index: ${e.message}`); }
  }
  rm.lastSync = nowIso();
  return cr;
}

function renderCatalogIndex(ctx, catalog, start, model, rm) {
  const L = [];
  // paths relative to this index; courses in one of your course folders are outside the catalog folder
  const rel = (p) => (p.startsWith(`${catalog.folder}/`) ? p.slice(catalog.folder.length + 1) : `${'../'.repeat(catalog.folder.split('/').length)}${p}`);
  L.push(`# ${catalog.name} – Bokuwiese catalog`); L.push('');
  L.push(`Source: ${rm.url}  `);
  L.push(`Synced: ${fmtDate(new Date())} · site totals: ${start.totals.questions != null ? start.totals.questions : '?'} exam-question entries, ${start.totals.studyAids != null ? start.totals.studyAids : '?'} uploads · ${Object.values(rm.files).filter((f) => !f.gone).length} uploads and ${Object.keys(rm.pdf).length} PDFs tracked`); L.push('');
  L.push('Each course lists the exam-question PDF (number of entries and date of the newest exam) and the uploaded study aids (upload date · name) with the local file in backticks.'); L.push('');
  for (const secModel of model) {
    L.push(`## ${secModel.section.name}`); L.push('');
    const groups = new Set(secModel.courses.map((x) => x.course.group).filter(Boolean));
    const showGroups = groups.size > 1;
    let group = null;
    for (const slot of secModel.courses) {
      const { course } = slot;
      if (showGroups && course.group && course.group !== group) { group = course.group; L.push(`### ${group}`); L.push(''); }
      L.push(`${showGroups ? '####' : '###'} ${course.name}`);
      if (course.questionCount > 0) {
        const pdf = rm.pdf[course.id];
        L.push(`- Exam questions: ${course.questionCount} entr${course.questionCount === 1 ? 'y' : 'ies'}${course.newest ? `, newest exam ${course.newest}` : ''}${pdf && pdf.path ? ` → \`${rel(pdf.path)}\`` : ''}${pdf && pdf.status === 'error' ? ` _(download failed: ${pdf.error})_` : ''}`);
      } else L.push('- Exam questions: none yet');
      const files = slot.files.length ? slot.files : Object.entries(rm.files).filter(([, f]) => f.course === course.id && !f.gone).map(([k, f]) => ({ key: k, name: f.name, date: f.date, path: f.path }));
      if (files.length) {
        L.push(`- Study aids (${course.studyAidCount}):`);
        for (const f of files) { const e = rm.files[f.key] || {}; const pth = e.path || f.path; L.push(`  - ${isoFromDotDate(f.date) || f.date || '?'} · ${f.name}${pth ? ` → \`${rel(pth)}\`` : ''}${e.status === 'error' ? ` _(not downloadable: ${e.error}${e.failures > 1 ? `, ${e.failures} attempts` : ''})_` : ''}`); }
      } else if (course.studyAidCount) L.push(`- Study aids (${course.studyAidCount}): not downloaded (disabled)`);
      else L.push('- Study aids: none yet');
      L.push('');
    }
  }
  return L.join('\n');
}

/* ------------------------------------------------------------------ forums (optional) */
function renderTopicMarkdown(ctx, topic, parsed, sourceUrl) {
  const L = [];
  L.push(`# ${parsed.title || topic.title}`); L.push('');
  if (parsed.crumbs.length) L.push(`Forum: ${parsed.crumbs.join(' › ')}  `);
  L.push(`Source: ${sourceUrl}  `);
  L.push(`Replies: ${topic.replies}${topic.lastReply ? ` · last reply ${topic.lastReply}` : ''}  `);
  L.push(`Captured: ${fmtDate(new Date())}`); L.push('');
  parsed.posts.forEach((p, i) => {
    L.push(`## ${p.num || `#${i}`} ${p.author || 'anonymous'}${p.date ? ` · ${p.date}` : (p.dateText ? ` · ${p.dateText}` : '')}`); L.push('');
    L.push(p.bodyEl ? htmlToMarkdown(p.bodyEl, ctx.site.root) : '');
    for (const a of p.attachments) L.push(`- Attachment: [${a.name}](${a.url})`);
    L.push('');
  });
  return L.join('\n').replace(/\n{3,}/g, '\n\n');
}
async function syncForums(ctx, nav, report) {
  const { config, manifest, site } = ctx;
  if ((config.forums || 'none') === 'none') return null;
  const wanted = (nav.forums || []).filter((f) => config.forumIds && config.forumIds[f.id]);
  if (!wanted.length) { ctx.log('warn', 'Forum capture is on but no forum is ticked in the settings.'); return null; }
  const fr = { key: 'forums', name: 'Forums', folder: null, new: [], updated: [], restored: [], unchanged: 0, adopted: 0, errors: [], notes: [], topics: 0 };
  report.catalogs.push(fr);
  const ignore = String(config.forumIgnore || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  manifest.forums = manifest.forums || {};
  for (const forum of wanted) {
    if (ctx.shouldAbort()) break;
    ctx.progress({ phase: 'forum', catalog: forum.name });
    let subs;
    try { const { doc } = await site.getDoc(forum.url); subs = parseForumIndex(doc, site.root); }
    catch (e) { fr.errors.push(`${forum.name}: ${e.message}`); continue; }
    if (!subs.length) subs = [{ id: forum.id, name: forum.name, url: forum.url }];
    const forumFolder = joinPath(L.OTHER_DIR.bokuwiese, sanitizeName(forum.name), '_Forum');
    for (const sub of subs) {
      if (ctx.shouldAbort()) break;
      if (ignore.includes(sub.name.toLowerCase())) continue;
      if (sub.topics === 0) continue;
      let list;
      try { const { doc } = await site.getDoc(sub.url); list = parseForumTopics(doc, site.root); }
      catch (e) { fr.errors.push(`${forum.name} › ${sub.name}: ${e.message}`); continue; }
      const topics = list.topics.slice(0, config.forumMaxTopics || 20);
      const jobs = topics.map((topic) => async () => {
        if (ctx.shouldAbort()) return;
        const sig = `${topic.replies}|${topic.lastReply || topic.created || ''}`;
        const known = manifest.forums[topic.url];
        const exists = known && known.path ? (ctx.sink.canStat ? await ctx.sink.stat(known.path).catch(() => null) : { size: 1 }) : null;
        if (known && known.sig === sig && exists) { fr.unchanged++; return; }
        ctx.progress({ phase: 'forum', catalog: forum.name, detail: `${sub.name} › ${topic.title}` });
        const { doc } = await withRetry(() => site.getDoc(topic.url));
        const parsed = parseTopicPage(doc, site.root);
        const stem = `${(topic.created || '').slice(0, 10) || 'undated'} ${sanitizeName(parsed.title || topic.title, 80)}`;
        const path = (known && known.path) || joinPath(forumFolder, sanitizeName(sub.name), `${stem}.md`);
        const md = renderTopicMarkdown(ctx, topic, parsed, topic.url);
        const hash = hashString(md.replace(/^Captured: .*$/m, ''));
        if (known && known.hash === hash && exists) { manifest.forums[topic.url].sig = sig; fr.unchanged++; return; }
        if (ctx.dryRun) { (known ? fr.updated : fr.new).push({ path, planned: true, text: true }); return; }
        await ctx.sink.writeText(path, md);
        manifest.forums[topic.url] = { path, sig, hash, title: parsed.title || topic.title, forum: forum.name, sub: sub.name, updatedAt: nowIso() };
        fr.topics++;
        const rec = { path, text: true, note: `${topic.replies} repl${topic.replies === 1 ? 'y' : 'ies'}` };
        if (!known) fr.new.push(rec); else if (exists) fr.updated.push(rec); else fr.restored.push(rec);
        ctx.log('info', `${known ? 'UPDATED' : 'NEW'}  ${path}`);
        for (const p of parsed.posts) for (const a of p.attachments) {
          const apath = joinPath(forumFolder, sanitizeName(sub.name), `${stem} - ${sanitizeFileName(a.name)}`);
          if (manifest.forums[a.url] && manifest.forums[a.url].status === 'done') continue;
          try {
            const res = await ctx.env.fetchBinary(a.url, { maxBytes: config.maxFileMB ? config.maxFileMB * 1024 * 1024 : 0 });
            const r = await verifyFileResponse(res, { path: apath, maxBytes: 0 });
            await ctx.sink.writeBinary(apath, r.data);
            manifest.forums[a.url] = { path: apath, status: 'done', size: r.size, updatedAt: nowIso() };
            fr.new.push({ path: apath, size: r.size });
          } catch (e) { if (e instanceof SessionExpiredError) throw e; fr.errors.push(`${apath}: ${e.message}`); }
        }
      });
      const results = await runPool(jobs, config.concurrency || 2, ctx.shouldAbort);
      for (const r of results) if (r && r.error) { if (r.error instanceof SessionExpiredError) throw r.error; fr.errors.push(`${forum.name} › ${sub.name}: ${r.error.message}`); }
    }
  }
  return fr;
}

/* ------------------------------------------------------------------ change log + entry point */
function renderChanges(report) {
  const L = [];
  const total = report.catalogs.reduce((a, c) => a + c.new.length + c.updated.length + c.restored.length, 0);
  const errs = report.errors.length + report.catalogs.reduce((a, c) => a + c.errors.length, 0);
  L.push(`## ${fmtDate(new Date(report.started))} — ${total} change(s)${errs ? `, ${errs} error(s)` : ''}${report.dryRun ? ' (dry run, nothing written)' : ''}`);
  L.push('');
  for (const c of report.catalogs) {
    if (!c.new.length && !c.updated.length && !c.restored.length && !c.errors.length && !(c.unavailable && c.unavailable.length)) continue;
    L.push(`### ${c.name}`);
    const note = (f) => `${f.size ? ` (${fmtBytes(f.size)})` : ''}${f.note ? ` – ${f.note}` : ''}`;
    for (const f of c.new) L.push(`- NEW      ${f.path}${note(f)}`);
    for (const f of c.updated) L.push(`- UPDATED  ${f.path}${note(f)}`);
    for (const f of c.restored) L.push(`- RESTORED ${f.path}${note(f)}`);
    for (const e of c.errors) L.push(`- ERROR    ${e}`);
    if (c.unavailable && c.unavailable.length) L.push(`- NOTE     ${c.unavailable.length} file(s) the site cannot deliver were not retried (listed in _INDEX.md)`);
    L.push('');
  }
  for (const e of report.errors) L.push(`- ERROR    ${e}`);
  if (!total && !errs) { L.push('No changes.'); L.push(''); }
  return L.join('\n');
}

// options: { log, progress, shouldAbort, catalogs?: [{key,name,url}], only?: { r, courseId }, dryRun, forums: bool (default: per config), allowAnonymous, limitPerSection }
async function syncAll(env, config, options = {}) {
  const log = options.log || ((lvl, msg) => console.log(`[boku-sync:bokuwiese:${lvl}] ${msg}`));
  const stored = await env.storage.get('manifest', null);
  const manifest = Object.assign(emptyManifest(), stored && stored.layout === L.LAYOUT ? stored : {}); // state of another folder layout is not continued
  manifest.catalogs = manifest.catalogs || {}; manifest.forums = manifest.forums || {}; manifest.runs = manifest.runs || [];
  const site = makeSite(env, config);
  const ctx = { env, config, site, manifest, courses: await L.loadCourses(env), usedCourseFolders: new Set(), sink: env.sink, log, dryRun: !!options.dryRun, limitPerSection: options.limitPerSection || 0, progress: options.progress || (() => {}), shouldAbort: options.shouldAbort || (() => false) };
  const report = { started: nowIso(), finished: null, catalogs: [], errors: [], dryRun: !!options.dryRun };
  const saveManifest = () => (ctx.dryRun ? Promise.resolve() : env.storage.set('manifest', manifest));
  try {
    const nav = await listCatalogs(ctx);
    report.nav = nav;
    if (!nav.loggedIn && !options.allowAnonymous) throw new SessionExpiredError('the page shows no logout button');
    let catalogs = options.catalogs && options.catalogs.length ? options.catalogs : selectCatalogs(nav.catalogs, config);
    if (options.only && options.only.r) catalogs = nav.catalogs.filter((k) => k.key === options.only.r.toLowerCase());
    if (!catalogs.length) log('warn', `No catalog selected (${nav.catalogs.length} found: ${nav.catalogs.map((k) => k.name).join(', ')}). Tick one in the settings.`);
    log('info', `Syncing ${catalogs.map((k) => k.name).join(', ') || 'nothing'} → ${env.sink.describe ? env.sink.describe() : env.sink.kind}${ctx.dryRun ? ' (dry run)' : ''}`);
    for (const catalog of catalogs) {
      if (ctx.shouldAbort()) break;
      try { await syncCatalog(ctx, { ...catalog }, report, options.only && options.only.courseId ? options.only : null); }
      catch (e) {
        if (e instanceof SessionExpiredError || e.message === 'aborted') throw e;
        report.errors.push(`${catalog.name}: ${e.message}`);
        log('error', `${catalog.name}: ${e.message}`);
      }
      await saveManifest();
    }
    if (!options.only && (options.forums === undefined ? true : options.forums) && !ctx.shouldAbort()) {
      try { await syncForums(ctx, nav, report); }
      catch (e) { if (e instanceof SessionExpiredError || e.message === 'aborted') throw e; report.errors.push(`forums: ${e.message}`); log('error', `forums: ${e.message}`); }
      await saveManifest();
    }
  } catch (e) {
    report.errors.push(e.message);
    log('error', e.message);
  }
  report.finished = nowIso();
  if (!ctx.dryRun) {
    const totalChanges = report.catalogs.reduce((a, c) => a + c.new.length + c.updated.length + c.restored.length, 0);
    const totalErrors = report.errors.length + report.catalogs.reduce((a, c) => a + c.errors.length, 0);
    // In downloads-folder mode every write lands as a new file, so bookkeeping files are only written when something happened.
    const dropbox = env.sink.kind === 'gmdownload';
    try {
      if (!dropbox || totalChanges || totalErrors) {
        await L.writeChanges(env.sink, 'bokuwiese', renderChanges(report));
      }
      if (!dropbox || totalChanges) await env.sink.writeText(L.statePath('bokuwiese'), JSON.stringify({ generated: report.finished, version: VERSION, layout: L.LAYOUT, catalogs: manifest.catalogs, forums: manifest.forums }, null, 1));
    } catch (e) { log('warn', `could not write change log: ${e.message}`); }
    manifest.runs = [...manifest.runs.slice(-19), { started: report.started, finished: report.finished,
      changes: report.catalogs.reduce((a, c) => a + c.new.length + c.updated.length + c.restored.length, 0), errors: report.errors.length + report.catalogs.reduce((a, c) => a + c.errors.length, 0) }];
    await saveManifest();
    await env.storage.set('lastReport', report);
  }
  return report;
}

module.exports = { VERSION, DEFAULT_CONFIG, DEFAULT_ROOT, SessionExpiredError, makeSite, syncAll, listCatalogs, listCourses, selectCatalogs, courseSelKey, courseSelected,
  parseNav, parseMasterPage, parseCatalogStart, parseSectionPage, parseStudyAidPage, parseDownloadForm, parseForumIndex, parseForumTopics, parseTopicPage,
  findNextDownloadStep, splitFileAndPage, isLoggedInDoc, userNameOf, htmlToMarkdown, repairMojibake, sanitizeName, sanitizeFileName, fmtBytes, fmtDate, param, parseSiteDateTime, isoFromDotDate,
  emptyManifest, catalogManifest, fileKey, renderChanges, renderCatalogIndex, joinPath, studyAidFileName };
};

/* ====================================================================================== */
/* browser/platform.js                                                                    */
/* ====================================================================================== */
__modules['browser/platform.js'] = function (module, exports) {
/* global GM_getValue, GM_setValue, GM_deleteValue, GM_xmlhttpRequest, GM_download, GM_info, unsafeWindow */
// Browser platform shared by the three sites: script storage, transport (same-origin fetch and
// GM_xmlhttpRequest), and the three places files can go (folder API, receiver script, download manager).

const { fmtBytes } = __require('util.js');
const L = __require('layout.js');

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
};

/* ====================================================================================== */
/* browser/shell.js                                                                       */
/* ====================================================================================== */
__modules['browser/shell.js'] = function (module, exports) {
/* global GM_registerMenuCommand */
// The floating panel and the sync run that every site shares. A site (src/sites/<id>/ui.js) describes what is
// different – its buttons, its settings, how to start a sync – and gets everything else from here:
// configuration, the log, the progress bar, "where to save", folder permission handling, automatic sync.

const { VERSION, fmtDate } = __require('util.js');
const L = __require('layout.js');
const P = __require('browser/platform.js');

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
};

/* ====================================================================================== */
/* sites/bokuwiese/ui.js                                                                  */
/* ====================================================================================== */
__modules['sites/bokuwiese/ui.js'] = function (module, exports) {
// Bokuwiese in the browser: page detection, the catalog/forum settings and the sync buttons.

const Core = __require('sites/bokuwiese/core.js');
const { createShell } = __require('browser/shell.js');
const { RECEIVER_SCRIPT } = __require('browser/platform.js');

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
};

/* ====================================================================================== */
/* sites/bokuonline/ui.js                                                                 */
/* ====================================================================================== */
__modules['sites/bokuonline/ui.js'] = function (module, exports) {
// BOKUonline in the browser: page detection, the app's access token, the semester/course settings and the sync buttons.

const Core = __require('sites/bokuonline/core.js');
const { createShell } = __require('browser/shell.js');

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
};

/* ====================================================================================== */
/* sites/moodle/ui.js                                                                     */
/* ====================================================================================== */
__modules['sites/moodle/ui.js'] = function (module, exports) {
/* global GM_getResourceURL, GM */
// Moodle (BOKUlearn) in the browser: page detection, session key, what the course PDF needs from the browser
// (fonts, image decoding, a cache), the course list, the optional web-service token and the sync buttons.

const Core = __require('sites/moodle/core.js');
const { createShell } = __require('browser/shell.js');
const { W, IDB } = __require('browser/platform.js');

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
};

/* ====================================================================================== */
/* main.js                                                                                */
/* ====================================================================================== */
__modules['main.js'] = function (module, exports) {
/* global GM_info */
// Entry point of the userscript. One script, three sites: the page decides which site module starts.
// Under Node.js nothing starts; the bundle only exports the three cores.

const cores = {
  VERSION: __require('util.js').VERSION,
  moodle: __require('sites/moodle/core.js'),
  bokuonline: __require('sites/bokuonline/core.js'),
  bokuwiese: __require('sites/bokuwiese/core.js'),
};

if (typeof GM_info !== 'undefined' && typeof document !== 'undefined') {
  // The browser modules are only loaded here: they touch window, the DOM and the userscript API.
  const sites = [__require('sites/bokuwiese/ui.js'), __require('sites/bokuonline/ui.js'), __require('sites/moodle/ui.js')];
  const site = sites.find((s) => s.detect());
  if (site) site.start();
}

module.exports = cores;
};

const __main = __require('main.js');
/* Node.js export of the three cores. */
if (typeof module !== 'undefined' && module.exports) module.exports = __main;
})();
