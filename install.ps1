# Purpose: Install or update Token Analytics (token-analytics) in the current user's Antigravity plugins directory.
# Usage:   irm https://raw.githubusercontent.com/abosstt/antigravity-token-analytics/main/install.ps1 | iex
#          or run locally from a cloned repository folder.
# Target:  $env:USERPROFILE\.gemini\config\plugins\token-analytics
# Safety:  No admin rights required. Overwrites plugin code idempotently while preserving sidecar_data (pricing.json, update preferences, and backups). Requires Node.js >= 22.

$ErrorActionPreference = 'Stop'

$Repo = 'abosstt/antigravity-token-analytics'
$TargetDir = Join-Path $HOME '.gemini\config\plugins\token-analytics'
$PluginsRoot = Split-Path -Parent $TargetDir
$RuntimeItems = @('plugin.json', 'README.md', 'assets', 'sidecars')

Write-Host ''
Write-Host '[Token Analytics] Installing / updating Antigravity plugin...' -ForegroundColor Cyan

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  throw 'Node.js was not found. Please install Node.js 22 or newer first.'
}
$nodeMajor = [int]((& node -e "console.log(process.versions.node.split('.')[0])").Trim())
if ($nodeMajor -lt 22) {
  throw "Node.js v$nodeMajor detected, but Node.js >= 22 is required (for built-in node:sqlite)."
}

$localPluginDir = $null
if ($PSScriptRoot -and (Test-Path (Join-Path $PSScriptRoot 'plugin\plugin.json'))) {
  $localPluginDir = Join-Path $PSScriptRoot 'plugin'
} elseif (Test-Path (Join-Path (Get-Location).Path 'plugin\plugin.json')) {
  $localPluginDir = Join-Path (Get-Location).Path 'plugin'
}

$tempRoot = $null
try {
  $srcRoot = $localPluginDir
  if (-not $srcRoot) {
    $tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("ta-install-" + [System.Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tempRoot -Force | Out-Null
    $zipPath = Join-Path $tempRoot 'package.zip'
    $extractDir = Join-Path $tempRoot 'extracted'

    $downloadUrl = $null
    try {
      $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers @{ Accept = 'application/vnd.github+json'; 'User-Agent' = 'antigravity-token-analytics-installer' } -TimeoutSec 12
      if ($rel.assets) {
        $asset = $rel.assets | Where-Object { $_.name -match '\.zip$' } | Select-Object -First 1
        if ($asset -and $asset.browser_download_url) { $downloadUrl = $asset.browser_download_url }
      }
      if (-not $downloadUrl -and $rel.tag_name) {
        $downloadUrl = "https://codeload.github.com/$Repo/zip/refs/tags/$($rel.tag_name)"
      }
    } catch {
      # Fallback to main branch archive if no release tag exists yet.
    }
    if (-not $downloadUrl) {
      $downloadUrl = "https://codeload.github.com/$Repo/zip/refs/heads/main"
    }

    Write-Host "[Token Analytics] Downloading: $downloadUrl"
    Invoke-WebRequest -Uri $downloadUrl -OutFile $zipPath -TimeoutSec 30 -UseBasicParsing
    Expand-Archive -Path $zipPath -DestinationPath $extractDir -Force

    $manifestFile = Get-ChildItem -Path $extractDir -Filter 'plugin.json' -Recurse | Where-Object {
      try { (Get-Content $_.FullName -Raw -Encoding UTF8 | ConvertFrom-Json).name -eq 'token-analytics' } catch { $false }
    } | Select-Object -First 1
    if (-not $manifestFile) {
      throw 'Downloaded archive does not contain a valid token-analytics plugin.json.'
    }
    $srcRoot = $manifestFile.DirectoryName
  } else {
    Write-Host "[Token Analytics] Installing from local directory: $srcRoot"
  }

  New-Item -ItemType Directory -Path $PluginsRoot -Force | Out-Null
  if (Test-Path $TargetDir) {
    Remove-Item -Path $TargetDir -Recurse -Force
  }
  New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null

  foreach ($item in $RuntimeItems) {
    $srcItem = Join-Path $srcRoot $item
    if (Test-Path $srcItem) {
      Copy-Item -Path $srcItem -Destination (Join-Path $TargetDir $item) -Recurse -Force
    }
  }

  Write-Host "[Success] Token Analytics installed to: $TargetDir" -ForegroundColor Green
  Write-Host 'Next step: Restart Antigravity or toggle Token Analytics off and back on in Plugins Manager.'
} finally {
  if ($tempRoot -and (Test-Path $tempRoot)) {
    Remove-Item -Path $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}
