"""P9-08. Count explicit space lookups, not elapsed time or flash reads."""
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = r"""
set -eu
cd /scratch
cat > count.c <<'C'
#define _GNU_SOURCE
#include <assert.h>
#include <sys/statvfs.h>
#include <sys/vfs.h>
#include <stdio.h>
#include <string.h>
#define GS_HOME "/scratch/center"
#define GS_DDNS_JFFS 1
#define GS_DDNS_WEB 1
static unsigned by_path,by_fd,types;
static int phase;
static inline int by_name(const char *path,struct statvfs *fs){
    assert(!strcmp(path,"/jffs"));
    by_path++;
    return statvfs("/scratch",fs);
}
static int by_handle(int fd,struct statvfs *fs){
    by_fd++;
    if(fstatvfs(fd,fs))return -1;
    fs->f_frsize=4096;
    fs->f_blocks=8192;
    fs->f_bavail=5000+phase;
    switch(phase){
        case 0: fs->f_flag|=ST_RDONLY; break;
        case 1: fs->f_frsize=0; break;
        case 2: fs->f_bavail=fs->f_blocks+1; break;
        case 3: fs->f_blocks=(fsblkcnt_t)-1; break;
        case 4: return -1;
        case 5: fs->f_bavail=fs->f_blocks=0; break;
    }
    return 0;
}
static int count_type(int fd,struct statfs *fs){
    types++;
    if(fstatfs(fd,fs))return -1;
    fs->f_type=0x24051905UL;
    return 0;
}
#define statvfs(path,fs) by_name(path,fs)
#define fstatvfs by_handle
#define fstatfs count_type
#include "center_api.h"
int main(void){
    for(phase=0;phase<256;phase++){
        char *data=NULL;
        size_t size=0;
        FILE *out=open_memstream(&data,&size);
        assert(out);
        char request[]="status"; FILE *in=fmemopen(request,6,"r"); assert(in);
        gs_input(NULL,in,6,NULL); fclose(in); gs_output(NULL,out);
        assert(!fclose(out));
        assert(strstr(data,"\"ok\":true"));
        if(phase<6){
            assert(strstr(data,"\"freeKiB\":-1,"));
            assert(strstr(data,"\"settingsFreeKiB\":-1,\"settingsRequiredKiB\":-1"));
            assert(strstr(data,"\"jffs\":[-1,-1]"));
            free(data);
            continue;
        }
        char needle[96];
        snprintf(needle,sizeof(needle),"\"freeKiB\":%d,",20000+4*phase);
        assert(strstr(data,needle));
        snprintf(needle,sizeof(needle),"\"settingsFreeKiB\":%d,",20000+4*phase);
        assert(strstr(data,needle));
        snprintf(needle,sizeof(needle),"\"jffs\":[%d,32768]",20000+4*phase);
        assert(strstr(data,needle));
        free(data);
    }
    printf("requests=%d path=%u descriptor=%u mount_type=%u\n",phase,by_path,by_fd,types);
}
C
cc -Wall -Werror -Os -I/src count.c -lcrypto -o count
./count
test ! -e center
"""

if __name__ == '__main__':
    result = subprocess.check_output([
        'docker','run','--rm','-i','--init','--platform=linux/arm64','--pull=never',
        '--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges',
        '--tmpfs=/scratch:exec,nosuid,nodev,size=32m,mode=0700','-e','TMPDIR=/scratch',
        '-v',f'{ROOT}/src:/src:ro','gs7-dev:arm64','sh','-s'],
        text=True,input=SCRIPT,timeout=90)
    print(result.strip())
    assert result.strip() == 'requests=256 path=0 descriptor=256 mount_type=256'
