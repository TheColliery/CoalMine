// Repository names in hook output are quoted, and the autoFixMode line is always present.
// Run: node --test scripts/lib/hook-output-quoting.test.mjs
// Each test spawns the real hook with a sandboxed HOME and TEMP inside one mkdtemp folder under os.tmpdir().

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const STOP = path.join(repo, 'hooks', 'rot-canary-stop.js');
const CONDUCTOR = path.join(repo, 'hooks', 'coalmine-conductor.js');

function hookEnv(home) {
  const env = { ...process.env, TEMP: home, TMP: home, TMPDIR: home, USERPROFILE: home, HOME: home };
  for (const k of Object.keys(env)) if (/^GIT_/i.test(k)) delete env[k];
  for (const k of ['CLAUDE_PROJECT_DIR', 'CLAUDE_PLUGIN_ROOT', 'CLAUDE_PLUGIN_DATA', 'CLAUDE_CODE_SESSION_ATTENDED', 'COALMINE_DEBUG']) delete env[k];
  return env;
}

// A project folder (a bare .git marker, so the project root is this folder) holding one touched
// file whose name has a space and a bracket. No config anywhere: the global folder is empty.
function sandbox(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cm-quote-'))); // the spelling the hook prints (a link to the temp folder resolves here)
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const proj = path.join(root, 'proj');
  fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
  fs.mkdirSync(path.join(root, 'coalmine'), { mode: 0o700 });
  const file = path.join(proj, 'odd [name].js');
  fs.writeFileSync(file, 'const a = 1;\n');
  fs.writeFileSync(path.join(root, 'coalmine', 'rot-canary-QUOTE.touched'), file + '\n');
  return { root, proj, file };
}

function runStop(sb) {
  const r = spawnSync(process.execPath, [STOP], {
    input: JSON.stringify({ session_id: 'QUOTE', stop_hook_active: false }),
    encoding: 'utf8',
    cwd: sb.proj,
    env: hookEnv(sb.root),
    timeout: 60000,
  });
  assert.equal(r.status, 0, 'the hook exits 0');
  return JSON.parse(r.stdout);
}

test('a touched file whose name holds a space and a bracket is listed in the scan report as one JSON string', (t) => {
  const sb = sandbox(t);
  const out = runStop(sb);
  assert.equal(out.decision, 'block', 'the scan is asked for the touched file');
  assert.ok(out.reason.includes('  - ' + JSON.stringify(sb.file) + '\n') || out.reason.endsWith('  - ' + JSON.stringify(sb.file)),
    'the file is listed as a quoted JSON string, which a reader can tell apart from the report text');
});

test('with no config anywhere, the scan report holds exactly one autoFixMode line, and it names the factory default', (t) => {
  const sb = sandbox(t);
  const out = runStop(sb);
  const lines = out.reason.split('\n').filter((l) => l.startsWith('[CoalMine] autoFixMode in effect: '));
  assert.equal(lines.length, 1, 'the verdict line is always emitted, at a line start');
  assert.ok(lines[0].includes('interactive (the factory default)'), 'the line names the factory default when no config sets the key');
});

test('the session-start context carries the autoFixMode bullet with no config', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-quote-ctx-'));
  try {
    fs.mkdirSync(path.join(root, 'proj', '.git'), { recursive: true });
    const r = spawnSync(process.execPath, [CONDUCTOR], {
      input: '',
      encoding: 'utf8',
      cwd: path.join(root, 'proj'),
      env: hookEnv(root),
      timeout: 60000,
    });
    assert.equal(r.status, 0, 'the conductor exits 0');
    assert.ok(r.stdout.includes('- [CoalMine] autoFixMode in effect: interactive (the factory default)'),
      'the conductor states the effective mode even with no config');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a tripwire line for a file whose name holds a space and a bracket is one JSON string in the scan report', (t) => {
  const sb = sandbox(t);
  const line = `${sb.file}: file >800 lines (1200)`;
  fs.writeFileSync(path.join(sb.root, 'coalmine', 'rot-canary-QUOTE.smells'), line + '\n');
  const out = runStop(sb);
  assert.ok(out.reason.includes('  ' + JSON.stringify(line)), 'the tripwire line is printed as one quoted JSON string');
});
