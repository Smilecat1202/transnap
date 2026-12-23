# Temporary diagnostic: enumerate every top-level window owned by transnap and
# print its geometry/visibility so the white-block and re-show issues can be
# pinned to a concrete HWND. Safe to delete after the bug is fixed.
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class WinDiag {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern int GetClassName(IntPtr hWnd, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] public static extern IntPtr GetWindowLongPtrW(IntPtr hWnd, int index);
}
"@

$targetPids = (Get-Process -Name transnap -ErrorAction SilentlyContinue).Id
if (-not $targetPids) {
    Write-Output "No transnap process found."
    return
}

$rows = New-Object System.Collections.ArrayList
$callback = [WinDiag+EnumWindowsProc]{
    param($hWnd, $lParam)
    $procId = 0
    [void][WinDiag]::GetWindowThreadProcessId($hWnd, [ref]$procId)
    if ($targetPids -contains $procId) {
        $title = New-Object System.Text.StringBuilder 256
        [void][WinDiag]::GetWindowText($hWnd, $title, 256)
        $class = New-Object System.Text.StringBuilder 256
        [void][WinDiag]::GetClassName($hWnd, $class, 256)
        $rect = New-Object WinDiag+RECT
        [void][WinDiag]::GetWindowRect($hWnd, [ref]$rect)
        $visible = [WinDiag]::IsWindowVisible($hWnd)
        $exStyle = [WinDiag]::GetWindowLongPtrW($hWnd, -20).ToInt64()
        [void]$rows.Add([PSCustomObject]@{
            HWND    = ("0x{0:X}" -f $hWnd.ToInt64())
            Visible = $visible
            Topmost = (($exStyle -band 0x8) -ne 0)
            Layered = (($exStyle -band 0x80000) -ne 0)
            ExStyle = ("0x{0:X}" -f $exStyle)
            Left    = $rect.Left
            Top     = $rect.Top
            Width   = $rect.Right - $rect.Left
            Height  = $rect.Bottom - $rect.Top
            Class   = $class.ToString()
            Title   = $title.ToString()
        })
    }
    return $true
}

[void][WinDiag]::EnumWindows($callback, [IntPtr]::Zero)
$rows | Format-Table -AutoSize
