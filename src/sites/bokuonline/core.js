'use strict';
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

const U = require('../../util');
const L = require('../../layout');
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
