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
    struct gs_event event={0};
    if(!gs_ddns_root_peer(fd)||send(fd,"?",1,MSG_NOSIGNAL)!=1||
       !gs_ddns_readable(fd,700)||recv(fd,&event,sizeof(event),MSG_TRUNC)!=sizeof(event)||
       event.kind>5||event.success<0||event.success>253402300799LL)return -1;
    fprintf(out,"{\"ok\":true,\"state\":\"running\",\"dnsVerified\":false,\"activity\":%u,\"lastSuccess\":%lld}",event.kind,event.success);
    return 0;
}
#endif
