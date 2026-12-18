// verify.mjs run from a user's project folder, as the README's install section gives it, judges its own repository the
// same way it does from inside the repository: the folder it is run from decides only where the skills were installed.
// Zero-dep (node:test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('verify.mjs run from another folder reports no repository finding that a run inside the repository does not', (t) => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-verify-cwd-'));
  t.after(() => fs.rmSync(project, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const r = spawnSync(process.execPath, [path.join(repo, 'scripts', 'verify.mjs')], { cwd: project, encoding: 'utf8', timeout: 300000 });
  const fails = (r.stdout || '').split(/\r?\n/).filter((l) => l.trimStart().startsWith('FAIL '));
  assert.deepEqual(fails, [], 'no FAIL line');
  assert.match(r.stdout, /VERIFY: PASS/);
  assert.equal(r.status, 0, r.stderr);
});
