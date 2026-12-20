/* Local Linux installer and supervisor for the reviewed ddns-go v6.18.2 ARM64 executable.
 * Install from raw stdin or opt into a single fixed release download. No autostart. */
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

#ifndef GS_HOME
#define GS_HOME "/jffs/.gs7-center"
#define GS_REQUIRE_UBIFS 1
#endif
#define PLUGIN "ddns-go"
#define CLIENT "client"
#define STAGE ".client.stage"
#define DIR_FLAGS (O_DIRECTORY|O_NOFOLLOW|O_RDONLY|O_CLOEXEC)
static const unsigned char expected[32]={
    0x0c,0xa6,0xd5,0x30,0x41,0xc7,0x15,0xa2,0xaf,0x85,0x8c,0xd4,0x48,0xb4,0xf7,0x7a,
    0x08,0xe2,0xe2,0x10,0xbf,0xdb,0x44,0xf7,0x80,0x72,0x53,0xf2,0x7d,0xc1,0x86,0x1b
};

/* Validate before writing any untrusted bytes to flash. */
static int read_payload(unsigned char *data){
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
    return n==0&&SHA256(data,used,digest)&&!memcmp(digest,expected,sizeof(expected))?0:-1;
}

/* Descend with descriptors so a symlink in any component fails closed. */
static int private_dir(int parent,const char *name,int create){
    struct stat before,st;
    if(create&&mkdirat(parent,name,0700)==0){
        if(fsync(parent))return -1;
    }else if(create&&errno!=EEXIST)return -1;
    int fd=openat(parent,name,DIR_FLAGS);
    if(fd<0)return -1;
    if(fstat(parent,&before)||fstat(fd,&st)||st.st_dev!=before.st_dev||
       st.st_uid!=0||(st.st_mode&07777)!=0700){
        close(fd);errno=EPERM;return -1;
    }
    return fd;
}

static int open_plugin(int create){
    char path[]=GS_HOME,*cursor=path+1,*part;
    if(path[0]!='/'){errno=EINVAL;return -1;}
    int fd=open("/",DIR_FLAGS);
    if(fd<0)return -1;
    while((part=strsep(&cursor,"/"))){
        if(!*part||!strcmp(part,".")||!strcmp(part,"..")){
            close(fd);errno=EINVAL;return -1;
        }
        if(!cursor)break;
        int next=openat(fd,part,DIR_FLAGS);
        close(fd);
        if(next<0){errno=EPERM;return -1;}
        fd=next;
    }
#ifdef GS_REQUIRE_UBIFS
    struct statfs fs;
    if(fstatfs(fd,&fs)||(unsigned long)fs.f_type!=0x24051905UL){
        close(fd);errno=EPERM;return -1;
    }
#endif
    int home=private_dir(fd,part,create);
    int error=errno;
    close(fd);
    if(home<0){errno=error;return -1;}
    int plugin=private_dir(home,PLUGIN,create);
    error=errno;
    close(home);
    errno=error;
    return plugin;
}

/* Return 1 for a private, single-link regular file, 0 for absent. */
static int inspect_entry(int dir,const char *name,int staging,struct stat *st){
    struct stat parent;
    if(fstatat(dir,name,st,AT_SYMLINK_NOFOLLOW))return errno==ENOENT?0:-1;
    mode_t mode=st->st_mode&07777;
    return !fstat(dir,&parent)&&parent.st_dev==st->st_dev&&S_ISREG(st->st_mode)&&
           st->st_uid==0&&st->st_nlink==1&&(mode==0500||(staging&&mode==0600))?1:-1;
}

static int entry(int dir,const char *name,int staging){
    struct stat st;
    return inspect_entry(dir,name,staging,&st);
}

/* Hold a shared lock throughout the snapshot. Do not clean up interrupted
 * installations, touch access times, or trust metadata in place of a hash. */
static const char *verify_client(int dir){
    struct stat before,opened,after;
    if(flock(dir,LOCK_SH|LOCK_NB))return "busy";
    int present=inspect_entry(dir,CLIENT,0,&before);
    if(present!=1)return present?"unsafe_file":"absent";
    if(before.st_size!=GS_DDNS_BYTES)return "invalid_payload";
    int fd=openat(dir,CLIENT,O_RDONLY|O_NOATIME|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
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
    if(inspect_entry(dir,CLIENT,0,&after)!=1||after.st_dev!=before.st_dev||
       after.st_ino!=before.st_ino||after.st_size!=before.st_size||
       after.st_ctim.tv_sec!=before.st_ctim.tv_sec||after.st_ctim.tv_nsec!=before.st_ctim.tv_nsec)goto done;
    error=memcmp(digest,expected,sizeof(expected))?"invalid_payload":NULL;
done:
    EVP_MD_CTX_free(ctx);
    close(fd);
    return error;
}

static int has_space(int dir,int include_file){
    struct statvfs fs;
    if(fstatvfs(dir,&fs)||!fs.f_frsize||(fs.f_flag&ST_RDONLY))return 0;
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

static const char *replace_client(int dir,const unsigned char *data){
    if(!has_space(dir,1))return "space";
    int fd=openat(dir,STAGE,O_RDWR|O_CREAT|O_EXCL|O_CLOEXEC|O_NOFOLLOW,0600);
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
    if(result||entry(dir,STAGE,0)!=1||renameat(dir,STAGE,dir,CLIENT))goto fail;
    return fsync(dir)?"commit_unknown":NULL;
fail:
    if(fd>=0)close(fd);
    return unlinkat(dir,STAGE,0)?"cleanup":error;
}

static const char *apply(int dir,const unsigned char *payload,int *changed){
    if(flock(dir,LOCK_EX|LOCK_NB))return "busy";
    int stale=entry(dir,STAGE,1),present=entry(dir,CLIENT,0);
    if(stale<0||present<0)return "unsafe_file";
    if(stale&&unlinkat(dir,STAGE,0))return "cleanup";
    if(!payload){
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
    }
    *changed=1;
    return replace_client(dir,payload);
}

#include "ddns_service.h"
#if GS_DDNS_FETCH
#include "ddns_fetch.h"
#endif

int main(int argc,char **argv){
    if(argc==2&&(!strcmp(argv[1],"start")||!strcmp(argv[1],"stop")||
       !strcmp(argv[1],"status")||!strcmp(argv[1],"configure")||!strcmp(argv[1],"clear"))){
        umask(077);
        if(getuid()!=0||geteuid()!=0)return service_error("privilege");
        signal(SIGCHLD,SIG_DFL);
        signal(SIGPIPE,SIG_IGN);
        return run_service(argv[1]);
    }
    int install=argc==2&&!strcmp(argv[1],"install"),changed=0;
#if GS_DDNS_FETCH
    int download=argc==2&&!strcmp(argv[1],"download");
    if(download)install=1;
#endif
    int verify=argc==2&&!strcmp(argv[1],"verify");
    unsigned char *data=NULL;
    const char *error=NULL;
    umask(077);
    if(argc!=2||(!install&&!verify&&strcmp(argv[1],"remove")))error="usage";
    else if(getuid()!=0||geteuid()!=0)error="privilege";
#if GS_DDNS_FETCH
    else if(download)error=download_client(&data);
#endif
    else if(install){
        data=malloc(GS_DDNS_BYTES);
        if(!data)error="memory";
        else if(read_payload(data))error="invalid_payload";
    }
    if(!error){
        int dir=open_plugin(install);
        if(dir>=0){
            error=verify?verify_client(dir):apply(dir,data,&changed);
            close(dir);
        }else if(install||errno!=ENOENT)error="unsafe_directory";
        else if(verify)error="absent";
    }
    free(data);
    if(error){
        printf("{\"ok\":false,\"error\":\"%s\"}\n",error);
        return 1;
    }
    printf("{\"ok\":true,\"state\":\"%s\",\"changed\":%s}\n",
           verify?"verified":install?"installed":"absent",changed?"true":"false");
    return 0;
}
