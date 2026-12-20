"""Check the real local SmartDNS archive via the HTTPS command parser in offline ARM64."""
import subprocess
from smart_install import BASE, ROOT, IMAGE, zlib_headers


TEST = r"""
set -eu
cd /tmp
umask 077
if test ! -e /usr/include/zlib.h; then tar -xof -; fi
cc -Os -Wall -Werror -I/tmp -I/src '-DGS_HOME="/tmp/home"' /installer.c -lcrypto -l:libz.so.1 -o installer
cat > web.c <<'C'
#define GS_HOME "/tmp/home"
#define GS_TRIAL_CTL "/tmp/trial"
#define GS_SMART_CTL "/tmp/installer"
static int tls;
#define GS_DDNS_WEB tls
#include "center_api.h"
#include <assert.h>
static unsigned char body[GS_DDNS_MAX_BODY];
static char response[4096],id[33];
static void send_request(size_t n,const char *expected){
 FILE *in=fmemopen(body,n,"r"),*out=fmemopen(response,sizeof(response),"w");
 assert(in&&out);
 gs_input(NULL,in,n,NULL);
 fclose(in);
 gs_output(NULL,out);
 fclose(out);
 if(!strstr(response,expected)){
  fprintf(stderr,"expected %s, got %s\n",expected,response);
  abort();
 }
 assert(!gs_block&&!gs_block_size&&!gs_block_smart);
}
static void cmd(const char *verb,const char *expected){
 send_request(sprintf((char *)body,"%s",verb),expected);
}
static void job(const char *verb,const char *expected){
 send_request(sprintf((char *)body,"%s %s",verb,id),expected);
}
static void start(const char *verb,const char *expected){
 cmd(verb,expected);
 char *p=strstr(response,"\"jobId\":\"");
 assert(p&&sscanf(p+9,"%32[0-9a-f]",id)==1&&strlen(id)==32);
}
static void poll_smart(const char *expected){
 for(int i=0;i<500;i++){
  usleep(10000);
  job("sdns:poll","true");
  if(!strstr(response,"running"))break;
 }
 assert(strstr(response,expected));
 job("ddns:poll","false");
}
static void trials(void){
 assert(!rename("trial.fake","trial"));
 tls=0;cmd("sdns:start","false");cmd("sdns:stop","false");cmd("sdns:status","false");
 cmd("filter:list","filter_unavailable");cmd("sdns:filter","false");
 tls=1;cmd("status","\"filterTrial\":true");
 cmd("filter:list","\"rules\":[]");
 cmd("filter:set " GS_FILTER_EMPTY "\n127.0.0.1","filter_invalid");
 cmd("filter:set " GS_FILTER_EMPTY "\nads.example.com","\"ads.example.com\"");
 cmd("filter:set " GS_FILTER_EMPTY "\nother.example.com","filter_conflict");
 cmd("sdns:filter extra","false");cmd("sdns:filter status","false");
 start("sdns:filter","running");poll_smart("filter_active");
 start("sdns:filter-status","running");poll_smart("filter_degraded");
 start("sdns:filter-stop","running");poll_smart("filter_stopped");
 cmd("status","\"smartTrial\":true");
 cmd("sdns:trial","false");cmd("sdns:start host","false");
 start("sdns:start","running");poll_smart("trial_active");
 start("sdns:status","running");poll_smart("trial_degraded");
 start("sdns:stop","running");poll_smart("trial_stopped");
 assert(!close(creat("conflict",0600)));
 start("sdns:filter","running");poll_smart("conflict");
 start("sdns:start","running");poll_smart("conflict");
 assert(!close(creat("invalid",0600)));
 start("sdns:start","running");poll_smart("failed");
 start("sdns:filter","running");poll_smart("failed");
 start("sdns:stop","running");poll_smart("failed");
}
static void upload(int bad,const char *expected){
 start(bad==2?"sdns:begin-repair":"sdns:begin","receiving");
 FILE *input=fopen("/bundle","r");
 assert(input);
 unsigned off=0;
 while(off<GS_SMART_BYTES){
  int h=sprintf((char *)body,"sdns:chunk %s %u\n",id,off);
  size_t n=fread(body+h,1,GS_DDNS_BLOCK,input);
  assert(n);
  if(!off){
   memcpy(body,"ddns",4);send_request(h+n,"false");
   memcpy(body,"sdns",4);send_request(h+n-1,"false");
   if(bad==1)body[h]^=1;
  }
  send_request(h+n,"receiving");
  if(!off)send_request(h+n,"false");
  off+=n;
 }
 fclose(input);
 job("ddns:commit","false");job("sdns:commit-usb","false");
 job("sdns:commit","running");job("sdns:commit","false");
 poll_smart(expected);
}
int main(void){
 cmd("sdns:begin","false");cmd("sdns:remove","false");cmd("sdns:check","false");
 tls=1;cmd("status","\"smartInstall\":true");
 cmd("sdns:download","false");cmd("sdns:begin-usb DISK 8:1 aabbccddeeff0011","false");
 cmd("sdns:check extra","false");cmd("sdns:start","false");
 start("sdns:check","running");poll_smart("absent");
 start("ddns:begin","receiving");cmd("sdns:begin","false");cmd("sdns:remove","false");
 job("sdns:abort","false");job("ddns:abort","aborted");
 start("sdns:begin","receiving");cmd("ddns:begin","false");cmd("sdns:check","false");
 job("ddns:abort","false");job("sdns:commit","false");job("sdns:abort","aborted");
 trials();
 cmd("ddns:begin-repair","false");cmd("sdns:begin-repair extra","false");
 upload(1,"failed");upload(0,"installed");upload(0,"failed");
 start("sdns:check","running");poll_smart("verified");
 upload(2,"failed");
 int target=open(GS_HOME "/smartdns/libgcc_s.so.1",O_RDONLY);
 assert(target>=0&&!fchmod(target,0600)&&!close(target));
 target=open(GS_HOME "/smartdns/libgcc_s.so.1",O_WRONLY);
 assert(target>=0&&write(target,"X",1)==1&&!fchmod(target,0400)&&!close(target));
 start("sdns:check","running");poll_smart("repairable");
 upload(2,"repaired");
 start("sdns:check","running");poll_smart("verified");
 start("sdns:remove","running");poll_smart("absent");
 assert(access(GS_HOME "/smartdns",F_OK));
 return 0;
}
C
cc -Wall -Werror -Os -I/src web.c -lcrypto -o web
cat > trial.fake <<'SH'
#!/bin/sh
if test -f /tmp/invalid; then echo '{"ok":true,"state":"trial","cacheVerified":true,"extra":true}'; exit; fi
if test -f /tmp/conflict; then echo '{"ok":false,"error":"conflict"}'; exit 1; fi
case "$1" in
 trial) echo '{"ok":true,"state":"trial","cacheVerified":true}' ;;
 status) echo '{"ok":true,"state":"degraded","cacheVerified":false}' ;;
 filter) echo '{"ok":true,"state":"filter","filterVerified":true}' ;;
 filter-status) echo '{"ok":true,"state":"degraded","filterVerified":false}' ;;
 stop|filter-stop) echo '{"ok":true,"state":"stopped"}' ;;
 *) exit 2 ;;
esac
SH
chmod 700 trial.fake
./web
echo "PASS SmartDNS HTTPS archive, isolation from DDNS, cancel, replay, tamper, check, no overwrite and removal"
"""
if __name__ == '__main__':
    archive = ROOT / 'plugins/smartdns/.local/smartdns.tar.gz'
    assert archive.is_file() and not archive.is_symlink()
    subprocess.run([*BASE, '-i', '--init', '--memory=128m', '--pids-limit=48',
                    '--tmpfs=/tmp:rw,exec,nosuid,nodev,size=64m,mode=1777',
                    '-v', f'{ROOT}/src:/src:ro', '-v', f'{ROOT}/tools/smart_install.c:/installer.c:ro',
                    '-v', f'{archive}:/bundle:ro', IMAGE, 'sh', '-ec', TEST],
                   input=zlib_headers(), check=True, timeout=240)
