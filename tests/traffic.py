"""Exercise the real status writer against local /proc/net/dev fixtures only."""
import json
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
HARNESS = r'''
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static FILE *fixture(const char *path,const char *mode){
 if(strcmp(path,"/proc/net/dev")||strcmp(mode,"r"))abort();
 return fopen("fixture",mode);
}
#define fopen fixture
#include "traffic.h"
#undef fopen
int main(void){
 fputs("{\"ok\":true",stdout);
 gs_traffic_status(stdout);
 fputs("}",stdout);
 return 0;
}
'''
HEADER = ('Inter-|   Receive                                                |  Transmit\n'
          ' face |bytes    packets errs drop fifo frame compressed multicast|'
          'bytes    packets errs drop fifo colls carrier compressed\n')
MAX = '18446744073709551615'


def line(name, rx='1', tx='2'):
    fields = ['0'] * 16
    fields[0], fields[8] = rx, tx
    return '  ' + name + ': ' + '  '.join(fields) + '\n'


with tempfile.TemporaryDirectory() as tmp:
    binary = Path(tmp) / 'traffic'
    subprocess.run(['cc', '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-I', ROOT / 'src',
                    '-x', 'c', '-', '-o', binary], input=HARNESS.encode(), check=True)

    def check(data, expected):
        if data is not None:
            (Path(tmp) / 'fixture').write_bytes(data.encode())
        raw = subprocess.check_output([binary], cwd=tmp, timeout=3)
        assert json.loads(raw) == {'ok': True, 'traffic': expected}, raw

    check(None, [])
    check('', [])
    check(HEADER, [])
    check(HEADER + line('lo'), [])
    check(HEADER + line('lo') + line('eth0.2', MAX, '9007199254740993') + line('br-lan'),
          [{'name': 'eth0.2', 'rx': MAX, 'tx': '9007199254740993'},
           {'name': 'br-lan', 'rx': '1', 'tx': '2'}])
    full = HEADER + ''.join(line('eth' + str(i)) for i in range(32))
    check(full + line('lo'), [{'name': 'eth' + str(i), 'rx': '1', 'tx': '2'} for i in range(32)])
    check(full + line('extra'), [])
    check(HEADER.replace('Transmit', 'Other') + line('eth0'), [])
    check(HEADER.replace('carrier', '') + line('eth0'), [])
    good = line('eth0')
    check(HEADER + good + good, [])
    for bad in ('', 'é', '-wan', '.bad', 'eth 0', 'eth:1', 'a"b', 'a\\b', 'x'*16, 'x'*512):
        check(HEADER + good + line(bad), [])
    for bad in ('+1', '-1', '', '01', '42.5', '1e9', '1\x00', str(int(MAX)+1), '9'*21):
        check(HEADER + good + line('eth1', tx=bad), [])
    for bad in (line('wan')[:-1], line('wan')[:-3] + '\n', line('wan')[:-1] + ' 0\n',
                line('wan').replace('  0', '  -1', 1), ' '*512 + line('wan')):
        check(HEADER + good + bad, [])
print('PASS traffic read-only status, decimal counters, interface limits and malformed snapshots')
