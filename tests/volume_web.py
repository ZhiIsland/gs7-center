"""P6-07/P6-08/P6-10 isolated ARM64 center_api.h tests. No mounts, USB or swap commands.

The harness calls gs_input/gs_output directly, modelling the server's HTTPS
flag. It does not exercise an ASUS httpd authentication or transport layer.
Only the mock /tmp/volume executable can receive volume operation arguments.
"""
import json
from pathlib import Path
import re
import subprocess
import time

ROOT = Path(__file__).resolve().parents[1]
LABEL = 'GS7_Test-2'
DEVICE = '8:17'
MARKER = 'synthetic-volume-223344'
PLUGIN = 'sample_1-x'
ACTIONS = {
    'prepare': (PLUGIN, 'ready'), 'check': (PLUGIN, 'ready'),
    'remove-empty': (PLUGIN, 'absent'), 'swap-prepare': ('16', 'ready'),
    'swap-on': ('32', 'active'), 'swap-off': ('64', 'inactive'),
    'swap-remove': ('128', 'absent'),
    'ddns-export': ('ddns-go', 'ready'), 'ddns-check': ('ddns-go', 'verified'),
    'ddns-start': ('ddns-go', 'running_usb'), 'ddns-restore': ('ddns-go', 'restored'),
    'ddns-remove': ('ddns-go', 'absent'), 'ddns-install': ('ddns-go', 'ready'),
}
DIAGNOSTICS = {
    'diag-export': 'ready', 'diag-check': 'verified',
    'diag-restore': 'restored', 'diag-remove': 'absent',
}
ACTIONS.update({op: ('memcheck', result) for op, result in DIAGNOSTICS.items()})
ERRORS = {
    1: 'denied', 2: 'usage', 3: 'unavailable', 4: 'busy', 5: 'not_empty',
    6: 'uncertain', 7: 'active', 8: 'low_memory', 9: 'swap_failed', 10: 'download', 124: 'timeout', 127: 'uncertain',
}

SETUP = r"""
set -eu
umask 077
test "$(uname -m)" = aarch64
test "$(awk -F: 'NR>2{gsub(/ /,"",$1);print $1}' /proc/net/dev)" = lo
test ! -e /tmp/mnt
cat > web.c <<'C'
#define GS_HOME "/tmp/test-center"
#define GS_JOB_HOME "/tmp/jobs"
#define GS_VOLUME_CTL "/tmp/volume"
static int https;
#define GS_DDNS_WEB https
#include "center_api.h"
int main(int argc,char **argv){
    if(argc==2 && !strcmp(argv[1],"slot-status")){
        /* Test-only failure diagnostics. Never print the token or snapshot. */
        int fd=gs_job_slot("volume",-1);
        int rc;
        if(fd<0){puts("missing");return 0;}
        if(flock(fd,LOCK_EX|LOCK_NB))puts("locked");
        else if(pread(fd,&rc,sizeof(rc),offsetof(struct gs_volume_job,rc))!=sizeof(rc))puts("empty");
        else printf("rc=%d\n",rc);
        return close(fd);
    }
    if(argc==2 && !strcmp(argv[1],"expire")){
        /* Backdate only the completed fixture, without modifying real clocks. */
        int fd=open(GS_JOB_HOME "/volume",O_WRONLY|O_NOFOLLOW);
        long long started=gs_mem_ms()-60000;
        if(fd<0||flock(fd,LOCK_EX|LOCK_NB))return 4;
        if(pwrite(fd,&started,sizeof(started),offsetof(struct gs_volume_job,started))!=sizeof(started))return 5;
        return close(fd);
    }
    https=argc==1;
    if(https&&!access("/tmp/hold-home",F_OK)){
        int dir=open(GS_HOME,O_RDONLY|O_DIRECTORY);
        if(dir<0||flock(dir,LOCK_EX|LOCK_NB))return 9;
    }
    char body[8192];
    size_t n=fread(body,1,sizeof(body),stdin);
    FILE *f=fmemopen(body,n,"r");
    if(!f||n==sizeof(body))return 2;
    gs_input(NULL,f,n,NULL);
    fclose(f);
    gs_output(NULL,stdout);
    for(size_t i=0;i<sizeof(gs_op);i++)if(gs_op[i])return 3;
    return 0;
}
C
cc -Wall -Werror -Os -I/src web.c -lcrypto -o web
cat > volume <<'SH'
#!/bin/sh
set -eu
printf '%s\n' "$@" >> /tmp/args
while test -f /tmp/hold; do sleep .05; done
read -r code < /tmp/code
if test "$1" = diag-run; then
    test "$#" = 5
    cat /tmp/listing
    exit "$code"
fi
if test "$1" = swap-info; then
    test "$#" = 4
    cat /tmp/listing
    exit "$code"
fi
if test "$1" = devices || test "$1" = candidates; then
    test "$#" = 1
    cat /tmp/listing
    exit "$code"
fi
# Deliberately contradict the exit status. No helper output may reach the UI.
if test "$code" = 0; then
    echo '{"ok":false,"error":"mock_failed"}'
else
    echo '{"ok":true,"state":"active"}'
fi
echo 'mock diagnostic' >&2
exit "$code"
SH
chmod 700 volume
echo 0 > code
: > args
"""


def request(action, plugin=None):
    return f'volume:{action} {LABEL} {DEVICE} {MARKER} {plugin or ACTIONS[action][0]}'


def expected_args(action, plugin=None):
    result = [action, '/tmp/mnt/' + LABEL, DEVICE, MARKER, plugin or ACTIONS[action][0]]
    if action in ('prepare', 'check'):
        result += ['8388608', '67108864']
    return result


def exercise(cid):
    def run(*args, data=b''):
        return subprocess.run(['docker', 'exec', '-i', cid, *args], input=data,
                              stdout=subprocess.PIPE, check=True, timeout=8).stdout

    def api(body, https=True):
        data = body.encode() if isinstance(body, str) else body
        raw = run('./web', *([] if https else ['http']), data=data)
        result = json.loads(raw)
        assert isinstance(result, dict) and type(result.get('ok')) is bool, 'invalid API response shape'
        assert b'mock' not in raw and MARKER.encode() not in raw, 'private fixture data in API response'
        return result

    def reject(body, https=True):
        result = api(body, https)
        assert result['ok'] is False, 'expected rejected request'

    known = set()

    def start(action, plugin=None):
        reply = api(request(action, plugin))
        assert reply['ok'] and reply['state'] == 'running', reply
        job = reply['jobId']
        assert re.fullmatch('[a-f0-9]{32}', job) and job not in known, job
        known.add(job)
        return 'volume:poll ' + job

    def finish(poll, action, code=0, plugin=None):
        deadline = time.monotonic() + 6
        while True:
            reply = api(poll)
            assert reply['ok'], reply
            if reply['state'] != 'running':
                break
            assert time.monotonic() < deadline, 'volume job did not finish'
            time.sleep(.05)
        if code:
            assert reply['state'] == 'failed' and reply['error'] == ERRORS[code], reply
        else:
            assert reply['state'] == ACTIONS[action][1] and 'error' not in reply, reply
        argv = run('cat', 'args').decode().splitlines()
        assert argv == expected_args(action, plugin), argv

    run('sh', '-s', data=SETUP.encode())
    secure, plain = api('status'), api('status', False)
    for capability in ('volumeControl', 'volumeDdns', 'volumeDdnsInstall', 'volumePicker', 'volumeSetup', 'volumeSwapInfo', 'volumeDiagnostics'):
        assert secure.get(capability) is True and capability not in plain
    status = api('volume:status')
    assert status['ok'] and status['ext4Registered'] in (-1, 0, 1), status
    for key in ('memAvailableKiB', 'swapTotalKiB', 'swapFreeKiB', 'activeSwaps'):
        assert type(status[key]) is int and status[key] >= -1, status
    assert status['memAvailableKiB'] > 0
    assert status['swapTotalKiB'] >= status['swapFreeKiB']
    registered = run('cat', '/proc/filesystems').decode().splitlines()
    assert status['ext4Registered'] == int(any(s.strip() == 'ext4' for s in registered))

    valid = request('prepare')
    reject('volume:status', False)
    for action in ACTIONS:
        reject(request(action), False)
    for body in ('volume:', 'volume:status extra', 'volume:poll', 'volume:poll ' + 'A'*32,
                 'volume:poll ' + '0'*31, 'volume:poll ' + '0'*33, 'volume:poll ' + '0'*32,
                 valid.replace('prepare', 'format'), valid.rsplit(' ', 1)[0], valid + ' 99',
                 valid + '\n', valid + '\x00ignored', valid.replace(' ', '\t'), 'volume:' + 'a'*4200):
        reject(body)
    for part, values in [
        (LABEL, ('../disk', '/tmp/mnt/disk', '-disk', 'x'*65, '盘')),
        (MARKER, ('a'*15, 'b'*65, 'bad/marker-file-sample')),
        (PLUGIN, ('gs7-swap', 'a'*65, '../other', '_private', 'bad.plugin')),
        (DEVICE, ('8', '8:', ':1', '8:1:2', '08:1', '8:01', '-1:0', '8:a', '4294967296:0', '8:4294967296')),
    ]:
        for value in values:
            reject(valid.replace(part, value))
    for value in ('0', '8', '15', '17', '256', '-16', '16MiB', PLUGIN):
        reject(request('swap-on').rsplit(' ', 1)[0] + ' ' + value)
    for action in ACTIONS:
        if not action.startswith('ddns-'):
            continue
        prefix = request(action).rsplit(' ', 1)[0]
        for value in ('16', 'memcheck', 'DDNS-Go', '../ddns-go', 'ddns-go extra'):
            reject(prefix + ' ' + value)
    for action in (*DIAGNOSTICS, 'diag-run'):
        reject(request(action, 'uptime'), False)
        for wrong in ('ddns-go', 'gs7-swap', '16', PLUGIN, 'Uptime', 'uptime extra', '../memcheck'):
            reject(request(action, wrong))
        body = request(action, 'memcheck')
        for invalid in (body.rsplit(' ', 1)[0], body.replace(LABEL, '../x'),
                        body.replace(DEVICE, '8:01'), body.replace(MARKER, 'short'),
                        body + '\x00ignored', body + '\n'):
            reject(invalid)
    reject(request('diag-check').replace('diag-check', 'diag-start'))
    usb_start = request('ddns-start')
    for body in (usb_start.replace(LABEL, '/tmp/mnt/disk'), usb_start.replace(MARKER, 'short'),
                 usb_start.replace(DEVICE, '8:1:1'), usb_start.replace('ddns-start', 'ddns-run'),
                 usb_start + '\n', usb_start + '\x00ignored'):
        reject(body)
    disabled = api('off:storage')
    assert 'volumeDdns' not in disabled and 'volumeDiagnostics' not in disabled
    for action in (*DIAGNOSTICS, 'diag-run'):
        reject(request(action, 'uptime'))
    reject(usb_start)
    assert disabled['enabled']['storage'] == 0 and not disabled.get('volumeControl')
    reject('volume:status')
    reject(valid)
    enabled = api('on:storage')
    assert enabled['enabled']['storage'] == 1 and enabled['volumeControl'] is enabled['volumeDdns'] is enabled['volumeDdnsInstall'] is True
    assert run('cat', 'args') == b'', 'invalid request or status invoked mock'
    print('PASS volume status, HTTP rejection, storage switch and invalid input')

    run('touch', 'hold')
    first = start('prepare')
    run('touch', 'hold-home')
    assert api(first)['state'] == 'running'
    reject(request('diag-export'))
    run('rm','hold-home')
    reject(first, False)
    reject(request('swap-on'))
    reject(request('diag-restore'))
    reject(usb_start)
    reject('volume:poll ' + '0'*32)
    assert api('volume:status')['ok']
    run('rm', 'hold')
    finish(first, 'prepare')
    slot = run('cat', 'jobs/volume')
    assert first.split()[1].encode() in slot and MARKER.encode() not in slot
    assert run('stat', '-c', '%a', 'jobs', 'jobs/volume').splitlines() == [b'700', b'600']
    assert api('off:storage')['enabled']['storage'] == 0
    reject(first)
    assert api('on:storage')['enabled']['storage'] == 1
    for action in ACTIONS:
        if action == 'prepare':
            continue
        run('sh', '-ec', ': > args')
        if action == 'ddns-start':
            assert api('status')['ddnsGo']['state'] == 'absent'
            run('touch', 'hold')
        poll = start(action)
        reject(first)
        if action == 'ddns-start':
            assert api(poll)['state'] == 'running'
            reject(request('ddns-remove'))
            reject(request('prepare'))
            reject(poll, False)
            run('rm', 'hold')
        finish(poll, action)
        if action == 'ddns-start':
            run('./web', 'expire')
            reject(poll)
    for action in DIAGNOSTICS:
        run('sh', '-ec', ': > args')
        finish(start(action, 'uptime'), action, plugin='uptime')
        slot = run('cat', 'jobs/volume')
        assert all(value.encode() not in slot for value in (MARKER, LABEL, 'uptime'))
    print('PASS mutual exclusion, stale/expired jobs, CLI arguments and states including both diagnostics')
    for code in (3, 4, 124):
        run('sh', '-ec', ': > args; cat > code', data=f'{code}\n'.encode())
        finish(start('diag-restore'), 'diag-restore', code)

    for code in ERRORS:
        run('sh', '-ec', ': > args; cat > code', data=f'{code}\n'.encode())
        finish(start('check'), 'check', code)
    for code in (4, 124):
        run('sh', '-ec', ': > args; cat > code', data=f'{code}\n'.encode())
        finish(start('ddns-start'), 'ddns-start', code)
    reject('volume:devices', False)
    reject('volume:devices ' + ' '.join([LABEL, DEVICE, MARKER, 'ddns-go']))
    assert api('off:storage')['enabled']['storage'] == 0
    reject('volume:devices')
    reject('volume:candidates')
    assert api('on:storage')['enabled']['storage'] == 1
    disk = dict(label='Backup', device='8:1', marker='sample-token-123456', freeKiB=210345)
    for devices, valid in [([], True), ([disk], True), ([dict(disk, label=f'USB{i}') for i in range(8)],True),
                            ([disk]*9,False), ([dict(disk, label='../unsafe')],False),
                            ([dict(disk, marker='short')],False), ([dict(disk, device='0:01')],False),
                            ([dict(disk, freeKiB=2**53)],False), ([dict(disk, extra='mock')],False)]:
        data = json.dumps(dict(ok=True,state='ready',devices=devices),separators=(',',':'))
        run('sh','-ec','echo 0 >code; cat >listing', data=(data+chr(10)).encode())
        job=api('volume:devices')['jobId']
        query='volume:poll '+job
        for _ in range(60):
            result=api(query)
            if result.get('state')!='running':break
            time.sleep(.05)
        if valid:
            assert result==json.loads(data), result
            reject(query)
            assert run('cat','jobs/volume')==b''
        else:
            assert result['state']=='failed',result
    print('PASS explicit HTTPS disk picker, bounded and single-use, malformed replies refused')
    candidate = dict(label='NewDisk',device='8:17',mountId=91,freeKiB=204800)
    register = 'volume:register NewDisk 8:17 91'
    def completed(body):
        query = 'volume:poll '+api(body)['jobId']
        for _ in range(60):
            result = api(query)
            if result.get('state') != 'running':
                return query,result
            time.sleep(.05)
        raise AssertionError('unfinished volume task')

    def diagnostic(plugin, raw, case, expected, code=0):
        run('sh', '-ec', f'echo {code} >code; : >args; cat >listing', data=raw)
        poll, reply = completed(request('diag-run', plugin))
        assert run('cat', 'args').decode().splitlines() == expected_args('diag-run', plugin)
        if reply != expected:
            # Distinguish truncated fixture input, a failed helper and a rejected
            # poll without logging identifiers, helper output or request bodies.
            listing = run('cat', 'listing')
            slot = run('./web', 'slot-status').decode().strip()
            state = reply.get('state')
            error = reply.get('error')
            raise AssertionError({
                'plugin': plugin, 'case': case, 'exit_fixture': code,
                'bytes_expected': len(raw), 'bytes_staged': len(listing),
                'fixture_matches': listing == raw, 'slot': slot,
                'ok': reply['ok'],
                'state': state if state in ('done', 'failed', 'running') else 'other',
                'error': error if error in ERRORS.values() else 'other',
            })
        if reply.get('state') == 'done':
            reject(poll)
            assert not run('cat', 'jobs/volume')

    memory = b'{"ok":true,"state":"done","memory":[123,86,50,9]}\n'
    uptime = b'{"ok":true,"state":"done","uptimeSeconds":9999999999}\n'
    unavailable = dict(ok=True, state='failed', error='unavailable')
    for plugin, raw, wrong in [('memcheck', memory, uptime), ('uptime', uptime, memory)]:
        diagnostic(plugin, raw, 'valid', json.loads(raw))
        for case, bad in [('wrong-plugin', wrong), ('missing-newline', raw[:-1]),
                          ('trailing-nul', raw+b'\x00'), ('duplicate', raw+raw),
                          ('extra-field', raw.replace(b'}', b',"extra":"mock"}')),
                          ('size-limit', b'x'*2048)]:
            diagnostic(plugin, bad, case, unavailable)
        for code in (1, 4, 124):
            diagnostic(plugin, raw, 'helper-error', dict(ok=True, state='failed', error=ERRORS[code]), code)
    for i, values in enumerate((b'0,0,0,0', b'12,13,0,0', b'12,0,1,2', b'12,01,0,0', b'1,0,0', b'1,0,0,0,0',
                                b'12, 1,0,0', b'9007199254740992,0,0,0', b'99999999999999999999,0,0,0')):
        diagnostic('memcheck', memory.replace(b'123,86,50,9', values), f'invalid-memory-{i}', unavailable)
    for i, value in enumerate((b'00', b'10000000000', b'-1', b'1e3', b'+1', b' 1', b'')):
        diagnostic('uptime', uptime.replace(b'9999999999', value), f'invalid-uptime-{i}', unavailable)
    diagnostic('uptime', uptime.replace(b'9999999999', b'0'), 'zero', dict(ok=True, state='done', uptimeSeconds=0))
    print('PASS one-time diagnostic snapshots, exact counts, numeric limits, cross-plugin and failure rejection')

    info = f'volume:swap-info {LABEL} {DEVICE} {MARKER}'
    reject(info, False)
    for bad in (info+' 16',info.replace(LABEL,'../x'),info.replace(DEVICE,'8:01'),
                info.replace(MARKER,'short'),info.rsplit(' ',1)[0]):
        reject(bad)
    assert 'volumeSwapInfo' not in api('off:storage')
    reject(info)
    assert api('on:storage')['volumeSwapInfo']
    def snapshot(raw,code=0):
        run('sh','-ec',f'echo {code} >code; : >args; cat >listing',data=raw)
        poll,reply=completed(info)
        assert run('cat','args').decode().splitlines()==['swap-info','/tmp/mnt/'+LABEL,DEVICE,MARKER]
        return poll,reply
    for state in ('absent','inactive','active'):
        for size in ([0] if state=='absent' else [16,32,64,128]):
            record=dict(ok=True,state=state,sizeMiB=size)
            raw=(json.dumps(record,separators=(',',':'))+chr(10)).encode()
            poll,reply=snapshot(raw)
            assert reply==record
            reject(poll)
            assert not run('cat','jobs/volume')
    assert snapshot(raw,6)[1]==dict(ok=True,state='failed',error='uncertain')
    for bad in (raw[:-1],raw+raw,raw+b'junk',raw+b'\x00',b'x'*2048,
                raw.replace(b'128',b'0'),raw.replace(b'128',b'48'),raw.replace(b'128',b'0128'),
                raw.replace(b'active',b'absent'),raw.replace(b'active',b'unknown'),
                raw.replace(b'128',b'128,"extra":"mock"')):
        assert snapshot(bad)[1]==dict(ok=True,state='failed',error='unavailable')
    print('PASS swap-info: HTTPS/storage, exact target, all capacities, single-use and malformed output')

    def listing(items):
        data = json.dumps(dict(ok=True,state='ready',devices=items),separators=(',',':'))
        run('sh','-ec',': >args; cat >listing',data=(data+chr(10)).encode())
        return completed('volume:candidates')

    reject(register)
    reject('volume:candidates',False)
    reject('volume:candidates extra')
    for malformed in [disk,dict(candidate,mountId=0),dict(candidate,mountId='91'),
                      dict(candidate,mountId=2**32),dict(candidate,freeKiB=-1)]:
        assert listing([malformed])[1]['state']=='failed'
        reject(register)
    assert listing([])[1]['devices']==[]
    reject(register)
    assert listing([candidate])[1]['devices']==[candidate]
    run('./web','expire')
    reject(register)
    assert listing([candidate])[1]['devices']==[candidate]
    run('sh','-ec',': >args')
    finish(start('check'),'check')
    reject(register)
    query,snapshot=listing([candidate])
    assert snapshot['devices']==[candidate]
    reject(query)
    reject(register,False)
    for bad in ('Wrong 8:17 91','NewDisk 8:16 91','NewDisk 8:17 92','NewDisk 8:17 091',
                'NewDisk 8:17 91 extra','NewDisk 8:17 0','NewDisk 8:17 4294967296'):
        reject('volume:register '+bad)
    assert completed(register)[1]=={'ok':True,'state':'ready'}
    assert run('cat','args').decode().splitlines()==['candidates','register','/tmp/mnt/NewDisk','8:17','91']
    reject(register)
    print('PASS HTTPS registration requires current candidate, exact mount identity and one-time selection')
    assert run('sh', '-ec', 'test ! -e /tmp/mnt') == b''
    print('PASS volume exit code errors and ignored contradictory helper output')


def main():
    cmd = ['docker', 'create', '--init', '--pull=never', '--platform=linux/arm64',
           '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
           '--pids-limit=48', '--memory=192m', '--tmpfs=/tmp:rw,exec,nosuid,nodev,size=48m,mode=1777',
           '-w', '/tmp', '-v', str(ROOT/'src') + ':/src:ro', 'gs7-dev:arm64', 'sleep', '120']
    cid = subprocess.check_output(cmd, text=True, timeout=120).strip()
    try:
        subprocess.run(['docker', 'start', cid], check=True, timeout=20, stdout=subprocess.DEVNULL)
        exercise(cid)
    finally:
        subprocess.run(['docker', 'rm', '-f', cid], check=True, timeout=20, stdout=subprocess.DEVNULL)


if __name__ == '__main__':
    main()
