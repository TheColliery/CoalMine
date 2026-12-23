#!/usr/bin/env node
// Code-Health Tier 1 (PostToolUse: Write|Edit|MultiEdit) — cross-platform (Node).
// Records touched code files for the session + flags unambiguous tripwires. Always non-blocking (exit 0).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// Mode: ~/.claude/.rot-canary-mode = auto|manual|off (absent = auto). .rot-canary-off = off (back-compat).
// off → record nothing. auto & manual → record touched files (the tripwire).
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
// <coalmine-shared: markers-append> — synced from hooks/_shared/markers-append.js by build-plugin; edit the partial, not this block
// R14 red: the append half of the marker helpers, synced into the TOUCH hook only (the stop hook never appends; an unused function in
// it is a CodeQL js/unused-local-variable alert). Uses ensureMarkerDir/markerBase from the common markers region.
const MARKER_APPEND_FLAGS = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT
  | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);
function appendMarker(file, text) {
  let fd;
  try {
    fd = fs.openSync(file, MARKER_APPEND_FLAGS, 0o600);
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return false;
    // 16f row 18 (CWK2-044; PR #36 thread, the reviewer's cure): the read side (readMarker) returns null for a marker over MARKER_MAX_BYTES, so an append that would cross the bound
    // makes the WHOLE touched list unreadable at stop time. Refuse the append that would cross it: the new entry is dropped silently (Phoenix #4), the list already written stays readable.
    if (st.size + Buffer.byteLength(text) > MARKER_MAX_BYTES) return false;
    fs.writeSync(fd, text);
    return true;
  } catch { return false; } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
  }
}
// </coalmine-shared: markers-append>

// Defensive edited-file-path extraction across hook payload shapes so the SAME
// hook serves both Claude Code and Antigravity (one core, no fork):
//   Claude Code:  input.tool_input.file_path
//   Antigravity:  input.toolCall.args.<name> (camelCase toolCall) — the AG
//                 PostToolUse payload is not fully documented, so try the common
//                 field names and skip silently when none is present (Phoenix #12).
// The AG PostToolUse matcher gates on edit tools (like CC's Write|Edit|MultiEdit),
// so a read tool's path arg does not reach here in practice; CC shape is tried
// first, keeping CC behavior byte-identical.
function extractEditedPath(input) {
  if (!input || typeof input !== 'object') return null;
  // R14 / B-u1-4a: also toolArgs and a top-level file_path/TargetFile (other platforms' shapes).
  const bags = [input.tool_input, input.toolInput, input.toolArgs, input.toolCall && input.toolCall.args, input];
  for (const bag of bags) {
    if (bag && typeof bag === 'object') {
      for (const k of ['file_path', 'filePath', 'path', 'filename', 'file', 'TargetFile', 'targetFile']) {
        if (typeof bag[k] === 'string' && bag[k]) return bag[k];
      }
    }
  }
  return null;
}

// Per-project calibration: .coalmine.json at root may disable this canary or
// override the mode for the project (principle 9 - calibrate, never assume).
function projectOverride() {
  try {
    const cfg = loadCfg();
    if (!cfg) return null;
    const disabled = cfg.disabledCanaries !== undefined ? cfg.disabledCanaries : cfg.disable; // legacy key honored
    if (Array.isArray(disabled) && (disabled.includes('rot-canary') || disabled.includes('all'))) return 'off';
    const mode = cfg.rotCanaryMode !== undefined ? cfg.rotCanaryMode : cfg.mode; // legacy key honored
    if (mode === 'off' || mode === 'manual') return mode;
  } catch {}
  return null;
}
function getTripwireMaxFileSizeKb() {
  try {
    const cfg = loadCfg();
    // clamp: a raw project value of 0 / negative / NaN would break the size gate
    // (same class as the tempSweepStaleDays clamp). Floor to a positive integer.
    if (cfg && Number.isFinite(cfg.tripwireMaxFileSizeKb)) {
      return Math.max(1, Math.floor(cfg.tripwireMaxFileSizeKb));
    }
  } catch {}
  return 100;
}
function getTripwireMaxLines() {
  try {
    const cfg = loadCfg();
    if (cfg && Number.isFinite(cfg.tripwireMaxLines)) {
      return Math.max(1, Math.floor(cfg.tripwireMaxLines));
    }
  } catch {}
  return 800;
}
function getWatchedExtensions() {
  const defaultExts = [
    '.cs', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.rs', '.go',
    '.java', '.kt', '.kts', '.cpp', '.cc', '.cxx', '.c', '.h', '.hpp', '.rb',
    '.php', '.swift', '.dart', '.fs', '.vb', '.scala', '.m', '.mm',
  ];
  try {
    const cfg = loadCfg();
    if (cfg && Array.isArray(cfg.watchedExtensions) && cfg.watchedExtensions.length > 0) {
      return new Set(cfg.watchedExtensions.map((x) => x.startsWith('.') ? x.toLowerCase() : '.' + x.toLowerCase()));
    }
  } catch {}
  return new Set(defaultExts);
}

// Scratch-space exclude (2026-07-25, dogfood-found): os.tmpdir() is where THIS hook
// keeps its OWN session state (rot-canary-<sid>.*) and where an agent's own throwaway
// scratchpad/harness files live (e.g. a long IC campaign's one-shot harness .mjs under
// the session scratchpad, which sits INSIDE os.tmpdir()) — never ship code, so it must
// never enter the touched/memmoved set. This is a scan-SCOPE exclude, not a security
// boundary: a lexical resolve-and-contain is correct (a missed symlinked-temp edge just
// means the file gets scanned — harmless), no realpath/fail-closed needed. This is the
// SAME asymmetric-derivation shape as isTestFile below and is deliberately NOT
// canonicalized here (ruling 2026-07-26): the miss direction is EXTRA SCANNING (noise),
// never a wrong exemption and never a safety hole, so the lexical compare stays rather
// than hardening a guard with no reachable defect. Boundary-safe
// (a trailing path.sep — "<tmp>X" must never match "<tmp>"); case-insensitive on win32,
// mirroring the isWin precedent used for the .touched dedup below.
function isUnderTmpdir(absPath) {
  const tmp = path.resolve(os.tmpdir());
  let p = path.resolve(absPath);
  let t = tmp;
  if (process.platform === 'win32') { p = p.toLowerCase(); t = t.toLowerCase(); }
  return p === t || p.startsWith(t + path.sep);
}

// Size-tripwire exemptions (coding-style.md amended 2026-07-26): 800 is a review
// SIGNAL, not a cap — the finding is an UNDECLARED over-run. A source file
// crossing tripwireMaxLines with a top-of-file declaration comment is compliant,
// and test files are out of scope entirely (their cohesion unit is the module
// under test). Neither exemption touches the merge-conflict tripwire or the
// .touched recording — the stop-scan still sees the file.
//
// A declaration = a head-of-file comment naming a marker + a line count:
//   // ponytail: <N> lines at declaration — <why splitting would reduce cohesion>
// `waiver:` is accepted alongside `ponytail:` — the tree reached for that word
// independently before the rule existed (scripts/lib/hooks.test.mjs:6). The N is
// HISTORY, not a live claim — deliberately NOT compared to the current count (a
// drifted number must not reopen the finding; that re-sync churn is what the
// amendment killed). Head-bounded: "top-of-file" per the rule, and a mid-file
// ponytail comment that happens to say "<N> lines" about something else must not
// silence the tripwire (deepest real declaration in the flock sits at the end of
// a header block — CoalLedger md-ast.mjs; re-derive with grep, don't trust a
// pinned line number here).
//
// LOOSE ON PURPOSE, and the boundary is measured, not assumed: this pattern also
// matches prose that merely mentions a line count (`/* ponytail: dropped 900
// lines of dead code */`, or that text inside a string literal) — both silence
// the tripwire, verified by probe. Tightening to the rule's literal
// `<N> lines at declaration` form would re-break every declaration the flock
// already wrote, INCLUDING hooks.test.mjs:6, which is the exact cry-wolf case
// this exemption exists to fix — so the looseness is accepted, not overlooked.
// The property that holds instead, and is designed for: the literal `<N>` form
// carries no digits, so the feature's OWN documentation cannot self-silence —
// this comment, config-schema.mjs, the .coalmine.json template and the PS twin's
// comment all still FLAG if they ever cross the cap (probe-verified).
//
// The 2048 slice is the ReDoS bound (mirrors STAMP_WINDOW in coalmine-conductor.js,
// v3.7.9 CM-1): lazy `.*?` before `\d+` backtracks quadratically in LINE LENGTH, and
// a poison line is reachable at shipped defaults — 100k digits + 801 short lines is
// 99.2 KB, under the 100 KB tripwireMaxFileSizeKb cap. Measured through this hook:
// 5424 ms unbounded vs 57 ms control; ~3 ms sliced. Phoenix #3 is ≤100 ms WITH a scan,
// and this is a PostToolUse hook that re-runs on every edit to that file.
const SIZE_DECLARATION_RE = /(?:ponytail|waiver):.*?\d+\s*lines/i;
const SIZE_DECLARATION_HEAD = 30;
const SIZE_DECLARATION_WINDOW = 2048; // no real declaration puts its digits past column 2048
function hasSizeDeclaration(lines) {
  const head = Math.min(lines.length, SIZE_DECLARATION_HEAD);
  for (let i = 0; i < head; i++) {
    if (SIZE_DECLARATION_RE.test(lines[i].slice(0, SIZE_DECLARATION_WINDOW))) return true;
  }
  return false;
}

// Test-file classifier — naming CONVENTIONS, not path identity: basename markers
// (.test./.spec./test_/_test. and friends, delimiter-anchored so contest.js never
// matches) plus test-directory segments, compared case-insensitively on every
// platform (a convention check, not the volume case-folding trap). Segments are
// consulted only BELOW the project root (findGitRoot of the resolution base) so
// an unlucky ancestor like /home/test cannot classify a whole tree as tests and
// silently retire the tripwire for that user.
// ponytail: delimiter-less suffix names (FooTests.cs, FooTest.java) are missed
// unless a test dir places them — extend the basename regex if that class shows
// up flagged in practice.
// NAMED RESIDUAL (the ancestor guard leaks in one config): inside the home folder
// findGitRoot still climbs past a non-git workspace, so when an OUTER repo owns the
// .git, a workspace dir merely named test/spec becomes an in-root segment, and
// <outer>/test/proj/src/big.js is silently exempt for that subtree. Outside home it
// no longer climbs on Windows. Narrow config, silent-miss failure mode.
// Deliberately not "fixed" by anchoring on baseDir instead: that only trades this
// miss for a different one (a hook launched with cwd below the real root).
const TEST_DIR_SEGMENTS = new Set(['test', 'tests', '__tests__', 'spec', 'specs']);
// The two sides of the segment compare are derived INDEPENDENTLY — the root from
// process.cwd(), the file from the tool payload — so they can be two different
// SPELLINGS of one directory and the `..` guard below then rejects a path that is
// really inside the root. Measured: macOS CI went red here while ubuntu+windows
// passed, because process.cwd() is kernel-resolved to /private/var/... while the
// payload still says /var/... (.native also expands a Windows 8.3 alias, per
// node/runtime.md section 4). Canonicalize BOTH sides — never one — and never key
// this on a platform name: a symlinked tmpdir is a VOLUME property, and a
// platform test would be wrong on a symlinked-tmp Linux box in the other direction.
// Unresolvable (file already gone) degrades to the lexical compare, which fails
// CLOSED in the exemption sense: no exemption, the tripwire still fires.
//
// DELIBERATE, CONSIDERED INVERSION of node/runtime.md §4 ("fail closed on an
// unresolvable path, never fall back to a lexical resolve") — named here so a future
// §4 audit grepping realpathSync+catch finds a marker instead of a defect. §4 governs
// a CONTAINMENT/authorization compare, where the privileged outcome is "proceed", so a
// lexical fallback there could let something through. Here the privileged outcome is
// the EXEMPTION, so the same fallback DENIES it — the closed direction. The inversion
// is safe because of THIS call site, not because of the helper.
// ponytail: `physical()` is deliberately general-purpose but is NOT safe for a
// containment compare — its catch is fail-OPEN for anything whose privileged outcome
// is "proceed". Reusing it to guard a write/delete needs §4's fail-closed catch
// (rethrow / refuse), not this one.
// Nuance, NOT a defect: if BOTH sides fall back, the compare succeeds lexically and an
// exemption can be granted — unreachable on the live path (the only caller runs after
// the file was opened and read, so its dirname provably exists) and the blast radius is
// one un-emitted advisory line.
function physical(p) {
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
}
function isTestFile(absPath, baseDir) {
  const bn = path.basename(absPath).toLowerCase();
  if (/(^|[._-])(test|spec)s?[._-]/.test(bn)) return true;
  const rel = path.relative(physical(findGitRoot(baseDir)), physical(path.dirname(absPath)));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false; // at/outside the root: basename verdict only
  return rel.split(path.sep).some((s) => TEST_DIR_SEGMENTS.has(s.toLowerCase()));
}

// 29am (T-29al-3): a record is one line. A name or marker line that holds a C0 control, DEL or a line or paragraph separator
// would write or read a second record line, so the touch hook refuses such a name and the Stop hook skips such a marker line.
const UNSAFE_RECORD_CHARS = new RegExp('[\\x00-\\x1f\\x7f-\\x9f' + String.fromCharCode(0x2028, 0x2029) + ']');

function main() {
  hatch('start', { argv: process.argv[2] ? 'adapter' : 'plain' });
  const ov = projectOverride();
  if (ov === 'off') return hatchGuard('project-off');
  if (rcMode() === 'off') return hatchGuard('rc-mode-off');
  let raw = '';
  try { raw = fs.readFileSync(0, 'utf8'); } catch { return hatchGuard('stdin-unreadable'); }
  if (!raw) return hatchGuard('stdin-empty');

  let input;
  // trim() also strips a leading BOM some shells prepend when piping stdin.
  try { input = JSON.parse(raw.trim()); } catch { return hatchGuard('stdin-bad-json'); }

  const f = extractEditedPath(input);
  if (!f) return hatchGuard('no-edited-path');
  // Resolve a relative path against the payload's workspace when provided (AG launches
  // the hook with its own cwd = the hooks.json dir; CC's payload cwd equals
  // process.cwd(), so this is a no-op on CC — an absolute file_path ignores the base
  // either way). workspacePaths[0] = the current AG spec's field (re-derived
  // 2026-07-23); cwd stays as the CC + legacy fallback.
  const wsBase = Array.isArray(input.workspacePaths) ? input.workspacePaths[0] : undefined;
  const baseDir = (typeof wsBase === 'string' && wsBase)
    || ((typeof input.cwd === 'string' && input.cwd) ? input.cwd : process.cwd());
  const normF = path.resolve(baseDir, f);

  // Never record a file living under the hook's own os.tmpdir() — throwaway lab/scratch
  // (the session scratchpad, a one-shot harness), never ship code. Checked BEFORE
  // anything is recorded, ahead of the MEMORY.md marker branch below (a temp-resident
  // MEMORY.md must not set .memmoved either — temp files count for nothing) and ahead
  // of the watched-extension gate.
  if (isUnderTmpdir(normF)) return hatchGuard('under-tmpdir');
  // 29am (T-29al-3): refused before anything is recorded, like an over-size file; such a name is never scanned.
  if (UNSAFE_RECORD_CHARS.test(normF)) return hatchGuard('unsafe-name');

  // No session key → no consumer (the stop hook bails without one). Record nothing.
  // conversationId = the CURRENT AG spec's session field (re-derived 2026-07-23);
  // session_id (CC's documented core field) + camelCase sessionId stay as fallbacks.
  // MUST match the stop hook's chain — it reads the rot-canary-<sid> state keyed here.
  // (Parsed BEFORE the code-extension gate since the memory-drift marker below
  // needs it for non-code files too; a non-conforming sid still records nothing.)
  const sid = input.conversationId || input.session_id || input.sessionId;
  // Phoenix #10 (sandbox): allowlist the session_id so a traversal-shaped sid (e.g.
  // ../../etc/x) cannot escape os.tmpdir() via path.join. Non-conforming -> bail (fail-silent).
  // AG constraint: Antigravity's session_id format is undocumented — a sid outside this
  // allowlist records nothing there (safe degrade; fail-closed over widening without
  // evidence. The 2026-07-12 AG pilot's cadence DID fire, so real AG sids passed it).
  if (!sid || typeof sid !== 'string' || !/^[A-Za-z0-9_-]+$/.test(sid)) return hatchGuard('no-session-id');
  // R14 (CSV-4/6/7): the markers live in the owner-only <tmpdir>/coalmine/ subdir (markers region above).
  // Resolved lazily below, so an unwatched file pays no mkdir/lstat on the Phoenix #3 happy path.

  // Memory-drift exit-gate marker (2026-07-24): a MEMORY.md edit (any directory) is
  // not a watched code extension, so record it as a 0-byte .memmoved marker BEFORE
  // the extension gate returns — the stop hook's drift check reads it to decide
  // "code moved but MEMORY did not". Swept with the other rot-canary-* temp.
  if (path.basename(normF).toLowerCase() === 'memory.md') {
    // Atomic wx create (O_CREAT|O_EXCL): EEXIST = already recorded this session —
    // swallowed by the catch. No existsSync pre-check (that was a TOCTOU window,
    // js/insecure-temporary-file); wx also refuses to write through a pre-planted
    // symlink. Name stays sid-scoped like the sibling .touched/.smells state (the
    // session-UUID makes it unpredictable — the dismissed-FP class). Since R14 (CSV-4/6/7) it
    // lives in the owner-checked <tmpdir>/coalmine/ subdir (markerBase), not flat in os.tmpdir().
    // `mode: 0o600` stays as defence in depth: when that dir already exists mkdir's mode is a no-op,
    // and this file's own mode is then what scopes it to this user. Same CodeQL sink class as
    // #66/#67 (a temp-dir write with no `mode`); found by the CWK-043 batch sweep, never
    // itself reported. The sid in the name is unpredictability, which that rule does not read.
    const mbase = markerBase(sid);
    let marked = false;
    if (mbase) { try { fs.writeFileSync(mbase + '.memmoved', '', { flag: 'wx', mode: 0o600 }); marked = true; } catch (e) { marked = !!e && e.code === 'EEXIST'; } }
    return marked ? hatch('done', { memory: true }) : hatchGuard('memory-marker-failed'); // .md is never in the watched code-extension set — nothing else to record
  }

  const watchedExts = getWatchedExtensions();
  if (!watchedExts.has(path.extname(normF).toLowerCase())) return hatchGuard('unwatched-extension');
  const base = markerBase(sid);
  if (!base) return hatchGuard('no-marker-dir'); // the marker dir is not ours / not trustworthy: record nothing (fail-silent)
  const touched = base + '.touched';

  // the name is looked for only in the part of the list AFTER the length the Stop hook acknowledged (0 when that is absent, or
  // longer than the list). A name the batch already acknowledged is therefore appended again, one line per batch.
  let listText = '';
  try { listText = readMarker(touched) || ''; } catch {}
  // an acknowledgement belongs to the list it was written for: with no list it is a leftover, and a new list may reach the same length.
  if (!listText) { try { fs.unlinkSync(base + '.scanned'); } catch {} }
  const ackedLen = ackLength(readMarker(base + '.scanned') || '');
  const fromByte = ackedLen !== null && ackedLen <= markerLength(listText) ? ackedLen : 0;
  const pending = Buffer.from(listText, 'utf8').subarray(fromByte).toString('utf8').split('\n').filter(Boolean).map((x) => path.normalize(x));
  const isWin = process.platform === 'win32';
  const fCompare = isWin ? normF.toLowerCase() : normF;
  const existingCompare = isWin ? pending.map((x) => x.toLowerCase()) : pending;
  // `mode: 0o600` for the same threat reason as the sibling markers, NOT because a scanner
  // asked: `appendFileSync` is genuinely not one of js/insecure-temporary-file's 14 modelled
  // sinks, so nothing flags this line — but it is a FLAT os.tmpdir() write in the same
  // directory as `.memmoved`, and it carries MORE than that empty stamp does: the user's
  // edited file paths. Letting the scanner's sink list draw our threat boundary would be the
  // tail wagging the dog (CWK-043 INSPECT M1). `mode` applies at CREATE only — the first
  // append makes the file 0o600, later appends leave it alone, which is what we want.
  const touchedOk = existingCompare.includes(fCompare) || appendMarker(touched, normF + '\n');

  // Tripwire scan — skip very large files to stay inside the latency budget
  // (Phoenix #3: ≤100ms with scan). Default cap 100KB (tripwireMaxFileSizeKb) to
  // prevent CPU lock and token bloat.
  // CWK-137: the shared bounded reader -- lstat first (a FIFO at the edited path blocked the
  // plain open() forever), fstat + size bound on the fd (the old TOCTOU-free shape, kept),
  // over the bound = skipped. No containment root: the edited file may legitimately sit
  // outside the project (the touched list is not project-scoped).
  const text = readRepoFileBounded(normF, null, getTripwireMaxFileSizeKb() * 1024);
  if (text === null) return hatchGuard('unreadable-file');
  const lines = text.split(/\r?\n/);

  const smells = [];
  // A real merge conflict always has an angle-bracket opener/closer. Key the tripwire
  // on those: a bare '=======' line is a common ASCII section banner in source comments,
  // so flag only when a '<<<<<<< '/'>>>>>>> ' line is present (the bracket IS the signal;
  // the '=======' divider alone never fires, so it needs no separate test).
  if (lines.some((l) => /^(<<<<<<< |>>>>>>> )/.test(l))) smells.push('merge-conflict markers');
  const maxLines = getTripwireMaxLines();
  // A file with exactly maxLines content lines + a trailing newline splits to maxLines+1
  // elements; drop that single trailing empty element so a file AT the cap is not flagged.
  const lineCount = lines.length - (lines[lines.length - 1] === '' ? 1 : 0);
  // Exemption order: the cheap count check short-circuits first (happy path pays
  // nothing); the classifier + declaration scan run only on an over-run.
  if (lineCount > maxLines && !isTestFile(normF, baseDir) && !hasSizeDeclaration(lines)) {
    smells.push(`file >${maxLines} lines (${lineCount})`);
  }
  if (smells.length) {
    // One line per file — the stop hook reports each .smells line verbatim.
    // Written through appendMarker (O_NOFOLLOW, 0o600) into the owner-checked <tmpdir>/coalmine/
    // subdir since R14, on the threat grounds of CWK-043 INSPECT M1: this file carries the user's
    // paths PLUS the findings against them. Unmodelled by the query (appendFileSync is not one of its 14 sinks) and
    // hardened anyway — the threat, not the sink list, is the boundary.
    appendMarker(base + '.smells', `${normF}: ${smells.join('; ')}\n`);
  }
  if (!touchedOk) return hatchGuard('touched-write-failed');
  hatch('done', { recorded: true });
}

try { main(); } catch (e) { hatchCrash(e); }
