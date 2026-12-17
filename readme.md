# Ollama Metrics Playground

A zero-dependency, single-page local telemetry and inference benchmark dashboard for Ollama—tracking loaded models, VRAM/RAM offload splits, GPU/CPU/board thermals, and live token throughput (`tok/s` and effective `GB/s`).

## Features
- **Active Model & Runtime State (`/api/ps`, `/api/tags`):** Live VRAM vs. system RAM split, quantization details, context length, and expiration timers.
- **Hardware Thermals & Allocation Splits:** Real-time GPU core temp, board power, memory controller saturation, expandable per-core CPU load, and Ollama vs. System/Other Apps RAM & VRAM breakdowns.
- **Inference Throughput Probe:** Measure generation speed (`TG tok/s`), prompt prefill (`PP tok/s`), `TTFT`, and estimated memory bandwidth (`GB/s`) with CSV export.
- **Cross-Platform Bridge (`collector.py`):** Lightweight Python 3 HTTP server with optional LibreHardwareMonitor (`:8085`) integration for Windows CPU package temps, Vcore, and motherboard thermals.
<img width="1894" height="1079" alt="image" src="https://github.com/user-attachments/assets/6bf1f15a-8a07-4b2a-8160-be3c2a7767af" />

## Quick Start

### Windows
Double-click `start_windows.bat` or run:
```bat python collector.py```

## Windows CPU & Motherboard Sensors (LibreHardwareMonitor)

On Windows, standard user-mode Python libraries (`psutil`) report CPU utilization and clock speeds, but Windows blocks unprivileged access to hardware thermal sensors (CPU package temperature, Vcore, motherboard temperature, and fan RPMs). To surface these metrics, `collector.py` bridges into **LibreHardwareMonitor**'s local JSON endpoint.

### Requirements
* **Operating System:** Windows 10 (1809+) or Windows 11 (x64)
* **Runtime:** .NET Framework 4.7.2 or newer (pre-installed on modern Windows 10/11)
* **Application:** [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor) (installable via `winget install LibreHardwareMonitor.LibreHardwareMonitor` or portable ZIP)
* **Kernel Sensor Driver:** **PawnIO** (`winget install namazso.PawnIO`) — signed kernel-mode I/O driver required by modern LibreHardwareMonitor builds to read CPU MSRs, super I/O chips, and motherboard sensors (replaces legacy `WinRing0`, which Windows Defender flags/quarantines)
* **Local Web Server Enabled:** LibreHardwareMonitor's built-in HTTP server active on `http://127.0.0.1:8085/data.json` (**Options → Remote Web Server → Run**)

### Constraints & Known Limitations
* **Windows-Only Bridge:** LibreHardwareMonitor relies on Windows kernel drivers (`PawnIO.sys`). On Linux and macOS, `collector.py` falls back to `psutil.sensors_temperatures()` (where supported by the OS kernel) and skips port `8085`.
* **Administrator Privileges (Ring-0 Access):** LibreHardwareMonitor must run elevated (As Administrator) to load the PawnIO driver and poll CPU package thermals. Running it without elevation leaves CPU temperature and motherboard voltage fields empty (`null`).
* **UAC Prompt vs. Silent Startup:** Launching LibreHardwareMonitor via standard batch/PowerShell elevation (`-Verb RunAs`) triggers a Windows UAC confirmation prompt on startup. To avoid repeated UAC prompts, register an elevated Windows Scheduled Task (`StartLibreHardwareMonitor`) or enable **Options → Run On Windows Startup** inside LibreHardwareMonitor.
* **Configuration Persistence:** Settings such as **Remote Web Server → Run**, **Start Minimized**, and **Minimize to Tray** are only written to `LibreHardwareMonitor.config` when the app exits cleanly (**File → Exit**). Force-killing the process (`taskkill /F`) before a clean exit discards unsaved menu toggles.
* **Kernel Anti-Cheat Sensitivity:** Because PawnIO operates as a kernel-mode hardware driver, certain strict kernel-level game anti-cheats (such as FACEIT) may flag older versions (`< 2.1.0`) or require closing the sensor monitor while gaming.
* **Local Loopback Port `8085`:** Port `8085` must remain free on `127.0.0.1` / `localhost`, and Windows Firewall or third-party security suites must allow local loopback connections between `python.exe` and `LibreHardwareMonitor.exe`.
