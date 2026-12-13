@echo off
setlocal
cd /d "%~dp0"

echo Checking Python installation...
python --version >nul 2>&1
if %errorlevel% neq 0 goto :no_python

python -c "import psutil" >nul 2>&1
if %errorlevel% neq 0 (
    echo Installing lightweight telemetry helper psutil...
    python -m pip install --user --quiet psutil
)

echo Checking LibreHardwareMonitor sensor bridge...
powershell -NoProfile -Command ^
  "$running = Get-Process -Name 'LibreHardwareMonitor' -ErrorAction SilentlyContinue; " ^
  "if (-not $running) { " ^
  "  $localExe = Join-Path '%~dp0' 'tools\LibreHardwareMonitor\LibreHardwareMonitor.exe'; " ^
  "  $wingetExe = Get-ChildItem -Path (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages') -Filter 'LibreHardwareMonitor.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName; " ^
  "  $exe = if (Test-Path $localExe) { $localExe } else { $wingetExe }; " ^
  "  if ($exe) { " ^
  "    Write-Host 'Launching LibreHardwareMonitor:' $exe; " ^
  "    Start-Process -FilePath $exe -WindowStyle Minimized -Verb RunAs; " ^
  "  } else { " ^
  "    Write-Host '[INFO] LibreHardwareMonitor.exe not found; skipping CPU temp bridge.'; " ^
  "  } " ^
  "} " ^
  "$ok = $false; " ^
  "for ($i = 0; $i -lt 12; $i++) { " ^
  "  try { $c = New-Object Net.Sockets.TcpClient('127.0.0.1', 8085); $c.Close(); $ok = $true; break } catch { Start-Sleep -Milliseconds 500 } " ^
  "} " ^
  "if ($ok) { Write-Host 'LibreHardwareMonitor active on port 8085.' } else { Write-Host '[WARN] Port 8085 did not respond in time.' }"

echo Launching Dashboard in default browser...
start "" "http://127.0.0.1:8080/index.html"

python collector.py

taskkill /IM LibreHardwareMonitor.exe >nul 2>&1
pause
exit /b 0

:no_python
echo [ERROR] Python 3 was not found in PATH. Please install Python 3.8+ from python.org.
pause
exit /b 1