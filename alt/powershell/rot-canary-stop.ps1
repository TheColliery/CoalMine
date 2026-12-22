#Requires -Version 5.1
# Code-Health Tier 2 (Stop)
# At a natural stop, if code was edited this session, nudge the agent to run /rot-canary QUICK
# on the touched files. Loop-guarded (stop_hook_active), one-shot per edit-batch, kill-switchable.
# NAMED DIVERGENCE from the Node twin (deliberate, not a port gap): this fallback covers the
# code-rot SCAN only - it has neither the quiet memory-drift advisory (v3.12.0/v3.12.3, which
# rides a Stop JSON channel this English-only text nudge does not emit), the os.tmpdir()
# scratch-space exclude (v3.12.2), nor the scanExcludePaths lab-tooling scan-scope exclude
# (2026-07-30). A Node-less box gets the scan; the rest stays Node-only.
$ErrorActionPreference = 'SilentlyContinue'

function Get-RcMode {
  # ~/.claude/.rot-canary-mode = auto|manual|off (absent = auto). .rot-canary-off = off (back-compat).
  $gh = Get-HomeDir
  if (-not $gh) { return 'auto' }
  $dir = Join-Path $gh '.claude'
  if (Test-Path (Join-Path $dir '.rot-canary-off')) { return 'off' }
  $f = Join-Path $dir '.rot-canary-mode'
  if ((Test-Path $f) -and (Test-CoalmineSafeFile $f $null 1048576)) { $v = ([System.IO.File]::ReadAllText($f)).Trim().ToLower(); if ('auto','manual','off' -contains $v) { return $v } }
  return 'auto'
}

# <coalmine-shared: ps-config> - synced from hooks/_shared/ps-config.ps1 by build-plugin; edit the partial, not this block
function Get-PhysicalPath {
  # The real path of a folder, the twin of physical() in scripts/lib/project-root.js: 8.3 names are expanded and links
  # are followed part by part. Any failure gives the full path as written, as the Node side does.
  param([string]$Path)
  $full = [System.IO.Path]::GetFullPath($Path)
  try {
    $sep = [char[]]@([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar)
    $cur = [System.IO.Path]::GetPathRoot($full)
    $todo = New-Object 'System.Collections.Generic.List[string]'
    $todo.AddRange([string[]]$full.Substring($cur.Length).Split($sep, [System.StringSplitOptions]::RemoveEmptyEntries))
    $hops = 0
    while ($todo.Count -gt 0) {
      $item = Get-Item -LiteralPath (Join-Path $cur $todo[0]) -Force -ErrorAction Stop
      $todo.RemoveAt(0)
      $target = if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { @($item.Target)[0] } else { $null }
      if (-not $target) { $cur = $item.FullName; continue }
      if (++$hops -gt 40) { return $full }
      if (-not [System.IO.Path]::IsPathRooted($target)) { $target = Join-Path $cur $target }
      $target = [System.IO.Path]::GetFullPath($target)
      $cur = [System.IO.Path]::GetPathRoot($target)
      $todo.InsertRange(0, [string[]]$target.Substring($cur.Length).Split($sep, [System.StringSplitOptions]::RemoveEmptyEntries))
    }
    return $cur
  } catch { return $full }
}

function Test-InsideFolder {
  # Is $Dir the folder $Root or below it? A separator-safe compare, so C:\ab is not inside C:\a.
  param([string]$Dir, [string]$Root, [switch]$AllowTop)
  if (-not $AllowTop -and [string]::IsNullOrEmpty([System.IO.Path]::GetDirectoryName($Root))) { return $false } # a folder at the top of a disk counts as no home, as isInside in scripts/lib/project-root.js
  if ($Dir -ieq $Root) { return $true }
  return $Dir.StartsWith($Root.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)
}

function Test-RootMarker {
  # The Node twin is hasRootMarker in hooks/_shared/node-config.js; asked inside the home folder only.
  param([string]$Dir)
  foreach ($m in @('.git', '.claude/coal/coalmine.json', '.agents/coal/coalmine.json', '.gemini/coal/coalmine.json', '.coalmine.json')) {
    if (Test-Path -LiteralPath (Join-Path $Dir $m)) { return $true }
  }
  $nested = Join-Path $Dir '.claude/.coalmine.json'
  if (-not (Test-Path -LiteralPath $nested)) { return $false }
  $real = Get-PhysicalPath $nested
  foreach ($h in @((Get-HomeDir), [Environment]::GetFolderPath('UserProfile'))) {
    if ($h -and $real -ieq (Get-PhysicalPath (Join-Path $h '.claude/.coalmine.json'))) { return $false } # the global file
  }
  return $true
}

# The account's home folder when it is an absolute path, else nothing: an empty or relative USERPROFILE is no home. With no
# USERPROFILE at all the account's own folder is asked, as Node does. Twin of homeDir() in hooks/_shared/node-config.js.
function Get-HomeDir {
  $h = $env:USERPROFILE
  if ($null -eq $h) { $h = [Environment]::GetFolderPath('UserProfile') }
  if ($h -match '^(?:[A-Za-z]:)?[\\/]') { return $h } # what path.isAbsolute accepts: a drive path, a UNC path, a path from the top
  return $null
}

function Find-GitRoot {
  # The same answer as the Node hooks for the same start. Inside the home folder the markers count and the walk stops at
  # home. Outside it only a .git counts, above the start folder only when its owner can be read as the user's; this script
  # reads no owner, as Node reads none on Windows, so there the start folder is the project folder.
  $start = (Get-Location).ProviderPath
  $homeDir = Get-HomeDir
  if (-not $homeDir) { return $start }
  $homeDir = Get-PhysicalPath $homeDir
  $dir = Get-PhysicalPath $start
  if (-not (Test-InsideFolder $dir $homeDir)) {
    $opened = $env:CLAUDE_PROJECT_DIR
    if ($opened -and [System.IO.Path]::IsPathRooted($opened) -and (Test-InsideFolder $dir (Get-PhysicalPath $opened) -AllowTop)) { return $opened }
    return $start
  }
  while ($true) {
    if (Test-RootMarker $dir) { return $dir }
    if ($dir -ieq $homeDir) { return $start }
    $parent = Split-Path $dir -Parent
    if (-not $parent -or $parent -eq $dir) { return $start }
    $dir = $parent
  }
}

function Remove-JsoncComments {
  # Port of Node stripJsonc: strips // and /* */ comments OUTSIDE strings only.
  # The regex alternation matches either a quoted string (consuming \" or any non-quote/non-backslash
  # char, so a value ending in \\ terminates the string correctly instead of leaking escape state)
  # or a // line comment, or a /* */ block comment - comments outside strings become empty string.
  param([string]$Text)
  $result = [System.Text.StringBuilder]::new($Text.Length)
  $i = 0
  $len = $Text.Length
  while ($i -lt $len) {
    $c = $Text[$i]
    if ($c -eq '"') {
      # consume string literal, preserving content
      $null = $result.Append($c); $i++
      while ($i -lt $len) {
        $sc = $Text[$i]
        $null = $result.Append($sc); $i++
        if ($sc -eq '\' -and $i -lt $len) { $null = $result.Append($Text[$i]); $i++ }  # escaped char
        elseif ($sc -eq '"') { break }
      }
    } elseif ($c -eq '/' -and ($i + 1) -lt $len -and $Text[$i + 1] -eq '/') {
      # // line comment - skip to end of line
      while ($i -lt $len -and $Text[$i] -ne "`n") { $i++ }
    } elseif ($c -eq '/' -and ($i + 1) -lt $len -and $Text[$i + 1] -eq '*') {
      # /* */ block comment - skip to */
      $i += 2
      while ($i -lt $len -and -not ($Text[$i] -eq '*' -and ($i + 1) -lt $len -and $Text[$i + 1] -eq '/')) { $i++ }
      if ($i -lt $len) { $i += 2 }
    } else {
      $null = $result.Append($c); $i++
    }
  }
  return $result.ToString()
}

# CWK-137 -- the PS port of the Node bounded reader (hooks/_shared/node-config.js).
# NAMED DIVERGENCE, stricter than Node: Node lets a link through when its realpath
# stays inside the project; PS 5.1 has no realpath.native, so EVERY reparse point
# (symlink or junction) on the file or on any directory between it and $Root is
# refused. The size bound is the same 1 MiB (MAX_CONFIG_BYTES) / caller-chosen cap.
# FIFOs and devices are not plantable on the Windows volumes this fallback serves.
function Test-CoalmineSafeFile {
  param([string]$Path, [string]$Root, [long]$MaxBytes)
  try {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    if ($item.PSIsContainer) { return $false }
    if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { return $false }
    if ($item.Length -gt $MaxBytes) { return $false }
    if ($Root) {
      $rootFull = [System.IO.Path]::GetFullPath($Root).TrimEnd('\', '/')
      $dir = Split-Path ([System.IO.Path]::GetFullPath($Path)) -Parent
      while ($dir -and $dir.Length -gt $rootFull.Length) {
        $d = Get-Item -LiteralPath $dir -Force -ErrorAction Stop
        if ($d.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { return $false }
        $dir = Split-Path $dir -Parent
      }
    }
    return $true
  } catch { return $false }
}

function Read-CoalmineConfigFile {
  param([string]$Path, [string]$Root)
  if (-not (Test-Path $Path)) { return $null }
  if (-not (Test-CoalmineSafeFile $Path $Root 1048576)) { return $null }
  try {
    $rawJson = [System.IO.File]::ReadAllText($Path)
    $cleanJson = Remove-JsoncComments $rawJson
    $parsed = $cleanJson | ConvertFrom-Json
    if ($parsed -is [PSCustomObject]) { return $parsed }
    return $null
  } catch {
    return $null
  }
}

function Get-CanonicalGlobal {
  # Node parity: canonGlobal in hooks/_shared/node-config.js. The user's own GLOBAL
  # config, canonicalized once right after it is read: a value in any letter case becomes the
  # known member, a typo becomes `unknown` (a mistyped off switch never reads as consent), and
  # null is removed. Each NAME (key and legacy) is folded in place, never merged into one.
  param($Cfg, $SaferEnum)
  if ($null -eq $Cfg) { return $null }
  $out = [ordered]@{}
  foreach ($prop in $Cfg.PSObject.Properties) { $out[$prop.Name] = $prop.Value }
  foreach ($key in $SaferEnum.Keys) {
    $spec = $SaferEnum[$key]
    foreach ($name in @($key, $spec.legacy)) {
      if (-not $name -or -not $out.Contains($name)) { continue }
      $v = $out[$name]
      if ($null -eq $v) { $out.Remove($name); continue }
      $hit = -1
      if ($spec.order[0] -is [bool]) {
        $t = ([string]$v).ToLower()
        if ($t -eq 'true') { $hit = [array]::IndexOf($spec.order, $true) }
        elseif ($t -eq 'false') { $hit = [array]::IndexOf($spec.order, $false) }
      } elseif ($v -is [string]) {
        $hit = [array]::IndexOf($spec.order, $v.ToLower())
      }
      $out[$name] = if ($hit -eq -1) { $spec.unknown } else { $spec.order[$hit] }
    }
  }
  return [PSCustomObject]$out
}

function Resolve-Aliased {
  # Effective scalar value for $Key, preferring the new name -- matches every read
  # site's own `if ($null -ne $cfg.X) {...} else {$cfg.legacyX}` chain. Needed
  # because clamping the canonical and legacy names as two INDEPENDENT keys is not
  # enough: a project setting the CANONICAL key unconditionally wins at the read
  # site over whatever a global config set under the LEGACY name, bypassing a
  # per-key clamp that never looks at the other layer's other name (board #113).
  param($Obj, [string]$Key, [string]$LegacyKey)
  if ($null -eq $Obj) { return $null }
  if ($null -ne $Obj.$Key) { return $Obj.$Key }
  if ($LegacyKey) { return $Obj.$LegacyKey }
  return $null
}
function Test-HasKey {
  # True when $Obj carries the property under either name, whatever its value (a JSON null included).
  param($Obj, [string]$Key, [string]$LegacyKey)
  if ($null -eq $Obj) { return $false }
  if ($Obj.PSObject.Properties[$Key]) { return $true }
  if ($LegacyKey -and $Obj.PSObject.Properties[$LegacyKey]) { return $true }
  return $false
}
function Restore-GlobalKey {
  # The project's value for $Key (and its legacy alias) is unusable: put back what the GLOBAL layer said
  # under each name, or remove the name so every read site falls to its own default.
  param($Merged, $GlobalCfg, [string]$Key, [string]$LegacyKey)
  foreach ($name in @($Key, $LegacyKey)) {
    if (-not $name) { continue }
    $gp = if ($null -ne $GlobalCfg) { $GlobalCfg.PSObject.Properties[$name] } else { $null }
    if ($gp -and $null -ne $gp.Value) { $Merged[$name] = $gp.Value } else { $Merged.Remove($name) }
  }
}
function Resolve-AliasedArray {
  # Same preference as Resolve-Aliased, array-shaped. @()-wraps the result: a
  # single-element JSON array survives ConvertFrom-Json as an array, but an
  # if-expression assignment (as used here) enumerates a one-element Object[]
  # into a scalar String -- the same trap the stop/touch hooks already guard
  # against at their own $disabledArr = @($disabled) call.
  # THE LEADING COMMA IS LOAD-BEARING, not style: `return @(...)` on an EMPTY
  # array collapses to $null at the CALLER once it crosses the function's
  # pipeline-output boundary (measured live: an empty-array return read back as
  # $null, silently skipping the union computation below and leaking a project
  # disabledCanaries:[] straight through as an unclamped escalation -- caught
  # before this shipped, board #113). `,@(...)` wraps the array as ONE pipeline
  # object so PowerShell's own unwrap-by-one-level rule hands the caller back
  # the original array, empty or not, instead of nothing at all.
  param($Obj, [string]$Key, [string]$LegacyKey)
  if ($null -eq $Obj) { return $null }
  if ($null -ne $Obj.$Key) { return ,@($Obj.$Key) }
  if ($LegacyKey -and $null -ne $Obj.$LegacyKey) { return ,@($Obj.$LegacyKey) }
  return $null
}

# A finite JSON number. Booleans and strings are not numbers here, because PowerShell
# would coerce them and let a junk value through the clamp below.
function Test-FiniteNumber {
  param($Value)
  if ($Value -is [bool]) { return $false }
  if (-not ($Value -is [int] -or $Value -is [long] -or $Value -is [double] -or $Value -is [decimal])) { return $false }
  $d = [double]$Value
  return -not ([double]::IsNaN($d) -or [double]::IsInfinity($d))
}

function Load-CoalmineConfig {
  # Two-level (Node twin parity): global ~/.claude/.coalmine.json overlaid per key
  # by the project <gitroot>/.coalmine.json (project wins). __proto__/constructor/
  # prototype keys dropped at merge for parity with the Node guard.
  # SAFER-VALUE-WINS GUARD (corrected 2026-07-09 - the old blanket "no guard
  # needed" verdict was HALF-WRONG): `updateMode` IS read by a hook (the Node
  # conductor) and drives a real consent escalation (an 'auto' check spends
  # tokens + networks unsolicited) - an untrusted project config must not flip
  # an explicit global 'off' up to 'auto'. Guarded below (Node-PS parity),
  # mirroring CoalWash's mergeSafety. `autoFixMode` joined at 16f (CWK2-044 row 17,
  # Node parity): the AGENT still reads it itself, so the merge clamps what the hooks
  # compute and the skill text applies the same rule to the agent's own read (a
  # mitigation, never "closed"). A project value may only LOWER it.
  # TWO DEFECTS CLOSED (board #112, 2026-08-13, Node-PS parity with `47b25bc`):
  # (1) `if (-not $globalCfg) { return $projectCfg }` returned the RAW project
  # config with ZERO merge/clamp applied - worse than the Node original, since
  # not even the shallow-merge loop ran. Both early returns removed; the merge
  # now always runs, and an absent global reads as the SAFER_ENUM key's schema
  # default, never "return project raw" or "anything goes". (2) `[array]::IndexOf`
  # on .NET strings is ordinal (case-sensitive) - the same case-fold hole as the
  # Node CW-H5 shape, letting a project 'AUTO' miss the lookup and ride the
  # earlier shallow-merge unclamped. Both sides are now lowercased before the
  # lookup.
  # THREE MORE KEYS CLOSED (board #113, 2026-08-13, corrected in the same unit's
  # findings-back after INSPECT) - `enableConductor`/`rotCanaryMode`/`disabledCanaries`
  # join the same clamp mechanism, PLUS their legacy aliases `conductor`/`mode`/`disable`
  # (found auditing the read sites: a project setting the CANONICAL key unconditionally
  # shadows a global set under the LEGACY name, bypassing a clamp that never looks at
  # the other name -- Resolve-Aliased/Resolve-AliasedArray close it by resolving each
  # LAYER's effective value through the same new-preferred-over-legacy chain BEFORE the
  # clamp compares them; the clamped result is mirrored into BOTH the canonical and
  # legacy field names, so a same-key-both-legacy scenario -- global conductor:false,
  # project conductor:true, neither ever touching the canonical name -- is still caught).
  # `enableConductor` was FIRST judged out of scope ("no PS hook reads it, a clamp
  # defends nothing") and left off $saferEnum entirely -- WRONG, caught by this unit's
  # own new tests failing: this file's own updateMode precedent (directly above, M1)
  # already clamps a key with NO PS consumer "because the merge function itself must
  # stay Node<->PS parity" -- the same reasoning applies to enableConductor and was
  # inconsistently skipped for it alone. `enableConductor`'s order is `@($false, $true)`
  # (a boolean pair, not a string enum) -- compared via a direct index lookup, never
  # `.ToLower()` (booleans aren't strings; `([string]$false).ToLower()` produces
  # `'false'`, which cannot match an $order array of real booleans via [array]::IndexOf
  # -- the exact bug the Node side's `fold()` non-string-passthrough exists to avoid,
  # reproduced here as a live measured failure before being fixed, not a hypothetical).
  # TWO NODE-SIDE FIXES DELIBERATELY *NOT* PORTED, VERIFIED not assumed: PowerShell's
  # `-contains`/`-eq` are CASE-INSENSITIVE by default (confirmed live: 'ROT-CANARY'
  # -contains-matches 'rot-canary', 'OFF' -eq-matches 'off') -- unlike Node's
  # `.includes()`/`===`, so (a) disabledCanaries array entries need no case-fold here
  # (the read sites' own `-contains` already folds), and (b) the clamp's WINNING
  # value is stored as-is (not canonicalized to $order[i]) -- the K1 storage-trap
  # fix Node needed (a raw-cased winner reaching a strict === consumer) protects
  # against nothing reachable on this platform's own case-insensitive operators.
  # The enum table lives here, above the global read, because Get-CanonicalGlobal needs it.
  $saferEnum = @{
    updateMode = @{ order = @('off', 'remind', 'ask', 'auto'); default = 'ask'; unknown = 'off' } # index 0 = safest; default = config-schema.mjs's declared factory default
    rotCanaryMode = @{ order = @('off', 'manual', 'auto'); default = 'auto'; legacy = 'mode'; unknown = 'off' }
    enableConductor = @{ order = @($false, $true); default = $true; legacy = 'conductor'; unknown = $false } # boolean pair -- compared directly below, never .ToLower()'d
    autoFixMode = @{ order = @('off', 'interactive', 'safe'); default = 'interactive'; unknown = 'interactive' } # `safe` is the loudest: index 0 = off (16f row 17, Node parity)
  }
  $globalCfg = $null
  $gh = Get-HomeDir
  if ($gh) { $globalCfg = Get-CanonicalGlobal (Read-CoalmineConfigFile (Join-Path (Join-Path $gh '.claude') '.coalmine.json')) $saferEnum }
  $projRoot = Find-GitRoot
  $projectCfg = Read-CoalmineConfigFile (Join-Path $projRoot '.coalmine.json') $projRoot
  if (-not $globalCfg -and -not $projectCfg) { return $null }
  $merged = [ordered]@{}
  foreach ($src in @($globalCfg, $projectCfg)) {
    if (-not $src) { continue }
    foreach ($prop in $src.PSObject.Properties) {
      if ($prop.Name -in @('__proto__', 'constructor', 'prototype')) { continue }
      $merged[$prop.Name] = $prop.Value
    }
  }
  # Constrain whenever the PROJECT sets the key (via either name) - an absent
  # global is its schema default, never "no preference to defend" (board #112).
  # Case-fold both sides before the ordered lookup so a differently-cased project
  # value cannot dodge the CLAMP DECISION (irrelevant to the STORED result on
  # this platform - see the header note above).

  foreach ($key in $saferEnum.Keys) {
    $spec = $saferEnum[$key]
    $projectVal = Resolve-Aliased $projectCfg $key $spec.legacy
    if ($null -eq $projectVal) {
      # A JSON null is a PRESENT value that overwrote the global in the shallow merge above (R13 / CWK-158
      # item 1): drop it. A key the project never mentions is genuinely "no opinion".
      if (Test-HasKey $projectCfg $key $spec.legacy) { Restore-GlobalKey $merged $globalCfg $key $spec.legacy }
      continue
    }
    $globalVal = Resolve-Aliased $globalCfg $key $spec.legacy
    $globalValue = if ($null -ne $globalVal) { $globalVal } else { $spec.default }
    $order = $spec.order
    $isBoolOrder = $order[0] -is [bool]
    $gi = if ($isBoolOrder) { [array]::IndexOf($order, [bool]$globalValue) } else { [array]::IndexOf($order, ([string]$globalValue).ToLower()) }
    $pi = if ($isBoolOrder) { [array]::IndexOf($order, [bool]$projectVal) } else { [array]::IndexOf($order, ([string]$projectVal).ToLower()) }
    if ($isBoolOrder -and $projectVal -isnot [bool]) { $pi = -1 } # a string/number is not a boolean: never coerced into one
    if ($isBoolOrder -and $null -ne $globalVal -and $globalVal -isnot [bool]) { $gi = [array]::IndexOf($order, [bool]$spec.default) }
    if ($gi -eq -1) { $gi = [array]::IndexOf($order, $spec.default) } # an unknown GLOBAL value reads as the schema default
    if ($pi -eq -1) {
      # R13 / CWK-158 item 1 + CWK-141 (1): an unknown or ill-typed PROJECT value is DROPPED -- the global
      # (or the schema default) decides. It used to `continue` and leave the raw junk in the merge.
      Restore-GlobalKey $merged $globalCfg $key $spec.legacy
      continue
    }
    $result = if ($pi -le $gi) { $projectVal } else { $globalValue } # project may not be LOUDER than the (explicit-or-default) global
    $merged[$key] = $result
    if ($spec.legacy) { $merged[$spec.legacy] = $result } # a same-key-both-legacy scenario needs the legacy field itself clamped too, not just the canonical mirror
  }
  # Same effective-value resolution as $saferEnum above (via either the new or
  # legacy key name), but the safer direction for an array is UNION (dedup), not
  # "pick one side" - either side may add. disabledCanaries: more entries = more
  # disabled = quieter, the same QUIETEN-only direction hooks-safety.md section 9 already
  # requires of scanExcludePaths on the Node side (scanExcludePaths itself has no
  # PS consumer -- not ported).
  # autoScanFileCap / autoScanFileCapSlice clamp BY DIRECTION (Node twin: loadCfg). A
  # project value may LOWER a cap or slice, never raise it above the global value, or above the schema
  # default (10 and 5) when no valid global number is set. A non-numeric project value is dropped.
  $capDefaults = @{ autoScanFileCap = 10; autoScanFileCapSlice = 5 }
  foreach ($key in $capDefaults.Keys) {
    $pp = if ($projectCfg) { $projectCfg.PSObject.Properties[$key] } else { $null }
    if (-not $pp) { continue }
    if (-not (Test-FiniteNumber $pp.Value)) { Restore-GlobalKey $merged $globalCfg $key $null; continue }
    $gp = if ($globalCfg) { $globalCfg.PSObject.Properties[$key] } else { $null }
    $ceiling = if ($gp -and (Test-FiniteNumber $gp.Value)) { [Math]::Max(1, [int][Math]::Floor([double]$gp.Value)) } else { $capDefaults[$key] }
    $merged[$key] = [Math]::Min([Math]::Max(1, [int][Math]::Floor([double]$pp.Value)), $ceiling)
  }
  $unionArrayKeys = @{ disabledCanaries = @{ default = @(); legacy = 'disable' } }
  foreach ($key in $unionArrayKeys.Keys) {
    $spec = $unionArrayKeys[$key]
    $projectArr = Resolve-AliasedArray $projectCfg $key $spec.legacy
    if ($null -eq $projectArr) {
      if (Test-HasKey $projectCfg $key $spec.legacy) { Restore-GlobalKey $merged $globalCfg $key $spec.legacy } # a present null (R13 / CWK-158 item 1)
      continue # otherwise the project expressed no opinion via either name
    }
    $globalArrRaw = Resolve-AliasedArray $globalCfg $key $spec.legacy
    $globalArr = if ($null -ne $globalArrRaw) { $globalArrRaw } else { $spec.default } # absent global = its schema default ([]), never "nothing to union"
    $merged[$key] = @(@($globalArr) + @($projectArr) | Select-Object -Unique)
  }
  return [PSCustomObject]$merged
}

function Test-ValidSessionId {
  # Phoenix #10 (sandbox): allowlist session_id - a traversal-shaped sid (e.g. ..\..\x)
  # must not escape $env:TEMP via Join-Path. Non-conforming -> fail-silent (Phoenix #4).
  param([string]$Sid)
  return ($Sid -and $Sid -match '^[A-Za-z0-9_-]+$')
}
# </coalmine-shared: ps-config>

# 3.26.2 (c69, hooks-safety.md section 9, removal edge): the sweep age comes from the GLOBAL config, and a project file may only RAISE it.
# Node twin: getTempSweepStaleDays in hooks/rot-canary-stop.js. Floor 1; a non-number (string, bool, null) is ignored; factory 7.
function Get-TempSweepDays {
  param($Cfg)
  if ($null -eq $Cfg) { return $null }
  $v = $Cfg.tempSweepStaleDays
  if ($v -is [int] -or $v -is [long] -or $v -is [double]) { return [Math]::Max(1, [int][Math]::Floor([double]$v)) }
  return $null
}
function Get-TempSweepStaleDays {
  $base = 7
  $g = $null
  $gh = Get-HomeDir
  if ($gh) { $g = Get-TempSweepDays (Read-CoalmineConfigFile (Join-Path (Join-Path $gh '.claude') '.coalmine.json')) }
  if ($null -ne $g) { $base = $g }
  $projRoot = Find-GitRoot
  $p = Get-TempSweepDays (Read-CoalmineConfigFile (Join-Path $projRoot '.coalmine.json') $projRoot)
  if ($null -ne $p -and $p -gt $base) { return $p }
  return $base
}

try {
  $cfg = Load-CoalmineConfig
  $staleDays = Get-TempSweepStaleDays
  if ($cfg) {
    $disabled = if ($null -ne $cfg.disabledCanaries) { $cfg.disabledCanaries } else { $cfg.disable } # legacy key honored
    # Node parity: force to an array. ConvertFrom-Json PRESERVES a single-element array,
    # but the if-expression assignment above enumerates a single-element Object[] into a
    # scalar String - so an old `-is [array]` guard dropped {"disabledCanaries":["rot-canary"]}
    # to @() and the kill-switch silently no-op'd. @($disabled) re-wraps a scalar (and $null) safely.
    $disabledArr = @($disabled)
    if ($disabledArr -contains 'rot-canary' -or $disabledArr -contains 'all') { exit 0 }
    $rcCfgMode = if ($null -ne $cfg.rotCanaryMode) { $cfg.rotCanaryMode } else { $cfg.mode } # legacy key honored
    if ($rcCfgMode -eq 'off' -or $rcCfgMode -eq 'manual') { exit 0 }
  }
  if ((Get-RcMode) -ne 'auto') { exit 0 }

  # Phoenix #1 (zero garbage) + #8 (deterministic): sweep stale rot-canary temp files
  # (legacy rotcanary-* prefix too), throttled to once per 24h by a marker file's
  # timestamp - no randomness. The 0-byte marker is the machine-level gate itself.
  # NAMED DIVERGENCE from the Node twin (CWK-031/U8, 2026-08-31): hooks/rot-canary-stop.js
  # moved this marker into a private os.tmpdir()/coalmine/ subdir (mode 0o700 + an lstat
  # dir-symlink guard) and re-stamps it via per-pid-temp + rename instead of a plain write.
  # NOT ported, deliberately - the threat it closes does not exist on this script's only
  # platform, and the hardening would be pure cost:
  #   1. That defect is a SHARED-/tmp one. Windows $env:TEMP is PER-USER
  #      (C:\Users\<name>\AppData\Local\Temp, ACL'd to that user), so another unprivileged
  #      local user cannot pre-plant anything at this fixed name. Unix /tmp is the shared
  #      root that makes the Node path exploitable; this script never runs there.
  #   2. This is the NO-NODE Windows fallback (see README) - it is not the Linux/macOS
  #      path by construction, so the exploitable variant is unreachable here.
  #   3. Creating a symlink on Windows needs SeCreateSymbolicLinkPrivilege (admin, or
  #      Developer Mode); 0o700 has no meaning on NTFS ACLs either.
  # Residual, stated rather than implied: a SAME-USER process could still plant a link
  # here - but a same-user process can already write this user's files directly, so it
  # crosses no privilege boundary and gains nothing. Re-open this if the PS fallback is
  # ever made to run on a Unix shell.
  #
  # SAME DIVERGENCE, SECOND HALF (CWK-043, 2026-08-31): the Node twins now pass an explicit
  # `mode: 0o600` on every os.tmpdir() write (CodeQL js/insecure-temporary-file #66/#67 -
  # its sink is a temp write with no mode). NOT portable here and not needed here, for two
  # independent reasons: [System.IO.File]::WriteAllText has no mode/permission parameter at
  # all, and a POSIX mode is not the access model on NTFS (ACLs are) - so there is nothing
  # to pass and nothing it would mean. The threat it hardens against is also absent for the
  # reasons above: $env:TEMP is per-user and ACL'd, so this file is already scoped to this
  # user by the directory it sits in. Applies to BOTH WriteAllText calls in this script
  # (this marker and the .scanned acknowledgement marker below).
  # the stdin is read and the session id named BEFORE the sweep, so the sweep never takes the running session's own markers. Bad stdin still sweeps.
  $raw = [Console]::In.ReadToEnd()
  $ownPrefix = $null
  try { $pi = ($raw.TrimStart([char]0xFEFF) | ConvertFrom-Json); if (Test-ValidSessionId $pi.session_id) { $ownPrefix = "rot-canary-$($pi.session_id)." } } catch {}
  $marker = Join-Path $env:TEMP 'rot-canary-sweep.marker'
  $doSweep = $true
  if ([System.IO.File]::Exists($marker)) {
    $stampAt = [System.IO.File]::GetLastWriteTimeUtc($marker)
    if ($stampAt -gt [DateTime]::UtcNow.AddHours(-24) -and $stampAt -le [DateTime]::UtcNow) { $doSweep = $false }
  }
  if ($doSweep) {
    [System.IO.File]::WriteAllText($marker, '')
    Get-ChildItem (Join-Path $env:TEMP 'rot-canary-*'), (Join-Path $env:TEMP 'rotcanary-*') -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -ne 'rot-canary-sweep.marker' -and ($null -eq $ownPrefix -or -not $_.Name.StartsWith($ownPrefix)) -and $_.LastWriteTimeUtc -lt [DateTime]::UtcNow.AddDays(-$staleDays) } |
      Remove-Item -Force -ErrorAction SilentlyContinue
  }

  if (-not $raw) { exit 0 }
  # Strip a leading BOM some shells prepend when piping stdin.
  $raw = $raw.TrimStart([char]0xFEFF)
  $in = $raw | ConvertFrom-Json
  if ($in.stop_hook_active) { exit 0 }
  $sid = $in.session_id; if (-not (Test-ValidSessionId $sid)) { exit 0 }
  $base = Join-Path $env:TEMP "rot-canary-$sid"
  $touched = "$base.touched"
  if (-not [System.IO.File]::Exists($touched)) { exit 0 }
  $scanned = "$base.scanned"
  # acknowledged only when .scanned holds "bytes <n>" for the byte length n of the list read now (the same rule as the Node twin).
  $listBytes = [System.Text.Encoding]::UTF8.GetBytes([System.IO.File]::ReadAllText($touched))
  $touchedLen = $listBytes.Length
  $fromByte = 0
  if ([System.IO.File]::Exists($scanned)) {
    $rawMark = [System.IO.File]::ReadAllText($scanned)
    if ($rawMark -ceq "bytes $touchedLen") {
      # Batch already acknowledged on a previous stop - state no longer needed.
      foreach ($f in @($touched, "$base.smells", $scanned)) { Remove-Item $f -Force -ErrorAction SilentlyContinue }
      exit 0
    }
    # only the part added since the last ask is this batch.
    if ($rawMark -cmatch '^bytes ([1-9][0-9]*)$' -and [double]$Matches[1] -lt $touchedLen) { $fromByte = [int]$Matches[1] }
  }
  $files = [System.Text.Encoding]::UTF8.GetString($listBytes, $fromByte, $touchedLen - $fromByte) -split "`r?`n" | Where-Object { $_ -and [System.IO.File]::Exists($_) } | Sort-Object -Unique
  if (-not $files) { exit 0 }

  # autoScanFileCap and autoScanFileCapSlice implementation.
  # Clamp at read time to a positive integer (Node-PS parity) - the schema bound
  # (min:1) is enforced only by verify.mjs, never at hook read time. Without this,
  # {0} emits an empty-list nudge and {-1}/non-int makes Select-Object -First throw.
  $fileCap = 10
  $fileCapSlice = 5
  if ($cfg) {
    if ($cfg.autoScanFileCap -ne $null) { $fileCap = [Math]::Max(1, [int][Math]::Floor([double]$cfg.autoScanFileCap)) }
    if ($cfg.autoScanFileCapSlice -ne $null) { $fileCapSlice = [Math]::Max(1, [int][Math]::Floor([double]$cfg.autoScanFileCapSlice)) }
  }

  $capNotice = ''
  if ($files.Count -gt $fileCap) {
    # Sort by last write time (newest first)
    $files = $files | Sort-Object { (Get-Item $_).LastWriteTimeUtc } -Descending
    $files = $files | Select-Object -First $fileCapSlice
    $capNotice = "`n`n(Auto-scan capped at $fileCapSlice files to prevent token leakage; remaining files can be scanned manually)"
  } else {
    $files = $files | Sort-Object
  }

  $smellText = ''
  if ([System.IO.File]::Exists("$base.smells")) {
    $sm = [System.IO.File]::ReadAllLines("$base.smells") | Where-Object { $_ } | Sort-Object -Unique
    if ($sm) { $smellText = "`nTripwires flagged at edit time:`n" + (($sm | ForEach-Object { [string]$_ | ConvertTo-Json -Compress }) -join "`n") }
  }
  # Acknowledgement marker - stores the byte length of the .touched list read above.
  [System.IO.File]::WriteAllText($scanned, "bytes $touchedLen", (New-Object System.Text.UTF8Encoding $false))
  # study q21: only the exact "1" is attended. Any other value means no user can answer, so report only.
  # This surface reads no autoFixMode yet, so it carries no mode sentences (a named gap, not this change).
  $fixClause = if ($env:CLAUDE_CODE_SESSION_ATTENDED -eq '1') { 'If findings exist and a user is present, end by offering the fix menu via your question tool - never fix without a chosen option.' } else { 'No user can answer this session, so report only, with no fixes and no offers.' }
  $list = ($files | ForEach-Object { "  - " + ([string]$_ | ConvertTo-Json -Compress) }) -join "`n"
  $reason = "Code-health auto-check (session end): code files were edited this session. Before stopping, invoke the rot-canary skill at DEPTH=QUICK with SCOPE = these touched files + their direct callers:`n$list$smellText$capNotice`n`nReport CONFIRMED findings only (severity table; one line if none). $fixClause (Disable: create ~/.claude/.rot-canary-off)"
  $out = @{ decision = 'block'; reason = $reason } | ConvertTo-Json -Compress
  Write-Output $out
  exit 0
} catch { exit 0 }
