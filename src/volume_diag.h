/* Manual copies only. No external path or configuration reaches the shell.
 * Like the other volume operations this worker exits after one request. */
#include "memrun.h"
#define GS_DIAG_PINS_ONLY
#include "package.h"
#undef GS_DIAG_PINS_ONLY

struct diag_image {
    struct stat identity;
    char bytes[GS_BYTES11];
    int version;
};

static int diag_same(const struct stat *a,const struct stat *b) {
    return a->st_dev==b->st_dev && a->st_ino==b->st_ino;
}

/* Only the pinned, private installation directory on internal flash.
 * A same-device bind mount over this directory is not acceptable either. */
static int diag_home(int create) {
    char path[]=GS_HOME,*leaf=strrchr(path,'/');
    if (!leaf || leaf==path || !leaf[1]) return -1;
    *leaf++=0;
    int parent=open_root(path);
    if (parent<0) return -1;
#ifdef GS_REQUIRE_UBIFS
    struct statfs fs;
    if (fstatfs(parent,&fs) || (unsigned long)fs.f_type!=0x24051905UL) return -1;
#endif
    int home=private_dir(parent,leaf,create);
    return home>=0 && same_mount(home,fd_mount_id(parent)) ? home : -1;
}

static int diag_current(const struct request *r,const struct sample *a,int home) {
    struct stat before,after;
    if (!pool_current(r,a)) return 0;
    if (home<0) return 1;
    int next=diag_home(0);
    return next>=0 && !fstat(home,&before) && !fstat(next,&after) &&
        diag_same(&before,&after) && same_mount(next,fd_mount_id(home));
}

static int diag_identity(int dir,const char *name,const struct stat *saved) {
    struct stat st;
    return !fstatat(dir,name,&st,AT_SYMLINK_NOFOLLOW) && diag_same(&st,saved) &&
        st.st_mode==saved->st_mode && st.st_uid==0 && st.st_nlink==1 &&
        st.st_size==saved->st_size && st.st_ctim.tv_sec==saved->st_ctim.tv_sec &&
        st.st_ctim.tv_nsec==saved->st_ctim.tv_nsec;
}

/* Check type before the data open. Keep the inode pinned for the entire
 * operation and use only the verified in-memory bytes for copy or run. */
static int diag_read(int dir,const char *name,int uptime,struct diag_image *image) {
    int ref=openat(dir,name,O_PATH|O_NOFOLLOW|O_CLOEXEC);
    struct stat *st=&image->identity;
    if (ref<0 || fstat(ref,st) || !S_ISREG(st->st_mode) || st->st_uid!=0 ||
        st->st_nlink!=1 || (st->st_mode&07777)!=0600 || !same_mount(ref,fd_mount_id(dir)) ||
        st->st_size<1 || st->st_size>(off_t)sizeof(image->bytes)) return DENIED;
    char path[64],extra;
    snprintf(path,sizeof(path),"/proc/self/fd/%d",ref);
    int fd=open(path,O_RDONLY|O_NOATIME|O_NONBLOCK|O_CLOEXEC);
    if (fd<0) return DENIED;
    if (flock(fd,LOCK_SH|LOCK_NB)) return BUSY;
    if (read(fd,image->bytes,sizeof(image->bytes))!=st->st_size || read(fd,&extra,1)!=0 ||
        !diag_identity(dir,name,st)) return DENIED;
    image->version=(uptime?gs_uptime_version:gs_version)(image->bytes,st->st_size);
    return image->version?ELIGIBLE:DENIED;
}

static int diag_space(int dir,uint64_t bytes) {
    struct statvfs fs;
    return !fstatvfs(dir,&fs) && !(fs.f_flag&ST_RDONLY) && fs.f_frsize &&
        fs.f_bavail<=fs.f_blocks && fs.f_blocks<=UINT64_MAX/fs.f_frsize &&
        fs.f_bavail*fs.f_frsize>=bytes;
}

static int diag_copy(const struct request *r,const struct sample *a,int home,
                     const char *name,int uptime,const struct diag_image *image) {
    int restore=r->action==DIAG_RESTORE;
    int src=restore?a->held[3]:home,dest=restore?home:a->held[3];
    uint64_t reserve=restore?1024ULL*1024:SWAP_RESERVE;
    ssize_t bytes=image->identity.st_size;
    struct stat st;
    if (!fstatat(dest,name,&st,AT_SYMLINK_NOFOLLOW) || errno!=ENOENT ||
        !diag_space(dest,reserve+bytes) || !diag_current(r,a,home)) return DENIED;
    int stage=openat(dest,".",O_TMPFILE|O_RDWR|O_CLOEXEC,0600);
    int named=stage<0;
    char temp[64];
    if (named) {
        /* Older UBIFS can lack O_TMPFILE. Only on internal flash, create
         * a private, exclusive sibling. An interruption can leave this
         * inert name, never a partial install or a replaced live file. */
        if (!restore || (errno!=EOPNOTSUPP && errno!=EINVAL && errno!=EISDIR)) return DENIED;
        snprintf(temp,sizeof(temp),".diag-%s-%ld.tmp",r->plugin,(long)getpid());
        stage=openat(dest,temp,O_RDWR|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
        if (stage<0) return DENIED;
    } else snprintf(temp,sizeof(temp),"/proc/self/fd/%d",stage);
    int result=DENIED;
    char copy[GS_BYTES11];
    if (write(stage,image->bytes,bytes)!=bytes || fsync(stage) ||
        fstat(stage,&st) || st.st_size!=bytes || st.st_uid!=0 ||
        (st.st_mode&07777)!=0600 || st.st_nlink!=(nlink_t)named ||
        pread(stage,copy,sizeof(copy),0)!=bytes || memcmp(copy,image->bytes,bytes) ||
        !diag_space(dest,reserve) || !diag_current(r,a,home) ||
        !diag_identity(src,name,&image->identity)) goto fail;
    if (named) {
        if (!diag_identity(dest,temp,&st) ||
            syscall(SYS_renameat2,dest,temp,dest,name,1U /* RENAME_NOREPLACE */)) goto fail;
    } else if (linkat(AT_FDCWD,temp,dest,name,AT_SYMLINK_FOLLOW)) goto fail;
    struct diag_image published;
    if (fsync(dest) || diag_read(dest,name,uptime,&published) ||
        published.version!=image->version || !diag_same(&st,&published.identity) ||
        close(stage) || !diag_current(r,a,home) ||
        !diag_identity(dest,name,&published.identity)) return UNCERTAIN;
    return ELIGIBLE;
fail:
    if (named && (fstat(stage,&st) || !diag_identity(dest,temp,&st) ||
                  unlinkat(dest,temp,0) || fsync(dest))) result=UNCERTAIN;
    return result;
}

static int handle_diag(const struct request *r,const struct sample *a) {
    int uptime=!strcmp(r->plugin,"uptime"),external=a->held[3],home=-1;
    const char *name=uptime?"uptime.sh":"memcheck.sh";
    umask(077);
    if (flock(external,LOCK_EX|LOCK_NB)) return BUSY;
    if (r->action==DIAG_EXPORT) {
        home=diag_home(0);
        if (home<0) return DENIED;
        if (flock(home,LOCK_EX|LOCK_NB)) return BUSY;
    }
    int src=home<0?external:home;
    struct diag_image image;
    int rc=diag_read(src,name,uptime,&image);
    if (rc) return rc;
    if (!diag_current(r,a,home) || !diag_identity(src,name,&image.identity)) return DENIED;
    if (r->action==DIAG_CHECK) return ELIGIBLE;
    if (r->action==DIAG_REMOVE) {
        if (unlinkat(external,name,0)) return DENIED;
        struct stat st;
        return fsync(external) || !pool_current(r,a) ||
            !fstatat(external,name,&st,AT_SYMLINK_NOFOLLOW) || errno!=ENOENT ? UNCERTAIN:ELIGIBLE;
    }
    if (r->action==DIAG_RUN) {
        /* A single bounded write fits an empty Linux pipe. Close the only
         * writer before fork. gs_mem_child drops identity and inherited fds. */
        int p[2];
        ssize_t n=image.identity.st_size;
        if (pipe2(p,O_CLOEXEC) || write(p[1],image.bytes,n)!=n || close(p[1])) return DENIED;
        if (uptime?gs_diagrun(p[0],r->diag_values,1):gs_memrun(p[0],r->diag_values))
            return UNAVAILABLE;
        return pool_current(r,a) && diag_identity(src,name,&image.identity)?ELIGIBLE:DENIED;
    }
    if (r->action==DIAG_RESTORE) {
        home=diag_home(1);
        if (home<0) return DENIED;
        if (flock(home,LOCK_EX|LOCK_NB)) return BUSY;
    }
    return diag_copy(r,a,home,name,uptime,&image);
}

static int diag_run_command(struct request *r) {
    size_t len=4*sizeof(unsigned long);
    unsigned long *v=mmap(NULL,len,PROT_READ|PROT_WRITE,MAP_SHARED|MAP_ANONYMOUS,-1,0);
    if (v==MAP_FAILED) return UNAVAILABLE;
    r->diag_values=v;
    int rc=isolated(r);
    if (!rc) {
        if (!strcmp(r->plugin,"uptime"))
            printf("{\"ok\":true,\"state\":\"done\",\"uptimeSeconds\":%lu}\n",v[0]);
        else if (!v[0] || v[0]>9007199254740991ULL || v[2]>9007199254740991ULL ||
                 v[1]>v[0] || v[3]>v[2]) rc=UNAVAILABLE;
        else printf("{\"ok\":true,\"state\":\"done\",\"memory\":[%lu,%lu,%lu,%lu]}\n",
                    v[0],v[1],v[2],v[3]);
    }
    munmap(v,len);
    return rc;
}
