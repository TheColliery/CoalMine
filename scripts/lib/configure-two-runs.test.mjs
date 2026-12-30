// Two runs of configure.mjs on ONE settings file, each setting its own key, started together. The counts of a run that said
// "updated" and whose key is not in the file at the end are a measurement, printed in one line and not asserted. What is asserted:
// the file is whole, reads, keeps its comment and holds the key of at least one run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { stripJsonc } from './jsonc.mjs';
import { removeTree } from './test-sandbox.mjs';

const CONFIGURE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'configure.mjs');
const TIMES = 50;
const BEFORE = '{\n  // mine\n  "defaultTier": "auto"\n}\n';

test(`two runs at one moment, ${TIMES} times: the file stays whole and each run's fate is counted`, async (t) => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-two-runs-'));
  t.after(() => removeTree(dir));
  const home = path.join(dir, 'home');
  const work = path.join(dir, 'work');
  const file = path.join(work, '.claude', 'coal', 'coalmine.json');
  fs.mkdirSync(home);
  fs.mkdirSync(path.join(work, '.git'), { recursive: true });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    HOME: home, USERPROFILE: home, TEMP: dir, TMP: dir, TMPDIR: dir, GIT_CEILING_DIRECTORIES: dir,
  };
  const run = (args) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CONFIGURE, ...args], { cwd: work, env, timeout: 60000, killSignal: 'SIGKILL' });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, out, err }));
  });
  const gone = [0, 0];
  let leftAndSaid = 0;
  for (let n = 0; n < TIMES; n++) {
    fs.writeFileSync(file, BEFORE);
    const both = await Promise.all([run(['--language', 'th']), run(['--update-mode', 'remind'])]);
    const text = fs.readFileSync(file, 'utf8');
    const now = JSON.parse(stripJsonc(text));
    assert.ok(text.includes('// mine'), text);
    const there = [now.language === 'th', now.updateMode === 'remind'];
    assert.ok(there[0] || there[1], text);
    both.forEach((r, i) => {
      if (r.status === 0 && r.out.includes('Successfully updated')) {
        if (!there[i]) gone[i]++;
        return;
      }
      assert.equal(r.status, 1, r.err);
      if (!there[i]) leftAndSaid++;
    });
  }
  t.diagnostic(`two runs, ${TIMES} times: first gone ${gone[0]}, second gone ${gone[1]}, left alone and said so ${leftAndSaid}`);
});
