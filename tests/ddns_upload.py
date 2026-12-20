"""ARM64 HTTPS handler and pinned installer, no network or device access."""
from pathlib import Path
import subprocess
from ddns_runtime import executable, ARCHIVE, BINARY_SHA

ROOT = Path(__file__).resolve().parents[1]
SETUP = r"""
set -eu
umask 077
cd /tmp
cat > client
echo "$1  client" | sha256sum -c -
cc -Os -Wall -Werror -I/src '-DGS_HOME="/tmp/test-center"' /installer.c -lcrypto -o ctl
cat > external <<'SH'
#!/bin/sh
[ "$*" = 'ddns-import DISK 8:1 aabbccddeeff0011 ddns-go' ] || exit 2
cmp - /tmp/client
SH
chmod 700 external
cat > web.c <<'C'
#define GS_HOME "/tmp/test-center"
#define GS_VOLUME_CTL "/tmp/external"
#define TARGET "begin-usb DISK 8:1 aabbccddeeff0011"
#include <sys/statvfs.h>
static int limited;
static int space(int fd,struct statvfs *s){
 int rc=fstatvfs(fd,s);
 if(!rc&&limited)s->f_bavail=limited*1024/s->f_frsize;
 return rc;
}
#define fstatvfs space
#define GS_DDNS_CTL "/tmp/ctl"
static int https=1;
#define GS_DDNS_WEB https
#include "center_api.h"
#include <assert.h>
static unsigned char body[GS_DDNS_MAX_BODY+1];
static char response[1024],token[33];
static void send_body(size_t n,const char *expect){
 FILE *in=fmemopen(body,n,"r"),*out=fmemopen(response,sizeof(response),"w");
 assert(in&&out);
 gs_input(NULL,in,n,NULL);
 fclose(in);
 gs_output(NULL,out);
 fclose(out);
 if(!strstr(response,expect)){
  fprintf(stderr,"wanted %s, received %s at length %zu\n",expect,response,n);
  abort();
 }
 assert(!gs_block&&!gs_block_size);
}
static void cmd(const char *verb,const char *expect){
 send_body(sprintf((char *)body,"ddns:%s%s%s",verb,*token?" ":"",token),expect);
}
static int usb;
static void begin(void){
 token[0]=0;
 cmd(usb?TARGET:"begin","receiving");
 char *id=strstr(response,"\"jobId\":\"");
 assert(id&&sscanf(id+9,"%32[0-9a-f]",token)==1&&strlen(token)==32);
}
static void upload(int bad){
 begin();
 FILE *file=fopen("client","r");
 assert(file);
 unsigned off=0,count=0;
 while(off<GS_DDNS_BYTES){
  int h=sprintf((char *)body,"ddns:chunk %s %u\n",token,off);
  size_t n=fread(body+h,1,GS_DDNS_BLOCK,file);
  assert(n);
  if(!off){
   send_body(h+n-1,"false");
   body[h-2]='1';send_body(h+n,"false");body[h-2]='0';
   if(bad)body[h]^=1;
  }
  send_body(h+n,"receiving");
  if(!off)send_body(h+n,"false");
  off+=n;count++;
 }
 fclose(file);
 assert(count==84);
 cmd(usb?"commit":"commit-usb","false");
 if(usb){
  char bits[GS_COUNT+1];
  assert(!gs_update("off:storage",bits));
  cmd("commit-usb","false");
  assert(!gs_update("on:storage",bits));
 }
 cmd(usb?"commit-usb":"commit","running");
 cmd(usb?"commit-usb":"commit","false");
 for(int i=0;i<500;i++){
  usleep(10000);
  cmd("poll","true");
  if(!strstr(response,"running"))break;
 }
 assert(strstr(response,bad?"failed":"installed"));
 struct stat st;
 assert(!stat(GS_JOB_HOME "/ddns-package",&st)&&st.st_size==sizeof(struct gs_ddns_upload));
}
int main(void){
 https=0;cmd("begin","false");cmd("download","false");cmd("remove","false");https=1;
 memset(body,'a',sizeof(body));send_body(4114,"false");send_body(sizeof(body),"false");
 begin();
 memcpy(body,"ddns:begin",10);send_body(10,"false");
 memcpy(body,"ddns:remove",11);send_body(11,"false");
 memcpy(body,"ddns:download",13);send_body(13,"false");
 cmd("commit","false");
 token[0]^=1;cmd("abort","false");token[0]^=1;
 cmd("abort","aborted");cmd("abort","false");
 begin();
 int fd=gs_job_slot("ddns-package",1);
 assert(fd>=0);
 long long expired=-1;
 assert(pwrite(fd,&expired,sizeof(expired),offsetof(struct gs_ddns_upload,started))==sizeof(expired));
 memcpy(body,"status",6);send_body(6,"true");
 assert(lseek(fd,0,SEEK_END)==0);
 close(fd);cmd("abort","false");
 upload(1);assert(access(GS_HOME,F_OK));
 upload(0);upload(1);
 assert(!system("cmp client test-center/ddns-go/client"));
 token[0]=0;
 cmd("remove","absent");
 assert(access(GS_HOME "/ddns-go/client",F_OK));
 upload(0);
 token[0]=0;cmd("remove","absent");
 https=0;cmd(TARGET,"false");https=1;
 cmd(TARGET " extra","false");
 cmd("begin-usb ../DISK 8:1 aabbccddeeff0011","false");
 cmd("begin-usb DISK 8:1 short","false");
 cmd("begin-usb DISK 8:01 aabbccddeeff0011","false");
 cmd("begin-usb DISK","false");
 char bits[GS_COUNT+1];
 assert(!gs_update("off:storage",bits));cmd(TARGET,"false");
 assert(!gs_update("on:storage",bits));
 limited=4095;cmd(TARGET,"false");
 limited=4096;cmd("begin","false");
 usb=1;begin();cmd("abort","aborted");upload(1);upload(0);
 assert(access(GS_HOME "/ddns-go/client",F_OK));
 limited=usb=0;upload(0);
 return 0;
}
C
cc -Wall -Werror -Os -I/src web.c -lcrypto -o web
./web
cmp client test-center/ddns-go/client
./ctl verify
echo "PASS HTTPS DDNS upload, expiry, abort, replay, digest and atomic install"
"""

if __name__ == '__main__':
    files = ROOT / 'out/ddns-eval'
    payload = executable(files / ARCHIVE, files / 'checksums.txt')
    subprocess.run(['docker', 'run', '--rm', '-i', '--network=none', '--pull=never',
                    '--read-only', '--tmpfs=/tmp:rw,exec,nosuid,nodev,size=96m,mode=1777',
                    '-v', f'{ROOT}/src:/src:ro', '-v', f'{ROOT}/tools/ddns_install.c:/installer.c:ro',
                    'gs7-dev:arm64', 'sh', '-ec', SETUP, 'test', BINARY_SHA],
                   input=payload, check=True, timeout=180)
