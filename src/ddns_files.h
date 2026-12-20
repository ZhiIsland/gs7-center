/* Shared audited paths and the original DDNS client identity used for USB and initial installation. */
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
