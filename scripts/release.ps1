# Publishes a new version. Installed copies of ZM DeX find it within a few hours (or on "Check for updates")
# and update themselves. The download link stays the same:
#   https://github.com/zaid936/zm-dex/releases/latest/download/ZM-DeX-Setup.exe
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts\release.ps1 -Version 1.0.1 -NotesAr "..." -NotesEn "..."
param([Parameter(Mandatory)][string]$Version, [string]$NotesAr = '', [string]$NotesEn = '')
Set-Location (Split-Path $PSScriptRoot)
$env:GH_CONFIG_DIR = 'A:\Tools\gh-config'
$gh = 'A:\Tools\gh\bin\gh.exe'
$env:ELECTRON_BUILDER_CACHE = 'A:\ClaudeData\electron-builder-cache'
$repo = 'zaid936/zm-dex'

# 1) version in package.json
$pkg = Get-Content package.json -Raw
$pkg = $pkg -replace '"version":\s*"[^"]+"', ('"version": "' + $Version + '"')
[IO.File]::WriteAllText((Resolve-Path package.json), $pkg, (New-Object Text.UTF8Encoding $false))

# 2) build (no publish: electron-builder's own upload kept failing on the big file)
Remove-Item dist -Recurse -Force -ErrorAction SilentlyContinue
npx electron-builder --win --publish never
if ($LASTEXITCODE -ne 0) { throw 'build failed' }
$files = 'dist\ZM-DeX-Setup.exe', 'dist\ZM-DeX-Setup.exe.blockmap', 'dist\latest.yml'
foreach ($f in $files) { if (-not (Test-Path $f)) { throw "missing $f" } }

# 3) commit + tag, then the release with its files
git add -A; git commit -q -m "Release v$Version"; git tag -f "v$Version"; git push -q; git push -q -f origin "v$Version"
$link = "https://github.com/$repo/releases/latest/download/ZM-DeX-Setup.exe"
$notes = "## ⬇️ [اضغط هنا لتنزيل البرنامج · Click here to download]($link)`n`n### العربية`n$NotesAr`n`n### English`n$NotesEn"
$nf = New-TemporaryFile; [IO.File]::WriteAllText($nf, $notes, (New-Object Text.UTF8Encoding $false))
# create it as a draft first: installed apps only see it after every file is uploaded
& $gh release create "v$Version" -R $repo --title "ZM DeX $Version" --notes-file $nf --draft
$ok = $false
for ($i = 1; $i -le 3; $i++) {
    & $gh release upload "v$Version" @files -R $repo --clobber
    if ($LASTEXITCODE -eq 0) { $ok = $true; break }
    Start-Sleep 5
}
if (-not $ok) { throw 'upload failed - the release is still a hidden draft' }
& $gh release edit "v$Version" -R $repo --draft=false --latest
(& $gh release view "v$Version" -R $repo --json assets | ConvertFrom-Json).assets | ForEach-Object { "{0}  {1}" -f $_.name, $_.size }
Write-Host "Published v$Version" -ForegroundColor Green
