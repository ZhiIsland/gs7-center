/* Only in the short-lived volume worker. No config, scripts or path arguments
 * cross this boundary. Revalidate the checked tree after each slow copy. */
#include <openssl/evp.h>
#include <sys/syscall.h>
#include <sys/prctl.h>
#include "ddns_files.h"
#include "child_fds.h"
#ifndef GS_DDNS_CTL
#define GS_DDNS_CTL "/usr/sbin/gs7-ddns-install"
#endif
#ifndef O_TMPFILE
#define O_TMPFILE (020000000 | O_DIRECTORY)
#endif

static int pool_current(const struct request *r,const struct sample *a) {
    struct sample next;
    return sample_volume(r,&next,0) && same_tree(a,&next);
}

/* Hash exactly what we copied. A removable disk is never trusted to
 * provide the same bytes twice. Output is unpublished or anonymous. */
static int pool_copy(int fd,int output) {
    unsigned char buf[16384],hash[32];
    unsigned int len=0;
    EVP_MD_CTX *ctx=EVP_MD_CTX_new();
    if (!ctx) return 0;
    int good=0;
    if (EVP_DigestInit_ex(ctx,EVP_sha256(),NULL)!=1) goto done;
    for (size_t left=GS_DDNS_BYTES;left;) {
        ssize_t n=read(fd,buf,sizeof(buf));
        if (n<=0 || (size_t)n>left || EVP_DigestUpdate(ctx,buf,n)!=1 ||
            (output>=0 && write(output,buf,n)!=n)) goto done;
        left-=(size_t)n;
    }
    good=read(fd,buf,1)==0 && EVP_DigestFinal_ex(ctx,hash,&len)==1 &&
         len==sizeof(expected) && !memcmp(hash,expected,len);
done:
    EVP_MD_CTX_free(ctx);
    return good;
}

static int pool_client(int dir,int output) {
    struct stat before,opened,after;
    if (inspect_entry(dir,CLIENT,0,&before)!=1 || before.st_size!=GS_DDNS_BYTES) return 0;
    int fd=openat(dir,CLIENT,O_RDONLY|O_NOATIME|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
    if (fd<0 || fstat(fd,&opened) || before.st_dev!=opened.st_dev ||
        before.st_ino!=opened.st_ino || !pool_copy(fd,output)) return 0;
    return inspect_entry(dir,CLIENT,0,&after)==1 && before.st_ino==after.st_ino &&
        before.st_size==after.st_size && before.st_ctim.tv_sec==after.st_ctim.tv_sec &&
        before.st_ctim.tv_nsec==after.st_ctim.tv_nsec;
}

/* Pass only the anonymous destination as stdout. The curl child itself
 * receives just a pipe. A killed worker cannot publish a partial file. */
static int pool_download(int stage) {
    pid_t owner=getpid(),child=fork();
    if (!child) {
        char *const argv[]={GS_DDNS_CTL,"download-anonymous",NULL};
        char *const env[]={"PATH=/usr/bin:/bin",NULL};
        if (prctl(PR_SET_PDEATHSIG,SIGKILL) || getppid()!=owner ||
            dup2(stage,STDOUT_FILENO)<0 || gs_close_inherited(sysconf(_SC_OPEN_MAX),-1,-1,-1))
            _exit(UNAVAILABLE);
        execve(GS_DDNS_CTL,argv,env);
        _exit(UNAVAILABLE);
    }
    if (child<0) return UNAVAILABLE;
    int status;
    pid_t got;
    do { got=waitpid(child,&status,0); } while (got<0 && errno==EINTR);
    if (got!=child || !WIFEXITED(status)) return UNAVAILABLE;
    int rc=WEXITSTATUS(status);
    return rc==0 || rc==DOWNLOAD_FAILED || rc==TIMEOUT || rc==DENIED ? rc : UNAVAILABLE;
}

static int pool_export(const struct request *r,const struct sample *a,int home) {
    int dest=a->held[3];
    if (entry(dest,CLIENT,0)!=0 || !pool_current(r,a)) return DENIED;
    /* No visible staging name even when killed mid-write. linkat never
     * replaces an existing destination. No fallback to a named temp file. */
    int stage=openat(dest,".",O_TMPFILE|O_RDWR|O_CLOEXEC,0600);
    char path[64];
    struct statvfs fs;
    if (stage<0) return DENIED;
    if (r->action==DDNS_INSTALL) {
        if (gs_volume_memory(NULL,NULL)<65536) return LOW_MEMORY;
        int rc=pool_download(stage);
        if (rc) return rc;
    } else if (r->action==DDNS_IMPORT) {
        /* Require exactly the pinned executable and EOF. Stream directly
         * into the anonymous USB inode, then rehash its synced contents. */
        if (!pool_copy(STDIN_FILENO,stage)) return DENIED;
    } else if (!pool_client(home,stage)) return DENIED;
    if (fchmod(stage,0500) || fsync(stage) ||
        lseek(stage,0,SEEK_SET)!=0 || !pool_copy(stage,-1) ||
        fstatvfs(dest,&fs) || (fs.f_flag&ST_RDONLY) || !fs.f_frsize ||
        fs.f_bavail>fs.f_blocks || fs.f_bavail<SWAP_RESERVE/fs.f_frsize+(SWAP_RESERVE%fs.f_frsize!=0) ||
        !pool_current(r,a)) return DENIED;
    snprintf(path,sizeof(path),"/proc/self/fd/%d",stage);
    if (linkat(AT_FDCWD,path,dest,CLIENT,AT_SYMLINK_FOLLOW)) return DENIED;
    return close(stage) || fsync(dest) || !pool_client(dest,-1) || !pool_current(r,a)
        ? UNCERTAIN : ELIGIBLE;
}

static int handle_ddns(const struct request *r,const struct sample *a) {
    int dir=a->held[3];
    if (r->action==DDNS_CHECK)
        return pool_client(dir,-1) && pool_current(r,a) ? ELIGIBLE : DENIED;
    if (r->action==DDNS_INSTALL || r->action==DDNS_IMPORT ||
        r->action==DDNS_EXPORT || r->action==DDNS_REMOVE) {
        int home=open_plugin(r->action==DDNS_INSTALL);
        if (home<0) {
            if (errno!=ENOENT || (r->action!=DDNS_REMOVE && r->action!=DDNS_IMPORT)) return DENIED;
        } else if (flock(home,LOCK_EX|LOCK_NB)) return BUSY;
        if (r->action!=DDNS_REMOVE) return pool_export(r,a,home);
        struct stat before,after;
        if (inspect_entry(dir,CLIENT,0,&before)!=1 || !pool_client(dir,-1) || !pool_current(r,a) ||
            inspect_entry(dir,CLIENT,0,&after)!=1 || before.st_ino!=after.st_ino ||
            before.st_ctim.tv_sec!=after.st_ctim.tv_sec || before.st_ctim.tv_nsec!=after.st_ctim.tv_nsec ||
            unlinkat(dir,CLIENT,0)) return DENIED;
        return fsync(dir) || !pool_current(r,a) ? UNCERTAIN : ELIGIBLE;
    }
    if (r->action!=DDNS_START && r->action!=DDNS_RESTORE) return INVALID;
    if (gs_volume_memory(NULL,NULL)<65536) return LOW_MEMORY;
    int image=syscall(SYS_memfd_create,"gs7-pool",2U);
    if (image<3 || !pool_client(dir,image) ||
        fcntl(image,F_ADD_SEALS,F_SEAL_WRITE|F_SEAL_SHRINK|F_SEAL_GROW|F_SEAL_SEAL) ||
        lseek(image,0,SEEK_SET)!=0 || !pool_current(r,a)) return DENIED;
    /* Release every USB descriptor before handing off to the existing
     * installer. Its service keeps only a second verified memory snapshot. */
    char *const args[]={GS_DDNS_CTL,r->action==DDNS_START?"start-sealed":"restore",NULL};
    char *const env[]={"PATH=/usr/bin:/bin",NULL};
    if (dup2(image,0)<0 || gs_close_inherited(sysconf(_SC_OPEN_MAX),-1,-1,-1))
        return UNAVAILABLE;
    execve(GS_DDNS_CTL,args,env);
    return UNAVAILABLE;
}
