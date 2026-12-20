#ifndef GS_SMART_SERVICE_H
#define GS_SMART_SERVICE_H
/* E3 loopback cache trial. No resolver configuration or user-supplied
 * names, addresses, paths, command lines or control ports. */
#include <arpa/inet.h>
#include <poll.h>
#include <stddef.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <time.h>
#define SMART_UID 48733
#define SMART_PORT 15453
#define SMART_UPSTREAM 15454
#define SMART_TEXT_(x) #x
#define SMART_TEXT(x) SMART_TEXT_(x)
_Static_assert(SMART_PORT!=SMART_UPSTREAM && SMART_UPSTREAM!=53,"invalid test upstream");
static const char smart_config[]=
 "bind 127.0.0.1:" SMART_TEXT(SMART_PORT) "\n"
 "bind-tcp 127.0.0.1:" SMART_TEXT(SMART_PORT) "\n"
 "server 127.0.0.1:" SMART_TEXT(SMART_UPSTREAM) "\n"
 "cache-size 128\ncache-persist no\nprefetch-domain no\nserve-expired no\n"
 "dualstack-ip-selection no\nspeed-check-mode none\nlog-level off\naudit-enable no\n";

enum smart_state { STOPPED, RUNNING, DEGRADED, TRIAL, TRIAL_FAILED, CONFLICT, INVALID_PACKAGE, UNAVAILABLE };
static const struct sockaddr_un smart_addr={.sun_family=AF_UNIX,.sun_path="\0gs7.smart.test.v1"};
#define SMART_ADDR_LEN (offsetof(struct sockaddr_un,sun_path)+sizeof("\0gs7.smart.test.v1")-1)

static int smart_root_peer(int fd){
 struct ucred peer;
 socklen_t size=sizeof(peer);
 return !getsockopt(fd,SOL_SOCKET,SO_PEERCRED,&peer,&size) && size==sizeof(peer) &&
        !peer.uid && peer.pid>0;
}
static int smart_wait(int fd,int timeout){
 struct pollfd item={fd,POLLIN,0};
 return poll(&item,1,timeout)==1 && (item.revents&POLLIN);
}
static int smart_result(int fd){
 unsigned char data[2];
 return smart_wait(fd,5000) && recv(fd,data,2,0)==1 && data[0]<=UNAVAILABLE ?
        data[0]:UNAVAILABLE;
}
static void smart_send(int fd,unsigned char state){
 (void)send(fd,&state,1,MSG_NOSIGNAL|MSG_DONTWAIT);
}
static struct sockaddr_in smart_loopback(void){
 struct sockaddr_in a={.sin_family=AF_INET,.sin_port=htons(SMART_PORT),
                        .sin_addr.s_addr=htonl(INADDR_LOOPBACK)};
 return a;
}
static int smart_free(int type,int port){
 int fd=socket(AF_INET,type|SOCK_CLOEXEC,0);
 if(fd<0)return 0;
 struct sockaddr_in a=smart_loopback();
 a.sin_port=htons(port);
 int ok=!bind(fd,(void *)&a,sizeof(a));
 close(fd);
 return ok;
}

/* The test upstream answers a fresh .invalid A query with TEST-NET-1.
 * Cache hits from a previous health check cannot conceal an outage. */
static int smart_name(char name[17]){
 static unsigned seq;

 struct timespec ts;
 if(clock_gettime(CLOCK_MONOTONIC,&ts))return 0;
 snprintf(name,17,"%08x%08x",(unsigned)ts.tv_sec,(unsigned)ts.tv_nsec+(++seq));
 return 1;
}
static int smart_probe(int stream,const char name[17]){
 unsigned char q[44]={0,42,0x47,0x53,1,0,0,1,0,0,0,0,0,0,16};
 memcpy(q+15,name,16);
 memcpy(q+31,"\007invalid\000\000\001\000\001",13);
 unsigned char reply[512],length[2];
 int fd=socket(AF_INET,(stream?SOCK_STREAM:SOCK_DGRAM)|SOCK_CLOEXEC,0);
 if(fd<0)return 0;
 struct timeval timeout={0,200000};
 struct sockaddr_in a=smart_loopback();
 int ok=0;
 if(setsockopt(fd,SOL_SOCKET,SO_RCVTIMEO,&timeout,sizeof(timeout)) ||
    setsockopt(fd,SOL_SOCKET,SO_SNDTIMEO,&timeout,sizeof(timeout)) ||
    connect(fd,(void *)&a,sizeof(a)) ||
    send(fd,q+(stream?0:2),stream?44:42,MSG_NOSIGNAL)!=(stream?44:42))goto done;
 int expected=sizeof(reply);
 if(stream){
  if(recv(fd,length,2,MSG_WAITALL)!=2)goto done;
  expected=length[0]*256+length[1];
  if(expected<58||expected>(int)sizeof(reply))goto done;
 }
 ssize_t n=recv(fd,reply,expected,stream?MSG_WAITALL:0);
 ok=n>=58 && (!stream||n==expected) && !memcmp(reply,q+2,2) &&
    (reply[2]&0x82)==0x80 && !(reply[3]&15) && !memcmp(reply+4,"\0\1\0\1",4) &&
    !memcmp(reply+12,q+14,30) && !memcmp(reply+42,"\300\014\0\1\0\1",6) &&
    !memcmp(reply+52,"\0\4\300\0\2\052",6);
done:
 close(fd);
 return ok;
}
#endif
