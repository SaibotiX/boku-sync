'use strict';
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

const U = require('../../util');
const L = require('../../layout');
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
