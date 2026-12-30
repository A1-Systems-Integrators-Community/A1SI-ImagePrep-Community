# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
# Shared helpers for the Windows scripts (dot-sourced). Pure ASCII, PowerShell 5.1 compatible.

$ErrorActionPreference = 'Stop'

function Write-Log { param([string]$Tag, [string]$Message) Write-Host "[$Tag] $Message" -ForegroundColor Cyan }

# A new shell inherits the PATH it started with; tools installed since (winget) are in the registry's.
function Update-SessionPath {
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user = [Environment]::GetEnvironmentVariable('Path', 'User')
    $extra = @("$env:LOCALAPPDATA\Microsoft\WinGet\Links", "$env:ProgramFiles\nodejs", "$env:ProgramFiles\Git\cmd")
    $env:Path = (@($machine, $user) + $extra | Where-Object { $_ }) -join ';'
}

# Runs a native command and stops on a non-zero exit. npm and npx are .cmd files: call them by that name.
function Invoke-Native {
    param([string]$File, [string[]]$Arguments = @())
    & $File @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$File $($Arguments -join ' ') failed with exit code $LASTEXITCODE" }
}
