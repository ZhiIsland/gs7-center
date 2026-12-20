/* Manual Linux CLI only. Operations run in a short-lived, isolated worker.
 * A success is a snapshot, never permission to reuse a pathname later. */
#include <sys/file.h>
#include <sys/vfs.h>

enum { BUSY=4, NOT_EMPTY=5, UNCERTAIN=6, DOWNLOAD_FAILED=10 };
static int isolated(const struct request *r);

#include "volume_stats.h"

static int volume_status(void) {
    struct statfs fs;
    long long free_kib=-1;
    int fd=open("/jffs",DIRECTORY);
    if (fd>=0) {
        if (!fstatfs(fd,&fs) && (unsigned long)fs.f_type==0x24051905UL)
            free_kib=(long long)fs.f_bavail*fs.f_bsize/1024;
        close(fd);
    }
    gs_volume_stats(stdout,free_kib);
    return 0;
}

static int same_tree(const struct sample *a,const struct sample *b) {
    return a->mount_id==b->mount_id && a->root==b->root &&
        a->marker==b->marker && a->plugins==b->plugins && a->plugin==b->plugin;
}

#include "volume_devices.h"
#include "volume_swap.h"
#include "volume_ddns.h"
#include "volume_diag.h"

/* The worker exits immediately after this function, releasing all pinned fds.
 * Never walk a path after a slow operation without rechecking the binding. */
static int manage(const struct request *r) {
    if (r->action==REGISTER) return register_volume(r);
    struct sample a,b,c;
    if (!sample_volume(r,&a,1)) return DENIED;
    int lock=r->action==CHECK || r->action==SWAP_INFO ? LOCK_SH : LOCK_EX;
    if (flock(a.held[0],lock|LOCK_NB)) return BUSY;
    if (!sample_volume(r,&b,1) || !same_tree(&a,&b) ||
        !sample_volume(r,&c,0) || !same_tree(&a,&c)) return DENIED;
    if (r->action>=DIAG_EXPORT) return a.held[3]<0?DENIED:handle_diag(r,&a);
    if (r->action>=DDNS_EXPORT) return a.held[3]<0?DENIED:handle_ddns(r,&a);
    if (r->action==CHECK) return ELIGIBLE;
    if (r->action==SWAP_INFO) return inspect_swap(r,&a);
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
    const char *why=rc==DOWNLOAD_FAILED?"download":rc==ACTIVE?"active":rc==LOW_MEMORY?"low_memory":rc==SWAP_FAILURE?"swap_failed":
        rc==INVALID?"usage":rc==BUSY?"busy":rc==NOT_EMPTY?"not_empty":
        rc==TIMEOUT?"timeout":rc==UNCERTAIN?"uncertain":rc==DENIED?"denied":"unavailable";
    printf("{\"ok\":false,\"error\":\"%s\"}\n",why);
    return rc;
}

int main(int argc,char **argv) {
    if (getuid()!=0 || geteuid()!=0) return failure(DENIED);
    if (argc==2 && !strcmp(argv[1],"status")) return volume_status();
    if (argc==2 && (!strcmp(argv[1],"devices") || !strcmp(argv[1],"candidates"))) {
        int rc=devices_command(!strcmp(argv[1],"devices")?DEVICES:CANDIDATES);
        return rc?failure(rc):0;
    }
    struct request r={0};
    if (argc==5 && !strcmp(argv[1],"swap-info")) r.action=SWAP_INFO;
    else if (argc==5 && !strcmp(argv[1],"register")) {
        uint64_t id;
        if (argv[4][0]=='0' || !decimal(argv[4],&id) || id>UINT_MAX) return failure(INVALID);
        r.action=REGISTER;
        r.requested_mount=(unsigned int)id;
    } else if (argc==6 && !strcmp(argv[1],"remove-empty")) r.action=REMOVE_EMPTY;
    else if (argc==8 && (!strcmp(argv[1],"check") || !strcmp(argv[1],"prepare"))) {
        uint64_t bytes,reserve;
        r.action=!strcmp(argv[1],"check")?CHECK:PREPARE;
        if (!decimal(argv[6],&bytes) || !bytes || !decimal(argv[7],&reserve) ||
            reserve>UINT64_MAX-bytes) return failure(INVALID);
        r.budget=bytes+reserve;
    } else if (argc==6 && !strncmp(argv[1],"diag-",5)) {
        if (strcmp(argv[5],"memcheck") && strcmp(argv[5],"uptime")) return failure(INVALID);
        if (!strcmp(argv[1],"diag-run")) r.action=DIAG_RUN;
        else if (!strcmp(argv[1],"diag-export")) r.action=DIAG_EXPORT;
        else if (!strcmp(argv[1],"diag-check")) r.action=DIAG_CHECK;
        else if (!strcmp(argv[1],"diag-restore")) r.action=DIAG_RESTORE;
        else if (!strcmp(argv[1],"diag-remove")) r.action=DIAG_REMOVE;
        else return failure(INVALID);
        if (r.action==DIAG_EXPORT) r.budget=GS_BYTES11+SWAP_RESERVE;
    } else if (argc==6 && !strncmp(argv[1],"ddns-",5)) {
        if (strcmp(argv[5],"ddns-go")) return failure(INVALID);
        if (!strcmp(argv[1],"ddns-install")) r.action=DDNS_INSTALL;
        else if (!strcmp(argv[1],"ddns-import")) r.action=DDNS_IMPORT;
        else if (!strcmp(argv[1],"ddns-export")) r.action=DDNS_EXPORT;
        else if (!strcmp(argv[1],"ddns-check")) r.action=DDNS_CHECK;
        else if (!strcmp(argv[1],"ddns-start")) r.action=DDNS_START;
        else if (!strcmp(argv[1],"ddns-restore")) r.action=DDNS_RESTORE;
        else if (!strcmp(argv[1],"ddns-remove")) r.action=DDNS_REMOVE;
        else return failure(INVALID);
        if (r.action==DDNS_EXPORT || r.action==DDNS_INSTALL || r.action==DDNS_IMPORT)
            r.budget=GS_DDNS_BYTES+SWAP_RESERVE;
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
    char mount[sizeof("/tmp/mnt/")+64];
    r.mount=argv[2]; r.device=argv[3];
    if (r.action==DDNS_IMPORT && component(argv[2])) {
        snprintf(mount,sizeof(mount),"/tmp/mnt/%s",argv[2]);
        r.mount=mount;
    }
    if (strncmp(r.mount,"/tmp/mnt/",9) || !component(r.mount+9) || !path_ok(r.mount) ||
        !device_ok(r.device)) return failure(INVALID);
    if (r.action!=REGISTER) {
        r.marker=argv[4];
        r.plugin=r.action>=SWAP_PREPARE && r.action<=SWAP_INFO?"gs7-swap":argv[5];
        if (!component(r.marker) || strlen(r.marker)<16 || !component(r.plugin) ||
            (r.action<SWAP_PREPARE && !strcmp(r.plugin,"gs7-swap"))) return failure(INVALID);
    }
    if (r.action==DIAG_RUN) {
        int rc=diag_run_command(&r);
        return rc?failure(rc):0;
    }
    if (r.action==SWAP_INFO) {
        int rc=swap_info_command(&r);
        return rc?failure(rc):0;
    }
    int rc=isolated(&r);
    if (rc) return failure(rc);
    const char *state=(r.action==DDNS_CHECK || r.action==DIAG_CHECK)?"verified":r.action==DDNS_START?"running_usb":
        (r.action==DDNS_RESTORE || r.action==DIAG_RESTORE)?"restored":
        (r.action==DDNS_REMOVE || r.action==DIAG_REMOVE)?"absent":r.action==SWAP_ON?"active":r.action==SWAP_OFF?"inactive":
        r.action==REMOVE_EMPTY || r.action==SWAP_REMOVE?"absent":"ready";
    printf("{\"ok\":true,\"state\":\"%s\"}\n",state);
    return 0;
}
