#!/usr/bin/env node
// Bundles src/ into the one file a userscript manager can install: dist/boku-sync.user.js.
//   node scripts/build.js           write the bundle
//   node scripts/build.js --check   exit 1 when the bundle on disk is not what src/ produces
// The modules use require() and module.exports; each becomes one function in a small registry, so the same files run
// unbundled under Node.js. No dependencies.
const fs = require('fs'); const path = require('path');

const ROOT = path.join(__dirname, '..'); const SRC = path.join(ROOT, 'src'); const OUT = path.join(ROOT, 'dist', 'boku-sync.user.js');
const ENTRY = 'main.js';

const modules = new Map(); // id (path relative to src/, forward slashes) -> source with resolved require() ids
function add(id) {
  if (modules.has(id)) return;
  modules.set(id, null); // marks "in progress" for circular requires
  const file = path.join(SRC, id);
  let code = fs.readFileSync(file, 'utf8').replace(/^'use strict';\n/, '');
  code = code.replace(/\brequire\('(\.{1,2}\/[^']+)'\)/g, (_, rel) => {
    let dep = path.relative(SRC, path.resolve(path.dirname(file), rel)).split(path.sep).join('/');
    if (!dep.endsWith('.js')) dep += '.js';
    if (dep.startsWith('..') || !fs.existsSync(path.join(SRC, dep))) throw new Error(`${id}: cannot resolve require('${rel}')`);
    add(dep);
    return `__require('${dep}')`;
  });
  if (/\brequire\(/.test(code)) throw new Error(`${id}: only relative require('./x') calls with a literal path can be bundled`);
  modules.delete(id); modules.set(id, code); // dependencies first
}
add(ENTRY);

const version = (/const VERSION = '([^']+)'/.exec(fs.readFileSync(path.join(SRC, 'util.js'), 'utf8')) || [])[1];
if (!version) throw new Error('VERSION not found in src/util.js');
const header = fs.readFileSync(path.join(SRC, 'header.txt'), 'utf8').replace(/\{\{VERSION\}\}/g, version);

const parts = [header, '(function () {', "'use strict';", '', 'const __modules = {};', 'const __cache = {};',
  'function __require(id) {', '  if (!__cache[id]) { const module = { exports: {} }; __cache[id] = module; __modules[id](module, module.exports); }', '  return __cache[id].exports;', '}', ''];
for (const [id, code] of modules) {
  parts.push(`/* ${'='.repeat(86)} */`, `/* ${id.padEnd(86)} */`, `/* ${'='.repeat(86)} */`, `__modules['${id}'] = function (module, exports) {`, code.trimEnd(), '};', '');
}
parts.push(`const __main = __require('${ENTRY}');`, '/* Node.js export of the three cores. */', "if (typeof module !== 'undefined' && module.exports) module.exports = __main;", '})();', '');
const bundle = parts.join('\n');

if (process.argv.includes('--check')) {
  const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (current !== bundle) { console.error('dist/boku-sync.user.js is out of date: run `node scripts/build.js`.'); process.exit(1); }
  console.log(`dist/boku-sync.user.js is up to date (v${version}, ${modules.size} modules).`);
} else {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, bundle);
  console.log(`dist/boku-sync.user.js written: v${version}, ${modules.size} modules, ${(bundle.length / 1024).toFixed(0)} KB.`);
}
