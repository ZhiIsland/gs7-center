"""Offline ARM64 smoke test for ddns-go v6.18.2 and optional v6.18.3. Requires local
release inputs and a cached Alpine image. No downloads, mounts, or DNS updates.
"""
import argparse
import hashlib
import io
from pathlib import Path
import subprocess
import tarfile

import ddns_inspect


# Release and binary pinned independently of the caller's checksums.txt.
ARCHIVE = 'ddns-go_6.18.2_linux_arm64.tar.gz'
ARCHIVE_SHA = '98ab717c0519096f98dbca59f423092e038e4ced5d284d086438437c3b3a3173'
BINARY_SHA = '0ca6d53041c715a2af858cd448b4f77a08e2e210bfdb44f7807253f27dc1861b'
NEXT_ARCHIVE = 'ddns-go_6.18.3_linux_arm64.tar.gz'
NEXT_ARCHIVE_SHA = '8438b1abdcec9e93d3ed1e226f23a34123e90d98148a0cdb8d47734a74ca945e'
NEXT_BINARY_SHA = 'a42d770e977a312a5c07fcef681bfd24a84ecf3f0124c62f993f8d4debb0886e'
IMAGE = 'alpine@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f'


def executable(archive, checksums, *, upgrade=False):
    name, archive_sha, binary_sha = ((NEXT_ARCHIVE, NEXT_ARCHIVE_SHA, NEXT_BINARY_SHA)
                                    if upgrade else (ARCHIVE, ARCHIVE_SHA, BINARY_SHA))
    if archive.name != name:
        raise ValueError(f'expected {name}')
    data, digest = ddns_inspect.verify(archive, checksums)
    if digest != archive_sha:
        raise ValueError('unexpected release digest')
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as package:
        binary = package.extractfile('ddns-go').read()
    if hashlib.sha256(binary).hexdigest() != binary_sha:
        raise ValueError('unexpected binary digest')
    elf = ddns_inspect.inspect_elf(binary)
    if elf['requires_interpreter'] or elf['PT_DYNAMIC']:
        raise ValueError('expected static Linux arm64 executable')
    return binary


# One process under test in an otherwise empty network namespace. A bounded
# wait in the caller also covers a stuck signal handler or container runtime.
PROBE = r"""
umask 077
cd /run
cat > ddns-go
echo "$1  ddns-go" | sha256sum -c -
chmod 500 ddns-go
printf '{}\n' > config.yaml
./ddns-go -noweb -c /run/config.yaml </dev/null >/dev/null 2>&1 &
pid=$!
for i in 1 2 3 4 5 6 7 8 9 10; do
    sleep 0.3
    test "$(readlink /proc/$pid/exe)" = /run/ddns-go || {
        echo "ddns-go did not stay running" >&2
        exit 1
    }
    test -r /proc/net/tcp && test -r /proc/net/tcp6 || exit 1
    awk '$4 == "0A" { print "unexpected TCP listener" > "/dev/stderr"; exit 1 }' \
        /proc/net/tcp /proc/net/tcp6
done
awk '/^VmRSS:/ {print "ddns-go", $0}' /proc/$pid/status
kill -TERM "$pid"
status=0
wait "$pid" || status=$?
case "$status" in
    0) result="clean exit 0" ;;
    143) result="terminated by SIGTERM (143), no graceful shutdown verified" ;;
    *) echo "unexpected exit: $status" >&2; exit 1 ;;
esac
echo "PASS ddns-go $2 -noweb: no TCP listener in 10 IPv4/IPv6 samples; $result"
"""


def run(binary, probe=PROBE, *, loopback_probe=False, upgrade=False):
    # Only the explicit mock fixture resolves the upstream connectivity-check
    # name locally. The control, lifecycle and supervisor tests retain no mapping.
    hosts = ['--add-host=alidns.aliyuncs.com:127.0.0.1'] if loopback_probe else []
    cid = subprocess.check_output([
        'docker', 'create', '-i', '--pull=never', '--platform=linux/arm64',
        '--network=none', '--read-only', '--cap-drop=ALL', '--user=65534:65534',
        '--security-opt=no-new-privileges', '--memory=96m', '--pids-limit=32',
        '--tmpfs=/run:exec,nosuid,nodev,size=20m,mode=0700,uid=65534,gid=65534',
        *hosts, IMAGE, 'sh', '-ec', probe, 'probe', NEXT_BINARY_SHA if upgrade else BINARY_SHA,
        'v6.18.3' if upgrade else 'v6.18.2',
    ], text=True, timeout=120).strip()
    try:
        subprocess.run(['docker', 'start', '-ai', cid], input=binary, timeout=20, check=True)
    finally:
        subprocess.run(['docker', 'rm', '-f', cid], stdout=subprocess.DEVNULL,
                       check=True, timeout=15)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path, help=ARCHIVE + ' or ' + NEXT_ARCHIVE + ' with --upgrade')
    parser.add_argument('checksums', type=Path, help='release checksums.txt')
    parser.add_argument('--upgrade', action='store_true', help='smoke-test v6.18.3 inputs instead of v6.18.2')
    args = parser.parse_args()
    try:
        run(executable(args.archive, args.checksums, upgrade=args.upgrade), upgrade=args.upgrade)
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        parser.error(str(exc))
