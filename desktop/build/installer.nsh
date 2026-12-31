# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
# electron-builder includes this file in the Windows installer by its name.

# Runs right after the installer has registered the .imageprep files. electron-builder writes the command that opens one
# without quotes around the program's path, and that path has spaces: Windows would first look for a program at the part
# before each space. The command is written again with the quotes, to the class of file the installer has just named.
!macro customInstall
  Push $0
  ReadRegStr $0 SHELL_CONTEXT "Software\Classes\.imageprep" ""
  ${If} $0 != ""
    WriteRegStr SHELL_CONTEXT "Software\Classes\$0\shell\open\command" "" '"$appExe" "%1"'
  ${EndIf}
  Pop $0
!macroend
