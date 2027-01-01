# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
# The Windows counterpart of the Makefile: the same target names, run natively on Windows in the mirror
# (C:\Dev\A1SI-ImagePrep-Community, made by scripts/sync-to-windows.sh). The Makefile stays the source of truth for Mac and
# Linux; keep the two in step. Pure ASCII, Windows PowerShell 5.1 compatible.
#
#   scripts\windows\imageprep.cmd <target> [arguments]        e.g.  imageprep.cmd setup
#   scripts\windows\imageprep.cmd help                        the target list
#
# Not here, on purpose: test-scripts (they drive make and bash): run it in WSL.
# Docs: docs/reference/windows-mirror.md.
# No param block: PowerShell would bind an argument such as -t or --grep to a parameter. Every argument is plain text.
$Target = if ($args.Count -gt 0) { [string]$args[0] } else { 'help' }
$Rest = if ($args.Count -gt 1) { [string[]]$args[1..($args.Count - 1)] } else { @() }

. (Join-Path $PSScriptRoot '_common.ps1')

$Root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
if ($Root.StartsWith('\\')) {
    throw "Run this from the Windows mirror (C:\Dev\A1SI-ImagePrep-Community), not from $Root : npm over the WSL share is very slow and its node_modules would be Linux's. Run scripts/sync-to-windows.sh in WSL first."
}
Set-Location $Root
Update-SessionPath
foreach ($tool in 'node.exe', 'npm.cmd') {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool not found: run scripts\windows\install-windows-prereqs.cmd, then open a new terminal." }
}

$TokenFile = if ($env:DESKTOP_TOKEN_FILE) { $env:DESKTOP_TOKEN_FILE } else { '.dev\launch-token' }
# The same file as an absolute path (DESKTOP_TOKEN_FILE may already be one: Join-Path would join two).
$TokenPath = if ([IO.Path]::IsPathRooted($TokenFile)) { $TokenFile } else { Join-Path $Root $TokenFile }
$PinnedNode = Join-Path $Root '.dev\node\node.exe'

function Say { param([string]$m) Write-Log 'imageprep' $m }

# One Node for everything: the version in .node-version, as in the Makefile. Every target gets it first (the end of this file),
# and it goes first on PATH for this script, so npm, vitest and the engine all use it. The host's Node only runs the script
# that fetches it: Windows cannot replace a node.exe that is running.
$HostNode = (Get-Command 'node.exe').Source
function Use-PinnedNode {
    $dir = Split-Path $PinnedNode
    if (-not $env:Path.StartsWith("$dir;")) { $env:Path = "$dir;" + $env:Path }
}
function Node { param([string[]]$a) Invoke-Native 'node.exe' $a }
function Npm { param([string[]]$a) Invoke-Native 'npm.cmd' $a }

# Reinstalls when the lockfile changed since the last install (the Makefile's .imageprep-lock stamp).
function Install-Packages {
    param([string]$Dir)
    $lock = "$Dir\package-lock.json"
    $stamp = "$Dir\node_modules\.imageprep-lock"
    $same = (Test-Path $stamp) -and ((Get-FileHash $lock).Hash -eq (Get-FileHash $stamp).Hash)
    if ($same) { return }
    Say "npm ci in $Dir"
    Npm @('--prefix', $Dir, 'ci', '--no-audit', '--no-fund')
    Copy-Item $lock $stamp -Force
}

# A module's own part of this driver (its tools\module.ps1, dot-sourced): more targets, and steps it adds to these lists.
$ModuleSetup = @()    # before the engine is tested or a report is made
$ModuleDev = @()      # beside the development bundle, after the build (which empties engine\dist)
$ModulePackage = @()  # what must be there before a package is made
$ModuleDoctor = @()   # a line each for doctor
$E2eArgs = @()        # for Playwright
$SpdxTool = 'scripts/spdx.mjs'
function Invoke-Steps { param([scriptblock[]]$Steps) foreach ($step in $Steps) { & $step } }
foreach ($part in @(Get-ChildItem -Path 'engine\*\*\tools\module.ps1' -ErrorAction SilentlyContinue)) {
    if ($part.FullName -notlike '*\node_modules\*') { . $part.FullName }
}

# -- Setup ---------------------------------------------------------------------------------------------------------

function T-engine-install { Install-Packages 'engine' }
function T-frontend-install { Install-Packages 'frontend' }
function T-e2e-install { Install-Packages 'e2e' }
function T-node { Invoke-Native $HostNode @('scripts/fetch-node.mjs') | Out-Null; Use-PinnedNode }
function T-engine-model { T-engine-install; Node @('engine/tools/upscale-model.mjs') }

# 32 random bytes, base64url, readable by this user only (icacls is the NTFS counterpart of chmod 600).
function T-desktop-token {
    New-Item -ItemType Directory -Force -Path (Split-Path $TokenFile) | Out-Null
    if (-not (Test-Path $TokenFile) -or (Get-Item $TokenFile).Length -eq 0) {
        $bytes = New-Object byte[] 32
        [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
        $token = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
        [IO.File]::WriteAllText($TokenPath, $token, (New-Object Text.UTF8Encoding($false)))
    }
    & icacls.exe $TokenPath /inheritance:r /grant:r "${env:USERNAME}:(R,W)" | Out-Null
    # A drive that keeps no ACLs (a network share) cannot restrict the file: say so, as the token is only a development one.
    if ($LASTEXITCODE -ne 0) { Write-Log 'token' "icacls could not restrict $TokenPath (exit $LASTEXITCODE): the file keeps its inherited access" }
}
function T-desktop-install {
    Install-Packages 'desktop'
    Node @('desktop/node_modules/electron/install.js')
}
function T-setup {
    T-engine-install; T-engine-model; Invoke-Steps $ModuleSetup
    T-frontend-install; T-e2e-install; T-desktop-install; T-desktop-token
    Say 'setup done. Next: imageprep.cmd desktop-dev'
}

# -- Engine --------------------------------------------------------------------------------------------------------

function T-engine-build { T-engine-install; Npm @('--prefix', 'engine', 'run', 'build') }
function T-engine-dev {
    T-engine-model; T-engine-build
    Invoke-Steps $ModuleSetup; Invoke-Steps $ModuleDev
}
function T-test { T-engine-model; Invoke-Steps $ModuleSetup; Npm @('--prefix', 'engine', 'test') }
function T-engine-test { T-test }
function T-engine-check { T-engine-model; Invoke-Steps $ModuleSetup; Npm @('--prefix', 'engine', 'run', 'check') }
function T-format { T-engine-install; Npm @('--prefix', 'engine', 'run', 'format') }
function T-engine-conformance {
    T-engine-model; Invoke-Steps $ModuleSetup; T-engine-build
    Node (@('engine/tools/conformance.mjs', 'report', '--target', 'ts') + $Rest)
}

# The engine alone for hand-run tools: the development launcher, fixed port 8013. Data in .dev\backend-data.
function T-backend {
    T-engine-dev; T-desktop-token
    $env:IMAGEPREP_ENV = 'development'
    $env:IMAGEPREP_LAUNCH_TOKEN_FILE = $TokenPath
    Invoke-Native $PinnedNode @('engine/dist/sidecar-dev.mjs', '--data-dir', (Join-Path $Root '.dev\backend-data'), '--dev-test-port', '8013')
}
function T-frontend {
    T-frontend-install
    $env:VITE_API_PROXY_TARGET = 'http://127.0.0.1:8013'
    Npm @('--prefix', 'frontend', 'run', 'dev', '--', '--host', '127.0.0.1', '--port', '3004', '--strictPort')
}

# -- Frontend and desktop shell -----------------------------------------------------------------------------------

function T-lint-frontend {
    T-frontend-install
    Npm @('--prefix', 'frontend', 'run', 'lint')
    Npm @('--prefix', 'frontend', 'run', 'format:check')
    Npm @('--prefix', 'frontend', 'run', 'typecheck')
}
function T-test-frontend { T-frontend-install; Npm @('--prefix', 'frontend', 'test', '--', '--coverage') }
function T-build-frontend { T-frontend-install; Npm @('--prefix', 'frontend', 'run', 'build') }
function T-e2e-typecheck {
    T-e2e-install
    Push-Location 'e2e'
    try { Invoke-Native 'npx.cmd' @('tsc', '--noEmit', '-p', 'tsconfig.json') } finally { Pop-Location }
}
function T-desktop-check {
    T-desktop-install
    Npm @('--prefix', 'desktop', 'run', 'lint')
    Npm @('--prefix', 'desktop', 'run', 'format:check')
    Npm @('--prefix', 'desktop', 'run', 'typecheck')
    Npm @('--prefix', 'desktop', 'test', '--', '--coverage')
    Npm @('--prefix', 'desktop', 'run', 'build')
}

# The real native app: the shell starts the sidecar (pinned Node, bundle, data in .dev\, in a folder of the app's name) and loads the UI
# from the Vite dev server this target starts and stops.
function T-desktop-dev {
    T-desktop-install; T-frontend-install; T-engine-dev
    Npm @('--prefix', 'desktop', 'run', 'build')
    New-Item -ItemType Directory -Force -Path '.dev' | Out-Null
    $vite = Start-Process -FilePath 'npm.cmd' -WindowStyle Hidden -PassThru `
        -ArgumentList @('--prefix', 'frontend', 'run', 'dev', '--', '--host', '127.0.0.1', '--port', '3005', '--strictPort') `
        -RedirectStandardOutput '.dev\vite.log' -RedirectStandardError '.dev\vite.err.log'
    try {
        $up = $false
        for ($i = 0; $i -lt 60 -and -not $up; $i++) {
            try { Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3005/' -TimeoutSec 2 | Out-Null; $up = $true }
            catch { Start-Sleep -Seconds 1 }
        }
        if (-not $up) { throw 'the Vite dev server did not answer on :3005 (see .dev\vite.log and .dev\vite.err.log)' }
        Npm @('--prefix', 'desktop', 'run', 'start', '--', '--dev')
    }
    finally {
        # npm.cmd spawns node: end the whole tree. taskkill writes to stderr when the process is already gone, which -Stop would
        # turn into an error in Windows PowerShell 5.1, so the preference is relaxed for this one call.
        $before = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        & taskkill.exe /T /F /PID $vite.Id 2>&1 | Out-Null
        $ErrorActionPreference = $before
    }
}

# An unsigned NSIS installer in desktop\release\ with the engine inside; publishes nothing.
function T-desktop-package {
    T-desktop-install; T-frontend-install; T-engine-model; T-engine-build
    Invoke-Steps $ModulePackage
    Npm @('--prefix', 'frontend', 'run', 'build')
    Node @('engine/tools/package-stage.mjs')
    Npm @('--prefix', 'desktop', 'run', 'build')
    $env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
    Push-Location 'desktop'
    try { Invoke-Native 'npx.cmd' @('electron-builder', '--publish', 'never') } finally { Pop-Location }
}
function T-desktop-package-check { Node @('engine/tools/package-check.mjs', 'desktop/release') }

# -- End to end -----------------------------------------------------------------------------------------------------

# Playwright starts its own stack (e2e/stack/start.mjs): the engine on 8013 and Vite on 3004. SPEC=<file> as arguments.
function T-test-e2e {
    T-engine-dev; T-frontend-install; T-e2e-install; T-desktop-token
    Push-Location 'e2e'
    try {
        Invoke-Native 'npx.cmd' @('playwright', 'install', 'chromium')
        Invoke-Native 'npx.cmd' (@('playwright', 'test') + $Rest + $E2eArgs)
    } finally { Pop-Location }
}
function T-test-e2e-report { T-test-e2e }
function T-test-e2e-engine {
    T-e2e-install; T-desktop-token
    if (-not $env:ENGINE) { $env:ENGINE = 'stub' }
    Npm @('--prefix', 'e2e', 'exec', '--', 'playwright', 'test', '--config', 'e2e/engine/playwright.config.ts')
}

# -- The proof suite (e2e/proofs/README.md) ----------------------------------------------------------------
# The library is not in git and not in the mirror: fetch it here (proofs-library), or copy the WSL one with
# scripts/sync-to-windows.sh --library, or point PROOF_LIBRARY_DIR at it. PROFILE (quick|standard|full) and ONLY (a regex)
# come from the environment: set PROFILE=quick before the command.
function T-proofs-library {
    T-e2e-install
    Node @('e2e/proofs/tools/library.mjs', 'fetch')
    Node @('e2e/proofs/tools/library.mjs', 'plan')
    Node @('e2e/proofs/tools/library.mjs', 'derive')
    Node @('e2e/proofs/tools/library.mjs', 'verify', '--quick')
}
function T-proofs-status { T-e2e-install; Node @('e2e/proofs/tools/library.mjs', 'status') }
function T-test-proofs {
    T-engine-dev; T-e2e-install; T-desktop-token
    if (-not $env:PROFILE) { $env:PROOF_PROFILE = 'standard' } else { $env:PROOF_PROFILE = $env:PROFILE }
    if ($env:ONLY) { $env:PROOF_ONLY = $env:ONLY }
    Push-Location 'e2e'
    try { Invoke-Native 'npx.cmd' (@('playwright', 'test', '-c', 'proofs/playwright.config.ts') + $Rest) } finally { Pop-Location }
}
function T-test-proofs-ui {
    T-engine-dev; T-frontend-install; T-e2e-install; T-desktop-token
    Push-Location 'e2e'
    try {
        Invoke-Native 'npx.cmd' @('playwright', 'install', 'chromium')
        $grep = if ($env:ONLY) { @('-g', $env:ONLY) } else { @() }
        Invoke-Native 'npx.cmd' (@('playwright', 'test', '-c', 'proofs/ui/playwright.config.ts') + $grep + $Rest)
    } finally { Pop-Location }
}
# $env:RUN picks a run, $env:FRESH=1 copies its data again
function T-proofs-browse {
    T-engine-dev; T-frontend-install; T-e2e-install; T-desktop-token
    Push-Location 'e2e'
    try { Invoke-Native 'npx.cmd' @('playwright', 'install', 'chromium'); Invoke-Native 'node' @('proofs/tools/browse.mjs') } finally { Pop-Location }
}
function T-proofs-publish { Node (@('e2e/proofs/tools/publish.mjs') + $Rest) }

# -- Everything the Makefile's ci target does that runs on Windows -------------------------------------------------

function T-spdx-check { Node @($SpdxTool, '--check') }
function T-spdx { Node @($SpdxTool, '--write') }
function T-spelling-check { Node @('scripts/spelling.mjs') }

function T-ci { T-engine-check; T-engine-build; T-lint-frontend; T-test-frontend; T-build-frontend; T-desktop-check; T-e2e-typecheck; T-spdx-check; T-spelling-check }

# A subset of the engine's tests, no coverage gate: imageprep.cmd engine-vitest packages/procs/test/host.test.ts -t answers
function T-engine-vitest {
    Push-Location 'engine'
    try { Invoke-Native 'npx.cmd' (@('vitest', 'run', '--coverage.enabled=false') + $Rest) } finally { Pop-Location }
}

# Any command in the mirror with the fresh PATH: imageprep.cmd exec npx vitest run packages/procs/test/host.test.ts
function T-exec {
    if (-not $Rest) { throw 'usage: imageprep.cmd exec <command> [arguments]' }
    Invoke-Native $Rest[0] @($Rest | Select-Object -Skip 1)
}

function T-doctor {
    Say "root: $Root"
    Say ("node: " + $(if (Test-Path $PinnedNode) { & $PinnedNode --version } else { 'not fetched (setup)' }) + "   wanted: v" + (Get-Content '.node-version'))
    Say ("node of this computer, which only fetches that one: " + (& $HostNode --version))
    Say ("token: " + $(if (Test-Path $TokenPath) { 'present' } else { 'missing (desktop-token)' }))
    Invoke-Steps $ModuleDoctor
    foreach ($d in 'engine', 'frontend', 'desktop', 'e2e') { Say ("$d\node_modules: " + $(if (Test-Path "$d\node_modules") { 'yes' } else { 'no' })) }
}

function T-help {
    Write-Host 'imageprep.cmd <target> [arguments]   (the same names as the Makefile; Windows runs from C:\Dev\A1SI-ImagePrep-Community)'
    Write-Host ''
    Get-ChildItem function:T-* | Sort-Object Name | ForEach-Object { '  ' + $_.Name.Substring(2) } | Write-Host
    Write-Host ''
    Write-Host 'test-scripts is not here: it needs make and bash, so run it in WSL.'
}

$fn = "T-$Target"
if (-not (Get-Command $fn -CommandType Function -ErrorAction SilentlyContinue)) {
    Write-Host "unknown target: $Target" -ForegroundColor Red
    T-help
    exit 2
}
try {
    if ($Target -notin 'help', 'doctor', 'node') { T-node }
    & $fn
} catch {
    Write-Host "[imageprep] FAILED: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
