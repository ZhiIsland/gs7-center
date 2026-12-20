/* Manual SmartDNS Release48.5 install from the official ARM64 archive on
 * stdin. No shell, downloaded code, upstream installer or service action. */
#define _GNU_SOURCE
#include <openssl/sha.h>
#include <stdlib.h>
#include <sys/statvfs.h>
#include <sys/syscall.h>
#include <zlib.h>
#include "smart_files.h"

#define ARCHIVE_BYTES 9216268U
#define ARCHIVE_SHA "29dcd8154ea8a21d33ae027bdbe4914dfda17114693fb99d7f686761c12e2bee"
#define TAR_BYTES 19363840U
#define RESERVE (4096ULL*1024)
#define NO_REPLACE 1U /* Linux renameat2 flag, absent from older musl headers. */

struct payload { unsigned char *part[3]; };

static int receive(unsigned char *archive) {
    unsigned char extra,digest[32];
    size_t used=0;
    while (used<ARCHIVE_BYTES) {
        ssize_t n=read(STDIN_FILENO,archive+used,ARCHIVE_BYTES-used);
        if (n<0 && errno==EINTR) continue;
        if (n<=0) return -1;
        used+=(size_t)n;
    }
    return read(STDIN_FILENO,&extra,1)==0 && SHA256(archive,used,digest) &&
        smart_digest_ok(digest,ARCHIVE_SHA)?0:-1;
}

/* No general tar parser. The exact compressed bytes are authenticated
 * before inflation. Copy only three reviewed data ranges and authenticate
 * each independently before touching flash. Never consume a tar pathname. */
static int unpack(unsigned char *archive,struct payload *data) {
    z_stream z={0};
    z.next_in=archive;
    z.avail_in=ARCHIVE_BYTES;
    if (inflateInit2(&z,MAX_WBITS+16)!=Z_OK) return -1;
    int result=-1;
    unsigned char buf[16384],hash[32];
    size_t filled[3]={0};
    for (;;) {
        size_t start=z.total_out;
        z.next_out=buf;
        z.avail_out=sizeof(buf);
        int rc=inflate(&z,Z_NO_FLUSH);
        if ((rc!=Z_OK && rc!=Z_STREAM_END) || z.total_out>TAR_BYTES) goto done;
        for (int i=0;i<3;i++) {
            const struct smart_part *p=&smart_parts[i];
            size_t lo=start>p->offset?start:p->offset;
            size_t hi=z.total_out<p->offset+p->bytes?z.total_out:p->offset+p->bytes;
            if (hi<=lo) continue;
            memcpy(data->part[i]+(lo-p->offset),buf+(lo-start),hi-lo);
            filled[i]+=hi-lo;
        }
        if (rc==Z_STREAM_END) break;
    }
    if (z.avail_in || z.total_out!=TAR_BYTES) goto done;
    for (int i=0;i<3;i++)
        if (filled[i]!=smart_parts[i].bytes || !SHA256(data->part[i],filled[i],hash) ||
            !smart_digest_ok(hash,smart_parts[i].hash)) goto done;
    result=0;
done:
    inflateEnd(&z);
    return result;
}

static int capacity(int home,uint64_t need) {
    struct statvfs fs;
    return !fstatvfs(home,&fs) && !(fs.f_flag&ST_RDONLY) && fs.f_frsize &&
        fs.f_bavail<=fs.f_blocks && fs.f_blocks<=UINT64_MAX/fs.f_frsize &&
        fs.f_bavail*fs.f_frsize>=need+RESERVE;
}

/* Cleanup is restricted to the exact inodes we created or verified. The
 * private directory remains for inspection if the identity is ambiguous. */
static int discard(int home,const char *leaf,int dir,int files[3]) {
    if (!smart_current(home) || !smart_bound(home,leaf,dir)) return -1;
    for (int i=0;i<3;i++) {
        const char *name=smart_parts[i].name;
        if (files[i]>=0 && (!smart_bound(dir,name,files[i]) || unlinkat(dir,name,0))) return -1;
    }
    return fsync(dir) || !smart_bound(home,leaf,dir) ||
        unlinkat(home,leaf,AT_REMOVEDIR) || fsync(home)?-1:0;
}

static const char *publish(int home,const struct payload *data) {
    struct stat st;
    if (!fstatat(home,SMART_DIR,&st,AT_SYMLINK_NOFOLLOW)) return "exists";
    if (errno!=ENOENT) return "unsafe";
    uint64_t need=0;
    for (int i=0;i<3;i++) need+=smart_parts[i].bytes;
    if (!capacity(home,need)) return "space";
    int files[3]={-1,-1,-1};
    char leaf[64];
    snprintf(leaf,sizeof(leaf),".smartdns-install-%ld",(long)getpid());
    if (mkdirat(home,leaf,0700)) return "stage";
    int dir=smart_private(home,leaf);
    if (dir<0 || flock(dir,LOCK_EX|LOCK_NB)) return "stage";
    const char *error="write";
    for (int i=0;i<3;i++) {
        const struct smart_part *p=&smart_parts[i];
        files[i]=openat(dir,p->name,O_CREAT|O_EXCL|O_NOFOLLOW|O_WRONLY|O_CLOEXEC,0600);
        if (files[i]<0) goto fail;
        size_t used=0;
        while (used<p->bytes) {
            ssize_t n=write(files[i],data->part[i]+used,p->bytes-used);
            if (n<0 && errno==EINTR) continue;
            if (n<=0) goto fail;
            used+=(size_t)n;
        }
        if (fchmod(files[i],p->mode) || fsync(files[i])) goto fail;
    }
    if (fsync(dir) || smart_verify(dir) || !capacity(home,0) ||
        !smart_current(home) || !smart_bound(home,leaf,dir)) goto fail;
    if (syscall(SYS_renameat2,home,leaf,home,SMART_DIR,NO_REPLACE)) {
        error=errno==EEXIST?"exists":"publish";
        goto fail;
    }
    for (int i=0;i<3;i++) if (close(files[i])) return "commit_unknown";
    return fsync(home) || !smart_current(home) ||
        !smart_bound(home,SMART_DIR,dir) || smart_verify(dir)?"commit_unknown":NULL;
fail:
    return discard(home,leaf,dir,files)?"cleanup":error;
}

static const char *uninstall(int home) {
    int dir=smart_private(home,SMART_DIR);
    if (dir<0) return errno==ENOENT?NULL:"unsafe";
    if (flock(dir,LOCK_EX|LOCK_NB)) return "busy";
    int files[3];
    for (int i=0;i<3;i++) {
        files[i]=openat(dir,smart_parts[i].name,O_PATH|O_NOFOLLOW|O_CLOEXEC);
        if (files[i]<0) return "unsafe";
    }
    if (smart_verify(dir) || !smart_bound(home,SMART_DIR,dir) || !smart_current(home)) return "unsafe";
    for (int i=0;i<3;i++)
        if (!smart_bound(dir,smart_parts[i].name,files[i])) return "unsafe";
    /* Retire the complete set before unlinking any member. Never delete
     * contents of an existing staging area or a service's live directory. */
    char leaf[64];
    snprintf(leaf,sizeof(leaf),".smartdns-remove-%ld",(long)getpid());
    if (syscall(SYS_renameat2,home,SMART_DIR,home,leaf,NO_REPLACE)) return "remove";
    return fsync(home) || discard(home,leaf,dir,files)?"commit_unknown":NULL;
}

static const char *apply(const struct payload *data) {
    int home=smart_home(data!=NULL);
    if (home<0) return !data && errno==ENOENT?NULL:"unsafe";
    if (flock(home,LOCK_EX|LOCK_NB)) return "busy";
    if (!smart_current(home)) return "unsafe";
    return data?publish(home,data):uninstall(home);
}

static const char *install(void) {
    unsigned char *archive=malloc(ARCHIVE_BYTES);
    struct payload data={{NULL,NULL,NULL}};
    const char *error="memory";
    if (!archive) return error;
    alarm(45);
    int received=receive(archive);
    alarm(0);
    if (received) { error="invalid_payload"; goto done; }
    for (int i=0;i<3;i++) {
        data.part[i]=malloc(smart_parts[i].bytes);
        if (!data.part[i]) goto done;
    }
    int rc=unpack(archive,&data);
    free(archive);
    archive=NULL;
    error=rc?"invalid_payload":apply(&data);
done:
    free(archive);
    for (int i=0;i<3;i++) free(data.part[i]);
    return error;
}

int main(int argc,char **argv) {
    umask(077);
    const char *error=NULL,*state=NULL;
    if (getuid()!=0 || geteuid()!=0) error="denied";
    else if (argc!=2) error="usage";
    else if (!strcmp(argv[1],"install")) {
        state="installed";
        error=install();
    } else if (!strcmp(argv[1],"check")) {
        int dir=smart_open_verified();
        if (dir<0) error=errno==EWOULDBLOCK?"busy":errno==ENOENT?"absent":"unsafe";
        else { state="verified"; close(dir); }
    } else if (!strcmp(argv[1],"remove")) {
        state="absent";
        error=apply(NULL);
    } else error="usage";
    if (error) {
        printf("{\"ok\":false,\"error\":\"%s\"}\n",error);
        return !strcmp(error,"usage")?2:!strcmp(error,"absent")?3:
            !strcmp(error,"busy")?4:1;
    }
    printf("{\"ok\":true,\"state\":\"%s\"}\n",state);
    return 0;
}
