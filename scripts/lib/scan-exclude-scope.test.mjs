// Session-end scan scope: only the user's own global scanExcludePaths is applied.
// Run: node --test scripts/lib/scan-exclude-scope.test.mjs
// Each test spawns the real Stop hook with a sandboxed HOME and TEMP inside one
// mkdtemp folder under os.tmpdir(); the project is a git repository inside that folder.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gitEnv } from './git-env.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const STOP = path.join(repo, 'hooks', 'rot-canary-stop.js');

// Every GIT_* name out, the locale names out (the note's language must not follow the parent's locale), and the CLAUDE_*
// and debug switches that would change what the hook reads. The parent env is a parameter so a leg can pass its own.
function hookEnv(home, parent = process.env) {
  const env = { ...parent, TEMP: home, TMP: home, TMPDIR: home, USERPROFILE: home, HOME: home };
  for (const k of Object.keys(env)) if (/^GIT_/i.test(k)) delete env[k];
  for (const k of ['CLAUDE_PROJECT_DIR', 'CLAUDE_PLUGIN_ROOT', 'CLAUDE_PLUGIN_DATA', 'CLAUDE_CODE_SESSION_ATTENDED', 'COALMINE_DEBUG',
    'LANG', 'LC_ALL', 'LC_MESSAGES', 'LANGUAGE']) delete env[k];
  return env;
}

// One sandbox: home = root (global config at root/.claude/.coalmine.json), project = root/proj,
// a real git repository with src/a.js tracked, and the touch record that names it.
function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-scope-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const proj = path.join(root, 'proj');
  fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
  fs.mkdirSync(path.join(root, 'coalmine'), { mode: 0o700 });
  fs.writeFileSync(path.join(proj, 'src', 'a.js'), 'const a = 1;\n');
  const git = (args) => spawnSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args], { cwd: proj, env: gitEnv(root), encoding: 'utf8' });
  git(['init', '-q']);
  git(['add', 'src/a.js']);
  const file = path.join(proj, 'src', 'a.js');
  fs.writeFileSync(path.join(root, 'coalmine', 'rot-canary-SCOPE'), '');
  fs.writeFileSync(path.join(root, 'coalmine', 'rot-canary-SCOPE.touched'), file + '\n');
  return { root, proj, file };
}

function writeProjectConfig(sb, obj) {
  fs.writeFileSync(path.join(sb.proj, '.coalmine.json'), JSON.stringify(obj), 'utf8');
}
function writeGlobalConfig(sb, obj) {
  fs.mkdirSync(path.join(sb.root, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(sb.root, '.claude', '.coalmine.json'), JSON.stringify(obj), 'utf8');
}
function runStop(sb, parent) {
  const r = spawnSync(process.execPath, [STOP], {
    input: JSON.stringify({ session_id: 'SCOPE', stop_hook_active: false }),
    encoding: 'utf8',
    cwd: sb.proj,
    env: hookEnv(sb.root, parent),
    timeout: 60000,
  });
  assert.equal(r.status, 0, 'the hook exits 0');
  return r.stdout.trim() ? JSON.parse(r.stdout) : {};
}

const NOT_APPLIED = /Scan scope: 1 fragment\(s\) of scanExcludePaths in the project config were not applied; only the list in your global config \(~\/\.claude\/\.coalmine\.json\) is\./;

test('a project scanExcludePaths is not applied: the touched source is still scanned, and the session end says one fragment was not applied', (t) => {
  const sb = sandbox(t);
  writeProjectConfig(sb, { scanExcludePaths: ['src'] });
  const out = runStop(sb);
  assert.equal(out.decision, 'block', 'the scan is asked for the touched file');
  assert.ok(out.reason.includes('a.js'), 'the touched file is named in the scan report');
  assert.match(out.systemMessage || '', NOT_APPLIED, 'the not-applied note carries N = 1');
});

test('a scanExcludePaths in the global config is applied: the touched source is skipped, as before', (t) => {
  const sb = sandbox(t);
  writeGlobalConfig(sb, { scanExcludePaths: ['src'] });
  const out = runStop(sb);
  assert.equal(out.decision, undefined, 'no scan is asked: the only touched file is skipped');
  assert.ok((out.systemMessage || '').includes('skipped per scanExcludePaths'), 'the skip is disclosed');
  assert.ok(!(out.systemMessage || '').includes('were not applied'), 'no project list was present, so no not-applied note');
});

test('a project "*" does not switch off the scan when the global list names only a lab folder', (t) => {
  const sb = sandbox(t);
  writeProjectConfig(sb, { scanExcludePaths: ['*'] });
  writeGlobalConfig(sb, { scanExcludePaths: ['nonmatching-lab-fragment'] });
  const out = runStop(sb);
  assert.equal(out.decision, 'block', 'the touched file is still asked for');
  assert.ok(out.reason.includes('a.js'), 'the touched file is named in the scan report');
  assert.match(out.systemMessage || '', NOT_APPLIED, 'the not-applied note carries N = 1');
});

test('the session-end note stays in English when the parent locale is Japanese', (t) => {
  const sb = sandbox(t);
  writeProjectConfig(sb, { scanExcludePaths: ['src'] });
  const out = runStop(sb, { ...process.env, LANG: 'ja_JP.UTF-8' });
  assert.match(out.systemMessage || '', NOT_APPLIED, 'the note is the English sentence, whatever LANG the parent carries');
});
