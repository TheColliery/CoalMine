#!/usr/bin/env node
// Stages one directory per skill under dist-claude-ai/<name>/, copied from
// plugin/skills/<name>/ with ONLY the SKILL.md frontmatter `description`
// field rewritten to a 200-char skill-listing cap (our own cross-platform cap
// is 1024, desc-cap.mjs). claude.ai's skills page, read 2026-10-02, states a
// 1,024-char limit, so the 200 trim is conservative: a description that is too
// short still uploads, one that is too long may not. It stays until one real
// upload at the longer length is on record. A DERIVED artifact;
// skills/*/SKILL.md and plugin/skills/*/SKILL.md are never touched. The
// claude-ai-zips workflow zips each staged directory and attaches it to
// the GitHub Release as an asset. The workflow zips each staged FOLDER from its
// parent, so an archive holds <name>/SKILL.md (a SKILL.md at the archive root is
// not recognized as a skill) and checks every archive's layout before upload.
// Canonical exemplar: CoalMine.
//
// THE ENTRY GUARD: the build runs only as the entry point, never on import, which would run it against the importer's
// cwd and set the importer's own exit code. The compare is on REAL paths: import.meta.url is the loader's realpath of the entry while process.argv[1] is only path.resolve'd,
// so a lexical compare through a junction or a symlinked folder never matches and the guard fails OPEN (the script silently does nothing). Both sides go through fs.realpathSync.native
// (never the plain call, which does not expand a Windows 8.3 short name); where either cannot be resolved the PLAIN resolved paths are compared, the house entry guard (release-notes.mjs).
// CoalLedger's own copy failed CLOSED there (an unresolvable path read as not the entry); the canon compares plain paths instead, so a build of an entry whose real path cannot be read still runs.
//
// REPRODUCIBLE, AND REFUSING WHAT IT CANNOT PACKAGE. A junction or symlink directly under plugin/skills is refused by name too. A symlink or any entry that is neither a regular file nor a folder is REFUSED, never
// followed (copyFileSync would read the link's target into a public asset); an entry whose name starts with a dot is not staged at any depth (a nested .DS_Store); a name with a
// control character is refused. When SOURCE_DATE_EPOCH is set (whole seconds, 1980 or later: the reproducible-builds variable, which the workflow sets to the tag commit's time) every
// staged file and folder gets that mtime, because zip stores mtimes and a time of the build would make every rebuild a different archive. The zip step then zips a sorted list.
//
// Entry-point imports node builtins only at the top level (node/runtime.md
// §1) — local libs are dynamic, inside main().
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'node:url';

const startOf = (url) => { const f = fileURLToPath(url), p = process.platform === 'win32' ? f.replaceAll('\\', '/') : f; return /^[\p{L}\p{M}\p{N} _.:/()+@~-]+$/u.test(p) ? `node "${p}"` : `"the full path of ${p.slice(p.lastIndexOf('/') + 1)}, started with node"`; }; // starts that file from any folder; the same line in every script that prints a start

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(scriptDir, '..');
const pluginSkills = path.join(repo, 'plugin', 'skills');
const outDir = path.join(repo, 'dist-claude-ai');
// The root's licence and its notice go into every staged folder: whoever passes a skill ZIP on owes both (Apache-2.0, section 4), and can give only what the ZIP held. The workflow's ZIP check looks for
// this line in a tag's own copy of this script to know whether that tag's ZIPs hold them.
const LICENCE_FILES = ['LICENSE', 'NOTICE'];

const hasControlChar = (name) => [...name].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
const byCodeUnit = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true }).sort(byCodeUnit)) {
    if (entry.name.startsWith('.')) continue; // a dotfile or dot-folder is not packaged, at any depth
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (hasControlChar(entry.name)) throw new Error(`${JSON.stringify(entry.name)} has a control character in its name`);
    // The listing's own type: a symlink or junction is seen as itself (Node reads a junction as a link), never followed.
    if (entry.isSymbolicLink() || !(entry.isDirectory() || entry.isFile())) throw new Error(`${s} ${NOT_FILE_OR_FOLDER}`);
    if (entry.isDirectory()) {
      if (!fs.lstatSync(s).isDirectory()) throw new Error(`${s} ${NOT_FILE_OR_FOLDER}`);
      copyDirRecursive(s, d);
    } else copyFileOnce(s, d);
  }
}

// A file is copied from ONE descriptor. It is opened without following
// a link where the platform can, the descriptor is judged by fstat, and the name is pinned AFTER the open: it must still be the file the descriptor
// holds (no link, same device and inode), or the stage refuses. The lstat-then-copyFileSync that stood here judged the name before the copy opened it,
// so a name swapped between the two was followed. The release-notes.mjs readChangelog shape, used here for the same refusal.
const NOT_FILE_OR_FOLDER = 'is neither a regular file nor a folder (a symlink or special file is refused, not followed)';
const OPEN_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);
const LINK_OPEN_ERRORS = new Set(['ELOOP', 'EMLINK', 'EFTYPE']);
// A file in a skill folder is read whole by the copy below, so it is read under a byte bound: ours, far above any file a skill ships, and not the platform's own limit. A file past it is refused before it is read, and a
// file that grows past it between the size check and the read is refused too (the read stops one byte over the bound). The release-notes.mjs readChangelog shape.
const MAX_SKILL_FILE_BYTES = 33554432;
function readBounded(fd, from, size) {
  if (size > BigInt(MAX_SKILL_FILE_BYTES)) throw new Error(`${from} is ${size} bytes, past the byte bound of ${MAX_SKILL_FILE_BYTES}: refused before it is read`);
  const chunk = Buffer.allocUnsafe(65536);
  const parts = [];
  let total = 0;
  for (let got; (got = fs.readSync(fd, chunk, 0, Math.min(chunk.length, MAX_SKILL_FILE_BYTES + 1 - total), null)) > 0;) {
    total += got;
    if (total > MAX_SKILL_FILE_BYTES) throw new Error(`${from} is more than ${MAX_SKILL_FILE_BYTES} bytes by the read (it grew after the size check), past the byte bound: refused`);
    parts.push(Buffer.from(chunk.subarray(0, got)));
  }
  return Buffer.concat(parts, total);
}
function copyFileOnce(from, to) {
  let fd;
  try { fd = fs.openSync(from, OPEN_FLAGS); } catch (e) {
    if (e && LINK_OPEN_ERRORS.has(e.code)) throw new Error(`${from} ${NOT_FILE_OR_FOLDER}`);
    throw e;
  }
  try {
    const open = fs.fstatSync(fd, { bigint: true });
    if (!open.isFile()) throw new Error(`${from} ${NOT_FILE_OR_FOLDER}`);
    const named = fs.lstatSync(from, { bigint: true });
    if (named.isSymbolicLink() || named.dev !== open.dev || named.ino !== open.ino) throw new Error(`${from} changed while it was staged: refused, not followed`);
    fs.writeFileSync(to, readBounded(fd, from, open.size), { mode: Number(open.mode & 0o777n) });
  } finally {
    fs.closeSync(fd);
  }
}

// every file and folder under dir gets the same mtime (children first, then the folder), so the archive does not depend on when it was built
function stampTree(dir, seconds) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) stampTree(p, seconds);
    else fs.utimesSync(p, seconds, seconds);
  }
  fs.utimesSync(dir, seconds, seconds);
}

// null when SOURCE_DATE_EPOCH is unset; the seconds when it is a whole number of 1980 or later (zip cannot store an earlier time); else a refusal
function sourceDateEpoch(env) {
  const raw = env.SOURCE_DATE_EPOCH;
  if (raw === undefined) return null; // set but empty (a failed git log in the workflow) is a refusal below, never a silent non-reproducible build
  if (!/^\d{1,12}$/.test(raw) || Number(raw) < 315532800) throw new Error(`SOURCE_DATE_EPOCH must be whole seconds, 1980-01-01 or later (got ${JSON.stringify(raw)})`);
  return Number(raw);
}

// Replace the frontmatter `description:` field (bare/quoted single-line, or
// a block scalar with indented continuation lines) with a single-line
// quoted value — the trimmed description is always <= the platform cap and
// never needs the block-scalar form. The rewritten lines end as the file's own first line does.
function replaceDescriptionField(text, newValue) {
  const m = text.match(/^---(\r?\n)([\s\S]*?)\r?\n---/);
  if (!m) throw new Error('no frontmatter block found');
  const eol = m[1];
  const lines = m[2].split(/\r?\n/);
  const i = lines.findIndex((l) => l.startsWith('description:'));
  if (i === -1) throw new Error('no description key in frontmatter');
  let end = i + 1;
  const v = lines[i].slice('description:'.length).trim();
  if (/^[>|][-+]?$/.test(v)) {
    // A blank line inside a block scalar does not end it: the scan carries blanks through, ends after the last indented line,
    // and stops at the next top-level field, so no tail of the old description is left in the frontmatter of a shipped SKILL.md.
    for (let j = i + 1; j < lines.length && /^(\s|$)/.test(lines[j]); j++) if (/\S/.test(lines[j])) end = j + 1;
  }
  const escaped = newValue.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const newLines = [...lines.slice(0, i), `description: "${escaped}"`, ...lines.slice(end)];
  return text.slice(0, m.index) + ['---', ...newLines, '---'].join(eol) + text.slice(m.index + m[0].length);
}

async function main() {
  const { frontmatterField } = await import('./lib/desc-cap.mjs');
  const { trimDescription, CLAUDE_AI_DESC_CAP } = await import('./lib/claude-ai-trim.mjs');

  // The folder is listed once, before anything is deleted, and "does not exist" is read from the listing's own
  // ENOENT; the existsSync that stood here judged the name before the listing did. Any other failure to list it is a named FAIL too, never a raw crash.
  let listed;
  try { listed = fs.readdirSync(pluginSkills, { withFileTypes: true }); } catch (e) {
    console.error(e.code === 'ENOENT'
      ? `FAIL: ${pluginSkills} does not exist — run ${startOf(new URL('build-plugin.mjs', import.meta.url))} first.`
      : `FAIL: ${pluginSkills} could not be listed (${e.code || e.message}) — run ${startOf(new URL('build-plugin.mjs', import.meta.url))} first.`);
    process.exitCode = 1;
    return;
  }

  let epoch;
  try { epoch = sourceDateEpoch(process.env); } catch (e) {
    console.error(`FAIL: ${e.message}`);
    process.exitCode = 1;
    return;
  }
  for (const f of LICENCE_FILES) {
    const st = fs.lstatSync(path.join(repo, f), { throwIfNoEntry: false });
    if (st?.isFile() && st.size > 0) continue;
    console.error(`FAIL: the repository root has no ${f} (missing, empty or not a plain file); every skill ZIP carries the root's LICENSE and NOTICE, so nothing was staged.`);
    process.exitCode = 1;
    return;
  }
  fs.rmSync(outDir, { recursive: true, force: true });
  // Each entry of plugin/skills is read by lstat, never by its Dirent alone: a junction reads as a link, so a filter on isDirectory() drops it with exit 0.
  // A dot name is not a skill: it is not staged, and the run names it on a `skipped <name>` line; a plain file is not a skill; a folder is one; a symlink,
  // junction or special entry is refused by name below, never skipped and never followed.
  const skills = [];
  for (const entry of listed.sort(byCodeUnit)) {
    if (entry.name.startsWith('.')) { console.log(`skipped ${entry.name}`); continue; } // named, never silent: a dot folder is not a skill
    const st = fs.lstatSync(path.join(pluginSkills, entry.name));
    if (st.isDirectory()) skills.push({ name: entry.name, refused: false });
    else if (st.isSymbolicLink() || !st.isFile()) skills.push({ name: entry.name, refused: true });
  }
  // An EMPTY plugin/skills is a failure too: the loop below would never run and the workflow would attach no asset, reported as a success.
  if (skills.length === 0) {
    console.error(`FAIL: ${pluginSkills} holds no skill directories -- nothing to stage; run ${startOf(new URL('build-plugin.mjs', import.meta.url))} first.`);
    process.exitCode = 1;
    return;
  }
  let failed = 0;
  for (const skill of skills) {
    if (skill.refused) {
      console.error(`FAIL ${skill.name}: is neither a regular file nor a folder (a symlink or junction is refused, not followed or skipped)`);
      failed++;
      process.exitCode = 1;
      continue;
    }
    try {
      const srcDir = path.join(pluginSkills, skill.name);
      const destDir = path.join(outDir, skill.name);
      copyDirRecursive(srcDir, destDir);
      for (const f of LICENCE_FILES) {
        const from = path.join(repo, f), to = path.join(destDir, f);
        // the listing says how a name is written: `license` is another file than LICENSE on one volume and the same on the next, so it is refused on both
        for (const e of fs.readdirSync(destDir, { withFileTypes: true })) {
          if (e.name.toUpperCase() !== f || (e.name === f && e.isFile() && fs.readFileSync(to).equals(fs.readFileSync(from)))) continue;
          throw new Error(`holds a ${e.isDirectory() ? 'folder' : 'file'} named ${e.name}, which is not the repository root's ${f}: rename it (the root's goes into every ZIP under that name)`);
        }
        if (!fs.existsSync(to)) copyFileOnce(from, to); // one that is there is the root's own text, looked at above; a read-only one could not be written again
      }
      const skillMdPath = path.join(destDir, 'SKILL.md');
      const text = fs.readFileSync(skillMdPath, 'utf8');
      const description = frontmatterField(text, 'description');
      if (description == null) throw new Error('no description field found');
      const trimmed = trimDescription(description, CLAUDE_AI_DESC_CAP);
      fs.writeFileSync(skillMdPath, replaceDescriptionField(text, trimmed), 'utf8');
      if (epoch !== null) stampTree(destDir, epoch);
      console.log(`staged ${skill.name} (description ${description.length} -> ${trimmed.length} chars)`);
    } catch (e) {
      console.error(`FAIL ${skill.name}: ${e.message}`);
      failed++;
      process.exitCode = 1;
    }
  }
  console.log(`Done: ${skills.length - failed}/${skills.length} skill(s) staged into ${outDir}, ${failed} failed`);
}

// dev:ino of what a path names, or null where the volume gives none (stat fails, or answers ino 0: a zero id would make any two files one)
function fileIdentity(p) {
  try {
    const s = fs.statSync(p, { bigint: true });
    return s.ino === 0n ? null : `${s.dev}:${s.ino}`;
  } catch {
    return null;
  }
}

function isMainModule(url) {
  if (!process.argv[1]) return false;
  const self = fileURLToPath(url);
  try {
    return fs.realpathSync.native(self) === fs.realpathSync.native(process.argv[1]);
  } catch {
    // the real path cannot be resolved: compare file identity (stat follows a link, so a symlinked temp folder still matches); where stat gives no identity (it fails, or a volume answers ino 0) the
    // plain paths are the last resort
    const a = fileIdentity(self);
    const b = fileIdentity(process.argv[1]);
    return a !== null && b !== null ? a === b : path.resolve(self) === path.resolve(process.argv[1]);
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
