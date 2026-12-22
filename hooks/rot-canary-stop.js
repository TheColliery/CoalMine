#!/usr/bin/env node
// Code-Health Tier 2 (Stop) — cross-platform (Node).
// At a natural stop, if code was edited this session, ask the agent to run the rot-canary
// skill at DEPTH=QUICK on the touched files. Loop-guarded (stop_hook_active), one-shot per
// edit-batch, kill-switchable via ~/.claude/.rot-canary-off.
//
// ponytail: 833 lines at declaration — a Claude Code hook SHIPS AND RUNS AS ONE STANDALONE
// FILE (`hooks.json` invokes it as `node <this file>`, and build-plugin.mjs INLINES the
// hooks/_shared partials into it for exactly that reason), so a split would need either a
// runtime require of a sibling — which breaks the copy-one-file install the AG/PS/manual
// paths rely on — or a bundler, which Phoenix #2 (zero-dep) forbids. The over-run is the
// cost of that shipping model, not of low cohesion: the file is one hook's single Stop path.
// N is HISTORY (dates this judgement); `wc -l` is the live count.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// Mode: ~/.claude/.rot-canary-mode = auto|manual|off (absent = auto). .rot-canary-off = off (back-compat).
// Only AUTO emits the session-end nudge (manual/off do not).
function rcMode() {
  try {
    const home = homeDir();
    if (!home) return 'auto';
    const dir = path.join(home, '.claude');
    if (fs.existsSync(path.join(dir, '.rot-canary-off')) || fs.existsSync(path.join(dir, '.rotcanary-off'))) return 'off'; // legacy name honored
    let f = path.join(dir, '.rot-canary-mode');
    if (!fs.existsSync(f)) f = path.join(dir, '.rotcanary-mode'); // legacy name honored
    if (fs.existsSync(f)) {
      // CWK-137: bounded, regular-file only -- a FIFO at the mode path would block the hook.
      const raw = readRepoFileBounded(f, null, MAX_CONFIG_BYTES);
      const v = raw === null ? '' : raw.trim().toLowerCase();
      if (v === 'off' || v === 'manual' || v === 'auto') return v;
    }
  } catch {}
  return 'auto';
}

// The language probe's sample of a repo doc. CWK-137: a README.md/MEMORY.md/AGENTS.md
// planted as a FIFO blocked the plain open() forever (measured on 59ee1e7, a 30 s timeout);
// the shared bounded reader skips anything but a contained regular file, and prefixOnly
// keeps the old first-4 KB sampling of a large doc.
function readFirstChunk(p, root, size = 4096) {
  return readRepoFileBounded(p, root, size, true) || '';
}

// The project-folder walk, copied whole from scripts/lib/project-root.js; the function gives it a module object of its own.
const projectRoot = ((module) => {
// <coalmine-shared: project-root>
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
// </coalmine-shared: project-root>
return module.exports;
})({ exports: {} });
// <coalmine-shared: node-config> — synced from hooks/_shared/node-config.js by build-plugin; edit the partial, not this block
// UMB-133 (2026-09-21): the two LEGACY per-project shapes, in read order — first
// existing wins, both AFTER the canonical three. Before this the nested shape
// was no candidate at all, so a config a user reasonably wrote there was
// silently walked past (the same class as CoalTipple's `fableConsent` that sat
// dead for 14 days). The flock agrees on both shapes; the migration notice and
// the README's `### Deprecated` entry name the canonical path.
const LEGACY_CONFIGS = ['.claude/.coalmine.json', '.coalmine.json'];

// The account's home folder when it is an absolute path, else null. An empty or relative home is no home
// (os.homedir() throws on Windows for an empty one).
function homeDir() {
  try {
    const h = os.homedir();
    return path.isAbsolute(h) ? h : null;
  } catch { return null; }
}

// The user's global config, read only when there is a home: no home reads nothing.
function readGlobalCfg() {
  const h = homeDir();
  return h ? readCfgFile(path.join(h, '.claude', '.coalmine.json'), null) : null;
}

// GLOBAL-FILE GUARD: `<root>/.claude/.coalmine.json` IS the global
// config when `root` is the home dir (a dotfiles repo at `~`, or a non-git dir
// under it). It must never be taken for a PROJECT config: read as one it is
// merely the global layer twice (harmless), but a writer that migrates a
// "legacy project config" would move the user's GLOBAL file. Identity compare
// (node/runtime.md §4: both sides through realpathSync.native), evaluated only
// once a candidate is known to exist, so a project with no such file pays
// nothing. An unresolvable pair means "not the same file" — the PERMISSIVE answer, and on the
// WRITE side (configure.mjs's move + delete) the destructive one; it is unreachable because
// `existsSync(p)` precedes every call and the global side must exist for the collision to arise.
function isGlobalCfgFile(p) {
  try {
    // R14 / B-u3-2b (the git-home case): os.homedir() follows HOME/USERPROFILE, which a sandboxed run moves away from
    // the real profile, so the REAL ~/.claude/.coalmine.json was taken for a project's legacy config and migrated.
    // os.userInfo().homedir reads the OS account record, which no environment variable moves. Compare against both.
    const here = fs.realpathSync.native(p);
    const homes = [];
    const envHome = homeDir();
    if (envHome) homes.push(envHome);
    try { homes.push(os.userInfo().homedir); } catch { /* no account record: the env home alone */ }
    return homes.some((h) => {
      try { return here === fs.realpathSync.native(path.join(h, '.claude', '.coalmine.json')); } catch { return false; }
    });
  } catch { return false; }
}

// The three per-agent-dir shapes were added by the namespace campaign
// (#69+#39, owner-designated 2026-08-08) alongside the LEGACY dotfile: a
// project configured ONLY through the new shape (no `.git` present) would
// otherwise match nothing and fall through to the raw `startDir` fallback —
// the exact per-subdir-scatter class hooks-safety.md §8 (the phantom-slug
// law) already names for a wrongly-anchored state root. Inside home each
// marker stops the walk at the folder that holds it; `.git` is checked first and
// still wins wherever it is present.
// UMB-133 adds the nested legacy shape for the SAME reason: a project
// configured ONLY through `.claude/.coalmine.json` (no `.git`) would otherwise
// anchor nowhere. It is checked separately below, NOT in this list, because it
// is the one marker that can be the GLOBAL file (see isGlobalCfgFile) — and at
// the home dir that would make the fallback WIDER than `startDir`, the opposite
// of stopping at the start folder.
const ROOT_MARKERS = [
  '.git',
  '.claude/coal/coalmine.json', '.agents/coal/coalmine.json', '.gemini/coal/coalmine.json',
  '.coalmine.json',
];

// Does this folder hold one of CoalMine's markers? Asked inside the home folder only.
function hasRootMarker(dir) {
  if (ROOT_MARKERS.some((m) => fs.existsSync(path.join(dir, m)))) return true;
  const nested = path.join(dir, LEGACY_CONFIGS[0]);
  return fs.existsSync(nested) && !isGlobalCfgFile(nested);
}

// The folder the walk starts from. Outside the home folder a command that moved the session into a subfolder of the opened
// folder must not lose that folder's config, so CLAUDE_PROJECT_DIR, where the host sets it and `dir` is below it, is the start.
function walkStart(dir) {
  const opened = process.env.CLAUDE_PROJECT_DIR;
  if (!opened || !path.isAbsolute(opened)) return dir;
  const here = projectRoot.physical(dir);
  const envHome = homeDir();
  if (envHome && projectRoot.isInside(here, projectRoot.physical(envHome))) return dir;
  // Not isInside: its top-of-disk rule is for the home folder; a folder the host named at the top of a disk still holds the folders below it.
  const rel = path.relative(projectRoot.physical(opened), here);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)) ? opened : dir;
}

function findGitRoot(startDir) {
  const start = walkStart(startDir);
  const found = projectRoot.findMarkedRoot(start, homeDir() || path.parse(start).root, hasRootMarker);
  if (!found) return start;
  // The walk works on realpaths; the caller keeps its own spelling. Return the lexical ancestor of start that
  // resolves to the marked folder, so the root and the touched files it is compared with stay one spelling.
  let cand = path.resolve(start);
  for (;;) {
    if (projectRoot.physical(cand) === found) return cand;
    const up = path.dirname(cand);
    if (up === cand) return found;
    cand = up;
  }
}

// Namespace campaign (#69+#39, owner-designated 2026-08-08). Per-project
// config lives under an agent dir, never bare at the project root any more.
// THE READ ORDER IS A RAIL — identical wording in every room's readCfg
// comment and README Configure section, one flock:
//   1. <project>/.<the running agent's OWN dir>/coal/<skill>.json — the dir
//      of the agent actually executing. CoalMine activates ONLY through
//      Claude Code's own hook system (SessionStart/PostToolUse/Stop, plus the
//      AG/Gemini/FileCopy adapters riding these SAME files); it has no other
//      running-agent identity to branch on, so for THIS room "own dir" is
//      always `.claude` and collapses onto the first entry of step 2 below
//      rather than needing a separate check.
//   2. Other known agent dirs, fixed order: `.claude` -> `.agents` ->
//      `.gemini` (first FOUND wins).
//   3. LEGACY, in this order, first FOUND wins (UMB-133 — both shapes, the
//      whole flock agrees): <project>/.claude/.<skill>.json, then
//      <project>/.<skill>.json — read normally, no breakage for an existing
//      user; the conductor names the canonical path on a legacy hit and names
//      a config at a non-candidate path as IGNORED (see buildLines).
// WRITE target = where the config was found; absent everywhere, the FIRST
// agent dir the project already has ON DISK (`.claude` -> `.agents` ->
// `.gemini`), never a bare "own dir" default — a project that only uses
// `.agents`/`.gemini` must not get a foreign `.claude/` planted into it. No
// agent dir present at all -> the running agent's own dir (`.claude`), same
// as before this fix. Hooks never perform this move on a READ (Phoenix #5,
// no side effects) — the move-on-CONFIG-WRITE half lives in configure.mjs
// and install.mjs (scripts/lib/config-paths.mjs), which are the only writers.
const AGENT_DIR_ORDER = ['.claude', '.agents', '.gemini'];
function projectConfigCandidates(root) {
  const candidates = AGENT_DIR_ORDER.map((d) => path.join(root, d, 'coal', 'coalmine.json'));
  for (const l of LEGACY_CONFIGS) candidates.push(path.join(root, l)); // LEGACY, always last, in order
  return candidates;
}
// Fresh-default path when NO config exists anywhere (kept in sync by hand
// with scripts/lib/config-paths.mjs's own copy, INSPECT MEDIUM 2, 2026-08-08):
// the first AGENT_DIR_ORDER entry that already exists as a directory on
// disk, else `.claude` -- never a bare candidates[0], which would plant a
// foreign `.claude/` into a project that only uses `.agents`/`.gemini`. This
// hook never WRITES the project config (Phoenix #5) -- projectConfigPath
// below calls this only to know what a fresh-install READ resolves to (a
// missing file there is treated as absent, same as any other candidate).
function isDirMarker(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}
function ownDirDefault(root) {
  const dir = AGENT_DIR_ORDER.find((d) => isDirMarker(path.join(root, d))) ?? AGENT_DIR_ORDER[0];
  return path.join(root, dir, 'coal', 'coalmine.json');
}
function projectConfigPath(root) {
  const candidates = projectConfigCandidates(root);
  for (const c of candidates) { if (fs.existsSync(c) && !isGlobalCfgFile(c)) return c; }
  return ownDirDefault(root); // nothing found anywhere -- own-dir is both the read and write target
}

// CWK-137 -- BOUNDED READS OF REPO-DERIVED PATHS. A cloned repo is untrusted: its
// `.coalmine.json`, `AGENTS.md` and rule files can be symlinks to /dev/zero (the
// conductor allocated ~8 GB and died, std::bad_alloc, measured on 59ee1e7), FIFOs
// (open() blocks forever) or links out of the repo. Every hook read of such a path
// goes through readRepoFileBounded; a refused read is a SILENT skip (Phoenix #4/#13).
// The rules, identical to scripts/lib/repo-fs.mjs (the CLI copy -- a hook cannot
// import an ESM lib, Phoenix #9; repo-fs.test.mjs asserts both bounds match -- the
// config bound here, the document bound in coalmine-conductor.js):
//   lstat; a regular file proceeds; a symlink proceeds only when its realpath.native
//   target lies inside the root's realpath AND is a regular file; a FIFO, device,
//   socket, directory, or escaping/dangling link is skipped BEFORE open. Then open
//   (O_NONBLOCK where it exists, so a FIFO swapped in after the lstat cannot block),
//   fstat the fd, and re-check regular + size on the fd. Over the bound = SKIPPED,
//   never truncated: a truncated JSON config would parse as malformed, a truncated
//   stamp scan would miss stamps silently.
// `root` null = no containment: the user's own home files (the global config, the
// update stamp, the mode switch) are legitimately symlinked by dotfile managers, but
// still get regular-file + size, since /dev/zero there is still a hang.
// RESIDUAL, named: a regular file swapped in between the lstat and the open may lie
// outside the root; the fd check still holds it to a bounded regular-file read.
// Bound measured on this box 2026-09-24 over every repo under source/repos (27,451
// files): the largest real `.coalmine.json` is 9,114 B (the shipped commented template).
// The DOCUMENT bound (MAX_DOC_BYTES) lives in coalmine-conductor.js, its only reader:
// kept here it rode into the stop and touch hooks unused (CodeQL #70-#73).
const MAX_CONFIG_BYTES = 1024 * 1024;   // ~115x the largest config
const REPO_READ_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0);
function isContained(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}
// 15b5 (CWK2-037; hooks-safety.md section 6 row 10, node/runtime.md section 4: an allowlist pins the LITERAL expected location). When `root`
// is set the check runs for EVERY entry, not only for a symlinked file: a junction (Windows) or symlink (POSIX) planted at a PARENT folder
// (`.claude`, `.claude/coal`) leaves the file itself lstat-ing as a plain file, and a realpath-inside-the-ROOT test let that link out to any
// folder of the project. So: (1) FOLDER PIN, by lstat per component (never by comparing a realpath with a hand-joined string: case and 8.3
// short names are VOLUME properties): every component between `root` and the entry's own folder must be a real directory, a link at any of
// them refused wherever it points, a target inside the project included; `root` itself is not walked, so a project opened through a linked
// path still reads its own files; a `..` segment is refused outright, because the lexical walk cannot see which link it would climb out of.
// (2) ENTRY PIN: the entry's realpath (`.native` on both sides) must stay inside its own folder's realpath, which refuses a FILE symlink that
// leaves its folder. Node reports a Windows junction as a symbolic link, so one lstat test covers both kinds. The link is resolved ONCE (resolveInsideFolder),
// and its identity is read from that resolved path (T-29nj-1), never from a second stat of the name. The open is then compared with that identity (dev and ino,
// T-76). The limit, where it stops, is written at the open in readRepoBytesAndStat and readRepoFileBounded.
// T-29qn-1 (29qn): the entry's own folder is pinned by the chain walk and the pin is compared again with the folder the realpath lands in. One swap of that
// folder to a junction after the walk moves the realpath into the swapped target, so the compare refuses it before the identity is taken (resolveInsideFolder),
// and a link entry is compared a second time after its identity is read (entryIdentity). The check and the open stay in these functions, one code path for both readers.
function folderChainPin(p, root) {
  if (p.split(/[\\/]/).includes('..')) return { ok: false, folder: null };
  const rel = path.relative(root, p);
  if (rel === '' || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return { ok: false, folder: null };
  let cur = root;
  let folder = null; // the entry's own folder, the last one walked; null when the entry sits directly in `root`, which is not walked
  for (const part of rel.split(path.sep).slice(0, -1)) {
    cur = path.join(cur, part);
    let st;
    try { st = fs.lstatSync(cur, { bigint: true }); } catch { return { ok: false, folder: null }; }
    if (st.isSymbolicLink()) return { ok: false, folder: null };
    folder = { dev: st.dev, ino: st.ino };
  }
  return { ok: true, folder };
}
// Is `dirPath` the folder the chain walk pinned? No pin (the root is not walked) and an ino of 0 on either side (a volume that reports none) skip the compare.
function folderIs(dirPath, folder) {
  if (folder === null) return true;
  const st = fs.lstatSync(dirPath, { bigint: true });
  if (!st.isDirectory()) return false;
  if (folder.ino === 0n || st.ino === 0n) return true;
  return st.dev === folder.dev && st.ino === folder.ino;
}
// The entry's realpath, with the folder it resolved into, or null. ONE realpath of the entry: the caller takes the entry's identity from the path returned here,
// never from a second resolution of the name (T-29nj-1). The folder is compared after its realpath is taken and before the entry's own (T-29qn-1).
function resolveInsideFolder(p, root) {
  try {
    if (path.relative(root, p) === '') return { real: fs.realpathSync.native(p), realFolder: null, folder: null };
    const chain = folderChainPin(p, root);
    if (!chain.ok) return null;
    const realFolder = fs.realpathSync.native(path.dirname(p));
    if (!folderIs(realFolder, chain.folder)) return null;
    const real = fs.realpathSync.native(p);
    return real !== realFolder && isContained(real, realFolder) ? { real, realFolder, folder: chain.folder } : null;
  } catch { return null; }
}
function identityOf(st) { // dev and ino as bigint, so a 64-bit file id is never rounded
  return st.isFile() ? { kind: 'file', dev: st.dev, ino: st.ino } : { kind: 'dir', dev: st.dev, ino: st.ino };
}
// (T-76, 29nj) The entry's kind and identity. A plain entry: its one lstat. A link: the path resolveInsideFolder resolved (taken once), read by an lstat that must
// say regular file or directory (a link there is refused). Never a second stat of the name, so a link retargeted after the realpath is not the file read.
// T-29qn-1: a link's folder is compared again after that lstat, so a swap made between the resolution and the lstat is refused as well.
function entryIdentity(p, root) {
  try {
    const lst = fs.lstatSync(p, { bigint: true });
    if (!lst.isSymbolicLink() && !lst.isFile() && !lst.isDirectory()) return null;
    if (!lst.isSymbolicLink()) {
      if (root != null && resolveInsideFolder(p, root) === null) return null;
      return identityOf(lst);
    }
    const resolved = root != null ? resolveInsideFolder(p, root) : { real: fs.realpathSync.native(p), realFolder: null, folder: null };
    if (resolved === null) return null;
    const rst = fs.lstatSync(resolved.real, { bigint: true });
    if (!rst.isFile() && !rst.isDirectory()) return null;
    if (resolved.realFolder !== null && !folderIs(resolved.realFolder, resolved.folder)) return null;
    return identityOf(rst);
  } catch { return null; }
}
function repoEntryKind(p, root) { // 'file' | 'dir' | null, decided WITHOUT opening p
  const id = entryIdentity(p, root);
  return id === null ? null : id.kind;
}
// The opened handle is the entry the check took (T-76). ino 0 on either side (a volume that reports none) skips the compare, as the name check did.
function sameHandle(fst, id) {
  if (fst.ino === 0n || id.ino === 0n) return true;
  return fst.dev === id.dev && fst.ino === id.ino;
}
function readRepoFileBounded(file, root, maxBytes, prefixOnly) {
  const id = entryIdentity(file, root);
  if (id === null || id.kind !== 'file') return null;
  let fd;
  try {
    // THE LIMIT (T-29nj-1; the reader's own statement). Closed: a file or link swapped or retargeted after its identity was taken is refused by the compare
    // below. NOT closed: a timed multi-swap of a FOLDER in the chain, back and forth around the kind check and this open. Node has no handle-relative open (no
    // *at() call), and /proc/self/fd exists on Linux only (measured in TheColliery/scratchpad/dispatch/29np-t82-answer.md). Also not closed: a swap of the
    // resolved file's own name before its identity is read, which is the window a plain file has.
    fd = fs.openSync(file, REPO_READ_FLAGS);
    if (!sameHandle(fs.fstatSync(fd, { bigint: true }), id)) return null; // T-76: the name changed between the check and the open; refused, never read
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return null;
    if (st.size > maxBytes && !prefixOnly) return null;
    const want = Math.min(st.size, maxBytes);
    const buf = Buffer.alloc(want);
    let got = 0;
    while (got < want) {
      const n = fs.readSync(fd, buf, got, want - got, got);
      if (n === 0) break;
      got += n;
    }
    return buf.toString('utf8', 0, got);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
  }
}

// One BOM- and comment-tolerant JSONC read. Strips // and /* */ comments outside
// strings: the string alternative consumes an escaped char (\\.) or any
// non-quote/non-backslash char, so a value ending in \\ terminates the string
// correctly instead of leaking escape state into the next token (which would
// mis-strip a later //-containing string → silent revert).
// `root` = the project root for a repo-derived config, null for the global one (CWK-137).
function readCfgFile(file, root) {
  return readCfgResult(file, root).cfg;
}

function stripJsonc(content, counter) {
  const n = content.length;
  let out = '';
  let from = 0; // start of the text not yet copied to out
  let i = 0;
  let steps = 0;
  while (i < n) {
    steps++;
    const c = content[i];
    if (c === '"') {
      // a string runs to its first unescaped quote, or to the end of the input; it is kept whole
      i++;
      while (i < n) {
        steps++;
        if (content[i] === '\\') i += 2;
        else if (content[i++] === '"') break;
      }
      continue;
    }
    if (c === '/' && content[i + 1] === '/') {
      out += content.slice(from, i);
      i += 2;
      while (i < n) {
        steps++;
        const d = content[i];
        if (d === '\n' || d === '\r' || d === '\u2028' || d === '\u2029') break;
        i++;
      }
      from = i;
      continue;
    }
    if (c === '/' && content[i + 1] === '*') {
      let j = i + 2;
      while (j < n && !(content[j] === '*' && content[j + 1] === '/')) { steps++; j++; }
      if (j >= n) break; // unclosed: the rest of the input is kept as it is
      out += content.slice(from, i);
      i = j + 2;
      from = i;
      continue;
    }
    i++;
  }
  out += content.slice(from);
  if (counter) counter.steps += steps;
  return out;
}
// UMB-174 (b) + R6 AMENDMENT 2: the same read, plus WHY a config that exists was not
// used, so the conductor can say so on its one sanctioned SessionStart line instead of
// staying silent. `reason` is one of the flock's four, or null:
//   'malformed JSON'    -- JSON.parse threw (a leading U+FEFF is stripped BEFORE the
//                          parse, RFC 8259 §8.1; PS 5.1 writes one whenever asked for UTF-8)
//   'not a JSON object' -- valid JSON that is not a plain object ([1], "x", 3, null)
//   'a directory'       -- the candidate is a directory (or a contained link to one)
//   'unreadable'        -- the OS denied the read: EACCES, or EPERM (a Windows ACL denial)
// null = read and used, or absent, or REFUSED by the CWK-137 reader (a link out of the
// root, over MAX_CONFIG_BYTES, a FIFO or device): those stay SILENT by the head's ruling
// (a new reason for them is a flock-wide question, returned to main). The fs error is
// keyed on its CODE, never its message (node/runtime.md §7). The SELECTION is unchanged:
// every caller already skips a null cfg exactly as before.
function readCfgResult(file, root) {
  let raw;
  try { raw = readRepoFileBounded(file, root, MAX_CONFIG_BYTES); } catch { raw = null; }
  if (raw === null) return { cfg: null, reason: cfgRefusalReason(file, root) };
  let parsed;
  try {
    const content = raw.replace(/^\uFEFF/, '');
    const cleanJson = stripJsonc(content);
    parsed = JSON.parse(cleanJson);
  } catch { return { cfg: null, reason: 'malformed JSON' }; }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { cfg: parsed, reason: null };
  return { cfg: null, reason: 'not a JSON object' };
}

// Why readRepoFileBounded gave nothing back -- consulted ONLY on that failure path, so a
// config that reads cleanly costs no extra syscall. A second open is made only for a
// regular, contained file, so a FIFO is still never opened.
// R12 (CodeQL #74-#79, js/file-system-race): this function holds NO fs call on `file`. The
// path checks live in cfgPlacement and the open in cfgOpenVerdict, the way readRepoFileBounded
// leans on repoEntryKind. What makes the alerts' pattern go away is that SPLIT: no path
// check shares a function with the open (by the query's source it pairs a check and an
// open of one path only inside one function). Only the next push's code-scanning list shows
// whether they clear.
function cfgRefusalReason(file, root) {
  const where = cfgPlacement(file, root);
  if (where === 'a directory' || where === 'unreadable') return where;
  return where === 'file' ? cfgOpenVerdict(file) : null;
}

// Where the config candidate sits, decided WITHOUT opening it: 'a directory' | 'unreadable'
// (lstat itself was denied) | 'file' (a regular, contained file: worth one probe open) | null.
function cfgPlacement(file, root) {
  let lst;
  try { lst = fs.lstatSync(file); } catch (e) { return cfgDenied(e) ? 'unreadable' : null; }
  const kind = repoEntryKind(file, root);
  if (kind === 'dir') return 'a directory';
  if (kind === 'file') return 'file';
  // A Windows ACL read-deny makes realpathSync.native on the FILE throw EPERM (measured:
  // lstat and stat succeed, realpath and open do not), so repoEntryKind cannot place it.
  // A plain file (never a link) lives where its parent directory does, so containment is
  // checked through the PARENT's realpath instead -- a link out of the root, a FIFO or a
  // device still falls through to silence.
  if (!lst.isFile()) return null;
  try {
    const dirReal = fs.realpathSync.native(path.dirname(file));
    if (root != null && !isContained(path.join(dirReal, path.basename(file)), fs.realpathSync.native(root))) return null;
  } catch { return null; }
  return 'file';
}
function cfgDenied(e) { return !!(e && (e.code === 'EACCES' || e.code === 'EPERM')); }

// The probe open: it exists only to learn the OS verdict (errno EACCES/EPERM); an open that
// succeeds is closed unread and the verdict is silent (the bound refused it, over
// MAX_CONFIG_BYTES). A denied open may belong to a non-file swapped in after the path checks
// (a mode-0 FIFO), so statSync decides: it follows a link, so a link to an unreadable regular
// file still reads 'unreadable', and a FIFO (swapped in, or behind a link) stays silent. The
// worst a further race can do is change one advisory line. The two R12 outcome tests in
// hooks.test.mjs (in-root link, mode-0 FIFO swap) pin this.
function cfgOpenVerdict(file) {
  let fd;
  try { fd = fs.openSync(file, REPO_READ_FLAGS); } catch (e) {
    if (!cfgDenied(e)) return null;
    try { return fs.statSync(file).isFile() ? 'unreadable' : null; } catch { return null; }
  }
  try { fs.closeSync(fd); } catch {}
  return null;
}

// Two-level cached read of .coalmine.json: the global ~/.claude/.coalmine.json
// overlaid per key by the project config (project wins). Per-project config
// now lives under an agent dir (namespace campaign #69+#39, owner-designated
// 2026-08-08) — see `projectConfigPath`'s own header above for the full read
// order and the two LEGACY fallbacks it still honors (UMB-133).
// __proto__/constructor/prototype keys are dropped at merge (an untrusted
// project config must not pollute the prototype). Cached — one disk pass per
// invocation (Phoenix #3: budget the work, not the process).
// SAFER-VALUE-WINS GUARD (corrected 2026-07-09 — the old blanket "no guard
// needed, unlike CoalWash" verdict was HALF-WRONG): `updateMode` IS read by a
// hook (the conductor) and drives a real consent escalation (an 'auto' check
// spends tokens + networks unsolicited) — an untrusted project config must not
// be able to flip an explicit global 'off' up to 'auto'. Guarded below,
// mirroring CoalWash's mergeSafety (config-load.mjs). `autoFixMode` joined the
// merge at 16f (CWK2-044 row 17): the AGENT still reads it itself, so the merge
// clamps what the HOOKS compute and EMIT (autoFixLine, in the conductor and the stop hook) and the skill text
// applies the same rule to the agent's own read -- a MITIGATION, never "closed"
// (hooks-safety.md section 9, THE CEILING). A project value may only LOWER it.
// TWO DEFECTS CLOSED (board #112, 2026-08-13 — audited CoalWash's current
// `mergeSafety`/config-load.mjs and CoalBoard's current
// hooks/coalboard-conductor.js SAFER_ENUM before writing this, per
// hooks-safety.md §9's own warning that its exemplar shipped this exact hole):
// (1) an ABSENT global was treated as "project free" (`!globalCfg` skipped the
// clamp entirely) — the common case, since most users never write a global
// config — so a project-only .coalmine.json could set 'auto' unchallenged.
// Fixed: an absent/unset global now reads as its SCHEMA DEFAULT
// (scripts/lib/config-schema.mjs — not imported here, Phoenix #2 zero-dep,
// mirrored the same way CoalBoard's own SAFER_ENUM carries its `default`
// inline), never "anything goes". (2) CW H5 case-fold bug: `order.indexOf`
// compared raw case, so a project value in a different case than the
// lowercase enum (e.g. 'AUTO') missed the lookup (-1), fell through `continue`,
// and won through the earlier shallow-merge unclamped. Fixed: both sides are
// lowercased before the lookup.
// THREE MORE KEYS CLOSED (board #113, 2026-08-13 — board #112's own named
// next-touch set): `enableConductor`/`rotCanaryMode`/`disabledCanaries` were
// entirely unclamped — a project config could silently re-enable a
// globally-disabled canary or the whole conductor. `enableConductor` is a
// boolean-as-enum-of-two (`[false, true]`, false = safest); `fold()` below
// passes a non-string through unchanged instead of stringifying it, so a
// boolean pair compares correctly (a raw `.toLowerCase()` on `false` would
// still technically work via implicit String() coercion, but the OLD
// `order.indexOf(String(v).toLowerCase())` shape compared a STRING against
// an array of actual booleans and would silently never match — this is the
// bug the dispatch warned about, not a hypothetical). `rotCanaryMode` is a
// plain 3-value string enum, same shape as `updateMode`.
// LEGACY-ALIAS ESCALATION (found auditing the read sites, not assumed):
// `enableConductor`/`rotCanaryMode`/`disabledCanaries` each have a legacy
// alias (`conductor`/`mode`/`disable`) read independently at every call
// site. A clamp that only ever writes the NEW key name leaves the legacy
// field exactly as the plain shallow-merge left it — unclamped — so a
// project expressing its escalation through the OLD key name alone sails
// through untouched, regardless of what the new-key clamp does. Two
// different read-site shapes need two different closes:
//   - rotCanaryMode/mode and disabledCanaries/disable read as "prefer the
//     new key if defined, else the legacy one" (`cfg.X !== undefined ? cfg.X
//     : cfg.legacyX`) — so the clamp resolves EACH SIDE's effective value
//     through that same fallback (via/viaArr below) before comparing, and
//     writes the clamped result into the CANONICAL (new) key name only; the
//     read site's own preference-for-new-when-defined then makes the legacy
//     field's stale content moot.
//   - enableConductor/conductor reads as `cfg.enableConductor === false ||
//     cfg.conductor === false` — an OR over BOTH raw fields independently,
//     not a preference chain. Writing only the new key would leave a
//     project's raw `conductor: true` unclamped and able to flip the OR
//     back to false=false=not-disabled when global's actual stance (via
//     either name) was false. So this key's clamp result is mirrored into
//     BOTH `merged.enableConductor` and `merged.conductor`. NOT blanket
//     harmless for the preference-chain keys too, one named shape (INSPECT,
//     board #113 findings-back): a SINGLE project object setting BOTH names
//     to OPPOSITE values (`{enableConductor:true, conductor:false}`, no
//     global) had the legacy `conductor:false` win pre-clamp (OR sees a
//     literal false, disables) and now sees the mirror's `true` instead
//     (OR sees two trues, enables) — the mirror overwrites the user's own
//     self-contradictory legacy value with the canonical field's winning
//     result. No security consequence (the no-config baseline is already
//     enabled; nothing escalates past an explicit GLOBAL choice, which is
//     what this guard exists to defend), but "harmless" overstated this one
//     self-contradictory-input shape.
function fold(v) { return typeof v === 'string' ? v.toLowerCase() : v; } // pass booleans through unchanged
function via(obj, key, legacyKey) { // effective scalar value for `key`, preferring the new name (matches every read site's own `!== undefined` chain)
  if (!obj) return undefined;
  if (obj[key] !== undefined) return obj[key];
  return legacyKey ? obj[legacyKey] : undefined;
}
function viaArr(obj, key, legacyKey) { // same preference, array-shaped (for UNION keys)
  if (!obj) return undefined;
  if (Array.isArray(obj[key])) return obj[key];
  if (legacyKey && Array.isArray(obj[legacyKey])) return obj[legacyKey];
  return undefined;
}
// The project's value for `key` (and its legacy alias) is unusable: restore what the GLOBAL layer
// said under each name, or remove the name so every read site falls to its own default.
function dropProject(merged, globalCfg, key, legacy) {
  for (const name of legacy ? [key, legacy] : [key]) {
    if (globalCfg && globalCfg[name] !== undefined) merged[name] = globalCfg[name];
    else delete merged[name];
  }
}
const SAFER_ENUM = {
  updateMode: { order: ['off', 'remind', 'ask', 'auto'], default: 'ask', unknown: 'off' },
  enableConductor: { order: [false, true], default: true, legacy: 'conductor', unknown: false }, // index 0 = safest; default = config-schema.mjs's declared factory default (README Configure table)
  rotCanaryMode: { order: ['off', 'manual', 'auto'], default: 'auto', legacy: 'mode', unknown: 'off' },
  // scanEverything (CWK-057): boolean-as-enum-of-two, same shape as enableConductor but the
  // OPPOSITE polarity — here `true` is the LOUDER side (every scope cut off = more files
  // scanned = more tokens), so index 0 is `false`. §9's blast test decides the direction, not
  // the key's name: a clone-borne project config forcing a full scan is exactly the escalation
  // the clamp exists to stop. The owner's own GLOBAL `true` is UNAFFECTED — the loop below
  // `continue`s when the project expressed no opinion, so a project file's SILENCE can never
  // clamp a global away; only a project that sets the key is constrained, and it may still
  // QUIETEN (`true`→`false`). No legacy alias: the key is new, it has never shipped under
  // another name.
  scanEverything: { order: [false, true], default: false, unknown: false },
  // autoFixMode (16f, CWK2-044 row 17; the chief's ruling (a)): `safe` (auto-apply fixes) is the LOUDEST value, so index 0 is `off`. A project config may only move it toward
  // safer, `safe` counts only from the user's own global config, and an absent global is the schema default `interactive` (not "anything goes"). No legacy alias.
  autoFixMode: { order: ['off', 'interactive', 'safe'], default: 'interactive', unknown: 'interactive' },
};
// The user's own GLOBAL config, canonicalized once right after it is read: a value in
// any letter case, or a quoted boolean, becomes the known member; a value outside the enum (a
// typo) becomes `unknown`, so a mistyped off switch never reads as consent to act; null reads as
// absent. Each NAME (key and legacy) is folded in place, never merged into one.
function canonGlobal(cfg) {
  if (!cfg) return cfg;
  const out = { ...cfg };
  for (const [key, { order, unknown, legacy }] of Object.entries(SAFER_ENUM)) {
    for (const name of legacy ? [key, legacy] : [key]) {
      const v = out[name];
      if (v === undefined) continue;
      if (v === null) { delete out[name]; continue; }
      const s = typeof v === 'object' ? '' : String(v).toLowerCase();
      const hit = order.findIndex((m) => String(m) === s);
      out[name] = hit === -1 ? unknown : order[hit];
    }
  }
  for (const name of ['disabledCanaries', 'disable']) {
    if (out[name] === null) delete out[name];
    else if (typeof out[name] === 'string') out[name] = [out[name]]; // one name written without the brackets
  }
  return out;
}
// UNION-MERGE KEYS (hooks-safety.md section 9): a strArr key here is QUIETEN-only —
// more entries can only REDUCE what a hook acts on, never escalate spend/consent — so
// the project layer may ADD to the global layer's list, never silently drop an entry
// from it by replacing the whole array. scanExcludePaths is a scan-scope exclude: a
// project adding its own lab-tooling fragment must not erase a global one.
// PRECONDITION for any key added here: its factory default must be the EMPTY array.
// disabledCanaries (board #113): more entries = more disabled = quieter, the same
// QUIETEN-only direction — a project clearing the array must not silently re-enable
// what an explicit global disabled. `lower: true` here mirrors config-schema.mjs's own
// declared normalization for this key (enforced by the CLI on write, NOT by a
// hand-edited JSON file) — folded here so the read sites' `disabled.includes('rot-canary')`
// (a raw, case-sensitive check) can't be defeated by a stray "ROT-CANARY" in either layer.
const UNION_ARRAY_KEYS = {
  scanExcludePaths: { default: [] },
  disabledCanaries: { default: [], lower: true, legacy: 'disable' },
};
// The auto-scan caps are NUMERIC and clamp BY DIRECTION (see loadCfg). The defaults
// are config-schema.mjs's declared factory defaults, and they are the ceiling when no valid global
// number is set. A project value may only LOWER a cap or slice, never raise it above that ceiling.
const CAP_DEFAULTS = { autoScanFileCap: 10, autoScanFileCapSlice: 5 };
const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);
// UMB-133 findings-back (INSPECT MEDIUM-1): loadCfg takes an OPTIONAL base — the directory the
// project-config walk starts from. No argument = `process.cwd()`, exactly as before: that is the
// rot-canary-touch/-stop call shape (PostToolUse/Stop, whose cwd semantics are not this unit's
// subject) and it must stay behaviour-identical. Only the conductor's AG and Gemini adapters pass
// one — their hook process does NOT run in the workspace, so reading the project config from
// `process.cwd()` there read a different project than the one the adapter reports on.
// The cache is ONE entry keyed to the resolved base (`null` = the process cwd): asking for a
// different base recomputes and replaces it, so a second base is never served the first base's
// config; alternating bases thrash (one recompute each, still correct) rather than go stale.
let _cfg;
let _cfgBase;
function loadCfg(base) {
  const key = base === undefined ? null : path.resolve(base);
  if (_cfg !== undefined && _cfgBase === key) return _cfg;
  _cfgBase = key;
  _cfg = null;
  try {
    const globalRaw = readGlobalCfg();
    const globalCfg = canonGlobal(globalRaw);
    const projRoot = findGitRoot(base === undefined ? process.cwd() : base);
    const projectCfg = readCfgFile(projectConfigPath(projRoot), projRoot);
    if (globalCfg || projectCfg) {
      const merged = {};
      for (const src of [globalCfg, projectCfg]) {
        if (!src) continue;
        for (const key of Object.keys(src)) {
          if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
          merged[key] = src[key];
        }
      }
      // Constrain whenever the PROJECT sets the key (via either name) — an
      // absent global is its schema default, never "no preference to
      // defend" (board #112). Case-fold both sides before the ordered
      // lookup so a differently-cased project value cannot dodge the clamp
      // (the CW H5 shape); fold() passes non-strings through, so a boolean
      // enum compares correctly too (board #113).
      for (const [key, { order, default: def, legacy }] of Object.entries(SAFER_ENUM)) {
        const projectVal = via(projectCfg, key, legacy);
        if (projectVal === undefined) continue; // project expressed no opinion via either name
        const globalVal = via(globalCfg, key, legacy);
        const globalValue = globalVal !== undefined ? globalVal : def;
        const gi = order.indexOf(fold(globalValue)); // canonGlobal left only members (or nothing), so this is never -1
        const pi = order.indexOf(fold(projectVal));
        if (pi === -1) {
          // R13 / CWK-158 item 1 + CWK-141 (1): an unknown or ill-typed PROJECT value (null, a
          // string outside the enum, a number) is DROPPED -- it reads as ABSENT, so the global
          // (or the schema default) decides. It used to `continue` and leave the raw junk in the
          // shallow merge, which defeated an explicit global off/false on every consent gate.
          dropProject(merged, globalCfg, key, legacy);
          continue;
        }
        // Store the CANONICAL member (order[i]), never the raw-cased winner: a
        // consumer that trusts the merge output and compares with strict === --
        // rotCanaryMode's `mode === 'off' || mode === 'manual'` in rot-canary-stop.js/
        // touch.js does exactly this, unlike updateMode's own consumer, which
        // happens to .toLowerCase() defensively -- would silently fail to
        // recognize a legitimately-entered 'OFF' as 'off', the same storage trap
        // CoalWash's own K1 finding already named ("compared the folded spelling
        // but stored the RAW one"). Caught here before this shipped (board #113).
        const result = order[pi <= gi ? pi : gi]; // project may not be LOUDER than the (explicit-or-default) global
        merged[key] = result;
        if (legacy) merged[legacy] = result; // mirror so an OR-shaped read site (enableConductor/conductor) can't be fooled by a stale legacy field
      }
      // autoFixNote is derived below, never read from a config: a config that supplies one would otherwise reach autoFixLine() unchanged.
      delete merged.autoFixNote;
      // 16f row 17: what the merge decided for autoFixMode, for autoFixLine() in the conductor and the stop hook. Only when a config sets the key at all.
      try {
        const spec = SAFER_ENUM.autoFixMode;
        const gRaw = globalRaw ? globalRaw.autoFixMode : undefined;
        const pRaw = projectCfg ? projectCfg.autoFixMode : undefined;
        if (gRaw !== undefined || pRaw !== undefined) {
          const m = fold(merged.autoFixMode);
          const mode = spec.order.includes(m) ? m : spec.default; // an unknown value (a junk GLOBAL, an absent one) reads as the schema default
          const pValid = pRaw !== undefined && spec.order.includes(fold(pRaw));
          const gValid = gRaw !== undefined && spec.order.includes(fold(gRaw));
          const lowered = pValid && fold(pRaw) !== mode ? String(fold(pRaw)) : '';
          const from = pValid && !lowered ? 'project' : gValid && fold(gRaw) === mode ? 'global' : 'default';
          Object.defineProperty(merged, 'autoFixNote', { value: { mode, from, lowered, ignored: pRaw !== undefined && !pValid }, enumerable: false }); // not a config key: the conductor and the stop hook format it (autoFixLine)
        }
      } catch {}
      // A cloned repository's project config may LOWER autoScanFileCap and
      // autoScanFileCapSlice, never raise them above the user's own global value (or above
      // CAP_DEFAULTS when no valid global number is set). A project value that is not a finite
      // number is DROPPED, so the global layer (or the default) decides. Reaches every read.
      for (const [key, def] of Object.entries(CAP_DEFAULTS)) {
        const projectVal = projectCfg ? projectCfg[key] : undefined;
        if (projectVal === undefined) continue; // project expressed no opinion
        if (!isFiniteNum(projectVal)) { dropProject(merged, globalCfg, key, null); continue; }
        const globalVal = globalCfg ? globalCfg[key] : undefined;
        const ceiling = isFiniteNum(globalVal) ? Math.max(1, Math.floor(globalVal)) : def;
        merged[key] = Math.min(Math.max(1, Math.floor(projectVal)), ceiling);
      }
      // Same effective-value resolution as SAFER_ENUM above (via either the
      // new or legacy key name), but the safer direction for an array is
      // UNION (dedup), not "pick one side" — either side may add.
      for (const [key, { default: def, lower, legacy }] of Object.entries(UNION_ARRAY_KEYS)) {
        const projectArr = viaArr(projectCfg, key, legacy);
        if (projectArr === undefined) {
          // R13 / CWK-158 item 1: a project value that is PRESENT but not an array (null, a string,
          // a number) used to survive the merge raw and replace the owner's global list; it is
          // dropped now -- the global list (or the default) stands.
          if (projectCfg && (projectCfg[key] !== undefined || (legacy && projectCfg[legacy] !== undefined))) dropProject(merged, globalCfg, key, legacy);
          continue; // otherwise the project expressed no opinion via either name
        }
        const globalArr = viaArr(globalCfg, key, legacy) ?? def; // absent global = its schema default ([]), never "nothing to union"
        const foldFn = lower ? fold : (v) => v;
        const result = [...new Set([...globalArr, ...projectArr].map(foldFn))];
        merged[key] = result;
        if (legacy) merged[legacy] = result;
      }
      // Unconditional normalization, independent of the union branch above:
      // a global-only or project-only disabledCanaries/disable array (the
      // OTHER side never touched it, so the union guard's `continue` never
      // ran) still needs case-folding — config-schema.mjs's `lower: true`
      // is enforced by the CLI on write, not by a hand-edited file, and the
      // read sites' `.includes('rot-canary')` checks are case-sensitive.
      for (const k of ['disabledCanaries', 'disable']) {
        if (Array.isArray(merged[k])) merged[k] = merged[k].map(fold);
      }
      _cfg = merged;
    }
  } catch {}
  return _cfg;
}
// </coalmine-shared: node-config>
// <coalmine-shared: debug-hatch> — synced from hooks/_shared/debug-hatch.js by build-plugin; edit the partial, not this block
// Debug hatch (CWK3-007 stage 1): an opt-in diagnostic record for a fail-silent hook. OFF unless COALMINE_DEBUG is set.
// A hook that crashed, a hook whose guard refused and a hook that found nothing are otherwise indistinguishable from outside
// (hooks-safety.md §4.1). This partial is copied into each hook by build-plugin (region 'debug-hatch'); it stays self-contained.
// Writes go to one file and its one rotated copy under ~/.claude/coal/coalmine/, never stdout or stderr, and nothing it records can carry a payload value:
// every field passes hatchClean, so a path, a newline or free text becomes the word 'redacted'.
const HATCH_ON = !!process.env.COALMINE_DEBUG;
const HATCH_MAX_BYTES = 256 * 1024;
const HATCH_FILE = 'debug-hatch.jsonl';
const HATCH_OLD = 'debug-hatch.1.jsonl';
const HATCH_SAFE = /^[A-Za-z0-9_.:-]{1,64}$/;
const HATCH_OPEN_FLAGS = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT
  | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);
function hatchDir() { const h = homeDir(); return h ? path.join(h, '.claude', 'coal', 'coalmine') : null; }
function hatchClean(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 'redacted';
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string' && HATCH_SAFE.test(v)) return v;
  return 'redacted';
}
function hatch(ev, fields) {
  if (!HATCH_ON) return;
  try {
    const rec = Object.assign({}, fields || {}, {
      timestamp: new Date().toISOString(),
      severity: ev === 'crash' ? 'ERROR' : 'INFO',
      hook: path.basename(__filename, '.js'),
      plat: process.platform,
      node: process.version,
      ev,
    });
    for (const k of Object.keys(rec)) rec[k] = hatchClean(rec[k]);
    const line = JSON.stringify(rec) + '\n';
    const dir = hatchDir();
    if (!dir) return;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const live = path.join(dir, HATCH_FILE);
    let size = 0;
    try {
      const st = fs.lstatSync(live);
      if (!st.isFile()) return;
      size = st.size;
    } catch (e) { if (!e || e.code !== 'ENOENT') return; }
    // Rotate BEFORE the write that would cross the bound: the newest lines always survive, and the two files together stay under 2 x the bound.
    if (size + Buffer.byteLength(line) > HATCH_MAX_BYTES) fs.renameSync(live, path.join(dir, HATCH_OLD));
    let fd;
    try {
      fd = fs.openSync(live, HATCH_OPEN_FLAGS, 0o600);
      if (!fs.fstatSync(fd).isFile()) return;
      fs.writeSync(fd, line);
    } finally {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* already closed */ } }
    }
  } catch { /* the hatch never throws: a diagnostic must not take the host down */ }
}
function hatchGuard(name) { hatch('guard', { guard: name }); return undefined; }
function hatchCrash(e) {
  if (!HATCH_ON) return;
  try {
    const base = path.basename(__filename);
    const fields = { err: e && e.name, at: 'unknown' };
    if (e && typeof e.code === 'string') fields.code = e.code;
    // The first frame naming THIS hook: basename and line only, so no directory and no message text reach the record.
    const stack = e && typeof e.stack === 'string' ? e.stack : '';
    for (const ln of stack.split('\n')) {
      if (!/^\s+at /.test(ln)) continue;
      const i = ln.indexOf(base + ':');
      if (i === -1) continue;
      const m = /^(\d{1,7})/.exec(ln.slice(i + base.length + 1));
      if (m) { fields.at = base + ':' + m[1]; break; }
    }
    hatch('crash', fields);
  } catch { /* swallowed: see hatch() */ }
}
// </coalmine-shared: debug-hatch>
// <coalmine-shared: debug-hatch-sweep> — synced from hooks/_shared/debug-hatch-sweep.js by build-plugin; edit the partial, not this block
// Debug hatch collector (CWK3-007 stage 1, c61). Synced into the Stop hook ONLY, below its 'debug-hatch' region (hatchDir, HATCH_FILE, HATCH_OLD)
// and its 'node-config' region (readCfgFile). Each file has its own try, and the whole swallows: a collector that throws must never take the
// host down (Phoenix #4). It removes the hatch's own two files once they are older than tempSweepStaleDays in the GLOBAL config (7 unless set).
// It runs whether COALMINE_DEBUG is set or not, and it never depends on the temp folder or the canary's mode: sweepStale calls it first.
// The days are read only once a file is found, so a machine with no hatch file pays no config read.
// A project file arrives with a clone, so it has no say over a file in the user's home (hooks-safety.md §9, a removal edge): global value, else the factory 7.
function hatchStaleDays() {
  const cfg = readGlobalCfg();
  const v = cfg && cfg.tempSweepStaleDays;
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(1, Math.floor(v)) : 7;
}
function sweepHatch() {
  try {
    const dir = hatchDir();
    if (!dir) return;
    let staleMs = null;
    for (const name of [HATCH_FILE, HATCH_OLD]) {
      try {
        const file = path.join(dir, name);
        const st = fs.lstatSync(file);
        if (!st.isFile()) continue; // a link or a folder is not the hatch's file: leave it
        if (staleMs === null) staleMs = hatchStaleDays() * 24 * 60 * 60 * 1000;
        if (Date.now() - st.mtimeMs > staleMs) fs.unlinkSync(file);
      } catch { /* this file stays; the other one is still tried */ }
    }
  } catch { /* the collector never throws */ }
}
// </coalmine-shared: debug-hatch-sweep>
// <coalmine-shared: markers> — synced from hooks/_shared/markers.js by build-plugin; edit the partial, not this block
// R14 / CWK-158 item 8 (CSV-4, CSV-6, CSV-7, B-u1-L6): the per-session temp markers
// (.touched .smells .scanned .memmoved) used to sit FLAT in os.tmpdir(), where on a shared
// POSIX /tmp another user can plant a symlink (the .scanned write followed it) or a FIFO (a
// blocking readFileSync hung the Stop hook, WSL exit 124). They now live in the owner-only
// <tmpdir>/coalmine/ subdir the conductor and the sweep throttle already use, and are
// read and written only through the helpers below:
//   - the dir is accepted ONLY if it is a real directory (not a link), owned by this user and
//     not group/other-writable (POSIX; fs.getuid is absent on Windows, where %TEMP% is per-user).
//     A dir somebody else made is refused: the marker functions return null/false and the
//     hook degrades to "no marker" (fail-silent), never writes into it.
//   - READ = O_NONBLOCK open, fstat must be a regular file, size bounded (the
//     readRepoFileBounded shape), so a FIFO or device cannot block and a huge file cannot
//     be slurped.
//   - WRITE = append with O_NOFOLLOW + fstat regular (the log-style .touched/.smells), a
//     wx temp + rename (the whole-value .scanned), or wx create (the write-once .memmoved).
// RESIDUALS, named: Windows has no O_NOFOLLOW/O_NONBLOCK, but its temp dir is per-user and
// a FIFO cannot be planted; a dir pre-created by THIS user with loose bits is refused, not
// tightened.
const MARKER_MAX_BYTES = 1024 * 1024; // a .touched/.smells list is one short line per edited file
const MARKER_READ_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0);
function markerDirPath() { return path.join(os.tmpdir(), 'coalmine'); }
function ensureMarkerDir() {
  const dir = markerDirPath();
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = fs.lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
    if (typeof process.getuid === 'function') {
      if (st.uid !== process.getuid() || (st.mode & 0o022) !== 0) return null;
    }
    return dir;
  } catch { return null; }
}
// <markerdir>/rot-canary-<sid>, or null when the dir is not trustworthy. `sid` is already
// allowlisted by the caller (/^[A-Za-z0-9_-]+$/), so it cannot traverse out of the dir.
function markerBase(sid) {
  const dir = ensureMarkerDir();
  return dir ? path.join(dir, `rot-canary-${sid}`) : null;
}
// A batch is acknowledged by the LENGTH in bytes of the .touched text the Stop hook read, never by a file time: both hooks measure it here.
function markerLength(text) { return Buffer.byteLength(text, 'utf8'); }
// The length a .scanned acknowledgement holds (`bytes <n>`), or null for any other content (an older version's time, junk).
function ackLength(text) { const m = /^bytes (0|[1-9][0-9]*)$/.exec(text); return m ? Number(m[1]) : null; }
function readMarker(file) { // text, or null when absent / not a regular file / over the bound / unreadable
  let fd;
  try {
    fd = fs.openSync(file, MARKER_READ_FLAGS, 0o600); // R14 red: mode is inert without O_CREAT; stated because the CodeQL query reads the mode argument only, never the flags
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > MARKER_MAX_BYTES) return null;
    const buf = Buffer.alloc(st.size);
    let got = 0;
    while (got < st.size) {
      const n = fs.readSync(fd, buf, got, st.size - got, got);
      if (n === 0) break;
      got += n;
    }
    return buf.toString('utf8', 0, got);
  } catch { return null; } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
  }
}
// </coalmine-shared: markers>
// <coalmine-shared: markers-write> — synced from hooks/_shared/markers-write.js by build-plugin; edit the partial, not this block
// R14 red: the existence-check and atomic-write half of the marker helpers, synced into the STOP hook only (the touch hook uses
// neither; an unused function there is a CodeQL js/unused-local-variable alert).
function markerExists(file) { // lstat: a link or FIFO is "present" as an entry, but readMarker will refuse it
  try { fs.lstatSync(file); return true; } catch { return false; }
}
// The cleanup runs only once THIS call's exclusive create has succeeded: a create that fails with EEXIST made nothing,
// so the name belongs to someone else (an earlier run, or a planted file) and must survive the failure.
function writeMarkerAtomic(file, text) { // wx temp in the same dir, then rename over the entry (replaces a planted link, never writes through it)
  const tmp = `${file}.${process.pid}.tmp`;
  let made = false;
  try {
    const fd = fs.openSync(tmp, 'wx', 0o600);
    made = true;
    try { fs.writeSync(fd, text); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
    return true;
  } catch {
    if (made) { try { fs.unlinkSync(tmp); } catch {} }
    return false;
  }
}
// The sweep stamp: the same exclusive create, then a rename over the marker. Same rule as writeMarkerAtomic: the stamp is
// removed only when this call's create made it, so a per-pid name another run or a planted file holds is never removed.
function claimSweepStamp(stamp, marker) {
  let made = false;
  try {
    const fd = fs.openSync(stamp, 'wx', 0o600);
    made = true;
    fs.closeSync(fd);
    fs.renameSync(stamp, marker);
    return true;
  } catch {
    if (made) { try { fs.unlinkSync(stamp); } catch {} }
    return false;
  }
}
// </coalmine-shared: markers-write>

// Heuristic user-language detection: explicit .coalmine.json override first, then
// env locale, then regional characters in project docs (per hooks-safety.md section 5).
function detectLang() {
  try {
    const cfg = loadCfg(AG_BASE);
    if (cfg && typeof cfg.language === 'string' && Object.hasOwn(TRANSLATIONS, cfg.language.toLowerCase())) { // R14 / B-u1-L4: own keys only, so 'constructor' is not a language
      return cfg.language.toLowerCase();
    }
  } catch {}
  try {
    const langEnv = (process.env.LANG || process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANGUAGE || '').toLowerCase();
    if (langEnv.includes('th')) return 'th';
    if (langEnv.includes('ja') || langEnv.includes('jp')) return 'ja';
    if (langEnv.includes('zh') || langEnv.includes('cn')) return 'zh';
    if (langEnv.includes('es')) return 'es';

    const root = findGitRoot(projBase());
    for (const file of ['README.md', 'MEMORY.md', 'AGENTS.md']) {
      const p = path.join(root, file);
      if (fs.existsSync(p)) {
        const content = readFirstChunk(p, root);
        if (/[฀-๿]/.test(content)) return 'th';
        if (/[぀-ヿ㐀-䶿一-鿿]/.test(content)) {
          if (/[぀-ゟ゠-ヿ]/.test(content)) return 'ja';
          return 'zh';
        }
      }
    }
  } catch {}
  return 'en';
}

// Phoenix #1 (zero garbage): delete this session's temp state once the batch is
// acknowledged, and sweep rot-canary-* files older than the configured age left
// behind by sessions that never reached a second stop (crash/kill).
function cleanupSession(base) {
  for (const f of [base + '.touched', base + '.smells', base + '.scanned', base + '.memmoved']) {
    try { fs.unlinkSync(f); } catch {}
  }
}
// The days come from the GLOBAL config, and a project file may only RAISE them (hooks-safety.md §9, a removal edge):
// a cloned repo ships its own .coalmine.json, and a lower project value would widen what this sweep deletes across
// every project on the machine. Floor 1 on both layers: a raw 0 pushes the cutoff to "now", and sweepStale() runs
// BEFORE this session's own .touched/.smells/.scanned markers are read, so 0 deletes the live markers of every OTHER session (this session's own are skipped).
// A negative or fractional value skews the cutoff the same way; NaN/non-finite is ignored. Factory 7 otherwise.
function tempSweepDaysOf(cfg) {
  const v = cfg && cfg.tempSweepStaleDays;
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(1, Math.floor(v)) : null;
}
function getTempSweepStaleDays() {
  let base = 7;
  try {
    const globalDays = tempSweepDaysOf(readGlobalCfg());
    if (globalDays !== null) base = globalDays;
  } catch {}
  try {
    const projRoot = findGitRoot(projBase());
    const projectDays = tempSweepDaysOf(readCfgFile(projectConfigPath(projRoot), projRoot));
    if (projectDays !== null && projectDays > base) return projectDays;
  } catch {}
  return base;
}
function sweepStale(canaryActive, ownSid) {
  // The running session's own markers are never swept by its own stop: a list older than the sweep age is still the batch it holds.
  const isOwn = (f) => ownSid !== null && f.startsWith('rot-canary-' + ownSid + '.');
  sweepHatch();
  try {
    // The sweep reaches into the markers folder by name, so it runs only when that folder passes ensureMarkerDir's owner,
    // type and mode checks. A folder another local account made, or one left open to group or other users, is left alone.
    if (!ensureMarkerDir()) return;
    const tmp = os.tmpdir();
    // Deterministic throttle (Phoenix #8 — no randomness): the marker file's mtime
    // gates the whole-tmpdir scan to at most once per 24h on this machine. The
    // marker is a 0-byte machine-level gate, not session garbage — it is excluded
    // from the sweep, and if the OS clears tmp the next stop simply sweeps again.
    //
    // CWK-031/U8: this marker used to sit FLAT in the shared tmp ROOT under a fixed,
    // predictable name, written with the default 'w' flag — which FOLLOWS a symlink at
    // the destination (node/runtime.md §5). On Unix the shared /tmp let any local user
    // pre-plant a link at that name and have the victim's next Stop truncate the target.
    // Two changes close it, and the SHAPE is the interesting half:
    //   1. it moved into the private per-tool subdir (mode 0o700, same one the AG
    //      conductor already uses and that this function already sweeps below), plus the
    //      conductor's own lstatSync guard — mkdirSync(recursive) SILENTLY succeeds on a
    //      pre-planted symlink at markerDir, following it with the 0o700 mode NOT applied,
    //      so the dir needs a guard of its own or the file write lands through it.
    //   2. the write is per-pid-temp + renameSync, NOT the `wx` flag the sibling markers
    //      use. `wx` is correct for a WRITE-ONCE latch (rot-canary-touch.js's .memmoved,
    //      the conductor's once-per-session marker) where EEXIST IS the signal — but this
    //      marker is a 24h gate whose mtime must RE-STAMP on every sweep. Bare `wx` would
    //      fail EEXIST the moment the file exists, the catch would swallow it, the mtime
    //      would freeze, and after the first 24h the sweep would then run on EVERY stop
    //      forever. rename REPLACES a directory entry instead of writing through it, so it
    //      refuses the symlink AND keeps the overwrite semantics the throttle needs.
    //      Same-device by construction: the temp is created in the destination's own dir.
    const markerDir = path.join(tmp, 'coalmine');
    const marker = path.join(markerDir, 'rot-canary-sweep.marker');
    try {
      // lstat, not stat: it stats the LINK, never the target, so we can neither read a
      // throttle decision through a planted link nor write through one.
      //
      // The `isSymbolicLink()` arm is load-bearing, not decoration — lstat does NOT throw on
      // a link, it returns the LINK's own stat (INSPECT M1: the first version of this comment
      // claimed a planted link "reads as no marker", which is measurably false — a
      // just-created link has an mtime of ~now, so without this arm the gate takes the
      // `< 24h` branch, returns early, and the link SURVIVES while suppressing every sweep,
      // refreshable by the planter forever: no write-through, but an unbounded temp-cleanup
      // DoS, INSPECT L1). A link here is never OUR gate whatever its mtime says, so it is
      // treated as "no marker" DELIBERATELY; the check is free, the stat is already in hand.
      //
      // What that buys, stated by link TYPE rather than as one blanket claim (measured both,
      // because the over-claim is the exact defect this arm was bounced for):
      //   - ANY link type: the gate is never obeyed, so the sweep always runs. That alone
      //     closes L1 — suppression is what the DoS needed.
      //   - FILE-type link: `renameSync` below replaces the directory entry, so the link is
      //     also GONE afterwards. Self-healing, and the target is untouched (rename does not
      //     follow the link).
      //   - DIRECTORY-type link (a Windows junction, `symlink(...,'dir')`): rename onto it
      //     fails EPERM, the catch unlinks the stamp, and the sweep still runs. The link
      //     PERSISTS — never obeyed, never written through, but not self-healed. Do not
      //     restate "rename replaces it" unqualified; that is only the file-link case.
      const st = fs.lstatSync(marker);
      // a stamp dated later than now is no stamp (its age is negative): the sweep runs.
      const stampAge = Date.now() - st.mtimeMs;
      if (!st.isSymbolicLink() && stampAge >= 0 && stampAge < 24 * 60 * 60 * 1000) return;
    } catch {} // no marker yet → sweep now
    const stamp = path.join(markerDir, `.sweep-${process.pid}.tmp`);
    try {
      // `mode` applies only when mkdir CREATES the dir — it is silently a no-op if the dir
      // already exists (INSPECT N1), so this hardens the dir we make, it does not re-harden
      // one somebody else made. Not a live hole: no shipped version ever created this dir
      // without a mode (it did not exist at v3.10.0, and arrived at v3.11.0 already 0o700),
      // and both writers we ship pass it. The residual is a third party pre-creating it
      // world-writable, which we would not tighten.
      //
      // ── WHAT THAT RESIDUAL ACTUALLY BUYS AN ATTACKER (CWK-044) ───────────────────────
      // Bounds live HERE, beside the residual, so a reader who finds the hole named finds
      // its limits in the same place. PRECONDITION: another local user creates
      // <tmp>/coalmine before we do. Unreachable on Windows (%TEMP% is per-user) and on a
      // single-user box; a shared Unix host is the only place this is live.
      //
      // (a) BOUNDED WORST CASE — DENIAL and METADATA, and nothing beyond them.
      //     Denial: our sweep and/or the AG nudge can be suppressed, see (b). Cost is temp
      //     garbage accumulating (Phoenix #1) and one advisory nudge missed. No scan result
      //     changes, no file of the user's is read, written, or deleted by this.
      //     Metadata: marker EXISTENCE and MTIME — i.e. that a session ran and roughly when
      //     — plus, for the conductor's sibling marker, a djb2 hash of its session key in
      //     the FILENAME. Filenames are readable from the directory itself, so 0o600 never
      //     hid those. That key is whichever session identifier the conductor finds first,
      //     which MAY be a transcript file path rather than an opaque id, and djb2 is not a
      //     secrecy mechanism — the full precision is stated at that hook's own copy of this
      //     block; do not read "a hash" here as implying the preimage is unguessable.
      //     NOT obtainable: our marker CONTENTS (0o600 since CWK-043 — and both
      //     markers are written EMPTY, so there is nothing in them to learn); any write
      //     THROUGH a path we own (rename replaces a directory entry; `wx` refuses a
      //     pre-planted name). [R14, CSV-4/6/7: `.touched`, `.smells`, `.scanned` and `.memmoved`
      //     used to live FLAT in os.tmpdir() under /tmp's sticky bit; they now live in THIS subdir,
      //     so the residual below DOES reach them. That is why the markers region's ensureMarkerDir()
      //     refuses a dir that is not a real directory owned by this user and free of group/other
      //     write bits: a pre-created hostile dir costs the markers (fail-silent, no scan nudge),
      //     never a read of a planted FIFO or a write through a planted link.]
      //
      // (b) FORGERY / SUPPRESSION — REACHABLE, deliberately, and bounded to denial.
      //     Planting a REGULAR file here with a fresh mtime makes the throttle above read
      //     "already swept" and suppresses our sweep indefinitely. The CWK-031/U8
      //     isSymbolicLink() arm rejects a planted SYMLINK — it does NOT reject a planted
      //     regular file, and cannot: the marker carries no authenticator, so our own
      //     marker and an identical forged one are indistinguishable by construction.
      //     CONTENT forgery is vacuous (the file is empty; only existence+mtime are
      //     semantic). DELETING our marker has the opposite and harmless effect — the
      //     throttle releases and we simply sweep more often.
      //
      // (c) DELETE vs READ — NOT the same exposure; do not blur them.
      //     READ is governed by the FILE's mode: 0o600, so another user cannot read our
      //     markers. DELETE / RENAME / REPLACE is governed by the DIRECTORY's write+execute
      //     bits, which we do not control when a third party created the dir — and 0o600 is
      //     IRRELEVANT to unlink: a file's own mode never protects its directory ENTRY.
      //     MEASURED UNDER WSL2/tmpfs, non-root — NOT on this repo's dev box, where NTFS
      //     reports 666 for every file and directory so neither mode exists to test (that
      //     is why the label has to name where): dir 0500 + file 0600 → unlink FAILS, and
      //     dir 0700 + file 0400 → unlink SUCCEEDS. Two cases rather than one, because the
      //     pair isolates the causal variable — the DIRECTORY bit decides, the file mode
      //     does not participate. That asymmetry is exactly why (b) stays open while
      //     contents stay private — they can replace the marker, they cannot read it.
      //     (The CROSS-USER leg is POSIX semantics, not measured anywhere by us:
      //     it needs a second account this box does not have.)
      // ─────────────────────────────────────────────────────────────────────────────────
      fs.mkdirSync(markerDir, { recursive: true, mode: 0o700 });
      if (fs.lstatSync(markerDir).isSymbolicLink()) return; // dir-symlink → fail-closed, no write, no sweep
      // `mode: 0o600` is defence-in-depth for the residual named at the `mkdirSync` call
      // above, not alert-appeasement: when the dir already exists, mkdir's `mode` is a no-op, so a
      // third party who pre-created `<tmp>/coalmine` world-writable leaves it permissive —
      // and in exactly that case this file's own default mode (0o666 & ~umask) is all that
      // stands between the stamp and another user. the exclusive `'wx'` open (in claimSweepStamp) stays and is doing separate
      // work (O_EXCL refuses a pre-planted name, link or not); it is not what mode replaces.
      // It also closes CodeQL js/insecure-temporary-file #66/#67 — and precisely: 0o600
      // SATISFIES THE QUERY'S OWN SINK PREDICATE (`isSecureMode` is `mode & 0o77 == 0`, the
      // whole group+other field), which is not the same thing as "the rule's remediation".
      // The query's qhelp actually recommends a library like `tmp`, which Phoenix #2
      // (zero-dep) forbids us — so the recommended path is unavailable, not unattractive,
      // and this fix stands on the threat argument above rather than on borrowed authority.
      // Re-derived from source: the predicate reads the mode argument ONLY — never the flag,
      // the dir's 0o700, the lstat guards, or filename randomness. A random suffix, the
      // other fix proposed for this, would not have closed it.
      // The exclusive create and the rename live in claimSweepStamp (markers partial): it removes the stamp only when
      // its own create made it, so a stamp another run or a planted file holds is never removed.
      claimSweepStamp(stamp, marker);
    } catch {
      // mkdir or lstat failed before any claim, so no stamp of this call exists to remove. Process death between the
      // create and the rename escapes the helper's cleanup (no in-process cleanup survives SIGKILL, scripts-quality.md's
      // own stated limit), which is why the subdir sweep below also reaps a stale `.tmp` rather than only `*.marker` (INSPECT L3).
    }
    const staleDays = getTempSweepStaleDays();
    const cutoff = Date.now() - (staleDays * 24 * 60 * 60 * 1000);
    for (const f of fs.readdirSync(tmp)) {
      // No exclusion for the old flat-root `rot-canary-sweep.marker` any more: since
      // CWK-031/U8 the live gate lives in the coalmine/ subdir, so a flat-root copy is a
      // PRE-U8 leftover and must be collected like any other stale canary temp (the
      // no-old-version-leftover standard). It matches isCanaryTemp by prefix, so it is
      // canary-owned and follows the canary-owned rule below — collected on the active
      // path only, exactly like the rest of this hook's own temp.
      const isCanaryTemp = f.startsWith('rot-canary-') || f.startsWith('rotcanary-');
      // A leftover PRE-2026-07-15 flat-tmp-root AG conductor marker (the CodeQL
      // js/insecure-temporary-file fix relocated new markers into the coalmine/
      // subdir below; this branch only still catches markers a not-yet-updated
      // install already wrote flat here). Named divergence from the PS twin:
      // the AG adapter requires node, so a no-Node box can never have
      // coalmine-conductor-* markers to sweep.
      const isConductorMarker = f.startsWith('coalmine-conductor-');
      if (!isCanaryTemp && !isConductorMarker) continue;
      if (isOwn(f)) continue;
      // The canary's OWN temp is swept only on the active path ("a disabled
      // canary does no work", Node≡PS parity) — but the CONDUCTOR's markers are
      // collected regardless of rot-canary mode: they belong to a different,
      // independently-enabled feature whose ONLY collector is this hook, so
      // gating them here leaked one marker per AG session forever whenever
      // rot-canary was off/manual but the conductor stayed on (Phoenix #1).
      if (isCanaryTemp && !canaryActive) continue;
      const p = path.join(tmp, f);
      try { if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p); } catch {}
    }
    // The AG conductor's once-per-session markers now live in a private
    // per-tool subdir (os.tmpdir()/coalmine/, mode 0o700 — the same CodeQL
    // fix) instead of loose in the tmp root; sweep it too, or the fixed
    // conductor's own markers would never get collected (Phoenix #1).
    // Conductor-owned → unconditional, like the flat-root migration pass above.
    // markerDir declared above — the throttle marker now lives here too (CWK-031/U8).
    let markerFiles = [];
    try { markerFiles = fs.readdirSync(markerDir); } catch {} // absent on a CC-only / no-AG box
    for (const f of markerFiles) {
      if (f === 'rot-canary-sweep.marker') continue; // the throttle gate itself, re-stamped moments ago
      if (isOwn(f)) continue;
      // `.tmp` too, not just `*.marker` (INSPECT L3): the rename stamp is unlinked on the
      // exception path, but process death between the write and the rename strands one that
      // nothing else we own could ever collect. A live stamp exists for microseconds and the
      // cutoff is >= 1 day (clamped), so anything this reaps is definitionally dead.
      // R14 (CSV-4/6/7): this canary's own per-session markers (rot-canary-<sid>.touched / .smells /
      // .scanned / .memmoved) now live here too. Canary-owned, so collected on the active path only,
      // exactly like the flat-root pass above; the `.marker` throttle and the conductor's markers
      // stay unconditional.
      const isSessionMarker = f.startsWith('rot-canary-') && /\.(touched|smells|scanned|memmoved)$/.test(f);
      if (isSessionMarker && !canaryActive) continue;
      if (!isSessionMarker && !f.endsWith('.marker') && !f.endsWith('.tmp')) continue;
      const p = path.join(markerDir, f);
      try { if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p); } catch {}
    }
  } catch {}
}

// scanExcludePaths (2026-07-30, USER standing rule: "skip lab tools, never skip
// shipped code"): a path-fragment / lightweight-glob exclude for throwaway lab
// tooling (scratch probes, one-shot harnesses) so it never consumes a slot the
// touched-files auto-scan would rather give a real file. Deliberately NOT a full
// glob engine (Phoenix #2: zero-dep, no npm glob lib) — a literal fragment is a
// case-insensitive substring match against the touched file's resolved path,
// and '*' is a wildcard (zero or more of anything) for a simple glob shape like
// "**/scratchpad/**" — fragments use '/' as the portable separator (matched
// against the touched path with '\' normalized to '/', so a POSIX-style
// fragment works on a Windows-separated path too). This is a scan-SCOPE
// convenience, never a security boundary: the user writes the fragment, so a
// mistake stays SCOPED to what they wrote — it cannot silently exempt code the
// user didn't ask to exempt. It CAN silently disable the WHOLE auto-scan if the
// fragment is over-broad (a bare '*'/'**' matches every path) — the skip-count
// clause in the nudge (below) is the visibility net for that case, not a
// prevention.
// scanEverything (CWK-057) — the owner's scan-override law, the antivirus shape: every
// scope-cutting feature stays exactly as it is for other users, and this ONE key turns them
// all off for a run. An antivirus with a permanent exclusion list is a scanner with a hole.
// POSITIVE POLARITY BY DESIGN: `true` means MORE scanning, never a double negative
// (`ignoreExclusions`/`disableFilters` would both invert at every read site and read as a
// bug the first time someone skims them).
// Read through the EXISTING cascade (loadCfg), never a new read path — so it inherits the
// §9 clamp declared in node-config.js's SAFER_ENUM for free, and Phoenix #10's sandbox roots
// are untouched.
// WHAT IT REACHES, and the boundary is deliberate — SCAN-SCOPE ONLY:
//   BYPASSED: scanExcludePaths (here) and the autoScanFileCap slice (below).
//   NOT bypassed, each for its own reason, NAMED rather than left silent:
//   - disabledCanaries / rotCanaryMode 'off'|'manual' — these are the canary's ON/OFF
//     switch, not a scope cut. "Scan everything" means "when scanning, scan everything",
//     never "scan even when you turned me off". Overriding them would also make the key
//     unusable as a permanent global, which is the owner's own stated use of it.
//   - watchedExtensions (touch hook) — a ROOM BOUNDARY, not stinginess: code is CoalMine's
//     pole and docs are CoalLedger's. Overriding it would have rot-canary scan prose, which
//     is wrong on the merits, not merely out of reach.
//   - isUnderTmpdir (touch hook) — excludes the session's own scratchpad. The antivirus
//     argument is about shipped code HIDING behind an exclusion; a throwaway harness is not
//     shipped code.
//   - the tripwire's tripwireMaxFileSizeKb cap (touch hook) — Phoenix #3 latency on a
//     PostToolUse hook, and it hides nothing: the file is still recorded and still scanned
//     at Stop, only its EDIT-TIME pre-flag is skipped.
//   STRUCTURAL reason the last three cannot be reached from here even if we wanted them:
//   they are RECORDING-side, and a Stop-time key cannot retroactively record a file the
//   touch hook never wrote to `.touched`.
function scanEverythingOn() {
  try {
    const cfg = loadCfg(AG_BASE);
    return !!(cfg && cfg.scanEverything === true); // strict: only a real boolean true arms it
  } catch { return false; }
}
// Only the user's OWN global list is applied: a project's list is not (its tracked source must not be
// switched off by a repository's own file). projectScanExcludeCount() reports how many fragments the
// project layer holds that were left unapplied.
function getScanExcludePaths() {
  try {
    if (scanEverythingOn()) return []; // no fragments = the filter below never runs, skippedCount stays 0
    const g = canonGlobal(readGlobalCfg());
    if (g && Array.isArray(g.scanExcludePaths)) {
      return g.scanExcludePaths.filter((x) => typeof x === 'string' && x);
    }
  } catch {}
  return [];
}
function projectScanExcludeCount() {
  try {
    const root = findGitRoot(projBase());
    const p = readCfgFile(projectConfigPath(root), root);
    if (p && Array.isArray(p.scanExcludePaths)) return p.scanExcludePaths.filter((x) => typeof x === 'string' && x).length;
  } catch {}
  return 0;
}
// LINEAR glob matcher (H1 round 2, 2026-07-30) — REPLACES a regex-based approach
// that stayed exploitable after the first ReDoS fix. Round 1 collapsed CONSECUTIVE
// '*' into one '.*' (fixing "****ZZZ"), but a fragment with SEPARATED wildcards
// ("a*a*a*...Z", the classic evil-regex shape) still compiles to multiple
// non-adjacent '.*' groups with no collapse to catch — measured live: a 10-star
// alternating fragment against a merely 30-char-longer non-matching path took
// 13.5s, growing exponentially with slack. Regex backtracking is the wrong tool
// for a '*'-only glob: this matcher never builds a regex at all. Split the
// fragment on '*', then walk the non-empty literal segments greedily with
// String.indexOf, advancing the search position past each match — the standard
// linear-time algorithm for '*'-only wildcard matching (provably correct: since
// '*' matches anything, the leftmost occurrence of the next segment can never
// leave LESS room for the rest, only more, so greedy-leftmost never produces a
// false negative). O(fragment length + path length), no backtracking, no regex
// engine in the hot path — the ReDoS class is eliminated by construction, not
// mitigated. A side effect: literal segments compare via plain substring, so a
// literal '?' (or any other character) needs no escaping at all — it is never
// regex-metachar-active in the first place.
function matchesFragment(path, frag) {
  const segments = frag.split('*');
  if (segments.length === 1) return path.includes(segments[0]); // no '*': plain substring match
  let pos = 0;
  for (const seg of segments) {
    if (seg === '') continue; // '**' / a leading or trailing '*' produce empty segments
    const idx = path.indexOf(seg, pos);
    if (idx === -1) return false;
    pos = idx + seg.length;
  }
  return true;
}
// R14 / B-u1-7 (closes B-u2-15): a fragment is matched against the file's path RELATIVE to the project root,
// with a leading '/', so an ancestor directory of the project (a checkout under .../scratchpad/...) can no
// longer exempt every file in it. A file outside the root keeps its absolute path (it has no project-relative form).
// Both sides go through realpathSync.native first (node/runtime.md section 4, an IDENTITY question): process.cwd() is the
// kernel-resolved spelling (macOS /private/var/...) while the touched list keeps the spelling the edit tool used
// (/var/...), and two spellings of one directory made the relative path climb out of the root (CI red at f460982).
// Unresolvable = the lexical pair (never half of each); with two spellings that pair can still climb out and fall back to the absolute path below (reach: an existing file whose realpath fails; the all-skipped notice still prints).
function projectRelative(filePath) {
  try {
    let root = findGitRoot(projBase());
    let file = filePath;
    try {
      const realRoot = fs.realpathSync.native(root);
      const realFile = fs.realpathSync.native(filePath);
      root = realRoot; file = realFile; // assigned only after BOTH resolve
    } catch { /* the full lexical pair */ }
    const rel = path.relative(root, file);
    if (rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)) return '/' + rel;
  } catch {}
  return filePath;
}
function matchesAnyExcludeFragment(filePath, fragments) {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  return fragments.some((frag) => matchesFragment(normalized, frag.toLowerCase()));
}

// UMB3-195 (the owner's two-condition rule): the Stop report's fix clause follows the EFFECTIVE autoFixMode (the value the merge already clamped, autoFixNote) and
// tells the agent to sort each finding's file THROWAWAY or INSTRUMENT before anything is fixed or offered. The English sentences are repeated word for word in
// skills/rot-canary/SKILL.md; scripts/lib/stop-reason-modes.test.mjs pins every language.
const FIX_SORT = {
  en: ' Sort each finding\'s file: THROWAWAY (made for one job: a probe, a scratch script, a one-off harness) or INSTRUMENT (still used or shipped); unsure means INSTRUMENT. Never fix a throwaway, and never delete one on your own.',
  th: ' จัดไฟล์ของแต่ละปัญหาเป็น THROWAWAY (สร้างไว้ใช้งานครั้งเดียว: ไฟล์ทดลอง สคริปต์ชั่วคราว หรือ harness ใช้ครั้งเดียว) หรือ INSTRUMENT (ยังใช้งานอยู่หรือ ship จริง) ถ้าไม่แน่ใจให้ถือเป็น INSTRUMENT ห้ามแก้ไฟล์ THROWAWAY และห้ามลบเองโดยไม่ได้ถาม',
  ja: '各問題のファイルを THROWAWAY（一度きりの作業用: プローブ、スクラッチスクリプト、使い捨てのハーネス）または INSTRUMENT（現在も使用中または出荷対象）に分類してください。判断がつかない場合は INSTRUMENT とします。THROWAWAY は修正せず、独断で削除もしないでください。',
  zh: '将每个问题所在的文件归类为 THROWAWAY（为一次性任务而写：探针、临时脚本、一次性测试工具）或 INSTRUMENT（仍在使用或会发布）；不确定时按 INSTRUMENT 处理。不要修复 THROWAWAY，也不要自行删除它。',
  es: ' Clasifique el archivo de cada hallazgo como THROWAWAY (hecho para una sola tarea: una sonda, un script temporal, un arnés de un solo uso) o INSTRUMENT (aún en uso o publicado); si hay duda, es INSTRUMENT. Nunca corrija un THROWAWAY ni lo borre por su cuenta.',
};
const FIX_MODE = {
  en: {
    off: ' autoFixMode is off: report only, with no fixes and no offers.',
    interactive: ' autoFixMode is interactive: end by offering the fix menu for instruments and a cleanup choice for each throwaway through your question tool; never fix without a chosen option.',
    safe: ' autoFixMode is safe: apply safe instrument fixes without a menu; offer unsafe ones and each throwaway cleanup via your question tool.',
    unattended: ' No user can answer this session, so report only, with no fixes and no offers, whatever autoFixMode says.',
  },
  th: {
    off: ' autoFixMode เป็น off: รายงานอย่างเดียว ไม่แก้และไม่เสนอตัวเลือก',
    interactive: ' autoFixMode เป็น interactive: ให้จบด้วยการเสนอเมนูแก้ไขสำหรับ INSTRUMENT และตัวเลือกการเก็บกวาดสำหรับแต่ละ THROWAWAY ผ่านเครื่องมือคำถาม ห้ามแก้โดยไม่มีตัวเลือกที่ถูกเลือก',
    safe: ' autoFixMode เป็น safe: แก้จุดที่แก้ได้อย่างปลอดภัยใน INSTRUMENT ได้เลยโดยไม่ต้องแสดงเมนู แล้วเสนอจุดที่ไม่ปลอดภัยและตัวเลือกการเก็บกวาดสำหรับแต่ละ THROWAWAY ผ่านเครื่องมือคำถาม',
    unattended: ' เซสชันนี้ไม่มีผู้ใช้ตอบคำถามได้ จึงรายงานอย่างเดียว ไม่แก้และไม่เสนอตัวเลือก ไม่ว่า autoFixMode จะเป็นค่าใด',
  },
  ja: {
    off: 'autoFixMode は off: 報告のみで、修正も提案もしません。',
    interactive: 'autoFixMode は interactive: INSTRUMENT の修正メニューと各 THROWAWAY の後片付けの選択肢を質問ツールで提示して終了 — 選択なしの修正は禁止。',
    safe: 'autoFixMode は safe: INSTRUMENT の安全な修正はメニューなしで適用し、安全でない修正と各 THROWAWAY の後片付けの選択肢を質問ツールで提示してください。',
    unattended: 'このセッションには回答できるユーザーがいないため、autoFixMode の値にかかわらず報告のみで、修正も提案もしません。',
  },
  zh: {
    off: 'autoFixMode 为 off：只报告，不修复，也不提供选项。',
    interactive: 'autoFixMode 为 interactive：最后用问题工具为 INSTRUMENT 提供修复菜单，并为每个 THROWAWAY 提供清理选项 — 未经选择不得修改。',
    safe: 'autoFixMode 为 safe：对 INSTRUMENT 直接应用安全修复，无需菜单；用问题工具提供不安全的修复和每个 THROWAWAY 的清理选项。',
    unattended: '本会话没有能回答的用户，因此无论 autoFixMode 为何值，都只报告，不修复，也不提供选项。',
  },
  es: {
    off: ' autoFixMode es off: solo informe, sin correcciones ni ofertas.',
    interactive: ' autoFixMode es interactive: termine ofreciendo con su herramienta de preguntas el menú de correcciones para los INSTRUMENT y una opción de limpieza para cada THROWAWAY; nunca corrija sin una opción elegida.',
    safe: ' autoFixMode es safe: aplique sin menú las correcciones seguras a los INSTRUMENT y ofrezca con su herramienta de preguntas las correcciones no seguras y una opción de limpieza para cada THROWAWAY.',
    unattended: ' Ningún usuario puede responder en esta sesión, así que solo informe, sin correcciones ni ofertas, sea cual sea autoFixMode.',
  },
};
// SORT, then the mode's sentence. A user who can answer (attended) gets the mode's own text; anyone else gets the unattended text, except off, which keeps its own. An unknown language reads as English, an unknown mode as the factory default (SAFER_ENUM.autoFixMode.default).
function fixClause(lang, mode, attended) {
  const l = Object.hasOwn(FIX_MODE, lang) ? lang : 'en';
  const modes = FIX_MODE[l];
  const m = SAFER_ENUM.autoFixMode.order.includes(mode) ? mode : SAFER_ENUM.autoFixMode.default;
  return FIX_SORT[l] + (m === 'off' || attended ? modes[m] : modes.unattended);
}

const TRANSLATIONS = {
  en: {
    smellPrefix: '\n\nTripwires flagged at edit time:\n',
    memoryDrift: '\n\nMemory-drift check: code changed this session but no MEMORY.md was updated — if this work is worth keeping, update the project MEMORY/status line + crystallize before ending. (Advisory; disable: memoryDriftNudge=false in .coalmine.json)',
    capNotice: '\n\n(Auto-scan capped at {N} files to prevent token leakage; remaining files can be scanned manually)',
    scanExcludeNotice: '\n\n({N} file(s) skipped per scanExcludePaths — lab/throwaway tooling only, never shipped code; autopilot is still running)',
    allExcludedNotice: 'Scan scope: all {N} touched file(s) were skipped per scanExcludePaths — no code-health scan ran this session. A suppressed scan is not a clean one; scan them by narrowing scanExcludePaths, or invoke rot-canary manually. (Set scanEverything to true to bypass every scope cut at once.)',
    scanEverythingNotice: 'Scan scope: scanEverything is ON — every SCAN-scope cut was bypassed for this run (scanExcludePaths ignored, autoScanFileCap not applied). Still narrower than "everything": files the touch hook never recorded are not here (non-code extensions, anything under the temp dir), and a file over tripwireMaxFileSizeKb was recorded but not pre-flagged at edit time. Set scanEverything to false to restore your normal scan scope.',
    scanNotAppliedNotice: 'Scan scope: {N} fragment(s) of scanExcludePaths in the project config were not applied; only the list in your global config (~/.claude/.coalmine.json) is.',
    reason: (list, smellText, mode, attended) =>
      'Code-health auto-check (session end): code files were edited this session. Before stopping, ' +
      'invoke the rot-canary skill at DEPTH=QUICK with SCOPE = these touched files + their direct callers:\n' +
      list + smellText +
      '\n\nReport CONFIRMED findings only (severity table; one line if none).' + fixClause('en', mode, attended) + ' (Disable: create ~/.claude/.rot-canary-off)',
  },
  th: {
    smellPrefix: '\n\nสัญญาณเตือนความเสี่ยงที่พบขณะแก้ไข:\n',
    memoryDrift: '\n\nตรวจ memory-drift: เซสชันนี้แก้โค้ดแต่ไม่มีการอัพเดต MEMORY.md — ถ้างานนี้ควรเก็บ ให้อัพเดต MEMORY/status line ของโปรเจกต์ + crystallize ก่อนจบ (advisory; ปิด: ตั้ง memoryDriftNudge=false ใน .coalmine.json)',
    capNotice: '\n\n(จำกัดการสแกนอัตโนมัติที่ {N} ไฟล์หลักเพื่อป้องกันโทเค็นรั่วไหล คุณสามารถสั่งสแกนไฟล์ที่เหลือแบบแมนวลได้)',
    scanExcludeNotice: '\n\n(ข้าม {N} ไฟล์ตาม scanExcludePaths — เฉพาะเครื่องมือแล็ป/ของชั่วคราว ไม่ใช่โค้ดที่ ship จริง ระบบยังทำงานปกติ)',
    allExcludedNotice: 'ขอบเขตสแกน: ไฟล์ที่แก้ทั้ง {N} ไฟล์ถูกข้ามตาม scanExcludePaths — เซสชันนี้ไม่ได้สแกน code-health เลย การสแกนที่ถูกระงับไม่เท่ากับสแกนแล้วสะอาด ถ้าต้องการสแกน ให้ลดขอบเขต scanExcludePaths หรือเรียก rot-canary เอง (ตั้ง scanEverything เป็น true เพื่อข้ามตัวจำกัดขอบเขตทั้งหมด)',
    scanEverythingNotice: 'ขอบเขตสแกน: scanEverything เปิดอยู่ — รอบนี้ข้ามตัวจำกัดขอบเขตของการสแกนทั้งหมด (ไม่สนใจ scanExcludePaths และไม่ใช้ autoScanFileCap) แต่ยังแคบกว่า "ทั้งหมด": ไฟล์ที่ touch hook ไม่เคยบันทึกจะไม่อยู่ในนี้ (นามสกุลที่ไม่ใช่โค้ด และไฟล์ใต้โฟลเดอร์ temp) ส่วนไฟล์ที่ใหญ่เกิน tripwireMaxFileSizeKb ถูกบันทึกแต่ไม่ได้ตรวจตอนแก้ไข ตั้ง scanEverything เป็น false เพื่อกลับไปขอบเขตเดิม',
    scanNotAppliedNotice: 'ขอบเขตสแกน: scanExcludePaths ในไฟล์ตั้งค่าของโปรเจกต์ {N} รายการไม่ได้ถูกใช้ มีผลเฉพาะรายการในไฟล์ตั้งค่าส่วนกลาง (~/.claude/.coalmine.json) เท่านั้น',
    reason: (list, smellText, mode, attended) =>
      'ระบบตรวจสอบสุขภาพโค้ดอัตโนมัติ (สิ้นสุดเซสชัน): มีการแก้ไขไฟล์โค้ดในเซสชันนี้ ก่อนที่คุณจะหยุดทำงาน ' +
      'โปรดเรียกใช้สกิล rot-canary ที่ DEPTH=QUICK โดยระบุ SCOPE = ไฟล์ที่แก้ไขเหล่านี้ + ไฟล์ที่เรียกใช้งานโดยตรง:\n' +
      list + smellText +
      '\n\nรายงานเฉพาะปัญหาที่ยืนยันแล้ว (ตารางความรุนแรง; ไม่มีก็สรุปบรรทัดเดียว)' + fixClause('th', mode, attended) + ' (ปิดระบบนี้: สร้าง ~/.claude/.rot-canary-off)',
  },
  ja: {
    smellPrefix: '\n\n編集時に検出されたリスク警告:\n',
    memoryDrift: '\n\nMemory-driftチェック: このセッションでコードが変更されましたが MEMORY.md は更新されていません — 保持すべき作業なら、終了前にプロジェクトの MEMORY/status line を更新してください。(参考情報; 無効化: .coalmine.json で memoryDriftNudge=false)',
    capNotice: '\n\n(トークン漏洩を防ぐため、自動スキャンは主要{N}ファイルに制限されています。残りのファイルは手動でスキャンできます)',
    scanExcludeNotice: '\n\n(scanExcludePaths により{N}ファイルをスキップ — ラボ/使い捨てツールのみが対象、出荷コードは対象外。自動チェックは正常に動作中)',
    allExcludedNotice: 'スキャン範囲: 編集された {N} ファイルすべてが scanExcludePaths によりスキップされ、このセッションでは code-health スキャンが一度も実行されていません。抑制されたスキャンは「問題なし」ではありません。scanExcludePaths を狭めるか、rot-canary を手動で実行してください。（scanEverything を true にすれば、すべての範囲除外を一括でバイパスできます。）',
    scanEverythingNotice: 'スキャン範囲: scanEverything が有効です — 今回の実行ではスキャン範囲の除外をすべてバイパスしました（scanExcludePaths を無視し、autoScanFileCap を適用せず）。ただし「すべて」よりは狭い範囲です。touch フックが記録しなかったファイルは含まれません（コード以外の拡張子、一時ディレクトリ配下）。また tripwireMaxFileSizeKb を超えるファイルは記録されますが、編集時の事前チェックは行われません。通常のスキャン範囲に戻すには scanEverything を false にしてください。',
    scanNotAppliedNotice: 'スキャン範囲: プロジェクト設定の scanExcludePaths の {N} 件は適用されませんでした。適用されるのはグローバル設定 (~/.claude/.coalmine.json) の一覧だけです。',
    reason: (list, smellText, mode, attended) =>
      'コードヘルス自動チェック（セッション終了）: このセッションでコードファイルが編集されました。終了する前に、' +
      'DEPTH=QUICKでrot-canaryスキルを実行し、SCOPE = これらの編集されたファイル + 直接的呼び出し元を指定してください:\n' +
      list + smellText +
      '\n\n確認済みの問題のみ報告（重要度テーブル; なければ1行で）。' + fixClause('ja', mode, attended) + '（無効化: ~/.claude/.rot-canary-off を作成）',
  },
  zh: {
    smellPrefix: '\n\n编辑时标记的风险警告：\n',
    memoryDrift: '\n\nMemory-drift 检查：本会话修改了代码但未更新 MEMORY.md — 若此工作值得保留，请在结束前更新项目的 MEMORY/status line。（仅提示；停用: 在 .coalmine.json 设 memoryDriftNudge=false）',
    capNotice: '\n\n(为防止 Token 泄露，自动扫描限制为前 {N} 个主要文件；其余文件可手动扫描)',
    scanExcludeNotice: '\n\n(根据 scanExcludePaths 跳过了 {N} 个文件 — 仅限实验室/一次性工具，绝不包括已发布代码；自动检查仍在正常运行)',
    allExcludedNotice: '扫描范围：本次触及的 {N} 个文件全部因 scanExcludePaths 被跳过，本会话未运行任何 code-health 扫描。被抑制的扫描不等于扫描通过；请收窄 scanExcludePaths，或手动调用 rot-canary。（将 scanEverything 设为 true 即可一次性绕过所有范围限制。）',
    scanEverythingNotice: '扫描范围：scanEverything 已开启 — 本次运行绕过了所有扫描范围限制（忽略 scanExcludePaths，不应用 autoScanFileCap）。但仍窄于“全部”：touch 钩子从未记录的文件不在其中（非代码扩展名、临时目录下的文件），超过 tripwireMaxFileSizeKb 的文件会被记录但不会在编辑时预检。将 scanEverything 设为 false 即可恢复正常扫描范围。',
    scanNotAppliedNotice: '扫描范围：项目配置中的 scanExcludePaths 有 {N} 条未生效；仅应用全局配置 (~/.claude/.coalmine.json) 中的列表。',
    reason: (list, smellText, mode, attended) =>
      '代码健康自动检查（会话结束）：此会话中编辑了代码文件。在停止之前，请运行 DEPTH=QUICK 的 rot-canary 技能，' +
      '并将 SCOPE 设置为这些被编辑的文件及其直接调用者：\n' +
      list + smellText +
      '\n\n仅报告已确认的问题（严重性表格；没有则一行说明）。' + fixClause('zh', mode, attended) + '（停用: 创建 ~/.claude/.rot-canary-off）',
  },
  es: {
    smellPrefix: '\n\nAlertas de riesgo marcadas al editar:\n',
    memoryDrift: '\n\nComprobación memory-drift: se modificó código en esta sesión pero no se actualizó MEMORY.md — si este trabajo merece conservarse, actualice el MEMORY/status line del proyecto antes de terminar. (Consultivo; desactivar: memoryDriftNudge=false en .coalmine.json)',
    capNotice: '\n\n(Escaneo automático limitado a {N} archivos para evitar fugas de tokens; los archivos restantes se pueden escanear manualmente)',
    scanExcludeNotice: '\n\n({N} archivo(s) omitido(s) según scanExcludePaths — solo herramientas de laboratorio/desechables, nunca código publicado; el autopiloto sigue funcionando)',
    allExcludedNotice: 'Alcance del análisis: los {N} archivo(s) tocados fueron omitidos según scanExcludePaths — no se ejecutó ningún análisis de code-health en esta sesión. Un análisis suprimido no equivale a uno limpio; redúzca scanExcludePaths o invoque rot-canary manualmente. (Ponga scanEverything en true para omitir todos los recortes de alcance a la vez.)',
    scanEverythingNotice: 'Alcance del análisis: scanEverything está ACTIVADO — se omitieron todos los recortes del alcance de ANÁLISIS en esta ejecución (scanExcludePaths ignorado, autoScanFileCap no aplicado). Aún así es más estrecho que "todo": los archivos que el hook de registro nunca anotó no están aquí (extensiones que no son código, cualquier cosa bajo el directorio temporal), y un archivo mayor que tripwireMaxFileSizeKb se registra pero no se pre-marca al editar. Ponga scanEverything en false para restaurar su alcance habitual.',
    scanNotAppliedNotice: 'Alcance del análisis: {N} fragmento(s) de scanExcludePaths en la configuración del proyecto no se aplicaron; solo se aplica la lista de su configuración global (~/.claude/.coalmine.json).',
    reason: (list, smellText, mode, attended) =>
      'Autocomprobación de salud del código (fin de sesión): se editaron archivos de código en esta sesión. Antes de detenerse, ' +
      'invoque la habilidad rot-canary con DEPTH=QUICK y SCOPE = estos archivos modificados + sus llamadores directos:\n' +
      list + smellText +
      '\n\nInforme solo hallazgos CONFIRMADOS (tabla de gravedad; una línea si no hay nada).' + fixClause('es', mode, attended) + ' (Desactivar: cree ~/.claude/.rot-canary-off)',
  },
};

// 16f row 17 (CWK2-044): the one line a hook EMITS so the agent reads the effective autoFixMode instead of merging it itself (hooks-safety.md section 9: where the hook already
// computes the clamped value, emit it). Empty unless a config sets the key. It lives here and in the conductor, not in the shared region, because the touch hook never reads it.
function autoFixLine(cfg) {
  const a = cfg && cfg.autoFixNote;
  // the line is always emitted, so an agent reads the effective mode even with no config.
  if (!a) return `[CoalMine] autoFixMode in effect: ${SAFER_ENUM.autoFixMode.default} (the factory default)`;
  const why = a.lowered ? `a project "${a.lowered}" is lowered to "${a.mode}"; "safe" counts only from the global config`
    : a.ignored ? 'an unusable project value is ignored; "safe" counts only from the global config'
    : a.from === 'project' ? 'from the project config; "safe" counts only from the global config'
    : a.from === 'global' ? 'from the global config' : 'the factory default';
  return `[CoalMine] autoFixMode in effect: ${a.mode} (${why})`;
}

// UMB3-195: the mode the Stop report's fix clause names. autoFixNote is the merge's clamped value and is set only when a config sets the key; with no config it is the factory default.
function effectiveAutoFixMode(cfg) {
  const a = cfg && cfg.autoFixNote;
  return a && typeof a.mode === 'string' ? a.mode : SAFER_ENUM.autoFixMode.default;
}

// Per-project calibration: .coalmine.json at root may disable this canary or
// override the mode for the project (principle 9 - calibrate, never assume).
function projectOverride() {
  try {
    const cfg = loadCfg(AG_BASE);
    if (!cfg) return null;
    const disabled = cfg.disabledCanaries !== undefined ? cfg.disabledCanaries : cfg.disable; // legacy key honored
    if (Array.isArray(disabled) && (disabled.includes('rot-canary') || disabled.includes('all'))) return 'off';
    const mode = cfg.rotCanaryMode !== undefined ? cfg.rotCanaryMode : cfg.mode; // legacy key honored
    if (mode === 'off' || mode === 'manual') return mode;
  } catch {}
  return null;
}

// 16f row 22 (CWK2-044, PR #36 thread): in Antigravity mode (the event name arrives as argv[2]) the engine runs this hook with its own cwd (the hooks.json folder), so the project
// must come from the payload's workspacePaths[0], the field the touch hook and the conductor already read. A plugin folder OUTSIDE the project made the stop hook read the plugin
// folder's project instead. Claude Code never passes argv[2]: its path is unchanged (cwd).
let AG_BASE; // undefined = the process cwd (Claude Code, and Antigravity when the payload names no workspace)
function projBase() { return AG_BASE === undefined ? process.cwd() : AG_BASE; }
let PRE_RAW = null; // the stdin text, when it had to be read before the mode gates (Antigravity only)
function agBaseFromStdin() {
  if (!process.argv[2]) return;
  try {
    PRE_RAW = fs.readFileSync(0, 'utf8');
    const pi = JSON.parse(PRE_RAW.trim());
    const ws = pi && Array.isArray(pi.workspacePaths) ? pi.workspacePaths[0] : undefined;
    if (typeof ws === 'string' && ws) AG_BASE = ws;
  } catch {}
}

// 29am (T-29al-3): a record is one line. A name or marker line that holds a C0 control, DEL or a line or paragraph separator
// would write or read a second record line, so the touch hook refuses such a name and the Stop hook skips such a marker line.
const UNSAFE_RECORD_CHARS = new RegExp('[\\x00-\\x1f\\x7f-\\x9f' + String.fromCharCode(0x2028, 0x2029) + ']');
function markerLines(raw) {
  return raw.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l && !UNSAFE_RECORD_CHARS.test(l));
}

// The session id of this stdin, or null. Reads stdin once: PRE_RAW keeps the text for the later read.
function readOwnSid() {
  try {
    if (PRE_RAW === null) PRE_RAW = fs.readFileSync(0, 'utf8');
    const pi = JSON.parse(PRE_RAW.trim());
    const s = pi && (pi.conversationId || pi.session_id || pi.sessionId);
    return typeof s === 'string' && /^[A-Za-z0-9_-]+$/.test(s) ? s : null;
  } catch { return null; }
}

function main() {
  hatch('start', { argv: process.argv[2] ? 'adapter' : 'plain' });
  agBaseFromStdin();
  // The sweep runs on EVERY stop, BEFORE the mode gates — but what it may touch
  // is ownership-split (see sweepStale): the CONDUCTOR's once-per-session
  // markers are always collected (their only collector is this hook; gating
  // them on rot-canary's mode leaked them forever when the canary was
  // off/manual but the conductor stayed on), while the canary's OWN temp is
  // swept only when the canary is active — a disabled/non-auto canary still
  // does none of ITS work (no scan, no nudge, its temp untouched), mirroring
  // the PS twin, which exits before its sweep when disabled/manual/off and,
  // having no AG adapter, never has conductor markers to collect.
  const ov = projectOverride();
  const canaryActive = ov !== 'off' && ov !== 'manual' && rcMode() === 'auto';
  // the session's own id is read first, so the sweep never takes the running session's own markers (bad stdin still sweeps, with no own id).
  sweepStale(canaryActive, readOwnSid());
  if (!canaryActive) return hatchGuard('canary-inactive');

  let raw = '';
  try { raw = PRE_RAW !== null ? PRE_RAW : fs.readFileSync(0, 'utf8'); } catch { return hatchGuard('stdin-unreadable'); }
  if (!raw) return hatchGuard('stdin-empty');

  let input;
  // trim() also strips a leading BOM some shells prepend when piping stdin.
  try { input = JSON.parse(raw.trim()); } catch { return hatchGuard('stdin-bad-json'); }
  if (!input) return hatchGuard('stdin-not-object');
  if (input.stop_hook_active) return hatchGuard('stop-hook-active');

  // conversationId = the CURRENT AG spec's session field (re-derived 2026-07-23);
  // session_id/sessionId stay as the CC + legacy fallbacks. MUST match the touch
  // hook's chain — this hook reads the rot-canary-<sid> state the touch hook keys.
  const sid = input.conversationId || input.session_id || input.sessionId;
  // Phoenix #10 (sandbox): allowlist the session key so a traversal-shaped sid cannot
  // escape os.tmpdir() via path.join. Non-conforming -> bail (fail-silent, Phoenix #4).
  // AG constraint: Antigravity's session-key format is undocumented — a sid outside this
  // allowlist nudges nothing there (safe degrade; fail-closed over widening without
  // evidence. The 2026-07-12 AG pilot's cadence DID fire, so real AG sids passed it).
  if (!sid || typeof sid !== 'string' || !/^[A-Za-z0-9_-]+$/.test(sid)) return hatchGuard('no-session-id');

  // R14 (CSV-4/6/7): the session markers live in the owner-only <tmpdir>/coalmine/ subdir and are
  // read bounded + non-blocking (markers region above): a FIFO planted at one cannot hang this hook.
  const base = markerBase(sid);
  if (!base) return hatchGuard('no-marker-dir');
  const touched = base + '.touched';
  const touchedRaw = readMarker(touched);
  if (touchedRaw === null) return hatchGuard('no-touched-marker');

  // a batch is acknowledged only when `.scanned` holds `bytes <n>` for the length n of the list read now. A file time, junk,
  // or a length the list does not have is not an acknowledgement: that batch asks.
  const touchedLen = markerLength(touchedRaw);
  const scanned = base + '.scanned';
  // only the part of the list added since the last ask is this batch: a file edited again after a scan is asked for once more, and a stop that
  // reports the whole list again would re-ask every file.
  let fromByte = 0;
  try {
    const ackedLen = ackLength(readMarker(scanned) || '');
    if (ackedLen !== null && ackedLen < touchedLen) fromByte = ackedLen;
    if (ackedLen === touchedLen) {
      // Batch already acknowledged on a previous stop — state not needed.
      cleanupSession(base);
      return hatchGuard('already-acknowledged');
    }
  } catch {}

  let files = [];
  try {
    files = [...new Set(markerLines(Buffer.from(touchedRaw, 'utf8').subarray(fromByte).toString('utf8')).map((x) => path.normalize(x)))];
  } catch { return hatchGuard('files-unparsed'); }
  if (!files.length) return hatchGuard('no-recorded-edit'); // no recorded edit → nothing moved this session

  const lang = detectLang();
  const t = (Object.hasOwn(TRANSLATIONS, lang) && TRANSLATIONS[lang]) || TRANSLATIONS.en;

  // The loud scan report can only target files that STILL EXIST; a file edited then
  // deleted this session (or a corrupt/garbage line) drops out of it. `files`
  // (recorded) still counts as "code moved" for the memory-drift check below;
  // `extant` gates the scan report. Empty extant with drift = the quiet-only case.
  const extantRaw = files.filter(fs.existsSync);

  // scanExcludePaths — filtered BEFORE the cap/slice logic below, so an excluded
  // lab file never consumes a cap slot a real file could have used. `files`
  // (recorded, unfiltered) still counts for the memory-drift check — an excluded
  // file is a scan-scope decision only, not a "nothing moved" claim.
  const excludeFrags = getScanExcludePaths();
  let skippedCount = 0;
  const extant = excludeFrags.length
    ? extantRaw.filter((f) => {
        if (matchesAnyExcludeFragment(projectRelative(f), excludeFrags)) { skippedCount++; return false; }
        return true;
      })
    : extantRaw;

  // Memory-drift exit-gate — QUIET, non-reporting (revamped v3.12.3; USER: "it's NOT
  // a canary, it should NOT display and report"). It never rides the loud rot scan
  // report: no severity table, no "invoke rot-canary skill", no fix menu, no blocking
  // Stop. Detection is UNCHANGED — a recorded code edit this session with no MEMORY.md
  // edit (.memmoved absent) — gated by the project using the MEMORY.md convention (root
  // MEMORY.md exists; read-only probe, Phoenix #10) and the memoryDriftNudge off-switch
  // (default ON). At emit the note rides `systemMessage` (board #82, 2026-08-08 — the
  // prior `hookSpecificOutput.additionalContext` shape forces a phantom second turn on
  // Stop that discards a `-p` session's `result` field; SessionStart/UserPromptSubmit
  // are unaffected, only Stop). A drift-only stop surfaces it alone (no block).
  // NAMED ceiling: the check is SESSION-GLOBAL, not per-repo — a MEMORY.md edit in ANY
  // repo satisfies the drift check for a code edit in another.
  let driftText = '';
  try {
    const cfg = loadCfg(AG_BASE);
    if (!(cfg && cfg.memoryDriftNudge === false)
        && !markerExists(base + '.memmoved')
        && fs.existsSync(path.join(findGitRoot(projBase()), 'MEMORY.md'))) {
      driftText = t.memoryDrift || TRANSLATIONS.en.memoryDrift;
    }
  } catch {}

  // ALL-EXCLUDED disclosure (CWK-054) — a suppressed scan must not look like a clean one.
  // Before this, `skippedCount` was only ever concatenated onto the loud `reason`, and
  // `reason` is built only when `extant.length` — so the case where EVERY touched file was
  // cut by scanExcludePaths produced TOTAL SILENCE, byte-identical to a session where the
  // scan ran and found nothing. That is the one shape anti-cry-wolf must NOT buy: a user
  // reads silence as "scanned, clean", and here nothing was scanned at all.
  // ANTI-CRY-WOLF STILL BINDS, and this is why the condition is `!extant.length &&
  // skippedCount` rather than just `skippedCount`: a stop that touched NOTHING stays silent
  // exactly as today (skippedCount is 0 there by construction), and a PARTIAL cut keeps
  // riding the existing loud `scanExcludeNotice` — this line fires only when files were
  // touched AND all of them were cut, which is the only case that had no signal at all.
  // CHANNEL: the quiet `systemMessage`, the same one the memory-drift note uses (board #82)
  // — never `hookSpecificOutput.additionalContext` on Stop, which forces a phantom second
  // turn that discards a `-p --output-format json` session's `result` field. Deliberately
  // NOT the loud `reason`: no severity table, no "invoke rot-canary", no fix menu, no
  // decision:block — there are no findings to report, only a scope fact to disclose.
  // PHOENIX #13 IS NOT BREACHED, stated here because a reviewer will and should ask: the
  // sanctioned-channel list in §13 does NOT grow. `systemMessage` on Stop is already one of
  // the three sanctioned channels and already carries the drift note; this adds a second
  // message to an existing channel, not a new channel. stdout/stderr are untouched.
  // scanEverything's OWN disclosure — CWK-054's twin, and the same argument in reverse.
  // That ticket's thesis is that a suppressed scan must not look like a clean one; the mirror
  // obligation is that an UNFILTERED run must not look like an ordinary one, because the user's
  // configured scope was silently not what ran. Same quiet `systemMessage` channel — Phoenix
  // #13's sanctioned list does NOT grow, this is a third message on a channel that already
  // carries two (drift, all-excluded).
  // Gated on `extant.length` for the same anti-cry-wolf reason as the all-excluded note: a stop
  // that scanned nothing has no scope to describe. Note it is MUTUALLY EXCLUSIVE with
  // suppressedText by construction, not by a guard — with the key on, getScanExcludePaths()
  // returns [], so the filter never runs and skippedCount is always 0.
  const overrideText = (extant.length && scanEverythingOn())
    ? (t.scanEverythingNotice || TRANSLATIONS.en.scanEverythingNotice)
    : '';

  // A project's scanExcludePaths is not applied; say how many fragments were left out (quiet channel, the
  // same as the notes above). Gated on extant files, as the override note is: a stop that scanned nothing has no scope to describe.
  const notAppliedCount = (extant.length && !scanEverythingOn()) ? projectScanExcludeCount() : 0;
  const notAppliedText = notAppliedCount
    ? (t.scanNotAppliedNotice || TRANSLATIONS.en.scanNotAppliedNotice).replace('{N}', String(notAppliedCount))
    : '';

  let suppressedText = '';
  if (!extant.length && skippedCount) {
    suppressedText = (t.allExcludedNotice || TRANSLATIONS.en.allExcludedNotice)
      .replace('{N}', String(skippedCount));
  }

  // Nothing extant to scan, no drift, and nothing suppressed → nothing to surface this stop.
  if (!extant.length && !driftText && !suppressedText) return hatch('done', { files: 0, drift: false, reported: false });

  // ---- Loud scan report (UNCHANGED) — built only when files still exist on disk ----
  let reason = '';
  if (extant.length) {
    let scan = extant;
    let fileCap = 10;
    let fileCapSlice = 5;
    try {
      const cfg = loadCfg(AG_BASE);
      // Clamp at read time to a positive integer — the schema bound (min:1) is enforced
      // only by verify.mjs over the factory config, never at hook read time. Without this,
      // {0} emits an empty-list nudge and {-1}/non-int silently drops the last touched file.
      if (cfg && typeof cfg.autoScanFileCap === 'number') {
        fileCap = Math.max(1, Math.floor(cfg.autoScanFileCap));
      }
      if (cfg && typeof cfg.autoScanFileCapSlice === 'number') {
        fileCapSlice = Math.max(1, Math.floor(cfg.autoScanFileCapSlice));
      }
    } catch {}

    // scanEverything bypasses the cap too — a cap that survives a full-scan request would
    // silently re-introduce the very blind spot the key exists to remove, and it is the more
    // dangerous of the two cuts: an excluded path is at least NAMED in the config, while a
    // capped file is dropped by mtime with nothing pointing at it.
    let capNoticeText = '';
    if (!scanEverythingOn() && scan.length > fileCap) {
      // Sort by mtime (newest first) and slice to protect the token budget —
      // one stat per file, not one per comparison.
      const mtimes = new Map();
      for (const f of scan) { try { mtimes.set(f, fs.statSync(f).mtimeMs); } catch { mtimes.set(f, 0); } }
      scan.sort((a, b) => mtimes.get(b) - mtimes.get(a));
      scan = scan.slice(0, fileCapSlice);
      capNoticeText = (t.capNotice || '').replace('{N}', String(fileCapSlice));
    } else {
      scan.sort();
    }

    let smellText = '';
    try {
      const smellsRaw = readMarker(base + '.smells');
      if (smellsRaw !== null) {
        // B-u1-L6: each line is a path + findings the model reads inside the block reason; strip control characters.
        const sm = [...new Set(markerLines(smellsRaw))].sort();
        if (sm.length) {
          smellText = t.smellPrefix + sm.map((x) => '  ' + JSON.stringify(x)).join('\n');
        }
      }
    } catch {}

    let skipNoticeText = '';
    if (skippedCount) {
      skipNoticeText = (t.scanExcludeNotice || '').replace('{N}', String(skippedCount));
    }

    const list = scan.map((x) => '  - ' + JSON.stringify(x)).join('\n');
    // 16f row 17: the effective autoFixMode rides the scan report the agent acts on, only when a config sets the key.
    let autoFixText = '';
    try { const af = autoFixLine(loadCfg(AG_BASE)); if (af) autoFixText = '\n\n' + af; } catch {}
    // UMB3-195: the fix clause follows the same effective mode the line above reports (the Antigravity Stop branch shares this one reason).
    let fixMode = SAFER_ENUM.autoFixMode.default;
    try { fixMode = effectiveAutoFixMode(loadCfg(AG_BASE)); } catch {}
    // study q21: whether a user can answer is the machine's to decide. Only the exact "1" is attended; the Antigravity branch (an event-name argv) never is.
    const attendedSession = process.env.CLAUDE_CODE_SESSION_ATTENDED === '1' && !process.argv[2];
    reason = t.reason(list, smellText, fixMode, attendedSession) + capNoticeText + skipNoticeText + autoFixText;
  }

  // Acknowledgement marker — store the byte length of the .touched text this check read
  // (so a later stop in this batch re-surfaces neither the scan nor the drift note).
  // CWK-202 (AG): a stop the engine did not reach by the model finishing (terminationReason error or max_steps_exceeded) neither nudges nor acknowledges the batch,
  // so the next ordinary stop still surfaces it; and the AG continue below is emitted only when the ack really landed (writeMarkerAtomic reports failure by returning false).
  const agStop = !!process.argv[2];
  const agWhy = input.terminationReason;
  const engineFinished = agWhy === undefined || agWhy === null || agWhy === '' || agWhy === 'model_stop';
  let acked = false;
  if (!agStop || engineFinished) {
    try {
      // wx temp + rename inside the owner-only marker dir (R14, CSV-4): a symlink planted at .scanned is REPLACED,
      // never written through, and the file is created 0o600 each batch (the CWK-043 N1 residual for a pre-existing
      // looser file no longer applies to a rewrite).
      acked = writeMarkerAtomic(scanned, 'bytes ' + touchedLen) === true;
    } catch {}
  }

  // Emit. AG mode (an event-name argv, ONLY the Antigravity template passes one). CWK-202 (09b): the AG engine's own hooks doc
  // (agy-customizations/docs/hooks.md, agy 1.3.x) gives Stop a documented output, {"decision":"continue","reason":...}: "continue" blocks the stop
  // and re-enters the loop with `reason` injected as a system message, the AG twin of Claude Code's decision:block below, so the same loud scan
  // reason rides it. The earlier (2026-07-23) reading, that the engine had NO Stop inject channel, is superseded by that doc. The explicit no-op {}
  // stays for every case where the nudge must not fire: no scan reason (a drift-only stop: AG has no quiet channel for the memory-drift note), a
  // stop the engine did not reach by the model finishing (terminationReason error or max_steps_exceeded: forcing a re-entry there fights the
  // engine), and an ack marker that did not land (without it the next stop would nudge the same batch again: fail closed, no loop). AG's Stop
  // payload carries no stop_hook_active, so the ack marker written above is a per-BATCH guard, not a per-round one: the second stop of a batch finds
  // .scanned holds the length of .touched and returns before this point, but a fix round that edits again appends to .touched, so its length differs from the ack, and earns another continue. The
  // loop is bounded by the model ceasing to edit, or by the engine's max_steps_exceeded (a stop this branch answers with {}); no marker is added
  // (the head's ruling, 09b INSPECT LOW-1: the residual is named, not closed). That the engine honours the field in a headless `-p` run is NOT measured (an edit cannot be made under the
  // junior pool's no-write wall); the unit tests pin the shape the doc names.
  // On CC (no argv): the scan report rides the loud blocking `reason`; the memory-drift
  // reminder rides `systemMessage` (board #82, 2026-08-08 — a Stop hook returning
  // `hookSpecificOutput.additionalContext` forces the platform into a phantom second
  // turn that DISCARDS a `-p --output-format json` session's `result` field; a plain
  // `systemMessage` string surfaces to the session transcript / an interactive user
  // instead, with no second-turn side effect. Confirmed safe/unaffected: the identical
  // `additionalContext` shape on SessionStart/UserPromptSubmit — coalmine-conductor.js —
  // is a DIFFERENT event and is NOT touched by this fix). A drift-only stop (no extant
  // files) emits the note ALONE, with no decision:block.
  //
  // CWK-087/CWK-088, MEASURED 2026-09-09/10 on CC 2.1.266 — the board-#82 note above is
  // correct and covers the QUIET channel ONLY; the LOUD one has the same effect BY DESIGN.
  // Discriminating pair, one turn each: a Stop hook emitting `decision:"block"` + `reason`
  // under `-p --output-format json` makes the platform run a second model turn whose text
  // REPLACES the session's `result` (measured `num_turns` 2, result = the hook's text);
  // `systemMessage` alone leaves `result` intact (`num_turns` 1). The block is not a defect
  // to silence — it is what makes the agent actually run the scan — and the hook has NO
  // honest way to know it is inside a `-p` session: the Stop payload carries no mode field,
  // hook stdio is never a TTY (the platform pipes the payload in and reads stdout back), and
  // `CLAUDE_CODE_ENTRYPOINT` is inherited, so a `-p` child of an interactive session reads
  // that parent's value. So the consequence belongs to the CALLER, never to a mode gate here:
  // a `-p` caller must not read the child's report out of `result` (disk-first), and
  // `--output-format stream-json --verbose` (verbose is REQUIRED, per the CLI's own refusal
  // "When using --print, --output-format=stream-json requires --verbose") keeps the
  // pre-hook answer as its own `assistant` event, delivers this `reason` as a `user` event,
  // and marks the blocked turn `system`/`post_turn_summary` `status_category:"blocked"`.
  if (agStop) {
    if (reason && acked && engineFinished) process.stdout.write(JSON.stringify({ decision: 'continue', reason }) + '\n');
    else process.stdout.write('{}\n');
    return hatch('done', { files: extant.length, drift: !!driftText, reported: !!reason, lane: 'ag' });
  }
  const out = {};
  if (reason) { out.decision = 'block'; out.reason = reason; }
  // Both quiet notes share the one sanctioned `systemMessage` channel. Suppression first:
  // it is a fact about THIS stop's scan, while drift is about the session's record-keeping.
  const quiet = [];
  if (overrideText) quiet.push(overrideText.trim());
  if (notAppliedText) quiet.push(notAppliedText.trim());
  if (suppressedText) quiet.push(suppressedText.trim());
  if (driftText) quiet.push(driftText.trim());
  if (quiet.length) { out.systemMessage = quiet.join('\n\n'); }
  hatch('done', { files: extant.length, drift: !!driftText, reported: !!reason, lane: 'cc' });
  process.stdout.write(JSON.stringify(Object.keys(out).length ? out : {}));
}

try { main(); } catch (e) { hatchCrash(e); }
