[Setup]
AppId=app.phaseo.desktop.nightly
AppName=Phaseo Nightly
AppVersion={#GetEnv("NIGHTLY_VERSION")}
AppPublisher=Phaseo
AppPublisherURL=https://phaseo.app
DefaultDirName={localappdata}\Programs\Phaseo Nightly
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
DisableProgramGroupPage=yes
DisableDirPage=yes
WizardStyle=modern
SetupIconFile=..\assets\icon-development.ico
UninstallDisplayIcon={app}\Phaseo Nightly.exe
OutputBaseFilename=Phaseo-Nightly-Windows-x64-Setup
Compression=lzma2/fast
SolidCompression=yes
RestartApplications=no

[Files]
Source: "{#Payload}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userprograms}\Phaseo Nightly"; Filename: "{app}\Phaseo Nightly.exe"; AppUserModelID: "app.phaseo.desktop.nightly"

[Run]
Filename: "{app}\Phaseo Nightly.exe"; Description: "Launch Phaseo Nightly"; Flags: nowait postinstall skipifsilent
