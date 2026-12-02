# collect-fixtures-windows.ps1 - gather what rigbench needs from a Windows machine.
#
# Captures a real Intel PresentMon trace plus machine identity, so the PresentMon
# parser gets written against actual output rather than anyone's recollection of
# the schema (it has changed across major versions).
#
# PresentMon is NOT bundled - download it from Intel's releases page first:
#   https://github.com/GameTechDev/PresentMon/releases
#
# Usage, from an ADMIN PowerShell (PresentMon needs elevation to trace):
#   .\collect-fixtures-windows.ps1 -PresentMon C:\tools\PresentMon.exe -Process game.exe
#
# Start the game first, get it to a steady scene, THEN run this.

param(
    [Parameter(Mandatory = $true)][string]$PresentMon,
    [Parameter(Mandatory = $true)][string]$Process,
    [int]$Seconds = 60
)

$ErrorActionPreference = 'Continue'

$stamp = "$env:COMPUTERNAME-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
$out   = Join-Path $env:USERPROFILE "rigbench-fixtures\$stamp"
$notes = Join-Path $out 'the findings log-raw.md'
New-Item -ItemType Directory -Force -Path $out | Out-Null

function Note($text) { Add-Content -Path $notes -Value $text }

Note "# rigbench fixture capture (Windows)"
Note ""
Note "- when: $(Get-Date -Format o)"
Note "- host: $env:COMPUTERNAME"
Note "- process traced: $Process"
Note ""

# ------------------------------------------------------------------ identity
Write-Host "`n== 1/3  Machine identity" -ForegroundColor Cyan

$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$bb  = Get-CimInstance Win32_BaseBoard
$gpu = Get-CimInstance Win32_VideoController
$ram = (Get-CimInstance Win32_PhysicalMemory | Measure-Object Capacity -Sum).Sum

Note "## Machine"
Note ""
Note '```'
$id = @(
    "cpu:     $($cpu.Name)"
    "cores:   $($cpu.NumberOfCores) physical / $($cpu.NumberOfLogicalProcessors) logical"
    "board:   $($bb.Manufacturer) $($bb.Product)"
    "memory:  $([math]::Round($ram / 1GB, 1)) GB"
    "os:      $((Get-CimInstance Win32_OperatingSystem).Caption) build $([Environment]::OSVersion.Version.Build)"
)
foreach ($g in $gpu) { $id += "gpu:     $($g.Name)  driver $($g.DriverVersion)  ($($g.DriverDate))" }
$id | ForEach-Object { Write-Host $_; Note $_ }
Note '```'
Note ""

# The same board/cpu identity Linux reads from DMI. rigbench must fingerprint
# this box IDENTICALLY under both operating systems - one device, two platforms.
$id | Set-Content (Join-Path $out 'identity.txt')

# ---------------------------------------------------------------- presentmon
Write-Host "`n== 2/3  PresentMon capture ($Seconds s)" -ForegroundColor Cyan

if (-not (Test-Path $PresentMon)) {
    Write-Host "!! PresentMon not found at $PresentMon" -ForegroundColor Red
    Note "## PresentMon"
    Note ""
    Note "**NOT FOUND at ``$PresentMon`` - no frametime fixture captured.**"
    exit 1
}
if (-not (Get-Process -Name ($Process -replace '\.exe$','') -ErrorAction SilentlyContinue)) {
    Write-Host "!! '$Process' is not running. Start the game first, then re-run." -ForegroundColor Red
    Note "## PresentMon"
    Note ""
    Note "**Target process ``$Process`` was not running - no fixture captured.**"
    exit 1
}

$csv = Join-Path $out 'presentmon.csv'
Write-Host "Tracing $Process for $Seconds seconds. Leave the game alone."

& $PresentMon -process_name $Process -timed $Seconds -output_file $csv -stop_existing_session 2>&1 |
    Tee-Object -FilePath (Join-Path $out 'presentmon-stdout.txt')

Note "## PresentMon"
Note ""
Note "- version: $(& $PresentMon --version 2>&1 | Select-Object -First 1)"
Note ""

if (Test-Path $csv) {
    $lines = (Get-Content $csv | Measure-Object -Line).Lines
    Write-Host "Captured: $csv ($lines lines)" -ForegroundColor Green
    Note "- file: ``presentmon.csv``, $lines lines"
    Note ""
    Note "Header and first rows VERBATIM (the parser is written against this):"
    Note ""
    Note '```'
    Get-Content $csv -TotalCount 4 | ForEach-Object { Write-Host $_; Note $_ }
    Note '```'
    Note ""
    Note "**Which column is the present interval, and which are GPU-busy / displayed-time?**"
    Note "Only the present interval is comparable against a Linux MangoHud capture."
    Note ""
    if ($lines -lt 500) {
        Write-Host "!! Only $lines lines for $Seconds s - expected thousands." -ForegroundColor Yellow
        Note "**WARNING: only $lines lines - suspiciously few.**"
    }
} else {
    Write-Host "!! No CSV written." -ForegroundColor Red
    Note "**NO CSV WRITTEN** - see presentmon-stdout.txt."
}

# ------------------------------------------------------------------ package
Write-Host "`n== 3/3  Packaging" -ForegroundColor Cyan

$zip = Join-Path $env:USERPROFILE "rigbench-fixtures\$stamp.zip"
Compress-Archive -Path $out -DestinationPath $zip -Force

Write-Host ""
Write-Host "Output:  $out"
Write-Host "Zip:     $zip"
Write-Host "Notes:   $notes"
Write-Host ""
Write-Host "Bring the zip back to the Mac."
