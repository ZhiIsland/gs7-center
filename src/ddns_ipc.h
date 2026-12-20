#ifndef GS_DDNS_IPC_H
#define GS_DDNS_IPC_H

/* Linux local protocol shared by the supervisor and its status readers.
 * No command bytes or destination addresses come from the web request. */
#include <errno.h>
#include <poll.h>
#include <stddef.h>
#include <stdio.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <sys/un.h>
#include <unistd.h>

struct gs_event { unsigned int kind; long long success; };

/* Keep accepting the original 16-byte packet from a live older supervisor.
 * Only an exact extended packet carries the origin and retry count. */
struct gs_run_event {struct gs_event event; unsigned int automatic,retries;};
#define GS_RUNNING "{\"ok\":true,\"state\":\"running\",\"dnsVerified\":false,"
#define GS_ORIGIN "\"startSource\":\"%s\",\"retries\":%u,"
#define GS_ACTIVITY "\"activity\":%u,\"lastSuccess\":%lld}"
#define GS_EXHAUSTED "{\"ok\":true,\"state\":\"stopped\",\"dnsVerified\":false,\"settings\":\"ready\"," GS_ORIGIN "\"exitReason\":\"exhausted\"}"

static inline int gs_ddns_socket(int server){
    static const struct sockaddr_un addr={.sun_family=AF_UNIX,.sun_path="\0gs7.ddns.v1"};
    socklen_t len=offsetof(struct sockaddr_un,sun_path)+sizeof("\0gs7.ddns.v1")-1;
    int fd=socket(AF_UNIX,SOCK_SEQPACKET|SOCK_CLOEXEC|SOCK_NONBLOCK,0);
    if(fd<0)return -1;
    if(server?(!bind(fd,(const struct sockaddr *)&addr,len)&&!listen(fd,4)):!connect(fd,(const struct sockaddr *)&addr,len))return fd;
    int err=errno;close(fd);errno=err;return -1;
}

static inline int gs_ddns_root_peer(int fd){
    /* Linux SO_PEERCRED layout, also in translation units without _GNU_SOURCE. */
    struct {pid_t pid;uid_t uid;gid_t gid;} id;
    socklen_t n=sizeof(id);
    return !getsockopt(fd,SOL_SOCKET,SO_PEERCRED,&id,&n)&&n==sizeof(id)&&id.uid==0&&id.pid>0;
}

static inline int gs_ddns_readable(int fd,int delay){
    struct pollfd p={.fd=fd,.events=POLLIN};
    return poll(&p,1,delay)>0&&(p.revents&POLLIN);
}

/* A single bounded query. MSG_TRUNC reports the original packet length, so
 * neither a partial event nor a longer message with a valid prefix passes. */
static inline int gs_ddns_activity(int fd,FILE *out){
    struct gs_run_event run={0};
    if(!gs_ddns_root_peer(fd)||send(fd,"?",1,MSG_NOSIGNAL)!=1||
       !gs_ddns_readable(fd,700))return -1;
    ssize_t n=recv(fd,&run,sizeof(run),MSG_TRUNC);
    if((n!=sizeof(run.event)&&n!=sizeof(run))||run.automatic>1||run.retries>2||
       run.event.kind>5||run.event.success<0||run.event.success>253402300799LL)return -1;
    fputs(GS_RUNNING,out);
    if(n==sizeof(run))fprintf(out,GS_ORIGIN,run.automatic?"auto":"manual",run.retries);
    fprintf(out,GS_ACTIVITY,run.event.kind,run.event.success);
    return 0;
}
#endif
