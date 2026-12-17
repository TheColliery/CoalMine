// Test-only stand-in for the two owner reads that lib/project-root.js makes: process.getuid and fs.lstatSync.
// Not shipped: scripts/ is outside the dist (scripts/build-plugin.mjs DIST_ITEMS). A test file applies it to the
// cells that need an owner; it never replaces the environment it runs in.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const RUNNER = 1000;
const HELPER = __filename;

function norm(p) {
  return String(p).split('\\').join('/');
}

// Patches process.getuid and fs.lstatSync in this process and returns the restore function. `owner(p)` decides
// each path's uid in process; `uids` is the same decision as a map of forward-slash paths, so a preload can carry it.
// A decision of 'throw' makes that lstat fail, as an unreadable path does. hasGetuid: false removes getuid.
function install(fsMod, { runner = RUNNER, owner, uids = {}, hasGetuid = true } = {}) {
  const realGetuid = process.getuid;
  const realLstat = fsMod.lstatSync;
  const pick = owner || ((p) => (Object.prototype.hasOwnProperty.call(uids, norm(p)) ? uids[norm(p)] : runner));
  process.getuid = hasGetuid ? () => runner : undefined;
  fsMod.lstatSync = function lstatSync(p, ...rest) {
    const uid = pick(p);
    if (uid === 'throw') {
      const err = new Error('EACCES: permission denied');
      err.code = 'EACCES';
      throw err;
    }
    const st = realLstat.call(fsMod, p, ...rest);
    if (!st) return st;
    const copy = Object.create(st);
    // The type follows the stats the real call returned: a {bigint: true} read gets a BigInt uid.
    copy.uid = typeof st.uid === 'bigint' ? BigInt(uid) : uid;
    return copy;
  };
  return function restore() {
    process.getuid = realGetuid;
    fsMod.lstatSync = realLstat;
  };
}

// Writes a preload into `dir` (the caller's own mkdtemp folder) and returns the NODE_OPTIONS fragment that loads it.
// The path is quoted, so a folder with a space in its name still loads: NODE_OPTIONS splits on spaces unless quoted.
// Callers ADD this to NODE_OPTIONS (see withOptions); they never replace it.
function preloadOptions(dir, spec = {}) {
  const file = path.join(dir, 'owner-stand-in-preload.cjs');
  fs.writeFileSync(file, 'require(' + JSON.stringify(norm(HELPER)) + ').install(require(\'node:fs\'), ' + JSON.stringify(spec) + ');\n');
  return '--require="' + norm(file) + '"';
}

// An environment copy whose NODE_OPTIONS keeps what it had and adds `fragments` (each a string of options).
function withOptions(env, ...fragments) {
  return { ...env, NODE_OPTIONS: [env.NODE_OPTIONS, ...fragments].filter(Boolean).join(' ') };
}

module.exports = { install, preloadOptions, withOptions, RUNNER };
