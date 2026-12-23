#Requires -Version 5.1
# Code-Health Tier 1 (PostToolUse: Write|Edit|MultiEdit)
# Records touched code files for the session + flags unambiguous tripwires. Always non-blocking (exit 0).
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

try {
  $cfg = Load-CoalmineConfig
  if ($cfg) {
    $disabled = if ($null -ne $cfg.disabledCanaries) { $cfg.disabledCanaries } else { $cfg.disable } # legacy key honored
    # Node parity: force to an array. ConvertFrom-Json PRESERVES a single-element array,
    # but the if-expression assignment above enumerates a single-element Object[] into a
    # scalar String - so an old `-is [array]` guard dropped {"disabledCanaries":["rot-canary"]}
    # to @() and the kill-switch silently no-op'd. @($disabled) re-wraps a scalar (and $null) safely.
    $disabledArr = @($disabled)
    if ($disabledArr -contains 'rot-canary' -or $disabledArr -contains 'all') { exit 0 }
    $rcCfgMode = if ($null -ne $cfg.rotCanaryMode) { $cfg.rotCanaryMode } else { $cfg.mode } # legacy key honored
    if ('off' -eq $rcCfgMode) { exit 0 }
  }
  if ((Get-RcMode) -eq 'off') { exit 0 }

  $raw = [Console]::In.ReadToEnd()
  if (-not $raw) { exit 0 }
  # Strip a leading BOM some shells prepend when piping stdin.
  $raw = $raw.TrimStart([char]0xFEFF)
  $in = $raw | ConvertFrom-Json
  $f = $in.tool_input.file_path
  if (-not $f) { exit 0 }
  # Convert to an absolute normalized path so the stop hook can find the file
  # even when later runs use a different working directory.
  if (-not [System.IO.Path]::IsPathRooted($f)) { $f = Join-Path (Get-Location) $f }
  $f = [System.IO.Path]::GetFullPath($f)

  # watchedExtensions override
  $codeExt = @('.cs','.ts','.tsx','.js','.jsx','.mjs','.cjs','.py','.rs','.go','.java','.kt','.kts','.cpp','.cc','.cxx','.c','.h','.hpp','.rb','.php','.swift','.dart','.fs','.vb','.scala','.m','.mm')
  if ($cfg -and $cfg.watchedExtensions -and $cfg.watchedExtensions.Count -gt 0) {
    $codeExt = @(foreach ($x in $cfg.watchedExtensions) { if ($x.StartsWith('.')) { $x.ToLower() } else { '.' + $x.ToLower() } })
  }

  $ext = [System.IO.Path]::GetExtension($f).ToLower()
  if ($codeExt -notcontains $ext) { exit 0 }

  $sid = $in.session_id; if (-not (Test-ValidSessionId $sid)) { exit 0 }
  $base = Join-Path $env:TEMP "rot-canary-$sid"
  $touched = "$base.touched"
  # the name is looked for only in the part of the list AFTER the byte length the Stop hook acknowledged (0 when that is absent or longer than the list).
  $listText = ''; if ([System.IO.File]::Exists($touched)) { $listText = [System.IO.File]::ReadAllText($touched) }
  $listBytes = [System.Text.Encoding]::UTF8.GetBytes($listText)
  $fromByte = 0
  # an acknowledgement belongs to the list it was written for: with no list it is a leftover, and a new list could reach the same length.
  if (-not $listText) { [System.IO.File]::Delete("$base.scanned") }
  $ackText = ''; if ([System.IO.File]::Exists("$base.scanned")) { $ackText = [System.IO.File]::ReadAllText("$base.scanned") }
  if ($ackText -cmatch '^bytes (0|[1-9][0-9]*)$') { $n = [int]$Matches[1]; if ($n -le $listBytes.Length) { $fromByte = $n } }
  $existing = @([System.Text.Encoding]::UTF8.GetString($listBytes, $fromByte, $listBytes.Length - $fromByte) -split "`n" | ForEach-Object { $_.TrimEnd("`r") } | Where-Object { $_ })
  # Node parity (hooks-safety section 3): compare paths case-insensitively on Windows to avoid duplicate entries
  $fCmp = $f.ToLower(); $existingCmp = $existing | ForEach-Object { $_.ToLower() }
  if ($existingCmp -notcontains $fCmp) { [System.IO.File]::AppendAllText($touched, "$f`r`n") }

  if ([System.IO.File]::Exists($f)) {
    # Skip very large files based on tripwireMaxFileSizeKb
    $maxSizeKb = 100
    # Node parity (rot-canary-touch.js clamp): floor a raw 0/negative to >=1 so a bad
    # project value can't disable the size gate. A JSON number parses to int/long/double
    # (never NaN/Inf), so a type check is the finite check on PS 5.1.
    if ($cfg -and ($cfg.tripwireMaxFileSizeKb -is [int] -or $cfg.tripwireMaxFileSizeKb -is [long] -or $cfg.tripwireMaxFileSizeKb -is [double])) {
      $maxSizeKb = [Math]::Max(1, [Math]::Floor([double]$cfg.tripwireMaxFileSizeKb))
    }
    # CWK-137: regular file + size bound through the shared helper (a reparse point is refused).
    if (-not (Test-CoalmineSafeFile $f $null ($maxSizeKb * 1KB))) { exit 0 }

    $lines = [System.IO.File]::ReadAllLines($f)
    $n = $lines.Length
    $smells = @()
    # Node parity (hooks/rot-canary-touch.js, CHANGELOG 3.7.11): a real merge conflict always
    # has an angle-bracket opener/closer. A bare '=======' line is a common ASCII section banner
    # in source comments, so flag the '=======' divider only when a '<<<<<<< '/'>>>>>>> ' line
    # CO-OCCURS - never on a lone banner.
    $hasConflictBracket = $false
    foreach ($ln in $lines) { if ($ln -match '^(<<<<<<< |>>>>>>> )') { $hasConflictBracket = $true; break } }
    if ($hasConflictBracket) {
      foreach ($ln in $lines) { if ($ln -match '^(<<<<<<< |>>>>>>> |=======$)') { $smells += 'merge-conflict markers'; break } }
    }

    # NAMED divergence (deliberate, not a port gap - see alt/powershell/README.md): the Node
    # hook exempts test files and declared over-runs (top-of-file "ponytail:/waiver: <N> lines"
    # comment, coding-style.md 2026-07-26) from this size tripwire; the PS twins keep the plain count.
    # A THIRD reason beyond the usual fallback-scope one: the declaration scan is a regex whose
    # unbounded form was a measured ReDoS (fixed there with a 2048-char window) - porting it would
    # replicate that hazard into a second implementation. Plain counting has no such surface.
    $maxLines = 800
    if ($cfg -and ($cfg.tripwireMaxLines -is [int] -or $cfg.tripwireMaxLines -is [long] -or $cfg.tripwireMaxLines -is [double])) {
      $maxLines = [Math]::Max(1, [Math]::Floor([double]$cfg.tripwireMaxLines))
    }
    if ($n -gt $maxLines) { $smells += "file >$maxLines lines ($n)" }

    if ($smells.Count) { [System.IO.File]::AppendAllText("$base.smells", ('{0}: {1}' -f $f, ($smells -join '; ')) + "`r`n") }
  }
} catch {}
exit 0
