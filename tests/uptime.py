"""Build the real GS7 handlers in a temporary tree, optionally in ARM64 Docker."""
import argparse
from pathlib import Path
import re
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
sys.dont_write_bytecode = True
import plugin_sdk as sdk


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--arm64', action='store_true', help='use local gs7-dev:arm64 with no network')
    args = parser.parse_args()
    package = sdk.pack_v2(sdk.UPTIME_V1, 'uptime', '1.0')
    meta, files = sdk.verified_files_v2(package)
    header = (ROOT / 'src/package.h').read_text()
    runner = (ROOT / 'src/memrun.h').read_text()
    assert meta['uid'] == meta['gid'] == int(re.search(r'#define GS_UPTIME_UID (\d+)', runner)[1])
    assert meta['size'] == int(re.search(r'#define GS_UPTIME_BYTES (\d+)', header)[1])
    assert files == {'uptime.sh': (0o600, sdk.UPTIME_V1)}
    newer = sdk.pack_v2(sdk.UPTIME_V11, 'uptime', '1.1')
    meta11, files11 = sdk.verified_files_v2(newer)
    assert meta11['size'] == int(re.search(r'#define GS_UPTIME_BYTES11 (\d+)', header)[1])
    assert files11 == {'uptime.sh': (0o600, sdk.UPTIME_V11)}
    body = files['uptime.sh'][1] + files11['uptime.sh'][1]
    if args.arm64:
        subprocess.run([
            'docker', 'run', '--rm', '--pull=never', '--platform', 'linux/arm64', '-i',
            '--network', 'none', '--read-only', '--tmpfs', '/tmp:exec,nosuid,nodev,size=64m',
            '--cap-drop=ALL', '--cap-add=SETUID', '--cap-add=SETGID', '--security-opt=no-new-privileges',
            '--pids-limit', '64', '-v', f'{ROOT}/src:/src:ro', '-v', f'{ROOT}/tests/uptime.c:/tests/uptime.c:ro',
            '-w', '/tmp', 'gs7-dev:arm64', 'sh', '-ec',
            'test "$(uname -m)" = aarch64; cc -Wall -Werror /tests/uptime.c -lcrypto -o probe; ./probe'
        ], check=True, input=body, timeout=45)
    else:
        with tempfile.TemporaryDirectory() as tmp:
            libs = [] if sys.platform == 'darwin' else ['-lcrypto']
            subprocess.run(['cc', '-Wall', '-Werror', ROOT/'tests/uptime.c', *libs, '-o', 'probe'],
                           cwd=tmp, check=True, timeout=30)
            subprocess.run(['./probe'], cwd=tmp, check=True, input=body, timeout=15)


if __name__ == '__main__':
    main()
