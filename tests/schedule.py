"""Exercise schedule.h in a private volatile directory. No router or cron access."""
import argparse
import concurrent.futures
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
SOURCE = r'''
#define _GNU_SOURCE
#include <stdlib.h>
#include <stdint.h>
#include <time.h>
#include <unistd.h>
#define GS_JOB_HOME "./jobs"
static time_t fake_wall;
#define GS_SCHEDULE_TIME() fake_wall
#ifndef REAL_SAMPLE
static int synced,mode,sync_checks,samples;
static int sample(unsigned action,uint64_t *value){
 samples++;
 if(mode==1)return -1;
 if(mode==2)_exit(23);
 *value=action==1?65536:120;
 return 0;
}
#define GS_SCHEDULE_SAMPLE sample
#define GS_SCHEDULE_SYNCED() (++sync_checks,synced)
#endif
#include "schedule.h"
int main(int argc,char **argv){
 if(setenv("TZ","UTC0",1))return 2;
 tzset();
#ifdef REAL_SAMPLE
 if(argc!=2)return 2;
 if(!strcmp(argv[1],"exercise")){
  /* Freeze the minute while reading the live sysinfo values. */
  fake_wall=time(NULL);
  struct tm tm;
  char op[32];
  if(!localtime_r(&fake_wall,&tm))return 2;
  for(int i=0;i<2;i++){
   snprintf(op,sizeof(op),"set %s %02d:%02d",i?"uptime":"memory",tm.tm_hour,tm.tm_min);
   gs_schedule_reply(stdout,op);puts("");
   gs_schedule_reply(stdout,"enable");puts("");
   gs_schedule_reply(stdout,"tick");puts("");
   gs_schedule_minute();
   gs_schedule_reply(stdout,"tick");puts("");
   gs_schedule_reply(stdout,"delete");puts("");
  }
  return 0;
 }
#else
 if(argc!=5)return 2;
 fake_wall=(time_t)strtoll(argv[2],NULL,10);
 synced=atoi(argv[3]);
 mode=atoi(argv[4]);
 if(!strcmp(argv[1],"silent")){
  int before;
  synced=0;
  errno=EINTR;
  gs_schedule_minute();
  if(samples||errno!=EINTR)return 3;
  synced=1;
  int dir=open(GS_JOB_HOME,O_RDONLY|O_DIRECTORY);
  if(dir<0||flock(dir,LOCK_EX|LOCK_NB))return 7;
  errno=EINTR;
  gs_schedule_minute();
  if(samples||errno!=EINTR)return 8;
  close(dir);
  gs_schedule_minute();
  if(samples!=1||errno!=EINTR)return 4;
  before=sync_checks;
  gs_schedule_minute();
  if(sync_checks!=before||samples!=1)return 5;
  fake_wall+=60;
  gs_schedule_minute();
  if(sync_checks==before||samples!=1)return 6;
  return 0;
 }
 if(!strcmp(argv[1],"worker")){
  gs_schedule_minute();
  return samples?10:0;
 }
#endif
 gs_schedule_reply(stdout,argv[1]);
 return 0;
}
'''
FLAGS = ['-std=gnu11', '-O2', '-Wall', '-Wextra', '-Werror']
DUE = '2026-12-20 09:30:00'


def simulated():
    with tempfile.TemporaryDirectory() as folder:
        base = Path(folder)
        jobs = base / 'jobs'
        data = jobs / 'schedule'
        other = base / 'unrelated'
        other.write_text('keep')
        subprocess.run(['cc', *FLAGS, '-I', ROOT/'src', '-x', 'c', '-', '-o', base/'probe'],
                       input=SOURCE.encode(), check=True, timeout=20)

        def call(command, at=DUE, synced=True, mode=0, error=None):
            when = int(datetime.fromisoformat(at).replace(tzinfo=timezone.utc).timestamp())
            p = subprocess.run([base/'probe', command, str(when), str(int(synced)), str(mode)],
                               cwd=base, capture_output=True, timeout=3)
            if mode == 2:
                assert p.returncode == 23 and not p.stdout
                return
            assert p.returncode == 0, p.stderr
            reply = json.loads(p.stdout)
            if error:
                assert reply == {'ok': False, 'error': 'schedule_' + error}, reply
            return reply

        for op in ('status', 'tick', 'delete'):
            assert call(op)['state'] == 'absent' and not jobs.exists()
        for op in ('', 'enable', 'disable', 'set', 'set clock 09:30', 'set uptime 9:30',
                   'set memory 09:60', 'set memory 24:00', 'set memory 23:59 ',
                   'set uptime 10:00\n', 'set uptime 1e:20', 'tick now', 'delete schedule',
                   'set memory 09:30; echo', 'set ../memory 00:00', 'set uptime -1:10'):
            call(op, error='rejected')
        assert not jobs.exists()
        op = 'set memory 09:30'
        assert call(op)['state'] == 'disabled'
        fd = os.open(jobs, os.O_RDONLY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            for command in ('enable', 'tick', 'delete'):
                call(command, error='busy')
        finally:
            os.close(fd)
        assert call('enable', '2026-12-19 09:31')['state'] == 'skipped'
        assert not call('tick', '2026-12-19 09:30')['ran']
        assert call('delete')['state'] == 'absent'
        assert call(op)['state'] == 'disabled'
        assert call('tick')['value'] is None
        assert call('enable', synced=False)['state'] == 'clock'
        for at in ('1970-01-01 09:30', '2100-01-01 09:30'):
            out = call('tick', at)
            assert not out['ran'] and not out['clockReady'] and not out['lastDate']
        assert call('tick', synced=False)['state'] == 'clock'
        assert call('tick', '2026-12-20 09:29:59')['state'] == 'waiting'
        initial = data.stat()
        assert call('status')['state'] == 'waiting'
        assert call('tick', '2026-12-20 09:29:59')['state'] == 'waiting'
        assert initial.st_ino == data.stat().st_ino and initial.st_mtime_ns == data.stat().st_mtime_ns
        with concurrent.futures.ThreadPoolExecutor(8) as pool:
            replies = list(pool.map(call, ['tick'] * 24))
        assert sum(x.get('ran', False) for x in replies) == 1
        assert all(x.get('state') == 'done' or x.get('error') == 'schedule_busy' for x in replies)
        initial = data.stat()
        for command in ('tick', op, 'enable', 'status'):
            reply = call(command, '2026-12-20 09:30:59')
            assert reply == dict(ok=True, action='memory', at='09:30', enabled=True, clockReady=True,
                                 state='done', lastDate=20261220, value=65536, ran=False), reply
        assert initial.st_ino == data.stat().st_ino and initial.st_mtime_ns == data.stat().st_mtime_ns
        assert call('disable')['state'] == 'disabled'
        assert not call('tick')['ran']
        assert call('enable')['state'] == 'done' and not call('tick')['ran']
        assert call('tick', '2026-12-19 09:30')['state'] == 'clock'
        assert call('tick', '2026-12-21 09:31')['state'] == 'skipped'
        assert not call('tick', '2026-12-21 09:30')['ran']
        assert call('tick', '2026-12-24 09:30', mode=1)['state'] == 'error'
        assert not call('tick', '2026-12-24 09:30')['ran']
        assert call('tick', '2026-12-25 09:30')['ran']
        assert call('tick', '2026-12-26 08:15')['state'] == 'waiting'
        assert call('tick', '2026-12-25 09:30')['state'] == 'clock'
        assert call('set uptime 00:00')['state'] == 'disabled'
        assert call('enable', '2028-02-28 23:59')['enabled']
        call('tick', '2028-02-29 00:00:03', mode=2)
        reply = call('tick', '2028-02-29 00:00:59')
        assert reply['state'] == 'error' and not reply['ran'] and reply['value'] is None
        reply = call('tick', '2028-03-01 00:00')
        assert reply['ran'] and reply['value'] == 120
        assert call('delete')['state'] == 'absent' and not data.exists()
        # Silent event-loop dispatch never prints, including on lock failure.
        call(op)
        call('enable')

        def invoke(name):
            epoch = str(int(datetime.fromisoformat(DUE).replace(tzinfo=timezone.utc).timestamp()))
            proc = subprocess.run([base/'probe', name, epoch, '1', '0'], cwd=base,
                                  capture_output=True, timeout=3)
            assert not proc.stdout and not proc.stderr
            return proc.returncode

        assert invoke('silent') == 0
        assert call('status')['state'] == 'done'
        call('delete')
        call(op)
        call('enable')
        with concurrent.futures.ThreadPoolExecutor(8) as pool:
            results = list(pool.map(invoke, ['worker'] * 24))
        assert results.count(10) == 1 and results.count(0) == 23, results
        assert call('status')['state'] == 'done'
        call('delete')
        assert not list(jobs.iterdir())
        assert call('set uptime 23:59')['at'] == '23:59'
        data.write_bytes(b'bad')
        call('tick', error='storage')
        call('delete')
        data.symlink_to(other)
        call('tick', error='storage')
        call('delete')
        assert other.read_text() == 'keep'
        (jobs/'.schedule.new').symlink_to(other)
        call(op)
        assert other.read_text() == 'keep'
        data.chmod(0o644)
        call('tick', error='storage')
        call('delete')
        jobs.chmod(0o755)
        call(op, error='storage')
        jobs.chmod(0o700)
        jobs.rmdir()
        jobs.symlink_to(base)
        call(op, error='storage')
        assert not (base/'schedule').exists()
    print('PASS daily opt-in, duplicate ticks, missed windows, clock rollback, bad state, crash and cleanup')


def arm64():
    command = 'test "$(uname -m)" = aarch64; cc ' + ' '.join(FLAGS) + (
        ' -DREAL_SAMPLE -I/src -x c - -o probe; ./probe exercise')
    out = subprocess.check_output([
        'docker', 'run', '--rm', '--pull=never', '--platform', 'linux/arm64', '-i',
        '--network', 'none', '--read-only', '--tmpfs', '/tmp:exec,nosuid,nodev,size=32m,mode=1777',
        '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user', '65534:65534',
        '--pids-limit', '32', '-v', f'{ROOT}/src:/src:ro', '-w', '/tmp',
        'gs7-dev:arm64', 'sh', '-ec', command
    ], input=SOURCE.encode(), timeout=30)
    rows = [json.loads(line) for line in out.splitlines()]
    assert len(rows) == 10 and all(row['ok'] for row in rows)
    for i, action in enumerate(('memory', 'uptime')):
        created, enabled, sample, repeated, removed = rows[5*i:5*i+5]
        assert created['state'] == 'disabled' and enabled['enabled'] and sample['action'] == action
        assert sample['ran'] and sample['value'] >= 0 and sample['state'] == 'done'
        assert not repeated['ran'] and repeated['value'] == sample['value']
        assert removed['state'] == 'absent'
    print('PASS ARM64 Linux sysinfo memory and uptime, duplicate suppression and removal')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--arm64', action='store_true')
    args = parser.parse_args()
    simulated()
    if args.arm64:
        arm64()
