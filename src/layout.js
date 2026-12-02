'use strict';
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

const { sanitizeName, joinPath } = require('./util');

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
