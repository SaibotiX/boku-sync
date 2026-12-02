'use strict';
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
