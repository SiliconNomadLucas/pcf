param(
    [string]$Python = ""
)
$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $PSScriptRoot
if (-not $Python) {
    $Python = (Get-Command python -ErrorAction Stop).Source
}
& $Python -m PyInstaller --noconfirm --clean --onefile --windowed `
    --name "PFC Desktop" `
    --icon "pfc.ico" `
    --collect-all customtkinter `
    --hidden-import pystray._win32 `
    --hidden-import PIL._tkinter_finder `
    pfc_desktop_app.py
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$exe = Join-Path $PSScriptRoot "dist\PFC Desktop.exe"
if (Test-Path -LiteralPath $exe) {
    $info = Get-Item -LiteralPath $exe
    Write-Output "Built: $($info.FullName) ($($info.Length) bytes)"
}