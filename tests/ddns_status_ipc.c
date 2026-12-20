/* Run only in the isolated network namespace created by ddns_status_ipc.py. */
#define _GNU_SOURCE
#include <assert.h>
#include <stddef.h>
#include <dirent.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>

static int https,deny_connect,forks,connections;
#define GS_DDNS_WEB https
#define GS_HOME "/tmp/test-center"
#define GS_DDNS_CTL "/proc/self/exe"
#include "center_api.h"

/* Count the actual calls from the web code. The fixture uses __real_fork. */
pid_t __real_fork(void);
pid_t __wrap_fork(void){
    forks++;
    return __real_fork();
}
int __real_connect(int,const struct sockaddr *,socklen_t);
int __wrap_connect(int fd,const struct sockaddr *addr,socklen_t len){
    connections++;
    if(deny_connect){errno=EACCES;return -1;}
    return __real_connect(fd,addr,len);
}

static const char rejected[]="{\"ok\":false,\"error\":\"ddns_rejected\"}";
static const char stopped[]="{\"ok\":true,\"state\":\"stopped\",\"dnsVerified\":false,\"settings\":\"ready\"}";
static int fd_count(void){
    DIR *d=opendir("/proc/self/fd");
    int count=0;
    assert(d);
    while(readdir(d))count++;
    assert(!closedir(d));
    return count;
}
static void query(int secure,const char *expected){
    char request[]="ddns:status",buf[256]={0};
    FILE *in=fmemopen(request,strlen(request),"r"),*out=fmemopen(buf,sizeof(buf),"w");
    assert(in&&out);
    https=secure;
    gs_input(NULL,in,strlen(request),NULL);
    gs_output(NULL,out);
    assert(!fclose(in)&&!fclose(out));
    assert(!gs_op[0]);
    size_t n=strlen(buf);
    if(n&&buf[n-1]=='\n')buf[n-1]=0;
    if(strcmp(buf,expected)){
        fprintf(stderr,"Expected %s, got %s\n",expected,buf);
        abort();
    }
}

enum mode {VALID,SHORT,LONG,BAD_KIND,BAD_TIME,FUTURE,EXTENDED,BAD_ORIGIN,BAD_RETRIES,EXTRA,UNTRUSTED,SILENT};
enum {REPEATS=128};
/* Freeze the v1 wire layout independently of the implementation. */
struct sample {unsigned int kind;long long success;};
_Static_assert(sizeof(struct sample)==16&&offsetof(struct sample,success)==8,"v1 ABI");

static void serve(enum mode mode,int ready,int count){
    if(mode==UNTRUSTED)assert(!setgid(65534)&&!setuid(65534)&&geteuid()==65534);
    struct sockaddr_un addr={.sun_family=AF_UNIX,.sun_path="\0gs7.ddns.v1"};
    int sock=socket(AF_UNIX,SOCK_SEQPACKET|SOCK_CLOEXEC,0);
    assert(sock>=0);
    assert(!bind(sock,(void*)&addr,offsetof(struct sockaddr_un,sun_path)+sizeof("\0gs7.ddns.v1")-1));
    assert(!listen(sock,4));
    assert(write(ready,"!",1)==1);
    close(ready);
    for(int i=0;i<count;i++){
        int peer=accept(sock,NULL,NULL);
        assert(peer>=0);
        char op;
        ssize_t got=recv(peer,&op,1,MSG_TRUNC);
        if(mode==UNTRUSTED){
            assert(got==0);
        }else{
            assert(got==1&&op=='?');
            if(mode!=SILENT){
                struct sample event={mode==BAD_KIND?6U:(unsigned)i%6,
                                     mode==BAD_TIME?-1:mode==FUTURE?253402300800LL:i?4294967297LL:0};
                struct {struct sample event;unsigned int automatic,retries;} packet={
                    event,mode==BAD_ORIGIN?2U:1U,mode==BAD_RETRIES?3U:2U
                };
                unsigned char bytes[sizeof(packet)+1]={0};
                memcpy(bytes,&packet,sizeof(packet));
                size_t n=mode>=EXTENDED?sizeof(packet)+(mode==EXTRA):
                         sizeof(event)+(mode==LONG)-(mode==SHORT);
                assert(send(peer,bytes,n,MSG_NOSIGNAL)==(ssize_t)n);
            }
            /* Silent endpoint withholds its reply until the client times out. */
            assert(recv(peer,&op,1,MSG_TRUNC)==0);
        }
        close(peer);
    }
    close(sock);
    _exit(0);
}
static void exercise(enum mode mode){
    int count=mode==VALID?REPEATS:mode==SILENT?1:4;
    int channel[2],status,before=fd_count(),prior=connections;
    assert(!pipe(channel));
    pid_t child=__real_fork();
    assert(child>=0);
    if(!child){
        alarm(8);
        close(channel[0]);
        serve(mode,channel[1],count);
    }
    close(channel[1]);
    char ok;
    assert(read(channel[0],&ok,1)==1&&ok=='!');
    close(channel[0]);
    if(mode==VALID){
        query(0,rejected);
        assert(connections==prior&&!forks);
    }
    for(int i=0;i<count;i++){
        char expected[160];
        snprintf(expected,sizeof(expected),"{\"ok\":true,\"state\":\"running\",\"dnsVerified\":false,\"activity\":%d,\"lastSuccess\":%lld}",i%6,i?4294967297LL:0);
        if(mode==EXTENDED)snprintf(expected,sizeof(expected),"{\"ok\":true,\"state\":\"running\",\"dnsVerified\":false,\"startSource\":\"auto\",\"retries\":2,\"activity\":%d,\"lastSuccess\":%lld}",i%6,i?4294967297LL:0);
        struct timespec start,end;
        assert(!clock_gettime(CLOCK_MONOTONIC,&start));
        query(1,mode==VALID||mode==EXTENDED?expected:rejected);
        assert(!clock_gettime(CLOCK_MONOTONIC,&end));
        if(mode==SILENT){
            long ms=(end.tv_sec-start.tv_sec)*1000+(end.tv_nsec-start.tv_nsec)/1000000;
            assert(ms>0&&ms<1500);
        }
        assert(!forks&&connections==prior+i+1&&fd_count()==before);
    }
    assert(waitpid(child,&status,0)==child&&WIFEXITED(status)&&WEXITSTATUS(status)==0);
}
int main(int argc,char **argv){
    if(argc==2&&!strcmp(argv[1],"status"))return puts(stopped)<0;
    assert(argc==1&&!geteuid());
    alarm(15);
    int before=fd_count();
    for(enum mode mode=VALID;mode<=SILENT;mode++)exercise(mode);
    puts("PASS HTTPS-only root status IPC, exact packets, timeout and repeated FD checks");
    deny_connect=1;
    int prior=connections;
    query(1,rejected);
    assert(connections==prior+1&&!forks&&fd_count()==before);
    deny_connect=0;
    /* No listener in this namespace. Linux returns ECONNREFUSED. */
    query(1,stopped);
    assert(connections==prior+2&&forks==1&&fd_count()==before);
    puts("PASS only ECONNREFUSED invokes the stopped-settings helper");
    return 0;
}
