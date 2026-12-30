// 29ap: named divergence from the canon template, on purpose: this room's own write and refusal rules come ahead of the template.
// CoalMine configurator — edit .coalmine.json from the command line.
// Flags, parsing, validation, and help all come from one table
// (scripts/lib/config-schema.mjs, shared with verify.mjs): a key added there
// is automatically settable, validated, and documented here.
import fs from 'fs';
import { fileURLToPath } from 'node:url';
import { homeDir } from './lib/home-dir.mjs';
import path from 'path';
import { CONFIG_SCHEMA, validateValue } from './lib/config-schema.mjs';
import { stripJsonc } from './lib/jsonc.mjs';
import { projectConfigPath, ownDirDefault, LEGACY_CONFIGS, isGlobalCfgFile } from './lib/config-paths.mjs';
import { FOLDER_FIX, READONLY_FIX, MAX_CONFIG_BYTES, RepoFileChanged, RepoWriteRefused, checkRepoWriteTarget, isNoWriteMode, writeRepoFile } from './lib/repo-fs.mjs';
import { seedOf } from './lib/seed-identity.mjs';
import { moveAndCompare, sourceNote } from './lib/move-aside.mjs';
import { findMarkedRoot, physical } from './lib/project-root.js';
import readText from '../hooks/_shared/read-text.cjs';
import { notPlainText } from './lib/not-plain-text.mjs';
import { isDeepStrictEqual } from 'node:util';
import { addKeyInText, renameKeyInText, setKeyInText, valueHoldsComment } from './lib/config-edit.mjs';
import { leftoverNotes } from './lib/leftovers.mjs';
import { withMarkOf } from './lib/with-mark.mjs';
const { decodeText } = readText;
const SELF = fileURLToPath(import.meta.url); // the usage lines print the full path, so they work from any folder

// The three per-agent-dir shapes were added by the namespace campaign
// (#69+#39, owner-designated 2026-08-08) alongside the LEGACY dotfile: a
// project configured ONLY through the new shape (no `.git` present) would
// otherwise match nothing and fall through to the raw `startDir` fallback —
// the same per-subdir-scatter class hooks/_shared/node-config.js's own
// widened findGitRoot exists to close (this file keeps its own local copy,
// consistent with the existing split between the two — a CJS hook cannot
// import this ESM script's lib, so the logic is duplicated, not shared).
// Additive-only: each new marker can only make the walk stop LOWER/narrower,
// `.git` is checked first and still wins wherever it is present.
const ROOT_MARKERS = [
  '.git',
  '.claude/coal/coalmine.json', '.agents/coal/coalmine.json', '.gemini/coal/coalmine.json',
  '.coalmine.json',
];

// Inside the home folder the markers above count. Outside it only a .git does: in the start folder any .git, above it
// only one this account owns (scripts/lib/project-root.js). The nested legacy file marks only the folder configure was
// run from: the writer never moves a file it finds on an ancestor.
function findGitRoot(startDir) {
  const start = path.resolve(startDir);
  const hasMarker = (dir) => ROOT_MARKERS.some((m) => fs.existsSync(path.join(dir, m)))
    || (dir === physical(start) && fs.existsSync(path.join(dir, LEGACY_CONFIGS[0])) && !isGlobalCfgFile(path.join(dir, LEGACY_CONFIGS[0])));
  return findMarkedRoot(start, homeDir() || path.parse(start).root, hasMarker) || start;
}

// Names an older version wrote. A file that holds one has it renamed where it stands.
const OLD_NAMES = [['conductor', 'enableConductor'], ['disable', 'disabledCanaries'], ['mode', 'rotCanaryMode'], ['antivirusStalenessDays', 'ruleRevalidateDays']];

// The settings a text holds. Throws where it does not read as JSON with comments, or its root is no object: a string, a number or an
// array there would be written back as that, or throw on the first setting.
function parseSettings(text) {
  const parsed = JSON.parse(stripJsonc(text));
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('the config root must be a JSON object');
  return parsed;
}

// Is `value` what the settings file at `p` holds for `name` now?
function inForce(p, root, name, value) {
  try {
    const seed = seedOf(p, root, MAX_CONFIG_BYTES);
    if (seed === null) return false;
    return isDeepStrictEqual(parseSettings(decodeText(seed.bytes, MAX_CONFIG_BYTES).text)[name], value);
  } catch {
    return false;
  }
}

// The age the hooks read from the global file for tempSweepStaleDays, 7 where it sets none: a project file can only raise it.
function globalSweepDays() {
  try {
    const seed = seedOf(path.join(homeDir(), '.claude', '.coalmine.json'), null, MAX_CONFIG_BYTES);
    const days = parseSettings(decodeText(seed.bytes, MAX_CONFIG_BYTES).text).tempSweepStaleDays;
    if (typeof days === 'number' && Number.isFinite(days)) return Math.max(1, Math.floor(days));
  } catch { /* no global file, or one that does not read */ }
  return 7;
}

// Does the file at `p` read as settings? A broken one may be the only copy of what somebody wrote.
function readsAsSettings(p, root) {
  try {
    const seed = seedOf(p, root, MAX_CONFIG_BYTES);
    if (seed === null) return false;
    const decoded = decodeText(seed.bytes, MAX_CONFIG_BYTES);
    if (decoded.why !== null) return false;
    parseSettings(decoded.text);
    return true;
  } catch {
    return false;
  }
}

function printHelp() {
  const lines = [
    'CoalMine Configurator Utility',
    `Usage: node "${SELF}" [options]`,
    '',
    'Options:',
  ];
  for (const spec of CONFIG_SCHEMA) {
    const flags = [`--${spec.key}`, ...(spec.flags || [])].join(', ');
    lines.push(`  ${flags.padEnd(48)} ${spec.help}`);
  }
  lines.push(`  ${'--global'.padEnd(48)} Write ~/.claude/.coalmine.json (the global layer) instead of the project config`);
  lines.push(`  ${'--help, -h'.padEnd(48)} Show this help message`);
  lines.push('');
  lines.push('Examples:');
  lines.push(`  node "${SELF}" --language th --file-cap 15`);
  lines.push(`  node "${SELF}" --disable rot-canary,drift-canary`);
  lines.push(`  node "${SELF}" --global --update-mode remind`);
  console.log(lines.join('\n'));
}

// Parse one raw CLI value against a spec. Returns { value } or { error }.
function parseValue(spec, raw) {
  switch (spec.type) {
    case 'bool': {
      if (raw !== 'true' && raw !== 'false') {
        return { error: `${spec.key} needs true or false` };
      }
      return { value: raw === 'true' };
    }
    case 'int': {
      // Number() (not parseInt) so a float like "5.9" or a garbage tail like "50abc"
      // is rejected outright rather than silently truncated to 5/50. validateValue
      // then enforces the integer + min/max contract — the SAME check verify.mjs runs
      // on the JSON value, so the CLI parser and the JSON validator cannot drift apart
      // (parseValue used to honor spec.min but not spec.max — a write of 1001 vs max 1000).
      const n = Number(raw);
      const err = validateValue(spec, n);
      if (err) return { error: `${spec.key} ${err}` };
      return { value: n };
    }
    case 'enum': {
      const v = (raw || '').toLowerCase();
      if (!spec.values.includes(v)) {
        return { error: `${spec.key} must be one of: ${spec.values.join(', ')}` };
      }
      if (spec.titleCase && v !== 'auto') {
        return { value: v.charAt(0).toUpperCase() + v.slice(1) };
      }
      return { value: v };
    }
    case 'strArr': {
      if (raw === undefined) {
        return { error: `${spec.key} needs a comma-separated value (pass "" to clear the list)` };
      }
      if (raw === '' || raw === '""') return { value: [] };
      let items = raw.split(',').map((s) => s.trim()).filter(Boolean);
      if (spec.lower) items = items.map((s) => s.toLowerCase());
      return { value: items };
    }
    default:
      return { error: `internal: unknown spec type '${spec.type}'` };
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printHelp();
    process.exitCode = 0;
    return;
  }

  // --global targets the global layer (~/.claude/.coalmine.json); default targets
  // the project config. Hooks merge the two per key, project wins.
  //
  // Per-project READ follows projectConfigPath's rail (namespace campaign
  // #69+#39, owner-designated 2026-08-08 — see lib/config-paths.mjs for the
  // full precedence): own-dir -> other known agent dirs -> LEGACY (nested, then root)
  // dotfile. WRITE goes back to wherever the config was found, EXCEPT a
  // config found at the LEGACY location migrates on this write (INSPECT
  // MEDIUM 2, 2026-08-08: to ownDirDefault, the first agent dir the project
  // ALREADY HAS on disk, never a bare `.claude` — a project that only uses
  // `.agents`/`.gemini` must not get a foreign `.claude/` planted into it) —
  // move-on-CONFIG-WRITE-only (Phoenix #5, a hook never performs this move on
  // a mere read; configure.mjs is a CLI script the user/agent explicitly
  // runs). A config found at another new-shape candidate (e.g.
  // `.agents/coal/coalmine.json`) is NOT force-migrated between agent dirs —
  // it is written back where it already lives.
  const globalIdx = args.indexOf('--global');
  const isGlobal = globalIdx !== -1;
  if (isGlobal) args.splice(globalIdx, 1);
  // 63m6 CW-195: a globalOnly key is read from the global config only, so without --global it is refused here, before any
  // path is computed, read, backed up or written. The flag named in the message is the row's own first flag.
  if (!isGlobal) {
    const onlyGlobal = CONFIG_SCHEMA.find((s) => s.globalOnly && args.some((a) => (s.flags || []).includes(a) || a === `--${s.key}`));
    if (onlyGlobal) {
      const flag = onlyGlobal.flags[0];
      console.error(`${flag} is read from your global config only: run it again with --global (it writes ~/.claude/.coalmine.json).`);
      process.exitCode = 1;
      return;
    }
  }
  // Flag table and parse: judged before the config is read, so a refused option writes nothing and backs nothing up.
  const flagMap = new Map();
  for (const spec of CONFIG_SCHEMA) {
    flagMap.set(`--${spec.key}`, spec);
    for (const f of spec.flags || []) flagMap.set(f, spec);
  }
  const updates = [];
  for (let i = 0; i < args.length; i++) {
    const spec = flagMap.get(args[i]);
    if (!spec) {
      console.error(`Error: Unrecognized option '${args[i]}'`);
      printHelp();
      process.exitCode = 1;
      return;
    }
    const parsed = parseValue(spec, args[++i]);
    if (parsed.error) {
      console.error(`Error: ${parsed.error}`);
      process.exitCode = 1;
      return;
    }
    updates.push([spec.key, parsed.value]);
  }
  if (isGlobal && !homeDir()) {
    console.error('Error: your home folder is not an absolute path, so there is no global config to write. Set HOME (USERPROFILE on Windows) to a full path and re-run; nothing was written.');
    process.exitCode = 1;
    return;
  }
  const projectRoot = findGitRoot(process.cwd());
  // UMB-133: BOTH legacy shapes migrate (`.claude/.coalmine.json`, then the
  // root dotfile). Never on the --global layer: with a project root of `~` the
  // nested shape IS the global file, and moving it would orphan the hooks' read.
  const isLegacyRead = (p) => !isGlobal && LEGACY_CONFIGS.some((l) => path.join(projectRoot, l) === p);
  const readPath = isGlobal
    ? path.join(homeDir(), '.claude', '.coalmine.json')
    : projectConfigPath(projectRoot);
  const writePath = isGlobal
    ? readPath
    : (isLegacyRead(readPath) ? ownDirDefault(projectRoot) : readPath);

  // CWK-137 -- a PROJECT config path is repo-derived. A cloned repo can plant
  // `.claude/coal/coalmine.json -> ~/.bashrc`: the old code read it, copied its bytes
  // into a `.bak` INSIDE the repo, then overwrote the link target (PoC-3, measured on
  // 59ee1e7). Both the read path and the write path are checked BEFORE any read or
  // backup, and a refusal names the path. The --global file is the user's own home
  // file (a dotfile manager legitimately symlinks it), so it gets the regular-file +
  // size bound but NO containment, and its write follows the link as before.
  const lexists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
  const refuse = (p, why) => {
    // a read-only FILE names itself and its fix in the reason (T-29mk-D2): no link advice for it
    if (why.includes(READONLY_FIX)) { console.error(`Error: ${why}.`); process.exitCode = 1; return; }
    // a refused FOLDER already carries FOLDER_FIX in its reason; only a refused FILE gets the file instruction (17a INSPECT LOW-1)
    // a folder where a file belongs is not a link: the link advice would name the wrong fault
    const isFolder = (() => { try { return fs.lstatSync(p).isDirectory(); } catch { return false; } })();
    console.error(`Error: refused to use the config file ${p}: ${why}.${isFolder && !why.includes(FOLDER_FIX) ? ' A folder is there: move it away and re-run.' : ''}`);
    if (!why.includes(FOLDER_FIX) && !isFolder) console.error('CoalMine will not read, back up, or write a config through a link or outside the project. Replace it with a regular file inside the project (or delete it) and re-run.');
    process.exitCode = 1;
  };
  // Every target is checked BEFORE the first write (T-29mk-D2, H2): the config, its new home, and the backup a migration or a malformed config makes.
  if (!isGlobal) {
    // A legacy readPath is MOVED to .bak by this run, never written (29nj N1, BB-533 ruling 6): a read-only one is moved with its mode, so it is not refused.
    const migrating = isLegacyRead(readPath);
    for (const p of new Set([readPath, writePath, readPath + '.bak'])) {
      const why = checkRepoWriteTarget(p, projectRoot, { movedAside: migrating && p === readPath });
      if (why) { refuse(p, why); return; }
    }
  } else {
    // --global follows a link by design (no link check above), but a file with no write bit that would be written or backed up is refused by name
    // first. statSync, not lstat: the mode read is the link target's, the file that would be written.
    for (const p of new Set([writePath, readPath + '.bak'])) {
      let st = null;
      try { st = fs.statSync(p); } catch (e) {
        if (e.code !== 'ENOENT') { refuse(p, `it could not be inspected (${e.code})`); return; }
      }
      if (st && st.isFile() && (st.mode & 0o222) === 0) { refuse(p, `${p} is read-only; nothing was written -- ${READONLY_FIX}`); return; }
    }
  }

  let cfg = {};
  let rawConfig = null;
  let readSeed = null; // BB-533: the raw bytes of the file read here, compared with the moved-aside backup
  let malformed = false; // the config was read and did not parse: backed up before the rebuild, once every check has passed
  let migrationFailed = false; // set when the legacy move did not end clean: the success line is then not printed
  if (lexists(readPath)) {
    readSeed = seedOf(readPath, isGlobal ? null : projectRoot, MAX_CONFIG_BYTES);
    // Present but unreadable, not a regular file, or over the bound: refuse -- rebuilding
    // from defaults would overwrite a file we never managed to read.
    if (readSeed === null) { refuse(readPath, `not a readable regular file of at most ${MAX_CONFIG_BYTES} bytes`); return; }
    // Not UTF-8 text (a stray byte, UTF-16, NULs): refused by name and nothing is written, so no byte the user wrote is replaced.
    const decoded = decodeText(readSeed.bytes, MAX_CONFIG_BYTES);
    if (decoded.why !== null) {
      console.error(`Error: ${notPlainText(readPath, decoded.why, '-- save it as UTF-8 text with no NUL byte in it, or move it away to start a new config, and re-run; nothing was written.')}`);
      process.exitCode = 1;
      return;
    }
    rawConfig = decoded.text;
  }
  // A temp file of ours that an earlier run left beside the file, its copy or the file behind a link is named, never removed.
  let target = writePath;
  if (isGlobal) {
    // README: --global follows a link at ~/.claude/.coalmine.json on purpose (a dotfile manager links it). Resolved once: the real
    // file is written by temp + rename in its own folder, the link stays a link, and a kill never tears the file.
    try { if (fs.lstatSync(writePath).isSymbolicLink()) target = fs.realpathSync.native(writePath); } catch { /* absent or unresolvable: written where it is named, and refused there by name */ }
  }
  for (const note of leftoverNotes([readPath, writePath, target])) console.error(note);

  if (rawConfig !== null) {
    try {
      cfg = parseSettings(rawConfig);
    } catch {
      // Fail loud (scripts-quality §1): a malformed config we would overwrite is a partial failure the user must notice, so the run exits 1
      // even though it continues from defaults. The backup is written at the write step, after every check has passed.
      malformed = true;
      process.exitCode = 1;
    }
  }

  // The new text. A file that reads is edited where it stands, so that every byte outside the values set here (and an old name
  // renamed) stays. A file that is not there, or does not read, is written anew.
  const edited = rawConfig !== null && !malformed;
  const targets = new Map(updates);
  const commented = []; // the settings whose old value holds a comment that the new value does not
  let body;
  if (edited) {
    let text = rawConfig;
    let key = '';
    try {
      for (const [old, name] of OLD_NAMES) {
        if (!Object.hasOwn(cfg, old)) continue;
        key = name;
        if (!Object.hasOwn(cfg, name)) {
          text = renameKeyInText(text, old, name);
          cfg = parseSettings(text);
          continue;
        }
        // Both stand: the old one is touched only by a run that sets this very setting, and then both get the value asked for, since
        // the hooks still read old names. Any other run leaves both as they are.
        if (targets.has(name)) targets.set(old, targets.get(name));
      }
      for (const [name, value] of targets) {
        key = name;
        const json = JSON.stringify(value, null, 2);
        if (!Object.hasOwn(cfg, name)) {
          text = addKeyInText(text, name, json);
        } else if (!isDeepStrictEqual(cfg[name], value)) { // a value the file already holds is left as it is written
          if (valueHoldsComment(text, name)) commented.push(name);
          text = setKeyInText(text, name, json);
        }
      }
      cfg = parseSettings(text);
      body = withMarkOf(readSeed.bytes, text);
    } catch (e) {
      console.error(`Error: ${key} could not be set in ${readPath}: ${e.message}. Nothing was written. Set it by hand.`);
      process.exitCode = 1;
      return;
    }
  } else {
    for (const [key, value] of targets) cfg[key] = value;
    body = JSON.stringify(cfg, null, 2) + '\n';
  }

  // The config is read again, the way it was read first, and its bytes compared with the ones held.
  const sameAsRead = () => {
    if (readSeed === null) return !lexists(readPath);
    let again = null;
    try { again = seedOf(readPath, isGlobal ? null : projectRoot, MAX_CONFIG_BYTES); } catch { again = null; }
    return again !== null && again.bytes.equals(readSeed.bytes);
  };
  // The first look, before the first write: a file saved by somebody else is then seen before a backup is replaced.
  if (!sameAsRead()) {
    console.error(`Error: ${readPath} changed while this ran; run it again. Nothing was written.`);
    process.exitCode = 1;
    return;
  }

  const migrating = isLegacyRead(readPath);
  const unchanged = edited && !migrating && readSeed.bytes.equals(Buffer.from(body));
  // The new text and the copy take the file's mode, so a private file has no copy that others can read.
  const mode = readSeed?.mode;
  const bak = readPath + '.bak';
  const bakRoot = isGlobal ? path.dirname(readPath) : projectRoot;
  let copied = false;

  if (commented.length) {
    const standing = lexists(bak);
    // A move home puts the whole old file at .bak by its own rename, so no copy is made for it.
    if (!migrating && standing) {
      const why = checkRepoWriteTarget(bak, bakRoot);
      if (why) { refuse(bak, why); return; }
      // A backup that does not read as settings may be the only copy of a file somebody broke: it is not replaced.
      if (!readsAsSettings(bak, isGlobal ? null : projectRoot)) {
        console.error(`Error: ${bak} does not read as settings, so it may be the only copy of a file you still need. The list ${commented[0]} in ${readPath} holds a comment, and changing it would put a new copy there. Nothing was written. Move ${bak} away and run again.`);
        process.exitCode = 1;
        return;
      }
    }
    console.warn(`your comment inside ${commented.join(' and ')} goes with the old list; your file as it was goes to ${bak}${standing ? '; it replaces an earlier backup' : ''}`);
    if (!migrating) {
      try {
        writeRepoFile(bak, readSeed.bytes, bakRoot, { mode });
        copied = true;
      } catch (bakErr) {
        console.error(`Error: ${bak} could not be written (${bakErr.message}), so nothing was written.`);
        process.exitCode = 1;
        return;
      }
    }
  }

  if (malformed && !migrating) {
    if (lexists(bak)) {
      // A backup that holds the same bytes is replaced by the same bytes; any other backup is kept, and the run stops.
      let prior = null;
      try { prior = seedOf(bak, isGlobal ? null : projectRoot, MAX_CONFIG_BYTES); } catch { prior = null; }
      const isFile = (() => { try { return fs.lstatSync(bak).isFile(); } catch { return false; } })();
      if (prior === null ? isFile : !prior.bytes.equals(readSeed.bytes)) {
        console.error(`Error: ${bak} already holds another backup, so nothing was written. Move it away and run again.`);
        process.exitCode = 1;
        return;
      }
    }
    try {
      // the backup is the bytes read, mark included, never the decoded text
      writeRepoFile(bak, readSeed.bytes, bakRoot, { mode });
      copied = true;
    } catch (bakErr) {
      console.error(`Error: ${bak} could not be written (${bakErr.message}), so nothing was written.`);
      process.exitCode = 1;
      return;
    }
    console.warn(`Warning: existing config is malformed — backed it up to ${bak} and rebuilding.`);
  } else if (malformed) {
    // BB-533: the migration moves this file aside to <legacy>.bak by one rename, and that rename makes the backup; a copy written here
    // would be replaced by it, so none is written.
    console.warn(`Warning: existing config is malformed. It will be moved aside to ${readPath}.bak with the migration, and the new config starts from defaults.`);
  }

  let appeared = false; // a move home: something stands at the new home by the second look
  try {
    if (!unchanged) {
      if (isGlobal) fs.mkdirSync(path.dirname(writePath), { recursive: true });
      // CWK-137: temp + rename, never through a link in a project. The last look comes after the new text is written beside, so only
      // the rename is left behind it; a move home also asks that nothing has appeared at the new home.
      writeRepoFile(target, body, isGlobal ? path.dirname(target) : projectRoot, {
        mode: migrating && mode !== undefined ? mode | 0o200 : mode,
        lastLook: () => {
          appeared = migrating && lexists(writePath);
          return !appeared && sameAsRead();
        },
      });
    }
    // Move-on-CONFIG-WRITE-only (no-old-version-leftover): the legacy root
    // file is removed only AFTER the new-home write above succeeded, and only
    // when this write actually migrated it (readPath was the legacy file and
    // writePath moved away from it). Best-effort — a failed delete here still
    // leaves a correctly-written new config; the stray legacy file is simply
    // not cleaned up this run.
    if (migrating) {
      // BB-533 (T-29lk-1, T-29mc-1, T-29mc-2): the legacy file is MOVED ASIDE to <legacy>.bak by one rename, never removed in place. The read-back compares
      // the backup with the bytes read at the seed; a change in between is kept in the backup and named. The rename is the only destroying call here.
      const rel = path.relative(projectRoot, readPath);
      // 29nj N2: the mode is read BEFORE the move, with the room's one write-bit test; the rename keeps it, so the backup is read-only as the user left it.
      let legacyReadOnly = false;
      try { legacyReadOnly = isNoWriteMode(fs.lstatSync(readPath).mode); } catch { /* the move below reports a file it cannot reach */ }
      const moved = moveAndCompare({ src: readPath, dest: bak, root: projectRoot, maxBytes: MAX_CONFIG_BYTES, snapshot: readSeed.bytes });
      if (moved.refused) {
        console.error(`Kept ${readPath}: ${bak} is refused (${moved.refused}). The new config (${writePath}) was written; ${rel} is kept.`);
        process.exitCode = 1; migrationFailed = true;
      } else if (!moved.moved) {
        console.error(`Kept ${readPath}: it could not be moved aside to ${bak} (${moved.code}). The new config (${writePath}) was written; ${sourceNote(moved.srcState, rel)}.`);
        process.exitCode = 1; migrationFailed = true;
      } else if (moved.same === null) {
        console.error(`Warning: could not read ${bak} back to check it against what was migrated. The new config (${writePath}) was written; check it against ${bak}.`);
        process.exitCode = 1; migrationFailed = true;
      } else if (moved.same === false) {
        console.error(`Warning: ${readPath} changed while it was moved aside to ${bak}, so the two differ. The new config (${writePath}) was written from what was read; check it against ${bak}.`);
        process.exitCode = 1; migrationFailed = true;
      } else {
        console.log(`Migrated the project config from ${readPath} to ${writePath}; the old file is kept as ${bak}${legacyReadOnly ? ', read-only as it was' : ''} (${moved.replaced ? 'replaced an earlier backup' : 'no earlier backup'}).`);
        console.log('It is yours to keep or delete.');
        console.log(`  If git tracks ${rel}, commit its removal; ${rel}.bak is new to git.`);
      }
    }
    // No lock is taken, so a second run or another program can write over this one right after the rename. What was asked is read
    // back once: a value that is not in force there is said, never claimed as updated.
    // Over the bound the file is not read by anything, so the read-back below cannot say who is at fault.
    const over = Buffer.byteLength(body) > MAX_CONFIG_BYTES;
    const gone = unchanged || over ? undefined : updates.find(([name]) => !inForce(writePath, isGlobal ? null : projectRoot, name, targets.get(name)));
    if (over) {
      console.error(`Error: ${writePath} was written, and it is now larger than ${MAX_CONFIG_BYTES} bytes, the most CoalMine reads: it is not read, and this tool refuses it. Make it smaller by hand.${copied ? ` ${bak} holds it as it was read.` : ''}`);
      process.exitCode = 1;
    } else if (gone) {
      console.error(`Error: ${writePath} was changed by another program right after this run wrote it, and ${gone[0]} is not in force there. Run it again.`);
      process.exitCode = 1;
    } else if (!migrationFailed) {
      console.log(`Successfully updated configuration in: ${writePath}`);
      // The two values config-schema.mjs says count only from the global file.
      const globalOnly = isGlobal ? [] : [...targets].filter(([name, value]) => (name === 'autoFixMode' && value === 'safe') || (name === 'tempSweepStaleDays' && value < globalSweepDays())).map(([name]) => name);
      if (globalOnly.length) console.warn(`${globalOnly.join(' and ')}: this value counts only from the global config, not from this project file. Run it again with --global to set it there.`);
      console.log(JSON.stringify(cfg, null, 2));
    }
  } catch (e) {
    if (e instanceof RepoFileChanged) {
      console.error(`Error: ${appeared ? writePath : readPath} changed while this ran, so it was left as it is. Run it again.${copied ? ` ${bak} holds it as it was read.` : ''}`);
    } else if (e instanceof RepoWriteRefused) {
      // the writer's own sentence, once; after a copy "nothing was written" would not be true
      console.error(copied ? e.message.replace('nothing was written', () => `${bak} holds the same text`) : e.message);
    } else {
      console.error(`${writePath} could not be written (${e.code || e.message}), so it was left as it is.${copied ? ` ${bak} holds the same text.` : ''}`);
    }
    process.exitCode = 1;
  }
}

main();
