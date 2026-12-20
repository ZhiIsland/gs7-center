#ifndef GS_SMART_FIXTURE_H
#define GS_SMART_FIXTURE_H
/* Loopback-only synthetic A/AAAA responder. The supervisor arms a single test
 * label over a private socketpair. No recursive lookup or domain input. */
#include <sys/timerfd.h>
#define SMART_FIXTURE_UID 48735
#define FILTER_FIXTURE_UID 48736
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
    memcmp(data+29,"\007invalid\000\000",10)||memcmp(data+40,"\0\1",2)||
    (data[39]!=1&&(!filter_mode||data[39]!=28)))return;
 /* Only a single question with an optional EDNS OPT record. */
 if(data[11]==0){if(n!=42)return;}
 else if(data[11]!=1||n<53||memcmp(data+42,"\0\0\051",3)||
         n!=53+data[51]*256+data[52])return;
 if(*hits<2)++*hits;
 memcpy(data+2,"\201\200\0\1\0\1\0\0\0\0",10);
 memcpy(data+42,"\300\014\0\1\0\1\0\0\0\036\0\4",12);
 int ipv6=data[39]==28;
 data[45]=data[39];
 data[53]=ipv6?16:4;
 memcpy(data+54,ipv6?answer6:answer4,data[53]);
 (void)sendto(fd,data,54+data[53],MSG_DONTWAIT,(void *)&peer,size);
}

static void smart_fixture(int control,pid_t parent){
 if(chdir("/")||gs_close_inherited(sysconf(_SC_OPEN_MAX),control,-1,-1)||
    smart_drop(filter_mode?FILTER_FIXTURE_UID:SMART_FIXTURE_UID,parent))_exit(126);
 int fd=socket(AF_INET,SOCK_DGRAM|SOCK_NONBLOCK|SOCK_CLOEXEC,0);
 struct sockaddr_in addr=smart_loopback();
 addr.sin_port=htons(upstream_port());
 if(fd<0||bind(fd,(void *)&addr,sizeof(addr))){
  smart_send(control,errno==EADDRINUSE?CONFLICT:UNAVAILABLE);
  _exit(1);
 }
 smart_send(control,TRIAL);
 struct pollfd events[]={{control,POLLIN,0},{fd,POLLIN,0}};
 char name[17]={0},token[17]={0};
 unsigned char hits=0;
 while(poll(events,2,-1)>0){
  if(events[0].revents&~POLLIN||events[1].revents&~POLLIN)break;
  if(events[1].revents&POLLIN)smart_answer(fd,name,&hits);
  if(events[0].revents&POLLIN){
   char cmd[18]={0};
   ssize_t n=recv(control,cmd,sizeof(cmd),0);
   int blocked=filter_mode&&n==17&&cmd[16]=='B';
   if((n==16||blocked)&&strspn(cmd,"0123456789abcdef")==16){
    memcpy(name,blocked?filter_alias:cmd,16);
    memcpy(token,cmd,16);
    hits=0;
    token[16]='R';
    if(send(control,token,17,MSG_NOSIGNAL|MSG_DONTWAIT)!=17)break;
   }else if(n==1&&cmd[0]=='?'&&name[0]){
    token[16]=(char)hits;
    if(send(control,token,17,MSG_NOSIGNAL|MSG_DONTWAIT)!=17)break;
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

static int filter_health(int control){
 /* Only the synthetic alias may be queried. Verify a negative SOA locally
  * and zero upstream requests, then one successful upstream answer. */
 for(int ipv6=0;ipv6<=1;ipv6++){
  for(int blocked=1;blocked>=0;blocked--){
   /* Repeated negative queries share an alias, never the acknowledgement ID. */
   char token[17];
   if(!smart_name(token))return 0;
   if(blocked)token[16]='B';
   int size=blocked?17:16;
   if(send(control,token,size,MSG_NOSIGNAL|MSG_DONTWAIT)!=size||!smart_ack(control,token,'R'))return 0;
   int answered=smart_probe(ipv6,blocked?filter_alias:token,ipv6,blocked);
   smart_send(control,'?');
   if(!smart_ack(control,token,blocked?0:1)||!answered)return 0;
  }
 }
 return 1;
}

static int smart_health(int control){
 if(filter_mode)return filter_health(control);
 char name[17];
 if(!smart_name(name))return 0;
 if(control<0)return smart_probe(0,name,0,0)&&smart_name(name)&&smart_probe(1,name,0,0);
 if(send(control,name,16,MSG_NOSIGNAL|MSG_DONTWAIT)!=16||!smart_ack(control,name,'R'))return 0;
 /* Leave the in-flight request coalescing window before repeating over TCP. */
 int answered=smart_probe(0,name,0,0);
 if(answered){
  usleep(180000);
  answered=smart_probe(1,name,0,0);
 }
 smart_send(control,'?');
 return smart_ack(control,name,1)&&answered;
}
#endif
