# Which icon does the Windows taskbar draw for our button, and what makes it follow the theme?
$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class Win {
  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPropertyStore {
    [PreserveSig] int GetCount(out uint c);
    [PreserveSig] int GetAt(uint i, out PROPERTYKEY k);
    [PreserveSig] int GetValue(ref PROPERTYKEY k, out PROPVARIANT v);
    [PreserveSig] int SetValue(ref PROPERTYKEY k, ref PROPVARIANT v);
    [PreserveSig] int Commit();
  }
  [StructLayout(LayoutKind.Sequential, Pack=4)] public struct PROPERTYKEY { public Guid fmtid; public uint pid; }
  [StructLayout(LayoutKind.Sequential)] public struct PROPVARIANT { public ushort vt; public ushort r1, r2, r3; public IntPtr p; public IntPtr p2; }
  [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid riid, out IPropertyStore ps);
  [DllImport("shell32.dll")] public static extern void SHChangeNotify(int e, uint flags, IntPtr a, IntPtr b);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string title);
  public static string SetId(IntPtr hwnd, string id) {
    var iid = typeof(IPropertyStore).GUID; IPropertyStore ps;
    int hr = SHGetPropertyStoreForWindow(hwnd, ref iid, out ps); if (hr != 0) return "no store " + hr.ToString("x");
    var key = new PROPERTYKEY { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
    var v = new PROPVARIANT(); if (id != null) { v.vt = 31; v.p = Marshal.StringToCoTaskMemUni(id); }
    hr = ps.SetValue(ref key, ref v); int hc = ps.Commit(); return "set " + hr.ToString("x") + " commit " + hc.ToString("x");
  }
}
"@
New-Item -ItemType Directory -Force shots | Out-Null
function Shot($name) {
  Start-Sleep 4
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $img = New-Object System.Drawing.Bitmap $b.Width, 48
  [System.Drawing.Graphics]::FromImage($img).CopyFromScreen(0, $b.Height - 48, 0, 0, $img.Size)
  $path = "$PWD\shots\$name.png"; $img.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  Write-Output "SCREENSHOT $name $([Convert]::ToBase64String([IO.File]::ReadAllBytes($path)))"
}
$setup = (Get-ChildItem out\Task-Reminder-Setup-3*.exe).FullName
Start-Process $setup -ArgumentList '/S' -Wait
$dir = "$env:LOCALAPPDATA\Task Reminder"; $exe = "$dir\Task-Reminder.exe"
Set-Content "$dir\Task-Reminder-settings.json" '{"app":"task-reminder","kind":"settings","format":2,"settings":{"theme":"purple","rev":2,"lang":"en"}}' -Encoding ascii
Copy-Item src-tauri\icons\themes\purple.ico "$dir\purple.ico"
function Start-App { $script:app = Start-Process $exe -PassThru; Start-Sleep 12 }
function Stop-App { taskkill /pid $script:app.Id /t /f | Out-Null; Start-Sleep 3 }
$links = @("$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Task Reminder.lnk", "$([Environment]::GetFolderPath('Desktop'))\Task Reminder.lnk")
foreach ($l in $links) { "shortcut $l exists: $(Test-Path $l)" }

Start-App; Shot 'A-as-built'
$h = [Win]::FindWindow([NullString]::Value, 'Task Reminder'); "window $h"
"own identity: $([Win]::SetId($h, 'com.taskreminder.desktop.theme.purple'))"
Shot 'B-own-identity'
"taken away again: $([Win]::SetId($h, $null))"
Shot 'C-identity-removed'
Stop-App

# the shortcuts point at the theme's icon
$ws = New-Object -ComObject WScript.Shell
foreach ($l in $links) { if (Test-Path $l) { $s = $ws.CreateShortcut($l); $s.IconLocation = "$dir\purple.ico,0"; $s.Save() } }
[Win]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)
Start-App; Shot 'D-shortcut-icon-changed'
Stop-App

# no shortcut at all: does the window's own icon show then?
foreach ($l in $links) { if (Test-Path $l) { Remove-Item $l } }
[Win]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)
Start-App; Shot 'E-no-shortcut'
Stop-App
