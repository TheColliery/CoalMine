import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectAssetsToPrune } from './release-prune.mjs';

const rel = (tag_name, published_at, opts = {}) => ({
  tag_name, published_at, prerelease: false, draft: false,
  assets: [{ id: `${tag_name}-zip`, name: 'CoalMine.zip' }, { id: `${tag_name}-sums`, name: 'SHA256SUMS.txt' }],
  ...opts,
});

test('selectAssetsToPrune: keeps the newest stable + one previous (N=2), prunes ZIP + SHA256SUMS on everything older', () => {
  const releases = [
    rel('v3.20.0', '2026-09-21T00:00:00Z'),
    rel('v3.19.0', '2026-09-19T00:00:00Z'),
    rel('v3.18.3', '2026-09-10T00:00:00Z'),
    rel('v3.18.2', '2026-09-01T00:00:00Z'),
  ];
  const { keptReleases, assetsToDelete } = selectAssetsToPrune(releases, 2);
  assert.deepEqual(keptReleases, ['v3.20.0', 'v3.19.0']);
  assert.deepEqual(assetsToDelete.map((a) => a.tag_name).sort(), ['v3.18.2', 'v3.18.2', 'v3.18.3', 'v3.18.3']);
  assert.ok(assetsToDelete.every((a) => a.name === 'CoalMine.zip' || a.name === 'SHA256SUMS.txt'));
});

test('selectAssetsToPrune: input order does not matter -- sorted by version, not array position', () => {
  const releases = [
    rel('v1.0.0', '2026-01-01T00:00:00Z'),
    rel('v3.0.0', '2026-09-01T00:00:00Z'),
    rel('v2.0.0', '2026-06-01T00:00:00Z'),
  ];
  const { keptReleases } = selectAssetsToPrune(releases, 2);
  assert.deepEqual(keptReleases, ['v3.0.0', 'v2.0.0']);
});

// CoalWash PR #18 thread 4167848017: a Release back-filled for an OLDER tag is published after the newer ones (RELEASE-PATTERN.md, "Back-filling a
// missed Release"), so a publish-date order kept it and pruned the real newest. The order is the version's.
test('selectAssetsToPrune: a back-filled older Release published last is still older -- the two highest versions are kept and its ZIPs are pruned', () => {
  const releases = [
    rel('v3.0.0', '2026-09-01T00:00:00Z'),
    rel('v1.0.0', '2026-10-15T00:00:00Z'), // back-filled yesterday
    rel('v2.0.0', '2026-06-01T00:00:00Z'),
    rel('v2.0.10', '2026-07-01T00:00:00Z'), // numeric, not lexical: 2.0.10 > 2.0.9 and > 2.0.0
  ];
  const { keptReleases, assetsToDelete } = selectAssetsToPrune(releases, 2);
  assert.deepEqual(keptReleases, ['v3.0.0', 'v2.0.10']);
  assert.deepEqual(assetsToDelete.map((a) => a.tag_name).sort(), ['v1.0.0', 'v1.0.0', 'v2.0.0', 'v2.0.0']);
  const mixed = [rel('legacy-build', '2026-12-01T00:00:00Z'), rel('v1.0.0', '2026-01-01T00:00:00Z'), rel('v0.9.0', '2025-12-01T00:00:00Z')];
  assert.deepEqual(selectAssetsToPrune(mixed, 2).keptReleases, ['v1.0.0', 'v0.9.0'], 'a tag that is not vX.Y.Z ranks below every SemVer tag, whatever its date');
});

test('selectAssetsToPrune: pre-release and draft releases are never counted as "stable" and never pruned', () => {
  const releases = [
    rel('v1.0.0-beta.1', '2026-01-01T00:00:00Z', { prerelease: true }),
    rel('v1.0.0', '2026-01-05T00:00:00Z'),
    rel('v0.9.0', '2025-12-01T00:00:00Z', { draft: true }),
  ];
  const { keptReleases, assetsToDelete } = selectAssetsToPrune(releases, 2);
  assert.deepEqual(keptReleases, ['v1.0.0']);
  assert.deepEqual(assetsToDelete, [], 'only one real stable release exists -- nothing older to prune, and the beta/draft rows must not be treated as prunable stock');
});

test('selectAssetsToPrune: an asset that is neither a .zip nor SHA256SUMS.txt is left alone even on an older stable release', () => {
  const releases = [
    rel('v2.0.0', '2026-02-01T00:00:00Z'),
    rel('v1.0.0', '2026-01-01T00:00:00Z'),
    { tag_name: 'v0.9.0', published_at: '2025-12-01T00:00:00Z', prerelease: false, draft: false, assets: [{ id: 'x', name: 'MIGRATION.md' }] },
  ];
  const { assetsToDelete } = selectAssetsToPrune(releases, 2);
  assert.deepEqual(assetsToDelete, [], 'MIGRATION.md is not a prunable name');
});

test('selectAssetsToPrune: fewer stable releases than `keep` -- keeps them all, prunes nothing', () => {
  const releases = [rel('v1.0.0', '2026-01-01T00:00:00Z')];
  const { keptReleases, assetsToDelete } = selectAssetsToPrune(releases, 2);
  assert.deepEqual(keptReleases, ['v1.0.0']);
  assert.deepEqual(assetsToDelete, []);
});

test('selectAssetsToPrune: an older stable release with no assets at all produces no delete entries (not a crash)', () => {
  const releases = [
    rel('v2.0.0', '2026-02-01T00:00:00Z'),
    rel('v1.0.0', '2026-01-01T00:00:00Z'),
    { tag_name: 'v0.9.0', published_at: '2025-12-01T00:00:00Z', prerelease: false, draft: false, assets: [] },
  ];
  const { assetsToDelete } = selectAssetsToPrune(releases, 2);
  assert.deepEqual(assetsToDelete, []);
});

test('selectAssetsToPrune: a time that names no zone is read as UTC, so the order is one on every machine; one that cannot be read ends the run', () => {
  const zone = process.env.TZ;
  try {
    for (const TZ of ['UTC', 'Asia/Bangkok', 'America/New_York']) {
      process.env.TZ = TZ;
      for (const bare of ['2026-12-26T12:00:00', '2026-12-26 12:00:00', '2026-12-26T12:00:00.5']) {
        const order = (...names) => selectAssetsToPrune(names.map(([n, at]) => rel(n, at)), 3).keptReleases;
        assert.deepEqual(order(['before', '2026-12-26T11:59:00Z'], ['bare', bare], ['after', '2026-12-26T19:01:00+07:00']), ['after', 'bare', 'before'], `${TZ} ${bare}`);
      }
    }
  } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
  for (const at of [undefined, null, '', 'soon']) assert.throws(() => selectAssetsToPrune([rel('a', '2026-12-26T12:00:00Z'), rel('b', at)]), /"b" has no time that can be read .* nothing is pruned/, String(at));
  // also where the versions alone would settle the order
  for (const tag of ['legacy', 'v1.0.0', 'py-v1.0.0']) assert.throws(() => selectAssetsToPrune([rel('v3.0.0', '2026-12-26T12:00:00Z'), rel('v2.0.0', '2026-12-25T12:00:00Z'), rel(tag)]), /has no time that can be read/, tag);
});

test('selectAssetsToPrune: a multi-package repository keeps two releases of each package, ranked by version, and two of the bare line', () => {
  const day = (d) => `2026-12-${d}T00:00:00Z`;
  const { keptReleases, assetsToDelete } = selectAssetsToPrune([
    rel('js-v0.0.9', day('20')), rel('js-v0.0.10', day('10')), rel('js-v0.0.8', day('21')),
    rel('py-v0.0.1', day('01')), rel('v2.0.0', day('02')), rel('v1.0.0', day('03')), rel('v0.9.0', day('04')), rel('legacy', day('30')),
  ]);
  assert.deepEqual(keptReleases, ['js-v0.0.10', 'js-v0.0.9', 'py-v0.0.1', 'v2.0.0', 'v1.0.0']);
  assert.deepEqual([...new Set(assetsToDelete.map((a) => a.tag_name))], ['js-v0.0.8', 'v0.9.0', 'legacy']);
});
