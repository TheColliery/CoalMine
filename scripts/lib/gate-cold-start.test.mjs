// r30a B (i81 class (ii)): a gate's own lib imports are not static. A static `import … from './lib/x.mjs'` resolves while the module graph
// links, before any try/catch exists, so one absent lib kills the gate with ERR_MODULE_NOT_FOUND and a stack, and zero FAIL lines. Witness:
// each gate entry, copied ALONE into an empty temp tree, must exit non-zero, print a FAIL line and its summary line, and print neither
// ERR_MODULE_NOT_FOUND nor a stack frame. Hermetic: the only file copied is the entry itself; nothing under the live tree is read or written.
// Zero-dep (node:test + built-ins); every spawn passes a timeout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHILD_TIMEOUT_MS = 180000;
// `named` is the line the entry's own lib-load catch prints (r30a i84 F6): the summary alone also prints when the crash is caught later.
const ENTRIES = [
  { file: 'verify.mjs', summary: /VERIFY: FAIL/, named: /FAIL\s+render\.mjs did not load/ },
  { file: 'consistency.mjs', summary: /CONSISTENCY: FAIL/, named: /FAIL\s+consistency: lib consistency\.mjs did not load/ },
];

for (const { file, summary, named } of ENTRIES) {
  test(`${file} run ALONE in an empty tree: non-zero exit, a FAIL line and its summary, no raw module error or stack frame`, (t) => {
    const tmp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-cold-'));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
    fs.mkdirSync(path.join(tmp, 'scripts'));
    fs.copyFileSync(path.join(repo, 'scripts', file), path.join(tmp, 'scripts', file));
    const r = spawnSync(process.execPath, [path.join(tmp, 'scripts', file)], { cwd: tmp, encoding: 'utf8', timeout: CHILD_TIMEOUT_MS });
    const out = r.stdout + r.stderr;
    assert.notEqual(r.status, 0, `an empty tree is a FAIL: ${out.slice(-1500)}`);
    assert.match(out, /^\s*FAIL\b/m, `at least one FAIL line: ${out.slice(-1500)}`);
    assert.match(out, summary, `the summary line is printed: ${out.slice(-1500)}`);
    assert.match(out, named, `the missing lib is named by its own load line: ${out.slice(-1500)}`);
    assert.doesNotMatch(out, /ERR_MODULE_NOT_FOUND/, 'a missing lib is never a raw module error');
    assert.doesNotMatch(out, /^\s+at \S/m, 'no stack frame reaches the report');
  });
}
