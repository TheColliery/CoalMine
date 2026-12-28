// CoalMine global-config enum test (T-55m1-1) — node:test built-in, zero dependencies.
// Run: node --test scripts/lib/global-enum.test.mjs
// A global-only value of an on/off or mode key (rotCanaryMode, enableConductor, updateMode,
// scanEverything, autoFixMode, disabledCanaries) is read in any letter case, a typo reads as its
// quiet value, and the project layer still only lowers. Spawns the REAL hook of EACH shipped copy
// (hooks/ and plugin/hooks/) under a made-up home, so no real ~/.claude is read.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const COPIES = {
  source: path.join(repo, 'hooks'),
  plugin: path.join(repo, 'plugin', 'hooks'),
};
const hookOf = (copy, name) => path.join(COPIES[copy], name);

function run(script, input, tmp, args = []) {
  return spawnSync(process.execPath, [script, ...args], {
    input,
    encoding: 'utf8',
    timeout: 60000,
    cwd: tmp,
    env: { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp, USERPROFILE: tmp, HOME: tmp },
  });
}

// A made-up home. `globalText` is the raw text of ~/.claude/.coalmine.json (undefined = no file);
// `projectObj` is the project's .coalmine.json at the working folder (undefined = no file).
// The root holds a HOME (the sandbox TEMP and HOME, so os.tmpdir() inside the hook) and a PROJ folder
// outside it, where touched files live: the touch hook never records a file under its own os.tmpdir().
function sandbox(globalText, projectObj) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-globenum-'));
  const tmp = path.join(root, 'home');
  fs.mkdirSync(tmp);
  fs.mkdirSync(path.join(root, 'proj'));
  fs.mkdirSync(path.join(tmp, 'coalmine'), { mode: 0o700 });
  if (globalText !== undefined) {
    fs.mkdirSync(path.join(tmp, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.claude', '.coalmine.json'), globalText, 'utf8');
  }
  if (projectObj !== undefined) fs.writeFileSync(path.join(tmp, '.coalmine.json'), JSON.stringify(projectObj), 'utf8');
  return tmp;
}

// The Stop hook: '' = silent (no scan, no block); anything else = it asks the session to report.
function stopOut(copy, tmp, sid = 'GE') {
  const f = path.join(path.dirname(tmp), 'proj', 'probe-file.js');
  fs.writeFileSync(f, 'x', 'utf8');
  fs.writeFileSync(path.join(tmp, 'coalmine', `rot-canary-${sid}.touched`), `${f}\n`, 'utf8');
  const r = run(hookOf(copy, 'rot-canary-stop.js'), JSON.stringify({ session_id: sid, stop_hook_active: false }), tmp);
  assert.equal(r.status, 0, 'the stop hook exits 0 on every path');
  return r.stdout;
}

// The touch hook: what it recorded for this session ('' = nothing recorded).
function touchRecord(copy, tmp, sid = 'GT') {
  const f = path.join(path.dirname(tmp), 'proj', 'touched-file.js');
  fs.writeFileSync(f, 'x', 'utf8');
  const r = run(hookOf(copy, 'rot-canary-touch.js'), JSON.stringify({ session_id: sid, tool_input: { file_path: f } }), tmp);
  assert.equal(r.status, 0);
  const m = path.join(tmp, 'coalmine', `rot-canary-${sid}.touched`);
  return fs.existsSync(m) ? fs.readFileSync(m, 'utf8') : '';
}

// The conductor: its SessionStart context ('' = silenced).
function conductorOut(copy, tmp) {
  const r = run(hookOf(copy, 'coalmine-conductor.js'), '', tmp);
  assert.equal(r.status, 0);
  return r.stdout;
}

const COPY_NAMES = Object.keys(COPIES);

for (const copy of COPY_NAMES) {
  test(`[${copy}] rotCanaryMode and legacy mode: an upper- or mixed-case OFF/MANUAL and a typo silence the Stop hook; null reads as absent`, () => {
    for (const key of ['rotCanaryMode', 'mode']) {
      for (const v of ['OFF', 'Off', 'MANUAL', 'Manual', 'offf']) {
        const tmp = sandbox(JSON.stringify({ [key]: v }));
        try {
          assert.equal(stopOut(copy, tmp), '', `global ${key}:${JSON.stringify(v)} must silence the stop hook`);
        } finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
      }
      const tmp = sandbox(JSON.stringify({ [key]: null }));
      try {
        assert.notEqual(stopOut(copy, tmp), '', `global ${key}:null reads as absent, so the stop hook blocks as with no config`);
      } finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
    }
  });

  test(`[${copy}] rotCanaryMode: the touch hook records nothing for a global OFF in any case or a typo, and a MANUAL records what lowercase manual records`, () => {
    const lower = sandbox(JSON.stringify({ rotCanaryMode: 'manual' }));
    let baseline;
    try { baseline = touchRecord(copy, lower); } finally { fs.rmSync(path.dirname(lower), { recursive: true, force: true }); }
    for (const v of ['OFF', 'Off', 'offf']) {
      const tmp = sandbox(JSON.stringify({ rotCanaryMode: v }));
      try { assert.equal(touchRecord(copy, tmp), '', `touch must record nothing for global ${JSON.stringify(v)}`); }
      finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
    }
    const upper = sandbox(JSON.stringify({ rotCanaryMode: 'MANUAL' }));
    try { assert.equal(touchRecord(copy, upper) !== '', baseline !== '', 'MANUAL must behave as lowercase manual'); }
    finally { fs.rmSync(path.dirname(upper), { recursive: true, force: true }); }
  });

  test(`[${copy}] positive twin: with no config, and with a global AUTO, the touch hook records and the stop hook blocks`, () => {
    for (const text of [undefined, JSON.stringify({ rotCanaryMode: 'AUTO' })]) {
      const tmp = sandbox(text);
      try {
        assert.notEqual(touchRecord(copy, tmp), '', 'touch records the touched file');
        assert.notEqual(stopOut(copy, tmp), '', 'stop reports the touched file');
      } finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
    }
  });

  test(`[${copy}] enableConductor and legacy conductor: false, "FALSE" and a typo silence the conductor; true, "True" and null do not`, () => {
    for (const text of [
      JSON.stringify({ enableConductor: false }), JSON.stringify({ enableConductor: 'FALSE' }),
      JSON.stringify({ enableConductor: 'nope' }), JSON.stringify({ conductor: 'False' }),
      JSON.stringify({ enableConductor: true, conductor: false }),
    ]) {
      const tmp = sandbox(text);
      try { assert.equal(conductorOut(copy, tmp), '', `global ${text} must silence the conductor`); }
      finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
    }
    for (const text of [JSON.stringify({ enableConductor: true }), JSON.stringify({ enableConductor: 'True' }), JSON.stringify({ enableConductor: null })]) {
      const tmp = sandbox(text);
      try { assert.ok(conductorOut(copy, tmp).includes('[CoalMine]'), `global ${text} must not silence the conductor`); }
      finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
    }
  });

  test(`[${copy}] updateMode: "OFF" and a typo emit no self-update directive, "REMIND" emits the reminder, null acts as absent`, () => {
    for (const v of ['OFF', 'typo']) {
      const tmp = sandbox(JSON.stringify({ updateMode: v }));
      try { assert.ok(!conductorOut(copy, tmp).includes('CoalMine self-update'), `updateMode ${v} emits no self-update line`); }
      finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
    }
    const remind = sandbox(JSON.stringify({ updateMode: 'REMIND' }));
    try { assert.ok(conductorOut(copy, remind).includes('Reminder only (updateMode remind)'), 'REMIND acts as remind'); }
    finally { fs.rmSync(path.dirname(remind), { recursive: true, force: true }); }
    const absent = sandbox(JSON.stringify({ updateMode: null }));
    try { assert.ok(conductorOut(copy, absent).includes('CoalMine self-update'), 'updateMode null reads as absent: the factory ask directive is injected'); }
    finally { fs.rmSync(path.dirname(absent), { recursive: true, force: true }); }
  });

  test(`[${copy}] disabledCanaries: an upper-case name, a bare string and the legacy disable key silence the Stop hook`, () => {
    for (const text of [
      JSON.stringify({ disabledCanaries: ['ROT-CANARY'] }),
      JSON.stringify({ disabledCanaries: 'Rot-Canary' }),
      JSON.stringify({ disable: ['rot-canary'] }),
    ]) {
      const tmp = sandbox(text);
      try { assert.equal(stopOut(copy, tmp), '', `global ${text} must silence the stop hook`); }
      finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
    }
  });

  test(`[${copy}] a JSON object that breaks String() does not throw the merge away: it reads as the typo case`, () => {
    const tmp = sandbox(JSON.stringify({ rotCanaryMode: { toString: 1 } }));
    try { assert.equal(stopOut(copy, tmp), '', 'an object value reads as an unknown value: off'); }
    finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
  });

  test(`[${copy}] the clamp is NOT weakened: a project value cannot raise a global quiet value, in any case`, () => {
    const cells = [
      ['OFF', 'auto'], ['MANUAL', 'Auto'], ['auto', 'OFF'], ['typo', 'auto'],
    ];
    for (const [g, p] of cells) {
      const tmp = sandbox(JSON.stringify({ rotCanaryMode: g }), { rotCanaryMode: p });
      try { assert.equal(stopOut(copy, tmp), '', `global ${g} + project ${p} must stay silent`); }
      finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
    }
    const tmp = sandbox(JSON.stringify({ enableConductor: 'False' }), { enableConductor: true });
    try { assert.equal(conductorOut(copy, tmp), '', 'global "False" enableConductor + project true must stay silent'); }
    finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
  });

  test(`[${copy}] scanEverything: "TRUE" acts as true, a typo acts as false (a global excluded folder is scanned only for TRUE)`, () => {
    const excludedName = 'scratchpad-probe.js';
    const scanWith = (v) => {
      const tmp = sandbox(JSON.stringify({ scanEverything: v, scanExcludePaths: ['scratchpad'] }));
      try {
        const excluded = path.join(path.dirname(tmp), 'proj', excludedName);
        fs.writeFileSync(excluded, 'x', 'utf8');
        fs.writeFileSync(path.join(tmp, 'coalmine', 'rot-canary-SE.touched'), `${excluded}\n`, 'utf8');
        const r = run(hookOf(copy, 'rot-canary-stop.js'), JSON.stringify({ session_id: 'SE', stop_hook_active: false }), tmp);
        return r.stdout;
      } finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
    };
    assert.ok(scanWith('TRUE').includes(excludedName), 'TRUE reads as true: the excluded file is scanned');
    assert.ok(!scanWith('nope').includes(excludedName), 'a typo reads as false: the excluded file stays out');
  });

  test(`[${copy}] autoFixMode: "SAFE" from the global config reads as safe, "OFF" as off, a typo as interactive`, () => {
    const lineOf = (v) => {
      const tmp = sandbox(JSON.stringify({ autoFixMode: v }));
      try { return conductorOut(copy, tmp); } finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
    };
    const safe = lineOf('SAFE');
    const off = lineOf('OFF');
    const typo = lineOf('nope');
    assert.notEqual(safe, off, 'SAFE and OFF produce different conductor context');
    assert.ok(safe.includes('safe'), 'SAFE from the global config reads as safe');
    assert.ok(typo.includes('interactive'), 'a typo reads as interactive');
    assert.ok(!typo.includes('safe'), 'a typo never reads as safe');
  });
}

// T-55m1-4: the session-start line about rot-canary is derived from the merged config, not a constant.
for (const copy of COPY_NAMES) {
  test(`[${copy}] the session-start rot-canary line says the scan is off when rotCanaryMode is off or manual, or disabledCanaries names it`, () => {
    const off = [
      sandbox(JSON.stringify({ rotCanaryMode: 'off' })),
      sandbox(JSON.stringify({ rotCanaryMode: 'OFF' })),
      sandbox(JSON.stringify({ rotCanaryMode: 'manual' })),
      sandbox(JSON.stringify({ disabledCanaries: ['rot-canary'] })),
      sandbox(JSON.stringify({ rotCanaryMode: 'auto' }), { rotCanaryMode: 'off' }),
    ];
    for (const tmp of off) {
      try {
        const out = conductorOut(copy, tmp);
        assert.ok(out.includes('[CoalMine]'), 'the conductor still injects its context');
        assert.ok(!out.includes('hooks auto-scan touched files'), 'no line promises a session-end scan that will not run');
        assert.ok(out.includes('rot-canary'), 'the rot-canary line is still present, stating the state');
      } finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
    }
  });

  test(`[${copy}] the session-start rot-canary line keeps today's wording with no config and with rotCanaryMode auto`, () => {
    for (const text of [undefined, JSON.stringify({ rotCanaryMode: 'auto' })]) {
      const tmp = sandbox(text);
      try { assert.ok(conductorOut(copy, tmp).includes('hooks auto-scan touched files'), 'the auto-scan line is kept when the scan runs'); }
      finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
    }
  });

  test(`[${copy}] the Antigravity and Gemini adapters use the same line: off in the config, on with none`, () => {
    for (const [event, shape, payload] of [
      ['PreInvocation', 'injectSteps', { conversationId: 'GE-AG', workspacePaths: [] }],
      ['SessionStart', 'hookSpecificOutput', {}],
    ]) {
      for (const [globalText, promised] of [[JSON.stringify({ rotCanaryMode: 'off' }), false], [undefined, true]]) {
        const tmp = sandbox(globalText);
        try {
          const out = run(hookOf(copy, 'coalmine-conductor.js'), JSON.stringify(payload), tmp, [event]).stdout;
          assert.ok(out.includes(shape), `${event}: the adapter answered in its own shape`);
          assert.equal(out.includes('hooks auto-scan touched files'), promised, `${event}: global ${globalText}`);
        } finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
      }
    }
  });

  test(`[${copy}] a global null disabledCanaries does not hide the legacy disable name`, () => {
    const tmp = sandbox(JSON.stringify({ disabledCanaries: null, disable: ['rot-canary'] }));
    try { assert.equal(stopOut(copy, tmp), '', 'the legacy disable still silences the Stop hook'); }
    finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
  });
}
