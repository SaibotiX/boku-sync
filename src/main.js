'use strict';
/* global GM_info */
// Entry point of the userscript. One script, three sites: the page decides which site module starts.
// Under Node.js nothing starts; the bundle only exports the three cores.

const cores = {
  VERSION: require('./util').VERSION,
  moodle: require('./sites/moodle/core'),
  bokuonline: require('./sites/bokuonline/core'),
  bokuwiese: require('./sites/bokuwiese/core'),
};

if (typeof GM_info !== 'undefined' && typeof document !== 'undefined') {
  // The browser modules are only loaded here: they touch window, the DOM and the userscript API.
  const sites = [require('./sites/bokuwiese/ui'), require('./sites/bokuonline/ui'), require('./sites/moodle/ui')];
  const site = sites.find((s) => s.detect());
  if (site) site.start();
}

module.exports = cores;
