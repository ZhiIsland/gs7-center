/* Linux-only P6 probe. GS_VOLUME_CLI adds explicit manual operations.
 * No automatic registration, fallback or boot hooks. Only explicit commands
 * list mounted disks or register an empty, preformatted USB volume.
 * Inputs are an explicit trusted registration and a capacity budget in bytes.
 * A volume marker distinguishes mistakes; it is not authentication. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/sysmacros.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

enum { ELIGIBLE=0, DENIED=1, INVALID=2, UNAVAILABLE=3, TIMEOUT=124 };
enum action { CHECK, PREPARE, REMOVE_EMPTY, DEVICES, CANDIDATES, REGISTER, SWAP_PREPARE, SWAP_ON, SWAP_OFF, SWAP_REMOVE, SWAP_INFO, DDNS_EXPORT, DDNS_CHECK, DDNS_START, DDNS_RESTORE, DDNS_REMOVE, DDNS_INSTALL, DDNS_IMPORT,
              DIAG_EXPORT, DIAG_CHECK, DIAG_RESTORE, DIAG_REMOVE, DIAG_RUN };
struct request {
    const char *mount, *device, *marker, *plugin;
    uint64_t budget, swap_bytes;
    enum action action;
#ifdef GS_VOLUME_CLI
    char *devices;
    unsigned int requested_mount;
    struct swap_snapshot *swap_info;
    unsigned long *diag_values;
#endif
};
struct sample {
    unsigned int mount_id;
    ino_t root, marker, plugins, plugin;
    int held[4];
    char marker_text[65];
    uint64_t free_kib;
};

static int component(const char *s) {
    const char *letters="0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
    size_t n=strlen(s);
    return n && n<=64 && strchr(letters,*s) &&
        strspn(s,"0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_")==n;
}

static int path_ok(const char *path) {
    char copy[PATH_MAX], *cursor=copy, *part;
    if (*path!='/' || strlen(path)>=sizeof(copy)) return 0;
    strcpy(copy,path+1);
    while ((part=strsep(&cursor,"/"))!=NULL)
        if (!component(part)) return 0;
    return 1;
}

static int decimal(const char *s, uint64_t *out) {
    if (!*s || strlen(s)>20 || strspn(s,"0123456789")!=strlen(s)) return 0;
    errno=0;
    *out=strtoull(s,NULL,10);
    return errno==0;
}

static int device_ok(const char *device) {
    char copy[22], *sep;
    uint64_t value;
    if (strlen(device)>=sizeof(copy)) return 0;
    strcpy(copy,device);
    sep=strchr(copy,':');
    if (!sep) return 0;
    *sep++=0;
    return decimal(copy,&value) && value<=UINT_MAX &&
           decimal(sep,&value) && value<=UINT_MAX;
}

#ifdef GS_VOLUME_CLI
/* Major:minor alone can be reused. Require actual USB block ancestry too. */
static int usb_device(const char *device) {
    char path[64], target[PATH_MAX];
    snprintf(path,sizeof(path),"/sys/dev/block/%s",device);
    ssize_t n=readlink(path,target,sizeof(target)-1);
    if (n<=0 || (size_t)n>=sizeof(target)-1) return 0;
    target[n]=0;
    const char *p=target;
    while ((p=strstr(p,"/usb"))) {
        p+=4;
        size_t digits=strspn(p,"0123456789");
        if (digits && p[digits]=='/' && strstr(p+digits,"/block/sd")) return 1;
    }
    return 0;
}
#endif

static int has_rw(const char *options) {
    return !strncmp(options,"rw,",3) || !strcmp(options,"rw");
}

/* A new mount can cover a previously checked directory without changing
 * the original volume's mount ID. Ignore unrelated sibling plugins. */
static int covers_target(const char *path, const struct request *r) {
    size_t len=strlen(r->mount);
    if (strncmp(path,r->mount,len) || path[len]!='/') return 0;
    if (r->action==CANDIDATES || r->action==REGISTER) return 1;
    path+=len+1;
    if (!strcmp(path,".gs7-volume-id") || !strcmp(path,"gs7-plugins")) return 1;
    if (strncmp(path,"gs7-plugins/",12)) return 0;
    if (r->action==DEVICES) return 1; /* Disallow any overlaid plugin subtree. */
    path+=12;
    len=strlen(r->plugin);
    return !strncmp(path,r->plugin,len) && (!path[len] || path[len]=='/');
}

/* Accept only one exact filesystem root at the registered name. The input
 * alphabet excludes characters escaped in mountinfo, including whitespace. */
static unsigned int mount_id(const struct request *r) {
    FILE *f=fopen("/proc/self/mountinfo","re");
    char line[16384];
    unsigned int found=0;
    if (!f) return 0;
    while (fgets(line,sizeof(line),f)) {
        char *cursor=NULL, *id, *dev, *root, *path, *options, *field;
        uint64_t parsed;
        if (!strchr(line,'\n')) goto bad;
        id=strtok_r(line," ",&cursor);
        if (!id || !strtok_r(NULL," ",&cursor)) goto bad;
        dev=strtok_r(NULL," ",&cursor);
        root=strtok_r(NULL," ",&cursor);
        path=strtok_r(NULL," ",&cursor);
        options=strtok_r(NULL," ",&cursor);
        if (!dev || !root || !path || !options) goto bad;
        if (covers_target(path,r)) goto bad;
        if (strcmp(path,r->mount)) {
            if ((r->action==CANDIDATES || r->action==REGISTER || r->action==SWAP_INFO) &&
                !strcmp(dev,r->device))
                goto bad; /* Do not register an alias of another mount. */
            continue;
        }
        if (found || strcmp(dev,r->device) || strcmp(root,"/") || !has_rw(options) ||
            !decimal(id,&parsed) || !parsed || parsed>UINT_MAX) goto bad;
        do { field=strtok_r(NULL," ",&cursor); } while (field && strcmp(field,"-"));
        field=strtok_r(NULL," ",&cursor);
#ifdef GS_VOLUME_CLI
        if (!field || strcmp(field,"ext4") || !usb_device(r->device)) goto bad;
#else
        if (!field || (strcmp(field,"ext4") && strcmp(field,"tmpfs"))) goto bad;
#endif
        if (!strtok_r(NULL," ",&cursor)) goto bad;
        field=strtok_r(NULL," \n",&cursor);
        if (!field || !has_rw(field)) goto bad;
        found=(unsigned int)parsed;
    }
    if (ferror(f)) found=0;
    fclose(f);
    return found;
bad:
    fclose(f);
    return 0;
}

static unsigned int fd_mount_id(int fd) {
    char path[64], line[256];
    unsigned int found=0;
    snprintf(path,sizeof(path),"/proc/self/fdinfo/%d",fd);
    FILE *f=fopen(path,"re");
    if (!f) return 0;
    while (fgets(line,sizeof(line),f)) {
        char *end=strchr(line,'\n'), *field;
        uint64_t value;
        if (!end) { found=0; break; }
        if (strncmp(line,"mnt_id:",7)) continue;
        *end=0;
        field=line+7;
        field+=strspn(field," \t");
        if (found || !decimal(field,&value) || !value || value>UINT_MAX) { found=0; break; }
        found=(unsigned int)value;
    }
    if (ferror(f)) found=0;
    fclose(f);
    return found;
}

static int same_mount(int fd, unsigned int id) {
    return id && fd_mount_id(fd)==id;
}

#define DIRECTORY (O_RDONLY|O_DIRECTORY|O_NONBLOCK|O_NOFOLLOW|O_CLOEXEC)
static int open_root(const char *path) {
    char copy[PATH_MAX], *cursor=copy, *part;
    int fd=open("/",DIRECTORY);
    strcpy(copy,path+1);
    while (fd>=0 && (part=strsep(&cursor,"/"))!=NULL) {
        int next=openat(fd,part,DIRECTORY);
        close(fd);
        fd=next;
    }
    return fd;
}

static int inspect_fd(int fd, const struct request *r, unsigned int id,
                      int regular, ino_t *inode) {
    struct stat st;
    char device[48];
    if (fd<0 || fstat(fd,&st) || st.st_uid!=geteuid() || !same_mount(fd,id)) return 0;
    snprintf(device,sizeof(device),"%u:%u",major(st.st_dev),minor(st.st_dev));
    if (strcmp(device,r->device)) return 0;
    *inode=st.st_ino;
    mode_t mode=st.st_mode&07777;
    if (regular)
        return S_ISREG(st.st_mode) && st.st_nlink==1 && (mode==0400 || mode==0600);
    return S_ISDIR(st.st_mode) && mode==0700 &&
        !faccessat(fd,".",R_OK|W_OK|X_OK,AT_EACCESS);
}

static int sample_volume(const struct request *r, struct sample *s, int check_space) {
    int root=-1, marker=-1, content=-1, plugins=-1, plugin=-1, ok=0;
    struct statvfs space;
    char value[66], descriptor[64], extra;
    unsigned int id=mount_id(r);
    if (!id) goto done;
    s->mount_id=id;
    root=open_root(r->mount);
    if (!inspect_fd(root,r,id,0,&s->root)) goto done;
    /* Check type before any data open, then read the same pinned inode. */
    marker=openat(root,".gs7-volume-id",O_PATH|O_NOFOLLOW|O_CLOEXEC);
    if (!inspect_fd(marker,r,id,1,&s->marker)) goto done;
    snprintf(descriptor,sizeof(descriptor),"/proc/self/fd/%d",marker);
    content=open(descriptor,O_RDONLY|O_NONBLOCK|O_CLOEXEC|O_NOATIME);
    if (content<0) goto done;
    ssize_t length=read(content,value,sizeof(value));
    if (length<17 || length>65 || value[length-1]!='\n' || memchr(value,0,length) ||
        read(content,&extra,1)!=0) goto done;
    value[length-1]=0;
    if (!component(value) || (r->action!=DEVICES && strcmp(value,r->marker))) goto done;
    memcpy(s->marker_text,value,length);
    plugins=openat(root,"gs7-plugins",DIRECTORY);
    s->plugins=s->plugin=0;
    if (plugins>=0) {
        if (!inspect_fd(plugins,r,id,0,&s->plugins)) goto done;
        if (r->action!=DEVICES) {
            plugin=openat(plugins,r->plugin,DIRECTORY);
            if (plugin>=0) {
                if (!inspect_fd(plugin,r,id,0,&s->plugin)) goto done;
            } else if (errno!=ENOENT || r->action==CHECK) goto done;
        }
    } else if (errno!=ENOENT || r->action==CHECK) goto done;
    if (check_space) {
        if (fstatvfs(plugin>=0?plugin:root,&space) || (space.f_flag&ST_RDONLY) || !space.f_frsize ||
            space.f_bavail>space.f_blocks) goto done;
        uint64_t blocks=r->budget/space.f_frsize + (r->budget%space.f_frsize!=0);
        if (space.f_bavail<blocks) goto done;
        if (r->action==DEVICES) {
            if (!space.f_blocks || space.f_bavail>UINT64_MAX/space.f_frsize) goto done;
            s->free_kib=(uint64_t)space.f_bavail*space.f_frsize/1024;
            if (s->free_kib>9007199254740991ULL) goto done;
        }
    }
    ok=mount_id(r)==id;
done:
    if (content>=0) close(content);
    /* Pin inodes and mount objects across samples to prevent ID reuse. */
    s->held[0]=root;
    s->held[1]=marker;
    s->held[2]=plugins;
    s->held[3]=plugin;
    return ok;
}

#ifdef GS_VOLUME_CLI
#include "volume_cli.h"
#else
static int inspect(const struct request *r) {
    struct sample samples[3], *a=&samples[0];
    int n=0, ok=1;
    /* Resolve once more after the second potentially slow capacity call.
     * A stale fd can still be readable after its path has disappeared. */
    while (n<3 && ok) {
        struct sample *b=&samples[n];
        ok=sample_volume(r,b,n<2) && a->mount_id==b->mount_id &&
           a->root==b->root && a->marker==b->marker &&
           a->plugins==b->plugins && a->plugin==b->plugin;
        n++;
    }
    for (int i=0;i<n;i++)
        for (int j=0;j<4;j++)
            if (samples[i].held[j]>=0) close(samples[i].held[j]);
    return ok;
}

#endif

static long long now_ms(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC,&ts)) return -1;
    return (long long)ts.tv_sec*1000 + ts.tv_nsec/1000000;
}

/* The parent never opens the registered path. If a kernel I/O wait cannot
 * be interrupted, do not block the caller on a synchronous waitpid. */
static int isolated(const struct request *r) {
    int status;
    long long now, start=now_ms();
    if (start<0) return UNAVAILABLE;
    pid_t pid=fork();
    if (pid<0) return UNAVAILABLE;
    if (!pid) {
#ifdef GS_VOLUME_CLI
        int nullfd=open("/dev/null",O_RDWR);
        if(nullfd<0)_exit(UNAVAILABLE);
        /* Only an explicit offline import can consume the caller's bytes. */
        for(int i=r->action==DDNS_IMPORT?1:0;i<3;i++)
            if(dup2(nullfd,i)<0)_exit(UNAVAILABLE);
        if(nullfd>2)close(nullfd);
        if (r->action==DEVICES || r->action==CANDIDATES) _exit(list_devices(r->devices,r->action));
        _exit(manage(r));
#else
        _exit(inspect(r)?ELIGIBLE:DENIED);
#endif
    }
    int limit=(r->action==DEVICES || r->action==CANDIDATES || r->action==REGISTER ||
               r->action==SWAP_INFO) ? 3000 : r->action==DDNS_INSTALL ? 90000 :
               r->action>=SWAP_PREPARE ? 30000 : 1000;
    while ((now=now_ms())>=0 && now-start<limit) {
        pid_t result=waitpid(pid,&status,WNOHANG);
        if (result==pid)
            return WIFEXITED(status)?WEXITSTATUS(status):UNAVAILABLE;
        if (result<0 && errno!=EINTR) return UNAVAILABLE;
        usleep(5000);
    }
    kill(pid,SIGKILL);
    while ((now=now_ms())>=0 && now-start<limit+100) {
        pid_t result=waitpid(pid,NULL,WNOHANG);
        if (result==pid || (result<0 && errno!=EINTR)) break;
        usleep(2000);
    }
    return TIMEOUT;
}

#ifndef GS_VOLUME_CLI
int main(int argc, char **argv) {
    uint64_t required, reserve;
    if (argc!=7 || !path_ok(argv[1]) || !device_ok(argv[2]) ||
        !component(argv[3]) || strlen(argv[3])<16 ||
        !component(argv[4]) || !decimal(argv[5],&required) || !required ||
        !decimal(argv[6],&reserve) || reserve>UINT64_MAX-required) {
        fputs("usage: volume_probe MOUNT MAJOR:MINOR MARKER PLUGIN REQUIRED_BYTES RESERVE_BYTES\n",stderr);
        return INVALID;
    }
    struct request r={argv[1],argv[2],argv[3],argv[4],required+reserve,0,CHECK};
    return isolated(&r);
}
#endif
