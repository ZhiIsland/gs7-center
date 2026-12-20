#ifndef GS_DDNS_AUTOSTART_H
#define GS_DDNS_AUTOSTART_H
/* Local installer only. Its caller supplies readiness, never a path, date,
 * provider, credential, client location or command supplied by the network. */
#define GS_AUTO_FILE "autostart"
#define GS_AUTO_STAGE ".autostart.new"
#define GS_AUTO_RUNTIME "/tmp/.gs7-ddns-boot"

/* All persistent changes to the client or credentials already hold LOCK_EX.
 * Revoke first so an interrupted replacement cannot inherit prior consent. */
static int gs_auto_revoke(int dir){
    int changed=0;
    if(!unlinkat(dir,GS_AUTO_STAGE,0))changed=1;
    else if(errno!=ENOENT)return -1;
    if(!unlinkat(dir,GS_AUTO_FILE,0))changed=1;
    else if(errno!=ENOENT)return -1;
    return changed?fsync(dir):0;
}

/* One private latch for this boot. It is never cleared by the program.
 * A manual stop wins even when its control request races the launch. */
static int gs_auto_runtime(void){
    if(mkdir(GS_AUTO_RUNTIME,0700)&&errno!=EEXIST)return -1;
    int fd=open(GS_AUTO_RUNTIME,DIR_FLAGS);
    struct stat st;
    if(fd<0)return -1;
    if(fstat(fd,&st)||st.st_uid||(st.st_mode&07777)!=0700){
        close(fd);
        return -1;
    }
    return fd;
}

static int gs_auto_hold(int fd,int exclusive){
    int once=openat(fd,"handled",O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
    if(once<0)return !exclusive&&errno==EEXIST?0:-1;
    return close(once);
}

/* The record carries only file identity, never the configuration or a secret.
 * A replaced, chmod'ed or otherwise changed file requires renewed consent.
 * Actual launch separately authenticates and seals both byte streams. */
static int gs_auto_identity(int dir,char *buf,size_t size){
    struct stat app,cfg;
    if(inspect_entry(dir,CLIENT,0,&app)!=1||app.st_size!=GS_DDNS_BYTES||
       check_private(dir,CONFIG_FILE)!=1||fstatat(dir,CONFIG_FILE,&cfg,AT_SYMLINK_NOFOLLOW)||
       cfg.st_size<=0||cfg.st_size>=MAX_CONFIG)return -1;
    int n=snprintf(buf,size,"gs7-ddns-v1 %llu %lld %ld %llu %lld %ld\n",
        (unsigned long long)app.st_ino,(long long)app.st_ctim.tv_sec,(long)app.st_ctim.tv_nsec,
        (unsigned long long)cfg.st_ino,(long long)cfg.st_ctim.tv_sec,(long)cfg.st_ctim.tv_nsec);
    return n<=0||(size_t)n>=size?-1:n;
}

/* Optional, boot-local record for internal clients only. Reuse the
 * validated private directory and file identities, never the consent latch.
 * action -1 forgets, 0 reads, 1/2 record manual/automatic exhaustion. */
static int gs_last_failure(int dir,int action){
    int runtime=open(GS_AUTO_RUNTIME,DIR_FLAGS),result=0;
    struct stat st;
    if(runtime<0)return 0;
    if(fstat(runtime,&st)||st.st_uid||(st.st_mode&07777)!=0700)goto done;
    if(action)unlinkat(runtime,"exhausted",0);
    if(action<0)goto done;
    char record[193],data[193];
    int n=gs_auto_identity(dir,record+1,sizeof(record)-1);
    if(n<0)goto done;
    int fd=openat(runtime,"exhausted",O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK|
                  (action?O_CREAT|O_EXCL|O_WRONLY:O_RDONLY),0600);
    if(fd<0)goto done;
    if(action){
        record[0]='0'+action;
        if(write(fd,record,n+1)!=n+1)unlinkat(runtime,"exhausted",0);
    }else if(!fstat(fd,&st)&&S_ISREG(st.st_mode)&&!st.st_uid&&st.st_nlink==1&&
             (st.st_mode&07777)==0600&&read(fd,data,sizeof(data))==n+1&&
             (data[0]=='1'||data[0]=='2')&&!memcmp(data+1,record+1,n))result=data[0]-'0';
    close(fd);
done:
    close(runtime);
    return result;
}

static int gs_auto_enabled(int dir){
    int present=check_private(dir,GS_AUTO_FILE);
    if(present!=1)return present;
    char expected_record[192],data[192];
    int n=gs_auto_identity(dir,expected_record,sizeof(expected_record));
    if(n<0)return 0;
    int fd=openat(dir,GS_AUTO_FILE,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
    if(fd<0)return -1;
    struct stat st;
    int match=!fstat(fd,&st)&&st.st_size==n&&read(fd,data,sizeof(data))==n&&
              !memcmp(data,expected_record,n);
    close(fd);
    return match?1:0;
}

static int gs_auto_enable(int dir){
    const char *settings=settings_state();
    if(!settings||strcmp(settings,"ready")||verify_client(dir))return -1;
    int enabled=gs_auto_enabled(dir);
    if(enabled!=0)return enabled==1?0:-1;
    char data[192];
    int n=gs_auto_identity(dir,data,sizeof(data));
    if(n<0||!has_space(dir,0))return -1;
    if(unlinkat(dir,GS_AUTO_STAGE,0)&&errno!=ENOENT)return -1;
    int fd=openat(dir,GS_AUTO_STAGE,O_WRONLY|O_CREAT|O_EXCL|O_CLOEXEC|O_NOFOLLOW,0600);
    if(fd<0)return -1;
    int ok=write(fd,data,n)==n&&!fsync(fd);
    if(close(fd)||!ok||!has_space(dir,0)||renameat(dir,GS_AUTO_STAGE,dir,GS_AUTO_FILE)){
        unlinkat(dir,GS_AUTO_STAGE,0);
        return -1;
    }
    return fsync(dir)||gs_auto_enabled(dir)!=1?-1:0;
}

/* Called only after binding the unique control socket and locking the
 * internal plugin directory. A stop either prevents this claim, or finds
 * that socket and submits its stop request to the normal supervisor. */
static int gs_auto_claim(int dir){
    int runtime=gs_auto_runtime();
    if(runtime<0)return -1;
    int failed=flock(runtime,LOCK_EX|LOCK_NB)||gs_auto_enabled(dir)!=1||gs_auto_hold(runtime,1);
    close(runtime);
    return failed;
}

static int gs_auto_service(const char *cmd){
    int enable=!strcmp(cmd,"auto-enable"),disable=!strcmp(cmd,"auto-disable");
    if(!enable&&!disable&&strcmp(cmd,"auto-status")){
        if(!strcmp(cmd,"stop")||!strcmp(cmd,"start")||!strcmp(cmd,"start-sealed")){
            int runtime=gs_auto_runtime();
            if(runtime>=0){
                (void)gs_auto_hold(runtime,0);
                close(runtime);
            }
        }
        return run_service(cmd);
    }
    int dir=open_plugin(0),runtime=-1,enabled=-1;
    if(dir<0){
        if(errno==ENOENT&&!enable)enabled=0;
        goto done;
    }
    if(flock(dir,LOCK_SH|LOCK_NB))goto done;
    if(enable||disable){
        runtime=gs_auto_runtime();
        if(runtime<0||flock(runtime,LOCK_EX|LOCK_NB)||gs_auto_hold(runtime,0))goto done;
        if(enable?gs_auto_enable(dir):gs_auto_revoke(dir))goto done;
        gs_last_failure(-1,-1);
    }
    enabled=gs_auto_enabled(dir);
done:
    if(runtime>=0)close(runtime);
    if(dir>=0)close(dir);
    if(enabled<0)return service_error("auto_rejected");
    printf("{\"ok\":true,\"autoEnabled\":%s}\n",enabled?"true":"false");
    return 0;
}
#endif
