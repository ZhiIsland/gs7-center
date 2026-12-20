/* Linux-only, read-only P6 experiment. No mount discovery, registration,
 * writes, automatic fallback, or persistent permission to use the path.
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
struct request {
    const char *mount, *device, *marker, *plugin;
    uint64_t budget;
};
struct sample {
    unsigned int mount_id;
    ino_t root, marker, plugins, plugin;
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

static int has_rw(const char *options) {
    return !strncmp(options,"rw,",3) || !strcmp(options,"rw");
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
        if (strcmp(path,r->mount)) continue;
        if (found || strcmp(dev,r->device) || strcmp(root,"/") || !has_rw(options) ||
            !decimal(id,&parsed) || !parsed || parsed>UINT_MAX) goto bad;
        do { field=strtok_r(NULL," ",&cursor); } while (field && strcmp(field,"-"));
        field=strtok_r(NULL," ",&cursor);
        if (!field || (strcmp(field,"ext4") && strcmp(field,"tmpfs"))) goto bad;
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

static int same_mount(int fd, unsigned int id) {
    char path[64], line[256];
    unsigned int value=0;
    snprintf(path,sizeof(path),"/proc/self/fdinfo/%d",fd);
    FILE *f=fopen(path,"re");
    if (!f) return 0;
    while (fgets(line,sizeof(line),f))
        if (sscanf(line,"mnt_id: %u",&value)==1) break;
    fclose(f);
    return value==id;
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

static int sample_volume(const struct request *r, struct sample *s) {
    int root=-1, marker=-1, content=-1, plugins=-1, plugin=-1, ok=0;
    struct statvfs space;
    char value[66], descriptor[64];
    size_t length=strlen(r->marker);
    unsigned int id=mount_id(r);
    if (!id) return 0;
    s->mount_id=id;
    root=open_root(r->mount);
    if (!inspect_fd(root,r,id,0,&s->root)) goto done;
    /* Check type before any data open, then read the same pinned inode. */
    marker=openat(root,".gs7-volume-id",O_PATH|O_NOFOLLOW|O_CLOEXEC);
    if (!inspect_fd(marker,r,id,1,&s->marker)) goto done;
    snprintf(descriptor,sizeof(descriptor),"/proc/self/fd/%d",marker);
    content=open(descriptor,O_RDONLY|O_NONBLOCK|O_CLOEXEC|O_NOATIME);
    if (content<0 || read(content,value,sizeof(value))!=(ssize_t)(length+1) ||
        memcmp(value,r->marker,length) || value[length]!='\n') goto done;
    plugins=openat(root,"gs7-plugins",DIRECTORY);
    if (!inspect_fd(plugins,r,id,0,&s->plugins)) goto done;
    plugin=openat(plugins,r->plugin,DIRECTORY);
    if (!inspect_fd(plugin,r,id,0,&s->plugin)) goto done;
    if (fstatvfs(plugin,&space) || (space.f_flag&ST_RDONLY) || !space.f_frsize ||
        space.f_bavail>space.f_blocks) goto done;
    uint64_t blocks=r->budget/space.f_frsize + (r->budget%space.f_frsize!=0);
    ok=space.f_bavail>=blocks && mount_id(r)==id;
done:
    if (plugin>=0) close(plugin);
    if (plugins>=0) close(plugins);
    if (content>=0) close(content);
    if (marker>=0) close(marker);
    if (root>=0) close(root);
    return ok;
}

static int inspect(const struct request *r) {
    struct sample a, b;
    return sample_volume(r,&a) && sample_volume(r,&b) && a.mount_id==b.mount_id &&
           a.root==b.root && a.marker==b.marker && a.plugins==b.plugins && a.plugin==b.plugin;
}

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
    if (!pid) _exit(inspect(r)?ELIGIBLE:DENIED);
    while ((now=now_ms())>=0 && now-start<1000) {
        pid_t result=waitpid(pid,&status,WNOHANG);
        if (result==pid)
            return WIFEXITED(status)?WEXITSTATUS(status):UNAVAILABLE;
        if (result<0 && errno!=EINTR) return UNAVAILABLE;
        usleep(5000);
    }
    kill(pid,SIGKILL);
    while ((now=now_ms())>=0 && now-start<1100) {
        pid_t result=waitpid(pid,NULL,WNOHANG);
        if (result==pid || (result<0 && errno!=EINTR)) break;
        usleep(2000);
    }
    return TIMEOUT;
}

int main(int argc, char **argv) {
    uint64_t required, reserve;
    if (argc!=7 || !path_ok(argv[1]) || !device_ok(argv[2]) ||
        !component(argv[3]) || strlen(argv[3])<16 ||
        !component(argv[4]) || !decimal(argv[5],&required) || !required ||
        !decimal(argv[6],&reserve) || reserve>UINT64_MAX-required) {
        fputs("usage: volume_probe MOUNT MAJOR:MINOR MARKER PLUGIN REQUIRED_BYTES RESERVE_BYTES\n",stderr);
        return INVALID;
    }
    struct request r={argv[1],argv[2],argv[3],argv[4],required+reserve};
    return isolated(&r);
}
