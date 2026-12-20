#ifndef GS_SMART_FILES_H
#define GS_SMART_FILES_H

/* Release48.5 Linux arm64. The installer and service use the same identity
 * checks. Hold the verified directory fd until the service stops. */
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <openssl/evp.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/vfs.h>
#include <unistd.h>

#ifndef GS_HOME
#define GS_HOME "/jffs/.gs7-center"
#define SMART_REQUIRE_UBIFS 1
#endif
#define SMART_DIR "smartdns"
#define SMART_PATH GS_HOME "/" SMART_DIR
#define SMART_DIRECTORY (O_RDONLY|O_DIRECTORY|O_NONBLOCK|O_NOFOLLOW|O_CLOEXEC)
#define SMART_BINARY_SHA "b8e77364b5048499eaba94a79f4c0c88b147165b6be2dd6eddb90bcef0fec61f"
#define SMART_LIBC_SHA "dba738c9938219a7e9a6887d8a9230ef6f48312c0f49bfd6a2b92a78f45a939e"
#define SMART_LIBGCC_SHA "75888f6711761ffb9b365b99b71d081576f168262746f3b9224fae2e1a22e139"
struct smart_part {
    const char *name;
    size_t bytes;
    mode_t mode;
    const char *hash;
    size_t offset; /* data offset in the single approved decompressed tar */
};
static const struct smart_part smart_parts[3]={
    {"smartdns",5714720,0500,SMART_BINARY_SHA,7503872},
    {"libc.so",937808,0500,SMART_LIBC_SHA,13674496},
    {"libgcc_s.so.1",452640,0400,SMART_LIBGCC_SHA,13220352}
};

static inline int smart_digest_ok(const unsigned char digest[32],const char *hex) {
    const char *digits="0123456789abcdef";
    for (int i=0;i<32;i++)
        if (hex[i*2]!=digits[digest[i]>>4] || hex[i*2+1]!=digits[digest[i]&15]) return 0;
    return !hex[64];
}

/* A same-device bind mount cannot substitute for a child entry. */
static inline unsigned int smart_mount(int fd) {
    char path[64],line[256];
    snprintf(path,sizeof(path),"/proc/self/fdinfo/%d",fd);
    FILE *in=fopen(path,"re");
    if (!in) return 0;
    unsigned int id=0;
    while (fgets(line,sizeof(line),in))
        if (sscanf(line,"mnt_id: %u",&id)==1) break;
    fclose(in);
    return id;
}

static inline int smart_bound(int parent,const char *name,int fd) {
    struct stat a,b;
    unsigned int id=smart_mount(parent);
    return id && smart_mount(fd)==id && !fstat(fd,&a) &&
        !fstatat(parent,name,&b,AT_SYMLINK_NOFOLLOW) &&
        a.st_dev==b.st_dev && a.st_ino==b.st_ino;
}

static inline int smart_private(int parent,const char *name) {
    int dir=openat(parent,name,SMART_DIRECTORY);
    if (dir<0) return -1;
    struct stat st;
    if (!fstat(dir,&st) && !st.st_uid && (st.st_mode&07777)==0700 &&
        smart_bound(parent,name,dir)) return dir;
    close(dir);
    errno=EPERM;
    return -1;
}

static inline int smart_home(int create) {
    char path[]=GS_HOME,*cursor=path+1,*part;
    if (*path!='/') { errno=EINVAL; return -1; }
    int parent=open("/",SMART_DIRECTORY);
    if (parent<0) return -1;
    while ((part=strsep(&cursor,"/"))) {
        if (!*part || !strcmp(part,".") || !strcmp(part,"..")) goto unsafe;
        if (!cursor) break;
        int next=openat(parent,part,SMART_DIRECTORY);
        if (next<0) goto unsafe;
        close(parent);
        parent=next;
    }
#ifdef SMART_REQUIRE_UBIFS
    struct statfs fs;
    if (fstatfs(parent,&fs) || (unsigned long)fs.f_type!=0x24051905UL) goto unsafe;
#endif
    if (create) {
        if (!mkdirat(parent,part,0700)) {
            if (fsync(parent)) goto unsafe;
        } else if (errno!=EEXIST) goto unsafe;
    }
    int home=smart_private(parent,part),saved=errno;
    close(parent);
    errno=saved;
    return home;
unsafe:
    close(parent);
    errno=EPERM;
    return -1;
}

static inline int smart_current(int home) {
    struct stat a,b;
    int next=smart_home(0);
    if (next<0) return 0;
    unsigned int id=smart_mount(home);
    int ok=id && smart_mount(next)==id && !fstat(home,&a) && !fstat(next,&b) &&
        a.st_dev==b.st_dev && a.st_ino==b.st_ino;
    close(next);
    return ok;
}

static inline int smart_file_ok(int dir,const struct smart_part *part) {
    struct stat st,after;
    int ref=openat(dir,part->name,O_PATH|O_NOFOLLOW|O_CLOEXEC);
    if (ref<0) return 0;
    int ok=0,fd=-1;
    EVP_MD_CTX *ctx=NULL;
    if (fstat(ref,&st) || !S_ISREG(st.st_mode) || st.st_uid || st.st_nlink!=1 ||
        (st.st_mode&07777)!=part->mode || st.st_size!=(off_t)part->bytes ||
        !smart_bound(dir,part->name,ref)) goto done;
    char path[64];
    snprintf(path,sizeof(path),"/proc/self/fd/%d",ref);
    fd=open(path,O_RDONLY|O_NONBLOCK|O_NOATIME|O_CLOEXEC);
    ctx=EVP_MD_CTX_new();
    if (fd<0 || !ctx || EVP_DigestInit_ex(ctx,EVP_sha256(),NULL)!=1) goto done;
    unsigned char buf[16384],hash[32];
    unsigned int len;
    for (size_t left=part->bytes;left;) {
        ssize_t n=read(fd,buf,sizeof(buf));
        if (n<=0 || (size_t)n>left || EVP_DigestUpdate(ctx,buf,n)!=1) goto done;
        left-=(size_t)n;
    }
    ok=read(fd,buf,1)==0 && EVP_DigestFinal_ex(ctx,hash,&len)==1 && len==32 &&
        smart_digest_ok(hash,part->hash) && smart_bound(dir,part->name,ref) &&
        !fstat(ref,&after) && after.st_ctim.tv_sec==st.st_ctim.tv_sec &&
        after.st_ctim.tv_nsec==st.st_ctim.tv_nsec && after.st_nlink==1;
done:
    EVP_MD_CTX_free(ctx);
    if (fd>=0) close(fd);
    close(ref);
    return ok;
}

/* No config, scripts, extra libraries or links in the loader search path. */
static inline int smart_verify(int dir) {
    struct stat st;
    if (fstat(dir,&st) || !S_ISDIR(st.st_mode) || st.st_uid || (st.st_mode&07777)!=0700) return -1;
    int fd=openat(dir,".",SMART_DIRECTORY|O_NOATIME);
    if (fd<0) return -1;
    DIR *entries=fdopendir(fd);
    if (!entries) { close(fd); return -1; }
    size_t count=0;
    struct dirent *e;
    errno=0;
    while ((e=readdir(entries))) {
        if (!strcmp(e->d_name,".") || !strcmp(e->d_name,"..")) continue;
        if (++count>3) break;
    }
    int ok=count==3 && !errno;
    if (closedir(entries) || !ok) return -1;
    for (int i=0;i<3;i++)
        if (!smart_file_ok(dir,&smart_parts[i])) return -1;
    return 0;
}

static inline int smart_open_verified(void) {
    int home=smart_home(0);
    if (home<0) return -1;
    int dir=smart_private(home,SMART_DIR),saved=errno;
    if (dir>=0) {
        if (flock(dir,LOCK_SH|LOCK_NB)) saved=errno;
        else if (smart_verify(dir) || !smart_current(home) ||
                 !smart_bound(home,SMART_DIR,dir)) saved=EPERM;
        else { close(home); return dir; }
        close(dir);
    }
    close(home);
    errno=saved;
    return -1;
}
#endif
