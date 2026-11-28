# Publishes a new version to GitHub Releases. Installed copies of ZM DeX see it and update themselves.
#   powershell -ExecutionPolicy Bypass -File scripts\release.ps1 -Version 1.0.1 -Notes "What changed"
param([Parameter(Mandatory)][string]$Version, [string]$Notes = '')
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot)
$env:GH_CONFIG_DIR = 'A:\Tools\gh-config'
$gh = 'A:\Tools\gh\bin\gh.exe'
$env:GH_TOKEN = (& $gh auth token).Trim()
$env:ELECTRON_BUILDER_CACHE = 'A:\ClaudeData\electron-builder-cache'

# set the version in package.json
$pkgPath = 'package.json'
$pkg = Get-Content $pkgPath -Raw
$pkg = $pkg -replace '"version":\s*"[^"]+"', ('"version": "' + $Version + '"')
[IO.File]::WriteAllText((Resolve-Path $pkgPath), $pkg, (New-Object Text.UTF8Encoding $false))

Remove-Item dist -Recurse -Force -ErrorAction SilentlyContinue
npx electron-builder --win --publish always
if ($LASTEXITCODE -ne 0) { throw 'build/publish failed' }

if ($Notes) { & $gh release edit "v$Version" --notes $Notes }
git add -A; git commit -m "Release v$Version" | Out-Null; git tag -f "v$Version"; git push; git push -f origin "v$Version"
Write-Host "Published v$Version" -ForegroundColor Green
