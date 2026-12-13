#!/usr/bin/env python3
"""
Cross-Platform Hardware & Ollama Telemetry Bridge
- Serves static web files and exposes /metrics JSON on demand
- Supports per-core CPU metrics, Ollama vs. System RAM/VRAM splits, & LibreHardwareMonitor (port 8085)
"""

import json
import os
import platform
import shutil
import subprocess
import sys
import time
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

try:
    import psutil
    HAS_PSUTIL = True
except ImportError:
    HAS_PSUTIL = False

HOST = "127.0.0.1"
PORT = 8080
LHM_URL = os.environ.get("LHM_URL", "http://127.0.0.1:8085/data.json")
OLLAMA_URL = os.environ.get("OLLAMA_HOST", "http://127.0.0.1:11434").rstrip("/")
if not OLLAMA_URL.startswith("http"):
    OLLAMA_URL = f"http://{OLLAMA_URL}"


def run_cmd(cmd, timeout=2.5):
    try:
        res = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=timeout,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        return res.stdout.strip() if res.returncode == 0 else None
    except Exception:
        return None


def parse_lhm_sensors():
    """Optional bridge to LibreHardwareMonitor Web Server (port 8085) on Windows."""
    result = {
        "active": False,
        "cpu_temp_c": None,
        "cpu_power_w": None,
        "mobo_temp_c": None,
        "vcore_v": None,
        "fans": [],
    }
    if platform.system() != "Windows":
        return result

    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    tree = None
    for url in (LHM_URL, "http://localhost:8085/data.json"):
        try:
            with opener.open(url, timeout=2.0) as resp:
                tree = json.loads(resp.read().decode("utf-8", errors="replace"))
                result["active"] = True
                break
        except Exception:
            continue

    if not tree:
        return result

    def parse_val(val_str):
        if not val_str or val_str.strip() in ("-", "N/A", ""):
            return None
        token = val_str.strip().split()[0].replace(",", ".")
        num = "".join(ch for ch in token if ch.isdigit() or ch in ".-")
        try:
            return float(num)
        except ValueError:
            return None

    def walk(node, context=""):
        text = node.get("Text", "")
        val = node.get("Value", "")
        sensor_id = node.get("SensorId", "").lower()
        ctx = f"{context} > {text}" if context else text
        children = node.get("Children", [])

        if not children and val:
            num = parse_val(val)
            if num is not None:
                low_text = text.lower()
                low_ctx = ctx.lower()

                if ("cpu" in sensor_id and "/temperature/" in sensor_id) or ("°c" in val.lower() and "cpu" in low_ctx):
                    if "package" in low_text or result["cpu_temp_c"] is None:
                        result["cpu_temp_c"] = round(num, 1)
                elif ("/lpc/" in sensor_id or "motherboard" in low_ctx or "chipset" in low_ctx) and "/temperature/" in sensor_id:
                    if result["mobo_temp_c"] is None:
                        result["mobo_temp_c"] = round(num, 1)
                elif ("cpu" in sensor_id and "/power/" in sensor_id and "package" in low_text) or ("cpu package" in low_text and val.lower().endswith("w")):
                    result["cpu_power_w"] = round(num, 1)
                elif "/voltage/" in sensor_id and ("vcore" in low_text or sensor_id.endswith("/voltage/0")):
                    if result["vcore_v"] is None:
                        result["vcore_v"] = round(num, 3)
                elif "/fan/" in sensor_id and num > 0:
                    result["fans"].append({"name": text, "rpm": int(num)})
        else:
            for child in children:
                walk(child, ctx)

    walk(tree)
    return result


def get_ollama_process_stats():
    """Measure Ollama host RAM footprint and PIDs via psutil."""
    ollama_ram_bytes = 0
    ollama_pids = set()
    if HAS_PSUTIL:
        for proc in psutil.process_iter(["pid", "name", "memory_info"]):
            try:
                pname = (proc.info.get("name") or "").lower()
                if "ollama" in pname:
                    ollama_pids.add(proc.info["pid"])
                    mem = proc.info.get("memory_info")
                    if mem:
                        ollama_ram_bytes += mem.rss
            except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
                continue
    return ollama_ram_bytes, ollama_pids


def get_cpu_ram_metrics():
    sys_os = platform.system()
    lhm = parse_lhm_sensors()
    ollama_ram_bytes, _ = get_ollama_process_stats()

    data = {
        "os": f"{sys_os} {platform.release()}",
        "arch": platform.machine(),
        "cpu_model": platform.processor() or "Unknown CPU",
        "cpu_cores_physical": os.cpu_count() or 1,
        "cpu_cores_logical": os.cpu_count() or 1,
        "cpu_percent": None,
        "cpu_per_core": [],
        "cpu_freq_mhz": None,
        "cpu_temp_c": lhm["cpu_temp_c"],
        "cpu_power_w": lhm["cpu_power_w"],
        "mobo_temp_c": lhm["mobo_temp_c"],
        "vcore_v": lhm["vcore_v"],
        "fans": lhm["fans"],
        "lhm_active": lhm["active"],
        "ram_total_gb": None,
        "ram_used_gb": None,
        "ram_percent": None,
        "ram_ollama_gb": None,
        "ram_other_gb": None,
        "ram_ollama_percent": None,
        "ram_other_percent": None,
        "disk_read_mb": None,
        "disk_write_mb": None,
    }

    if HAS_PSUTIL:
        data["cpu_cores_physical"] = psutil.cpu_count(logical=False) or data["cpu_cores_physical"]
        data["cpu_cores_logical"] = psutil.cpu_count(logical=True) or data["cpu_cores_logical"]
        per_core = psutil.cpu_percent(interval=0.08, percpu=True)
        data["cpu_per_core"] = per_core
        data["cpu_percent"] = round(sum(per_core) / len(per_core), 1) if per_core else 0.0

        freq = psutil.cpu_freq()
        if freq and freq.current:
            data["cpu_freq_mhz"] = round(freq.current, 0)

        vm = psutil.virtual_memory()
        total_gb = vm.total / (1024**3)
        used_gb = vm.used / (1024**3)
        ollama_gb = min(ollama_ram_bytes / (1024**3), used_gb)
        other_gb = max(used_gb - ollama_gb, 0.0)

        data["ram_total_gb"] = round(total_gb, 2)
        data["ram_used_gb"] = round(used_gb, 2)
        data["ram_percent"] = vm.percent
        data["ram_ollama_gb"] = round(ollama_gb, 2)
        data["ram_other_gb"] = round(other_gb, 2)
        data["ram_ollama_percent"] = round((ollama_gb / total_gb) * 100, 1) if total_gb > 0 else 0.0
        data["ram_other_percent"] = round((other_gb / total_gb) * 100, 1) if total_gb > 0 else 0.0

        disk = psutil.disk_io_counters()
        if disk:
            data["disk_read_mb"] = round(disk.read_bytes / (1024**2), 1)
            data["disk_write_mb"] = round(disk.write_bytes / (1024**2), 1)

        if data["cpu_temp_c"] is None and hasattr(psutil, "sensors_temperatures"):
            temps = psutil.sensors_temperatures() or {}
            for key in ("coretemp", "k10temp", "zenpower", "cpu_thermal", "acpitz"):
                if key in temps and temps[key]:
                    data["cpu_temp_c"] = round(temps[key][0].current, 1)
                    break

    if sys_os == "Windows":
        if not data["cpu_model"] or "Family" in data["cpu_model"]:
            name = run_cmd(["powershell", "-NoProfile", "-Command", "(Get-CimInstance Win32_Processor).Name"])
            if name:
                data["cpu_model"] = name.strip()
    elif sys_os == "Darwin":
        brand = run_cmd(["sysctl", "-n", "machdep.cpu.brand_string"])
        if brand:
            data["cpu_model"] = brand

    return data


def get_gpu_metrics(ollama_ps_data=None):
    gpus = []
    if shutil.which("nvidia-smi"):
        query = (
            "name,utilization.gpu,utilization.memory,"
            "memory.used,memory.total,temperature.gpu,"
            "power.draw,power.limit,clocks.current.graphics,clocks.current.memory"
        )
        out = run_cmd(["nvidia-smi", f"--query-gpu={query}", "--format=csv,noheader,nounits"])

        # Measure Ollama compute VRAM allocation via nvidia-smi compute apps + /api/ps fallback
        ollama_vram_mb = 0.0
        apps_out = run_cmd(["nvidia-smi", "--query-compute-apps=process_name,used_memory", "--format=csv,noheader,nounits"])
        if apps_out:
            for aline in apps_out.splitlines():
                aparts = [p.strip() for p in aline.split(",")]
                if len(aparts) >= 2 and "ollama" in aparts[0].lower():
                    try:
                        ollama_vram_mb += float(aparts[1])
                    except ValueError:
                        pass

        if ollama_vram_mb == 0.0 and ollama_ps_data:
            for m in ollama_ps_data.get("models", []):
                ollama_vram_mb += (m.get("size_vram", 0) or 0) / (1024**2)

        if out:
            for idx, line in enumerate(out.splitlines()):
                parts = [p.strip() for p in line.split(",")]
                if len(parts) >= 10:
                    def parse_num(val):
                        try:
                            return float(val)
                        except ValueError:
                            return None

                    vram_used = parse_num(parts[3])
                    vram_total = parse_num(parts[4])
                    vram_used_gb = (vram_used / 1024) if vram_used is not None else None
                    vram_total_gb = (vram_total / 1024) if vram_total is not None else None

                    gpu_ollama_gb = min(ollama_vram_mb / 1024, vram_used_gb) if (idx == 0 and vram_used_gb is not None) else 0.0
                    gpu_other_gb = max((vram_used_gb - gpu_ollama_gb), 0.0) if vram_used_gb is not None else None

                    gpus.append({
                        "vendor": "NVIDIA",
                        "name": parts[0],
                        "gpu_util_percent": parse_num(parts[1]),
                        "mem_ctrl_util_percent": parse_num(parts[2]),
                        "vram_used_gb": round(vram_used_gb, 2) if vram_used_gb is not None else None,
                        "vram_total_gb": round(vram_total_gb, 2) if vram_total_gb is not None else None,
                        "vram_percent": round((vram_used / vram_total) * 100, 1) if (vram_used is not None and vram_total) else None,
                        "vram_ollama_gb": round(gpu_ollama_gb, 2) if vram_used_gb is not None else None,
                        "vram_other_gb": round(gpu_other_gb, 2) if gpu_other_gb is not None else None,
                        "vram_ollama_percent": round((gpu_ollama_gb / vram_total_gb) * 100, 1) if (vram_total_gb and vram_used_gb is not None) else None,
                        "vram_other_percent": round((gpu_other_gb / vram_total_gb) * 100, 1) if (vram_total_gb and gpu_other_gb is not None) else None,
                        "temp_c": parse_num(parts[5]),
                        "power_w": parse_num(parts[6]),
                        "power_limit_w": parse_num(parts[7]),
                        "clock_core_mhz": parse_num(parts[8]),
                        "clock_mem_mhz": parse_num(parts[9]),
                    })
    return gpus


def check_ollama_status():
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(f"{OLLAMA_URL}/api/ps", timeout=1.5) as resp:
            return {"online": True, "url": OLLAMA_URL, "ps": json.loads(resp.read().decode("utf-8"))}
    except Exception as e:
        return {"online": False, "url": OLLAMA_URL, "error": str(e), "ps": {"models": []}}


class QuietThreadingHTTPServer(ThreadingHTTPServer):
    """Suppress harmless client-aborted socket tracebacks (WinError 10053/10054)."""
    def handle_error(self, request, client_address):
        exc = sys.exc_info()[1]
        if isinstance(exc, (ConnectionAbortedError, ConnectionResetError, BrokenPipeError)):
            return
        super().handle_error(request, client_address)


class DashboardHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(Path(__file__).parent.resolve()), **kwargs)

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        if self.path.startswith("/metrics"):
            ollama_status = check_ollama_status()
            payload = {
                "timestamp": time.time(),
                "psutil_active": HAS_PSUTIL,
                "system": get_cpu_ram_metrics(),
                "gpus": get_gpu_metrics(ollama_status.get("ps")),
                "ollama": ollama_status,
            }
            body = json.dumps(payload).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            try:
                self.wfile.write(body)
            except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError):
                pass
            return
        return super().do_GET()

    def log_message(self, format, *args):
        pass


def ensure_lhm_running():
    """Auto-launch LibreHardwareMonitor on Windows if installed and not yet active on port 8085."""
    if platform.system() != "Windows":
        return

    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for url in (LHM_URL, "http://localhost:8085/data.json"):
        try:
            with opener.open(url, timeout=0.8):
                return
        except Exception:
            pass

    task_check = subprocess.run(
        ["schtasks", "/run", "/tn", "StartLibreHardwareMonitor"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

    if task_check.returncode != 0:
        base_dir = Path(__file__).parent.resolve()
        local_exe = base_dir / "tools" / "LibreHardwareMonitor" / "LibreHardwareMonitor.exe"
        exe_path = local_exe if local_exe.exists() else None

        if not exe_path:
            winget_root = Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft" / "WinGet" / "Packages"
            if winget_root.exists():
                matches = list(winget_root.rglob("LibreHardwareMonitor.exe"))
                if matches:
                    exe_path = matches[0]

        if not exe_path:
            return

        print(" Starting LibreHardwareMonitor sensor bridge...")
        subprocess.run(
            [
                "powershell", "-NoProfile", "-Command",
                f"Start-Process -FilePath '{exe_path}' -WindowStyle Minimized -Verb RunAs"
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

    for _ in range(12):
        for url in (LHM_URL, "http://localhost:8085/data.json"):
            try:
                with opener.open(url, timeout=0.5):
                    print(" LibreHardwareMonitor active on port 8085.")
                    return
            except Exception:
                pass
        time.sleep(0.5)


if __name__ == "__main__":
    ensure_lhm_running()
    server = QuietThreadingHTTPServer((HOST, PORT), DashboardHandler)
    print("====================================================")
    print(" Ollama Telemetry Bridge & Dashboard Server")
    print(f" Dashboard URL : http://{HOST}:{PORT}/index.html")
    print(f" Metrics API   : http://{HOST}:{PORT}/metrics")
    print(" Press Ctrl+C to stop.")
    print("====================================================")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server...")
        server.server_close()
        if platform.system() == "Windows":
            run_cmd(["taskkill", "/IM", "LibreHardwareMonitor.exe", "/F"])