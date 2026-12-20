#ifndef GS_SMART_FIXTURE_H
#define GS_SMART_FIXTURE_H
/* Loopback-only synthetic A responder. The supervisor arms a single test
 * label over a private socketpair. No recursive lookup or domain input. */
#include <sys/timerfd.h>
#define SMART_FIXTURE_UID 48735
#ifndef SMART_TRIAL_SECONDS
#define SMART_TRIAL_SECONDS 590
#endif
_Static_assert(SMART_TRIAL_SECONDS>0 && SMART_TRIAL_SECONDS<=590,"invalid trial lifetime");

static int smart_timer(void){
 int fd=timerfd_create(CLOCK_BOOTTIME,TFD_CLOEXEC);
 struct itimerspec duration={.it_value.tv_sec=SMART_TRIAL_SECONDS};
 if(fd<0)return -1;
 if(timerfd_settime(fd,0,&duration,NULL)){close(fd);return -1;}
 return fd;
}

static void smart_answer(int fd,const char name[17],unsigned char *hits){
 unsigned char data[1024];
 struct sockaddr_in peer={0};
 socklen_t size=sizeof(peer);
 ssize_t n=recvfrom(fd,data,sizeof(data),MSG_TRUNC,(void *)&peer,&size);
 if(!name[0]||size!=sizeof(peer)||peer.sin_family!=AF_INET||
    peer.sin_addr.s_addr!=htonl(INADDR_LOOPBACK)||n<42||n>(ssize_t)sizeof(data)||
    (data[2]&0xfe)||data[3]||memcmp(data+4,"\0\1\0\0\0\0\0",7)||
    data[12]!=16||memcmp(data+13,name,16)||
    memcmp(data+29,"\007invalid\000\000\001\000\001",13))return;
 /* Only a single question with an optional EDNS OPT record. */
 if(data[11]==0){if(n!=42)return;}
 else if(data[11]!=1||n<53||memcmp(data+42,"\0\0\051",3)||
         n!=53+data[51]*256+data[52])return;
 if(*hits<2)++*hits;
 memcpy(data+2,"\201\200\0\1\0\1\0\0\0\0",10);
 memcpy(data+42,"\300\014\0\1\0\1\0\0\0\036\0\4\300\0\2\052",16);
 (void)sendto(fd,data,58,MSG_DONTWAIT,(void *)&peer,size);
}

static void smart_fixture(int control,pid_t parent){
 if(chdir("/")||gs_close_inherited(sysconf(_SC_OPEN_MAX),control,-1,-1)||
    smart_drop(SMART_FIXTURE_UID,parent))_exit(126);
 int fd=socket(AF_INET,SOCK_DGRAM|SOCK_NONBLOCK|SOCK_CLOEXEC,0);
 struct sockaddr_in addr=smart_loopback();
 addr.sin_port=htons(SMART_UPSTREAM);
 if(fd<0||bind(fd,(void *)&addr,sizeof(addr))){
  smart_send(control,errno==EADDRINUSE?CONFLICT:UNAVAILABLE);
  _exit(1);
 }
 smart_send(control,TRIAL);
 struct pollfd events[]={{control,POLLIN,0},{fd,POLLIN,0}};
 char name[17]={0};
 unsigned char hits=0;
 while(poll(events,2,-1)>0){
  if(events[0].revents&~POLLIN||events[1].revents&~POLLIN)break;
  if(events[1].revents&POLLIN)smart_answer(fd,name,&hits);
  if(events[0].revents&POLLIN){
   char cmd[17]={0};
   ssize_t n=recv(control,cmd,sizeof(cmd),0);
   if(n==16&&strspn(cmd,"0123456789abcdef")==16){
    memcpy(name,cmd,sizeof(name));
    hits=0;
    cmd[16]='R';
    if(send(control,cmd,17,MSG_NOSIGNAL|MSG_DONTWAIT)!=17)break;
   }else if(n==1&&cmd[0]=='?'){
    name[16]=(char)hits;
    if(send(control,name,17,MSG_NOSIGNAL|MSG_DONTWAIT)!=17)break;
    name[0]=0;
   }else break;
  }
 }
 _exit(0);
}

static int smart_ack(int fd,const char *name,unsigned char expected){
 /* Discard any late acknowledgements left by a previously paused child. */
 unsigned char response[18];
 for(int i=0;i<8&&smart_wait(fd,200);i++){
  if(recv(fd,response,sizeof(response),0)!=17)return 0;
  if(!memcmp(response,name,16))return response[16]==expected;
 }
 return 0;
}

static int smart_health(int control){
 char name[17];
 if(!smart_name(name))return 0;
 if(control<0)return smart_probe(0,name)&&smart_name(name)&&smart_probe(1,name);
 if(send(control,name,16,MSG_NOSIGNAL|MSG_DONTWAIT)!=16||!smart_ack(control,name,'R'))return 0;
 /* Leave the in-flight request coalescing window before repeating over TCP. */
 int answered=smart_probe(0,name);
 if(answered){
  usleep(180000);
  answered=smart_probe(1,name);
 }
 smart_send(control,'?');
 return smart_ack(control,name,1)&&answered;
}
#endif
