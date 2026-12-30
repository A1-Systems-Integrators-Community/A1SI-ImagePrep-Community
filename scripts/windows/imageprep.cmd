@echo off
rem SPDX-License-Identifier: Apache-2.0
rem SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
rem SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

rem Runs imageprep.ps1 (the Windows counterpart of the Makefile) under this process's execution policy only.
pushd "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0imageprep.ps1" %*
set RC=%ERRORLEVEL%
popd
exit /b %RC%
