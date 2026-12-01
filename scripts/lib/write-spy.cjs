// r30a c157 item 1 test preload (class v): a --require shim a test hands to a spawned configure run through NODE_OPTIONS. It makes ONE
// write tear: the first fs.writeFileSync whose target is CM_SPY_TARGET (a string path: the in-place write of the old code) or, with
// CM_SPY_FD=1, the first write to a file descriptor (the temp of a contained writer, whatever its name). The torn write lands HALF the
// bytes, then throws, the way a kill mid-write leaves a file. Every later write is untouched. Each tear is logged, so a test can prove
// the tear happened before it reads the result (a red that says "not torn" proves nothing).
//   CM_SPY_TARGET -- the path whose first string write is torn
//   CM_SPY_FD     -- "1": also tear the first fd write
//   CM_SPY_LOG    -- append one line per tear: "tear path <file>" or "tear fd"
// Not shipped: scripts/lib is outside build-plugin.mjs's copy list.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const target = process.env.CM_SPY_TARGET;
const log = process.env.CM_SPY_LOG;
const fdMode = process.env.CM_SPY_FD === '1';
if (target) {
  const want = path.resolve(target);
  const orig = fs.writeFileSync;
  let torn = false;
  fs.writeFileSync = function (file, data, ...rest) {
    if (torn) return orig.call(this, file, data, ...rest);
    const byPath = typeof file === 'string' && path.resolve(file) === want;
    const byFd = fdMode && typeof file === 'number';
    if (!byPath && !byFd) return orig.call(this, file, data, ...rest);
    torn = true;
    const bytes = Buffer.from(String(data), 'utf8');
    orig.call(this, file, bytes.subarray(0, Math.floor(bytes.length / 2)));
    try { if (log) fs.appendFileSync(log, byPath ? `tear path ${file}\n` : 'tear fd\n'); } catch { /* the log is the test's own evidence, never a reason to fail the run */ }
    throw new Error('write-spy: the write was torn mid-flight (test)');
  };
}
