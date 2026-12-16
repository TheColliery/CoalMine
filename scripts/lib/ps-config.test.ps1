# PS parity tests for hooks/_shared/ps-config.ps1 (H3 + H4 bug fixes)
# Run: powershell -NoProfile -File scripts\lib\ps-config.test.ps1
# Zero external dependencies.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\..\hooks\_shared\ps-config.ps1')

$pass = 0; $fail = 0; $skip = 0

function Check([string]$name, [bool]$cond) {
  if ($cond) { Write-Host "  PASS $name"; $script:pass++ }
  else        { Write-Host "  FAIL $name"; $script:fail++ }
}
# A capability-gated check reports a VISIBLE skip with its reason, never a silent pass.
function Skip([string]$name, [string]$why) { Write-Host "  SKIP $name ($why)"; $script:skip++ }

# ---- H3: Test-ValidSessionId ----
Check 'valid alphanumeric sid accepted'     (Test-ValidSessionId 'abc123')
Check 'valid sid with dash-underscore'      (Test-ValidSessionId 'sess-id_01')
Check 'empty string rejected'               (-not (Test-ValidSessionId ''))
Check 'null rejected'                       (-not (Test-ValidSessionId $null))
Check 'traversal ..\.. rejected'            (-not (Test-ValidSessionId '..\..'))
Check 'traversal ../../etc rejected'        (-not (Test-ValidSessionId '../../etc'))
Check 'sid with slash rejected'             (-not (Test-ValidSessionId 'a/b'))
Check 'sid with dot rejected'               (-not (Test-ValidSessionId 'a.b'))
Check 'sid with space rejected'             (-not (Test-ValidSessionId 'a b'))

# ---- H4: Remove-JsoncComments (Node parity fixtures) ----

# 1. Full-line // comment (also worked in old regex)
$c1 = '{"a": 1 // line comment' + "`n}"
$r1 = (Remove-JsoncComments $c1) | ConvertFrom-Json
Check 'full-line // comment stripped'       ($r1.a -eq 1)

# 2. Inline trailing comment (FAILED with old regex — it matched only ^\\s*// lines)
$c2 = "{`"mode`": `"auto`", // trailing note`n`"count`": 3}"
$r2 = (Remove-JsoncComments $c2) | ConvertFrom-Json
Check 'inline trailing // stripped'         ($r2.mode -eq 'auto' -and $r2.count -eq 3)

# 3. // inside a string NOT stripped (old regex stripped the whole line → ConvertFrom-Json threw)
$c3 = '{"url":"http://example.com","mode":"auto"}'
$r3 = (Remove-JsoncComments $c3) | ConvertFrom-Json
Check '// inside string value preserved'    ($r3.url -eq 'http://example.com' -and $r3.mode -eq 'auto')

# 4. Block comment stripped
$c4 = '{"a":"keep","b":"keep2" /* block */}'
$r4 = (Remove-JsoncComments $c4) | ConvertFrom-Json
Check '/* */ block comment stripped'        ($r4.a -eq 'keep' -and $r4.b -eq 'keep2')

# 5. Backslash-terminated string before // string (escape-leak → old regex mis-stripped)
$bsVal = 'C:\'
$slashStr = 'a//b'
$c5 = '{"p":"C:\\","x":"a//b"}'
$r5 = (Remove-JsoncComments $c5) | ConvertFrom-Json
Check 'backslash-terminated string: escape-leak fixed (p=C:\)' ($r5.p -eq $bsVal)
Check 'backslash-terminated string: // inside next string preserved (x=a//b)' ($r5.x -eq $slashStr)

# 6. Mixed: inline comment + // in string + block comment
$c6 = @"
{
  "domain": "https://api.example.com", // endpoint
  "count": 5 /* the limit */
}
"@
$r6 = (Remove-JsoncComments $c6) | ConvertFrom-Json
Check 'mixed: // inline + // in string + block all handled'  ($r6.domain -eq 'https://api.example.com' -and $r6.count -eq 5)

# ---- M1: Load-CoalmineConfig safer-value-wins guard for updateMode ----
# No PS hook reads updateMode yet (the conductor is Node-only), but the merge
# function itself must stay Node<->PS parity and ships real logic — tested
# directly here since there is no PS hook to spawn it through.
function Test-SaferMerge {
  param($GlobalCfg, $ProjectCfg)
  $sandbox = Join-Path ([System.IO.Path]::GetTempPath()) ('cm-psconfig-' + [guid]::NewGuid().ToString('N'))
  $homeDir = Join-Path $sandbox 'home'
  $proj = Join-Path $sandbox 'proj'
  New-Item -ItemType Directory -Path (Join-Path $homeDir '.claude') -Force | Out-Null
  New-Item -ItemType Directory -Path (Join-Path $proj '.git') -Force | Out-Null
  if ($GlobalCfg) { ($GlobalCfg | ConvertTo-Json -Compress) | Set-Content -Path (Join-Path $homeDir '.claude\.coalmine.json') -Encoding UTF8 }
  if ($ProjectCfg) { ($ProjectCfg | ConvertTo-Json -Compress) | Set-Content -Path (Join-Path $proj '.coalmine.json') -Encoding UTF8 }
  $savedProfile = $env:USERPROFILE
  Push-Location $proj
  try {
    $env:USERPROFILE = $homeDir
    return Load-CoalmineConfig
  } finally {
    Pop-Location
    $env:USERPROFILE = $savedProfile
    Remove-Item $sandbox -Recurse -Force -ErrorAction SilentlyContinue
  }
}

$sm1 = Test-SaferMerge -GlobalCfg @{ updateMode = 'off' } -ProjectCfg @{ updateMode = 'auto' }
Check 'safer-merge: project cannot escalate explicit global off -> auto' ($sm1.updateMode -eq 'off')

$sm2 = Test-SaferMerge -GlobalCfg @{ updateMode = 'auto' } -ProjectCfg @{ updateMode = 'off' }
Check 'safer-merge: project MAY move safer (auto global -> off project)' ($sm2.updateMode -eq 'off')

$sm3 = Test-SaferMerge -GlobalCfg $null -ProjectCfg @{ updateMode = 'auto' }
Check 'safer-merge: no explicit global config clamps to the schema default (board #112) -- project cannot escalate past it' ($sm3.updateMode -eq 'ask')

$sm4 = Test-SaferMerge -GlobalCfg @{ updateMode = 'off' } -ProjectCfg @{ updateMode = 'off' }
Check 'safer-merge: matching values pass through unchanged' ($sm4.updateMode -eq 'off')

# ---- board #113: enableConductor / rotCanaryMode / disabledCanaries safer-value-wins ----
# MEDIUM (INSPECT): the H3/H4/M1 coverage above never exercised the three keys board #113
# added, and it took CI going red on 4 releases before anyone noticed the M1-style bug that
# was already ALSO present for those three. Added here so the next Node<->PS drift is caught
# locally, not three releases later.

$sm5 = Test-SaferMerge -GlobalCfg @{ enableConductor = $false } -ProjectCfg @{ enableConductor = $true }
Check 'safer-merge: project cannot escalate explicit global enableConductor:false -> true' ($sm5.enableConductor -eq $false)

$sm6 = Test-SaferMerge -GlobalCfg @{ conductor = $false } -ProjectCfg @{ conductor = $true }
Check 'safer-merge: enableConductor legacy-key-only escalation (global conductor:false, project conductor:true) is clamped' ($sm6.conductor -eq $false)

$sm7 = Test-SaferMerge -GlobalCfg @{ rotCanaryMode = 'off' } -ProjectCfg @{ rotCanaryMode = 'AUTO' }
Check 'safer-merge: rotCanaryMode case-fold -- project "AUTO" (uppercase) cannot escape an explicit global "off"' ($sm7.rotCanaryMode -eq 'off')

$sm8 = Test-SaferMerge -GlobalCfg @{ rotCanaryMode = 'off' } -ProjectCfg @{ mode = 'auto' }
Check 'safer-merge: rotCanaryMode legacy-cross-key escalation (global rotCanaryMode:off, project mode:auto) is clamped' ($sm8.rotCanaryMode -eq 'off')

$sm9 = Test-SaferMerge -GlobalCfg @{ disabledCanaries = @('rot-canary') } -ProjectCfg @{ disabledCanaries = @() }
Check 'safer-merge: disabledCanaries UNION -- project cannot clear an explicit global disable list' ($sm9.disabledCanaries -contains 'rot-canary')

# ---- R13 / CWK-158 item 1: an unknown or ill-typed PROJECT value is DROPPED (global/default wins) ----
# Node twin: hooks.test.mjs "clamp drops a junk project value" + conductor-update.test.mjs. The loop
# used to `continue` on an out-of-enum value and a JSON null overwrote the global in the shallow merge.
$sm11 = Test-SaferMerge -GlobalCfg @{ updateMode = 'off' } -ProjectCfg @{ updateMode = 'x' }
Check 'junk-project: updateMode "x" cannot defeat an explicit global off' ($sm11.updateMode -eq 'off')

$sm12 = Test-SaferMerge -GlobalCfg @{ updateMode = 'off' } -ProjectCfg @{ updateMode = $null }
Check 'junk-project: updateMode null cannot defeat an explicit global off' ($sm12.updateMode -eq 'off')

$sm13 = Test-SaferMerge -GlobalCfg @{ rotCanaryMode = 'off' } -ProjectCfg @{ rotCanaryMode = 'on' }
Check 'junk-project: rotCanaryMode "on" (outside the enum) cannot defeat an explicit global off' ($sm13.rotCanaryMode -eq 'off')

$sm14 = Test-SaferMerge -GlobalCfg @{ enableConductor = $false } -ProjectCfg @{ enableConductor = 'yes' }
Check 'junk-project: enableConductor "yes" (not a boolean) cannot defeat an explicit global false' ($sm14.enableConductor -eq $false)

$sm15 = Test-SaferMerge -GlobalCfg @{ enableConductor = $false } -ProjectCfg @{ enableConductor = $null }
Check 'junk-project: enableConductor null cannot defeat an explicit global false' ($sm15.enableConductor -eq $false)

$sm16 = Test-SaferMerge -GlobalCfg @{ disabledCanaries = @('rot-canary') } -ProjectCfg @{ disabledCanaries = $null }
Check 'junk-project: disabledCanaries null cannot erase an explicit global disable list' ($sm16.disabledCanaries -contains 'rot-canary')

$sm17 = Test-SaferMerge -GlobalCfg $null -ProjectCfg @{ updateMode = 'x' }
Check 'junk-project: with no global, an unknown updateMode is absent (no raw junk survives the merge)' ($null -eq $sm17.updateMode -or $sm17.updateMode -eq 'ask')

# Deliberate platform divergence, proven live rather than left as a comment-only claim
# (hooks/_shared/ps-config.ps1's own header note): PowerShell's -contains is
# case-insensitive, so a hand-edited uppercase entry needs no merge-layer case-fold here,
# unlike the Node side's `.includes()`.
$sm10 = Test-SaferMerge -GlobalCfg @{ disabledCanaries = @('ROT-CANARY') } -ProjectCfg $null
Check 'safer-merge: disabledCanaries global-only uppercase entry still matches via -contains (PS case-insensitive by default, no fold needed)' ($sm10.disabledCanaries -contains 'rot-canary')

# ---- CWK-137: bounded, regular-file, no-reparse-point config reads ----
$cw = Join-Path ([System.IO.Path]::GetTempPath()) ('cm-cwk137-' + [guid]::NewGuid().ToString('N'))
$cwOut = $cw + '-out'
New-Item -ItemType Directory -Path $cw, $cwOut | Out-Null
try {
  $small = Join-Path $cw 'small.json'
  [System.IO.File]::WriteAllText($small, '{"rotCanaryMode":"off"}')
  Check 'CWK-137: a small regular config is read' ((Read-CoalmineConfigFile $small $cw).rotCanaryMode -eq 'off')

  $big = Join-Path $cw 'big.json'
  [System.IO.File]::WriteAllText($big, '{"rotCanaryMode":"off","pad":"' + ('x' * 1048576) + '"}')
  Check 'CWK-137: a config over 1 MiB is SKIPPED, not parsed' ($null -eq (Read-CoalmineConfigFile $big $cw))

  # A directory link between the root and the file. CI-red fix (v3.20.2, pwsh on ubuntu +
  # macOS): New-Item -ItemType Junction creates NOTHING on a non-Windows host and does not
  # throw -- so there was no link, the refusal check passed VACUOUSLY (the file was missing,
  # not refused) and the no-root check failed. That is the ONE cause. (A first reading also
  # blamed 'linked\cfg.json' as a literal backslash name on POSIX; the reviewer measured
  # that false -- pwsh's Join-Path normalises '\' to '/' on Unix. The segment join below is
  # kept as harmless, never as a cure.) The link is now PROBED: a junction (unprivileged on Windows), else a symbolic
  # link (unprivileged on POSIX); the path is joined by segment; and a positive control
  # proves the path RESOLVES before a refusal is believed. No link -> both checks skip visibly.
  [System.IO.File]::WriteAllText((Join-Path $cwOut 'cfg.json'), '{"rotCanaryMode":"off"}')
  $linked = Join-Path $cw 'linked'
  $viaLink = Join-Path $linked 'cfg.json'
  foreach ($type in 'Junction', 'SymbolicLink') {
    if (Test-Path -LiteralPath $viaLink) { break }
    try { New-Item -ItemType $type -Path $linked -Target $cwOut -ErrorAction Stop | Out-Null } catch { }
  }
  if (Test-Path -LiteralPath $viaLink) {
    Check 'CWK-137: a config reached through a directory link under the root is refused' ($null -eq (Read-CoalmineConfigFile $viaLink $cw))
    Check 'CWK-137: with no root (a home file), the same path is not containment-checked' ((Read-CoalmineConfigFile $viaLink $null).rotCanaryMode -eq 'off')
  } else {
    Skip 'CWK-137: a config reached through a directory link under the root is refused' 'no junction or symbolic link could be created here'
    Skip 'CWK-137: with no root (a home file), the same path is not containment-checked' 'no junction or symbolic link could be created here'
  }
} finally {
  # Remove the LINK itself, never its target: Directory.Delete on a link is non-recursive.
  $j = Join-Path $cw 'linked'
  if (Test-Path -LiteralPath $j) { [System.IO.Directory]::Delete($j) }
  Remove-Item -LiteralPath $cw, $cwOut -Recurse -Force -ErrorAction SilentlyContinue
}

# ---- 16f row 17 (CWK2-044): autoFixMode joins the safer-value-wins merge, Node parity (a project config may only LOWER it; `safe` counts only from the global) ----
$af1 = Test-SaferMerge -GlobalCfg $null -ProjectCfg @{ autoFixMode = 'safe' }
Check 'autoFixMode: a project safe with NO global is lowered to the factory default interactive' ($af1.autoFixMode -eq 'interactive')
$af2 = Test-SaferMerge -GlobalCfg @{ autoFixMode = 'safe' } -ProjectCfg @{ autoFixMode = 'safe' }
Check 'autoFixMode: a global safe and a project safe stays safe' ($af2.autoFixMode -eq 'safe')
$af3 = Test-SaferMerge -GlobalCfg @{ autoFixMode = 'safe' } -ProjectCfg @{ autoFixMode = 'off' }
Check 'autoFixMode: a global safe and a project off is off (a project may lower)' ($af3.autoFixMode -eq 'off')
$af4 = Test-SaferMerge -GlobalCfg $null -ProjectCfg @{ autoFixMode = 'off' }
Check 'autoFixMode: a project off with no global is off' ($af4.autoFixMode -eq 'off')
$af5 = Test-SaferMerge -GlobalCfg @{ autoFixMode = 'safe' } -ProjectCfg @{ skipOnboarding = $true }
Check 'autoFixMode: a global safe the project does not mention stays safe' ($af5.autoFixMode -eq 'safe')
$af6 = Test-SaferMerge -GlobalCfg @{ autoFixMode = 'safe' } -ProjectCfg @{ autoFixMode = 'ultra' }
Check 'autoFixMode: a junk project value is dropped, the global safe decides' ($af6.autoFixMode -eq 'safe')
$af7 = Test-SaferMerge -GlobalCfg $null -ProjectCfg @{ autoFixMode = 'SAFE' }
Check 'autoFixMode: a project SAFE in another case is still lowered (the clamp decision is case-folded)' ($af7.autoFixMode -eq 'interactive')
$af8 = Test-SaferMerge -GlobalCfg @{ autoFixMode = 'off' } -ProjectCfg @{ autoFixMode = 'safe' }
Check 'autoFixMode: a global off and a project safe stays off' ($af8.autoFixMode -eq 'off')

# ---- 36a (T-34a-3): autoScanFileCap / autoScanFileCapSlice clamp BY DIRECTION ----
# A project value may LOWER the cap and slice, never RAISE them above the user's own global
# value, or above the schema default (10 and 5) when no valid global number is set. Mirrors
# the node legs in hooks.test.mjs (the '36a cap clamp' tests).
$cap1 = Test-SaferMerge -GlobalCfg $null -ProjectCfg @{ autoScanFileCap = 1000; autoScanFileCapSlice = 7 }
Check '36a cap clamp: no global, project slice 7 is clamped to the default 5' ($cap1.autoScanFileCapSlice -eq 5)
Check '36a cap clamp: no global, project cap 1000 is clamped to the default 10' ($cap1.autoScanFileCap -eq 10)
$cap2 = Test-SaferMerge -GlobalCfg @{ autoScanFileCap = 20; autoScanFileCapSlice = 4 } -ProjectCfg @{ autoScanFileCap = 1000; autoScanFileCapSlice = 7 }
Check '36a cap clamp: global 20 and 4 are the ceiling, project 1000 and 7 clamp to 20 and 4' (($cap2.autoScanFileCap -eq 20) -and ($cap2.autoScanFileCapSlice -eq 4))
$cap3 = Test-SaferMerge -GlobalCfg @{ autoScanFileCap = 'junk' } -ProjectCfg @{ autoScanFileCapSlice = 7 }
Check '36a cap clamp: an invalid global cap reads as the default, project slice 7 clamps to 5' ($cap3.autoScanFileCapSlice -eq 5)
$cap4 = Test-SaferMerge -GlobalCfg $null -ProjectCfg @{ autoScanFileCap = 12.7 }
Check '36a cap clamp: project cap 12.7 clamps to the default 10' ($cap4.autoScanFileCap -eq 10)
$cap5 = Test-SaferMerge -GlobalCfg $null -ProjectCfg @{ autoScanFileCap = 3; autoScanFileCapSlice = 2 }
Check '36a cap clamp control: project lower cap 3 and slice 2 are honored' (($cap5.autoScanFileCap -eq 3) -and ($cap5.autoScanFileCapSlice -eq 2))
$cap6 = Test-SaferMerge -GlobalCfg @{ autoScanFileCap = 20; autoScanFileCapSlice = 8 } -ProjectCfg $null
Check '36a cap clamp control: a global raise with no project file stands' (($cap6.autoScanFileCap -eq 20) -and ($cap6.autoScanFileCapSlice -eq 8))

Write-Host ''
# ---- T-55m1-1: a GLOBAL-only value in any letter case, a typo, and null (Node parity: canonGlobal) ----
# -ceq, not -eq: PowerShell -eq folds case, so only -ceq proves the STORED value is the canonical member.
$g1 = Test-SaferMerge -GlobalCfg @{ rotCanaryMode = 'OFF' } -ProjectCfg $null
Check 'global-enum: a global-only rotCanaryMode "OFF" is stored as the canonical off' ($g1.rotCanaryMode -ceq 'off')
$g2 = Test-SaferMerge -GlobalCfg @{ mode = 'Manual' } -ProjectCfg $null
Check 'global-enum: a global-only legacy mode "Manual" is stored as the canonical manual' ($g2.mode -ceq 'manual')
$g3 = Test-SaferMerge -GlobalCfg @{ rotCanaryMode = 'offf' } -ProjectCfg $null
Check 'global-enum: a typo global rotCanaryMode is stored as off, not the auto default' ($g3.rotCanaryMode -ceq 'off')
$g4 = Test-SaferMerge -GlobalCfg @{ rotCanaryMode = $null } -ProjectCfg $null
Check 'global-enum: a null global rotCanaryMode reads as absent' ($null -eq $g4.rotCanaryMode)
$g5 = Test-SaferMerge -GlobalCfg @{ enableConductor = 'FALSE' } -ProjectCfg @{ enableConductor = $true }
Check 'global-enum: a global "FALSE" enableConductor holds against a project true' ($g5.enableConductor -eq $false)
$g6 = Test-SaferMerge -GlobalCfg @{ rotCanaryMode = 'OFF' } -ProjectCfg @{ rotCanaryMode = 'auto' }
Check 'global-enum: a global "OFF" holds against a project auto (clamp not weakened)' ($g6.rotCanaryMode -ceq 'off')
Write-Host "PS results: $pass passed, $fail failed, $skip skipped"
if ($fail -gt 0) { exit 1 } else { exit 0 }
