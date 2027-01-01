// CWK-202 (09b): CoalMine as a native Antigravity plugin. AG registers a FOLDER holding plugin.json (+ hooks.json) at its root
// (agy-customizations/docs/plugins.md) and runs a hook command from the directory that holds hooks.json (docs/hooks.md), so the AG
// plugin is plugin/ (the rendered dist), never the repo root, whose skills/ are unrendered templates. The two files are authored at
// plugin-src/ and copied by build-plugin.mjs. These tests (hooks-safety.md section 7, hermetic spawn tests) cover the manifest and the
// hooks.json contract, each shipped command run FROM plugin/ with AG's full stdin and a sandboxed TEMP/HOME, and verify.mjs's gate over them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PLUGIN = path.join(repo, 'plugin');
const AG_EVENTS = ['PreToolUse', 'PostToolUse', 'PreInvocation', 'PostInvocation', 'Stop'];
const readJson = (p) => { const s = fs.readFileSync(p, 'utf8'); return JSON.parse(s.charCodeAt(0) === 0xfeff ? s.slice(1) : s); };

// Every handler of the shipped hooks.json: { event, matcher, handler }.
function handlersOf(hooksJson) {
  const out = [];
  for (const [, spec] of Object.entries(hooksJson)) {
    for (const [event, entries] of Object.entries(spec)) {
      if (event === 'enabled') continue;
      for (const entry of entries) {
        if (event === 'PreToolUse' || event === 'PostToolUse') for (const h of entry.hooks) out.push({ event, matcher: entry.matcher, handler: h });
        else out.push({ event, matcher: undefined, handler: entry });
      }
    }
  }
  return out;
}

const mkSandbox = (t) => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-agplugin-'));
  fs.mkdirSync(path.join(dir, 'coalmine'), { mode: 0o700 });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
// 09b INSPECT HIGH-1: a hook finds its project by walking up from its cwd, so a cwd inside the repo made a result depend on untracked files (the gitignored root MEMORY.md):
// green in the working tree, red on a clean checkout. Every shipped command therefore runs from a copy of plugin/ inside a project the test owns, laid out the way AG discovers it.
function ownProject(t, { memory = false } = {}) {
  const proj = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-agproj-'));
  t.after(() => fs.rmSync(proj, { recursive: true, force: true }));
  fs.mkdirSync(path.join(proj, '.git')); // a git root of its own: the walk-up stops here
  if (memory) fs.writeFileSync(path.join(proj, 'MEMORY.md'), '# MEMORY\n');
  const plug = path.join(proj, '.agents', 'plugins', 'coalmine');
  fs.mkdirSync(path.dirname(plug), { recursive: true });
  fs.cpSync(PLUGIN, plug, { recursive: true });
  return { proj, plug };
}
// The shipped command line, run the way AG runs it: via the shell with cwd = the directory holding hooks.json (the owned copy), AG's stdin on the pipe.
function runShipped(command, stdin, sandbox, cwd) {
  assert.ok(cwd && cwd !== PLUGIN && !cwd.startsWith(PLUGIN + path.sep), 'run the shipped command from an owned plugin copy, never from the repo');
  const r = spawnSync(command, {
    shell: true, cwd, input: JSON.stringify(stdin), encoding: 'utf8', timeout: 30000,
    env: { ...process.env, TEMP: sandbox, TMP: sandbox, TMPDIR: sandbox, USERPROFILE: sandbox, HOME: sandbox },
  });
  return r;
}
const common = (proj, conv) => ({ conversationId: conv, workspacePaths: [proj], transcriptPath: path.join(proj, '.gemini', 'antigravity-cli', 'transcript.jsonl'), artifactDirectoryPath: path.join(proj, '.gemini', 'antigravity-cli', 'artifacts'), modelName: 'auto' });
const cmdFor = (hooks, event) => handlersOf(hooks).find((h) => h.event === event).handler.command;

test('AG plugin: plugin/plugin.json is the build of plugin-src/plugin.json (name, displayName, logo), and its logo names a file that ships in plugin/', () => {
  const src = readJson(path.join(repo, 'plugin-src', 'plugin.json'));
  const dist = readJson(path.join(PLUGIN, 'plugin.json'));
  assert.deepEqual(dist, src);
  assert.deepEqual(Object.keys(dist), ['name', 'displayName', 'logo']);
  assert.equal(dist.name, 'coalmine');
  assert.ok(fs.existsSync(path.join(PLUGIN, dist.logo)), `${dist.logo} ships in plugin/`);
});

test('AG plugin: the logo plugin/plugin.json names ships and is the bytes of assets/logo.svg', () => {
  const { logo } = readJson(path.join(PLUGIN, 'plugin.json'));
  assert.equal(logo, 'assets/logo.svg');
  assert.deepEqual(fs.readFileSync(path.join(PLUGIN, logo)), fs.readFileSync(path.join(repo, 'assets', 'logo.svg')));
});

// The Claude icon (directory listing field, code.claude.com plugins-reference): the manifest's icon names an image inside the plugin. The built copy must resolve to the
// same bytes as icon.png at the root, and those bytes must be a square PNG of at least 512 px. The PNG is read by hand (signature and IHDR), no dependency.
test('Claude plugin icon: .claude-plugin/plugin.json icon resolves inside plugin/ to icon.png, a square PNG of at least 512 px', () => {
  const src = readJson(path.join(repo, '.claude-plugin', 'plugin.json'));
  const dist = readJson(path.join(PLUGIN, '.claude-plugin', 'plugin.json'));
  assert.deepEqual(dist, src, 'the built manifest is its source');
  assert.equal(src.icon, './icon.png');
  const shipped = path.resolve(PLUGIN, src.icon);
  assert.ok(shipped.startsWith(PLUGIN + path.sep) && fs.existsSync(shipped), `${src.icon} resolves to a file inside plugin/`);
  const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  assert.equal(sha(shipped), sha(path.join(repo, 'icon.png')), 'the shipped icon is the bytes of icon.png');
  const png = fs.readFileSync(shipped);
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'PNG signature');
  assert.equal(png.subarray(12, 16).toString('ascii'), 'IHDR', 'the first chunk is IHDR');
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  assert.equal(width, height, `square (${width}x${height})`);
  assert.ok(width >= 512, `at least 512 px (${width})`);
});

test('AG plugin: plugin/hooks.json is the build of plugin-src/hooks.json, one named group, AG events only, command handlers with a timeout inside AG\'s 30 s', () => {
  const src = fs.readFileSync(path.join(repo, 'plugin-src', 'hooks.json'), 'utf8').replace(/\r\n/g, '\n');
  const dist = fs.readFileSync(path.join(PLUGIN, 'hooks.json'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(dist, src);
  const hooks = JSON.parse(dist);
  assert.deepEqual(Object.keys(hooks), ['coalmine'], 'the top-level key is the named hook group AG requires');
  const hs = handlersOf(hooks);
  assert.deepEqual(hs.map((h) => h.event), ['PreInvocation', 'PostToolUse', 'Stop']);
  for (const { event, matcher, handler } of hs) {
    assert.ok(AG_EVENTS.includes(event), event);
    assert.equal(handler.type, 'command');
    assert.ok(Number.isInteger(handler.timeout) && handler.timeout >= 1 && handler.timeout <= 30, `${event} timeout ${handler.timeout}`);
    const [node, script, arg, ...rest] = handler.command.split(' ');
    assert.equal(node, 'node');
    assert.ok(!path.isAbsolute(script) && !script.includes('..') && !script.includes('\\'), `${event}: ${script} is relative to hooks.json`);
    assert.ok(fs.existsSync(path.join(PLUGIN, script)), `${event}: ${script} ships in plugin/`);
    assert.equal(arg, event, 'the trailing event-name argument switches the CoalMine hooks to AG mode');
    assert.deepEqual(rest, []);
    if (event === 'PostToolUse') assert.ok(typeof matcher === 'string' && matcher.length > 0, 'a tool event takes the grouped matcher shape');
  }
});

test('AG plugin: the PreInvocation command, run from plugin/ with AG\'s stdin, injects the conductor line ONCE per conversation as an ephemeralMessage and writes nothing under plugin/', (t) => {
  const sb = mkSandbox(t);
  const { proj, plug } = ownProject(t);
  const before = fs.readdirSync(plug, { recursive: true }).length;
  const cmd = cmdFor(readJson(path.join(PLUGIN, 'hooks.json')), 'PreInvocation');
  const stdin = { ...common(proj, 'conv-pre-1'), invocationNum: 1, initialNumSteps: 0 };
  const first = runShipped(cmd, stdin, sb, plug);
  assert.equal(first.status, 0);
  assert.equal(first.stderr, '', 'no stderr (Phoenix #13)');
  const out = JSON.parse(first.stdout);
  assert.deepEqual(Object.keys(out), ['injectSteps']);
  assert.equal(out.injectSteps.length, 1);
  assert.deepEqual(Object.keys(out.injectSteps[0]), ['ephemeralMessage']);
  assert.ok(out.injectSteps[0].ephemeralMessage.includes('[CoalMine]'));
  assert.ok(fs.readdirSync(path.join(sb, 'coalmine')).some((f) => f.startsWith('ag-conductor-') && f.endsWith('.marker')), 'the once-per-conversation marker is in the sandbox tmp');
  const second = runShipped(cmd, { ...stdin, invocationNum: 2 }, sb, plug);
  assert.equal(second.stdout, '', 'PreInvocation fires on every model call: the marker silences the repeats');
  assert.equal(fs.readdirSync(plug, { recursive: true }).length, before, 'nothing is written under the plugin folder');
});

test('AG plugin: the PostToolUse command records an AG edit (toolCall.args.TargetFile, relative to workspacePaths[0]) under the conversation id', (t) => {
  const sb = mkSandbox(t);
  const { proj, plug } = ownProject(t);
  fs.writeFileSync(path.join(proj, 'edited.js'), 'x');
  const cmd = cmdFor(readJson(path.join(PLUGIN, 'hooks.json')), 'PostToolUse');
  const r = runShipped(cmd, { ...common(proj, 'conv-touch-1'), stepIdx: 5, toolCall: { name: 'write_to_file', args: { TargetFile: 'edited.js' } } }, sb, plug);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '', 'touch stays silent');
  const touched = path.join(sb, 'coalmine', 'rot-canary-conv-touch-1.touched');
  assert.ok(fs.existsSync(touched), 'the .touched state is keyed by conversationId');
  assert.ok(fs.readFileSync(touched, 'utf8').includes('edited.js'));
});

// The Stop scan adapter. Setup = the same two shipped commands run in turn, so the state chain (touch -> stop) is the real one.
function touchThen(t, conv, { memory = false, fileName = 'edited.js' } = {}) {
  const sb = mkSandbox(t);
  const { proj, plug } = ownProject(t, { memory });
  fs.writeFileSync(path.join(proj, fileName), 'x');
  const hooks = readJson(path.join(PLUGIN, 'hooks.json'));
  const touchCmd = cmdFor(hooks, 'PostToolUse');
  const touch = (stepIdx) => runShipped(touchCmd, { ...common(proj, conv), stepIdx, toolCall: { name: 'write_to_file', args: { TargetFile: fileName } } }, sb, plug);
  assert.equal(touch(1).status, 0);
  return { sb, proj, plug, touch, stopCmd: cmdFor(hooks, 'Stop') };
}
const stopStdin = (proj, conv, extra = {}) => ({ ...common(proj, conv), executionNum: 1, terminationReason: 'model_stop', error: '', fullyIdle: true, ...extra });

test('AG plugin Stop adapter: after an edit the Stop command emits {"decision":"continue","reason":<the scan nudge>} once; the next stop of the batch is silent (the ack marker is a per-batch guard)', (t) => {
  const { sb, proj, plug, stopCmd } = touchThen(t, 'conv-stop-1');
  const first = runShipped(stopCmd, stopStdin(proj, 'conv-stop-1'), sb, plug);
  assert.equal(first.status, 0);
  assert.equal(first.stderr, '');
  const out = JSON.parse(first.stdout);
  assert.deepEqual(Object.keys(out).sort(), ['decision', 'reason']);
  assert.equal(out.decision, 'continue');
  assert.match(out.reason, /rot-canary/);
  assert.ok(out.reason.includes('edited.js'), 'the nudge names the touched file');
  assert.ok(fs.existsSync(path.join(sb, 'coalmine', 'rot-canary-conv-stop-1.scanned')), 'the ack marker landed');
  const second = runShipped(stopCmd, stopStdin(proj, 'conv-stop-1', { executionNum: 2 }), sb, plug);
  assert.equal(second.stdout, '', 'an acknowledged batch emits nothing');
});

// LOW-1 (09b INSPECT; the head's ruling: name the residual, add no marker). AG's Stop payload carries no stop_hook_active, so the ack marker guards one BATCH of edits, not a fix round:
// an edit made after a continue is a new batch and earns another continue. The loop ends when the model stops editing, or at AG's max_steps_exceeded.
test('AG plugin Stop adapter (named residual): an edit made after a continue is a new batch and earns another continue; an unedited stop stays silent', (t) => {
  const { sb, proj, plug, touch, stopCmd } = touchThen(t, 'conv-stop-5');
  assert.equal(JSON.parse(runShipped(stopCmd, stopStdin(proj, 'conv-stop-5'), sb, plug).stdout).decision, 'continue');
  assert.equal(touch(2).status, 0); // the model edits the SAME file in the re-entered turn, before any silent stop has cleared the list
  const again = runShipped(stopCmd, stopStdin(proj, 'conv-stop-5', { executionNum: 2 }), sb, plug);
  assert.equal(JSON.parse(again.stdout || '{}').decision, 'continue', 'the new batch earns another continue');
  assert.equal(runShipped(stopCmd, stopStdin(proj, 'conv-stop-5', { executionNum: 3 }), sb, plug).stdout, '', 'no edit since the ack: silent');
});

test('AG plugin Stop adapter: a stop the engine did not reach by the model finishing (error, max_steps_exceeded) emits the no-op {} and does NOT consume the batch', (t) => {
  const { sb, proj, plug, stopCmd } = touchThen(t, 'conv-stop-2');
  const ack = path.join(sb, 'coalmine', 'rot-canary-conv-stop-2.scanned');
  for (const why of ['error', 'max_steps_exceeded']) {
    const r = runShipped(stopCmd, stopStdin(proj, 'conv-stop-2', { terminationReason: why }), sb, plug);
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim(), '{}', why);
    assert.ok(!fs.existsSync(ack), `${why}: the batch is not consumed (no ack marker written)`);
  }
  const fin = runShipped(stopCmd, stopStdin(proj, 'conv-stop-2'), sb, plug);
  assert.equal(JSON.parse(fin.stdout).decision, 'continue', 'the batch is still owed its scan when the model finally stops');
  assert.ok(fs.existsSync(ack), 'the finished stop acknowledges it');
});

test('AG plugin Stop adapter: when the ack marker cannot land the Stop emits {} (fail closed: no continue that the next stop would repeat)', (t) => {
  const { sb, proj, plug, stopCmd } = touchThen(t, 'conv-stop-3');
  // A directory where the ack file belongs makes the atomic replace fail on every platform.
  fs.mkdirSync(path.join(sb, 'coalmine', 'rot-canary-conv-stop-3.scanned'));
  const r = runShipped(stopCmd, stopStdin(proj, 'conv-stop-3'), sb, plug);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), '{}');
});

// HIGH-1: both outcomes of a drift-only stop (the edited file is gone, so no scan reason) are fixed by a project the test owns: a root MEMORY.md there makes the drift note
// fire, which AG mode answers with {} (no continue); with none the hook stays silent. Neither depends on the repo's gitignored MEMORY.md.
test('AG plugin Stop adapter: a drift-only stop emits {} (never a continue) where the project has a root MEMORY.md, and nothing where it has none', (t) => {
  for (const [conv, memory, want] of [['conv-stop-4a', true, '{}'], ['conv-stop-4b', false, '']]) {
    const { sb, proj, plug, stopCmd } = touchThen(t, conv, { memory });
    fs.rmSync(path.join(proj, 'edited.js'));
    const r = runShipped(stopCmd, stopStdin(proj, conv), sb, plug);
    assert.equal(r.status, 0, conv);
    assert.equal(r.stdout.trim(), want, `${conv} (MEMORY.md ${memory ? 'present' : 'absent'})`);
  }
});

// 16f row 22 (CWK2-044, PR #36 thread): the Stop adapter resolves the project from the payload's workspacePaths[0], as the touch hook and the conductor do, NOT from the folder it runs in.
// The case the reviewer named: the plugin folder sits OUTSIDE the project (a plugin registered by path). The detector is the project's own config: autoFixMode "off" is set in the
// project only, and the Stop hook's scan report states the effective value (16f row 17), so a Stop that read the plugin folder's project (which has no config) would say nothing.
test('AG plugin Stop adapter: with the plugin folder OUTSIDE the project, the Stop hook still reads the WORKSPACE project (workspacePaths[0]), not the folder it runs in', (t) => {
  const conv = 'conv-stop-ws';
  const sb = mkSandbox(t);
  const { proj } = ownProject(t);
  fs.mkdirSync(path.join(proj, '.claude', 'coal'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.claude', 'coal', 'coalmine.json'), JSON.stringify({ autoFixMode: 'off' }));
  fs.writeFileSync(path.join(proj, 'edited.js'), 'x');
  // the plugin copy lives in another git root with no config of its own
  const other = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-agother-'));
  t.after(() => fs.rmSync(other, { recursive: true, force: true }));
  fs.mkdirSync(path.join(other, '.git'));
  const outside = path.join(other, 'coalmine-plugin');
  fs.cpSync(PLUGIN, outside, { recursive: true });
  const hooks = readJson(path.join(PLUGIN, 'hooks.json'));
  const touch = runShipped(cmdFor(hooks, 'PostToolUse'), { ...common(proj, conv), stepIdx: 1, toolCall: { name: 'write_to_file', args: { TargetFile: 'edited.js' } } }, sb, outside);
  assert.equal(touch.status, 0);
  const r = runShipped(cmdFor(hooks, 'Stop'), stopStdin(proj, conv), sb, outside);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, 'continue');
  assert.match(out.reason, /autoFixMode in effect: off \(from the project config/, 'the stop hook read the WORKSPACE project config, not the plugin folder\'s project');
});

// verify.mjs gates the AG files. Each case copies the tree (without .git and scratch) and breaks one thing.
function verifyCopy(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-agverify-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const skip = new Set(['.git', 'scratchpad', '.claude', 'node_modules', 'dist-claude-ai']);
  fs.cpSync(repo, dir, { recursive: true, filter: (src) => !skip.has(path.basename(src)) });
  // LOW-2: HOME and USERPROFILE are sandboxed with the temp folders, so verify.mjs reads no global config of the operator's (the copy has no .git and no scratch either).
  const run = () => spawnSync(process.execPath, [path.join(dir, 'scripts', 'verify.mjs')], {
    cwd: dir, encoding: 'utf8', timeout: 100000, env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=2048', TEMP: dir, TMP: dir, TMPDIR: dir, HOME: dir, USERPROFILE: dir },
  });
  return { dir, run };
}

test('AG plugin: verify.mjs fails a hooks.json naming a missing script, an event outside AG\'s five, a timeout over 30 s, or a wrong plugin name', (t) => {
  const { dir, run } = verifyCopy(t);
  assert.equal(run().status, 0, 'control: the copied tree verifies clean');
  const srcHooks = path.join(dir, 'plugin-src', 'hooks.json');
  const distHooks = path.join(dir, 'plugin', 'hooks.json');
  const good = fs.readFileSync(srcHooks, 'utf8');
  const both = (text) => { fs.writeFileSync(srcHooks, text); fs.writeFileSync(distHooks, text); };
  both(good.replace('hooks/coalmine-conductor.js', 'hooks/no-such-adapter.js'));
  let r = run();
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /no-such-adapter\.js does not exist/);
  both(good.replace('"PreInvocation"', '"SessionStart"').replace('coalmine-conductor.js PreInvocation', 'coalmine-conductor.js SessionStart'));
  r = run();
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /SessionStart is not one of AG's five events/);
  both(good.replace('"timeout": 10', '"timeout": 31'));
  r = run();
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /timeout '31'/);
  both(good);
  const srcName = path.join(dir, 'plugin-src', 'plugin.json');
  const distName = path.join(dir, 'plugin', 'plugin.json');
  fs.writeFileSync(srcName, '{"name":"coalmin"}\n'); fs.writeFileSync(distName, '{"name":"coalmin"}\n');
  r = run();
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /plugin\.json name = 'coalmin'/);
});

// The icon is a binary file: plugin/icon.png must match icon.png, and plugin/assets must match assets/, BYTE for byte and both ways. A one-byte change the UTF-8 text decode
// cannot see, a stray file with no source, and a missing file each FAIL.
test('AG plugin: verify.mjs byte-checks plugin/icon.png and plugin/assets, both ways: a one-byte change the text decode cannot see, a stray file, and a missing file each FAIL', (t) => {
  const { dir, run } = verifyCopy(t);
  assert.equal(run().status, 0, 'control: the copied tree verifies clean');
  const src = path.join(dir, 'icon.png');
  const dist = path.join(dir, 'plugin', 'icon.png');
  const good = fs.readFileSync(dist);
  assert.ok(good.equals(fs.readFileSync(src)), 'control: the dist icon is the source icon');
  const at = [...good.keys()].find((i) => {
    const b = Buffer.from(good);
    b[i] ^= 0x01;
    return !b.equals(good) && b.toString('utf8') === good.toString('utf8');
  });
  assert.ok(at !== undefined, 'the fixture has a one-byte change the text decode does not show');
  const flipped = Buffer.from(good);
  flipped[at] ^= 0x01;
  const fails = (what, line) => {
    const r = run();
    assert.notEqual(r.status, 0, what);
    assert.match(r.stdout, line);
  };
  fs.writeFileSync(dist, flipped);
  fails(`a one-byte change at offset ${at} FAILS`, /plugin\/icon\.png STALE vs source/);
  fs.writeFileSync(dist, good);
  fs.writeFileSync(path.join(dir, 'plugin', 'assets', 'stray.txt'), 'x\n');
  fails('a file in plugin/assets with no source FAILS', /plugin\/assets\/stray\.txt has no source/);
  fs.rmSync(path.join(dir, 'plugin', 'assets', 'stray.txt'));
  fs.rmSync(dist);
  fails('a missing plugin/icon.png FAILS', /plugin\/icon\.png missing/);
  fs.writeFileSync(dist, good);
  fs.rmSync(src);
  fails('a plugin/icon.png with no source FAILS', /plugin\/icon\.png has no source/);
});

// The witness of the notice: the built plugin folder names its drawings file beside NOTICE, every drawing the page names stands in the folder, and exactly one DRAWINGS.md lies under plugin/.
function drawingsProblems(pluginDir) {
  const problems = [];
  const notice = fs.readFileSync(path.join(pluginDir, 'NOTICE'), 'utf8');
  const named = /named in (\S+)\./.exec(notice);
  if (!named) problems.push('NOTICE names no drawings file');
  else if (!fs.existsSync(path.join(pluginDir, named[1]))) problems.push('NOTICE names ' + named[1] + ', which does not stand beside it');
  const pagePath = path.join(pluginDir, 'DRAWINGS.md');
  const page = fs.existsSync(pagePath) ? fs.readFileSync(pagePath, 'utf8') : '';
  for (const [, name] of page.matchAll(/`([^`\s]+\.(?:png|svg))`/g)) {
    const bare = name.replace(/^plugin\//, '');
    if (!fs.existsSync(path.join(pluginDir, name)) && !fs.existsSync(path.join(pluginDir, bare))) problems.push('the page names ' + name + ', which stands in no plugin folder');
  }
  let copies = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === 'DRAWINGS.md') copies++;
    }
  };
  walk(pluginDir);
  if (copies !== 1) problems.push('DRAWINGS.md lies ' + copies + ' times under the plugin folder; exactly one');
  return problems;
}
function builtCopy(t) {
  const { dir } = verifyCopy(t);
  const r = spawnSync(process.execPath, [path.join(dir, 'scripts', 'build-plugin.mjs')], {
    cwd: dir, encoding: 'utf8', timeout: 100000, env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=2048', TEMP: dir, TMP: dir, TMPDIR: dir, HOME: dir, USERPROFILE: dir },
  });
  assert.equal(r.status, 0, r.stderr);
  return path.join(dir, 'plugin');
}
test('the witness: the built plugin names its drawings file beside NOTICE, every drawing the page names stands in it, and one DRAWINGS.md lies under it', () => {
  assert.deepEqual(drawingsProblems(PLUGIN), []);
});
test('the witness FAILS on a second DRAWINGS.md planted under plugin/', (t) => {
  const plugin = builtCopy(t);
  fs.mkdirSync(path.join(plugin, 'assets'), { recursive: true });
  fs.copyFileSync(path.join(plugin, 'DRAWINGS.md'), path.join(plugin, 'assets', 'DRAWINGS.md'));
  assert.ok(drawingsProblems(plugin).some((p) => /lies 2 times/.test(p)), drawingsProblems(plugin).join('; '));
});
test('the witness FAILS on a drawing the page names that is missing from plugin/', (t) => {
  const plugin = builtCopy(t);
  fs.rmSync(path.join(plugin, 'assets', 'logo.svg'));
  assert.ok(drawingsProblems(plugin).some((p) => /logo\.svg/.test(p)), drawingsProblems(plugin).join('; '));
});

test('AG plugin: a build in a copy puts LICENSE, NOTICE and DRAWINGS.md into plugin/ from the root, byte for byte', (t) => {
  const { dir, run } = verifyCopy(t);
  void run;
  const r = spawnSync(process.execPath, [path.join(dir, 'scripts', 'build-plugin.mjs')], {
    cwd: dir, encoding: 'utf8', timeout: 100000, env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=2048', TEMP: dir, TMP: dir, TMPDIR: dir, HOME: dir, USERPROFILE: dir },
  });
  assert.equal(r.status, 0, r.stderr);
  for (const name of ['LICENSE', 'NOTICE', 'DRAWINGS.md']) {
    assert.deepEqual(fs.readFileSync(path.join(dir, 'plugin', name)), fs.readFileSync(path.join(dir, name)), name + ' copied byte for byte');
  }
});

test('AG plugin: plugin/LICENSE is the LICENSE at the root byte for byte', () => {
  assert.deepEqual(fs.readFileSync(path.join(PLUGIN, 'LICENSE')), fs.readFileSync(path.join(repo, 'LICENSE')));
});
test('AG plugin: plugin/NOTICE is the NOTICE at the root byte for byte', () => {
  assert.deepEqual(fs.readFileSync(path.join(PLUGIN, 'NOTICE')), fs.readFileSync(path.join(repo, 'NOTICE')));
});

test('AG plugin: the build refuses, exit 1 and a line naming the file, where the root lacks LICENSE or NOTICE', (t) => {
  for (const name of ['LICENSE', 'NOTICE', 'DRAWINGS.md']) {
    const { dir } = verifyCopy(t);
    fs.rmSync(path.join(dir, name));
    const r = spawnSync(process.execPath, [path.join(dir, 'scripts', 'build-plugin.mjs')], {
      cwd: dir, encoding: 'utf8', timeout: 100000, env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=2048', TEMP: dir, TMP: dir, TMPDIR: dir, HOME: dir, USERPROFILE: dir },
    });
    assert.equal(r.status, 1, name + ' missing: the build exits 1');
    assert.match(r.stderr, new RegExp(name + ' is missing at the repository root'), name + ' missing: one line names the file');
  }
});

test('AG plugin: plugin/DRAWINGS.md is the DRAWINGS.md at the root byte for byte, beside NOTICE, and no second copy ships under plugin/assets', () => {
  assert.deepEqual(fs.readFileSync(path.join(PLUGIN, 'DRAWINGS.md')), fs.readFileSync(path.join(repo, 'DRAWINGS.md')));
  assert.equal(fs.existsSync(path.join(PLUGIN, 'assets', 'DRAWINGS.md')), false, 'plugin/assets/DRAWINGS.md must not exist');
  assert.equal(fs.existsSync(path.join(repo, 'assets', 'DRAWINGS.md')), false, 'assets/DRAWINGS.md in the source must not exist');
});

test('AG plugin: the last line of NOTICE names the drawings as the one exception to Apache-2.0', () => {
  const lines = fs.readFileSync(path.join(repo, 'NOTICE'), 'utf8').split(/\r?\n/).filter((l) => l !== '');
  assert.equal(lines[lines.length - 1], 'and is licensed under Apache-2.0, except the drawings named in DRAWINGS.md.');
});

test('AG plugin: verify.mjs fails on a changed byte in plugin/DRAWINGS.md', (t) => {
  const { dir, run } = verifyCopy(t);
  assert.equal(run().status, 0, 'control: the copied tree verifies clean');
  fs.appendFileSync(path.join(dir, 'plugin', 'DRAWINGS.md'), 'x\n');
  const r = run();
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /plugin\/DRAWINGS\.md STALE vs source/);
});

test('AG plugin: verify.mjs fails on a changed byte in plugin/NOTICE or in NOTICE, and where plugin/NOTICE is missing', (t) => {
  const { dir, run } = verifyCopy(t);
  assert.equal(run().status, 0, 'control: the copied tree verifies clean');
  const fails = (what, line) => {
    const r = run();
    assert.notEqual(r.status, 0, what);
    assert.match(r.stdout, line);
  };
  const dist = path.join(dir, 'plugin', 'NOTICE');
  for (const file of [dist, path.join(dir, 'NOTICE')]) {
    const good = fs.readFileSync(file);
    const changed = Buffer.from(good);
    changed[0] ^= 0x01;
    fs.writeFileSync(file, changed);
    fails(`a changed byte in ${path.relative(dir, file)} FAILS`, /plugin\/NOTICE STALE vs source/);
    fs.writeFileSync(file, good);
  }
  fs.rmSync(dist);
  fails('a missing plugin/NOTICE FAILS', /plugin\/NOTICE missing/);
});

test('AG plugin: verify.mjs fails a plugin/ whose AG files are missing or stale against plugin-src/', (t) => {
  const { dir, run } = verifyCopy(t);
  assert.equal(run().status, 0, 'control: the copied tree verifies clean');
  const dist = path.join(dir, 'plugin', 'hooks.json');
  const good = fs.readFileSync(dist, 'utf8');
  fs.writeFileSync(dist, good + '\n');
  let r = run();
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /plugin\/hooks\.json STALE vs plugin-src\/hooks\.json/);
  fs.rmSync(dist);
  r = run();
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /plugin\/hooks\.json missing/);
  fs.writeFileSync(dist, good);
  fs.rmSync(path.join(dir, 'plugin', 'plugin.json'));
  r = run();
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /plugin\/plugin\.json missing/);
});
