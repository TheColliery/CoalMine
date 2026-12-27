// The link checker is the canon's (scripts/lib/link-check.mjs, adopted by blob id), and it counts no steps. This room's shapes that once made a reader of ours quadratic
// (open brackets, a heading of blanks, open tags) are therefore held here by a clock that only a true hang meets: each is read at 200,000 characters in milliseconds, and a
// quadratic reader takes minutes. node:vm ends a reader that hangs, so the test fails by its own name. Folds in link-check-heading-linear and link-check-tag-linear.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { anchors, links } from './link-check.mjs';

const N = 200000;
const HANG_MS = 30000;
const within = (ms, go) => vm.runInNewContext('go()', { go }, { timeout: ms });
const SHAPES = {
  'a heading of blanks': `# a${' '.repeat(N)}b`,
  'a heading of blanks and hashes': `# a${' #'.repeat(N / 2)}`,
  'open brackets': '['.repeat(N),
  'open brackets with a letter': '[a'.repeat(N / 2),
  'open destinations': '[a](b '.repeat(N / 6),
  'open titles': '[a](b "'.repeat(N / 7),
  'open tags': '<a'.repeat(N / 2),
  'open tags in a heading': `# ${'<a'.repeat(N / 2)}`,
  'open tags with an open value': '<a x="'.repeat(N / 6),
};
for (const [name, text] of Object.entries(SHAPES)) {
  test(`${name}: the links and the anchors of ${N} characters are read without a hang`, () => {
    assert.doesNotThrow(() => within(HANG_MS, () => { links(text); anchors(text); }));
  });
}

test('control: a reader that rescans from every heading blank is stopped by the same clock', () => {
  const quadratic = new RegExp('^(#{1,6})[ \\t]+(.+?)[ \\t]*#*[ \\t]*$', 'm');
  assert.throws(() => within(1500, () => quadratic.test(SHAPES['a heading of blanks'] + '\u2028')), { code: 'ERR_SCRIPT_EXECUTION_TIMEOUT' });
});

test('an ordinary link, an image and a link behind an unclosed bracket are still found', () => {
  assert.deepEqual(links('[ ![p](i.png) [a](b.md "t")').map((l) => l.to), ['i.png', 'b.md']);
});
