/* Local Linux installer and supervisor for the reviewed ddns-go v6.18.2 and v6.18.3 ARM64 executables.
 * Install from raw stdin or opt into a single fixed release download. Boot policy is opt-in. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/vfs.h>
#include <unistd.h>
#include <openssl/sha.h>
#include <openssl/evp.h>
#include "ddns_spec.h"

#include "ddns_files.h"
#include "ddns_versions.h"

/* Validate before writing any untrusted bytes to flash. */
static int read_payload(unsigned char *data,enum client_version wanted){
    size_t used=0;
    unsigned char digest[SHA256_DIGEST_LENGTH],extra;
    while(used<GS_DDNS_BYTES){
        ssize_t n=read(STDIN_FILENO,data+used,GS_DDNS_BYTES-used);
        if(n<0&&errno==EINTR)continue;
        if(n<=0)return -1;
        used+=(size_t)n;
    }
    ssize_t n;
    do n=read(STDIN_FILENO,&extra,1); while(n<0&&errno==EINTR);
    return n==0&&SHA256(data,used,digest)&&identify(digest)==wanted?0:-1;
}

/* Caller holds the directory lock throughout the snapshot. Do not clean up interrupted
 * installations, touch access times, or trust metadata in place of a hash. */
static const char *inspect_version(int dir,const char *name,enum client_version *version){
    struct stat before,opened,after;
    *version=CLIENT_UNKNOWN;
    int present=inspect_entry(dir,name,0,&before);
    if(present!=1)return present?"unsafe_file":"absent";
    if(before.st_size!=GS_DDNS_BYTES)return "invalid_payload";
    int fd=openat(dir,name,O_RDONLY|O_NOATIME|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
    if(fd<0)return "read";
    EVP_MD_CTX *ctx=NULL;
    const char *error="unsafe_file";
    if(fstat(fd,&opened)||opened.st_dev!=before.st_dev||opened.st_ino!=before.st_ino)goto done;
    ctx=EVP_MD_CTX_new();
    if(!ctx){error="memory";goto done;}
    error="read";
    if(EVP_DigestInit_ex(ctx,EVP_sha256(),NULL)!=1)goto done;
    unsigned char block[16384],digest[SHA256_DIGEST_LENGTH];
    unsigned int size=0;
    for(size_t used=0;used<GS_DDNS_BYTES;){
        ssize_t n=read(fd,block,sizeof(block));
        if(n<0&&errno==EINTR)continue;
        if(n<=0||EVP_DigestUpdate(ctx,block,(size_t)n)!=1)goto done;
        used+=(size_t)n;
    }
    if(EVP_DigestFinal_ex(ctx,digest,&size)!=1||size!=sizeof(expected))goto done;
    error="unsafe_file";
    if(inspect_entry(dir,name,0,&after)!=1||after.st_dev!=before.st_dev||
       after.st_ino!=before.st_ino||after.st_size!=before.st_size||
       after.st_ctim.tv_sec!=before.st_ctim.tv_sec||after.st_ctim.tv_nsec!=before.st_ctim.tv_nsec)goto done;
    *version=identify(digest);
    error=*version==CLIENT_UNKNOWN?"invalid_payload":NULL;
done:
    EVP_MD_CTX_free(ctx);
    close(fd);
    return error;
}

static const char *verify_client(int dir){
    enum client_version version;
    if(flock(dir,LOCK_SH|LOCK_NB))return "busy";
    return inspect_version(dir,CLIENT,&version);
}

/* Exit codes are also consumed by the HTTPS worker. Never infer eligibility
 * from a filename, file length, or a saved version string. */
static int report_version(int dir){
    enum client_version active=CLIENT_UNKNOWN,backup;
    int rollback=0;
    if(dir>=0){
        if(flock(dir,LOCK_SH|LOCK_NB))return 1;
        const char *err=inspect_version(dir,CLIENT,&active);
        if(err&&strcmp(err,"absent"))return 1;
        int previous=entry(dir,PREVIOUS,0);
        if(previous<0||(!active&&previous))return 1;
        if(active==CLIENT_NEXT&&previous){
            err=inspect_version(dir,PREVIOUS,&backup);
            if(err&&strcmp(err,"invalid_payload"))return 1;
            rollback=!err&&backup==CLIENT_BASE;
        }
    }
    printf("{\"ok\":true,\"version\":\"%s\",\"rollback\":%s}\n",
           active==CLIENT_BASE?"6.18.2":active==CLIENT_NEXT?"6.18.3":"absent",rollback?"true":"false");
    return !active?3:active==CLIENT_BASE?0:rollback?6:7;
}

static int has_space(int dir,int include_file){
    struct statvfs fs;
    if(fstatvfs(dir,&fs)||!fs.f_frsize||fs.f_bavail>fs.f_blocks||(fs.f_flag&ST_RDONLY))return 0;
    uint64_t unit=fs.f_frsize,reserve=(uint64_t)GS_DDNS_RESERVE_KIB*1024;
    uint64_t need=reserve/unit+(reserve%unit!=0);
    if(include_file)need+=GS_DDNS_BYTES/unit+(GS_DDNS_BYTES%unit!=0);
    return fs.f_bavail>=need;
}

/* Also used to avoid a second flash write for identical installs. */
static int match(int fd,const unsigned char *data){
    unsigned char block[16384];
    struct stat st;
    if(fstat(fd,&st))return -1;
    if(st.st_size!=GS_DDNS_BYTES)return 0;
    for(size_t at=0;at<GS_DDNS_BYTES;){
        size_t size=GS_DDNS_BYTES-at;
        if(size>sizeof(block))size=sizeof(block);
        ssize_t n=pread(fd,block,size,(off_t)at);
        if(n<0&&errno==EINTR)continue;
        if(n<=0)return -1;
        if(memcmp(block,data+at,(size_t)n))return 0;
        at+=(size_t)n;
    }
    return 1;
}

static int gs_auto_revoke(int dir);
static int gs_auto_claim(int dir);

static const char *replace_client(int dir,const unsigned char *data,int upgrade){
    const char *stage=STAGE;
    if(!has_space(dir,1))return "space";
    int fd=openat(dir,stage,O_RDWR|O_CREAT|O_EXCL|O_CLOEXEC|O_NOFOLLOW,0600);
    if(fd<0)return "stage";
    const char *error="write";
    for(size_t at=0;at<GS_DDNS_BYTES;){
        ssize_t n=write(fd,data+at,GS_DDNS_BYTES-at);
        if(n<0&&errno==EINTR)continue;
        if(n<=0)goto fail;
        at+=(size_t)n;
    }
    if(fchmod(fd,0500)||fsync(fd)||match(fd,data)!=1)goto fail;
    if(!has_space(dir,0)){error="space";goto fail;}
    int result=close(fd);
    fd=-1;
    if(result||entry(dir,stage,0)!=1)goto fail;
    if(gs_auto_revoke(dir)){error="auto_revoke";goto fail;}
    if(upgrade){
        /* PREVIOUS is never a partial file, even if a write is interrupted.
         * Only a verified, fully synced candidate can occupy that name. */
        if(entry(dir,PREVIOUS,0)!=0||renameat(dir,STAGE,dir,PREVIOUS))goto fail;
        stage=PREVIOUS;
        if(fsync(dir)||exchange_clients(dir)){error="exchange";goto fail;}
    }else if(renameat(dir,stage,dir,CLIENT))goto fail;
    return fsync(dir)?"commit_unknown":NULL;
fail:
    if(fd>=0)close(fd);
    return unlinkat(dir,stage,0)?"cleanup":error;
}

/* An exclusive nonblocking lock also proves the internal or sealed service
 * is stopped. Before exchange, PREVIOUS can only be a complete new
 * candidate. Afterwards it is the original, so never clean it on a retry. */
static const char *switch_client(int dir,const unsigned char *data,int *changed){
    enum client_version active,previous;
    if(flock(dir,LOCK_EX|LOCK_NB))return "busy";
    const char *err=inspect_version(dir,CLIENT,&active);
    if(err)return err;
    if(active!=(data?CLIENT_BASE:CLIENT_NEXT))return "wrong_version";
    int stale=entry(dir,STAGE,1);
    if(stale<0)return "unsafe_file";
    if(stale&&unlinkat(dir,STAGE,0))return "cleanup";
    if(data){
        err=inspect_version(dir,PREVIOUS,&previous);
        if(err&&strcmp(err,"absent"))return err;
        if(!err){
            if(previous!=CLIENT_NEXT)return "wrong_version";
            if(unlinkat(dir,PREVIOUS,0))return "cleanup";
        }
        err=replace_client(dir,data,1);
        if(err)return err;
    }else{
        err=inspect_version(dir,PREVIOUS,&previous);
        if(err||previous!=CLIENT_BASE)return "no_rollback";
        if(!has_space(dir,0))return "space";
        if(gs_auto_revoke(dir))return "auto_revoke";
        if(renameat(dir,PREVIOUS,dir,CLIENT))return "write";
        if(fsync(dir))return "commit_unknown";
    }
    if(inspect_version(dir,CLIENT,&active)||active!=(data?CLIENT_NEXT:CLIENT_BASE))
        return "commit_unknown";
    if(data){
        if(inspect_version(dir,PREVIOUS,&previous)||previous!=CLIENT_BASE)return "commit_unknown";
    }else if(entry(dir,PREVIOUS,0)!=0)return "commit_unknown";
    *changed=1;
    return NULL;
}

static const char *apply(int dir,const unsigned char *payload,int *changed,int restore){
    if(flock(dir,LOCK_EX|LOCK_NB))return "busy";
    int stale=entry(dir,STAGE,1),present=entry(dir,CLIENT,0);
    int previous=entry(dir,PREVIOUS,0);
    if(stale<0||present<0||previous<0)return "unsafe_file";
    if(restore&&present)return "exists";
    if(stale&&unlinkat(dir,STAGE,0))return "cleanup";
    if(!payload){
        if(previous){
            enum client_version active,backup;
            if(inspect_version(dir,CLIENT,&active)||inspect_version(dir,PREVIOUS,&backup)||
               active==backup)return "unsafe_file";
        }
        if(gs_auto_revoke(dir))return "auto_revoke";
        if(previous&&unlinkat(dir,PREVIOUS,0))return "cleanup";
        if(!present)return NULL;
        if(unlinkat(dir,CLIENT,0))return "remove";
        *changed=1;
        return fsync(dir)?"commit_unknown":NULL;
    }
    if(present){
        int fd=openat(dir,CLIENT,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
        if(fd<0)return "read";
        int equal=match(fd,payload);
        close(fd);
        if(equal<0)return "read";
        if(equal)return NULL;
        enum client_version active;
        const char *err=inspect_version(dir,CLIENT,&active);
        if(!err||strcmp(err,"invalid_payload"))return err?err:"wrong_version";
    }
    if(previous)return "wrong_version";
    *changed=1;
    return replace_client(dir,payload,0);
}

#include "ddns_service.h"
#include "autostart.h"
#if GS_DDNS_FETCH
#include "ddns_fetch.h"
#endif

#if GS_DDNS_FETCH
/* Private worker ABI. No caller-supplied path, no named file or pipe, and
 * no diagnostic output on this channel. Only verified bytes reach USB. */
static int download_anonymous(void){
    struct stat st;
    if(getuid()||geteuid()||fstat(STDOUT_FILENO,&st)||!S_ISREG(st.st_mode)||
       st.st_nlink||st.st_uid||st.st_size||(st.st_mode&07777)!=0600||
       lseek(STDOUT_FILENO,0,SEEK_CUR)!=0)return 1;
    unsigned char *data=NULL;
    const char *error=download_client(&data);
    if(error)return !strcmp(error,"timeout")?124:10;
    size_t used=0;
    while(used<GS_DDNS_BYTES){
        ssize_t n=write(STDOUT_FILENO,data+used,GS_DDNS_BYTES-used);
        if(n<0&&errno==EINTR)continue;
        if(n<=0)break;
        used+=(size_t)n;
    }
    free(data);
    return used==GS_DDNS_BYTES?0:1;
}
#endif

int main(int argc,char **argv){
#if GS_DDNS_FETCH
    if(argc==2&&!strcmp(argv[1],"download-anonymous"))return download_anonymous();
#endif
    if(argc==2&&(!strcmp(argv[1],"auto-status")||!strcmp(argv[1],"auto-enable")||
       !strcmp(argv[1],"auto-disable")||!strcmp(argv[1],"auto-boot")||
       !strcmp(argv[1],"start-sealed")||!strcmp(argv[1],"start")||!strcmp(argv[1],"stop")||
       !strcmp(argv[1],"status")||!strcmp(argv[1],"configure")||!strcmp(argv[1],"clear"))){
        umask(077);
        if(getuid()!=0||geteuid()!=0)return service_error("privilege");
        signal(SIGCHLD,SIG_DFL);
        signal(SIGPIPE,SIG_IGN);
        return gs_auto_service(argv[1]);
    }
    int version=argc==2&&!strcmp(argv[1],"version");
    int upgrade=argc==2&&!strcmp(argv[1],"upgrade");
    int rollback=argc==2&&!strcmp(argv[1],"rollback");
    int restore=argc==2&&!strcmp(argv[1],"restore");
    int install=restore||(argc==2&&!strcmp(argv[1],"install")),changed=0;
#if GS_DDNS_FETCH
    int download=argc==2&&!strcmp(argv[1],"download");
    if(download)install=1;
#endif
    int verify=argc==2&&!strcmp(argv[1],"verify");
    unsigned char *data=NULL;
    const char *error=NULL;
    umask(077);
    if(argc!=2||(!version&&!upgrade&&!rollback&&!install&&!verify&&strcmp(argv[1],"remove")))error="usage";
    else if(getuid()!=0||geteuid()!=0)error="privilege";
#if GS_DDNS_FETCH
    else if(download)error=download_client(&data);
#endif
    else if(install||upgrade){
        data=malloc(GS_DDNS_BYTES);
        if(!data)error="memory";
        else if(read_payload(data,upgrade?CLIENT_NEXT:CLIENT_BASE))error="invalid_payload";
    }
    if(!error){
        int dir=open_plugin(install);
        if(version&&(dir>=0||errno==ENOENT)){
            int code=report_version(dir);
            if(dir>=0)close(dir);
            if(code!=1)return code;
            error="version_unavailable";
        }else if(dir>=0){
            if(upgrade||rollback)error=switch_client(dir,data,&changed);
            else error=verify?verify_client(dir):apply(dir,data,&changed,restore);
            close(dir);
        }else if(install||errno!=ENOENT)error="unsafe_directory";
        else if(verify||upgrade||rollback)error="absent";
    }
    free(data);
    if(error){
        printf("{\"ok\":false,\"error\":\"%s\"}\n",error);
        return 1;
    }
    printf("{\"ok\":true,\"state\":\"%s\",\"changed\":%s}\n",
           verify?"verified":(install||upgrade||rollback)?"installed":"absent",changed?"true":"false");
    return 0;
}
