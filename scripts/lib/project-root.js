// The one walk that finds a project root (CJS, builtins only). The hooks' config loader, its ESM
// twin and the journal's anchor all ask it, so they cannot disagree about where a project starts.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

// The NATIVE realpath, which expands an 8.3 short name; plain realpathSync keeps one. The lexical fallback
// stays: node/runtime.md section 4's EXCEPTION (this compare only bounds where a read-only walk stops; both sides take it).
function physical(p) {
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
}

// Is `dir` home or below it? path.relative, never a text prefix (`/home/ab` is not inside `/home/a`).
// A home that is the top folder of a disk counts as no home: every folder would be inside it.
function isInside(dir, home) {
  if (path.dirname(home) === home) return false;
  const rel = path.relative(home, dir);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

// True only when the runner owns every path. Node reports no owner on Windows (no getuid), so nothing is owned
// there. A link is judged by its own owner (lstat), and any failure counts as not owned.
function ownedByRunner(...paths) {
  if (paths.length === 0 || typeof process.getuid !== 'function') return false;
  try {
    const uid = process.getuid();
    return paths.every((p) => fs.lstatSync(p).uid === uid);
  } catch {
    return false;
  }
}

/**
 * Walk up from physical(startDir) to the folder that marks a project. INSIDE home the caller's
 * `hasMarker` decides. OUTSIDE home only a `.git` does: in the start folder itself any `.git` counts,
 * and in a folder above it only when the runner owns both that folder and its `.git` (a `.git` that
 * belongs to another account does not mark the project). Stops at home and at the volume root. Returns
 * null when nothing matched.
 * @param {string} startDir
 * @param {string} home
 * @param {(dir: string) => boolean} hasMarker the caller's marker test, used inside home
 * @param {boolean} [markersEverywhere] apply `hasMarker` outside home too, with no owner check (only the
 *   notice that names a config no longer read asks for it)
 * @returns {string|null}
 */
function findMarkedRoot(startDir, home, hasMarker, markersEverywhere) {
  const startAbs = physical(startDir);
  let dir = startAbs;
  const homeAbs = physical(home);
  for (;;) {
    let marked;
    if (markersEverywhere || isInside(dir, homeAbs)) {
      marked = hasMarker(dir);
    } else {
      const gitPath = path.join(dir, '.git');
      marked = fs.existsSync(gitPath) && (dir === startAbs || ownedByRunner(dir, gitPath));
    }
    if (marked) return dir;
    if (dir === homeAbs) return null;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

module.exports = { physical, isInside, findMarkedRoot, ownedByRunner };
