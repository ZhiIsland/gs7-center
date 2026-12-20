/* Manual SmartDNS Release48.5 install from the official ARM64 archive on
 * stdin. No shell, downloaded code, upstream installer or service action. */
#define _GNU_SOURCE
#include <openssl/sha.h>
#include <stdlib.h>
#include <stddef.h>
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

/* A record binds the private workspace to the home, directory and every
 * created inode. The checksum detects torn records; ownership, permissions
 * and mount identity are checked independently. No path is read from flash. */
#define STAGE ".smartdns-stage"
#define RETIRED ".smartdns-retired"
#define JOURNAL ".smartdns-transaction"
#define EXCHANGE 2U
enum operation { INSTALL=1, REPAIR, REMOVE };
struct identity {
    uint64_t dir, files[3];
    unsigned char hash[3][32];
};
struct transaction {
    uint64_t magic, home, operation;
    struct identity old, next;
    unsigned char checksum[32];
};
#define MAGIC UINT64_C(0x47533753444e5301)

static int missing(int home,const char *name) {
    struct stat st;
    return fstatat(home,name,&st,AT_SYMLINK_NOFOLLOW)<0 && errno==ENOENT;
}

static int entry_count(int dir) {
    int copy=openat(dir,".",SMART_DIRECTORY);
    if (copy<0) return -1;
    DIR *entries=fdopendir(copy);
    if (!entries) { close(copy); return -1; }
    int count=0;
    struct dirent *e;
    errno=0;
    while ((e=readdir(entries))) {
        if (strcmp(e->d_name,".") && strcmp(e->d_name,"..") && ++count>3) break;
    }
    if (errno) count=-1;
    return closedir(entries)?-1:count;
}

static int part_info(int dir,int i,struct stat *st) {
    const char *name=smart_parts[i].name;
    int fd=openat(dir,name,O_PATH|O_CLOEXEC|O_NOFOLLOW);
    if (fd<0) return -1;
    int ok=!fstat(fd,st) && S_ISREG(st->st_mode) && !st->st_uid &&
           st->st_nlink==1 && smart_bound(dir,name,fd);
    close(fd);
    return ok?0:-1;
}

/* Hash the actual bytes even on a damaged installation. Never infer damage
 * from read failures. A partial stage must match the approved archive prefix. */
static int fingerprint(int dir,int i,const struct stat *st,unsigned char hash[32],
                       const struct payload *prefix) {
    const char *name=smart_parts[i].name;
    int fd=openat(dir,name,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
    if (fd<0) return -1;
    struct stat now;
    unsigned char buf[16384];
    unsigned int n;
    int result=-1;
    EVP_MD_CTX *ctx=EVP_MD_CTX_new();
    if (!ctx || fstat(fd,&now) || now.st_ino!=st->st_ino || now.st_dev!=st->st_dev ||
        !smart_bound(dir,name,fd) || EVP_DigestInit_ex(ctx,EVP_sha256(),NULL)!=1) goto done;
    size_t used=0;
    while (used<(size_t)st->st_size) {
        ssize_t got=read(fd,buf,sizeof(buf));
        if (got<=0 || (size_t)got>(size_t)st->st_size-used ||
            (prefix && memcmp(buf,prefix->part[i]+used,got)) ||
            EVP_DigestUpdate(ctx,buf,got)!=1) goto done;
        used+=got;
    }
    if (read(fd,buf,1) || EVP_DigestFinal_ex(ctx,hash,&n)!=1 || n!=32 ||
        !smart_bound(dir,name,fd) || fstat(fd,&now) || now.st_ino!=st->st_ino ||
        now.st_mode!=st->st_mode || now.st_nlink!=1 || now.st_uid ||
        now.st_ctim.tv_sec!=st->st_ctim.tv_sec || now.st_ctim.tv_nsec!=st->st_ctim.tv_nsec) goto done;
    result=0;
done:
    EVP_MD_CTX_free(ctx);
    return close(fd)?-1:result;
}

/* Return the exact number of digest mismatches, or -1 for any ambiguity. */
static int inventory(int dir,struct identity *identity) {
    struct stat st;
    if (fstat(dir,&st) || entry_count(dir)!=3) return -1;
    identity->dir=st.st_ino;
    int damaged=0;
    for (int i=0;i<3;i++) {
        const struct smart_part *p=&smart_parts[i];
        if (part_info(dir,i,&st) || (st.st_mode&07777)!=p->mode || st.st_size!=(off_t)p->bytes ||
            fingerprint(dir,i,&st,identity->hash[i],NULL)) return -1;
        identity->files[i]=st.st_ino;
        if (!smart_digest_ok(identity->hash[i],p->hash)) damaged++;
    }
    return damaged;
}

static int journal_valid(int home,int fd,struct transaction *tx) {
    struct stat st;
    unsigned char digest[32];
    return !fstat(fd,&st) && S_ISREG(st.st_mode) && (st.st_mode&07777)==0600 &&
        !st.st_uid && st.st_nlink==1 && st.st_size==(off_t)sizeof(*tx) &&
        smart_bound(home,JOURNAL,fd) && pread(fd,tx,sizeof(*tx),0)==(ssize_t)sizeof(*tx) &&
        tx->magic==MAGIC && tx->operation>=INSTALL && tx->operation<=REMOVE &&
        !fstat(home,&st) && tx->home==st.st_ino &&
        SHA256((unsigned char *)tx,offsetof(struct transaction,checksum),digest) &&
        !memcmp(digest,tx->checksum,32);
}

static int record(int home,struct transaction *tx) {
    struct stat st;
    if (fstat(home,&st)) return -1;
    tx->magic=MAGIC;
    tx->home=st.st_ino;
    if (!SHA256((unsigned char *)tx,offsetof(struct transaction,checksum),tx->checksum)) return -1;
    int fd=openat(home,JOURNAL,O_CREAT|O_EXCL|O_RDWR|O_NOFOLLOW|O_CLOEXEC,0600);
    if (fd<0) return -1;
    struct transaction copy;
    int ok=write(fd,tx,sizeof(*tx))==(ssize_t)sizeof(*tx) &&
        !fsync(fd) && !fsync(home) && journal_valid(home,fd,&copy) && !memcmp(&copy,tx,sizeof(copy));
    /* On a synchronous short write we still own the new inode and know
     * exactly which bytes could have reached it. Never remove a replacement. */
    if (!ok && smart_current(home) && smart_bound(home,JOURNAL,fd) && !fstat(fd,&st) &&
        !st.st_uid && st.st_nlink==1 && (st.st_mode&07777)==0600 &&
        st.st_size>=0 && st.st_size<=(off_t)sizeof(copy) &&
        pread(fd,&copy,st.st_size,0)==st.st_size && !memcmp(&copy,tx,st.st_size) &&
        !unlinkat(home,JOURNAL,0)) (void)fsync(home);
    return close(fd) || !ok?-1:0;
}

/* Check every remaining member before unlinking the first. A missing member
 * is allowed only inside the recorded non-live directory during cleanup. */
static int reclaim(int home,const char *leaf,const struct identity *id,
                   int staged,const struct payload *data) {
    if (missing(home,leaf)) return 0;
    int dir=smart_private(home,leaf);
    struct stat st;
    if (dir<0 || flock(dir,LOCK_EX|LOCK_NB) || fstat(dir,&st) || st.st_ino!=id->dir) return -1;
    int files[3]={-1,-1,-1},count=0;
    for (int i=0;i<3;i++) {
        const struct smart_part *p=&smart_parts[i];
        if (missing(dir,p->name)) continue;
        unsigned char hash[32];
        if (part_info(dir,i,&st) || st.st_ino!=id->files[i] ||
            st.st_size<0 || st.st_size>(off_t)p->bytes) return -1;
        if (staged && (st.st_mode&07777)==0600) {
            if (st.st_size && (!data || fingerprint(dir,i,&st,hash,data))) return -1;
        } else if ((st.st_mode&07777)!=p->mode || st.st_size!=(off_t)p->bytes ||
                   fingerprint(dir,i,&st,hash,NULL) || memcmp(hash,id->hash[i],32)) return -1;
        files[i]=openat(dir,p->name,O_PATH|O_NOFOLLOW|O_CLOEXEC);
        if (files[i]<0 || fstat(files[i],&st) || st.st_ino!=id->files[i]) return -1;
        count++;
    }
    if (entry_count(dir)!=count || !smart_current(home) || !smart_bound(home,leaf,dir)) return -1;
    for (int i=0;i<3;i++) {
        const char *name=smart_parts[i].name;
        if (files[i]>=0 && (!smart_bound(dir,name,files[i]) || fstat(files[i],&st) ||
            st.st_nlink!=1 || unlinkat(dir,name,0) || close(files[i]))) return -1;
    }
    return fsync(dir) || !smart_bound(home,leaf,dir) || unlinkat(home,leaf,AT_REMOVEDIR) ||
           close(dir) || fsync(home)?-1:0;
}

/* Called with the home lock by a single explicit mutation. Never scan by
 * wildcard. Leave a malformed journal or unrelated residue untouched. */
static int recover(int home,const struct payload *data) {
    if (missing(home,JOURNAL)) return missing(home,STAGE)&&missing(home,RETIRED)?0:-1;
    struct stat st;
    if (fstatat(home,JOURNAL,&st,AT_SYMLINK_NOFOLLOW) || !S_ISREG(st.st_mode)) return -1;
    int fd=openat(home,JOURNAL,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
    struct transaction tx;
    if (fd<0 || !journal_valid(home,fd,&tx) || !smart_current(home)) return -1;
    int published=0;
    if (missing(home,SMART_DIR)) {
        if (tx.operation==REPAIR) return -1;
        published=tx.operation==REMOVE;
    } else {
        struct identity live;
        int dir=smart_private(home,SMART_DIR);
        if (dir<0 || flock(dir,LOCK_SH|LOCK_NB)) return -1;
        int bad=inventory(dir,&live);
        if (bad<0 || !smart_bound(home,SMART_DIR,dir) || close(dir)) return -1;
        if (tx.operation!=REMOVE && !bad && !memcmp(&live,&tx.next,sizeof(live))) published=1;
        else if (tx.operation==INSTALL || bad!=(tx.operation==REPAIR) ||
                 memcmp(&live,&tx.old,sizeof(live))) return -1;
    }
    if (tx.operation==REMOVE) {
        if (!missing(home,STAGE) || (published?reclaim(home,RETIRED,&tx.old,0,NULL):
                                              !missing(home,RETIRED))) return -1;
    } else if (!missing(home,RETIRED) ||
        reclaim(home,STAGE,published?&tx.old:&tx.next,!published,data)) return -1;
    struct transaction confirm;
    if (!smart_current(home) || !journal_valid(home,fd,&confirm) ||
        memcmp(&tx,&confirm,sizeof(tx)) || unlinkat(home,JOURNAL,0) ||
        close(fd) || fsync(home)) return -1;
    return published?(int)tx.operation:0;
}

static const char *apply(enum operation op,const struct payload *data) {
    int home=smart_home(op==INSTALL);
    if (home<0) return op==REMOVE && errno==ENOENT?NULL:"unsafe";
    if (flock(home,LOCK_EX|LOCK_NB)) return "busy";
    if (!smart_current(home)) return "unsafe";
    int prior=recover(home,data);
    if (prior<0) return "cleanup";
    if (prior==(int)op) return NULL;
    struct transaction tx={.operation=op};
    struct stat st;
    int old=-1,dir=-1,files[3];
    if (op!=INSTALL) {
        old=smart_private(home,SMART_DIR);
        if (old<0) return op==REMOVE && errno==ENOENT?NULL:"unsafe";
        if (flock(old,LOCK_EX|LOCK_NB)) return "busy";
        if (inventory(old,&tx.old)!=(op==REPAIR) || !smart_bound(home,SMART_DIR,old)) return "unsafe";
    } else if (!missing(home,SMART_DIR)) return "exists";
    if (op!=REMOVE) {
        uint64_t need=0;
        for (int i=0;i<3;i++) need+=smart_parts[i].bytes;
        if (!capacity(home,need)) return "space";
        if (mkdirat(home,STAGE,0700)) return "stage";
        dir=smart_private(home,STAGE);
        if (dir<0 || flock(dir,LOCK_EX|LOCK_NB) || fstat(dir,&st)) return "stage";
        tx.next.dir=st.st_ino;
        for (int i=0;i<3;i++) {
            const struct smart_part *p=&smart_parts[i];
            files[i]=openat(dir,p->name,O_CREAT|O_EXCL|O_NOFOLLOW|O_WRONLY|O_CLOEXEC,0600);
            if (files[i]<0 || fstat(files[i],&st) || !SHA256(data->part[i],p->bytes,tx.next.hash[i]))
                goto setup_failed;
            tx.next.files[i]=st.st_ino;
        }
        if (fsync(dir)) goto setup_failed;
    }
    if (record(home,&tx)) goto setup_failed;
    const char *error="write";
    if (op!=REMOVE) {
        for (int i=0;i<3;i++) {
            const struct smart_part *p=&smart_parts[i];
            size_t used=0;
            while (used<p->bytes) {
                ssize_t n=write(files[i],data->part[i]+used,p->bytes-used);
                if (n<0 && errno==EINTR) continue;
                if (n<=0) goto fail;
                used+=(size_t)n;
            }
            if (fchmod(files[i],p->mode) || fsync(files[i]) || close(files[i])) goto fail;
        }
        struct identity next;
        if (fsync(dir) || inventory(dir,&next)!=0 || memcmp(&next,&tx.next,sizeof(next)) ||
            !capacity(home,0) || !smart_bound(home,STAGE,dir)) goto fail;
    }
    if (old>=0) {
        struct identity check;
        if (inventory(old,&check)!=(op==REPAIR) || memcmp(&check,&tx.old,sizeof(check)) ||
            !smart_bound(home,SMART_DIR,old)) goto fail;
    }
    if (!smart_current(home)) goto fail;
    const char *from=op==REMOVE?SMART_DIR:STAGE,*to=op==REMOVE?RETIRED:SMART_DIR;
    if (syscall(SYS_renameat2,home,from,home,to,op==REPAIR?EXCHANGE:NO_REPLACE)) {
        error=errno==EEXIST?"exists":op==REMOVE?"remove":"publish";
        goto fail;
    }
    if (fsync(home) || (dir>=0 && (!smart_bound(home,SMART_DIR,dir) || smart_verify(dir))))
        return "commit_unknown";
    if (dir>=0) close(dir);
    if (old>=0) close(old);
    return recover(home,data)==(int)op?NULL:"commit_unknown";
fail:
    if (dir>=0) close(dir);
    if (old>=0) close(old);
    return recover(home,data)<0?"cleanup":error;
setup_failed:
    /* Only the current process knows these pre-journal identities. An
     * unexpected exit here leaves inert, unregistered residue for review. */
    if (dir>=0) {
        close(dir);
        if (reclaim(home,STAGE,&tx.next,1,data)) return "cleanup";
    }
    return "stage";
}

static const char *check(void) {
    int home=smart_home(0);
    if (home<0) return errno==ENOENT?"absent":"unsafe";
    int dir=smart_private(home,SMART_DIR);
    if (dir<0) return errno==ENOENT?"absent":"unsafe";
    if (flock(dir,LOCK_SH|LOCK_NB)) return "busy";
    struct identity identity;
    int bad=inventory(dir,&identity);
    if (!smart_current(home) || !smart_bound(home,SMART_DIR,dir)) return "unsafe";
    if (!bad) return NULL;
    if (bad!=1 || !missing(home,RETIRED)) return "unsafe";
    if (missing(home,JOURNAL)) return missing(home,STAGE)?"repairable":"unsafe";
    /* A retry after interrupted repair requires the same damaged source. */
    struct transaction tx;
    struct stat st;
    if (fstatat(home,JOURNAL,&st,AT_SYMLINK_NOFOLLOW) || !S_ISREG(st.st_mode)) return "unsafe";
    int fd=openat(home,JOURNAL,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
    return fd>=0 && journal_valid(home,fd,&tx) && tx.operation==REPAIR &&
        !memcmp(&tx.old,&identity,sizeof(identity))?"repairable":"unsafe";
}

static const char *install(enum operation op) {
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
    error=rc?"invalid_payload":apply(op,&data);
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
        error=install(INSTALL);
    } else if (!strcmp(argv[1],"repair")) {
        state="repaired";
        error=install(REPAIR);
    } else if (!strcmp(argv[1],"check")) {
        state="verified";
        error=check();
    } else if (!strcmp(argv[1],"remove")) {
        state="absent";
        error=apply(REMOVE,NULL);
    } else error="usage";
    if (error) {
        printf("{\"ok\":false,\"error\":\"%s\"}\n",error);
        return !strcmp(error,"usage")?2:!strcmp(error,"absent")?3:
            !strcmp(error,"busy")?4:!strcmp(error,"repairable")?5:1;
    }
    printf("{\"ok\":true,\"state\":\"%s\"}\n",state);
    return 0;
}
