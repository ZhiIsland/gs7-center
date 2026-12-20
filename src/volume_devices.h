/* User-requested snapshots and registration. Discovery confers no authority:
 * normal operations independently recheck the chosen binding and budget. */
#include <sys/mman.h>
#include <sys/syscall.h>
#include <dirent.h>
#ifndef O_TMPFILE
#define O_TMPFILE (020000000 | O_DIRECTORY)
#endif
#define GS_DEVICES_SIZE 2048

static int device_snapshot(const struct request *r,unsigned int id,char *marker,uint64_t *free_kib) {
    struct sample samples[3];
    int n=0, valid=1;
    while (valid && n<3) {
        struct sample *s=&samples[n];
        valid=sample_volume(r,s,n<2) && s->mount_id==id;
        if (valid && !n) valid=flock(s->held[0],LOCK_SH|LOCK_NB)==0;
        if (valid && n) valid=same_tree(&samples[0],s) &&
            !strcmp(samples[0].marker_text,s->marker_text);
        n++;
    }
    if (valid) {
        strcpy(marker,samples[0].marker_text);
        *free_kib=samples[1].free_kib;
    }
    for (int i=0;i<n;i++)
        for (int j=0;j<4;j++)
            if (samples[i].held[j]>=0) close(samples[i].held[j]);
    return valid;
}

/* Never follow a link, descend into arbitrary user folders, or alter their
 * timestamps. A freshly formatted ext4 root may contain empty lost+found. */
static int empty_contents(int fd,const struct request *r,int root,int published) {
    int scan=openat(fd,".",DIRECTORY|O_NOATIME);
    if (scan<0) return 0;
    DIR *dir=fdopendir(scan);
    if (!dir) { close(scan); return 0; }
    int ok=0,seen=0;
    for (;;) {
        errno=0;
        struct dirent *e=readdir(dir);
        if (!e) { ok=!errno && seen==published; break; }
        const char *name=e->d_name;
        if (!strcmp(name,".") || !strcmp(name,"..")) continue;
        if (published && !seen && !strcmp(name,".gs7-volume-id")) {
            seen=1;
            continue;
        }
        if (!root || strcmp(name,"lost+found")) break;
        int child=openat(fd,name,DIRECTORY|O_NOATIME);
        if (child<0) break;
        ino_t inode;
        int valid=inspect_fd(child,r,r->requested_mount,0,&inode) &&
            empty_contents(child,r,0,0);
        close(child);
        if (!valid) break;
    }
    return !closedir(dir) && ok;
}

static int candidate_check(const struct request *r,ino_t pinned,uint64_t *free_kib,int published) {
    if (mount_id(r)!=r->requested_mount) return 0;
    int root=open_root(r->mount);
    if (root<0) return 0;
    ino_t inode;
    struct statvfs fs;
    int ok=inspect_fd(root,r,r->requested_mount,0,&inode) && inode==pinned &&
        !fstatvfs(root,&fs) && !(fs.f_flag&ST_RDONLY) && fs.f_frsize && fs.f_blocks &&
        fs.f_bavail<=fs.f_blocks && fs.f_bavail<=UINT64_MAX/fs.f_frsize;
    if (ok) {
        *free_kib=(uint64_t)fs.f_bavail*fs.f_frsize/1024;
        ok=*free_kib<=9007199254740991ULL && (published || *free_kib) &&
            empty_contents(root,r,1,published) && mount_id(r)==r->requested_mount;
    }
    close(root);
    return ok;
}

/* Called only under the worker's exclusive root lock. Kernel randomness
 * and anonymous publication are required. Never use a named fallback. */
static int publish_registration(const struct request *r,int root,ino_t pinned) {
    unsigned char raw[16];
    const char hex[]="0123456789abcdef";
    char text[34],path[64],readback[34];
    uint64_t free_kib;
    if (syscall(SYS_getrandom,raw,sizeof(raw),0)!=(ssize_t)sizeof(raw)) return UNAVAILABLE;
    for (size_t i=0;i<sizeof(raw);i++) {
        text[2*i]=hex[raw[i]>>4];
        text[2*i+1]=hex[raw[i]&15];
    }
    text[32]='\n';
    text[33]=0;
    umask(077);
    int stage=openat(root,".",O_TMPFILE|O_RDWR|O_CLOEXEC,0600);
    struct stat st;
    if (stage<0 || fstat(stage,&st) || !S_ISREG(st.st_mode) || st.st_uid ||
        (st.st_mode&07777)!=0600 || st.st_nlink || !same_mount(stage,r->requested_mount) ||
        write(stage,text,33)!=33 || fsync(stage) ||
        pread(stage,readback,sizeof(readback),0)!=33 || memcmp(text,readback,33) ||
        !candidate_check(r,pinned,&free_kib,0)) return DENIED;
    snprintf(path,sizeof(path),"/proc/self/fd/%d",stage);
    if (linkat(AT_FDCWD,path,root,".gs7-volume-id",AT_SYMLINK_FOLLOW)) return DENIED;
    /* No attempt to unlink on uncertainty: the path may have changed. */
    struct request check=*r;
    struct sample s;
    check.action=DEVICES;
    text[32]=0;
    if (fsync(root) || !candidate_check(r,pinned,&free_kib,1) ||
        !sample_volume(&check,&s,1) || s.mount_id!=r->requested_mount ||
        s.root!=pinned || s.marker!=st.st_ino || strcmp(s.marker_text,text) ||
        mount_id(r)!=r->requested_mount) return UNCERTAIN;
    return ELIGIBLE;
}

static int check_unregistered(const struct request *r,uint64_t *free_kib) {
    if (mount_id(r)!=r->requested_mount) return DENIED;
    int root=open_root(r->mount);
    if (root<0) return DENIED;
    ino_t pinned;
    int rc=DENIED;
    if (inspect_fd(root,r,r->requested_mount,0,&pinned)) {
        int lock=r->action==REGISTER?LOCK_EX:LOCK_SH;
        if (flock(root,lock|LOCK_NB)) rc=BUSY;
        else if (candidate_check(r,pinned,free_kib,0) && candidate_check(r,pinned,free_kib,0))
            rc=r->action==REGISTER?publish_registration(r,root,pinned):ELIGIBLE;
    }
    close(root);
    return rc;
}

static int register_volume(const struct request *r) {
    uint64_t free_kib;
    return check_unregistered(r,&free_kib);
}

static int list_devices(char *out,enum action action) {
    FILE *f=fopen("/proc/self/mountinfo","re");
    if (!f) return UNAVAILABLE;
    char line[16384];
    const char prefix[]="{\"ok\":true,\"state\":\"ready\",\"devices\":[";
    size_t used=sizeof(prefix)-1;
    memcpy(out,prefix,used);
    int count=0,rc=UNAVAILABLE;
    while (fgets(line,sizeof(line),f)) {
        if (!strchr(line,'\n')) goto done;
        char *cursor=NULL,*id=strtok_r(line," ",&cursor);
        uint64_t mount;
        if (!id || !decimal(id,&mount) || !mount || mount>UINT_MAX ||
            !strtok_r(NULL," ",&cursor)) goto done;
        char *dev=strtok_r(NULL," ",&cursor);
        char *root=strtok_r(NULL," ",&cursor);
        char *path=strtok_r(NULL," ",&cursor);
        if (!dev || !root || !path) goto done;
        if (count>=8 || strncmp(path,"/tmp/mnt/",9) || !component(path+9) ||
            strcmp(root,"/") || !device_ok(dev)) continue;
        /* sample_volume re-parses mountinfo to require a unique rw ext4
         * root, USB ancestry, and matching descriptor mount IDs. */
        struct request r={.action=action,.mount=path,.device=dev,.requested_mount=(unsigned int)mount};
        char marker[65];
        uint64_t free_kib;
        int n;
        if (action==CANDIDATES) {
            if (check_unregistered(&r,&free_kib)!=ELIGIBLE) continue;
            n=snprintf(out+used,GS_DEVICES_SIZE-used,
                "%s{\"label\":\"%s\",\"device\":\"%s\",\"mountId\":%u,\"freeKiB\":%llu}",
                count?",":"",path+9,dev,r.requested_mount,(unsigned long long)free_kib);
        } else {
            if (!device_snapshot(&r,(unsigned int)mount,marker,&free_kib)) continue;
            n=snprintf(out+used,GS_DEVICES_SIZE-used,
                "%s{\"label\":\"%s\",\"device\":\"%s\",\"marker\":\"%s\",\"freeKiB\":%llu}",
                count?",":"",path+9,dev,marker,(unsigned long long)free_kib);
        }
        if (n<0 || (size_t)n>=GS_DEVICES_SIZE-used) goto done;
        used+=(size_t)n;
        count++;
    }
    if (ferror(f) || GS_DEVICES_SIZE-used<4) goto done;
    memcpy(out+used,"]}\n",4);
    rc=ELIGIBLE;
done:
    fclose(f);
    return rc;
}

/* Only the parent writes stdout, after the worker exits successfully.
 * A stuck USB read cannot retain the caller's stdout or emit partial JSON. */
static int devices_command(enum action action) {
    char *out=mmap(NULL,GS_DEVICES_SIZE,PROT_READ|PROT_WRITE,MAP_ANONYMOUS|MAP_SHARED,-1,0);
    if (out==MAP_FAILED) return UNAVAILABLE;
    struct request r={.action=action,.devices=out};
    int rc=isolated(&r);
    if (!rc && fputs(out,stdout)==EOF) rc=UNAVAILABLE;
    munmap(out,GS_DEVICES_SIZE);
    return rc;
}
