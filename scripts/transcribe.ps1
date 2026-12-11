#requires -version 5.1
<#
.SYNOPSIS
  ถอดเสียงไฟล์เสียง/วิดีโอเป็นข้อความภาษาไทย ด้วย whisper.cpp (CPU) + ffmpeg
.DESCRIPTION
  pipeline: ffmpeg (16kHz mono WAV) -> whisper-cli (json/srt/vtt/txt) -> postprocess.js (transcript.md + segments.csv)
.EXAMPLE
  .\scripts\transcribe.ps1 -InputPath .\input\sample01.mp3 -Title "ประชุมบอร์ดประกันสังคม"
.EXAMPLE
  .\scripts\transcribe.ps1 -InputPath .\input\sample01.mp3 -Start 0 -Duration 120   # ทดสอบ 2 นาทีแรก
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$InputPath,
  [string]$Model = 'ggml-large-v3-q5_0.bin',
  [string]$Language = 'th',
  [int]$Threads = [Math]::Max(4, [Environment]::ProcessorCount - 2),
  [string]$Title,
  [double]$Start = 0,
  [double]$Duration = 0,
  [string]$Name,
  [switch]$Summary,
  [string]$Prompt = ''
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$root = Split-Path -Parent $PSScriptRoot
if ($root -match '[^\x00-\x7F]') {
  Write-Warning "พาธโปรเจกต์มีอักษรไทย — whisper-cli/PowerShell 5.1 จะส่งอักษรไทยเป็น ANSI ทำให้อ่านไฟล์ไม่พบ"
  Write-Warning "แก้โดยรันผ่าน junction ชื่ออังกฤษ เช่น:  cmd /c mklink /J C:\oag_exp `"$root`"  แล้วรันสคริปต์จาก C:\oag_exp\scripts\..."
  throw "พาธมีอักษรที่ไม่ใช่ ASCII: $root"
}
$ffmpeg = Join-Path $root 'bin\ffmpeg\bin\ffmpeg.exe'
$whisper = Join-Path $root 'bin\whisper\whisper-cli.exe'
$modelPath = Join-Path $root "models\$Model"

foreach ($p in @($ffmpeg, $whisper, $modelPath)) {
  if (-not (Test-Path $p)) { throw "ไม่พบไฟล์ที่จำเป็น: $p" }
}
if (-not (Test-Path $InputPath)) { throw "ไม่พบไฟล์เสียง: $InputPath" }

$InputPath = (Resolve-Path $InputPath).Path
if (-not $Name) { $Name = [IO.Path]::GetFileNameWithoutExtension($InputPath) }
$wav = Join-Path $root "work\$Name.wav"
$outPrefix = Join-Path $root "output\$Name"

# ---------- 1) แปลงเสียง ----------
Write-Host "[1/3] แปลงเสียงเป็น WAV 16kHz mono ..." -ForegroundColor Cyan
$ffArgs = @('-hide_banner', '-loglevel', 'error', '-y')
if ($Start -gt 0) { $ffArgs += @('-ss', "$Start") }
if ($Duration -gt 0) { $ffArgs += @('-t', "$Duration") }
$ffArgs += @('-i', $InputPath, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', $wav)
& $ffmpeg @ffArgs
if ($LASTEXITCODE -ne 0) { throw "ffmpeg ล้มเหลว (exit $LASTEXITCODE)" }

$durSec = & (Join-Path $root 'bin\ffmpeg\bin\ffprobe.exe') -v error -show_entries format=duration -of default=nw=1:nk=1 $wav 2>$null
$total = 0.0
if ($durSec -and [double]::TryParse(("$durSec").Trim(), [ref]$total)) {
  Write-Host ("      ความยาว: {0} ({1:N1} วินาที)" -f ([TimeSpan]::FromSeconds($total).ToString('hh\:mm\:ss')), $total)
}

# ---------- 2) ถอดเสียง ----------
Write-Host "[2/3] ถอดเสียงด้วย whisper.cpp (โมเดล $Model, $Threads threads) ..." -ForegroundColor Cyan
$sw = [Diagnostics.Stopwatch]::StartNew()
$logFile = Join-Path $root "logs\$Name.whisper.log"
$prevEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
$wargs = @('-m', $modelPath, '-f', $wav, '-l', $Language, '-t', $Threads,
  '-oj', '-ojf', '-osrt', '-ovtt', '-otxt', '-of', $outPrefix,
  '-mc', '0', '-pp')
# หมายเหตุ: PowerShell 5.1 ส่ง argument ภาษาไทยไปยัง process ลูกเป็น ANSI
# → prompt ภาษาไทยจะเพี้ยน ต้องใช้เฉพาะ ASCII หรือเปลี่ยนไปใช้ whisper-server (JSON/UTF-8) ในอนาคต
if ($Prompt -and $Prompt -match '^[\x20-\x7E]+$') { $wargs += @('--prompt', $Prompt) }
& $whisper @wargs 2>&1 | Tee-Object -FilePath $logFile | ForEach-Object { Write-Host "      $_" }
$exit = $LASTEXITCODE
$ErrorActionPreference = $prevEap
$sw.Stop()
if ($exit -ne 0) { throw "whisper ล้มเหลว (exit $exit) ดู log: $logFile" }
if (-not (Test-Path "$outPrefix.json")) { throw "whisper ไม่ได้สร้างไฟล์ผลลัพธ์" }
$rtf = $total / $sw.Elapsed.TotalSeconds
Write-Host ("      ใช้เวลา {0:N1} นาที (ความเร็ว {1:N2}x realtime)" -f $sw.Elapsed.TotalMinutes, $rtf)

# ---------- 3) จัดรูปแบบ ----------
Write-Host "[3/3] จัดรูปแบบผลลัพธ์ ..." -ForegroundColor Cyan
$json = "$outPrefix.json"
$title = if ($Title) { $Title } else { $Name }
node (Join-Path $PSScriptRoot 'postprocess.js') $json (Join-Path $root 'output') $Name $title (Split-Path $InputPath -Leaf)
if ($Summary) {
  Write-Host "      สร้างสรุป 3 รูปแบบ ..." -ForegroundColor Cyan
  node (Join-Path $PSScriptRoot 'summarize.js') $json (Join-Path $root 'output') $Name $title
}

Write-Host ''
Write-Host "เสร็จสิ้น — ผลลัพธ์อยู่ในโฟลเดอร์ output\" -ForegroundColor Green
Get-ChildItem $outPrefix* | ForEach-Object { "  - {0}  ({1:N0} KB)" -f $_.Name, ($_.Length / 1KB) }
