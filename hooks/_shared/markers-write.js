// R14 red: the existence-check and atomic-write half of the marker helpers, synced into the STOP hook only (the touch hook uses
// neither; an unused function there is a CodeQL js/unused-local-variable alert).
function markerExists(file) { // lstat: a link or FIFO is "present" as an entry, but readMarker will refuse it
  try { fs.lstatSync(file); return true; } catch { return false; }
}
// The cleanup runs only once THIS call's exclusive create has succeeded: a create that fails with EEXIST made nothing,
// so the name belongs to someone else (an earlier run, or a planted file) and must survive the failure.
function writeMarkerAtomic(file, text) { // wx temp in the same dir, then rename over the entry (replaces a planted link, never writes through it)
  const tmp = `${file}.${process.pid}.tmp`;
  let made = false;
  try {
    const fd = fs.openSync(tmp, 'wx', 0o600);
    made = true;
    try { fs.writeSync(fd, text); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
    return true;
  } catch {
    if (made) { try { fs.unlinkSync(tmp); } catch {} }
    return false;
  }
}
// The sweep stamp: the same exclusive create, then a rename over the marker. Same rule as writeMarkerAtomic: the stamp is
// removed only when this call's create made it, so a per-pid name another run or a planted file holds is never removed.
function claimSweepStamp(stamp, marker) {
  let made = false;
  try {
    const fd = fs.openSync(stamp, 'wx', 0o600);
    made = true;
    fs.closeSync(fd);
    fs.renameSync(stamp, marker);
    return true;
  } catch {
    if (made) { try { fs.unlinkSync(stamp); } catch {} }
    return false;
  }
}
