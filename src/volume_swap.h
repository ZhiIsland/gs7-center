/* Explicit Linux/ARM64 swap operations only. Never reformat an existing file,
 * follow a user path, remove a partial write, or retry failed system calls. */
#include <sys/swap.h>
/* Linux UAPI, absent from the 58624 musl headers. */
#ifndef SEEK_DATA
#define SEEK_DATA 3
#define SEEK_HOLE 4
#endif
#define SWAP_RESERVE (64ULL*1024*1024)
#define SWAP_FILE "swap-v1"
enum { ACTIVE=7, LOW_MEMORY=8, SWAP_FAILURE=9, PAGE_BYTES=4096 };

/* 5.4 swap_header v1, native little endian. A dedicated fixed label and
 * marker distinguish this format from generic swap files. No arbitrary path. */
static void swap_header(unsigned char *page,const struct request *r) {
    uint32_t words[]={1,(uint32_t)(r->swap_bytes/PAGE_BYTES-1),0};
    memset(page,0,PAGE_BYTES);
    memcpy(page+1024,words,sizeof(words));
    memcpy(page+1052,"GS7-USB-v1",10);
    memcpy(page+1068,r->marker,strlen(r->marker));
    memcpy(page+PAGE_BYTES-10,"SWAPSPACE2",10);
}

/* Count active entries without disclosing their paths. Fail closed on
 * malformed procfs, including truncated lines or duplicate matches. */
static int active_swaps(const struct request *r,int *mine) {
    char expected[256],line[8192];
    snprintf(expected,sizeof(expected),"%s/gs7-plugins/gs7-swap/" SWAP_FILE,r->mount);
    FILE *f=fopen("/proc/swaps","re");
    int count=0;
    *mine=0;
    if (!f) return -1;
    if (!fgets(line,sizeof(line),f) || strncmp(line,"Filename",8) || !strchr(line,'\n')) count=-1;
    while (count>=0 && fgets(line,sizeof(line),f)) {
        char *cursor,*path=strtok_r(line," \t",&cursor),*type=strtok_r(NULL," \t",&cursor);
        if (!path || !type || !strchr(cursor,'\n')) { count=-1; break; }
        if (!strcmp(path,expected)) {
            if (*mine || strcmp(type,"file")) { count=-1; break; }
            *mine=1;
        }
        count++;
    }
    if (ferror(f)) count=-1;
    fclose(f);
    return count;
}

static int allocated(int fd,const struct request *r,ino_t ino) {
    struct stat st;
    return !fstat(fd,&st) && S_ISREG(st.st_mode) && st.st_uid==0 && st.st_nlink==1 &&
        (st.st_mode&07777)==0600 && st.st_ino==ino && st.st_size==(off_t)r->swap_bytes &&
        st.st_blocks>=(blkcnt_t)(r->swap_bytes/512) &&
        lseek(fd,0,SEEK_DATA)==0 && lseek(fd,0,SEEK_HOLE)==st.st_size;
}

/* Final directory, marker, file identity and reserve checks. */
static int swap_bound(const struct request *r,const struct sample *a,int fd,ino_t ino) {
    struct sample b;
    struct statvfs fs;
    struct stat entry;
    int check_space=r->action==SWAP_ON || r->action==SWAP_PREPARE;
    if (check_space && (fstatvfs(fd,&fs) || !fs.f_frsize ||
        fs.f_bavail<(SWAP_RESERVE+fs.f_frsize-1)/fs.f_frsize)) return 0;
    return allocated(fd,r,ino) && same_mount(fd,a->mount_id) &&
        sample_volume(r,&b,0) && same_tree(a,&b) &&
        !fstatat(a->held[3],SWAP_FILE,&entry,AT_SYMLINK_NOFOLLOW) &&
        entry.st_ino==ino && S_ISREG(entry.st_mode) && entry.st_nlink==1;
}

static int prepare_swap(const struct request *r,const struct sample *a,const unsigned char *page) {
    int dir=a->held[3];
    int fd=openat(dir,SWAP_FILE,O_RDWR|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
    if (fd<0) return DENIED;
    struct stat st;
    unsigned char block[65536]={0};
    if (fstat(fd,&st) || !same_mount(fd,a->mount_id)) return UNCERTAIN;
    for (uint64_t at=0;at<r->swap_bytes;at+=sizeof(block))
        if (write(fd,block,sizeof(block))!=(ssize_t)sizeof(block)) return UNCERTAIN;
    /* Header last. A partial file is never treated as a completed swap file. */
    if (fsync(fd) || !swap_bound(r,a,fd,st.st_ino) ||
        pwrite(fd,page,PAGE_BYTES,0)!=PAGE_BYTES || fsync(fd) || fsync(dir) ||
        !swap_bound(r,a,fd,st.st_ino) || close(fd)) return UNCERTAIN;
    return ELIGIBLE;
}

static int handle_swap(const struct request *r,const struct sample *a) {
    int dir=a->held[3],mine=0,count=active_swaps(r,&mine);
    unsigned char page[PAGE_BYTES],actual[PAGE_BYTES];
    if (count<0 || sysconf(_SC_PAGESIZE)!=PAGE_BYTES) return UNAVAILABLE;
    if (r->action==SWAP_REMOVE && count) return ACTIVE;
    if (r->action!=SWAP_OFF && mine) return ACTIVE;
    swap_header(page,r);
    if (r->action==SWAP_PREPARE) return prepare_swap(r,a,page);
    int pin=openat(dir,SWAP_FILE,O_PATH|O_NOFOLLOW|O_CLOEXEC);
    ino_t ino;
    if (!inspect_fd(pin,r,a->mount_id,1,&ino)) return DENIED;
    char path[64];
    snprintf(path,sizeof(path),"/proc/self/fd/%d",pin);
    int fd=open(path,O_RDONLY|O_NOATIME|O_CLOEXEC|O_NONBLOCK);
    if (fd<0 || pread(fd,actual,sizeof(actual),0)!=PAGE_BYTES ||
        memcmp(page,actual,PAGE_BYTES) || !swap_bound(r,a,fd,ino)) return DENIED;
    if (r->action==SWAP_REMOVE) {
        if (active_swaps(r,&mine)!=0) return ACTIVE;
        if (unlinkat(dir,SWAP_FILE,0)) return DENIED;
        return fsync(dir)?UNCERTAIN:ELIGIBLE;
    }
    if (r->action==SWAP_OFF) {
        if (!mine) return DENIED;
        long long available=gs_volume_memory(NULL,NULL);
        if (available<=(long long)((r->swap_bytes+SWAP_RESERVE)/1024)) return LOW_MEMORY;
        if (swapoff(path)) return SWAP_FAILURE;
    } else if (swapon(path,0)) return SWAP_FAILURE;
    if (active_swaps(r,&mine)<0 || mine!=(r->action==SWAP_ON)) return UNCERTAIN;
    return ELIGIBLE;
}
