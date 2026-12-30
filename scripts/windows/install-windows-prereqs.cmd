@echo off
rem SPDX-License-Identifier: Apache-2.0
rem SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
rem SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

rem Runs install-windows-prereqs.ps1 under the execution policy of this process only (nothing permanent changes).
pushd "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-windows-prereqs.ps1" %*
set RC=%ERRORLEVEL%
popd
exit /b %RC%
