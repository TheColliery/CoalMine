import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideUpload } from './asset-upload-mode.mjs';

test('decideUpload: nothing published yet -- clobber is safe, there is nothing to clobber (first run of the tag)', () => {
  const d = decideUpload(null, 'abc  CoalMine.zip\n');
  assert.equal(d.action, 'upload-clobber');
});

test('decideUpload: a byte-identical re-run (workflow_dispatch retry) is a no-op, not a re-upload', () => {
  const sums = 'abc  CoalMine.zip\ndef  SHA256SUMS.txt\n';
  const d = decideUpload(sums, sums);
  assert.equal(d.action, 'skip');
});

test('decideUpload: sums of this run that name nothing are never an upload and never a match', () => {
  for (const fresh of ['', '\n', ' \r\n']) for (const before of [null, fresh, 'abc  X.zip\n']) for (const release of [null, { draft: true, assets: 0, zips: 0 }]) {
    const d = decideUpload(before, fresh, release);
    assert.equal(d.action, 'fail', JSON.stringify([before, fresh, release]));
    assert.match(d.reason, /this run built is empty/);
  }
});

test('decideUpload: a DIFFERENT rebuild of a tag that already published assets fails loud -- never a silent overwrite', () => {
  const d = decideUpload('abc  CoalMine.zip\n', 'zzz  CoalMine.zip\n');
  assert.equal(d.action, 'fail');
  assert.match(d.reason, /must never change/);
});

// A CoalFace rehearsal (leg c+, run 35760645457) said a re-run always lands here because `zip -r` stores entry mtimes; now the ZIPs are
// reproducible (file times from the tag commit, a fixed file order), so `skip` is the re-run's outcome and `fail` means a different zip program or a
// changed tree. The reason says so, and still says nothing was overwritten.
test('decideUpload: the fail reason names the reproducible rebuild, what a difference means, and that nothing was overwritten', () => {
  const d = decideUpload('abc  CoalMine.zip\n', 'zzz  CoalMine.zip\n');
  assert.match(d.reason, /same runner image reproduces/);
  assert.match(d.reason, /different zip program or a changed tree/);
  assert.match(d.reason, /nothing was overwritten/);
  assert.doesNotMatch(d.reason, /never matches/);
});

test('decideUpload: order-of-lines differing but content identical is still a genuine difference at this layer -- the caller normalizes before comparing, this function does a plain equality check only', () => {
  const a = 'abc  A.zip\ndef  B.zip\n';
  const b = 'def  B.zip\nabc  A.zip\n';
  assert.equal(decideUpload(a, b).action, 'fail', 'this function is intentionally naive about ordering; a caller wanting order-independence sorts before calling it');
});

// A CodeRabbit finding on a room copy, ruled on 2026-12-01: a Release with no SHA256SUMS.txt is the ordinary first run ONLY while it is a DRAFT (the canon creates it as a draft, attaches
// everything and publishes last). A PUBLISHED Release with no sums has ZIPs nothing compared (or none at all), so a re-run never replaces them. The decision keys on the Release's state, and three rows hold it.
test('decideUpload: a DRAFT Release with no SHA256SUMS.txt is a first run -- upload-clobber, as before (the run that died before the sums, which upload last, is the same)', () => {
  assert.equal(decideUpload(null, 'abc  X.zip\n', { draft: true, assets: 2, zips: 2 }).action, 'upload-clobber');
  assert.equal(decideUpload(null, 'abc  X.zip\n', { draft: true, assets: 0, zips: 0 }).action, 'upload-clobber');
});
test('decideUpload: a PUBLISHED Release that holds a ZIP and no SHA256SUMS.txt fails -- nothing to compare, so nothing is overwritten', () => {
  const d = decideUpload(null, 'abc  X.zip\n', { draft: false, assets: 1, zips: 1 });
  assert.equal(d.action, 'fail');
  assert.match(d.reason, /published and holds ZIPs but no SHA256SUMS\.txt/);
  assert.match(d.reason, /nothing was overwritten/);
});
test('decideUpload: a PUBLISHED Release with no asset at all and no sums fails with its own reason: this version ships without ZIPs', () => {
  const d = decideUpload(null, 'abc  X.zip\n', { draft: false, assets: 0, zips: 0 });
  assert.equal(d.action, 'fail');
  assert.match(d.reason, /published without assets: this version ships without ZIPs/);
});
test('decideUpload: a PUBLISHED Release with assets that are no ZIP and no sums fails too, and a published one WITH sums is judged by them as before', () => {
  assert.equal(decideUpload(null, 'abc  X.zip\n', { draft: false, assets: 1, zips: 0 }).action, 'fail');
  assert.equal(decideUpload('abc  X.zip\n', 'abc  X.zip\n', { draft: false, assets: 2, zips: 1 }).action, 'skip');
  assert.equal(decideUpload('abc  X.zip\n', 'zzz  X.zip\n', { draft: false, assets: 2, zips: 1 }).action, 'fail');
});
test('decideUpload: no state given (an older caller) keeps the old answer for a missing sums file', () => {
  assert.equal(decideUpload(null, 'abc  X.zip\n').action, 'upload-clobber');
});
