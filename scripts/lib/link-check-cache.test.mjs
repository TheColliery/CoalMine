// The link checker is the canon's (scripts/lib/link-check.mjs, adopted by blob id): a file is opened once in a run, however many links lead to it. The witness counts opens, never a clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkFiles } from './link-check.mjs';

function tempDocs(t, files) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'cm-lcache-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, rel), text, 'utf8');
  return dir;
}

test('N links to one target open it once in a run, and every link is judged', (t) => {
  const dir = tempDocs(t, { 'a.md': `# a\n\n${'[x](b.md#h) '.repeat(50)}\n`, 'd.md': '# d\n\n[y](b.md#h)\n', 'b.md': '# h\n' });
  const opened = t.mock.method(fs, 'openSync');
  const r = checkFiles(['a.md', 'd.md'].map((f) => path.join(dir, f)), { root: dir });
  assert.deepEqual([r.findings, r.links, r.read], [[], 51, 2]);
  assert.equal(opened.mock.calls.filter((c) => c.arguments[0] === path.join(dir, 'b.md')).length, 1, 'the target is opened once for 51 links in two documents');
});

test('a document of more than 5,000 links is judged to its last link', (t) => {
  const dir = tempDocs(t, { 'a.md': `# a\n\n${Array.from({ length: 5001 }, (_, i) => `[x](missing-${i}.md)`).join('\n')}\n` });
  const r = checkFiles([path.join(dir, 'a.md')], { root: dir });
  assert.equal(r.findings.length, 5001);
  assert.ok(r.findings.at(-1).message.includes('missing-5000.md'));
});
