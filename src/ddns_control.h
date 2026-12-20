/* Local HTTPS management only. The only variable payload goes to stdin. */
#if defined(__linux__) && defined(GS_DDNS_WEB)
#include "ddns_ipc.h"
#include <sys/socket.h>
#include <sys/wait.h>
#include <signal.h>
#include <time.h>
#ifndef GS_DDNS_CTL
#define GS_DDNS_CTL "/usr/sbin/gs7-ddns-install"
#endif

static int gs_ddns_command(FILE *out,const char *request){
 const char *action=NULL,*data="";
 char reply[160]={0};
 int pair[2],async=0,i,rc;
 ssize_t n;
 pid_t child;
 long maxfd;
 struct pollfd event;
 if(!GS_DDNS_WEB)return -1;
#ifndef GS_TEST_DDNS_LEGACY_STATUS
 /* Keep the stopped-state file inspection in the helper. A busy, untrusted
  * or malformed peer must never trigger a second query or a fallback. */
 if(!strcmp(request,"status")){
  if(geteuid()!=0||getuid()!=0)return -1;
  int fd=gs_ddns_socket(0);
  if(fd>=0){
   int result=gs_ddns_activity(fd,out);
   close(fd);
   return result;
  }
  if(errno!=ECONNREFUSED)return -1;
 }
#endif
 if(!strcmp(request,"auto-status")||!strcmp(request,"auto-enable")||!strcmp(request,"auto-disable"))
  action=request;
 else if(!strcmp(request,"start")||!strcmp(request,"stop")){
  action=request;async=1;
 }else if(!strcmp(request,"status")||!strcmp(request,"clear")||!strcmp(request,"remove"))action=request;
 else if(!strncmp(request,"configure\n",10)&&request[10]&&strlen(request+10)<768){
  data=request+10;action="configure";
 }else return -1;
 maxfd=sysconf(_SC_OPEN_MAX);
 if(maxfd<3||maxfd>1048576||socketpair(AF_UNIX,SOCK_STREAM|SOCK_CLOEXEC,0,pair))return -1;
 if(*data&&send(pair[0],data,strlen(data),MSG_NOSIGNAL)!=(ssize_t)strlen(data)){
  close(pair[0]);close(pair[1]);return -1;
 }
 shutdown(pair[0],SHUT_WR);
 child=fork();
 if(!child){
  char *const args[]={GS_DDNS_CTL,(char *)action,NULL};
  char *const env[]={"PATH=/usr/bin:/bin",NULL};
  sigset_t mask;
  int nullfd=open("/dev/null",O_RDWR);
  if(nullfd<0||dup2(pair[1],0)<0||dup2(async?nullfd:pair[1],1)<0||dup2(nullfd,2)<0)_exit(126);
  if(gs_close_inherited(maxfd,-1,-1,-1))_exit(126);
  sigemptyset(&mask);sigprocmask(SIG_SETMASK,&mask,NULL);
  for(i=1;i<NSIG;i++)signal(i,SIG_DFL);
  execve(GS_DDNS_CTL,args,env);
  _exit(127);
 }
 close(pair[1]);
 if(child<0){close(pair[0]);return -1;}
 if(async){
  close(pair[0]);
  fputs("{\"ok\":true,\"state\":\"queued\",\"dnsVerified\":false}",out);
  return 0;
 }
 event.fd=pair[0];event.events=POLLIN;event.revents=0;
 {
  struct timespec start,now;
  n=0;
  if(clock_gettime(CLOCK_MONOTONIC,&start)==0){
   while((size_t)n<sizeof(reply)-1&&!clock_gettime(CLOCK_MONOTONIC,&now)){
    int left=900-(int)((now.tv_sec-start.tv_sec)*1000+(now.tv_nsec-start.tv_nsec)/1000000);
    ssize_t got;
    if(left<=0)break;
    rc=poll(&event,1,left);
    if(rc<0&&errno==EINTR)continue;
    if(rc<=0)break;
    got=recv(pair[0],reply+n,sizeof(reply)-1-n,MSG_DONTWAIT);
    if(got<0&&(errno==EINTR||errno==EAGAIN))continue;
    if(got<=0)break;
    n+=got;
    if(reply[n-1]=='\n')break;
   }
  }
 }
 close(pair[0]);
 waitpid(child,NULL,WNOHANG);
 if(n<=0||reply[n-1]!='\n'||memchr(reply,0,n))return -1;
 if(!strncmp(action,"auto-",5)){
  if(strcmp(action,"auto-disable")&&!strcmp(reply,"{\"ok\":true,\"autoEnabled\":true}\n")){
   fputs("{\"ok\":true,\"autoEnabled\":true}",out);return 0;
  }
  if(strcmp(action,"auto-enable")&&!strcmp(reply,"{\"ok\":true,\"autoEnabled\":false}\n")){
   fputs("{\"ok\":true,\"autoEnabled\":false}",out);return 0;
  }
  return -1;
 }
 if(!strcmp(action,"remove")){
  if(strcmp(reply,"{\"ok\":true,\"state\":\"absent\",\"changed\":true}\n")&&
     strcmp(reply,"{\"ok\":true,\"state\":\"absent\",\"changed\":false}\n"))return -1;
  fputs("{\"ok\":true,\"state\":\"absent\"}",out);
  return 0;
 }
 /* Never reflect helper output, config bytes or a diagnostic string. */
 {
  unsigned int code;
  long long last;
  int end=0;
  if(!strcmp(action,"status")&&sscanf(reply,"{\"ok\":true,\"state\":\"running\",\"dnsVerified\":false,\"activity\":%u,\"lastSuccess\":%lld}%n",&code,&last,&end)==2&&
     end==n-1&&code<=5&&last>=0&&last<=253402300799LL){
   fprintf(out,"{\"ok\":true,\"state\":\"running\",\"dnsVerified\":false,\"activity\":%u,\"lastSuccess\":%lld}",code,last);
   return 0;
  }
  /* Only a stopped status query can disclose the settings category.
   * Match the whole fixed response, never a prefix or an arbitrary field. */
  if(!strcmp(action,"status")){
   const char *sources[]={"manual","auto"};
   for(i=0;i<2;i++){
    char expected[160];
    snprintf(expected,sizeof(expected),GS_EXHAUSTED "\n",sources[i],2U);
    if(!strcmp(reply,expected)){fputs(expected,out);return 0;}
    /* The service may start after the socket probe but before the helper
     * runs. Accept only canonical, bounded values even in that race. */
    for(unsigned retry=0;retry<=2;retry++){
     int len=snprintf(expected,sizeof(expected),GS_RUNNING GS_ORIGIN,sources[i],retry);
     if(len<=0||len>=n||memcmp(reply,expected,len))continue;
     if(sscanf(reply+len,"\"activity\":%1u,\"lastSuccess\":%12lld}%n",&code,&last,&end)==2&&
        end==n-len-1&&code<=5&&last>=0&&last<=253402300799LL){
      snprintf(expected+len,sizeof(expected)-len,GS_ACTIVITY "\n",code,last);
      if(!strcmp(reply,expected)){expected[n-1]=0;fputs(expected,out);return 0;}
     }
    }
   }
   const char *settings[]={"missing","ready","invalid"};
   for(i=0;i<3;i++){
    char expected[112];
    snprintf(expected,sizeof(expected),"{\"ok\":true,\"state\":\"stopped\",\"dnsVerified\":false,\"settings\":\"%s\"}\n",settings[i]);
    if(!strcmp(reply,expected)){fputs(expected,out);return 0;}
   }
  }
  const char *states[]={"running","stopped","configured","cleared"};
  const char *commands[]={"status","status","configure","clear"};
  for(i=0;i<4;i++){
   char expected[96];
   if(strcmp(action,commands[i]))continue;
   snprintf(expected,sizeof(expected),"{\"ok\":true,\"state\":\"%s\",\"dnsVerified\":false}\n",states[i]);
   if(!strcmp(reply,expected)){fputs(expected,out);return 0;}
  }
 }
 return -1;
}
#endif
