#!/usr/bin/env node
// CoalMine conductor (SessionStart) — injects the always-on offer rules so the
// suite drives itself: the user remembers no commands, the agent offers the
// right canary at the right moment, and every costly action asks first.
// Plain stdout becomes session context. Fail-silent, no network, ~0ms.
//
// ponytail: 860 lines at declaration — a Claude Code hook SHIPS AND RUNS AS ONE STANDALONE
// FILE (build-plugin.mjs INLINES the hooks/_shared partials into it; a split would need a
// runtime require of a sibling, which breaks the copy-one-file install, or a bundler, which
// Phoenix #2 forbids). The over-run is the cost of that shipping model — the file is one
// hook's SessionStart path across its three platform adapters. N is HISTORY; `wc -l` is live.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// Onboarding offer is a separate line so .coalmine.json skipOnboarding can drop it.
const ONBOARDING = '- gold-standard (important): no "coalmine: verified" stamp in .claude/rules/, .agents/rules/, AGENTS.md, or STANDARDS.md → offer /gold-standard ONCE this session (Run now / Queue / Skip; respect Skip). Re-offer when a stamp is past its revalidate date.';
// study q21: whether a user can answer is the machine's to decide, the same rule as the Stop hook. Only the exact "1" is attended.
const ROT_CANARY_FIX_TAIL = process.env.CLAUDE_CODE_SESSION_ATTENDED === '1' ? 'offer the fix menu if a user is present).' : 'report only: no user can answer this session).';
const CONDUCTOR_HEAD = [
  '[CoalMine] 9 quality canaries installed. Conduct them (answer in the USER\'S language; offer via your question tool; never auto-run costly work without a chosen option):',
  '- rot-canary: hooks auto-scan touched files at session end (QUICK, capped via autoScanFileCap; ' + ROT_CANARY_FIX_TAIL + ' DEEP whole-repo scan only on request.',
];
const CONDUCTOR_TAIL = [
  '- Specialists — offer on domain entry (never auto-run): deps/packages → supply-chain-audit · schema/contract/serialization → drift-canary · async/retry/failure paths → resilience-audit · hot loops/queries/caches → scale-canary · tests/coupling/DI → testability-canary · logging/metrics/tracing → telemetry-canary · version-sensitive facts → source-grounding.',
  '- Honor every .coalmine.json override if present (the Configure section of the README documents all keys).',
  '- Self error-report: if a CoalMine component misbehaves, OFFER to file it at https://github.com/TheColliery/CoalMine/issues/new/choose with a user-reviewed summary — never auto-submit. For a hook fault, follow `references/problem-report.md` in any CoalMine skill.',
];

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

// --- Self-update: persistent once-per-window throttle stamp -----------------
// Mirrors rot-canary-stop's deterministic sweep gate (Phoenix #8: no randomness,
// the date itself is the only sanctioned time input). The stamp is an ISO date;
// the conductor reads it to decide if a KIND 1 update nudge is due, then
// rewrites it to today's date so the nudge fires at most once per
// updateCheckDays (no re-nag). Sandbox-compliant (Phoenix #10): only ~/.claude
// is touched.
//
// Namespace campaign (#39, owner-designated 2026-08-08): the stamp lives at
// ~/.claude/coal/coalmine/update-check, migrated off the pre-campaign root
// dotfile the same read-new/fallback-old + write-new/delete-old shape
// CoalWash's caliper.mjs already shipped for its own equivalent stamp.
const UPDATE_STAMP_NAME = 'update-check';
const OLD_UPDATE_STAMP_NAME = '.coalmine-update-check';
const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Today as YYYY-MM-DD in UTC — deterministic for a given calendar day, no TZ drift
// between the write and the next read.
function todayISO(now) {
  return new Date(now).toISOString().slice(0, 10);
}

// Whole-day delta between two YYYY-MM-DD strings (b - a), or null if either is
// unparseable. Date.parse on a date-only string is UTC, matching todayISO.
function dayDiff(a, b) {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (isNaN(ta) || isNaN(tb)) return null;
  return Math.floor((tb - ta) / MS_PER_DAY);
}

function updateStampPath() {
  const h = homeDir();
  return h ? path.join(h, '.claude', 'coal', 'coalmine', UPDATE_STAMP_NAME) : null;
}
function oldUpdateStampPath() {
  const h = homeDir();
  return h ? path.join(h, '.claude', OLD_UPDATE_STAMP_NAME) : null;
}

// Read the update-check date: the new location, else the pre-campaign root
// stamp (migration read). null when neither exists / is unreadable.
function readUpdateStamp() {
  for (const p of [updateStampPath(), oldUpdateStampPath()]) {
    if (!p) continue;
    // CWK-137: bounded + regular-file only (a FIFO planted at the stamp path would block
    // SessionStart forever). Home state, so no containment root.
    const body = readRepoFileBounded(p, null, MAX_CONFIG_BYTES);
    if (body !== null) return body.trim();
  }
  return null;
}

// Due when there is no stamp, a corrupt stamp, or the window has elapsed.
function updateDue(stamp, today, days) {
  if (!stamp) return true;
  const d = dayDiff(stamp, today);
  if (d === null || d < 0) return true; // unparseable stamp → self-heal by treating as due; a stamp dated after today is no stamp
  return d >= days;
}

// Crash-safe write: write to a temp sibling then atomically rename over the
// stamp, so a kill mid-write can never leave a half-written (then
// unparseable) stamp. Writes the NEW location, then best-effort deletes the
// old root stamp (no-old-version-leftover) — write-new/delete-old, mirroring
// CoalWash's writeUpdateStamp exactly.
function writeUpdateStamp(today) {
  try {
    const final = updateStampPath();
    if (!final) return;
    const dir = path.dirname(final);
    try { fs.mkdirSync(dir, { recursive: true }); } catch {}
    const tmp = final + '.tmp';
    fs.writeFileSync(tmp, today, 'utf8');
    fs.renameSync(tmp, final);
    const oldStamp = oldUpdateStampPath();
    if (oldStamp) { try { fs.rmSync(oldStamp, { force: true }); } catch { /* best-effort */ } }
  } catch {}
}

// --- Self-update: KIND 1 directive per updateMode ---------------------------
// English directives, localized by the agent — same convention as every other
// conductor line (HEAD: "answer in the USER'S language"). Returns the line to
// inject, or null for modes that emit nothing for kind 1.
function updateDirective(mode, days) {
  switch (mode) {
    case 'ask':
      return `- CoalMine self-update (ask the user ONCE via your question tool, in their language): "How should CoalMine keep itself current?" Offer 3 — **auto** (I check for a newer version about every ${days} days and apply updates when you approve; ~1-2K tokens per check), **remind** (a free periodic reminder; you run \`claude plugin update coalmine@coalmine\` yourself), **off** (no reminders). Save the choice by setting \`"updateMode"\` to the picked value (auto, remind or off) in the global config \`~/.claude/.coalmine.json\` (create the file if it is absent; keep every other key as it is). The plugin ships no scripts/ folder, so there is nothing to run; a CoalMine source checkout also offers \`node scripts/configure.mjs --global --updateMode <value>\`. Do not check now — the saved mode drives future sessions.`;
    case 'auto':
      return '- CoalMine self-update (standing consent — do this now): follow /coalmine:update to web-check the latest CoalMine tag vs the installed plugin.json version. If newer, OFFER `claude plugin update coalmine@coalmine` + `/reload-plugins`; if current, say "up to date"; if git/network is unavailable, say so and suggest updating manually later (never assume).';
    case 'remind':
      return `- CoalMine self-update reminder (relay to the user in their language, no action needed): it has been ~${days}d since the last CoalMine update-check — consider \`claude plugin update coalmine@coalmine\` to refresh, or switch to auto (set \`"updateMode": "auto"\` in \`~/.claude/.coalmine.json\`).`;
    default:
      return null; // 'off' (or unknown) → nothing for kind 1
  }
}

// --- Self-update: KIND 2 gold-rule revalidate scan (free, local) ------------
// Lifts /coalmine:stats past-due detection to an automatic SessionStart nudge —
// but NOT the same date-math as stats.md (corrected 2026-07-09: the old claim
// was false off-default). This hook uses the stamp's OWN literal `revalidate Nd`
// as the threshold directly; /coalmine:stats instead uses the stamp's Nd only to
// PICK a config key (30d -> platformRuleRevalidateDays, 90d -> ruleRevalidateDays)
// and applies THAT key's value — the two agree only while those keys sit at their
// factory defaults (30/90, matching the stamps' own baked-in numbers) and diverge
// the moment either is customized. `ruleRevalidateDays` is this hook's ONLY
// config consumer, and only as a fallback when a stamp is malformed and has no
// parseable Nd (rare). `platformRuleRevalidateDays`, `definitionRevalidateDays`,
// `platformDefinitionRevalidateDays` have NO consumer here: the platform-rule key
// would need the very Nd that's missing when the fallback fires (circular); the
// two definition-* keys govern a different corpus entirely (installed skills'
// references/*.md) that only /coalmine:stats scans. All three are
// /coalmine:stats-only by design, not dead config.
// Local file reads only — no spend, no network.
//
// A cheap global opener locates each stamp; the capturing pattern then runs over
// only a bounded slice per opener. The capturing pattern's two lazy [\s\S]*?
// backtrack O(n^2) on a poisoned .md (an opener with no closing `-->`, or many
// `revalidate Nd` hits before one), so running it whole-file was a quadratic DoS
// reachable on every SessionStart when a cloned/untrusted repo carries a large
// poisoned rule file. Bounding the input the capturing pattern ever sees to a
// constant makes per-opener cost O(1) (so O(n) over the file). Mirrors the same
// STAMP_WINDOW guard in scripts/lib/consistency.mjs (v3.7.9 CM-1).
const STAMP_OPEN = /<!--\s*coalmine:\s*verified/g;
const STAMP_RE = /<!--\s*coalmine:\s*verified\s+(\d{4}-\d{2}-\d{2})([\s\S]*?)-->/;
const REVALIDATE_RE = /revalidate\s+(\d+)d/;
// A real stamp is ~80-150 chars; a well-formed stamp fits easily, a poisoned blob
// can never grow the regex's work past this bound.
const STAMP_WINDOW = 2048;
// R14 / CSV-10: at most this many stamp openers are examined per document. The largest real document on this box
// carries 8 stamps (re-derive: grep -c 'coalmine: verified' over the rules trees); a hostile document of dense
// openers would otherwise cost one 2 KiB regex run per 16 bytes. Past the bound the count undercounts (the safe direction).
const MAX_STAMP_OPENERS = 200;

// CWK-137 -- the KIND 2 walks read REPO-DERIVED paths, so both are bounded. The roots are
// classified with repoEntryKind (lstat + realpath containment, never a following statSync:
// a repo planting `.claude/rules -> /` made the walk traverse the whole filesystem, a 30 s
// timeout measured on 59ee1e7), every document read goes through readRepoFileBounded (a
// `.md` FIFO blocked open() forever), and the walk itself is capped. readdir's Dirent does
// NOT follow links, so a linked subdirectory is never descended into and a linked `.md` is
// judged by repoEntryKind like any other read. Bounds: the largest rule tree on this box
// (every repo under source/repos, measured 2026-09-24) holds 14 files, two levels deep.
// The document bound, measured 2026-09-24 over every repo under source/repos: the largest
// governance markdown is 216,465 B (a zone umbrella mirror; AGENTS.md 216,047 B). Lives here,
// not in the shared node-config region, because only this hook reads documents (CodeQL
// #70-#73); scripts/lib/repo-fs.mjs holds the CLI copy and repo-fs.test.mjs pins the pair.
const MAX_DOC_BYTES = 4 * 1024 * 1024;  // ~19x the largest doc (AGENTS.md grew ~70% in six weeks)
const MAX_RULE_WALK_ENTRIES = 5000;
const MAX_RULE_WALK_DEPTH = 16;
// c37 item 3.4 (hook): the walk reads each REAL document once (a document that passed the containment check is keyed by its
// realpath), stops silently at a cumulative byte budget, and runs once per process: both consumers share the one list of bodies.
const MAX_RULE_WALK_BYTES = 8 * 1024 * 1024; // cumulative across one walk; about 37 of the largest governance document
const ruleDocMemo = new Map(); // root -> bodies

function readRuleDocs(root) {
  const cached = ruleDocMemo.get(root);
  if (cached) return cached;
  const bodies = [];
  const seen = new Set();
  let budget = MAX_RULE_WALK_ENTRIES;
  let bytes = 0;
  let stopped = false;
  const scan = (p) => {
    if (repoEntryKind(p, root) !== 'file') return;
    let real;
    let size;
    try { real = fs.realpathSync.native(p); size = fs.statSync(real).size; } catch { return; }
    if (seen.has(real)) return;
    seen.add(real);
    if (bytes + size > MAX_RULE_WALK_BYTES) { stopped = true; return; } // over budget: stop the walk, silently
    const body = readRepoFileBounded(p, root, MAX_DOC_BYTES);
    if (body === null) return;
    bytes += size;
    bodies.push(body);
  };
  const walk = (dir, depth) => {
    if (depth > MAX_RULE_WALK_DEPTH) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (stopped || --budget < 0) { stopped = true; return; }
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name.endsWith('.md')) scan(p);
    }
  };
  for (const r of ruleRoots(root)) {
    const kind = repoEntryKind(r, root);
    if (kind === 'dir') walk(r, 0);
    else if (kind === 'file') scan(r); // AGENTS.md (a file, not a dir)
    if (stopped) break;
  }
  ruleDocMemo.set(root, bodies);
  return bodies;
}

function forEachRuleDoc(root, visit) { // visit(body) returns true to stop early
  for (const body of readRuleDocs(root)) if (visit(body) === true) return;
}

function countPastDueStamps(root, today, cfg) {
  let count = 0;
  // clamp: a raw negative/0/NaN ruleRevalidateDays would mark every stamp past-due
  // (mass false nagging). Floor to >=1 day (same class as the other config clamps).
  const generalFallback = (cfg && Number.isFinite(cfg.ruleRevalidateDays)) ? Math.max(1, Math.floor(cfg.ruleRevalidateDays)) : 90;
  forEachRuleDoc(root, (body) => {
    STAMP_OPEN.lastIndex = 0;
    let o;
    let openers = 0;
    while ((o = STAMP_OPEN.exec(body)) !== null) {
      if (++openers > MAX_STAMP_OPENERS) break;
      // Match the full stamp only within a bounded slice anchored at this opener.
      const m = STAMP_RE.exec(body.slice(o.index, o.index + STAMP_WINDOW));
      if (m) {
        const rev = m[2].match(REVALIDATE_RE);
        const days = rev ? Number(rev[1]) : generalFallback;
        const d = dayDiff(m[1], today);
        if (d !== null && d > days) count++;
      }
      // Advance past this opener so a zero-length global match can't loop, and
      // overlapping openers inside one window are still each considered.
      if (STAMP_OPEN.lastIndex <= o.index) STAMP_OPEN.lastIndex = o.index + 1;
    }
    return false;
  });
  return count;
}

function pastDueDirective(n) {
  return `- CoalMine rule freshness: ${n} gold-standard rule(s) are past their revalidate date — OFFER /gold-standard RE-VALIDATE via your question tool (Run now / Queue / Skip), in the user's language. Local check only; the user runs it.`;
}

// The KIND 2 scan roots for a project root (shared by the CC and AG paths).
function ruleRoots(root) {
  return [
    path.join(root, '.claude', 'rules'),
    path.join(root, '.agents', 'rules'),
    path.join(root, 'AGENTS.md'),
    // R14 / B-u1-8: gold-standard's FILL home falls back to STANDARDS.md, so its stamps count too.
    path.join(root, 'STANDARDS.md'),
  ];
}

// Cheap existence check (HOOK-LEAN, 2026-07-15): unlike countPastDueStamps this needs no date
// math or window-bounded capture -- it only asks "is there a stamp at all", so it can
// short-circuit on the very first hit. Used to auto-suppress the onboarding offer once the repo
// has been gold-standard'd at least once (no need to keep suggesting a first run every session).
function hasVerifiedStamp(root) {
  let found = false;
  forEachRuleDoc(root, (body) => {
    STAMP_OPEN.lastIndex = 0;
    found = STAMP_OPEN.test(body);
    return found;
  });
  return found;
}

// Builds the head+onboarding+tail scaffold, deciding onboarding suppression against the given
// BASE cwd (skipOnboarding config flag, or a verified stamp ANYWHERE in that base's rule roots —
// either silences it). `base` MUST be the same cwd source the caller's own KIND-2 revalidate
// scan resolves: CC/FileCopy pass process.cwd() (the hook process IS the workspace there);
// AG/Gemini pass their payload-resolved cwd (the hook process may start elsewhere on those
// platforms) — else a verified-stamp repo can still draw a redundant onboarding offer because
// the check looked in the wrong directory. Self-contained fail-safe (never throws, defaults to
// NOT suppressing on any internal error, same as the pre-carve default).
// 16f row 17 (CWK2-044): the one line a hook EMITS so the agent reads the effective autoFixMode instead of merging it itself (hooks-safety.md section 9: where the hook already
// computes the clamped value, emit it). Empty unless a config sets the key. It lives here and in the stop hook, not in the shared region, because the touch hook never reads it.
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

// The rot-canary line is derived from the merged config, never printed as a constant: a scan that
// will not run must not be promised (the session-start context is read by the agent as fact).
function rotCanaryLine(cfg) {
  const disabled = cfg ? (cfg.disabledCanaries !== undefined ? cfg.disabledCanaries : cfg.disable) : undefined;
  if (Array.isArray(disabled) && (disabled.includes('rot-canary') || disabled.includes('all'))) {
    return '- rot-canary: disabled in the config (disabledCanaries); no session-end auto-scan runs. Run it only when the user asks.';
  }
  const mode = cfg ? (cfg.rotCanaryMode !== undefined ? cfg.rotCanaryMode : cfg.mode) : undefined;
  if (mode === 'off' || mode === 'manual') {
    return `- rot-canary: the session-end auto-scan is off (rotCanaryMode: ${mode}). DEEP whole-repo scan only on request.`;
  }
  return CONDUCTOR_HEAD[1];
}

// One line, at most, when a folder above the start folder that an earlier version took for the project no longer counts
// (outside the home folder only). Nothing is read at the old folder: this only names it. Folder names are made one
// line by code point (C0, DEL, U+2028, U+2029 become a space) and cut at 300 characters.
function oneLineName(p) {
  const flat = String(p).split('').map((ch) => {
    const c = ch.charCodeAt(0);
    return (c < 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029) ? ' ' : ch;
  }).join('');
  // Cut on a code point: never leave a lone high surrogate at the end.
  let cut = Math.min(flat.length, 300);
  if (cut < flat.length) { const last = flat.charCodeAt(cut - 1); if (last >= 0xd800 && last <= 0xdbff) cut -= 1; }
  return flat.slice(0, cut);
}

function configNoticeLine(base) {
  const start = walkStart(base);
  const home = homeDir();
  const was = projectRoot.findMarkedRoot(start, home || path.parse(start).root, hasRootMarker, true);
  if (!was) return null;
  const now = findGitRoot(base);
  if (projectRoot.physical(was) === projectRoot.physical(now)) return null;
  const w = JSON.stringify(oneLineName(was)); // a folder name is a quoted JSON string in the line
  const n = JSON.stringify(oneLineName(now));
  if (fs.existsSync(path.join(was, '.git'))) {
    return `- CoalMine config: NOT READ: ${w} has a .git but could not be confirmed as yours, so no CoalMine config or rule file is read from it; the project folder is now ${n}. If ${w} is your project, start the session in it (relay to the user in their language).`;
  }
  const homeAbs = home ? projectRoot.physical(home) : null;
  const homeIsTop = homeAbs !== null && path.dirname(homeAbs) === homeAbs;
  const where = homeIsTop ? 'is not counted as inside your home folder, which is the top folder of the disk' : 'is outside your home folder';
  return `- CoalMine config: NOT READ: ${w} ${where}, so a config file there no longer marks the project; the project folder is now ${n}. If ${w} is your project, run git init in it and start the session there: its config then counts again. Otherwise put the config at ${JSON.stringify(path.join(oneLineName(now), '.claude', 'coal', 'coalmine.json'))} (relay to the user in their language).`;
}

function buildLines(cfg, base) {
  let skipOnboarding = false;
  try { skipOnboarding = !!(cfg && cfg.skipOnboarding === true) || hasVerifiedStamp(findGitRoot(base)); } catch {}
  let notes = [];
  try { notes = configPathNotes(findGitRoot(base)); } catch {}
  try { const af = autoFixLine(cfg); if (af) notes.push('- ' + af); } catch {}
  try { const cn = configNoticeLine(base); if (cn) notes.push(cn); } catch {}
  const head = [CONDUCTOR_HEAD[0], rotCanaryLine(cfg), ...CONDUCTOR_HEAD.slice(2)];
  return skipOnboarding ? [...head, ...notes, ...CONDUCTOR_TAIL] : [...head, ONBOARDING, ...notes, ...CONDUCTOR_TAIL];
}

// UMB-133 (2026-09-21) — REPORT, never skip. A user who writes a project config
// where they reasonably expect it and gets no effect is told so, by name, on
// the one sanctioned channel this hook already has (buildLines feeds all three
// modes — CC stdout, AG injectSteps, Gemini additionalContext; Phoenix #13: no
// new channel, no stderr). Two notes, both constant text around a FIXED path
// from the lists below, and no name taken from the directory (the NOT READ line of
// configNoticeLine is the one line that names a folder, made one line first):
//   * a LEGACY hit -> one migration notice naming the canonical path;
//   * a file at a NON-candidate path -> `IGNORED: <path> is not a config path;
//     canonical = .claude/coal/coalmine.json`.
// SCOPE = a report, not a crawl: existsSync on a closed list (the roots the
// walk already reads), no readdir, no walk. NON_CANDIDATE_CFGS is the bounded
// set of plausible wrong homes: the dotfile shape under the two agent dirs
// that are NOT candidates for it, a bare `coal/coalmine.json` at the root (an
// agent dir dropped), and `.claude/coalmine.json` (the `coal/` dir dropped).
// Entries are filtered against the live candidate list, so a shape promoted to
// a candidate later can never be reported as ignored. Phoenix #3: ~10 stats on
// a SessionStart hook, not a PostToolUse one. Fail-silent: a probe that throws
// costs the conductor nothing (the caller's try/catch, plus this one).
const CANONICAL_CFG = '.claude/coal/coalmine.json';
const NON_CANDIDATE_CFGS = ['.agents/.coalmine.json', '.gemini/.coalmine.json', 'coal/coalmine.json', '.claude/coalmine.json'];
function configPathNotes(root) {
  const notes = [];
  try {
    const rel = (p) => path.relative(root, p).split(path.sep).join('/');
    const candidates = projectConfigCandidates(root);
    const found = candidates.find((c) => fs.existsSync(c) && !isGlobalCfgFile(c));
    if (found && LEGACY_CONFIGS.includes(rel(found))) {
      notes.push(`- CoalMine config migration notice (relay once, in the user's language): ${rel(found)} is the LEGACY config location — still read, but move it to ${CANONICAL_CFG}.`);
    }
    const known = new Set(candidates.map(rel));
    for (const p of NON_CANDIDATE_CFGS) {
      if (known.has(p) || !fs.existsSync(path.join(root, p))) continue;
      notes.push(`- CoalMine config: IGNORED: ${p} is not a config path; canonical = ${CANONICAL_CFG} (relay to the user in their language — settings in it have NO effect).`);
    }
    // UMB-174 (b): the candidate the walk SELECTED exists but is not a readable config ->
    // one UNREADABLE line in the flock's verbatim wording. The selection is unchanged (the
    // walk still picks it and it still contributes nothing); only the silence goes.
    if (found && !isGlobalCfgFile(found)) {
      const { reason } = readCfgResult(found, root);
      if (reason) notes.push(unreadableNote(rel(found), reason, CANONICAL_CFG));
    }
  } catch {}
  // CWK-135 (a): the GLOBAL tier names its OWN path as canonical -- a global config has no
  // project location to move to, so pointing it at .claude/coal/coalmine.json would tell
  // the user to do something that does not fix it (Standard System 4: say what to do next).
  try {
    const home = homeDir();
    const globalFile = home ? path.join(home, '.claude', '.coalmine.json') : null;
    const { reason } = globalFile ? readCfgResult(globalFile, null) : { reason: null };
    if (reason) notes.push(unreadableNote(globalFile, reason, GLOBAL_CANONICAL_CFG));
  } catch {}
  return notes;
}

// The flock string (UMB-174 (b)), verbatim after this room's line prefix. Constant text
// around a FIXED path (a candidate from the closed list, or the global file) and one of the
// four fixed reasons -- never a name taken from the directory or the file's contents.
const GLOBAL_CANONICAL_CFG = '~/.claude/.coalmine.json';
function unreadableNote(where, reason, canonical) {
  return `- CoalMine config: UNREADABLE: ${where} exists but is not a readable config (${reason}); it was skipped — canonical = ${canonical} (relay to the user in their language).`;
}

// --- Antigravity adapter -----------------------------------------------------
// AG mode = an event-name argv (the AG hooks.json template runs
// `node <this file> PreInvocation`; Claude Code invokes with no argv; Gemini's
// own 'SessionStart' argv and the file-copy platforms' 'FileCopy' argv are
// claimed by their own branches in main() and never reach this adapter — see
// the argv table in main()).
// Antigravity never fires SessionStart, and PreInvocation fires on EVERY model
// call — so the injection is guarded to ONCE per session by an atomic marker
// keyed by the payload's session, in a private coalmine/ subdir of os.tmpdir()
// (Phoenix #10 sandbox; rot-canary-stop's stale sweep collects it, Phoenix #1 —
// see the coalmine/ pass in sweepStale()). Emit = the sanctioned single-line
// {"injectSteps":[{"ephemeralMessage": ...}]} JSON — the CURRENT engine's
// PreInvocation output contract (re-derived 2026-07-23 from the installed
// build's own hooks doc; the pilot-era {"additionalContext"} key is a DEAD
// LETTER there — 0 engine hits — and dual-emitting risks protojson rejecting
// the whole payload; ephemeralMessage = transient system message, the advisory
// class). KIND 1 (self-update) is
// deliberately NOT injected on AG: its directives drive `claude plugin update` /
// configure.mjs — Claude Code plugin machinery; AG installs by file-copy, and
// firing here would also consume the CC-side once-per-window stamp. KIND 2
// (rule freshness) is local + platform-neutral and rides the one guarded
// injection.
function djb2(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

// UMB-133 findings-back (INSPECT MEDIUM-1). On AG and Gemini the hook process does NOT run in the
// workspace, so the workspace is named by the stdin PAYLOAD — and it is the workspace's config that
// must take effect, not the hook process's own cwd's. main() therefore reads the payload ONCE, up
// front, derives the base here, and hands it to loadCfg(base): the config GATES (enableConductor,
// disabledCanaries, updateMode) and the config the adapter's buildLines uses then come from the same
// root the adapter already reports on. Deferring the load — rather than re-loading inside each
// adapter — is what makes the gates follow the workspace too; a re-load in the adapter would leave
// `enableConductor:false` in the workspace config silently ignored while the notice beside it
// claimed the config was honoured. A payload that names no workspace yields undefined = the process
// cwd, unchanged. AG: `workspacePaths[0]` (the current spec's field, re-derived 2026-07-23), `cwd`
// as the legacy fallback; Gemini: the payload's `cwd`.
function readPayload() {
  let input = null;
  try { input = JSON.parse(fs.readFileSync(0, 'utf8').trim()); } catch {}
  return input;
}
function payloadBase(mode, input) {
  if (!input || typeof input !== 'object') return undefined;
  const ws = mode === 'SessionStart' ? undefined : (Array.isArray(input.workspacePaths) ? input.workspacePaths[0] : undefined);
  const b = (typeof ws === 'string' && ws) || (typeof input.cwd === 'string' && input.cwd) || undefined;
  return b;
}

function agMain(cfg, updateMode, input) {
  if (!input || typeof input !== 'object') return hatchGuard('no-payload'); // no payload → no session key → skip silently (Phoenix #12)
  // conversationId = the CURRENT AG spec's documented session field (re-derived
  // 2026-07-23); the rest stay defensive legacy fallbacks (transcriptPath is
  // also documented + per-conversation).
  const key = [input.conversationId, input.session_id, input.sessionId, input.transcript_path, input.transcriptPath]
    .find((v) => typeof v === 'string' && v);
  if (!key) return hatchGuard('unkeyable-session'); // un-keyable session: an injection would repeat per model call — skip (fail-closed on spend)
  // Atomic once-per-session latch (CodeQL js/insecure-temporary-file +
  // js/file-system-race — one-flock fix with CoalHearth/CoalFace). The marker
  // lives in a private per-tool subdir (mode 0o700 — closes the shared-/tmp
  // exposure on Unix, a no-op on Windows) and is created with the `wx` flag
  // (O_CREAT|O_EXCL): the write atomically FAILS with EEXIST if the path
  // already exists in ANY form (a prior model call's marker, or a planted
  // file/symlink) — that EEXIST IS the "already injected this session" signal,
  // killing the old check-then-write TOCTOU race AND refusing to write through
  // a symlink target in one syscall.
  // The wx flag guards the marker FILE; the subdir needs its own guard: mkdirSync(recursive)
  // SILENTLY succeeds on a PRE-PLANTED symlink at markerDir (following it, the 0o700 mode NOT
  // applied), so the wx marker would then write THROUGH it into an attacker's dir. lstatSync
  // (does NOT follow the link) rejects a symlink subdir before the write — routed to the SAME
  // per-repo branch as a marker-write failure (CF/CM fail-closed skip; CH emits with the note).
  // FAIL-CLOSED (named divergence from CoalHearth's AG shim, which emits + a
  // "may repeat" note on a write failure): CH's payload is a RECOVERY block —
  // losing it risks losing work, so repeating is the lesser evil. This
  // conductor's payload is ADVISORY, like CoalFace's — repeating it on every
  // model call IS the spam this guard exists to prevent — so ANY create
  // failure (EEXIST, or an unwritable tmp) skips the emit entirely (token
  // burn > one missed nudge).
  const markerDir = path.join(os.tmpdir(), 'coalmine');
  const marker = path.join(markerDir, `ag-conductor-${djb2(key)}.marker`);
  try {
    fs.mkdirSync(markerDir, { recursive: true, mode: 0o700 });
    const dirSt = fs.lstatSync(markerDir);
    if (dirSt.isSymbolicLink()) return hatchGuard('marker-dir-symlink'); // dir-symlink residual -> fail-closed (see above)
    // The folder may already exist, and then mkdir's mode did nothing. So the owner and mode are checked the way the
    // Stop hook's ensureMarkerDir checks them (hooks/_shared/markers.js), so both hooks agree on one folder. On a platform
    // without POSIX uids the check does not apply, as there.
    if (!dirSt.isDirectory()) return hatchGuard('marker-dir-unsafe');
    if (typeof process.getuid === 'function') {
      if (dirSt.uid !== process.getuid() || (dirSt.mode & 0o022) !== 0) return hatchGuard('marker-dir-unsafe');
    }
    // `mode: 0o600` — same class as the sweep stamp in rot-canary-stop.js (CodeQL
    // js/insecure-temporary-file #66/#67's rule: a temp-dir write with no `mode` is the
    // sink; the flag is not read). It is defence in depth now: the folder check above refuses a folder
    // another user made or one open to group or other writes, so this file's mode no longer has to scope it.
    //
    // ── WHAT THAT RESIDUAL ACTUALLY BUYS AN ATTACKER (CWK-044) ─────────────────────────
    // Stated HERE rather than cross-referenced, so a reader who finds the residual named
    // finds its bounds without leaving the file. PRECONDITION (CLOSED for the folder by the check above, since 3.26.1):
    // another local user creates <tmp>/coalmine before we do. What remains of it is named in (b) and (c) below.
    //
    // (a) BOUNDED WORST CASE — DENIAL and METADATA only.
    //     Denial: this session's nudge is skipped, see (b). Cost is one missed ADVISORY
    //     line — by the fail-closed choice above, that is already the lesser evil we
    //     deliberately accept. Nothing the user owns is read, written, or deleted, and no
    //     content of the injected payload can be altered by it.
    //     Metadata: marker existence + mtime, and the djb2 hash of the session key carried
    //     in the FILENAME — directory entries are listable whatever the file's mode, so
    //     0o600 never concealed that. Be exact about what that hash covers, because the key
    //     is whichever of conversationId / session_id / sessionId / transcript_path /
    //     transcriptPath is found FIRST (see the `key` derivation above): it may be an
    //     opaque session id on a spec-conformant payload — `conversationId` is the current
    //     AG spec's documented field and comes first — but it FALLS BACK to a transcript
    //     FILE PATH when those id fields are absent, and such a path can carry a username or
    //     project name. Reachable, not equiprobable: the ordering at the `key` derivation is
    //     the whole reason. djb2 is non-cryptographic and is used here only to
    //     make a short stable filename — it is NOT a secrecy mechanism, so treat this as a
    //     stable per-session fingerprint whose preimage is guessable when the key was a
    //     path. It is still not a credential, and nothing authenticates on it.
    //     NOT obtainable: the marker's CONTENTS (0o600, and it is written
    //     EMPTY — nothing in it to learn), and any write THROUGH a path we own (`wx` is
    //     O_CREAT|O_EXCL, so a pre-planted name is refused rather than followed).
    //
    // (b) FORGERY / SUPPRESSION — REACHABLE, and it is the same mechanism as our own
    //     latch. Planting this exact filename makes our `wx` create hit EEXIST, which we
    //     read as "already injected this session" and fail closed → the nudge is skipped
    //     for that session. We cannot distinguish a forged marker from our own: the file
    //     carries no authenticator, and EEXIST is a bare fact about the name. Content
    //     forgery is vacuous (the marker is empty; only its EXISTENCE is semantic).
    //     Deleting it has the opposite effect — the latch re-opens and the nudge may repeat.
    //
    // (c) DELETE vs READ — different exposures, kept apart on purpose.
    //     READ is governed by the FILE's mode (0o600 → another user cannot read it).
    //     DELETE / RENAME / REPLACE is governed by the DIRECTORY's write+execute bits,
    //     which we do not control when someone else created the dir; 0o600 does not bear on
    //     unlink at all — a file's mode never protects its directory ENTRY. Measured under
    //     WSL2/tmpfs, non-root, and cited with its provenance because this repo's dev box is
    //     NTFS, where every file and directory reports 666 and neither mode exists to test:
    //     dir 0500 + file 0600 → unlink FAILS; dir 0700 + file 0400 → unlink SUCCEEDS — the
    //     pair isolates the DIRECTORY bit as the causal variable. Hence (b) is open while
    //     the contents stay private. The CROSS-USER leg is POSIX semantics rather than any
    //     measurement of ours — it needs a second account this box does not have.
    // ───────────────────────────────────────────────────────────────────────────────────
    fs.writeFileSync(marker, '', { flag: 'wx', mode: 0o600 });
  } catch { return hatchGuard('marker-write-failed'); } // EEXIST (already ran) OR any write failure -> fail-closed, no emit
  // Resolved ONCE, shared by the onboarding check (buildLines) and KIND 2 below — the payload
  // names the workspace (the hook process's own cwd is the hooks.json dir on AG, not the
  // workspace): `workspacePaths[0]` = the current spec's field (re-derived 2026-07-23),
  // `cwd` kept as the legacy fallback.
  const base = payloadBase('PreInvocation', input) || process.cwd();
  const lines = buildLines(cfg, base);
  if (updateMode !== 'off') {
    try {
      const n = countPastDueStamps(findGitRoot(base), todayISO(Date.now()), cfg);
      if (n > 0) lines.push(pastDueDirective(n));
    } catch {}
  }
  process.stdout.write(JSON.stringify({ injectSteps: [{ ephemeralMessage: lines.join('\n') }] }) + '\n');
}

// --- Gemini CLI adapter -------------------------------------------------------
// Gemini mode = the literal argv 'SessionStart' (the gemini-settings-hooks.json
// template runs `node <this file> SessionStart`) — disjoint from AG's argv
// values (PreInvocation) and from CC's no-argv invocation, so the three never
// collide (checked by exact match in main(), BEFORE the AG truthy check).
// Unlike AG's PreInvocation (fires on EVERY model call, needing the marker
// guard above), Gemini's SessionStart genuinely fires once per session — no
// marker/session-key machinery needed, fire as-is. Content mirrors the AG
// path: KIND 1 (self-update) stays excluded (its directives drive
// `claude plugin update` / configure.mjs — Claude Code plugin machinery;
// Gemini installs by file-copy like AG, and firing here would also consume
// the shared CC-side update stamp); KIND 2 (rule freshness) is local +
// platform-neutral and always runs. Output is the NESTED
// {"hookSpecificOutput":{"additionalContext": ...}} shape
// geminicli.com/docs/hooks/reference documents for SessionStart (verified
// 2026-07-15) — distinct from AG's flat {"additionalContext": ...}: the bug
// this adapter fixes, since the old code routed Gemini through agMain, whose
// flat shape Gemini's SessionStart hook silently drops.
function geminiMain(cfg, updateMode, input) {
  // Honor the payload's cwd exactly like agMain (one-flock): the hook process's
  // own cwd is not guaranteed to be the workspace; a stdin payload cwd is
  // authoritative when present. Absent/garbage stdin → fall back to
  // process.cwd() (a no-op when Gemini supplies no cwd). Resolved ONCE, shared
  // by the onboarding check (buildLines) and KIND 2 below.
  const base = payloadBase('SessionStart', input) || process.cwd();
  const lines = buildLines(cfg, base);
  if (updateMode !== 'off') {
    try {
      const n = countPastDueStamps(findGitRoot(base), todayISO(Date.now()), cfg);
      if (n > 0) lines.push(pastDueDirective(n));
    } catch {}
  }
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { additionalContext: lines.join('\n') } }) + '\n');
}

function main() {
  hatch('start', { argv: process.argv[2] ? 'adapter' : 'plain' });
  let updateMode = 'ask';
  let updateCheckDays = 14;
  let cfg = null;
  // The adapters (Gemini 'SessionStart', AG = any other truthy argv, but not 'FileCopy') take their
  // workspace from the stdin payload, read once here; CC / FileCopy have no payload base and read
  // process.cwd() exactly as before.
  const mode = process.argv[2];
  const adapter = mode && mode !== 'FileCopy';
  const payload = adapter ? readPayload() : null;
  try {
    cfg = loadCfg(adapter ? payloadBase(mode, payload) : undefined);
    if (cfg && (cfg.enableConductor === false || cfg.conductor === false)) return hatchGuard('conductor-off'); // legacy key honored
    const disabled = cfg && (cfg.disabledCanaries !== undefined ? cfg.disabledCanaries : cfg.disable); // legacy key honored
    if (Array.isArray(disabled) && (disabled.includes('conductor') || disabled.includes('all'))) return hatchGuard('conductor-disabled');
    if (cfg && typeof cfg.updateMode === 'string') {
      const v = cfg.updateMode.toLowerCase();
      if (v === 'ask' || v === 'auto' || v === 'remind' || v === 'off') updateMode = v;
    }
    if (cfg && Number.isInteger(cfg.updateCheckDays) && cfg.updateCheckDays >= 1 && cfg.updateCheckDays <= 365) {
      updateCheckDays = cfg.updateCheckDays;
    }
  } catch {}

  // Gemini mode (argv === 'SessionStart', see the Gemini adapter above) —
  // checked FIRST, before the generic-truthy AG branch below.
  if (process.argv[2] === 'SessionStart') { hatch('adapter', { name: 'gemini' }); geminiMain(cfg, updateMode, payload); return; }

  // File-copy mode (argv === 'FileCopy' — the platform-configs for Copilot CLI /
  // Kiro / Augment / Devin CLI / Junie): platforms whose hook OUTPUT contract is
  // (best-guess) the plain CC stdout shape, but whose INSTALL is a file-copy,
  // not the CC plugin. Identical to the CC path below EXCEPT KIND 1
  // (self-update) is skipped, stamp write included: its directives drive
  // `claude plugin update` / configure.mjs — CC plugin machinery, a wrong
  // instruction on a file-copy install — and firing would consume the shared
  // update-check stamp (~/.claude/coal/coalmine/update-check), throttling a
  // co-installed real CC's own nudge for ~updateCheckDays (the same exclusion
  // AG and Gemini already make). KIND 2 (local, platform-neutral) still rides.
  // Exact-match BEFORE the generic-truthy AG branch, same ordering rule as
  // Gemini: a named mode must
  // never fall through into the AG shape.
  const fileCopy = process.argv[2] === 'FileCopy';

  // AG mode: any OTHER truthy argv → the Antigravity adapter (once-per-session
  // marker guard + injectSteps emit). The config gates above already ran.
  // Never 'SessionStart' or 'FileCopy' — those argv values are claimed above.
  if (process.argv[2] && !fileCopy) { hatch('adapter', { name: 'ag' }); agMain(cfg, updateMode, payload); return; }

  // CC / file-copy path: process.cwd() IS the workspace here (unlike AG/Gemini, whose hook
  // process may start elsewhere) — the onboarding check reads it directly, same cwd source
  // this same path's own KIND 2 below uses.
  const lines = buildLines(cfg, process.cwd());

  // KIND 1 — skill version. Throttled by the persistent stamp: fires at most once
  // per updateCheckDays. 'off' emits nothing and skips the stamp entirely.
  // File-copy mode skips ALL of it, stamp included (see the FileCopy note above).
  if (!fileCopy && updateMode !== 'off') {
    try {
      const today = todayISO(Date.now());
      // no home, no stamp to keep: the line has no throttle, so it is not printed
      if (updateStampPath() && updateDue(readUpdateStamp(), today, updateCheckDays)) {
        const directive = updateDirective(updateMode, updateCheckDays);
        if (directive) lines.push(directive);
        writeUpdateStamp(today); // throttle → no re-nag until the window elapses
      }
    } catch {}
  }

  // KIND 2 — gold-rule revalidate. Free + local, gated only by updateMode !== 'off'
  // (not the update stamp): runs every session start like the onboarding offer.
  if (updateMode !== 'off') {
    try {
      const today = todayISO(Date.now());
      const n = countPastDueStamps(findGitRoot(process.cwd()), today, cfg);
      if (n > 0) lines.push(pastDueDirective(n));
    } catch {}
  }

  hatch('done', { lines: lines.length });
  process.stdout.write(lines.join('\n'));
}

try { main(); } catch (e) { hatchCrash(e); }
