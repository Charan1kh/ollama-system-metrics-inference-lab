# Ollama Metrics Playground

A zero-dependency, single-page local telemetry and inference benchmark dashboard for Ollama—tracking loaded models, VRAM/RAM offload splits, GPU/CPU/board thermals, and live token throughput (`tok/s` and effective `GB/s`).

## Features
- **Active Model & Runtime State (`/api/ps`, `/api/tags`):** Live VRAM vs. system RAM split, quantization details, context length, and expiration timers.
- **Hardware Thermals & Allocation Splits:** Real-time GPU core temp, board power, memory controller saturation, expandable per-core CPU load, and Ollama vs. System/Other Apps RAM & VRAM breakdowns.
- **Inference Throughput Probe:** Measure generation speed (`TG tok/s`), prompt prefill (`PP tok/s`), `TTFT`, and estimated memory bandwidth (`GB/s`) with CSV export.
- **Cross-Platform Bridge (`collector.py`):** Lightweight Python 3 HTTP server with optional LibreHardwareMonitor (`:8085`) integration for Windows CPU package temps, Vcore, and motherboard thermals.

## Quick Start

### Windows
Double-click `start_windows.bat` or run:
```bat
python collector.py
