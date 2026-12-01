; Inno Setup script for OM PDF Reader.
;   ISCC.exe packaging\om-reader.iss /DAppVersion=3.0.2
;
; Small setup file: it installs a per-user copy (no admin prompt), lets the user choose the folder
; in the wizard, then downloads the app payload from the matching GitHub release, unpacks it into
; that folder and starts the reader. Nothing about the app itself is embedded here, so the file the
; user downloads stays a couple of megabytes.
;
;   /payload=<path to .zip>   install from a local payload instead of the release (used by CI)

#define AppName "OM PDF Reader"
#ifndef AppVersion
  #define AppVersion "3.0.2"
#endif
#define AppPublisher "OM Reader"
#define AppExe "OM PDF Reader.exe"
#define ProjectRoot AddBackslash(SourcePath) + ".."

[Setup]
AppId={{8E1F2C64-4D43-4D2E-9C1B-7A6B1E3D52A1}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppPublisher}
DefaultDirName={localappdata}\Programs\OM PDF Reader
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#ProjectRoot}\dist\installer
OutputBaseFilename=OM-PDF-Reader-{#AppVersion}-setup
SetupIconFile={#ProjectRoot}\Code\om-reader.ico
UninstallDisplayIcon={app}\{#AppExe}
UninstallDisplayName={#AppName}
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no
MinVersion=10.0
DisableWelcomePage=no
; The app files arrive from the payload, so there is no install size to advertise up front.
Uninstallable=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Shortcuts:"
Name: "startmenu"; Description: "Create a Start menu shortcut"; GroupDescription: "Shortcuts:"; Flags: checkedonce

[Files]
; Offline WebView2 bootstrapper, fetched during the CI build; run only if the runtime is missing.
Source: "{#ProjectRoot}\packaging\cache\MicrosoftEdgeWebView2Setup.exe"; DestDir: "{tmp}"; Flags: deleteafterinstall skipifsourcedoesntexist

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: startmenu
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Run]
Filename: "{tmp}\MicrosoftEdgeWebView2Setup.exe"; Parameters: "/silent /install"; StatusMsg: "Installing the Microsoft Edge WebView2 runtime..."; Flags: waituntilterminated skipifdoesntexist; Check: NeedsWebView2
Filename: "{app}\{#AppExe}"; Description: "Start {#AppName}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; Only the payload files are removed; Data (PDF index, annotations, hub database) is created by
; the app at runtime and deliberately survives an uninstall.
Type: files; Name: "{app}\{#AppExe}"
Type: filesandordirs; Name: "{app}\_internal"

[Code]
const
  WebView2Client = 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';

function WebView2Version(Root: Integer): String;
begin
  Result := '';
  if not RegQueryStringValue(Root, WebView2Client, 'pv', Result) then
    Result := '';
end;

function NeedsWebView2: Boolean;
begin
  Result := (WebView2Version(HKLM) = '') and (WebView2Version(HKCU) = '');
end;

function PayloadUrl: String;
begin
  Result := 'https://github.com/far-creates/OM-Reader/releases/download/v{#AppVersion}/OM-PDF-Reader-{#AppVersion}.zip';
end;

procedure DownloadPayload(const Url, Dest: String);
var
  Http: Variant;
  Stream: Variant;
begin
  Http := CreateOleObject('WinHttp.WinHttpRequest.5.1');
  Http.Open('GET', Url, False);
  Http.Send;
  if Http.Status <> 200 then
    RaiseException(Format('HTTP %d', [Http.Status]));
  Stream := CreateOleObject('ADODB.Stream');
  Stream.Type := 1;
  Stream.Open;
  Stream.Write(Http.ResponseBody);
  Stream.SaveToFile(Dest, 2);
  Stream.Close;
end;

function FetchPayload(Dest: String): Boolean;
var
  Local: String;
  Attempt: Integer;
begin
  Local := ExpandConstant('{param:payload|}');
  if Local <> '' then
  begin
    Result := FileCopy(Local, Dest, False);
    Exit;
  end;
  Result := False;
  for Attempt := 1 to 3 do
  begin
    try
      DownloadPayload(PayloadUrl, Dest);
      Result := True;
      Exit;
    except
      Result := False;
    end;
  end;
end;

procedure UnpackPayload();
var
  Zip, Target, Command: String;
  ResultCode: Integer;
begin
  Zip := ExpandConstant('{tmp}\om-reader-payload.zip');
  Target := ExpandConstant('{app}');
  WizardForm.StatusLabel.Caption := 'Unpacking {#AppName}...';
  Command := '-xf "' + Zip + '" -C "' + Target + '"';
  // tar.exe ships with Windows 10 1803+ and unpacks zip archives.
  if (not Exec(ExpandConstant('{sys}\tar.exe'), Command, '', SW_HIDE, ewWaitUntilTerminated, ResultCode))
     or (ResultCode <> 0) or (not FileExists(Target + '\{#AppExe}')) then
  begin
    MsgBox('The downloaded files could not be unpacked into:' + #13#10 + Target + #13#10#13#10 +
           'Close other copies of {#AppName}, then run setup again.', mbCriticalError, MB_OK);
    Abort;
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    WizardForm.StatusLabel.Caption := 'Downloading {#AppName}...';
    if not FetchPayload(ExpandConstant('{tmp}\om-reader-payload.zip')) then
    begin
      MsgBox('The {#AppName} files could not be downloaded.' + #13#10#13#10 +
             'Check your internet connection and run setup again. The files can also be fetched by hand from:' + #13#10 +
             PayloadUrl, mbCriticalError, MB_OK);
      Abort;
    end;
    UnpackPayload();
  end;
end;
