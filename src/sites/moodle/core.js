'use strict';
/*
 * Moodle (BOKUlearn) core
 * =======================
 * Course discovery, page parsing, download planning, the course PDF ("<course> WebsiteData.pdf"), index and
 * change-log writing. Environment-independent: the browser part (ui.js) drives it through an `env`
 * object (fetchText/fetchHead/fetchBinary, parseHTML, storage,
 * sink, and for the PDF: deflate, loadFonts, decodeImage, cache).
 */

const U = require('../../util');
const L = require('../../layout');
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
