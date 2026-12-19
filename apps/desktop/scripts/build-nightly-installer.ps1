# Build and test only on a disposable Windows runner.
$ErrorActionPreference = 'Stop'
if ($env:HOSTED_RUNNER -ne 'github-hosted') { throw 'Requires a GitHub-hosted runner' }
$payload = (Resolve-Path "$PSScriptRoot\..\out\Phaseo Nightly-win32-x64").Path
$output = (Resolve-Path "$PSScriptRoot\..\..\..\artifacts").Path
$setup = Join-Path $env:RUNNER_TEMP 'innosetup-6.7.3.exe'
$compiler = Join-Path $env:RUNNER_TEMP 'inno'
$testDir = Join-Path $env:RUNNER_TEMP 'Test Phaseo Nightly'

function Invoke-Setup([string]$File, [string[]]$Options) {
    $arguments = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART') + $Options
    $process = Start-Process -FilePath $File -ArgumentList $arguments -WindowStyle Hidden -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "$File failed with exit code $($process.ExitCode)" }
}

$url = 'https://github.com/jrsoftware/issrc/releases/download/is-6_7_3/innosetup-6.7.3.exe'
Invoke-WebRequest -Uri $url -OutFile $setup
# Pinned to the Microsoft WinGet manifest for JRSoftware.InnoSetup 6.7.3.
if ((Get-FileHash $setup).Hash -ne '9C73C3BAE7ED48D44112A0F48E66742C00090BDB5BEF71D9D3C056C66E97B732') {
    throw 'Unexpected Inno Setup download'
}
Invoke-Setup $setup @('/CURRENTUSER', '/PORTABLE=1', ('/DIR="{0}"' -f $compiler))
& "$compiler\ISCC.exe" /Q "/DPayload=$payload" "/O$output" "$PSScriptRoot\nightly.iss"
if ($LASTEXITCODE -ne 0) { throw 'Installer compilation failed' }

$installer = Join-Path $output 'Phaseo-Nightly-Windows-x64-Setup.exe'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Phaseo Nightly.lnk'
$registration = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\app.phaseo.desktop.nightly_is1'
foreach ($attempt in 1..2) {
    Invoke-Setup $installer @(('/DIR="{0}"' -f $testDir))
    foreach ($file in 'Phaseo Nightly.exe', 'resources\app.asar') {
        if ((Get-FileHash "$testDir\$file").Hash -ne (Get-FileHash "$payload\$file").Hash) {
            throw "Installed file differs from the Electron build: $file"
        }
    }
    if (!(Test-Path $shortcut) -or (Get-ItemPropertyValue $registration DisplayVersion) -ne $env:NIGHTLY_VERSION) {
        throw "Missing shortcut or incorrect version after install $attempt"
    }
}
Invoke-Setup "$testDir\unins000.exe" @()
if ((Test-Path "$testDir\Phaseo Nightly.exe") -or (Test-Path $shortcut) -or (Test-Path $registration)) {
    throw 'Uninstall left the app, shortcut or registration behind'
}
