# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
# Installs what the Windows test tree needs, through winget, skipping what is present:
#   Git for Windows   (not for commits - the mirror has no .git - but Playwright, npm and electron-builder call it)
#   Node.js 24       (builds and tests the engine, frontend and shell; the app runs the pinned Node in .dev\node.
#                      Not newer: Node 25+ needs --allow-net for the workers' fd 3 socket, so the process tests crash)
#   uv                (only for scripts\tests, which run in WSL; optional)
# Nothing here compiles C: sharp, onnxruntime and Electron ship Windows binaries. No Visual Studio, no Rust, no Python.
#
#   scripts\windows\install-windows-prereqs.cmd             install what is missing (accept the UAC prompts)
#   scripts\windows\install-windows-prereqs.cmd -CheckOnly  report only; exit 1 if something is missing
# Docs: docs/reference/windows-mirror.md.
[CmdletBinding()]
param([switch]$CheckOnly)

. (Join-Path $PSScriptRoot '_common.ps1')

function Find-Tool { param([string]$Name) $c = Get-Command $Name -ErrorAction SilentlyContinue; if ($c) { $c.Source } else { $null } }
function Get-NodeMajor {
    $n = Find-Tool 'node.exe'
    if (-not $n) { return 0 }
    return [int](((& $n --version) -replace '^v', '').Split('.')[0])
}

Update-SessionPath
$tools = [ordered]@{
    'Git'                          = { Find-Tool 'git.exe' }
    'Node.js 22 or 24'             = { if ((Get-NodeMajor) -in 22, 24) { Find-Tool 'node.exe' } }
    'tar.exe (bsdtar, Windows 10+)' = { Find-Tool 'tar.exe' }
    'uv (optional)'                = { Find-Tool 'uv.exe' }
}
function Show-Status {
    $ok = $true
    foreach ($name in $tools.Keys) {
        $where = & $tools[$name]
        if ($where) { Write-Host "[prereqs]   OK      $name -> $where" -ForegroundColor Green }
        elseif ($name -like '*optional*') { Write-Host "[prereqs]   absent  $name" -ForegroundColor Yellow }
        else { Write-Host "[prereqs]   MISSING $name" -ForegroundColor Yellow; $ok = $false }
    }
    return $ok
}

if ($CheckOnly) { if (Show-Status) { exit 0 } else { exit 1 } }

if (-not (Find-Tool 'winget.exe')) { throw 'winget not found: install "App Installer" from the Microsoft Store, then run this again.' }

function Install-Package {
    param([string[]]$WingetArgs)
    $base = @('install', '--exact', '--source', 'winget', '--accept-source-agreements', '--accept-package-agreements', '--disable-interactivity')
    Write-Log 'prereqs' ('winget ' + (($base + $WingetArgs) -join ' '))
    & winget @base @WingetArgs
    # -1978335189 (0x8A15002B): already installed, nothing to upgrade.
    if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne -1978335189) { throw "winget exited with $LASTEXITCODE" }
    Update-SessionPath
}

if (-not (Find-Tool 'git.exe')) { Install-Package @('--id', 'Git.Git') }
$major = Get-NodeMajor
if ($major -notin 22, 24) {
    if ($major -ne 0) {
        # An MSI will not install an older Node over a newer one.
        throw "Node $major is installed; this repo needs 22 or 24. Remove it (Settings, Apps, or: winget uninstall --id OpenJS.NodeJS.LTS), open a new terminal and run this again."
    }
    Install-Package @('--id', 'OpenJS.NodeJS.24')
}
if (-not (Find-Tool 'uv.exe')) { Install-Package @('--id', 'astral-sh.uv', '--scope', 'user') }

Write-Log 'prereqs' ''
if (Show-Status) {
    Write-Log 'prereqs' 'Done. Open a NEW terminal (so PATH is fresh), then: scripts\windows\imageprep.cmd setup'
    exit 0
}
Write-Log 'prereqs' 'Something is still missing: see docs/reference/windows-mirror.md, "Install by hand".'
exit 1
