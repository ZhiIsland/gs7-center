#include "child_fds.h"
/* Included only by the privileged, local installer. No HTTP or TCP control. */
#include <grp.h>
#include <poll.h>
#include <signal.h>
#include <stddef.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include "ddns_events.h"
#define CONFIG_FILE "service.json"
#define CONFIG_STAGE ".service.stage"
#define SERVICE_UID 48731
#define MAX_CONFIG 768
#define PREFIX "{\"dnsconf\":[{\"ipv4\":{\"enable\":true,\"gettype\":\"url\",\"url\":\"https://api.ipify.org\",\"domains\":[\""
#define MIDDLE "\"]},\"ipv6\":{\"enable\":false},\"dns\":{\"name\":\"cloudflare\",\"secret\":\""
#define POD "\"]},\"ipv6\":{\"enable\":false},\"dns\":{\"name\":\"dnspod\",\"id\":\""
#define SECRET "\",\"secret\":\""
#define SUFFIX "\"}}],\"notallowwanaccess\":true}\n"

static int valid_config(char *data,size_t len){
    const char letters[]="abcdefghijklmnopqrstuvwxyz";
    if(len>=MAX_CONFIG||memchr(data,0,len))return 0;
    data[len]=0;
    if(strncmp(data,PREFIX,sizeof(PREFIX)-1))return 0;
    char *host=data+sizeof(PREFIX)-1;
    size_t n=strspn(host,"abcdefghijklmnopqrstuvwxyz0123456789.-");
    if(n>253)return 0;
    const char *field=host+n,*token;
    if(!strncmp(field,MIDDLE,sizeof(MIDDLE)-1)){
        token=field+sizeof(MIDDLE)-1;
        if(strspn(token,"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-")!=40||
           strcmp(token+40,SUFFIX))return 0;
    }else if(!strncmp(field,POD,sizeof(POD)-1)){
        const char *id=field+sizeof(POD)-1;
        size_t count=strspn(id,"0123456789");
        if(!count||count>10||*id=='0'||strncmp(id+count,SECRET,sizeof(SECRET)-1))return 0;
        token=id+count+sizeof(SECRET)-1;
        if(strspn(token,"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789")!=32||
           strcmp(token+32,SUFFIX))return 0;
    }else return 0;
    size_t start=0;
    for(size_t i=0;i<=n;i++){
        if(i<n&&host[i]!='.')continue;
        if(i==start||i-start>63||host[start]=='-'||host[i-1]=='-')return 0;
        if(i==n)return start&&n-start>=2&&strspn(host+start,letters)==n-start;
        start=i+1;
    }
    return 0;
}

static ssize_t load_config(int fd,char *data){
    size_t len=0;
    while(len<MAX_CONFIG){
        ssize_t n=read(fd,data+len,MAX_CONFIG-len);
        if(n<0&&errno==EINTR)continue;
        if(n<0)return -1;
        if(n==0)break;
        len+=(size_t)n;
    }
    return valid_config(data,len)?(ssize_t)len:-1;
}

static int check_private(int dir,const char *name){
    struct stat st,parent;
    if(fstatat(dir,name,&st,AT_SYMLINK_NOFOLLOW))return errno==ENOENT?0:-1;
    return !fstat(dir,&parent)&&st.st_dev==parent.st_dev&&S_ISREG(st.st_mode)&&
        (st.st_mode&07777)==0600&&!st.st_uid&&st.st_nlink==1?1:-1;
}

/* Configuration is independent of both client locations. Do not create
 * directories for malformed input, or probe removable media on save. */
static const char *configure(int clear){
    char data[MAX_CONFIG];
    ssize_t n=clear?0:load_config(0,data);
    if(n<0)return "invalid_config";
    int dir=open_plugin(!clear);
    if(dir<0)return clear&&errno==ENOENT?NULL:"unsafe_directory";
    if(flock(dir,LOCK_EX|LOCK_NB))return "busy";
    int present=check_private(dir,CONFIG_FILE),stage=check_private(dir,CONFIG_STAGE);
    if(!clear){
        struct stat client;
        int installed=inspect_entry(dir,CLIENT,0,&client);
        if(installed<0||(installed&&client.st_size!=GS_DDNS_BYTES)||entry(dir,STAGE,1)<0)
            return "missing_or_unsafe";
    }
    if(present<0||stage<0)return "unsafe_config";
    if(stage&&unlinkat(dir,CONFIG_STAGE,0))return "cleanup";
    if(clear){
        if(gs_auto_revoke(dir))return "auto_revoke";
        if(present&&unlinkat(dir,CONFIG_FILE,0))return "remove";
    }else{
        if(!has_space(dir,0))return "space";
        int fd=openat(dir,CONFIG_STAGE,O_WRONLY|O_CREAT|O_EXCL|O_CLOEXEC|O_NOFOLLOW,0600);
        if(fd<0)return "stage";
        int bad=write(fd,data,n)!=n||fsync(fd);
        const char *error=NULL;
        if(close(fd)||bad)error="write";
        else if(!has_space(dir,0))error="space";
        else if(gs_auto_revoke(dir))error="auto_revoke";
        else if(renameat(dir,CONFIG_STAGE,dir,CONFIG_FILE))error="write";
        if(error){
            unlinkat(dir,CONFIG_STAGE,0);
            return error;
        }
    }
    return fsync(dir)?"commit_unknown":NULL;
}

/* Execute a sealed copy of the exact bytes checked here. Never make a JFFS
 * directory traversable by the service account. */
static int snapshot(int dir,int program){
    char buf[16384];
    /* The USB worker passes a sealed, rewound image. Rehash the exact
     * bytes again here and never retain the supplied descriptor. */
    int src=dir<0?dup(0):openat(dir,program?CLIENT:CONFIG_FILE,O_RDONLY|O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK);
    if(src<0)return -1;
    int dst=syscall(SYS_memfd_create,program?"gs7-client":"gs7-settings",2U);
    if(dst<0){close(src);return -1;}
    int ok=0;
    if(program){
        size_t left=GS_DDNS_BYTES;
        EVP_MD_CTX *ctx=EVP_MD_CTX_new();
        unsigned char hash[32];unsigned int size=0;
        if(ctx&&EVP_DigestInit_ex(ctx,EVP_sha256(),NULL)==1){
            while(left){
                ssize_t n=read(src,buf,sizeof(buf));
                if(n<=0||(size_t)n>left||EVP_DigestUpdate(ctx,buf,n)!=1||write(dst,buf,n)!=n)break;
                left-=n;
            }
            ok=!left&&read(src,buf,1)==0&&EVP_DigestFinal_ex(ctx,hash,&size)==1&&
                size==sizeof(expected)&&(dir<0?identify(hash)==CLIENT_BASE:identify(hash)!=CLIENT_UNKNOWN);
        }
        EVP_MD_CTX_free(ctx);
    }else{
        ssize_t n=load_config(src,buf);
        ok=n>0&&write(dst,buf,n)==n;
    }
    close(src);
    if(!ok||fchown(dst,SERVICE_UID,SERVICE_UID)||fchmod(dst,program?0500:0400)||
       fcntl(dst,F_ADD_SEALS,F_SEAL_WRITE|F_SEAL_GROW|F_SEAL_SHRINK|F_SEAL_SEAL)||
       lseek(dst,0,SEEK_SET)<0){close(dst);return -1;}
    return dst;
}

static int service_reply(const char *state){
    printf("{\"ok\":true,\"state\":\"%s\",\"dnsVerified\":false}\n",state);
    return 0;
}
static int service_error(const char *error){
    printf("{\"ok\":false,\"error\":\"%s\"}\n",error);
    return 1;
}
/* A stopped service may have settings even without an internal client.
 * Never wait for an installer or open a FIFO/device as configuration. */
static int gs_last_failure(int dir,int action);
static const char *settings_snapshot(int *failure){
    int dir=open_plugin(0);
    if(dir<0)return errno==ENOENT?"missing":"invalid";
    const char *state="invalid";
    int pin=-1,fd=-1;
    struct stat before,after,parent;
    char path[64],data[MAX_CONFIG];
    if(flock(dir,LOCK_SH|LOCK_NB)){
        if(errno==EWOULDBLOCK)state=NULL;
        goto done;
    }
    pin=openat(dir,CONFIG_FILE,O_PATH|O_NOFOLLOW|O_CLOEXEC);
    if(pin<0){
        if(errno==ENOENT)state="missing";
        goto done;
    }
    if(fstat(pin,&before)||!S_ISREG(before.st_mode)||before.st_uid||before.st_nlink!=1||
       (before.st_mode&07777)!=0600||before.st_size<=0||before.st_size>=MAX_CONFIG||
       fstat(dir,&parent)||parent.st_dev!=before.st_dev)goto done;
    snprintf(path,sizeof(path),"/proc/self/fd/%d",pin);
    fd=open(path,O_RDONLY|O_NONBLOCK|O_NOATIME|O_CLOEXEC);
    if(fd>=0&&load_config(fd,data)==before.st_size&&
       !fstatat(dir,CONFIG_FILE,&after,AT_SYMLINK_NOFOLLOW)&&
       before.st_dev==after.st_dev&&before.st_ino==after.st_ino&&
       before.st_ctim.tv_sec==after.st_ctim.tv_sec&&before.st_ctim.tv_nsec==after.st_ctim.tv_nsec)
    {
        state="ready";
        if(failure)*failure=gs_last_failure(dir,0);
    }
done:
    if(fd>=0)close(fd);
    if(pin>=0)close(pin);
    close(dir);
    return state;
}
static const char *settings_state(void){return settings_snapshot(NULL);}
static int request_service(int stop){
    int fd=gs_ddns_socket(0);
    if(fd<0){
        if(errno!=ECONNREFUSED)return service_error("control");
        if(stop){gs_last_failure(-1,-1);return service_reply("stopped");}
        int failure=0;
        const char *settings=settings_snapshot(&failure);
        if(failure){
            printf(GS_EXHAUSTED "\n",failure==2?"auto":"manual",2U);
            return 0;
        }
        if(!settings)return service_error("busy");
        printf("{\"ok\":true,\"state\":\"stopped\",\"dnsVerified\":false,\"settings\":\"%s\"}\n",settings);
        return 0;
    }
    if(!stop){
        int rc=gs_ddns_activity(fd,stdout);
        close(fd);
        if(rc)return service_error("control");
        putchar('\n');
        return 0;
    }
    char ack;
    int ok=gs_ddns_root_peer(fd)&&send(fd,"Q",1,MSG_NOSIGNAL)==1&&gs_ddns_readable(fd,3500)&&
           recv(fd,&ack,1,MSG_TRUNC)==1&&ack=='S';
    close(fd);
    return ok?service_reply("stopped"):service_error("control");
}

static void terminate_child(pid_t pid){
    /* A direct, unreaped child cannot have its PID recycled. */
    kill(pid,SIGTERM);
    for(int i=0;i<40;i++){
        if(waitpid(pid,NULL,WNOHANG)==pid)return;
        usleep(50000);
    }
    kill(pid,SIGKILL);
    while(waitpid(pid,NULL,0)<0&&errno==EINTR){}
}
static void limit_resource(int type,rlim_t cap){
    struct rlimit r;
    if(getrlimit(type,&r))_exit(125);
    if(r.rlim_max>cap)r.rlim_max=cap;
    r.rlim_cur=r.rlim_max;
    if(setrlimit(type,&r))_exit(125);
}
static pid_t launch_service(int app,int config,int logfd){
    pid_t owner=getpid(),pid=fork();
    if(pid!=0)return pid;
    if(dup2(logfd,1)<0||dup2(logfd,2)<0)_exit(125);
    char path[48];
    snprintf(path,sizeof(path),"/proc/self/fd/%d",config);
    char *args[]={"ddns-go","-noweb","-c",path,NULL};
    char *env[]={"PATH=/usr/bin:/bin","HOME=/","GOMAXPROCS=1","GOMEMLIMIT=24MiB",
        "SSL_CERT_FILE=/rom/etc/ssl/certs/ca-certificates.crt","SSL_CERT_DIR=/rom/etc/ssl/certs",NULL};
    limit_resource(RLIMIT_CORE,0);limit_resource(RLIMIT_NOFILE,64);
    limit_resource(RLIMIT_NPROC,32);
    if(setgroups(0,NULL)||setgid(SERVICE_UID)||setuid(SERVICE_UID)||
       prctl(PR_SET_NO_NEW_PRIVS,1,0,0,0)||prctl(PR_SET_PDEATHSIG,SIGKILL)||
       getppid()!=owner||fcntl(app,F_SETFD,FD_CLOEXEC))_exit(125);
    fexecve(app,args,env);
    _exit(126);
}
/* Block SIGCHLD before checking the child. ppoll atomically unmasks it
 * while asleep, even if the last log writer closed before the child exited.
 * The handler never touches client state or reaps unrelated children. */
static void child_changed(int signum){(void)signum;}
static int await_service(pid_t child,struct pollfd fds[2],const sigset_t *mask){
    for(;;){
        pid_t got=waitpid(child,NULL,WNOHANG);
        if(got==child)return 0;
        if(got<0){
            if(errno==EINTR)continue;
            return -1;
        }
#ifdef GS_TEST_DDNS_LEGACY_WAIT
        (void)mask;
        int result=poll(fds,2,250);
#else
        int result=ppoll(fds,2,NULL,mask);
#endif
        if(result<0&&errno!=EINTR)return -1;
        if(result>0)return 1;
    }
}
static void supervise(int dir,int sock,int app,int config,int ready,int origin){
    if(setsid()<0||chdir("/"))_exit(1);
    int null=open("/dev/null",O_RDWR);
    for(int i=0;i<3;i++)if(dup2(null,i)<0)_exit(1);
    if(null>2)close(null);
    struct gs_run_event run={.automatic=origin==2};
    for(int attempt=0;attempt<3;attempt++){
        struct gs_reader reader={0};
        int logs[2];
        if(pipe2(logs,O_CLOEXEC))_exit(1);
        run.event.kind=0;
        run.retries=attempt;
        pid_t child=launch_service(app,config,logs[1]);
        close(logs[1]);
        if(child<0)_exit(1);
        sigset_t blocked,original,waiting;
        struct sigaction action={.sa_handler=child_changed,.sa_flags=SA_NOCLDSTOP};
        sigemptyset(&blocked);
        sigaddset(&blocked,SIGCHLD);
        sigemptyset(&action.sa_mask);
        if(sigprocmask(SIG_BLOCK,&blocked,&original)||sigaction(SIGCHLD,&action,NULL)){
            terminate_child(child);
            _exit(1);
        }
        waiting=original;
        sigdelset(&waiting,SIGCHLD);
        usleep(350000);
        if(waitpid(child,NULL,WNOHANG)!=0){
            close(logs[0]);
            if(!attempt||sigprocmask(SIG_SETMASK,&original,NULL))_exit(1);
            usleep(150000);
            continue;
        }
        if(!attempt){
            if(write(ready,"R",1)!=1){terminate_child(child);_exit(1);}
            close(ready);
        }
        struct pollfd fds[2]={{sock,POLLIN,0},{logs[0],POLLIN,0}};
        int state;
        while((state=await_service(child,fds,&waiting))>0){
            if(fds[0].revents&(POLLERR|POLLHUP|POLLNVAL)){
                terminate_child(child);
                _exit(1);
            }
            if(fds[1].revents&POLLIN)consume_output(logs[0],&reader,&run.event);
            else if(fds[1].revents&(POLLHUP|POLLERR|POLLNVAL))fds[1].fd=-1;
            if(!(fds[0].revents&POLLIN))continue;
            int peer=accept4(sock,NULL,NULL,SOCK_CLOEXEC|SOCK_NONBLOCK);
            if(peer<0)continue;
            char cmd;
            if(gs_ddns_root_peer(peer)&&gs_ddns_readable(peer,150)&&recv(peer,&cmd,1,MSG_TRUNC)==1){
                if(cmd=='Q'){
                    terminate_child(child);
                    /* A stopped reply permits immediate configuration changes.
                     * Drop the shared lock before exposing stopped status. */
                    if(flock(dir,LOCK_UN))_exit(1);
                    close(dir);
                    close(sock);
                    send(peer,"S",1,MSG_NOSIGNAL);
                    _exit(0);
                }
                if(cmd=='?')send(peer,&run,sizeof(run),MSG_NOSIGNAL);
            }
            close(peer);
        }
        close(logs[0]);
        if(state<0||sigprocmask(SIG_SETMASK,&original,NULL))_exit(1);
        if(attempt<2)usleep(150000);
    }
    if(origin)gs_last_failure(dir,origin);
    _exit(1);
}
static int run_service(const char *cmd){
    int external=!strcmp(cmd,"start-sealed");
    if(external){
        int seals=fcntl(0,F_GET_SEALS);
        const int required=F_SEAL_WRITE|F_SEAL_SHRINK|F_SEAL_GROW|F_SEAL_SEAL;
        struct stat st;
        if(seals<0||(seals&required)!=required||fstat(0,&st)||!S_ISREG(st.st_mode)||
           st.st_size!=GS_DDNS_BYTES||lseek(0,0,SEEK_SET)!=0)return service_error("invalid_payload");
    }
    if(external||!strcmp(cmd,"start")||!strcmp(cmd,"auto-boot")){
        /* In particular, do not leak a calling shell's extra FDs to the client. */
        long limit=sysconf(_SC_OPEN_MAX);
        if(limit<3||limit>1048576)return service_error("descriptor_limit");
        if(gs_close_inherited(limit,-1,-1,-1))return service_error("descriptor_limit");
    }
    if(!strcmp(cmd,"status")||!strcmp(cmd,"stop"))return request_service(!strcmp(cmd,"stop"));
    if(!strcmp(cmd,"configure")||!strcmp(cmd,"clear")){
        int clear=!strcmp(cmd,"clear");
        const char *err=configure(clear);
        return err?service_error(err):service_reply(clear?"cleared":"configured");
    }
    int dir=open_plugin(0);
    if(dir<0)return service_error(errno==ENOENT?"absent":"unsafe_directory");
    int sock=gs_ddns_socket(1);
    if(sock<0)return service_error(errno==EADDRINUSE?"busy":"control");
    if(flock(dir,LOCK_SH|LOCK_NB))return service_error("busy");
    if(!strcmp(cmd,"auto-boot")&&gs_auto_claim(dir))return service_error("auto_skipped");
    if((!external&&entry(dir,CLIENT,0)!=1)||check_private(dir,CONFIG_FILE)!=1)return service_error("missing_or_unsafe");
    int config=snapshot(dir,0);
    if(config<0)return service_error("invalid_config");
    int app=snapshot(external?-1:dir,1);
    if(app<0)return service_error("invalid_payload");
    gs_last_failure(-1,-1);
    int pipefd[2];
    if(pipe2(pipefd,O_CLOEXEC))return service_error("pipe");
    pid_t pid=fork();
    if(pid<0)return service_error("fork");
    if(!pid){
        close(pipefd[0]);
        supervise(dir,sock,app,config,pipefd[1],external?0:!strcmp(cmd,"auto-boot")?2:1);
        _exit(1);
    }
    close(pipefd[1]);
    char result;
    if(!gs_ddns_readable(pipefd[0],3500)||read(pipefd[0],&result,1)!=1||result!='R')return service_error("startup");
    return service_reply("running");
}
