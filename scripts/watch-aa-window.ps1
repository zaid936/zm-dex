# Dev check: for a few seconds, report whenever Google's car window is visible while it still has its own frame
# (= it would flash on screen by itself instead of appearing inside ZM DeX).
param([int]$Seconds = 15)
Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public class ZW2 {
  public delegate bool EP(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EP f, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", EntryPoint="GetWindowLongPtrW")] public static extern long GetLong(IntPtr h, int i);
  public static IntPtr Find() { IntPtr f = IntPtr.Zero; EnumWindows((h, l) => { var s = new StringBuilder(256); GetWindowText(h, s, 256);
    if (s.ToString().StartsWith("Android Auto - Desktop Head Unit")) { f = h; return false; } return true; }, IntPtr.Zero); return f; }
}
'@
$end = (Get-Date).AddSeconds($Seconds); $flash = 0; $seen = $false; $shownInside = $false
while ((Get-Date) -lt $end) {
  $h = [ZW2]::Find()
  if ($h -ne [IntPtr]::Zero) {
    $seen = $true
    $vis = [ZW2]::IsWindowVisible($h); $framed = (([ZW2]::GetLong($h, -16)) -band 0x00C00000L) -ne 0
    if ($vis -and $framed) { $flash++ }
    if ($vis -and -not $framed) { $shownInside = $true }
  }
  Start-Sleep -Milliseconds 50
}
"window seen: $seen | flashed on its own (samples): $flash | shown inside the app: $shownInside"
