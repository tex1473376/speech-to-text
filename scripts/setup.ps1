# setup.ps1 - One-time install: download portable tools + Whisper model, create folders and the C:\oag_exp junction.
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 [-Force]
# Internet is needed only during this step. The app itself runs fully offline afterwards.
[CmdletBinding()]
param([switch]$Force)

$ErrorActionPreference = 'Stop'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }

$Root = Split-Path -Parent $PSScriptRoot
$DlDir = Join-Path $Root '_dl'
$FfmpegUrl = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip'
$WhisperUrl = 'https://github.com/ggerganov/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip'
$ModelUrl = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-q5_0.bin'
$ModelName = 'ggml-large-v3-q5_0.bin'
$Junction = 'C:\oag_exp'

function Get-WithRetry([string]$Url, [string]$Dest) {
  Write-Host "Downloading $Url"
  for ($i = 1; $i -le 3; $i++) {
    try {
      Invoke-WebRequest -Uri $Url -OutFile $Dest -UseBasicParsing
      return
    } catch {
      if ($i -eq 3) { throw }
      Write-Host "  retry $i in 5s ..."
      Start-Sleep -Seconds 5
    }
  }
}

function Ensure-Download([string]$Url, [string]$Dest) {
  if ((Test-Path $Dest) -and -not $Force) {
    $len = (Get-Item $Dest).Length
    if ($len -gt 0) { Write-Host "OK (exists): $Dest"; return }
  }
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Dest) | Out-Null
  Get-WithRetry $Url $Dest
  Write-Host "OK: $Dest ($([math]::Round((Get-Item $Dest).Length/1MB,1)) MB)"
}

Write-Host '=== OAG Speech-to-Text prototype - setup ==='
Write-Host "Project folder: $Root"

# 1) Node.js is the only system dependency
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host ''
  Write-Host 'Node.js was not found. Install Node.js 20+ (LTS) from https://nodejs.org then run this script again.'
  exit 1
}
Write-Host "Node: $(node --version)"

# 2) Folders
foreach ($d in @('bin\ffmpeg\bin', 'bin\whisper', 'models', '_dl', 'data\jobs', 'input', 'work', 'output', 'logs')) {
  New-Item -ItemType Directory -Force -Path (Join-Path $Root $d) | Out-Null
}

# 3) ffmpeg (portable build from BtbN)
$ffmpegExe = Join-Path $Root 'bin\ffmpeg\bin\ffmpeg.exe'
if ((-not (Test-Path $ffmpegExe)) -or $Force) {
  $zip = Join-Path $DlDir 'ffmpeg.zip'
  Ensure-Download $FfmpegUrl $zip
  $tmp = Join-Path $DlDir 'ffmpeg-extract'
  if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
  Expand-Archive -Path $zip -DestinationPath $tmp -Force
  $found = Get-ChildItem $tmp -Recurse -Filter 'ffmpeg.exe' | Select-Object -First 1
  if (-not $found) { throw 'ffmpeg.exe not found inside the downloaded archive.' }
  $srcBin = $found.DirectoryName
  foreach ($f in @('ffmpeg.exe', 'ffprobe.exe', 'ffplay.exe')) {
    $s = Join-Path $srcBin $f
    if (Test-Path $s) { Copy-Item $s (Join-Path $Root "bin\ffmpeg\bin\$f") -Force }
  }
  Remove-Item $tmp -Recurse -Force
}
Write-Host "ffmpeg: $ffmpegExe"

# 4) whisper.cpp (b5907, Windows x64) - same build used for testing
$whisperExe = Join-Path $Root 'bin\whisper\whisper-cli.exe'
if ((-not (Test-Path $whisperExe)) -or $Force) {
  $zip = Join-Path $DlDir 'whisper-bin-x64.zip'
  Ensure-Download $WhisperUrl $zip
  $tmp = Join-Path $DlDir 'whisper-extract'
  if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
  Expand-Archive -Path $zip -DestinationPath $tmp -Force
  $found = Get-ChildItem $tmp -Recurse -Filter 'whisper-cli.exe' | Select-Object -First 1
  if (-not $found) { throw 'whisper-cli.exe not found inside the downloaded archive.' }
  $srcDir = $found.DirectoryName
  Get-ChildItem $srcDir -Filter '*.exe' | Copy-Item -Destination (Join-Path $Root 'bin\whisper') -Force
  Get-ChildItem $srcDir -Filter '*.dll' | Copy-Item -Destination (Join-Path $Root 'bin\whisper') -Force
  Remove-Item $tmp -Recurse -Force
}
Write-Host "whisper-cli: $whisperExe"

# 5) Whisper model (large-v3 q5_0, ~1.0 GB) - the main download, may take a while
$modelPath = Join-Path $Root "models\$ModelName"
Ensure-Download $ModelUrl $modelPath
$modelMB = (Get-Item $modelPath).Length / 1MB
if ($modelMB -lt 800) { throw "Model file looks too small ($([math]::Round($modelMB,1)) MB). Delete it and run setup again." }
Write-Host "Model: $modelPath ($([math]::Round($modelMB,1)) MB)"

# 6) ASCII junction so tools work when the project path contains non-ASCII (Thai) characters
if (Test-Path $Junction) {
  Write-Host "Junction already exists: $Junction"
} else {
  try {
    New-Item -ItemType Junction -Path $Junction -Target $Root | Out-Null
    Write-Host "Junction created: $Junction -> $Root"
  } catch {
    Write-Host ''
    Write-Host "Could not create $Junction (creating items at C:\ root may need an elevated PowerShell)."
    Write-Host "Re-run this script from an elevated PowerShell, or create it manually:"
    Write-Host "  cmd /c mklink /J C:\oag_exp `"$Root`""
  }
}

Write-Host ''
Write-Host '=== Done. Start the web app with: ==='
Write-Host '  cd C:\oag_exp'
Write-Host '  node server.js'
Write-Host 'Then open http://127.0.0.1:5173'
Write-Host ''
Write-Host 'Optional: install Ollama and pull the AI summary model:  ollama pull qwen2.5:3b'
