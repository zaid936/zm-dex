# Dev helper: screenshot the running ZM DeX window, optionally after clicking points (x,y relative to the window).
param([string]$Out = 'A:\ZM-DeX\.shot.png', [string]$Clicks = '')
Add-Type @'
using System; using System.Runtime.InteropServices;
public class ZW { [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r); public struct RECT { public int L,T,R,B; }
 [DllImport("user32.dll")] public static extern void mouse_event(int f,int x,int y,int d,int e); [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y); }
'@
Add-Type -AssemblyName System.Drawing
$p = Get-Process electron, 'ZM DeX' -ErrorAction SilentlyContinue | Where-Object MainWindowTitle -eq 'ZM DeX' | Select-Object -First 1
[ZW]::SetForegroundWindow($p.MainWindowHandle) | Out-Null; Start-Sleep -Milliseconds 600
$r = New-Object ZW+RECT; [ZW]::GetWindowRect($p.MainWindowHandle, [ref]$r) | Out-Null
foreach ($c in ($Clicks -split ';' | Where-Object { $_ })) {
    $xy = $c -split ','; [ZW]::SetCursorPos($r.L + [int]$xy[0], $r.T + [int]$xy[1]) | Out-Null; Start-Sleep -Milliseconds 200
    [ZW]::mouse_event(2, 0, 0, 0, 0); [ZW]::mouse_event(4, 0, 0, 0, 0); Start-Sleep -Milliseconds 900
}
[ZW]::SetCursorPos($r.L + 500, $r.T + 20) | Out-Null; Start-Sleep -Milliseconds 700
$bmp = New-Object Drawing.Bitmap ($r.R - $r.L), ($r.B - $r.T); $g = [Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($r.L, $r.T, 0, 0, $bmp.Size); $bmp.Save($Out)
