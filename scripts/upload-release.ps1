# Builds the installer (no publish) and uploads it to an existing GitHub release with gh (steadier for big files).
param([string]$Tag = 'v1.0.0')
Set-Location 'A:\ZM-DeX'
$env:GH_CONFIG_DIR = 'A:\Tools\gh-config'
$gh = 'A:\Tools\gh\bin\gh.exe'
$env:ELECTRON_BUILDER_CACHE = 'A:\ClaudeData\electron-builder-cache'
Remove-Item dist -Recurse -Force -ErrorAction SilentlyContinue
npx electron-builder --win --publish never 2>&1 | Select-Object -Last 3
$v = $Tag.TrimStart('v')
$files = @("dist\ZM-DeX-Setup-$v.exe", "dist\ZM-DeX-Setup-$v.exe.blockmap", 'dist\latest.yml')
$files | ForEach-Object { "{0}  {1}" -f $_, (Test-Path $_) }
for ($i = 1; $i -le 3; $i++) {
    & $gh release upload $Tag @files -R zaid936/zm-dex --clobber
    if ($LASTEXITCODE -eq 0) { 'UPLOAD_OK'; break }
    "upload attempt $i failed"; Start-Sleep 5
}
$j = & $gh release view $Tag -R zaid936/zm-dex --json assets | ConvertFrom-Json
$j.assets | ForEach-Object { "{0}  {1}  {2}" -f $_.name, $_.size, $_.state }
