// CW-071 (CoalWorks chief ruling): pre-commit and pre-push FAIL CLOSED when a gate script is missing. Before the fix each hook wrapped its
// gate in `if [ -f scripts/verify.mjs ]; then ... fi` and ended `exit 0`, so a checkout that lost the gate committed and pushed ungated.
// The witness drives each hook from a fixture repository under the OS temp folder, never the room itself.
//  - REFUSAL leg, one per gate: the fixture is missing ONE of the three gate scripts (test.mjs, verify.mjs, consistency.mjs); the commit
//    (or push) must be refused, nothing recorded (no HEAD, or no ref on the remote), and stderr must name the missing file.
//  - POSITIVE twin, same fixture: with that gate restored the commit (or push) is ACCEPTED, so the refusal is about the missing file and
//    not a broken fixture.
// pre-push is driven against a LOCAL bare repository under the same temp root (a file path, not a network remote): git hands the hook the
// remote name and the ref lines on stdin, exactly as a real push does.
// Every git child takes its environment from gitEnv() (the room rule, scripts/lib/git-env.mjs; scripts/lib/git-env-census.room.test.mjs
// refuses a spawn that inherits the ambient GIT_* family), with GIT_CEILING_DIRECTORIES set to the temp root so no child walks above it.
// The hook runs under git's own `sh` (Git for Windows on this box). A probe, not process.platform, decides a skip: here none is needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gitEnv } from './git-env.mjs';
import { removeTree } from './test-sandbox.mjs';

const ROOM = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HOOK_DIR = path.join(ROOM, '.githooks');
const GATES = ['scripts/test.mjs', 'scripts/verify.mjs', 'scripts/consistency.mjs'];
const STUB = 'process.exitCode = 0;\n';

// Every git spawn in this file: the environment is gitEnv(base), so the fixture never inherits a hook's exported GIT_DIR or GIT_INDEX_FILE.
// HOME and USERPROFILE then point at a folder inside the fixture's temp root, and the system config is off, so git reads no operator config.
function git(cwd, base, args) {
  const home = path.join(base, 'home');
  return spawnSync('git', args, { cwd, env: { ...gitEnv(base), HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8', timeout: 60_000 });
}
// Commit identity and no signing, passed as -c. The -c pairs set those two values; they do not keep operator config out, git() does.
const ID = ['-c', 'user.name=cm-witness', '-c', 'user.email=cm-witness@example.invalid', '-c', 'commit.gpgsign=false'];
// A gate path in the fixture repository, from its slash-separated name in GATES.
function gatePath(repo, gate) {
  return path.join(repo, ...gate.split('/'));
}

// The secret gate of an accepted twin records its own arguments: one JSON array per call, beside the fixture, so a test reads the order and
// the arguments the hook gave it.
const SECRET_CALLS = 'secret-calls.txt';
function recorder(logPath) {
  return `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(process.argv.slice(2)) + '\\n');\nprocess.exitCode = 0;\n`;
}
function calls(base) {
  const file = path.join(base, SECRET_CALLS);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).map((line) => JSON.parse(line)) : [];
}
// The last line of a hook run's output: git passes the hook's stdout and stderr through, so both are read together.
function lastLine(r) {
  return (r.stdout + r.stderr).trimEnd().split(/\r?\n/).pop();
}
const CLOSING = {
  'pre-commit': 'pre-commit: the gate finished, every check passed',
  'pre-push': 'pre-push: the gate finished, every check passed',
};
// A test gate that stages a file holding a provider-shaped key. The key is assembled from pieces at run time, so only the hook's last act
// (the secret gate with --commit) can see it, and this file never carries the key itself.
const STAGE_KEY = `import fs from 'node:fs';\nimport { execFileSync } from 'node:child_process';\nconst key = ['AK', 'IA', 'Q7W2X9D4K6B8H3J5'].join('');\nfs.writeFileSync('planted.txt', 'aws_key = ' + key + '\\n');\nexecFileSync('git', ['add', 'planted.txt']);\nprocess.exitCode = 0;\n`;
// A test gate that sends SIGTERM to the hook's shell and ends: the shell is the parent of this process.
const STOP_FROM_OUTSIDE = `process.kill(process.ppid, 'SIGTERM');\nprocess.exitCode = 0;\n`;
// Probe, not a platform name: can this box's shell run its trap when a child signals the shell from outside? A visible skip when it cannot.
function canStopFromOutside() {
  const r = spawnSync('sh', ['-c', `trap 'echo stopped-from-outside; exit 1' TERM; node -e "process.kill(process.ppid,'SIGTERM');setTimeout(()=>{},2000)"; echo not-trapped`], { encoding: 'utf8', timeout: 30_000 });
  return (r.stdout || '').includes('stopped-from-outside');
}

// A fixture: a git repo at <base>/repo holding every gate stub except `missing` (one entry of GATES, or undefined for none), the Windows
// PowerShell parity files and one tracked file. The caller installs the hook after the fixture's first commit, when it needs one.
// realGate copies the room's own scripts/secret-gate.mjs (it imports nothing of the room); gateText replaces a gate's stub text.
function fixture(t, { missing, realGate = false, gateText = {} } = {}) {
  const base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-hookfc-'));
  t.after(() => removeTree(base));
  const repo = path.join(base, 'repo');
  fs.mkdirSync(repo);
  const init = git(repo, base, ['init', '-q']);
  assert.equal(init.status, 0, 'git init must succeed: ' + init.stderr);
  // The fixture's own .git must exist before any other git command is trusted to act on it.
  assert.ok(fs.existsSync(path.join(repo, '.git')), 'the fixture has its own .git before any other git command runs');
  fs.mkdirSync(path.join(repo, 'scripts', 'lib'), { recursive: true });
  const secretGate = path.join(repo, 'scripts', 'secret-gate.mjs');
  if (realGate) {
    // The gate loads its scanner from scripts/lib/ at run time; that file imports nothing of the room.
    fs.copyFileSync(path.join(ROOM, 'scripts', 'secret-gate.mjs'), secretGate);
    fs.copyFileSync(path.join(ROOM, 'scripts', 'lib', 'secret-scan.mjs'), path.join(repo, 'scripts', 'lib', 'secret-scan.mjs'));
  }
  else fs.writeFileSync(secretGate, recorder(path.join(base, SECRET_CALLS)));
  for (const gate of GATES) {
    if (gate !== missing) fs.writeFileSync(gatePath(repo, gate), gateText[gate] ?? STUB);
  }
  // Windows PowerShell parity files: the hook runs them only where pwsh exists, and an empty script exits 0 under pwsh.
  fs.writeFileSync(path.join(repo, 'scripts', 'lib', 'ps-config.test.ps1'), '');
  fs.writeFileSync(path.join(repo, 'scripts', 'lib', 'ps-hooks.test.ps1'), '');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  return { base, repo };
}

// Copy the room's hook into the fixture's .githooks and point core.hooksPath there.
function installHook(repo, base, hookName) {
  const dir = path.join(repo, '.githooks');
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, hookName);
  fs.copyFileSync(path.join(HOOK_DIR, hookName), dest);
  fs.chmodSync(dest, 0o755);
  const set = git(repo, base, ['config', 'core.hooksPath', '.githooks']);
  assert.equal(set.status, 0, 'core.hooksPath set: ' + set.stderr);
}

test('pre-commit fails closed: a commit with any gate script missing is refused and names it; with every gate restored it is accepted', (t) => {
  for (const missing of GATES) {
    const { base, repo } = fixture(t, { missing });
    installHook(repo, base, 'pre-commit');
    // REFUSAL leg: nothing committed, stderr names the missing gate.
    git(repo, base, ['add', 'a.txt']);
    const refused = git(repo, base, [...ID, 'commit', '-q', '-m', 'refused']);
    assert.notEqual(refused.status, 0, `a commit with ${missing} missing must be refused: ` + refused.stdout + refused.stderr);
    assert.ok(refused.stderr.includes(missing), `the refusal names ${missing}: ` + refused.stderr);
    const head = git(repo, base, ['rev-parse', '--verify', '-q', 'HEAD']);
    assert.notEqual(head.status, 0, `nothing was committed with ${missing} missing: the fixture still has no HEAD`);
    // POSITIVE twin: the same fixture with the gate restored is accepted.
    fs.writeFileSync(gatePath(repo, missing), STUB);
    const ok = git(repo, base, [...ID, 'commit', '-q', '-m', 'accepted']);
    assert.equal(ok.status, 0, `with ${missing} restored the commit is accepted: ` + ok.stdout + ok.stderr);
    assert.equal(git(repo, base, ['rev-parse', '--verify', '-q', 'HEAD']).status, 0, 'the accepted commit exists');
    assert.equal(lastLine(ok), CLOSING['pre-commit'], 'the closing line is the last line of the accepted commit\'s output');
    assert.deepEqual(calls(base).slice(-2), [[], ['--commit']], 'the secret gate runs first with no argument and last with --commit');
  }
});

test('pre-push fails closed: a push with no scripts/verify.mjs is refused and names it; with every gate present it is accepted', (t) => {
  const { base, repo } = fixture(t, { missing: 'scripts/verify.mjs' });
  // Make the commit BEFORE any hook is installed, so the push is the first hook-gated act.
  git(repo, base, ['add', 'a.txt']);
  const first = git(repo, base, [...ID, 'commit', '-q', '-m', 'base']);
  assert.equal(first.status, 0, 'the base commit (no hook yet): ' + first.stderr);
  const remote = path.join(base, 'remote.git');
  const bare = git(base, base, ['init', '-q', '--bare', remote]);
  assert.equal(bare.status, 0, 'a local bare remote under the temp root: ' + bare.stderr);
  const add = git(repo, base, ['remote', 'add', 'origin', remote]);
  assert.equal(add.status, 0, 'origin added: ' + add.stderr);
  installHook(repo, base, 'pre-push');
  // REFUSAL leg: the push is refused, the remote records no branch, stderr names the missing gate.
  const refused = git(repo, base, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
  assert.notEqual(refused.status, 0, 'a push with a missing gate script must be refused: ' + refused.stdout + refused.stderr);
  assert.match(refused.stderr, /scripts\/verify\.mjs/, 'the refusal names scripts/verify.mjs: ' + refused.stderr);
  const none = git(remote, base, ['rev-parse', '--verify', '-q', 'refs/heads/main']);
  assert.notEqual(none.status, 0, 'nothing was pushed: the remote has no refs/heads/main');
  // POSITIVE twin: the same fixture with the gate present is accepted.
  fs.writeFileSync(gatePath(repo, 'scripts/verify.mjs'), STUB);
  const ok = git(repo, base, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
  assert.equal(ok.status, 0, 'with every gate present the push is accepted: ' + ok.stdout + ok.stderr);
  assert.equal(git(remote, base, ['rev-parse', '--verify', '-q', 'refs/heads/main']).status, 0, 'the accepted push landed on the remote');
  assert.equal(lastLine(ok), CLOSING['pre-push'], 'the closing line is the last line of the accepted push\'s output');
  // The hook gives the scan the remote's name and the address this push goes to (git's second hook word).
  const norm = (a) => a.replace(/\\/g, '/');
  assert.deepEqual(calls(base).slice(-1).map((a) => a.map(norm)), [['--pre-push', '--remote=origin', '--url=' + norm(remote)]], 'the scan is given the push\'s own address');
});

// The commit door, with the room's real secret gate: a key staged after the test gate is refused by the hook's last act, in the gate's words.
test('the commit door: a provider-shaped key staged after the test gate is refused by the last act, and nothing is committed', (t) => {
  const { base, repo } = fixture(t, { realGate: true, gateText: { 'scripts/test.mjs': STAGE_KEY } });
  installHook(repo, base, 'pre-commit');
  git(repo, base, ['add', 'a.txt']);
  const refused = git(repo, base, [...ID, 'commit', '-q', '-m', 'refused']);
  assert.notEqual(refused.status, 0, 'a commit with a staged key must be refused: ' + refused.stdout + refused.stderr);
  assert.match(refused.stdout + refused.stderr, /FAIL SECRETS/, 'the gate names its refusal: ' + refused.stdout + refused.stderr);
  assert.notEqual(lastLine(refused), CLOSING['pre-commit'], 'the closing line is not printed for a refused commit');
  assert.notEqual(git(repo, base, ['rev-parse', '--verify', '-q', 'HEAD']).status, 0, 'nothing was committed');
});

// The push door, with the room's real secret gate. origin fetches from bare repository A, which holds an old commit with a provider-shaped
// key that a later commit removed; the push goes to bare repository B only. A push to another address than the one origin fetches from is
// read whole, so the old commit is seen and the push is refused. The same fixture without the key is accepted.
test('the push door: a push to another address than origin fetches from reads the whole branch, so a key in old history refuses it', (t) => {
  const pushFixture = (withKey) => {
    const { base, repo } = fixture(t, { realGate: true });
    const bareRepo = (name) => {
      const p = path.join(base, name);
      const init = git(base, base, ['init', '-q', '--bare', p]);
      assert.equal(init.status, 0, 'a bare repository ' + name + ': ' + init.stderr);
      return p;
    };
    const a = bareRepo('a.git');
    const b = bareRepo('b.git');
    fs.writeFileSync(path.join(repo, 'k.txt'), withKey ? ['AK', 'IA', 'Q7W2X9D4K6B8H3J5'].join('') + '\n' : 'first\n');
    git(repo, base, ['add', 'a.txt', 'k.txt']);
    assert.equal(git(repo, base, [...ID, 'commit', '-q', '-m', 'first']).status, 0, 'the first commit');
    fs.writeFileSync(path.join(repo, 'k.txt'), 'clean\n');
    git(repo, base, ['add', 'k.txt']);
    assert.equal(git(repo, base, [...ID, 'commit', '-q', '-m', 'second']).status, 0, 'the second commit');
    assert.equal(git(repo, base, ['push', '-q', a, 'HEAD:refs/heads/main']).status, 0, 'A holds both commits (no hook yet)');
    assert.equal(git(repo, base, ['remote', 'add', 'origin', a]).status, 0, 'origin fetches from A');
    assert.equal(git(repo, base, ['fetch', '-q', 'origin']).status, 0, 'the tracking refs come from A');
    assert.equal(git(repo, base, ['remote', 'set-url', '--add', '--push', 'origin', b]).status, 0, 'the push goes to B');
    installHook(repo, base, 'pre-push');
    return { base, repo, b };
  };
  const planted = pushFixture(true);
  const refused = git(planted.repo, planted.base, ['push', '-q', 'origin', 'HEAD:refs/heads/new']);
  assert.notEqual(refused.status, 0, 'a push with the key in its history must be refused: ' + refused.stdout + refused.stderr);
  assert.match(refused.stdout + refused.stderr, /this push goes to another address than "origin" fetches from/, 'the refusal says why: ' + refused.stdout + refused.stderr);
  assert.notEqual(git(planted.b, planted.base, ['rev-parse', '--verify', '-q', 'refs/heads/new']).status, 0, 'nothing reached B');
  const clean = pushFixture(false);
  const ok = git(clean.repo, clean.base, ['push', '-q', 'origin', 'HEAD:refs/heads/new']);
  assert.equal(ok.status, 0, 'without the key the push is accepted: ' + ok.stdout + ok.stderr);
  assert.equal(lastLine(ok), CLOSING['pre-push'], 'the closing line is the last line of the accepted push\'s output');
  assert.equal(git(clean.b, clean.base, ['rev-parse', '--verify', '-q', 'refs/heads/new']).status, 0, 'the accepted branch reached B');
});

// A gate stopped from outside: the hook's trap refuses the commit and says so. Where this box's shell cannot run a trap that a child
// signals into it, the test is skipped visibly, by the probe.
test('a commit whose gate is stopped from outside is refused, and the hook says so', (t) => {
  if (!canStopFromOutside()) {
    t.skip('this box\'s shell does not run a trap for a signal a child sends it (probe: canStopFromOutside)');
    return;
  }
  const { base, repo } = fixture(t, { gateText: { 'scripts/test.mjs': STOP_FROM_OUTSIDE } });
  installHook(repo, base, 'pre-commit');
  git(repo, base, ['add', 'a.txt']);
  const stopped = git(repo, base, [...ID, 'commit', '-q', '-m', 'stopped']);
  assert.notEqual(stopped.status, 0, 'a stopped gate must refuse the commit: ' + stopped.stdout + stopped.stderr);
  assert.match(stopped.stdout + stopped.stderr, /stopped from outside before the gate finished; this is refused/, 'the trap says so');
  assert.notEqual(git(repo, base, ['rev-parse', '--verify', '-q', 'HEAD']).status, 0, 'nothing was committed');
});

// A fixture git never reads the operator's global config: a value planted in HOME must not reach it (CodeRabbit, row 9).
test('a fixture git never reads the operator global config: a value planted in HOME is invisible to it', (t) => {
  const { base, repo } = fixture(t);
  const home = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-hookhome-'));
  t.after(() => removeTree(home));
  fs.writeFileSync(path.join(home, '.gitconfig'), '[cm]\n\tprobe = leaked\n');
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  t.after(() => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
  const probe = git(repo, base, ['config', '--get', 'cm.probe']);
  assert.notEqual(probe.stdout.trim(), 'leaked', 'the planted operator value reached the fixture git: ' + probe.stdout);
  assert.notEqual(probe.status, 0, 'the fixture git reads no global config, so the key is absent');
});

// A fixture git never reads the operator XDG config either: git also reads $XDG_CONFIG_HOME/git/config (reviewer LOW, i47).
test('a fixture git never reads the operator XDG config: a value planted under XDG_CONFIG_HOME is invisible to it', (t) => {
  const { base, repo } = fixture(t);
  const xdg = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-hookxdg-'));
  t.after(() => removeTree(xdg));
  fs.mkdirSync(path.join(xdg, 'git'), { recursive: true });
  fs.writeFileSync(path.join(xdg, 'git', 'config'), '[cm]\n\tprobe = leaked\n');
  const saved = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = xdg;
  t.after(() => {
    if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = saved;
  });
  const probe = git(repo, base, ['config', '--get', 'cm.probe']);
  assert.notEqual(probe.stdout.trim(), 'leaked', 'the planted XDG value reached the fixture git: ' + probe.stdout);
  assert.notEqual(probe.status, 0, 'the fixture git reads no XDG config, so the key is absent');
});
