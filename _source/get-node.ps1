# Downloads a PORTABLE copy of Node.js (needed once, only to build the app) into the folder given by -Dest.
# Nothing is installed on the PC, no administrator rights are needed, and the download is checked against
# the checksum published by nodejs.org.
param([Parameter(Mandatory = $true)][string]$Dest)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'          # Invoke-WebRequest is much faster without its progress bar
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }

$base = 'https://nodejs.org/dist/latest-v22.x'
New-Item -ItemType Directory -Force -Path $Dest | Out-Null

Write-Host 'Looking up the current Node.js 22 (LTS) release ...'
$sums = (Invoke-WebRequest -UseBasicParsing -Uri "$base/SHASUMS256.txt").Content
if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) }
$m = [regex]::Match($sums, '(?m)^([0-9a-fA-F]{64})\s+(node-v22\.\d+\.\d+-win-x64\.zip)\s*$')
if (-not $m.Success) { throw 'Could not find the Windows download in the Node.js release list.' }
$sha = $m.Groups[1].Value.ToLower()
$name = $m.Groups[2].Value

$zip = Join-Path $Dest $name
Write-Host "Downloading $name (about 30 MB) ..."
Invoke-WebRequest -UseBasicParsing -Uri "$base/$name" -OutFile $zip

$got = (Get-FileHash -Algorithm SHA256 -Path $zip).Hash.ToLower()
if ($got -ne $sha) {
  Remove-Item $zip -Force
  throw 'The download is damaged (checksum does not match). Run Build.bat again.'
}

Write-Host 'Unpacking ...'
$tmp = Join-Path $Dest 'unpack'
if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
Expand-Archive -Path $zip -DestinationPath $tmp -Force
$inner = Get-ChildItem -Path $tmp -Directory | Select-Object -First 1
$final = Join-Path $Dest 'node'
if (Test-Path $final) { Remove-Item $final -Recurse -Force }
Move-Item -Path $inner.FullName -Destination $final
Remove-Item $tmp -Recurse -Force
Remove-Item $zip -Force

if (-not (Test-Path (Join-Path $final 'node.exe'))) { throw 'node.exe is missing after unpacking.' }
Write-Host 'Node.js is ready.'
