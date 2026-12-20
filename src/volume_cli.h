/* Manual Linux CLI only. Operations run in a short-lived, isolated worker.
 * A success is a snapshot, never permission to reuse a pathname later. */
#include <sys/file.h>
#include <sys/vfs.h>

enum { BUSY=4, NOT_EMPTY=5, UNCERTAIN=6 };
static int isolated(const struct request *r);

static long long memory_kib(const char *field) {
    FILE *f=fopen("/proc/meminfo","re");
    char line[256],key[64];
    long long result=-1,n;
    if (!f) return -1;
    while (fgets(line,sizeof(line),f))
        if (sscanf(line,"%63s %lld kB",key,&n)==2 && !strcmp(key,field)) {
            result=n; break;
        }
    fclose(f);
    return result;
}

static int volume_status(void) {
    char line[256],name[64];
    int ext4=-1,swaps=-1;
    FILE *f=fopen("/proc/filesystems","re");
    if (f) {
        ext4=0;
        while (fgets(line,sizeof(line),f))
            if (sscanf(line,"%63s",name)==1 && !strcmp(name,"ext4")) ext4=1;
        if (ferror(f)) ext4=-1;
        fclose(f);
    }
    f=fopen("/proc/swaps","re");
    if (f) {
        if (fgets(line,sizeof(line),f) && !strncmp(line,"Filename",8)) swaps=0;
        while (swaps>=0 && fgets(line,sizeof(line),f)) {
            if (!strchr(line,'\n')) { swaps=-1; break; }
            swaps++;
        }
        if (ferror(f)) swaps=-1;
        fclose(f);
    }
    struct statfs fs;
    long long free_kib=-1;
    int fd=open("/jffs",DIRECTORY);
    if (fd>=0) {
        if (!fstatfs(fd,&fs) && (unsigned long)fs.f_type==0x24051905UL)
            free_kib=(long long)fs.f_bavail*fs.f_bsize/1024;
        close(fd);
    }
    printf("{\"ok\":true,\"ext4Registered\":%d,\"jffsFreeKiB\":%lld,"
           "\"memAvailableKiB\":%lld,\"swapTotalKiB\":%lld,"
           "\"swapFreeKiB\":%lld,\"activeSwaps\":%d}\n",ext4,free_kib,
           memory_kib("MemAvailable:"),memory_kib("SwapTotal:"),memory_kib("SwapFree:"),swaps);
    return 0;
}

static int same_tree(const struct sample *a,const struct sample *b) {
    return a->mount_id==b->mount_id && a->root==b->root &&
        a->marker==b->marker && a->plugins==b->plugins && a->plugin==b->plugin;
}

#include "volume_swap.h"

/* The worker exits immediately after this function, releasing all pinned fds.
 * Never walk a path after a slow operation without rechecking the binding. */
static int manage(const struct request *r) {
    struct sample a,b,c;
    if (!sample_volume(r,&a,1)) return DENIED;
    if (flock(a.held[0],(r->action==CHECK?LOCK_SH:LOCK_EX)|LOCK_NB)) return BUSY;
    if (!sample_volume(r,&b,1) || !same_tree(&a,&b) ||
        !sample_volume(r,&c,0) || !same_tree(&a,&c)) return DENIED;
    if (r->action==CHECK) return ELIGIBLE;
    if (r->action==REMOVE_EMPTY) {
        if (a.held[3]<0) return ELIGIBLE;
        if (unlinkat(a.held[2],r->plugin,AT_REMOVEDIR))
            return errno==ENOTEMPTY || errno==EEXIST ? NOT_EMPTY : DENIED;
        a.plugin=0;
        return fsync(a.held[2]) || !sample_volume(r,&b,0) || !same_tree(&a,&b)
               ? UNCERTAIN : ELIGIBLE;
    }
    if (r->action>SWAP_PREPARE && a.held[3]<0) return DENIED;
    /* Create at most two private directories, never a mountpoint or marker.
     * On uncertainty preserve any completed directory for a later retry. */
    umask(077);
    for (int i=2;i<=3;i++) {
        if (a.held[i]>=0) continue;
        int parent=a.held[i==2?0:2];
        const char *name=i==2?"gs7-plugins":r->plugin;
        if (mkdirat(parent,name,0700)) return DENIED;
        a.held[i]=openat(parent,name,DIRECTORY);
        if (!inspect_fd(a.held[i],r,a.mount_id,0,i==2?&a.plugins:&a.plugin) ||
            fsync(parent) || !sample_volume(r,&b,1) || !same_tree(&a,&b) ||
            !sample_volume(r,&c,0) || !same_tree(&a,&c)) return UNCERTAIN;
    }
    return r->action>=SWAP_PREPARE ? handle_swap(r,&a) : ELIGIBLE;
}

static int failure(int rc) {
    const char *why=rc==ACTIVE?"active":rc==LOW_MEMORY?"low_memory":rc==SWAP_FAILURE?"swap_failed":
        rc==INVALID?"usage":rc==BUSY?"busy":rc==NOT_EMPTY?"not_empty":
        rc==TIMEOUT?"timeout":rc==UNCERTAIN?"uncertain":rc==DENIED?"denied":"unavailable";
    printf("{\"ok\":false,\"error\":\"%s\"}\n",why);
    return rc;
}

int main(int argc,char **argv) {
    if (getuid()!=0 || geteuid()!=0) return failure(DENIED);
    if (argc==2 && !strcmp(argv[1],"status")) return volume_status();
    struct request r={0};
    if (argc==6 && !strcmp(argv[1],"remove-empty")) r.action=REMOVE_EMPTY;
    else if (argc==8 && (!strcmp(argv[1],"check") || !strcmp(argv[1],"prepare"))) {
        uint64_t bytes,reserve;
        r.action=!strcmp(argv[1],"check")?CHECK:PREPARE;
        if (!decimal(argv[6],&bytes) || !bytes || !decimal(argv[7],&reserve) ||
            reserve>UINT64_MAX-bytes) return failure(INVALID);
        r.budget=bytes+reserve;
    } else if (argc==6) {
        uint64_t mib;
        if (!strcmp(argv[1],"swap-prepare")) r.action=SWAP_PREPARE;
        else if (!strcmp(argv[1],"swap-on")) r.action=SWAP_ON;
        else if (!strcmp(argv[1],"swap-off")) r.action=SWAP_OFF;
        else if (!strcmp(argv[1],"swap-remove")) r.action=SWAP_REMOVE;
        else return failure(INVALID);
        if (!decimal(argv[5],&mib) || (mib!=16 && mib!=32 && mib!=64 && mib!=128))
            return failure(INVALID);
        r.swap_bytes=mib*1024*1024;
        if (r.action==SWAP_PREPARE) r.budget=r.swap_bytes+SWAP_RESERVE;
    } else return failure(INVALID);
    r.mount=argv[2]; r.device=argv[3]; r.marker=argv[4];
    r.plugin=r.action>=SWAP_PREPARE?"gs7-swap":argv[5];
    if (strncmp(r.mount,"/tmp/mnt/",9) || !component(r.mount+9) || !path_ok(r.mount) ||
        !device_ok(r.device) || !component(r.marker) || strlen(r.marker)<16 ||
        !component(r.plugin) || (r.action<SWAP_PREPARE && !strcmp(r.plugin,"gs7-swap"))) return failure(INVALID);
    int rc=isolated(&r);
    if (rc) return failure(rc);
    const char *state=r.action==SWAP_ON?"active":r.action==SWAP_OFF?"inactive":
        r.action==REMOVE_EMPTY || r.action==SWAP_REMOVE?"absent":"ready";
    printf("{\"ok\":true,\"state\":\"%s\"}\n",state);
    return 0;
}
