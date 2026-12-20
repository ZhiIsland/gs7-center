/* Opt-in installer operation, included after ddns_service.h. No URL, file
 * name, curl option, archive member or environment is supplied by the web UI. */
#include <zlib.h>
#define DDNS_URL "https://github.com/jeessy2/ddns-go/releases/download/v6.18.2/ddns-go_6.18.2_linux_arm64.tar.gz"
#define DDNS_CA "/rom/etc/ssl/certs/ca-certificates.crt"
#define DDNS_CURL "/usr/sbin/curl"
#define DDNS_ARCHIVE_BYTES 4319464U
#define DDNS_TAR_BYTES 10904064U
#define DDNS_OFFSET 23552U
#define DDNS_FETCH_MS 55000
_Static_assert(DDNS_OFFSET+GS_DDNS_BYTES<=DDNS_TAR_BYTES,"review archive layout");
static const unsigned char archive_sha[32]={
    0x98,0xab,0x71,0x7c,0x05,0x19,0x09,0x6f,0x98,0xdb,0xca,0x59,0xf4,0x23,0x09,0x2e,
    0x03,0x8e,0x4c,0xed,0x5d,0x28,0x4d,0x08,0x64,0x38,0x43,0x7c,0x3b,0x3a,0x31,0x73
};

static void run_curl(int output,pid_t owner){
    char *const argv[]={DDNS_CURL,"-q","--fail","--silent","--location",
        "--proto","=https","--proto-redir","=https","--max-redirs","4",
        "--connect-timeout","8","--max-time","50","--max-filesize","4319464",
        "--cacert",DDNS_CA,"--",DDNS_URL,NULL};
    char *const env[]={"PATH=/usr/bin:/bin",NULL};
    sigset_t empty;
    sigemptyset(&empty);
    int nullfd=open("/dev/null",O_RDWR|O_CLOEXEC);
    if(output<3||nullfd<3||dup2(nullfd,0)<0||dup2(output,1)<0||dup2(nullfd,2)<0||
       gs_close_inherited(sysconf(_SC_OPEN_MAX),-1,-1,-1)||chdir("/")||
       sigprocmask(SIG_SETMASK,&empty,NULL))_exit(125);
    limit_resource(RLIMIT_CORE,0);
    limit_resource(RLIMIT_NOFILE,64);
    if(setgroups(0,NULL)||setgid(SERVICE_UID)||setuid(SERVICE_UID)||
       prctl(PR_SET_NO_NEW_PRIVS,1,0,0,0)||prctl(PR_SET_PDEATHSIG,SIGKILL)||
       getppid()!=owner)_exit(125);
    execve(DDNS_CURL,argv,env);
    _exit(127);
}

static long long fetch_ms(void){
    struct timespec ts;
    if(clock_gettime(CLOCK_MONOTONIC,&ts))return -1;
    return (long long)ts.tv_sec*1000+ts.tv_nsec/1000000;
}

/* Require both EOF at precisely the pinned size and a successful child.
 * Keep the deadline even when stdout is closed before curl exits. */
static const char *fetch_archive(unsigned char *data){
    long long start=fetch_ms();
    int pipefd[2],status,eof=0;
    size_t used=0;
    const char *err="download";
    if(start<0||signal(SIGCHLD,SIG_DFL)==SIG_ERR||pipe2(pipefd,O_CLOEXEC))return err;
    pid_t owner=getpid(),child=fork();
    if(!child)run_curl(pipefd[1],owner);
    close(pipefd[1]);
    if(child<0){close(pipefd[0]);return err;}
    struct pollfd event={pipefd[0],POLLIN,0};
    for(;;){
        long long now=fetch_ms();
        if(now<start||now-start>=DDNS_FETCH_MS){err="timeout";break;}
        if(eof){
            pid_t got=waitpid(child,&status,WNOHANG);
            if(got==child){
                close(pipefd[0]);
                if(!WIFEXITED(status))return err;
                if(WEXITSTATUS(status)==28)return "timeout";
                if(WEXITSTATUS(status))return err;
                return used==DDNS_ARCHIVE_BYTES?NULL:"invalid_archive";
            }
            if(got<0&&errno!=EINTR){close(pipefd[0]);return err;}
            usleep(10000);
            continue;
        }
        int rc=poll(&event,1,(int)(DDNS_FETCH_MS-(now-start)));
        if(rc<0&&errno==EINTR)continue;
        if(rc<=0){if(!rc)err="timeout";break;}
        ssize_t n=read(pipefd[0],data+used,DDNS_ARCHIVE_BYTES+1-used);
        if(n<0&&errno==EINTR)continue;
        if(n<0)break;
        if(!n)eof=1;
        used+=(size_t)n;
        if(used>DDNS_ARCHIVE_BYTES){err="invalid_archive";break;}
    }
    close(pipefd[0]);
    kill(child,SIGKILL);
    while(waitpid(child,NULL,0)<0&&errno==EINTR){}
    return err;
}

/* Only this byte-for-byte reviewed archive reaches zlib. Never traverse
 * paths, create temporary files or execute package-supplied instructions. */
static const char *download_client(unsigned char **payload){
    unsigned char *archive=malloc(DDNS_ARCHIVE_BYTES+1),digest[SHA256_DIGEST_LENGTH];
    if(!archive)return "memory";
    const char *error=fetch_archive(archive);
    if(!error&&(!SHA256(archive,DDNS_ARCHIVE_BYTES,digest)||memcmp(digest,archive_sha,sizeof(digest))))
        error="invalid_archive";
    if(error){free(archive);return error;}
    unsigned char *raw=malloc(DDNS_TAR_BYTES);
    if(!raw){free(archive);return "memory";}
    z_stream stream={0};
    stream.next_in=archive;
    stream.avail_in=DDNS_ARCHIVE_BYTES;
    stream.next_out=raw;
    stream.avail_out=DDNS_TAR_BYTES;
    int valid=0;
    if(inflateInit2(&stream,16+MAX_WBITS)==Z_OK){
        valid=inflate(&stream,Z_FINISH)==Z_STREAM_END&&!stream.avail_in&&!stream.avail_out;
        if(inflateEnd(&stream)!=Z_OK)valid=0;
    }
    free(archive);
    if(!valid){free(raw);return "invalid_archive";}
    if(!SHA256(raw+DDNS_OFFSET,GS_DDNS_BYTES,digest)||memcmp(digest,expected,sizeof(digest))){
        free(raw);return "invalid_payload";
    }
    memmove(raw,raw+DDNS_OFFSET,GS_DDNS_BYTES);
    *payload=raw;
    return NULL;
}
