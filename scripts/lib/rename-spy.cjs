// r30a c158 item 4 test preload: a --require shim that makes ONE rename over a named target fail with EPERM, the way Windows refuses a
// rename over a file another process holds open. Only the first rename whose DESTINATION is CM_SPY_RENAME_TO is refused; every other
// rename runs untouched. Each refusal is logged, so a test can prove the refusal happened before it reads the result.
//   CM_SPY_RENAME_TO -- the destination path whose first rename is refused
//   CM_SPY_LOG       -- append one line per refusal: "refuse rename <destination>"
// Not shipped: scripts/lib is outside build-plugin.mjs's copy list.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const to = process.env.CM_SPY_RENAME_TO;
const log = process.env.CM_SPY_LOG;
if (to) {
  const want = path.resolve(to);
  const orig = fs.renameSync;
  let done = false;
  fs.renameSync = function (from, dest, ...rest) {
    if (!done && path.resolve(String(dest)) === want) {
      done = true;
      try { if (log) fs.appendFileSync(log, `refuse rename ${dest}\n`); } catch { /* the log is evidence, never a reason to fail the run */ }
      const err = new Error(`EPERM: operation not permitted, rename '${from}' -> '${dest}' (rename-spy)`);
      err.code = 'EPERM';
      throw err;
    }
    return orig.call(this, from, dest, ...rest);
  };
}
