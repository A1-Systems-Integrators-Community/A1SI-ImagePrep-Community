# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
# Mirrors the WSL checkout into C:\Dev\A1SI-ImagePrep-Community with robocopy, from the Windows side (the WSL-side route is
# scripts/sync-to-windows.sh, which also copies what a module adds; use that one day to day). Same exclusions: the
# Windows side keeps its own node_modules, .dev, models, .cache and build outputs. Local edits in the mirror are lost.
#
#   scripts\windows\sync-mirror.cmd [-Source \\wsl.localhost\Debian\home\<user>\Dev\A1SI-ImagePrep-Community] [-Dest C:\Dev\A1SI-ImagePrep-Community] [-DryRun]
# -DryRun lists what robocopy would copy and purge (/L) and changes nothing: look for "*EXTRA" lines before a first real run.
# Pure ASCII, Windows PowerShell 5.1 compatible. Docs: docs/reference/windows-mirror.md.
[CmdletBinding()]
param(
    [string]$Source,
    [string]$Dest = 'C:\Dev\A1SI-ImagePrep-Community',
    [switch]$DryRun
)

. (Join-Path $PSScriptRoot '_common.ps1')

if (-not $Source) {
    $here = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
    if ($here.StartsWith('\\')) { $Source = $here }
    elseif ($env:A1SI_WSL_SOURCE) { $Source = $env:A1SI_WSL_SOURCE }
    else { throw 'Pass -Source \\wsl.localhost\<distro>\home\<user>\Dev\A1SI-ImagePrep-Community (or set A1SI_WSL_SOURCE), or run this from the WSL share.' }
}
if (-not (Test-Path (Join-Path $Source 'Makefile'))) { throw "No checkout at $Source. Is WSL running?" }
$Dest = [IO.Path]::GetFullPath($Dest)
if ([IO.Path]::GetFullPath($Source).TrimEnd('\') -ieq $Dest.TrimEnd('\')) { throw 'Source and destination are the same folder.' }
# /MIR purges whatever the source lacks, so the destination must be empty or an earlier mirror of this project.
if ((Test-Path -LiteralPath $Dest) -and (Get-ChildItem -Force -LiteralPath $Dest | Select-Object -First 1)) {
    $marker = Join-Path $Dest 'engine\package.json'
    if (-not ((Test-Path -LiteralPath $marker) -and (Select-String -LiteralPath $marker -Pattern '"name": "imageprep-engine"' -SimpleMatch -Quiet))) {
        throw "$Dest is not empty and is not a mirror of this project (no engine\package.json of imageprep-engine): refusing to purge it."
    }
}

# Excluded folders are neither copied nor purged. Rooted ones are full paths: desktop\build is tracked (icons, hooks). Each is
# listed under the source AND under the destination: robocopy matches a full path against the tree it is walking, so a folder
# that exists only on the Windows side (the proof library, which takes hours to fetch) is protected by the destination's path.
$rootedNames = @('.git', '.dev', 'models', 'desktop\dist-smoke', 'desktop\engine-stage', 'desktop\release', 'e2e\test-reports', 'e2e\test-results', 'test-results', 'e2e\proofs\library', 'e2e\proofs\runs')
# And the other hidden folders at the root, of either side (a tool's own), except the workflows'.
$rootedNames += @($Source, $Dest) | Where-Object { Test-Path -LiteralPath $_ } | ForEach-Object { Get-ChildItem -Force -Directory -LiteralPath $_ } |
    Where-Object { $_.Name -like '.*' -and $_.Name -ne '.github' } | ForEach-Object { $_.Name }
$xd = @()
foreach ($root in @($Source, $Dest)) { $xd += $rootedNames | ForEach-Object { Join-Path $root $_ } }
# Never tracked, at any depth (engine\packages\*\dist must survive: TypeScript project references read them).
$xd += @('node_modules', '__pycache__', 'dist', 'coverage', '.vitest', '.vite', '.cache')
$quiet = if ($DryRun) { @('/L') } else { @('/NFL', '/NDL') }
$args = @($Source, $Dest, '/MIR', '/XJ', '/R:2', '/W:2', '/NP', '/MT:16') + $quiet + @('/XD') + $xd + @('/XF', '*.pyc', '*.tsbuildinfo')

Write-Log 'sync' "$Source -> $Dest$(if ($DryRun) { ' (dry run: nothing is copied or purged)' })"
if (-not $DryRun) { New-Item -ItemType Directory -Force -Path $Dest | Out-Null }
& robocopy.exe @args | Out-Host
# robocopy: 0-7 is success (a bitmask of what it did), 8 and up is failure.
if ($LASTEXITCODE -ge 8) { throw "robocopy failed with exit code $LASTEXITCODE" }
if ($DryRun) { Write-Log 'sync' 'dry run done'; return }

# Windows' own scripts, the modules' too: CRLF.
$own = @(Join-Path $Dest 'scripts')
$own += @(Get-Item -Path (Join-Path $Dest 'engine\*\*\tools') | Where-Object { $_.FullName -notlike '*\node_modules\*' } | ForEach-Object { $_.FullName })
Get-ChildItem -Path $own -File -Recurse -Include '*.ps1', '*.cmd' | ForEach-Object {
    $t = [IO.File]::ReadAllText($_.FullName)
    [IO.File]::WriteAllText($_.FullName, (($t -replace "`r`n", "`n") -replace "`n", "`r`n"), (New-Object Text.UTF8Encoding($false)))
}
Write-Log 'sync' 'done'
