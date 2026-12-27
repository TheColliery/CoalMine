#!/usr/bin/env node
// The --clobber-only-on-first-run fix. Reads the SHA256SUMS.txt already on the Release
// (if the workflow's check of the Release's assets found one) and the fresh one this
// run just built, decides upload-clobber / skip / fail, and PRINTS the action on its own line
// so the workflow's bash step can branch on it (`ACTION=$(node scripts/decide-upload.mjs ...)`)
// -- never on the exit code alone, since "fail" and "a script crashed" must read differently
// in the log even though both are non-zero.
//
// Usage: node decide-upload.mjs <fresh-sums-path> [existing-sums-path] [--state-file <path>]
// --state-file is the Release's own state, written by the workflow's check step in the same listing: one line, `draft|published <assets> <zips>`. A published Release with no existing sums is `fail`, a draft is a first run.
// A state file that is named and missing, or reads as anything else, is exit 2: never read as a draft.
// The existing path is OPTIONAL and, when given, may legitimately not exist: the workflow's check lists the
// Release's assets first and downloads SHA256SUMS.txt only when it is there, so a missing file means "no prior
// SHA256SUMS.txt", never "the lookup failed" (a failed lookup fails that step before this script runs).
import fs from 'node:fs';
import { decideUpload } from './lib/asset-upload-mode.mjs';
import { fileURLToPath } from 'node:url';

const startOf = (url) => { const f = fileURLToPath(url), p = process.platform === 'win32' ? f.replaceAll('\\', '/') : f; return /^[\p{L}\p{M}\p{N} _.:/()+@~-]+$/u.test(p) ? `node "${p}"` : `"the full path of ${p.slice(p.lastIndexOf('/') + 1)}, started with node"`; }; // starts that file from any folder; the same line in every script that prints a start
const SELF = startOf(import.meta.url);

function main() {
  const argv = process.argv.slice(2);
  let statePath = null;
  const at = argv.indexOf('--state-file');
  if (at >= 0) { statePath = argv[at + 1] ?? ''; argv.splice(at, 2); }
  const [freshPath, existingPath] = argv;
  if (!freshPath) {
    console.error('decide-upload: usage: ' + SELF + ' <fresh-sums-path> [existing-sums-path]');
    process.exitCode = 2;
    return;
  }
  let fresh;
  try {
    fresh = fs.readFileSync(freshPath, 'utf8');
  } catch (e) {
    console.error(`decide-upload: could not read the freshly built ${freshPath}: ${e.message}`);
    process.exitCode = 2;
    return;
  }
  // Read once, judge the error by its code. Only "not found" means no earlier upload; a folder, a denied read or any other
  // failure is a named refusal, never read as "absent" (which would answer upload-clobber over an asset this run could not compare).
  let existing = null;
  if (existingPath) {
    try {
      existing = fs.readFileSync(existingPath, 'utf8');
    } catch (e) {
      if (e.code !== 'ENOENT') {
        console.error(`decide-upload: could not read the earlier sums file ${existingPath}: ${e.code || e.message}`);
        process.exitCode = 2;
        return;
      }
    }
  }

  let release = null;
  if (statePath !== null) {
    let line;
    try { line = fs.readFileSync(statePath, 'utf8'); } catch (e) {
      console.error(`decide-upload: could not read the Release state file ${statePath}: ${e.code || e.message}`);
      process.exitCode = 2;
      return;
    }
    const m = /^(draft|published) ([0-9]+) ([0-9]+)\s*$/.exec(line);
    if (!m) { console.error('decide-upload: the Release state file is not "draft|published <assets> <zips>": ' + JSON.stringify(line.slice(0, 60))); process.exitCode = 2; return; }
    release = { draft: m[1] === 'draft', assets: Number(m[2]), zips: Number(m[3]) };
  }
  const { action, reason } = decideUpload(existing, fresh, release);
  console.error(`decide-upload: ${action} -- ${reason}`);
  console.log(action);
  if (action === 'fail') process.exitCode = 1;
}

main();
