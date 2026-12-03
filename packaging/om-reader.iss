; Inno Setup script for OM PDF Reader (PDF reader + research hub in one app).
;   ISCC.exe packaging\om-reader.iss /DAppVersion=3.0.3
;
; One window, one decision: the install folder, then Install. Every other wizard page is disabled,
; so the wizard never asks for a group name, tasks, licence or a restart confirmation.
;
; The setup file stays small: after the folder is confirmed it downloads the app payload from the
; matching GitHub release, unpacks it into that folder and starts the app.
;
;   /payload=<path to .zip>   install from a local payload instead of the release (used by CI)

#define AppName "OM PDF Reader"
#ifndef AppVersion
  #define AppVersion "3.0.3"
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
PrivilegesRequired=lowest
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
; One page only: our own folder page. No welcome, destination, ready, tasks or finished pages.
DisableWelcomePage=yes
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
DisableFinishedPage=yes
DisableReadyMemo=yes
Uninstallable=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
; Offline WebView2 bootstrapper, fetched during the CI build; run only if the runtime is missing.
Source: "{#ProjectRoot}\packaging\cache\MicrosoftEdgeWebView2Setup.exe"; DestDir: "{tmp}"; Flags: deleteafterinstall skipifsourcedoesntexist

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"

[Run]
Filename: "{tmp}\MicrosoftEdgeWebView2Setup.exe"; Parameters: "/silent /install"; StatusMsg: "Installing the Microsoft Edge WebView2 runtime..."; Flags: waituntilterminated skipifdoesntexist; Check: NeedsWebView2

[UninstallDelete]
; Only the payload files are removed; Data (PDF index, annotations, hub database) is created by
; the app at runtime and deliberately survives an uninstall.
Type: files; Name: "{app}\{#AppExe}"
Type: filesandordirs; Name: "{app}\_internal"

[Code]
const
  WebView2Client = 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';

var
  DirPage: TInputDirWizardPage;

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

function OnPayloadProgress(const Url, FileName: String; const Progress, ProgressMax: Int64): Boolean;
begin
  Result := True;
end;

function FetchPayload(Dest: String): Boolean;
var
  Local, Downloaded: String;
begin
  Local := ExpandConstant('{param:payload|}');
  if Local <> '' then
  begin
    Result := CopyFile(Local, Dest, False);
    Exit;
  end;
  Result := False;
  try
    // Built-in downloader (Inno 6.1+): HTTPS, redirects and proxy handled for us.
    DownloadTemporaryFile(PayloadUrl, 'om-reader-payload.zip', '', @OnPayloadProgress);
    Downloaded := ExpandConstant('{tmp}\om-reader-payload.zip');
    if CompareText(Downloaded, Dest) = 0 then
      Result := FileExists(Dest)
    else
      Result := CopyFile(Downloaded, Dest, False);
  except
    Result := False;
  end;
end;

procedure InitializeWizard;
begin
  // The only page: where it goes. Every other wizard page is disabled in [Setup].
  DirPage := CreateInputDirPage(wpWelcome,
    'Install {#AppName} {#AppVersion}',
    'The PDF reader and the research hub install together as one app. Choose the folder, then press Install.',
    'Your PDFs, notes and hub database stay in a Data folder inside this location. The app files (about 90 MB) are downloaded during setup.',
    False, 'OM PDF Reader');
  DirPage.Add('Install location');
  // The folder comes from /DIR when setup runs silently, and the page only drives it interactively.
  DirPage.Values[0] := ExpandConstant('{param:DIR|{localappdata}\Programs\OM PDF Reader}');
  WizardForm.DirEdit.Text := DirPage.Values[0];

  WizardForm.NextButton.Caption := 'Install';
  WizardForm.BackButton.Visible := False;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  // Inno restores its own button captions on every page change, so set ours here as well.
  if CurPageID = DirPage.ID then
    WizardForm.NextButton.Caption := 'Install';
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if CurPageID = DirPage.ID then
  begin
    if Trim(DirPage.Values[0]) = '' then
    begin
      MsgBox('Choose an install folder first.', mbError, MB_OK);
      Result := False;
      Exit;
    end;
    // {app} comes from the wizard's destination edit, which this page does not show.
    WizardForm.DirEdit.Text := Trim(DirPage.Values[0]);
  end;
end;

procedure UnpackPayload();
var
  Zip, Target, Command: String;
  ResultCode: Integer;
begin
  Zip := ExpandConstant('{tmp}\om-reader-payload.zip');
  Target := ExpandConstant('{app}');
  if not WizardSilent then
    WizardForm.StatusLabel.Caption := 'Unpacking {#AppName}...';

  // The folder can be empty this early (nothing else in [Files] writes to {app}), and tar does
  // not create its -C directory, so make sure it exists before unpacking.
  if not ForceDirectories(Target) then
    Log('Cannot create the install folder: ' + Target);

  // tar.exe ships with Windows 10 1803+ and unpacks zip archives.
  Command := '-xf "' + Zip + '" -C "' + Target + '"';
  Log('Unpacking: ' + ExpandConstant('{sys}\tar.exe') + ' ' + Command);
  if Exec(ExpandConstant('{sys}\tar.exe'), Command, '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
    Log('tar.exe exit code: ' + IntToStr(ResultCode))
  else
    Log('tar.exe could not be started');

  // Fallback for the rare machine where tar.exe is missing or refuses the archive.
  if not FileExists(Target + '\{#AppExe}') then
  begin
    Log('tar left no app executable; retrying with PowerShell Expand-Archive');
    Command := '-NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath ''' + Zip +
               ''' -DestinationPath ''' + Target + ''' -Force"';
    if Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), Command, '',
            SW_HIDE, ewWaitUntilTerminated, ResultCode) then
      Log('powershell exit code: ' + IntToStr(ResultCode))
    else
      Log('powershell could not be started');
  end;

  if not FileExists(Target + '\{#AppExe}') then
  begin
    MsgBox('The downloaded files could not be unpacked into:' + #13#10 + Target + #13#10#13#10 +
           'Close other copies of {#AppName}, then run setup again.', mbCriticalError, MB_OK);
    Abort;
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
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

  // The finished page is disabled, so start the app from here.
  if (CurStep = ssDone) and (not WizardSilent) then
    Exec(ExpandConstant('{app}\{#AppExe}'), '', ExpandConstant('{app}'), SW_SHOWNORMAL, ewNoWait, ResultCode);
end;
