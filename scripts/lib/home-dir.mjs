// The account's home folder when it is an absolute path, else null: an empty or relative home is no home. Twin of homeDir()
// in hooks/_shared/node-config.js; the two answer the same for the same environment. Node built-ins only.
import os from 'node:os';
import path from 'node:path';

export function homeDir() {
  try {
    const h = os.homedir();
    return path.isAbsolute(h) ? h : null;
  } catch { return null; }
}
