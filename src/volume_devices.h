/* Read-only snapshots requested by a user. Discovery confers no authority:
 * normal operations independently recheck the chosen binding and budget. */
#include <sys/mman.h>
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

static int list_devices(char *out) {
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
        struct request r={.action=DEVICES,.mount=path,.device=dev};
        char marker[65];
        uint64_t free_kib;
        if (!device_snapshot(&r,(unsigned int)mount,marker,&free_kib)) continue;
        int n=snprintf(out+used,GS_DEVICES_SIZE-used,
            "%s{\"label\":\"%s\",\"device\":\"%s\",\"marker\":\"%s\",\"freeKiB\":%llu}",
            count?",":"",path+9,dev,marker,(unsigned long long)free_kib);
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
static int devices_command(void) {
    char *out=mmap(NULL,GS_DEVICES_SIZE,PROT_READ|PROT_WRITE,MAP_ANONYMOUS|MAP_SHARED,-1,0);
    if (out==MAP_FAILED) return UNAVAILABLE;
    struct request r={.action=DEVICES,.devices=out};
    int rc=isolated(&r);
    if (!rc && fputs(out,stdout)==EOF) rc=UNAVAILABLE;
    munmap(out,GS_DEVICES_SIZE);
    return rc;
}
