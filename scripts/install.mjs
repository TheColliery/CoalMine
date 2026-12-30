#!/usr/bin/env node
// ponytail: 1027 lines on purpose -- one entry: main() and its helpers share module-level state (the repo paths, PLATFORM_CONFIGS, the hook markers), so a split would pass that state through every helper as parameters
// CoalMine installer — copy ALL skills/<name>/ into a target agent's skills dir.
// Performs build-time injection of shared sections from skills/_shared/.
// Generates platform-specific auto-trigger config files (idempotent append).
// Cross-platform (Windows + Unix).
//
// Usage (run from YOUR project root — project targets resolve against cwd):
//   Claude Code users: prefer the plugin (/plugin install coalmine@coalmine) —
//   it serves the same conformed skills and auto-wires hooks. The claude target
//   below is for setups that can't use the plugin.
//   node scripts/install.mjs claude        → ~/.claude/skills/        (global)
//   node scripts/install.mjs antigravity   → ./.agents/skills/        (project, cwd)
//   node scripts/install.mjs copilot       → ./.github/skills/        (project, cwd)
//   node scripts/install.mjs codex         → ./.agents/skills/        (project, cwd)
//   node scripts/install.mjs <PATH>        → <PATH>/                  (any dir)

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadShared as loadSharedFrom, listSkills, installSkillDir, sweepInstallLeftovers, expectedSkillFiles } from './lib/render.mjs';
import { loadInstallRecord, saveInstallRecord, folderHashes, sameHashes } from './lib/install-record.mjs';
import { homeDir } from './lib/home-dir.mjs';
import { TARGETS, detectPresentAgents } from './lib/targets.mjs';
import { MANIFEST_NAME, hashInstalledTree } from './lib/manifest.mjs';
import { projectConfigCandidates, ownDirDefault, isGlobalCfgFile } from './lib/config-paths.mjs';
import { FOLDER_FIX, READONLY_FIX, MAX_CONFIG_BYTES, MAX_DOC_BYTES, repoEntryKind, readRepoFileBounded, readRepoBytesBounded, checkRepoDirTarget, checkRepoWriteTarget, writeRepoFile, RepoFileChanged, RepoWriteRefused } from './lib/repo-fs.mjs';
import { seedOf } from './lib/seed-identity.mjs';
import { moveAndCompare, sourceNote } from './lib/move-aside.mjs';
import { notPlainText } from './lib/not-plain-text.mjs';
import { isOldCoalMineHook, isSinceV324, hookRanScripts } from './lib/old-hook-texts.mjs';
import { installText, uninstallText } from './lib/trigger-file.mjs';
import { withMarkOf } from './lib/with-mark.mjs';
import { leftoverNotes } from './lib/leftovers.mjs';
import readText from '../hooks/_shared/read-text.cjs';
const { decodeText } = readText;

// CWK-137 -- every path below cwd is REPO-DERIVED, i.e. untrusted: a cloned repository can
// plant `.github/copilot-instructions.md -> ~/.bashrc`, a junction on `.agents`, or a FIFO
// at `.git`. Reads go through readRepoFileBounded, writes through writeRepoFile, and a
// refusal is LOUD (a message naming the path and what to do, and exitCode 1) -- never a
// silent skip, never a write through the link.
// A refused FOLDER (a link, junction or file on the chain) already carries its own instruction (FOLDER_FIX); a refused FILE gets the file instruction (17a INSPECT LOW-1).
// A read-only FILE carries its own instruction (READONLY_FIX, T-29mk-D2): it gets no link advice either.
const refuseMsg = (what, why) => (why.includes(FOLDER_FIX) || why.includes(READONLY_FIX)) ? `  [refused] ${what}: ${why}.` : `  [refused] ${what}: ${why} -- CoalMine will not write through a link or outside this project. Replace it with a regular file inside the project (or remove it) and re-run.`;
function lexists(p) {
  try { fs.lstatSync(p); return true; } catch { return false; }
}
// The containment root for a skills target: a PROJECT target (under cwd) must stay inside
// cwd; the global `claude` target and an explicit PATH are the user's own choice of
// directory, so the root is the target itself (a symlinked file inside it is still refused).
function skillsRootFor(targetKey, dest) {
  return Object.hasOwn(TARGETS, targetKey) && targetKey !== 'claude' ? process.cwd() : dest;
}

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELF = fileURLToPath(import.meta.url); // the usage lines print the full path, so they work from any folder
const skillsSrc = path.join(repo, 'skills');
const sharedDir = path.join(skillsSrc, '_shared');
const platformDir = path.join(repo, 'platform-configs');

// Platform config output paths (relative to cwd) and their templates
const PLATFORM_CONFIGS = {
  cursor:   { dest: path.join(process.cwd(), '.cursor', 'rules', 'coalmine-trigger.mdc'),        tpl: 'cursor.mdc.template' },
  windsurf: { dest: path.join(process.cwd(), '.windsurf', 'rules', 'coalmine-trigger.md'),       tpl: 'windsurf.md.template' },
  cline:    { dest: path.join(process.cwd(), '.clinerules'),                                     tpl: 'clinerules.template' },
  copilot:  { dest: path.join(process.cwd(), '.github', 'copilot-instructions.md'),              tpl: 'copilot-instructions.template' },
  antigravity: { dest: path.join(process.cwd(), '.agents', 'rules', 'coalmine-trigger.md'),     tpl: 'windsurf.md.template' },
  amp:      { dest: path.join(process.cwd(), '.agents', 'rules', 'coalmine-trigger.md'),        tpl: 'windsurf.md.template' },
  goose:    { dest: path.join(process.cwd(), '.agents', 'rules', 'coalmine-trigger.md'),        tpl: 'windsurf.md.template' },
  junie:    { dest: path.join(process.cwd(), '.agents', 'rules', 'coalmine-trigger.md'),        tpl: 'windsurf.md.template' },
  gemini:   { dest: path.join(process.cwd(), '.gemini', 'rules', 'coalmine-trigger.md'),        tpl: 'windsurf.md.template' },
};

// ─── Load shared sections (render core lives in lib/render.mjs) ────────────
// CWK-071: returns null on failure (instead of exiting) -- every caller below
// checks for null and returns from main() itself, which is the only thing that
// can actually stop the remaining work from this helper's own frame.
function loadShared() {
  try {
    return loadSharedFrom(sharedDir);
  } catch (e) {
    console.error(`Failed to load shared sections: ${e.message}`);
    process.exitCode = 1;
    return null;
  }
}

// ─── Idempotent append of platform config ──────────────────────────────────
const CM_START = '<!-- COALMINE:START -->';
const CM_END   = '<!-- COALMINE:END -->';
// For clinerules (# style comments):
const CM_START_HASH = '# COALMINE:START';
const CM_END_HASH   = '# COALMINE:END';

// a user's file that does not decode as UTF-8 is refused by name, never read as text and written back changed.
const notPlainUtf8 = (rel, why) => `  [refused] ${notPlainText(rel, why, '-- save it as UTF-8 text with no NUL byte in it and re-run; the file is left as it is.')}`;
// The places a trigger file still holds, one line each, in the order the function gives them (from the bottom up). Line numbers
// are those of the file as it stands after the run.
const PLACE_LINE = {
  A: (rel, p) => `  [kept] ${rel}: lines ${p.a} to ${p.b}, from one CoalMine marker to the other, are not a text CoalMine wrote, so the file was left as it is. To get this version's text: copy your own lines from between the two markers to below line ${p.b}, delete what is between the two markers, keep the two marker lines, and run this again.`,
  C: (rel, p) => `  [kept] ${rel}: lines ${p.a} to ${p.b}, from one CoalMine marker to the other, are not a text CoalMine wrote, so they were left. Copy your own lines from between the two markers to below line ${p.b}, then delete lines ${p.a} to ${p.b}.`,
  D: (rel, p) => `  [kept] ${rel}: line ${p.a} is a CoalMine marker without its other half, so nothing beside it was touched. Delete that line, and the lines CoalMine wrote right beside it, up to the next marker or the first line that you wrote; what you wrote stays.`,
  F: (rel, p, start) => `  ${rel}: line ${p.a} still holds "${start}" and was not touched. If a CoalMine section stands there, delete it by hand. If it is your own sentence, there is nothing to do.`,
};
const printPlaces = (rel, places, start) => { for (const p of places) console.warn(PLACE_LINE[p.kind](rel, p, start)); };

function upsertConfig(destFile, tplFile) {
  try {
    const tplPath = path.join(platformDir, tplFile);
    if (!fs.existsSync(tplPath)) { console.warn(`  [warn] template not found: ${tplFile}`); return; }
    const tplText = readRepoFileBounded(tplPath, repo, MAX_DOC_BYTES);
    if (tplText === null) throw new Error(`template refused or absent: ${tplFile}`);
    const tplContent = tplText.trim();

    const isHash = tplFile.includes('clinerules');
    const start  = isHash ? CM_START_HASH : CM_START;
    const end    = isHash ? CM_END_HASH   : CM_END;

    // CWK-137: the destination is repo-derived. Check it BEFORE reading or writing, so a
    // `-> ~/.bashrc` link is refused instead of appended to (PoC-2, measured on 59ee1e7).
    const root = process.cwd();
    const why = checkRepoWriteTarget(destFile, root);
    if (why) { console.warn(refuseMsg(path.relative(root, destFile), why)); process.exitCode = 1; return; }

    for (const note of leftoverNotes([destFile])) console.warn(note);
    if (!lexists(destFile)) {
      try {
        writeRepoFile(destFile, tplContent + '\n', root, { lastLook: () => !lexists(destFile) });
      } catch (e) {
        if (!(e instanceof RepoFileChanged)) throw e;
        console.warn(leftAlone(path.relative(root, destFile), e, null));
        process.exitCode = 1;
        return;
      }
      console.log(`  created ${path.relative(root, destFile)}`);
      return;
    }
    const seed = seedOf(destFile, root, MAX_DOC_BYTES);
    if (seed === null) {
      console.warn(refuseMsg(path.relative(root, destFile), `unreadable or larger than ${MAX_DOC_BYTES} bytes`));
      process.exitCode = 1;
      return;
    }
    const decoded = decodeText(seed.bytes, MAX_DOC_BYTES);
    if (decoded.why !== null) {
      console.warn(notPlainUtf8(path.relative(root, destFile), decoded.why));
      process.exitCode = 1;
      return;
    }
    const existing = decoded.text;
    // An update splices in only the marker-delimited block, so template content outside the markers (e.g. the cursor.mdc YAML
    // frontmatter) is not repeated on every re-run; an added section is the whole template.
    const ts = tplContent.indexOf(start);
    const te = tplContent.indexOf(end);
    const block = ts !== -1 && te !== -1 && te > ts ? tplContent.slice(ts, te + end.length) : tplContent;
    const r = installText(existing, { start, end, block, whole: tplContent });
    const rel = path.relative(root, destFile);
    if (r.did === 'kept') process.exitCode = 1;
    else {
      try {
        writeRepoFile(destFile, withMarkOf(seed.bytes, r.text), root, { mode: seed.mode, lastLook: () => holds(destFile, root, seed.bytes) });
      } catch (e) {
        console.warn(leftAlone(rel, e, null));
        process.exitCode = 1;
        return;
      }
      console.log(`  ${r.did} ${rel}`);
    }
    printPlaces(rel, r.places, start);
  } catch (e) {
    console.warn(`  [warn] could not write config ${destFile}: ${e.message}`);
    process.exitCode = 1;
  }
}

// Does the file still hold the bytes that were read? The last look before a rename over it.
function holds(file, root, bytes) {
  const again = seedOf(file, root, MAX_DOC_BYTES);
  return again !== null && again.bytes.equals(bytes);
}

// The one sentence for a trigger file that was to be rewritten and was left as it is. `bak` is its copy, where one was made.
function leftAlone(rel, e, bak) {
  if (e instanceof RepoFileChanged) return `  [kept] ${rel}: it changed while this ran, so it was left as it is. Run this again.${bak ? ` ${bak} holds it as it was read.` : ''}`;
  // the writer's own sentence, once; after a copy "nothing was written" would not be true
  if (e instanceof RepoWriteRefused) return `  ${bak ? e.message.replace('nothing was written', () => `${bak} holds the same text`) : e.message}`;
  return `  ${rel} could not be written (${e.code || e.message}), so it was left as it is.${bak ? ` ${bak} holds the same text.` : ''}`;
}

// ─── Old git hooks: taken away, and the backup put back ──────────────────────
// CoalMine installs no git hook. A hook an earlier CoalMine installed is taken away, and the backup it recorded is put back
// over it. Only the project's own .git/hooks is looked at; where git reads hooks from another folder, the printed note says so.
const HOOK_NAMES = ['pre-commit', 'pre-push'];
const W1_LINE = (name) => `  removed the git hook an earlier CoalMine installed: ${name}. CoalMine installs no git hook any more.`;
const W2_LINE = (name) => `  put back your own git hook, which an earlier CoalMine had set aside: ${name}. CoalMine installs no git hook any more.`;

// Does a hook that is not exactly one of the texts CoalMine wrote name CoalMine in its first five lines? Then it is the user's
// own, or an old one of ours that they edited: it is kept, and named. Past the fifth line it is left as it is.
const NAMES_COALMINE_RE = /^#\s*(?:CoalMine\b|Generated by CoalMine\b)/;
function namesCoalMine(content) {
  return content.split('\n', 5).some((line) => NAMES_COALMINE_RE.test(line));
}

// Printed at every install and uninstall, once a run, last of the hook step: it decides nothing about the folders.
const NOTE_1 = `  Only if a CoalMine older than 3.29.0 was ever installed for this project:`;
const NOTE_2 = `  its two git hooks, pre-commit and pre-push, may still lie in the hooks folder that git reads for this project. The README, "Uninstall", says how to find them and what to do.`;
const RAN_LINE = `  It ran this project's scripts/test.mjs and scripts/verify.mjs before each commit; if you want that, call them from your own hook.`;

// The backup id a CoalMine hook recorded (its `want=` line), or '' (no backup of ours); null when it has no want= line.
function parseBackupHash(content) {
  const m = /^want='([0-9a-f]*)'$/m.exec(content);
  return m ? m[1] : null;
}

// git's blob id of these bytes, in the hash the recorded id's length names (40 SHA-1, 64 SHA-256). Any other length
// yields a digest of another length, which matches nothing.
function gitBlobId(bytes, recorded) {
  return createHash(recorded.length === 64 ? 'sha256' : 'sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

// What ends a backup that is kept. With no hook beside it, the backup is moved to the hook's place or deleted. With a hook
// beside it, the clause that the old hook stops every commit (or push) is said only where that hook is one of the texts from v3.24.0 on.
function finishLine(hookName, backupPath, hookPath, hookText) {
  if (hookText === undefined) return `To finish: move it to ${hookPath} if it is your hook, or delete it.`;
  const stops = isSinceV324(hookText) ? `; until then the old hook stops every ${hookName === 'pre-push' ? 'push' : 'commit'}` : '';
  return `To finish: move ${backupPath} over ${hookPath} if it is your hook, or delete both${stops}.`;
}

// The project's own plain .git/hooks, as { dir, root }, is the only folder this code reads. 'shape' when .git or hooks is any
// other entry (a file, a link, a junction): nothing there is read or changed; null when there is nothing to read.
function projectHooksFolder(projectDir) {
  const gitPath = path.join(projectDir, '.git');
  if (repoEntryKind(gitPath, projectDir) !== 'dir') return lexists(gitPath) ? 'shape' : null;
  const hooksPath = path.join(gitPath, 'hooks');
  if (!lexists(hooksPath)) return null;
  return repoEntryKind(hooksPath, projectDir) === 'dir' ? { dir: hooksPath, root: projectDir } : 'shape';
}

// Removes the old CoalMine hooks, and puts back the backup each one recorded. The same function runs at uninstall
// and at every install: nothing of ours in the folder means nothing is removed. `uninstall` changes one word in a warning,
// never the exit code. The two-line note is printed by the wrapper below, once per run, whatever the steps did.
function removeOldGitHooks(opts) {
  try { removeOldGitHooksSteps(opts); }
  finally { console.log(NOTE_1); console.log(NOTE_2); }
}
function removeOldGitHooksSteps({ uninstall }) {
  let found;
  try { found = projectHooksFolder(process.cwd()); }
  catch (e) { console.warn(`  [warn] failed to look for git hooks: ${e.message}`); process.exitCode = 1; return; }
  if (found === null) return;
  if (found === 'shape') return;
  const { dir, root } = found;
  let ranScripts = false;
  try {
    const dirWhy = checkRepoDirTarget(dir, root);
    if (dirWhy) { console.warn(refuseMsg('git hooks', dirWhy)); process.exitCode = 1; return; }
    // The hook's text when its bytes decode as UTF-8, else null: a file that does not decode is not CoalMine's.
    const readHook = (p) => {
      const bytes = lexists(p) ? readRepoBytesBounded(p, root, MAX_DOC_BYTES) : null;
      if (bytes === null) return null;
      const d = decodeText(bytes, MAX_DOC_BYTES);
      return d.why === null ? bytes.toString('utf8') : null;
    };
    for (const hookName of HOOK_NAMES) {
      const hookPath = path.join(dir, hookName);
      const backupPath = hookPath + '.pre-coalmine';

      // A backup is discarded only when it is, whole, one of the texts CoalMine wrote; nothing else is ever discarded.
      // 29kk: the backup's bytes and identity are seeded here and re-checked before it is restored over the wrapper (T-29jw-5).
      const backupSeed = seedOf(backupPath, root, MAX_DOC_BYTES);
      // The ownership test reads the decoded text: a backup that does not decode is not ours, so it is never discarded.
      const backupDecoded = backupSeed === null ? null : decodeText(backupSeed.bytes, MAX_DOC_BYTES);
      if (backupDecoded !== null && backupDecoded.why === null && isOldCoalMineHook(backupSeed.bytes.toString('utf8'))) {
        fs.unlinkSync(backupPath);
        console.log(`  discarded stale CoalMine backup: ${hookName}.pre-coalmine`);
      }

      if (lexists(backupPath) && lexists(hookPath)) {
        // The backup goes back only over a hook that is one of ours. A hook the user wrote AFTER install (or one we cannot
        // read) is theirs: restoring over it destroyed it (B-u2-4). Both files stay; the user merges them.
        const cur = readHook(hookPath);
        if (cur === null || !isOldCoalMineHook(cur)) {
          console.warn(`  [kept] ${hookName}: the hook there now is not one CoalMine wrote -- left untouched, and your backed-up hook stays at ${backupPath}. Merge them yourself, then delete the backup.`);
          process.exitCode = 1;
          continue;
        }
      }
      if (lexists(backupPath)) {
        // CWK-137: restore by content, through the contained writer -- never a copy that
        // follows a link at either end. An unreadable/linked backup is left in place.
        const why = backupSeed === null ? `${backupPath} is not a readable regular file inside the hooks dir` : checkRepoWriteTarget(hookPath, root);
        if (why) { console.warn(refuseMsg(`git hook ${hookName}`, why)); process.exitCode = 1; continue; }
        // Restore only the backup the installed wrapper recorded (its blob id). A backup that does not match stays where it is.
        // The blob id is of the bytes, so a backup that does not decode as UTF-8 is restored as the bytes it is.
        const wrapperText = readHook(hookPath);
        const recorded = parseBackupHash(wrapperText ?? '');
        if (!recorded || gitBlobId(backupSeed.bytes, recorded) !== recorded) {
          // A hook from before v3.21.2 is taken away here too, and the backup stays where it is. A hook from v3.21.2 on stays as it is.
          if (hookRanScripts(wrapperText)) {
            const why = checkRepoWriteTarget(hookPath, root);
            if (why) { console.warn(refuseMsg(`git hook ${hookName}`, why)); process.exitCode = 1; continue; }
            fs.unlinkSync(hookPath);
            console.log(W1_LINE(hookName));
            ranScripts = true;
            console.warn(`  [kept] ${hookName}: ${backupPath} is not the backup CoalMine recorded, so it is not restored. ${finishLine(hookName, backupPath, hookPath, undefined)}`);
          } else {
            console.warn(`  [kept] ${hookName}: ${backupPath} is not the backup CoalMine recorded, so it is not restored. ${finishLine(hookName, backupPath, hookPath, lexists(hookPath) ? readHook(hookPath) : undefined)}`);
          }
          process.exitCode = 1;
          continue;
        }
        // The backup is the user's and moves over the wrapper by ONE rename (mode kept, nothing copied or
        // unlinked), then the moved file is read back against the bytes read at the seed. The rename replaces CoalMine's wrapper, which the recorded
        // blob check above judged ours.
        const restore = moveAndCompare({ src: backupPath, dest: hookPath, root, maxBytes: MAX_DOC_BYTES, snapshot: backupSeed.bytes });
        if (restore.refused) {
          console.warn(refuseMsg(`git hook ${hookName}`, restore.refused));
          process.exitCode = 1;
          continue;
        }
        if (!restore.moved) {
          console.warn(`  [kept] ${hookName}: the backup could not be moved over the hook (${restore.code}); ${sourceNote(restore.srcState, backupPath)}, and CoalMine's hook stays in place.`);
          process.exitCode = 1;
          continue;
        }
        if (restore.same === null) {
          console.warn(`  ${hookName}: the restored hook at ${hookPath} could not be read back to check it against ${backupPath}. Check ${hookPath}.`);
          process.exitCode = 1;
          continue;
        }
        if (restore.same === false) {
          console.warn(`  ${hookName}: ${backupPath} changed while it was restored over ${hookPath}, so the two differ. Check ${hookPath}: it holds the backup as it was when the restore ran.`);
          process.exitCode = 1;
          continue;
        }
        console.log(W2_LINE(hookName));
        if (hookRanScripts(wrapperText)) ranScripts = true;
      } else {
        const b = readHook(hookPath);
        if (b !== null && isOldCoalMineHook(b)) {
          // a file in the hooks folder is removed only when it is one of the texts CoalMine wrote; a read-only one is refused
          const why = checkRepoWriteTarget(hookPath, root);
          if (why) { console.warn(refuseMsg(`git hook ${hookName}`, why)); process.exitCode = 1; continue; }
          fs.unlinkSync(hookPath);
          console.log(W1_LINE(hookName));
          if (hookRanScripts(b)) ranScripts = true;
        } else if (b !== null && namesCoalMine(b)) {
          console.warn(`  [kept] ${hookName}: ${hookPath} names CoalMine but is not exactly what CoalMine wrote, so it is left; read it, and delete it if you do not need it.`);
        }
      }
    }
  } catch (e) {
    console.warn(`  [warn] failed to ${uninstall ? 'uninstall' : 'install'} git hooks: ${e.message}`);
    process.exitCode = 1; // CWK-142 round 2: a failed uninstall is not a success (the warning stays)
  } finally {
    if (ranScripts) console.log(RAN_LINE);
  }
}

// ─── Config Uninstallation ───────────────────────────────────────────────────
// Returns true when a [kept] line was printed for the trigger file: it still holds something the last line must not call cleared.
function uninstallConfig(arg) {
  try {
    const cfg = Object.hasOwn(PLATFORM_CONFIGS, arg) ? PLATFORM_CONFIGS[arg] : undefined; // R14 B-u2-7: own-key only
    if (!cfg) return false;

    const destFile = cfg.dest;

    // Read-then-handle-ENOENT (no existsSync precheck): absent/unreadable = nothing to uninstall.
    // CWK-137: absent = nothing to uninstall; present but a link / oversized / not a
    // regular file = REFUSED loudly (the edit would otherwise go through the link).
    for (const note of leftoverNotes([destFile])) console.warn(note);
    if (!lexists(destFile)) return false;
    const root = process.cwd();
    const why = checkRepoWriteTarget(destFile, root);
    // The trigger config is the user's file too: its raw bytes are read once here, and the move-aside below compares against them.
    const contentSeed = why ? null : seedOf(destFile, root, MAX_DOC_BYTES);
    if (contentSeed === null) {
      console.warn(refuseMsg(path.relative(root, destFile), why || `unreadable or larger than ${MAX_DOC_BYTES} bytes`));
      process.exitCode = 1;
      return false;
    }
    const decoded = decodeText(contentSeed.bytes, MAX_DOC_BYTES);
    if (decoded.why !== null) {
      console.warn(notPlainUtf8(path.relative(root, destFile), decoded.why));
      process.exitCode = 1;
      return false;
    }

    const isHash = cfg.tpl.includes('clinerules');
    const start  = isHash ? CM_START_HASH : CM_START;
    const end    = isHash ? CM_END_HASH   : CM_END;
    const r = uninstallText(decoded.text, { start, end });
    const content = r.text;
    const kept = r.places.some((p) => p.kind === 'C' || p.kind === 'D');

    if (r.did) {
      // BB-533: the file as it was before this run stands at <file>.bak, one backup, the newest. Where only blanks would be left, one
      // rename to .bak is the whole act. Where something of the person's stays, the file never leaves its name: the copy is written
      // first, then the new text beside, then a last look, then one rename over it.
      const rel = path.relative(root, destFile);
      const bak = destFile + '.bak';
      if (!content.trim()) {
        const moved = moveAndCompare({ src: destFile, dest: bak, root, maxBytes: MAX_DOC_BYTES, snapshot: contentSeed.bytes });
        if (moved.refused) {
          console.warn(refuseMsg(rel, moved.refused));
          process.exitCode = 1;
          return false;
        }
        if (!moved.moved) {
          console.warn(`  [kept] ${rel}: it could not be moved aside to ${bak} (${moved.code}), so the CoalMine block stays. ${sourceNote(moved.srcState, rel)}.`);
          process.exitCode = 1;
          return true;
        }
        if (moved.same === null) {
          console.warn(`  ${rel}: the moved file could not be read back to check it against what was read. Your file is at ${bak}.${moved.replaced ? ' An earlier backup was replaced.' : ''}`);
          process.exitCode = 1;
        } else if (moved.same === false) {
          console.warn(`  ${rel}: the file changed while it was moved aside to ${bak}, so the two differ. Check ${rel} against ${bak}.${moved.replaced ? ' An earlier backup was replaced.' : ''}`);
          process.exitCode = 1;
        }
        if (moved.same === true) console.log(`  removed empty trigger config: ${rel} (your file is kept at ${bak}, ${moved.replaced ? 'replaced an earlier backup' : 'no earlier backup'})`);
      } else {
        const bakWhy = checkRepoWriteTarget(bak, root);
        if (bakWhy) {
          console.warn(refuseMsg(rel, bakWhy));
          process.exitCode = 1;
          return true;
        }
        // Looked at before anything is written, so that a file saved by somebody else is seen before an earlier backup is replaced.
        if (!holds(destFile, root, contentSeed.bytes)) {
          console.warn(leftAlone(rel, new RepoFileChanged(), null));
          process.exitCode = 1;
          return true;
        }
        const replaced = lexists(bak);
        let copied = null;
        try {
          writeRepoFile(bak, contentSeed.bytes, root, { mode: contentSeed.mode });
          copied = bak;
          writeRepoFile(destFile, withMarkOf(contentSeed.bytes, content), root, { mode: contentSeed.mode, lastLook: () => holds(destFile, root, contentSeed.bytes) });
        } catch (e) {
          console.warn(leftAlone(rel, e, copied));
          process.exitCode = 1;
          return true;
        }
        console.log(`  removed trigger config block from ${rel}; your file as it was is kept at ${bak} (${replaced ? 'replaced an earlier backup' : 'no earlier backup'}), and it is yours to keep or delete.`);
      }
      console.log(`  If git tracks ${rel}, commit ${content.trim() ? 'the change' : 'its removal'}; ${rel}.bak is new to git.`);
    }
    if (kept) process.exitCode = 1;
    printPlaces(path.relative(root, destFile), r.places, start);
    return kept;
  } catch (e) {
    console.warn(`  [warn] failed to uninstall config: ${e.message}`);
    process.exitCode = 1; // CWK-142 round 2: a failed uninstall is not a success (the warning stays)
    return false;
  }
}

// ─── Skill folder ownership (29ae) ───────────────────────────────────────────
// The installer writes or removes a skill folder only when it can prove CoalMine installed it. The proof is the install record
// (lib/install-record.mjs), keyed by the target's real path: a folder the record names is ours when its files are exactly the
// recorded files (record). A target with no record entry at all adopts a folder whose files are byte-equal to what this installer
// renders from its own source (adopt), but only to INSTALL over it: identical bytes change nothing when written again. A DELETE never
// adopts (29ag): two byte-equal copies cannot say whose they are, and a project may keep its own copy. An absent or empty folder has
// nothing to protect. Everything else is KEPT: never removed or overwritten, one [kept] line says why, exit 1. Only the record and
// the byte match authorize anything: a project manifest or a skill-meta.json marker does not. The manifest is the post-install
// integrity baseline verify.mjs reads.
// Scope: the installer only considers folders it ships or the record names, plus the retired names below (kept and named, exit 1,
// unless proven). An unshipped, unrecorded folder in a shared target is never touched and never named.

function keepMessage(p, reason) {
  return `  [kept] ${p}: not removed or overwritten, because ${reason}. CoalMine cannot prove it installed this folder. Remove the whole folder, or move the whole folder aside, then re-run; an absent folder is installed fresh.`;
}

// Skill folders CoalMine itself coined under a name it later retired (a pre-rename install left them). Nothing records them and no
// shipped source renders them, so they are never removed without proof: they are kept and named, exit 1, unless empty.
const RETIRED_SKILL_NAMES = ['rotcanary'];

// The verdict for one skill folder under `dest`: { owned: true, via } or { owned: false, reason }.
// `entry` is this target's record entry, or undefined when the target has none. `purpose` is 'install' or 'delete': a byte match
// (adopt) authorizes an install only, never a delete.
function ownership(dest, name, entry, shared, purpose = 'install') {
  const p = path.join(dest, name);
  let st;
  try { st = fs.lstatSync(p); }
  catch (e) { return e && e.code === 'ENOENT' ? { owned: true, via: 'absent' } : { owned: false, reason: 'it could not be read' }; }
  if (st.isSymbolicLink() || !st.isDirectory()) return { owned: false, reason: 'it is a link or a file, not a folder CoalMine wrote' };
  let entries;
  try { entries = fs.readdirSync(p); }
  catch { return { owned: false, reason: 'it could not be read' }; }
  if (entries.length === 0) return { owned: true, via: 'empty' };
  const have = folderHashes(p);
  if (have === null) return { owned: false, reason: 'it holds a link, a non-file, or a file that could not be read' };
  if (entry && entry.skills && Object.hasOwn(entry.skills, name)) {
    return sameHashes(have, entry.skills[name]) ? { owned: true, via: 'record' } : { owned: false, reason: 'its contents differ from what CoalMine recorded (undo your change inside it, or remove the folder)' };
  }
  if (!entry) {
    const want = expectedHashes(name, shared);
    if (want && sameHashes(have, want)) {
      if (purpose === 'install') return { owned: true, via: 'adopt' };
      // 29ag: identical bytes do not show whose copy this is, so they never authorize a delete.
      return { owned: false, reason: 'the record does not name it, and identical bytes do not show whose copy it is' };
    }
  }
  return { owned: false, reason: 'the record does not name it, and its contents are not the shipped files' };
}

// The sha256 of every file the installer would write for `name`, from its source and the shared sections; nothing is written.
// null when the source has no such skill (a retired or foreign name).
function expectedHashes(name, shared) {
  try {
    const out = {};
    for (const [rel, bytes] of expectedSkillFiles(path.join(skillsSrc, name), shared)) out[rel] = createHash('sha256').update(bytes).digest('hex');
    return Object.keys(out).length ? out : null;
  } catch { return null; }
}

// Removes one folder the verdict proved ours. Its containment under the root is checked first (CWK-137).
function removeSkillFolder(dest, name, root) {
  const p = path.join(dest, name);
  const why = checkRepoDirTarget(p, root);
  if (why) throw new Error(why);
  fs.rmSync(p, { recursive: true, force: true });
}

// Removes what is proven ours among `names`, keeps (and names) the rest. Returns the names removed.
function removeOwnedSkills(dest, names, entry, shared, root) {
  const removed = [];
  for (const name of names) {
    const v = ownership(dest, name, entry, shared, 'delete');
    if (!v.owned) { console.warn(keepMessage(path.join(dest, name), v.reason)); process.exitCode = 1; continue; }
    if (v.via === 'absent') continue;
    try {
      removeSkillFolder(dest, name, root);
      removed.push(name);
      console.log(`  removed skill: ${name} from ${path.join(dest, name)}`);
    } catch (e) {
      console.warn(keepMessage(path.join(dest, name), `it could not be removed safely (${e.message})`));
      process.exitCode = 1;
    }
  }
  return removed;
}

// This target's record, read once per run. `key` is the target's real path, null while the folder does not exist yet.
// A record this CoalMine cannot use (newer, or unreadable) gives the target no entry: every folder is judged by its contents.
function targetRecord(dest) {
  const loaded = loadInstallRecord(homeDir());
  if (loaded.state === 'newer') console.warn('  [CoalMine] the install record was written by a newer CoalMine and was left alone; this run judges every folder by its contents and does not record what it installs.');
  let key = null;
  try { key = fs.realpathSync.native(dest); } catch { /* not created yet: nothing is recorded for it */ }
  const raw = loaded.state === 'ok' && key !== null && Object.hasOwn(loaded.record.targets, key) ? loaded.record.targets[key] : undefined;
  const entry = raw && isRecordEntry(raw) ? raw : undefined;
  return { state: loaded.state, record: loaded.record, key, entry };
}
function isRecordEntry(e) { return e !== null && typeof e === 'object' && e.skills !== null && typeof e.skills === 'object' && !Array.isArray(e.skills); }

// Writes this target's entry: the skills this run wrote, with the hashes they now have, plus each skill the entry already named that
// this run kept (29ag: it keeps its OLD hashes, which still prove what CoalMine wrote; a recomputed hash would bless the very edit
// that made the run keep it). A kept folder that is gone is dropped. A newer record is left alone.
function recordInstall(dest, installed, tr) {
  if (tr.state === 'newer') return;
  let key;
  try { key = fs.realpathSync.native(dest); } catch { return; }
  const skills = {};
  for (const s of installed) {
    const h = folderHashes(path.join(dest, s));
    if (h) skills[s] = h;
  }
  const prior = tr.entry ? tr.entry.skills : {};
  for (const s of safeSkillNames(Object.keys(prior))) {
    const old = prior[s];
    if (Object.hasOwn(skills, s) || !old || typeof old !== 'object' || !lexists(path.join(dest, s))) continue;
    skills[s] = old;
  }
  const next = tr.record;
  if (Object.keys(skills).length) {
    const version = installed.length || !tr.entry || typeof tr.entry.version !== 'string' ? pluginVersion() : tr.entry.version;
    next.targets[key] = { version, skills };
  } else delete next.targets[key];
  const home = homeDir();
  if (!home) { console.warn('  [warn] your home folder is not an absolute path, so this install is not recorded, and an uninstall keeps these skill folders. Set HOME (USERPROFILE on Windows) to a full path and re-run.'); process.exitCode = 1; return; }
  try { saveInstallRecord(home, next); }
  catch (e) { console.warn(`  [warn] could not write the install record: ${e.message}`); process.exitCode = 1; }
}

function pluginVersion() {
  try {
    const text = readRepoFileBounded(path.join(repo, '.claude-plugin', 'plugin.json'), repo, MAX_DOC_BYTES);
    if (text === null) return '0.0.0';
    return JSON.parse(text).version ?? '0.0.0';
  }
  catch { return '0.0.0'; }
}

function readManifest(destDir, root = destDir) {
  try {
    const raw = readRepoFileBounded(path.join(destDir, MANIFEST_NAME), root, MAX_CONFIG_BYTES); // CWK-137
    if (raw === null) return null;
    const m = JSON.parse(raw);
    return m && Array.isArray(m.skills) ? m : null;
  } catch { return null; }
}

// Defense against corrupt or hand-edited manifests: every name we are about to
// rm must be a plain directory basename — no separators, no '.'/'..', no
// dotfiles, no absolute/drive paths. Anything else is dropped, never deleted.
function safeSkillNames(names) {
  return names.filter((s) =>
    // Allowlist: a non-empty alphanumeric/hyphen/underscore basename. Subsumes the old
    // length/basename/dotfile checks AND rejects whitespace-only names (' ', '\t') that
    // path.basename() let through before — those reached fs.rmSync.
    typeof s === 'string' && /^[A-Za-z0-9_-]+$/.test(s) && s === path.basename(s)
  );
}


// The install manifest: the per-file hashes of what this run wrote, the baseline `verify.mjs <target>` checks for tampering. It
// authorizes nothing (see the ownership section above).
function writeManifest(destDir, installedSkills, root = destDir) {
  try {
    // Per-file SHA-256 of everything we just wrote — the SFC-lite baseline that `verify.mjs <target>` checks for post-install tampering.
    const hashes = hashInstalledTree(destDir, installedSkills);
    const manifest = { version: pluginVersion(), installedAt: new Date().toISOString(), skills: installedSkills, hashes };
    writeRepoFile(path.join(destDir, MANIFEST_NAME), JSON.stringify(manifest, null, 2) + '\n', root); // CWK-137
  } catch (e) {
    console.warn(`  [warn] could not write install manifest: ${e.message}`);
    process.exitCode = 1;
  }
}

// 14a LOW-3: remove a dead installer's work folder (a marked directory, directly inside `dest`, whose pid is not alive);
// the conditions live in sweepInstallLeftovers (lib/render.mjs). Say what was removed, never fail the run over it.
function sweepLeftovers(dest) {
  try { for (const n of sweepInstallLeftovers(dest)) console.log(`  removed the leftover of a killed install: ${n}`); } catch { /* the sweep is best effort */ }
}

// ─── Reusable install steps (shared by single-agent and `all`) ──────────────
function installSkills(dest, skills, shared, root = dest) {
  console.log(`\nInstalling ${skills.length} skill(s) → ${dest}`);
  // CWK-137: a project target (`.github/skills`, `.agents/skills`, ...) must resolve inside the project; a user-chosen target is its own root.
  if (root === dest) { try { fs.mkdirSync(dest, { recursive: true }); } catch { /* the check below reports it */ } }
  const destWhy = checkRepoDirTarget(dest, root);
  if (destWhy) {
    console.warn(refuseMsg(dest, destWhy));
    process.exitCode = 1;
    return { installed: 0, failed: skills.length };
  }
  sweepLeftovers(dest); // 14a LOW-3: a killed earlier install's work folder goes first, so it never reads as a stuck skill
  const tr = targetRecord(dest);
  // A shipped skill is written only when its folder is provably ours; otherwise it is kept, named, and the run exits 1.
  const toInstall = [];
  for (const s of skills) {
    const v = ownership(dest, s, tr.entry, shared, 'install');
    if (v.owned) { toInstall.push(s); continue; }
    console.warn(keepMessage(path.join(dest, s), v.reason));
    process.exitCode = 1;
  }
  // A skill the record names that this CoalMine no longer ships: removed only on the record's own proof.
  const orphans = safeSkillNames(Object.keys((tr.entry && tr.entry.skills) || {})).filter((n) => !skills.includes(n));
  removeOwnedSkills(dest, [...orphans, ...RETIRED_SKILL_NAMES.filter((n) => !skills.includes(n))], tr.entry, shared, root);
  const installed = [];
  for (const s of toInstall) {
    try {
      const to = path.join(dest, s);
      installSkillDir(path.join(skillsSrc, s), to, shared);
      console.log(`  installed ${s} → ${to}`);
      installed.push(s);
    } catch (e) {
      console.warn(`  [warn] failed to install ${s}: ${e.message}`);
      process.exitCode = 1;
    }
  }
  writeManifest(dest, installed, root);
  recordInstall(dest, installed, tr);
  return { installed: installed.length, failed: skills.length - installed.length };
}

function applyConfig(targetKey, label) {
  console.log(`\nConfiguring auto-trigger for: ${label}`);
  const cfg = Object.hasOwn(PLATFORM_CONFIGS, targetKey) ? PLATFORM_CONFIGS[targetKey] : undefined; // R14 B-u2-7: own-key only
  if (cfg) upsertConfig(cfg.dest, cfg.tpl);
  else console.log(`  (no platform config template for "${label}" — skills only)`);
}

function copyDefaultConfig() {
  // Copy default config to the project if not already present anywhere in the
  // read order (namespace campaign #69+#39, owner-designated 2026-08-08) —
  // see projectConfigPath's own header in hooks/_shared/node-config.js for the
  // full rail. Anchored at process.cwd() directly, matching this function's
  // pre-migration behavior (never findGitRoot) — only the candidate SET
  // (existence check + fresh-install write target) changed: a project already
  // configured anywhere (own-dir, another known agent dir, or either LEGACY
  // shape) is left alone; a never-configured project now gets the NEW shape
  // instead of the retired root dotfile, so a fresh install stops
  // perpetuating the shape this campaign is migrating off. The write target
  // is ownDirDefault (INSPECT MEDIUM 2, 2026-08-08), not a bare candidates[0]
  // — a project that already has `.agents/`/`.gemini/` on disk gets its
  // config there, never a foreign `.claude/`; only a project with NO agent
  // dir at all gets `.claude/coal/coalmine.json`.
  console.log('\nConfiguring settings...');
  // Self-pollution guard: running the installer from the CoalMine source repo itself
  // (cwd === repo) would drop an untracked-but-not-ignored config at the repo
  // root — the exact stray-config incident removed in v3.7.8. The source repo ships
  // platform-configs/.coalmine.json as the template, never an active project config.
  if (path.resolve(process.cwd()) === repo) {
    console.log('  (running from the CoalMine source repo — skipping the project config to avoid self-pollution)');
    return;
  }
  try {
    const candidates = projectConfigCandidates(process.cwd());
    const existing = candidates.find((c) => fs.existsSync(c) && !isGlobalCfgFile(c)); // UMB-133: at cwd == home the nested legacy path is the GLOBAL file, not a project config
    if (existing) {
      console.log(`  settings file already exists at ${existing}`);
      return;
    }
    const configDest = ownDirDefault(process.cwd()); // whichever agent dir the project already has — new installs get the new shape
    // CWK-137: through the contained writer -- a junction on `.claude`/`.agents` or a
    // dangling link at the config path is refused, never written through.
    const cfgWhy = checkRepoWriteTarget(configDest, process.cwd());
    if (cfgWhy) { console.warn(refuseMsg(path.relative(process.cwd(), configDest), cfgWhy)); process.exitCode = 1; return; }
    const cfgText = readRepoFileBounded(path.join(repo, 'platform-configs', '.coalmine.json'), repo, MAX_CONFIG_BYTES);
    if (cfgText === null) throw new Error('platform-configs/.coalmine.json refused or absent');
    writeRepoFile(configDest, cfgText, process.cwd());
    console.log(`  created default settings → ${configDest}`);
  } catch (err) {
    console.warn(`  [warn] failed to copy settings: ${err.message}`);
    process.exitCode = 1;
  }
}

// ─── Main ───────────────────────────────────────────────────────────────────
// CWK-071: wrapped in main() so every former process.exit() site can `return`
// instead -- `process.exitCode = N` alone does not halt execution, and `return`
// needs a function body. Body kept at its original (flat) indentation
// deliberately: this wrapper is the whole structural change, and reindenting
// the rest would make a mechanical, behaviour-preserving refactor hard to audit
// against the original file.
function main() {
const args = process.argv.slice(2);
// R14 / B-u2-6: validate argv BEFORE anything resolves a path. `--help` used to be taken for a
// PATH and installed nine skills into ./--help/; any other flag-shaped word is an error too.
if (args.includes('--help') || args.includes('-h')) {
  console.log(`Usage: node "${SELF}" [--uninstall | -u] <${Object.keys(TARGETS).join('|')}|all|PATH>`);
  console.log(`Example: node "${SELF}" claude   (installs the nine skills; --uninstall removes them)`);
  return;
}
const unknownFlag = args.find((x) => x.startsWith('-') && x !== '--uninstall' && x !== '-u');
if (unknownFlag !== undefined) {
  console.error(`Unknown option: ${unknownFlag}`);
  console.error(`Usage: node "${SELF}" [--uninstall | -u] <${Object.keys(TARGETS).join('|')}|all|PATH>`);
  process.exitCode = 2;
  return;
}
const isUninstall = args.includes('--uninstall') || args.includes('-u');
const targetArg = args.filter(x => x !== '--uninstall' && x !== '-u')[0];

if (!targetArg) {
  console.error(`Usage: node "${SELF}" [--uninstall | -u] <${Object.keys(TARGETS).join('|')}|all|PATH>`);
  console.error(`  all  → auto-detect every agent already configured in this project and install to each`);
  process.exitCode = 2;
  return;
}
const targetKey = targetArg.toLowerCase();

if (!fs.existsSync(skillsSrc)) {
  console.error(`No skills/ dir at ${skillsSrc}`);
  process.exitCode = 1;
  return;
}

// Get skill dirs (exclude _shared)
let skills = [];
try {
  skills = listSkills(skillsSrc);
} catch (e) {
  console.error(`Error listing skills at ${skillsSrc}: ${e.message}`);
  process.exitCode = 1;
  return;
}

// ─── `all`: auto-detect every present project agent and install to each ──────
// "Works in every mine" — one command covers each agent already configured in
// this repo (detected by its .agent-dir marker), with no clutter for absent
// agents and a loud report of what was skipped. The long tail / unknown agents
// route to platform-report (Issues), not a silently-stale path map.
if (targetKey === 'all') {
  if (isUninstall) {
    console.error("Uninstall does not support 'all' — name the agent explicitly (destructive op, no guessing).");
    process.exitCode = 2;
    return;
  }
  const { present, absent } = detectPresentAgents(process.cwd());
  if (present.length === 0) {
    console.log(`\nCoalMine 'all': no auto-detectable agent config found under ${process.cwd()}.`);
    console.log(`  Install explicitly instead: node "${SELF}" <${Object.keys(TARGETS).join('|')}|PATH>`);
    removeOldGitHooks({ uninstall: false });
    return;
  }
  const shared = loadShared();
  if (shared === null) return;
  console.log(`\nCoalMine 'all' — detected: ${present.join(', ')}${absent.length ? `  ·  skipped (not present): ${absent.join(', ')}` : ''}`);
  const seenDest = new Set();
  const seenCfg = new Set();
  let installs = 0, fails = 0, dirs = 0;
  for (const key of present) {
    const d = TARGETS[key];
    if (!seenDest.has(d)) {            // several agents can share one dir (.agents/skills)
      seenDest.add(d); dirs++;
      const r = installSkills(d, skills, shared, process.cwd());
      installs += r.installed; fails += r.failed;
    }
    const pc = PLATFORM_CONFIGS[key];
    if (pc && !seenCfg.has(pc.dest)) {
      seenCfg.add(pc.dest);
      console.log(`\nConfiguring auto-trigger: ${path.relative(process.cwd(), pc.dest)}`);
      upsertConfig(pc.dest, pc.tpl);
    }
  }
  removeOldGitHooks({ uninstall: false });
  copyDefaultConfig();
  console.log(`\nDone: ${present.length} agent(s) → ${dirs} skills dir(s), ${installs} skill install(s)${fails ? `, ${fails} failed` : ''}.`);
  console.log(`  Not auto-covered (run explicitly): claude (prefer the plugin), cline. Agent still missing? Open a platform-report so we can pin it.`);
  console.log(`Verify: node ${path.join(repo, 'scripts', 'verify.mjs')}`);
  // CWK-071: this was `process.exit(process.exitCode || 0)` -- a no-op around the
  // code (exitCode is already whatever the loop above left it at), kept only for
  // its SIDE EFFECT of stopping here so the single-target path below never runs
  // for the 'all' branch. `return` is that stop; no exitCode line is needed.
  return;
}

// R14 / B-u2-7: an own-key lookup. `TARGETS['constructor']` is Object, not a path, and crashed the next line.
const dest = Object.hasOwn(TARGETS, targetKey) ? TARGETS[targetKey] : path.resolve(targetArg);

if (targetKey === 'claude' && !homeDir()) {
  console.error('Error: your home folder is not an absolute path, so there is no install target to write. Set HOME (USERPROFILE on Windows) to a full path and re-run; nothing was written.');
  process.exitCode = 1;
  return;
}

if (path.resolve(dest) === path.resolve(skillsSrc)) {
  console.error('Target directory cannot be the source skills directory.');
  process.exitCode = 1;
  return;
}

if (isUninstall) {
  console.log(`\nUninstalling CoalMine from target: ${targetArg}`);
  // 29ae/29ag: a folder is removed only when the install record names it and its files match what was recorded (see the ownership
  // section). A byte match never authorizes a removal, with or without a record. Retired names are kept and named unless proven.
  // The manifest supplies only the hashes a kept folder keeps, below.
  const uninstallRoot = skillsRootFor(targetKey, dest);
  const destWhy = lexists(dest) ? checkRepoDirTarget(dest, uninstallRoot) : null;
  if (destWhy) { console.warn(refuseMsg(dest, destWhy)); process.exitCode = 1; removeOldGitHooks({ uninstall: true }); return; } // CWK-137: never rm through a junction
  if (lexists(dest)) sweepLeftovers(dest); // 14a LOW-3: the same narrow sweep, so an uninstall after a killed install leaves nothing
  const previous = readManifest(dest, uninstallRoot);
  const uninstallShared = loadShared();
  if (uninstallShared === null) return;
  const tr = targetRecord(dest);
  const names = [...new Set(safeSkillNames([...Object.keys((tr.entry && tr.entry.skills) || {}), ...skills, ...RETIRED_SKILL_NAMES]))];
  const removed = removeOwnedSkills(dest, names, tr.entry, uninstallShared, uninstallRoot);
  const kept = names.filter((n) => lexists(path.join(dest, n)));
  const removedCount = removed.length;
  if (tr.state !== 'newer' && tr.key !== null && tr.entry) {
    for (const n of removed) delete tr.entry.skills[n];
    if (Object.keys(tr.entry.skills).length === 0) delete tr.record.targets[tr.key];
    if (homeDir()) try { saveInstallRecord(homeDir(), tr.record); }
    catch (e) { console.warn(`  [warn] could not write the install record: ${e.message}`); process.exitCode = 1; }
  }
  if (previous && kept.length) {
    // HIGH-2: a kept folder must stay provable on the next run, so the manifest survives with ONLY the kept skills
    // and their old hashes (the one-shot-guard lesson, applied to uninstall). Nothing kept -> the manifest goes.
    try {
      const hashes = {};
      for (const [k, v] of Object.entries(previous.hashes || {})) if (kept.some((n) => k.startsWith(n + '/'))) hashes[k] = v;
      const rest = { version: previous.version, installedAt: previous.installedAt, skills: kept };
      if (previous.hashes && typeof previous.hashes === 'object') rest.hashes = hashes; // a hashless manifest stays hashless: an empty object would claim a proof it cannot give
      writeRepoFile(path.join(dest, MANIFEST_NAME), JSON.stringify(rest, null, 2) + '\n', uninstallRoot); // CWK-137
    } catch (e) { console.warn(`  [warn] could not keep the install manifest: ${e.message}`); process.exitCode = 1; }
  } else {
    try { fs.rmSync(path.join(dest, MANIFEST_NAME), { force: true }); }
    catch (e) { console.warn(`  [warn] could not remove the install manifest: ${e.message}`); process.exitCode = 1; }
  }
  const held = uninstallConfig(targetKey);
  removeOldGitHooks({ uninstall: true });
  console.log(`\nDone: Uninstalled ${removedCount} skill(s)${held ? '; the trigger file still holds something, see above.' : ' and cleared configs.'}`);
  // CWK-096: this was an UNCONDITIONAL `process.exitCode = 0` -- it clobbered any
  // exitCode = 1 a step above (removeOldGitHooks's refusal of a folder included) with
  // a hardcoded success. `process.exitCode` defaults to 0 when nothing sets it, so
  // deleting the line changes nothing on the clean path and stops silencing the dirty
  // one. Same class as the install.mjs:540 no-op wrapper CWK-071 already closed.
  return;
}

const shared = loadShared();
if (shared === null) return;
const { installed: n, failed } = installSkills(dest, skills, shared, skillsRootFor(targetKey, dest));
applyConfig(targetKey, targetArg);
removeOldGitHooks({ uninstall: false });
copyDefaultConfig();
console.log(`\nDone: ${n}/${skills.length} skill(s) → ${dest}${failed ? ` (${failed} failed)` : ''}`);
console.log(`Verify: node ${path.join(repo, 'scripts', 'verify.mjs')} ${targetArg}`);
}

main();

