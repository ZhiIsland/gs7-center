#ifndef GS_SMART_SERVICE_H
#define GS_SMART_SERVICE_H
/* E3 loopback cache and filtering trials. No resolver configuration or user-supplied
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
#define SMART_FILTER_UID 48734
#define SMART_FILTER_PORT 15455
#define SMART_FILTER_UPSTREAM 15456
/* Each command runs in a new process. Set once before any fork. */
static int filter_mode;
static int service_port(void){return filter_mode?SMART_FILTER_PORT:SMART_PORT;}
static int upstream_port(void){return filter_mode?SMART_FILTER_UPSTREAM:SMART_UPSTREAM;}
static uid_t service_uid(void){return filter_mode?SMART_FILTER_UID:SMART_UID;}
#define SMART_TEXT_(x) #x
#define SMART_TEXT(x) SMART_TEXT_(x)
_Static_assert(SMART_PORT!=SMART_UPSTREAM && SMART_UPSTREAM!=53,"invalid test upstream");
static const char filter_config[]=
 "bind 127.0.0.1:" SMART_TEXT(SMART_FILTER_PORT) "\n"
 "bind-tcp 127.0.0.1:" SMART_TEXT(SMART_FILTER_PORT) "\n"
 "server 127.0.0.1:" SMART_TEXT(SMART_FILTER_UPSTREAM) "\n"
 "cache-size 0\ncache-persist no\nprefetch-domain no\nserve-expired no\n"
 "dualstack-ip-selection no\nspeed-check-mode none\nlog-level off\naudit-enable no\n";
static const char smart_config[]=
 "bind 127.0.0.1:" SMART_TEXT(SMART_PORT) "\n"
 "bind-tcp 127.0.0.1:" SMART_TEXT(SMART_PORT) "\n"
 "server 127.0.0.1:" SMART_TEXT(SMART_UPSTREAM) "\n"
 "cache-size 128\ncache-persist no\nprefetch-domain no\nserve-expired no\n"
 "dualstack-ip-selection no\nspeed-check-mode none\nlog-level off\naudit-enable no\n";

enum smart_state { STOPPED, RUNNING, DEGRADED, TRIAL, TRIAL_FAILED, CONFLICT, INVALID_PACKAGE, UNAVAILABLE };
static const struct sockaddr_un smart_addr={.sun_family=AF_UNIX,.sun_path="\0gs7.smart.test.v1"};
static const struct sockaddr_un filter_addr={.sun_family=AF_UNIX,.sun_path="\0gs7.filter.test.v1"};
#define FILTER_ADDR_LEN (offsetof(struct sockaddr_un,sun_path)+sizeof("\0gs7.filter.test.v1")-1)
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
 struct sockaddr_in a={.sin_family=AF_INET,.sin_port=htons(service_port()),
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
static const unsigned char answer4[4]={192,0,2,42};
static const unsigned char answer6[16]={0x20,1,0x0d,0xb8,0,0,0,0,0,0,0,0,0,0,0,0x27};
static int blocked_answer(const unsigned char *r,size_t n){
 /* SmartDNS address /name/# answers with negative SOA, never an IP. */
 if(((r[3]&15)!=0&&(r[3]&15)!=3)||memcmp(r+6,"\0\0\0\1",4))return 0;
 size_t i=42;
 while(i<n&&r[i]&&r[i]<64)i+=1+r[i];
 if(i>=n)return 0;
 if(!r[i])i++;
 else if((r[i]&0xc0)==0xc0)i+=2;
 else return 0;
 if(i+10>n||memcmp(r+i,"\0\6\0\1",4))return 0;
 size_t len=256*r[i+8]+r[i+9];
 return len>=22&&i+10+len<=n;
}
static int smart_probe(int stream,const char name[17],int ipv6,int blocked){
 unsigned char q[44]={0,42,0x47,0x53,1,0,0,1,0,0,0,0,0,0,16};
 memcpy(q+15,name,16);
 memcpy(q+31,"\007invalid\000\000\001\000\001",13);
 q[41]=ipv6?28:1;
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
  if(expected<42||expected>(int)sizeof(reply))goto done;
 }
 ssize_t n=recv(fd,reply,expected,stream?MSG_WAITALL:0);
 if(n<42||(stream&&n!=expected)||memcmp(reply,q+2,2)||
    (reply[2]&0x82)!=0x80||memcmp(reply+4,"\0\1",2)||memcmp(reply+12,q+14,30))goto done;
 if(blocked){ok=blocked_answer(reply,(size_t)n);goto done;}
 int len=ipv6?16:4;
 ok=n>=54+len&&!(reply[3]&15)&&!memcmp(reply+6,"\0\1",2)&&
    !memcmp(reply+42,"\300\014",2)&&!memcmp(reply+44,q+40,4)&&
    !reply[52]&&reply[53]==len&&!memcmp(reply+54,ipv6?answer6:answer4,len);
done:
 close(fd);
 return ok;
}
#endif
