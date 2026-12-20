"""Pinned ddns-go releases against loopback Cloudflare and DNSPod HTTPS fixtures.

Requires local Go 1.20+ (standard library only), the cached gs7-dev:arm64 image
and pinned release inputs used by ddns_service.py. No online dependencies.
The test CA, TLS key, host mappings and all listeners live in the isolated
container. Success means the client made the expected requests only.
--sustained exercises DNSPod retry, stable address, and changed address in
separate processes using the default interval and no external network.
--restart verifies bounded recovery and fresh provider writes after client exits.
--upgrade exercises v6.18.2 → v6.18.3 → v6.18.2 on internal storage,
using out/ddns-next alongside out/ddns-eval. Can combine with --restart.
--usb uses the volume worker on mock storage, with no internal client.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import io
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile

import ddns_runtime

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from tools.ddns_config import build_config, build_dnspod
sys.path.pop(0)

# HTTPS terminates on loopback. Check the exact sequence including Bearer
# isolation, zone lookup, record filters, and JSON/form payloads for both write paths.
FIXTURE = r'''
package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"os"
	"reflect"
	"strings"
	"sync"
	"time"
)

func must(err error) {
	if err != nil {
		panic(err)
	}
}

func certificate() tls.Certificate {
	public, private, err := ed25519.GenerateKey(rand.Reader)
	must(err)
	now := time.Now()
	ca := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "GS7 loopback CA"},
		NotBefore: now.Add(-time.Minute), NotAfter: now.Add(time.Hour),
		BasicConstraintsValid: true, IsCA: true, KeyUsage: x509.KeyUsageCertSign,
	}
	der, err := x509.CreateCertificate(rand.Reader, ca, ca, public, private)
	must(err)
	block := &pem.Block{Type: "CERTIFICATE", Bytes: der}
	must(os.WriteFile("/rom/etc/ssl/certs/ca-certificates.crt", pem.EncodeToMemory(block), 0644))
	key, secret, err := ed25519.GenerateKey(rand.Reader)
	must(err)
	server := &x509.Certificate{
		SerialNumber: big.NewInt(2), Subject: pkix.Name{CommonName: "GS7 loopback"},
		DNSNames:  []string{"api.ipify.org", "api.cloudflare.com", "dnsapi.cn"},
		NotBefore: ca.NotBefore, NotAfter: ca.NotAfter,
		KeyUsage:    x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	leaf, err := x509.CreateCertificate(rand.Reader, server, ca, key, private)
	must(err)
	return tls.Certificate{Certificate: [][]byte{leaf}, PrivateKey: secret}
}

const zone = "/client/v4/zones"
const records = zone + "/test-zone/dns_records"
const host = "router.example.invalid"
const old = "192.0.2.41"
const next = "192.0.2.42"

var lock sync.Mutex
var step int

func check(ok bool) {
	if !ok {
		fmt.Fprintf(os.Stderr, "unexpected HTTPS request at step %d\n", step)
		os.Exit(1)
	}
}

func serve(w http.ResponseWriter, r *http.Request) {
	lock.Lock()
	defer lock.Unlock()
	check(step < 14 && r.TLS != nil && r.TLS.ServerName == r.Host)
	pod := step >= 8
	phase := step % 4
	if pod {
		phase = (step - 8) % 3
	}
	switch {
	case phase == 0:
		check(r.Host == "api.ipify.org" && r.Method == "GET" && r.RequestURI == "/")
		check(r.Header.Get("Authorization") == "" && r.ContentLength == 0)
		_, err := io.WriteString(w, next)
		must(err)
	case pod:
		servePod(w, r, phase, step >= 11)
	default:
		serveCloudflare(w, r, phase, step >= 4)
	}
	must(http.NewResponseController(w).Flush())
	step++
	must(os.WriteFile(fmt.Sprintf("step-%d", step), nil, 0600))
}

func servePod(w http.ResponseWriter, r *http.Request, phase int, update bool) {
	check(r.Host == "dnsapi.cn" && r.Method == "POST" && r.Header.Get("Authorization") == "")
	check(r.Header.Get("Content-Type") == "application/x-www-form-urlencoded")
	check(r.ContentLength > 0 && r.ContentLength < 2048 && r.ParseForm() == nil)
	w.Header().Set("Content-Type", "application/json")
	expected := url.Values{
		"login_token": {"8123456," + strings.Repeat("Test09AB", 4)},
		"domain":      {"example.invalid"}, "sub_domain": {"router"}, "record_type": {"A"}, "format": {"json"},
	}
	if phase == 1 {
		check(r.RequestURI == "/Record.List" && reflect.DeepEqual(expected, r.PostForm))
		records := []any{}
		if update {
			records = append(records, map[string]string{"id": "913", "name": "router", "type": "A", "value": old, "enabled": "1"})
		}
		must(json.NewEncoder(w).Encode(map[string]any{"status": map[string]string{"code": "1"}, "records": records}))
		return
	}
	expected.Set("record_line", "默认")
	expected.Set("value", next)
	expected.Set("ttl", "600")
	if update {
		check(r.RequestURI == "/Record.Modify")
		expected.Set("record_id", "913")
	} else {
		check(r.RequestURI == "/Record.Create")
	}
	check(reflect.DeepEqual(expected, r.PostForm))
	_, err := io.WriteString(w, `{"status":{"code":"1"}}`)
	must(err)
}

func serveCloudflare(w http.ResponseWriter, r *http.Request, phase int, update bool) {
	check(r.Host == "api.cloudflare.com")
	check(r.Header.Get("Authorization") == "Bearer "+strings.Repeat("Test-A_9", 5))
	w.Header().Set("Content-Type", "application/json")
	record := map[string]any{"id": "", "name": host, "type": "A", "content": next,
		"ttl": float64(1), "comment": "", "proxied": false}
	if update {
		record["id"], record["comment"], record["proxied"] = "test-record", "retain", true
	}
	switch phase {
	case 1:
		check(r.Method == "GET" && r.RequestURI == zone+"?name=example.invalid&per_page=50&status=active")
		_, err := io.WriteString(w, `{"success":true,"result":[{"id":"test-zone","name":"example.invalid","status":"active"}]}`)
		must(err)
	case 2:
		check(r.Method == "GET" && r.RequestURI == records+"?name="+host+"&per_page=50&type=A")
		list := []any{}
		if update {
			record["content"], record["ttl"] = old, 300
			list = append(list, record)
		}
		must(json.NewEncoder(w).Encode(map[string]any{"success": true, "result": list}))
	case 3:
		if update {
			check(r.Method == "PUT" && r.RequestURI == records+"/test-record")
		} else {
			check(r.Method == "POST" && r.RequestURI == records)
		}
		check(r.Header.Get("Content-Type") == "application/json")
		data, err := io.ReadAll(io.LimitReader(r.Body, 2049))
		must(err)
		var got map[string]any
		check(len(data) <= 2048 && json.Unmarshal(data, &got) == nil && reflect.DeepEqual(record, got))
		_, err = io.WriteString(w, `{"success":true}`)
		must(err)
	}
}

var first time.Time
var rounds, writes int

func addressFor(mode string, n int) string {
	if mode == "restart" {
		check(n >= 1 && n <= 4)
		return fmt.Sprintf("192.0.2.%d", 41+n)
	}
	if mode == "change" && n == 2 {
		return "192.0.2.43"
	}
	return next
}

func sustained(w http.ResponseWriter, r *http.Request) {
	lock.Lock()
	defer lock.Unlock()
	check(r.TLS != nil && r.TLS.ServerName == r.Host && r.Header.Get("Authorization") == "")
	mode := os.Getenv("SCENARIO")
	if r.Host == "api.ipify.org" {
		check(r.Method == "GET" && r.RequestURI == "/" && r.ContentLength == 0)
		rounds++
		if rounds == 1 {
			first = time.Now()
		}
		elapsed := time.Since(first)
		fmt.Printf("%s address poll %d after %.2fs\n", mode, rounds, elapsed.Seconds())
		if mode != "restart" {
			check(rounds == 1 || (rounds == 2 && elapsed >= 295*time.Second && elapsed < 330*time.Second))
		}
		_, err := io.WriteString(w, addressFor(mode, rounds))
		must(err)
		must(os.WriteFile(fmt.Sprintf("poll-%d", rounds), nil, 0600))
		return
	}
	check(rounds > 0 && r.Host == "dnsapi.cn" && r.Method == "POST")
	check(r.ContentLength > 0 && r.ContentLength < 2048 && r.ParseForm() == nil)
	check(r.PostForm.Get("login_token") == "8123456,"+strings.Repeat("Test09AB", 4))
	check(r.PostForm.Get("domain") == "example.invalid" && r.PostForm.Get("sub_domain") == "router" && r.PostForm.Get("record_type") == "A")
	w.Header().Set("Content-Type", "application/json")
	if r.RequestURI == "/Record.List" {
		value := old
		if rounds > 1 && mode != "retry" {
			value = addressFor(mode, rounds-1)
		}
		_, err := fmt.Fprintf(w, `{"status":{"code":"1"},"records":[{"id":"913","name":"router","type":"A","value":"%s","enabled":"1"}]}`, value)
		must(err)
		return
	}
	check(r.RequestURI == "/Record.Modify" && r.PostForm.Get("record_id") == "913")
	writes++
	check(writes == rounds && (rounds == 1 || mode != "same"))
	address := addressFor(mode, rounds)
	check(r.PostForm.Get("value") == address)
	code := 200
	if rounds == 1 && mode == "retry" {
		code = 503
		w.WriteHeader(code)
		_, err := io.WriteString(w, `{"status":{"code":"-2","message":"temporary failure"}}`)
		must(err)
	} else {
		_, err := io.WriteString(w, `{"status":{"code":"1"}}`)
		must(err)
	}
	fmt.Printf("%s Modify %d %s HTTP %d\n", mode, writes, address, code)
	must(os.WriteFile(fmt.Sprintf("write-%d", writes), nil, 0600))
}

func main() {
	// The CA is public within this throwaway container. Private keys never leave RAM.
	cfg := &tls.Config{Certificates: []tls.Certificate{certificate()}, MinVersion: tls.VersionTLS12}
	must(os.Chmod("/rom/etc/ssl/certs/ca-certificates.crt", 0644))
	listener, err := net.Listen("tcp4", "127.0.0.1:443")
	must(err)
	handler := serve
	if os.Getenv("SCENARIO") != "" {
		handler = sustained
	}
	srv := &http.Server{Handler: http.HandlerFunc(handler), ReadTimeout: 3 * time.Second, WriteTimeout: 3 * time.Second}
	must(os.WriteFile("ready", nil, 0600))
	must(srv.Serve(tls.NewListener(listener, cfg)))
}
'''

PROBE = r"""
set -eu
umask 077
cd /tmp
test "$(uname -m)" = aarch64
test "$(awk -F: 'NR>2{gsub(/ /,"",$1); print $1}' /proc/net/dev)" = lo
for name in alidns.aliyuncs.com api.ipify.org api.cloudflare.com dnsapi.cn; do
    awk -v name="$name" '$1=="127.0.0.1" && $2==name {seen=1} END{exit !seen}' /etc/hosts
done
tar -xf -
cc -Wall -Wextra -Werror -std=c11 -Os -I/src '-DGS_HOME="/tmp/test-center"' /installer.c -lcrypto -o ctl
./ctl install < client
./ctl configure < config | grep -q '"state":"configured"'
check_client(){
    cmp "$1" test-center/ddns-go/client
    cmp "$2" test-center/ddns-go/service.json
    test "$(stat -c '%u:%a' test-center/ddns-go/service.json)" = 0:600
    ./ctl status | grep -q '"state":"stopped".*"settings":"ready"'
}
upgrade(){
    if test "$UPGRADE" = 1; then
        check_client client "$1"
        ./ctl upgrade < next
        check_client next "$1"
    fi
}
rollback(){
    if test "$UPGRADE" = 1; then
        check_client next "$1"
        ./ctl rollback
        check_client client "$1"
        echo "PASS upgraded and rolled back, original client and $1 settings intact"
    fi
}
only_fixture(){
    # Both TCP families are visible even though the fixture listens only on IPv4.
    awk '$4=="0A" {if ($2!="0100007F:01BB") bad=1; count++}
         END {exit (bad || count!=1)}' /proc/net/tcp /proc/net/tcp6
}
./fixture &
server=$!
trap 'kill "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true' EXIT
await_file(){
    i=0
    until test -e "$1"; do
        kill -0 "$server" || exit 1
        i=$((i+1))
        if test "$i" -gt 100;then
            echo "timeout waiting for $1" >&2
            ls step-* >&2 || :
            exit 1
        fi
        sleep .1
    done
}
await_success(){
    for attempt in $(seq 1 40); do
        result=$(./ctl status)
        if echo "$result" | grep -Eq '^\{"ok":true,"state":"running","dnsVerified":false,"startSource":"manual","retries":[012],"activity":5,"lastSuccess":[1-9][0-9]*\}$'; then
            only_fixture
            return 0
        fi
        sleep .1
    done
    echo "missing success event at $1: $result" >&2
    exit 1
}
await_file ready
if test -n "$SCENARIO"; then
    ./ctl configure < pod | grep -q '"state":"configured"'
    upgrade pod
    ./ctl start | grep -q '"state":"running"'
    await_file write-1
    only_fixture
    sleep 1
    client_pid(){ awk '$1=="Uid:"&&$2==48731 {split(FILENAME,p,"/");print p[3]}' /proc/[0-9]*/status; }
    pid=$(client_pid)
    test -n "$pid"
    if test "$SCENARIO" = restart; then
        # Only the isolated test container has this dedicated service UID.
        # Keep the volume mounted, but hide the executable during both retries.
        supervisor(){ awk '$1=="PPid:" {print $2}' "/proc/$1/status"; }
        owner=$(supervisor "$pid")
        test "$(readlink "/proc/$owner/exe")" = /tmp/ctl
        settings=test-center/ddns-go/service.json
        digest=$(sha256sum "$settings")
        if test -n "${mnt:-}"; then
            binary="$mnt/gs7-plugins/ddns-go/client"
            mv "$binary" "$binary.hidden"
            test ! -e "$binary" && test ! -e test-center/ddns-go/client || exit 1
            echo "USB source hidden, no internal client"
        fi
        prior=0
        for n in 1 2 3; do
            await_file "write-$n"
            sleep .6
            await_success "$n"
            echo "$result" | grep -q '"retries":'"$((n-1))"','
            latest=$(echo "$result" | sed -n 's/.*"lastSuccess":\([0-9]*\)}$/\1/p')
            test "$latest" -gt "$prior"
            prior=$latest
            pid=$(client_pid)
            test "$pid" -gt 1 && test "$(supervisor "$pid")" = "$owner" || exit 1
            grep -q '^NoNewPrivs:.*1' "/proc/$pid/status"
            test "$(sha256sum "$settings")" = "$digest"
            echo "restart verified update $n, client $pid and supervisor $owner"
            sleep .5
            kill -KILL "$pid"
            for i in $(seq 1 40); do
                test -e "/proc/$pid" || break
                sleep .05
            done
            test ! -e "/proc/$pid"
        done
        sleep 2
        kill -0 "$server"
        test ! -e "/proc/$owner"
        test ! -e poll-4
        test -z "$(client_pid)"
        if test -n "${mnt:-}"; then
            test "$(./ctl status)" = '{"ok":true,"state":"stopped","dnsVerified":false,"settings":"ready"}'
        else
            ./ctl status | grep -q '"startSource":"manual","retries":2,"exitReason":"exhausted"'
        fi
        test "$(sha256sum "$settings")" = "$digest"
        if test "$UPGRADE" = 1; then
            cmp next test-center/ddns-go/client
            cmp pod "$settings"
        else
            ./ctl configure < pod | grep -q '"state":"configured"'
        fi
        if test -n "${mnt:-}"; then
            run 1 ddns-start ddns-go
            test ! -e test-center/ddns-go/client
            test ! -e poll-4
            test "$(./ctl status)" = '{"ok":true,"state":"stopped","dnsVerified":false,"settings":"ready"}'
            echo "Missing USB program refused after retry limit"
            mv "$binary.hidden" "$binary"
        fi
        ./ctl start | grep -q '"state":"running"'
        await_file write-4
        sleep .6
        await_success 4
        ./ctl stop | grep -q '"state":"stopped"'
        sleep 1
        kill -0 "$server"
        test -z "$(client_pid)"
        test ! -e poll-5
        rollback pod
        ./ctl clear | grep -q '"state":"cleared"'
        ./ctl remove
        echo "PASS two automatic restarts, fresh DNSPod updates, retry limit, unlocked settings and manual recovery"
        exit 0
    fi
    before=$(./ctl status)
    echo "$SCENARIO $before"
    for tick in $(seq 1 335); do
        kill -0 "$server"
        if test -e poll-2; then break; fi
        sleep 1
    done
    test -e poll-2
    if test "$SCENARIO" != same; then await_file write-2; fi
    sleep 2
    kill -0 "$server"
    test "$(client_pid)" = "$pid"
    after=$(./ctl status)
    echo "$SCENARIO $after"
    if test "$SCENARIO" = retry; then
        echo "$before" | grep -q '"activity":3,"lastSuccess":0'
    else
        echo "$before" | grep -Eq '"activity":5,"lastSuccess":[1-9][0-9]*'
    fi
    stamp(){ echo "$1" | sed -n 's/.*"lastSuccess":\([0-9]*\)}$/\1/p'; }
    if test "$SCENARIO" = same; then
        test ! -e write-2
        test "$(stamp "$after")" = "$(stamp "$before")"
    else
        await_success poll-2
        test "$(stamp "$after")" -gt "$(stamp "$before")"
    fi
    ./ctl stop | grep -q '"state":"stopped"'
    rollback pod
    ./ctl clear | grep -q '"state":"cleared"'
    ./ctl remove
    echo "PASS default interval $SCENARIO"
    exit 0
fi
upgrade config
for marker in step-4 step-8 step-11 step-14; do
    if test "$marker" = step-11; then
        rollback config
        ./ctl configure < pod | grep -q '"state":"configured"'
        upgrade pod
    fi
    ./ctl start | grep -q '"state":"running"'
    await_file "$marker"
    await_success "$marker"
    ./ctl stop | grep -q '"state":"stopped"'
    ./ctl status | grep -q '"state":"stopped"'
done
kill -0 "$server"
rollback pod
./ctl clear | grep -q '"state":"cleared"'
./ctl remove
echo "PASS ARM64 ddns-go loopback HTTPS, Cloudflare POST/PUT and DNSPod Create/Modify"
echo "PASS all four writes reported activity 5, positive lastSuccess and unverified DNS"
"""


def archive(upgrade=False):
    cache = ROOT / 'out/ddns-eval'
    client = ddns_runtime.executable(cache / ddns_runtime.ARCHIVE, cache / 'checksums.txt')
    files = [('client', client)]
    if upgrade:
        cache = ROOT / 'out/ddns-next'
        candidate = ddns_runtime.executable(cache / ddns_runtime.NEXT_ARCHIVE,
                                            cache / 'checksums.txt', upgrade=True)
        files.append(('next', candidate))
    settings = build_config('router.example.invalid', 'Test-A_9' * 5)
    pod = build_dnspod('router.example.invalid', '8123456', 'Test09AB' * 4)
    with tempfile.TemporaryDirectory() as work:
        source = Path(work) / 'fixture.go'
        source.write_text(FIXTURE)
        env = dict(os.environ, GOOS='linux', GOARCH='arm64', CGO_ENABLED='0',
                   GOPROXY='off', GOTOOLCHAIN='local', GOENV='off', GOWORK='off', GOFLAGS='')
        subprocess.run(['go', 'build', '-trimpath', '-o', 'fixture', 'fixture.go'],
                       cwd=work, env=env, timeout=120, check=True)
        fixture = (Path(work) / 'fixture').read_bytes()
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode='w') as tar:
        for name, payload in [('fixture', fixture), ('config', settings), ('pod', pod), *files]:
            member = tarfile.TarInfo(name)
            member.mode = 0o500 if name == 'fixture' else 0o600
            member.size = len(payload)
            tar.addfile(member, io.BytesIO(payload))
    return data.getvalue()


def usb_probe():
    """Run the same provider assertions without a JFFS client at launch."""
    from volume_ddns import SETUP
    # Reuse the mocked block-device identity from the volume tests, keeping
    # the real compiled volume worker, installer and supervisor.
    setup = SETUP.split('if [ "$(id -u)" != 0 ];')[0]
    setup = (setup.replace('/work/home','/tmp/test-center').replace('/work/ctl','/tmp/ctl')
             .replace('cd /work','cd /tmp').replace('-o fixture','-o volume')
             .replace('result=$(./fixture ', 'result=$(./volume '))
    setup += r"""
echo 'MemAvailable: 1048576 kB' >meminfo
printf '%s\n' "$token" >"$mnt/.gs7-volume-id"
awk '$5=="/tmp/mnt/fixture"' /proc/self/mountinfo | sed 's/ - tmpfs / - ext4 /' >mountinfo
run 0 prepare ddns-go 10879138 67108864
run 0 ddns-export ddns-go
run 0 ddns-check ddns-go
./ctl remove >/dev/null
test ! -e test-center/ddns-go/client
usb_start(){
    test ! -e test-center/ddns-go/client
    run 0 ddns-start ddns-go
    echo "$result" | grep -q '"state":"running_usb"'
    ./ctl status | grep -q '"state":"running"'
    if reply=$(./ctl configure <config); then exit 1; fi
    test "$reply" = '{"ok":false,"error":"busy"}'
    test ! -e test-center/ddns-go/client
}
echo 'Using verified USB pool with simulated mount identity'
"""
    probe = PROBE.replace('./ctl configure < config', setup+'\n./ctl configure < config')
    probe = probe.replace('./ctl start | grep -q \'"state":"running"\'', 'usb_start')
    if probe.count('    usb_start\n')!=3 or './ctl start ' in probe or 'usb_start(){' not in probe:
        raise ValueError('expected three external start paths')
    return probe


def run(payload, scenario, usb=False, upgrade=False):
    hosts = ['--add-host=' + name + ':127.0.0.1'
             for name in ('alidns.aliyuncs.com', 'api.ipify.org', 'api.cloudflare.com', 'dnsapi.cn')]
    extra = ['--tmpfs=/tmp/mnt/fixture:rw,noexec,nosuid,nodev,size=128m,mode=0700',
             '-v',str(ROOT/'tools/volume_probe.c')+':/volume_probe.c:ro'] if usb else []
    cmd = ['docker', 'create', '-i', '--init', '--pull=never', '--platform=linux/arm64',
           '--network=none', '--read-only', '--cap-drop=ALL', '--cap-add=CHOWN',
           '--cap-add=SETUID', '--cap-add=SETGID', '--cap-add=KILL', '--cap-add=FOWNER',
           '--security-opt=no-new-privileges', '--pids-limit=64', '--memory=192m',
           '--tmpfs=/tmp:rw,exec,nosuid,nodev,size=96m,mode=1777',
           '--tmpfs=/rom/etc/ssl/certs:rw,noexec,nosuid,nodev,size=1m,mode=0755',
           '-e', 'UPGRADE=' + str(int(upgrade)), '-e', 'SCENARIO=' + scenario, *hosts,
           '-v', str(ROOT/'tools/ddns_install.c')+':/installer.c:ro',
           '-v', str(ROOT/'src')+':/src:ro', *extra, 'gs7-dev:arm64', 'sh', '-ec', usb_probe() if usb else PROBE]
    cid = subprocess.check_output(cmd, text=True, timeout=120).strip()
    try:
        subprocess.run(['docker', 'start', '-ai', cid], input=payload, check=True, timeout=440 if scenario else 120)
    finally:
        subprocess.run(['docker', 'rm', '-f', cid], check=True, timeout=20, stdout=subprocess.DEVNULL)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--restart', action='store_true', help='test client recovery, retry limit and manual restart')
    modes.add_argument('--sustained', action='store_true', help='test one default 300-second cycle in three parallel containers')
    storage = parser.add_mutually_exclusive_group()
    storage.add_argument('--upgrade', action='store_true', help='exercise upgrade and rollback with both pinned clients')
    storage.add_argument('--usb', action='store_true', help='start via the volume worker with no internal executable')
    args = parser.parse_args()
    payload = archive(args.upgrade)
    if not args.sustained:
        return run(payload, 'restart' if args.restart else '', args.usb, args.upgrade)
    with ThreadPoolExecutor(max_workers=3) as pool:
        jobs = [pool.submit(run, payload, name, args.usb, args.upgrade) for name in ('retry', 'same', 'change')]
        for job in jobs:
            job.result()


if __name__ == '__main__':
    main()
