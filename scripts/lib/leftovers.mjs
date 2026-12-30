// A run that replaces a file writes its new text beside it first, as `<file>.coalmine-tmp-<pid>`, and a copy it makes as
// `<file>.bak.coalmine-tmp-<pid>`. One that was stopped leaves that file behind. It is named here and never removed: whether its run
// is dead is not known for sure.
import fs from 'node:fs';
import path from 'node:path';

const OURS = /^(?:\.bak)?\.coalmine-tmp-\d+$/;
const named = new Set(); // one installer run reaches one file for several agents: each leftover is named once

// One sentence for each leftover beside one of `files`, whether the file itself is there or not.
export function leftoverNotes(files) {
  const found = new Set();
  for (const file of files) {
    const dir = path.dirname(file);
    const base = path.basename(file);
    let names;
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names.sort()) {
      const tmp = path.join(dir, name);
      if (name.startsWith(base) && OURS.test(name.slice(base.length)) && !named.has(tmp)) { named.add(tmp); found.add(tmp); }
    }
  }
  return [...found].map((tmp) => `Note: ${tmp} is from another CoalMine run, stopped or still at work. It is not your file. Delete it if no other CoalMine run is at work.`);
}
