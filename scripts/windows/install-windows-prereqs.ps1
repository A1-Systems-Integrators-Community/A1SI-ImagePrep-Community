# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
# Installs what the Windows test tree needs, through winget, skipping what is present:
#   Git for Windows   (not for commits - the mirror has no .git - but Playwright, npm and electron-builder call it)
#   Node.js           (it only fetches the exact version of .node-version into .dev\node, which then builds, tests and
#                      runs everything, so one that is installed already will do)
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

$NodeMajor = (Get-Content (Join-Path $PSScriptRoot '..\..\.node-version')).Split('.')[0]
$OldestNode = 18  # the first with fetch(), which scripts\fetch-node.mjs uses

Update-SessionPath
$tools = [ordered]@{
    'Git'                          = { Find-Tool 'git.exe' }
    'Node.js'                      = { if ((Get-NodeMajor) -ge $OldestNode) { Find-Tool 'node.exe' } }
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
if ((Get-NodeMajor) -lt $OldestNode) { Install-Package @('--id', "OpenJS.NodeJS.$NodeMajor") }
if (-not (Find-Tool 'uv.exe')) { Install-Package @('--id', 'astral-sh.uv', '--scope', 'user') }

Write-Log 'prereqs' ''
if (Show-Status) {
    Write-Log 'prereqs' 'Done. Open a NEW terminal (so PATH is fresh), then: scripts\windows\imageprep.cmd setup'
    exit 0
}
Write-Log 'prereqs' 'Something is still missing: see docs/reference/windows-mirror.md, "Install by hand".'
exit 1
