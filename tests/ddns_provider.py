"""Pinned ddns-go v6.18.2 against loopback Cloudflare and DNSPod HTTPS fixtures.

Requires local Go 1.20+ (standard library only), the cached gs7-dev:arm64 image
and pinned release inputs used by ddns_service.py. No online dependencies.
The test CA, TLS key, host mappings and all listeners live in the isolated
container. Success means the client made the expected requests only.
"""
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

func main() {
	// The CA is public within this throwaway container. Private keys never leave RAM.
	cfg := &tls.Config{Certificates: []tls.Certificate{certificate()}, MinVersion: tls.VersionTLS12}
	must(os.Chmod("/rom/etc/ssl/certs/ca-certificates.crt", 0644))
	listener, err := net.Listen("tcp4", "127.0.0.1:443")
	must(err)
	srv := &http.Server{Handler: http.HandlerFunc(serve), ReadTimeout: 3 * time.Second, WriteTimeout: 3 * time.Second}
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
        if echo "$result" | grep -Eq '^\{"ok":true,"state":"running","dnsVerified":false,"activity":5,"lastSuccess":[1-9][0-9]*\}$'; then
            return 0
        fi
        sleep .1
    done
    echo "missing success event at $1: $result" >&2
    exit 1
}
await_file ready
for marker in step-4 step-8 step-11 step-14; do
    if test "$marker" = step-11; then
        ./ctl configure < pod | grep -q '"state":"configured"'
    fi
    ./ctl start | grep -q '"state":"running"'
    await_file "$marker"
    await_success "$marker"
    ./ctl stop | grep -q '"state":"stopped"'
    ./ctl status | grep -q '"state":"stopped"'
done
kill -0 "$server"
./ctl clear | grep -q '"state":"cleared"'
./ctl remove
echo "PASS ARM64 ddns-go loopback HTTPS, Cloudflare POST/PUT and DNSPod Create/Modify"
echo "PASS all four writes reported activity 5, positive lastSuccess and unverified DNS"
"""


def archive():
    cache = ROOT / 'out/ddns-eval'
    client = ddns_runtime.executable(cache / ddns_runtime.ARCHIVE, cache / 'checksums.txt')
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
        for name, payload in [('fixture', fixture), ('config', settings), ('pod', pod), ('client', client)]:
            member = tarfile.TarInfo(name)
            member.mode = 0o500 if name == 'fixture' else 0o600
            member.size = len(payload)
            tar.addfile(member, io.BytesIO(payload))
    return data.getvalue()


def main():
    payload = archive()
    hosts = ['--add-host=' + name + ':127.0.0.1'
             for name in ('alidns.aliyuncs.com', 'api.ipify.org', 'api.cloudflare.com', 'dnsapi.cn')]
    cmd = ['docker', 'create', '-i', '--init', '--pull=never', '--platform=linux/arm64',
           '--network=none', '--read-only', '--cap-drop=ALL', '--cap-add=CHOWN',
           '--cap-add=SETUID', '--cap-add=SETGID', '--cap-add=KILL', '--cap-add=FOWNER',
           '--security-opt=no-new-privileges', '--pids-limit=64', '--memory=192m',
           '--tmpfs=/tmp:rw,exec,nosuid,nodev,size=96m,mode=1777',
           '--tmpfs=/rom/etc/ssl/certs:rw,noexec,nosuid,nodev,size=1m,mode=0755',
           *hosts, '-v', str(ROOT/'tools/ddns_install.c')+':/installer.c:ro',
           '-v', str(ROOT/'src')+':/src:ro', 'gs7-dev:arm64', 'sh', '-ec', PROBE]
    cid = subprocess.check_output(cmd, text=True, timeout=20).strip()
    try:
        subprocess.run(['docker', 'start', '-ai', cid], input=payload, check=True, timeout=60)
    finally:
        subprocess.run(['docker', 'rm', '-f', cid], check=True, timeout=20, stdout=subprocess.DEVNULL)


if __name__ == '__main__':
    main()
