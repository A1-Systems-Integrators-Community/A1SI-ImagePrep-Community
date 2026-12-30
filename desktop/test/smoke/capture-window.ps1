# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

# Captures one window of this app, and nothing else on the screen: by its handle, cropped to the visible frame.
# With -Screen it copies that rectangle of the screen instead, for a native pop-up menu the window does not hold.
param([Parameter(Mandatory)][long]$Hwnd, [Parameter(Mandatory)][string]$Out, [switch]$Screen, [switch]$Escape)
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class Win {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  public struct RECT { public int L, T, R, B; }
}
"@
[Win]::SetProcessDPIAware() | Out-Null
$h = [IntPtr]$Hwnd
$whole = New-Object Win+RECT
[Win]::GetWindowRect($h, [ref]$whole) | Out-Null
$seen = New-Object Win+RECT
# DWMWA_EXTENDED_FRAME_BOUNDS: the frame as drawn, without the invisible resize border
if ([Win]::DwmGetWindowAttribute($h, 9, [ref]$seen, 16) -ne 0) { $seen = $whole }
$w = $seen.R - $seen.L; $ht = $seen.B - $seen.T
$bmp = New-Object System.Drawing.Bitmap($w, $ht)
if ($Screen) {
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($seen.L, $seen.T, 0, 0, (New-Object System.Drawing.Size($w, $ht)))
  $g.Dispose()
} else {
  $full = New-Object System.Drawing.Bitmap(($whole.R - $whole.L), ($whole.B - $whole.T))
  $g = [System.Drawing.Graphics]::FromImage($full)
  $dc = $g.GetHdc()
  [Win]::PrintWindow($h, $dc, 2) | Out-Null
  $g.ReleaseHdc($dc); $g.Dispose()
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.DrawImage($full, 0, 0, (New-Object System.Drawing.Rectangle(($seen.L - $whole.L), ($seen.T - $whole.T), $w, $ht)), [System.Drawing.GraphicsUnit]::Pixel)
  $g.Dispose(); $full.Dispose()
}
$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
if ($Escape) { [System.Windows.Forms.SendKeys]::SendWait('{ESC}') }
Write-Output "$w x $ht"
