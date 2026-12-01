// r30a A2 (i83 class (iv)): a read or a chmod or a removal that fails is REPORTED where it is swallowed, and the caller's gate or
// run is told. Witnesses: a static scan of verify.mjs and install.mjs for the empty `catch {}` the class was named by (every OS), and
// behaviour in fixtures that are cross-platform (an oversize surface, a broken shared partial, a directory where the manifest goes).
// The chmod sites (install.mjs backup and hook mode) are reached only by a file this account does not own: no fixture reaches them,
// so they are witnessed by the static scan and not by a run. Hermetic: fixtures under os.tmpdir(); no network; no live-tree write.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MAX_DOC_BYTES } from './repo-fs.mjs';
import { MANIFEST_NAME } from './manifest.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHILD_TIMEOUT_MS = 180000;
const EMPTY_CATCH = /catch\s*\{\s*\}/g;

test('verify.mjs and install.mjs carry no empty catch: a swallowed failure is named where it happens (static, every OS)', () => {
  for (const rel of ['scripts/verify.mjs', 'scripts/install.mjs']) {
    const src = fs.readFileSync(path.join(repo, rel), 'utf8');
    const lines = src.split('\n').flatMap((l, i) => (EMPTY_CATCH.test(l) ? [i + 1] : []));
    EMPTY_CATCH.lastIndex = 0;
    assert.deepEqual(lines, [], `${rel}: empty catch at line(s) ${lines.join(', ')}`);
  }
});

const COPY_DIRS = ['skills', 'plugin', 'scripts', '.claude-plugin', 'hooks', 'agents', 'commands', 'alt', 'plugin-src', 'assets', 'platform-configs'];

function copyTree(t) {
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-surf-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  for (const d of COPY_DIRS) {
    if (fs.existsSync(path.join(repo, d))) fs.cpSync(path.join(repo, d), path.join(tmp, d), { recursive: true });
  }
  return tmp;
}

function runVerify(tmp) {
  return spawnSync(process.execPath, [path.join(tmp, 'scripts', 'verify.mjs')], { encoding: 'utf8', timeout: CHILD_TIMEOUT_MS });
}

// A surface over the read bound, in each of the two read-path surfaces that had an empty catch: it must be NAMED as a FAIL, not dropped.
test('verify.mjs: a command or a platform config over the read bound is a FAIL naming it, not a smaller PASS', (t) => {
  const tmp = copyTree(t);
  const over = Buffer.alloc(MAX_DOC_BYTES + 1, 0x78);
  fs.writeFileSync(path.join(tmp, 'commands', 'zz-oversize.md'), over);
  fs.writeFileSync(path.join(tmp, 'platform-configs', 'zz-oversize.template'), over);
  const r = runVerify(tmp);
  const out = r.stdout + r.stderr;
  assert.match(out, /FAIL could not read commands\/zz-oversize\.md/, out.slice(-3000));
  assert.match(out, /FAIL could not read platform-configs\/zz-oversize\.template/, out.slice(-3000));
  assert.notEqual(r.status, 0);
});

// A broken shared partial: the gate must say what failed ONCE, and must not fall back to the raw skill text (which fails every skill
// for the shared footer it inherits, nine misattributed FAILs).
test('verify.mjs: a missing shared partial is one FAIL naming the cause, and no skill is read raw in its place', (t) => {
  const tmp = copyTree(t);
  fs.rmSync(path.join(tmp, 'skills', '_shared', 'orchestration.md'));
  const r = runVerify(tmp);
  const fails = (r.stdout + r.stderr).split('\n').filter((l) => /FAIL/.test(l));
  // r30a i84 F5: the one cause is named by its exact line (the loader's catch in verify.mjs). A line that merely mentions _shared does not count.
  assert.ok(fails.some((l) => /FAIL skills\/_shared did not load, so no skill can be rendered for the read-path check/.test(l)), `the read-path check names the partial: ${fails.join('\n')}`);
  // r30a i84 F5: no skill fails one by one in place of that cause. Nine "could not render skills/<x>/SKILL.md" lines are the regression.
  const perSkill = fails.filter((l) => /skills\/[\w-]+\/SKILL\.md/.test(l) && !/skills\/_shared/.test(l) && /read path|rail|governed|config|could not render/i.test(l));
  assert.deepEqual(perSkill, [], `no skill is read raw, or failed one by one, in place of the one cause: ${perSkill.join('\n')}`);
});

// A directory where the install manifest sits: the uninstall's manifest removal cannot succeed, so the run must say so and fail.
test('uninstall: a manifest that cannot be removed is a warning and exit 1 (not a silent success)', (t) => {
  const sb = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-surf-un-'));
  t.after(() => fs.rmSync(sb, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const skills = path.join(sb, 'skills');
  fs.mkdirSync(path.join(skills, MANIFEST_NAME), { recursive: true });
  const r = spawnSync(process.execPath, [path.join(repo, 'scripts', 'install.mjs'), '--uninstall', skills], {
    cwd: sb, encoding: 'utf8', timeout: CHILD_TIMEOUT_MS, killSignal: 'SIGKILL',
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      HOME: sb, USERPROFILE: sb, TEMP: sb, TMP: sb, TMPDIR: sb,
      GIT_CEILING_DIRECTORIES: path.dirname(sb),
    },
  });
  const out = r.stdout + r.stderr;
  assert.match(out, /\[warn\] could not remove the install manifest/, out.slice(-2000));
  assert.equal(r.status, 1, `a manifest the run could not remove is not success: ${out.slice(-2000)}`);
});
