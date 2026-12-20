"""Parallel local checks. No firmware rebuild, device access or deployment."""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]


def run(command):
    start = time.monotonic()
    result = subprocess.run(command, cwd=ROOT, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True)
    return result.returncode, time.monotonic() - start, result.stdout


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--native', action='store_true', help='include ARM64 Alpine test (Docker)')
    parser.add_argument('--shell', action='store_true', help='include ASUS template test (baseline volume)')
    args = parser.parse_args()
    tasks = {name: [sys.executable, '-B', f'tests/{name}.py']
             for name in ('sdk', 'plugin_store', 'uptime', 'traffic', 'schedule', 'preferences', 'ddns_prepare', 'ddns_config', 'volume_guard', 'runner', 'package_lock', 'package_repair', 'package_interrupt', 'package_upgrade', 'api', 'storage', 'catalog', 'package_catalog', 'handbook')}
    if sys.platform.startswith('linux'):
        tasks['async_memory'] = [sys.executable, '-B', 'tests/async_memory.py']
    tasks['market_policy'] = ['node', 'tests/market_policy.cjs']
    tasks['bundle'] = ['node', 'tests/bundle.cjs']
    tasks['traffic_rates'] = ['node', 'tests/traffic.cjs']
    tasks['device_ui'] = ['node', 'tests/device_ui.cjs']
    tasks['filter_ui'] = ['node', 'tests/filter_ui.cjs']
    tasks['smart_ui'] = ['node', 'tests/smart_ui.cjs']
    tasks['plugin_journey'] = ['node', 'tests/plugin_journey.cjs']
    tasks['speed'] = ['node', 'tests/speed.cjs']
    tasks['space'] = ['node', 'tests/space.cjs']
    tasks['responsive'] = ['node', 'tests/responsive.cjs']
    tasks['dns_page'] = ['node', 'tests/dns_page.cjs']
    tasks['backup'] = ['node', 'tests/backup.cjs']
    if args.native:
        tasks['arm64'] = ['bash', 'tests/arm.sh', '--native']
    if args.shell:
        tasks['shell'] = ['bash', 'tests/run.sh', '--source']
    start = time.monotonic()
    failed = []
    with ThreadPoolExecutor(max_workers=6) as pool:
        jobs = {pool.submit(run, cmd): name for name, cmd in tasks.items()}
        for job in as_completed(jobs):
            name = jobs[job]
            try:
                code, duration, output = job.result()
            except OSError as exc:
                code, duration, output = 1, 0, str(exc)
            if code:
                failed.append(name)
            print(f'{"FAIL" if code else "PASS"} {name} {duration:.2f}s', flush=True)
            if code or name in ('responsive', 'shell'):
                print(output.rstrip(), flush=True)
    print(f'{len(tasks) - len(failed)}/{len(tasks)} passed in {time.monotonic() - start:.2f}s')
    return int(bool(failed))


if __name__ == '__main__':
    sys.exit(main())
