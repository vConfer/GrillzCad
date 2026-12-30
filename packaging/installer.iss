; Inno Setup recipe: ISCC packaging\installer.iss   (needs dist\GrandCouerCAD from PyInstaller)
#define Version "0.7.0"
[Setup]
AppId={{6E0D2C1B-7A53-4E0C-9B3B-6C1D8C2C5A17}
AppName=Grand Couer CAD
AppVersion={#Version}
DefaultDirName={autopf}\Grand Couer CAD
DisableProgramGroupPage=yes
; for this user alone, so no administrator password is needed
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\dist
OutputBaseFilename=GrandCouerCAD-Setup
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\GrandCouerCAD.exe
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
CloseApplications=force
[Tasks]
Name: desktopicon; Description: "Put an icon on the desktop"
[InstallDelete]
Type: filesandordirs; Name: "{app}\_internal"
[Files]
Source: "..\dist\GrandCouerCAD\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion
[Icons]
Name: "{autoprograms}\Grand Couer CAD"; Filename: "{app}\GrandCouerCAD.exe"
Name: "{autodesktop}\Grand Couer CAD"; Filename: "{app}\GrandCouerCAD.exe"; Tasks: desktopicon
[Run]
Filename: "{app}\GrandCouerCAD.exe"; Description: "Start Grand Couer CAD"; Flags: nowait postinstall skipifsilent
; Projects in the user's GrandCouerCAD folder are never touched by the uninstaller.
