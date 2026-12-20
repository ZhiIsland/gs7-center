#define _GNU_SOURCE
#include <grp.h>
#include <signal.h>
#include <stdlib.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/signalfd.h>
#include <sys/wait.h>
#include "smart_files.h"
#include "smart_service.h"
#include "child_fds.h"
#include "filter_rules.h"
#include <openssl/rand.h>

/* Never write user domains into the runtime directory or a DNS packet.
 * Derive one ephemeral test alias per checked rule with a fresh nonce.
 * Keep the store locked so an edit cannot invalidate an active trial. */
static char filter_alias[17];
static int load_aliases(char aliases[16][17],unsigned *count){
 struct gs_filter_snapshot snapshot={0};
 int lock=gs_filter_acquire(&snapshot);
 if(lock<0)return -1;
 unsigned char input[32+128],hash[EVP_MAX_MD_SIZE];
 unsigned int n;
 int ok=snapshot.count>0&&snapshot.count<=16&&RAND_bytes(input,32)==1;
 for(unsigned i=0;ok&&i<snapshot.count;i++){
  size_t length=strnlen(snapshot.rules[i],128);
  if(!length||length>=128){ok=0;break;}
  memcpy(input+32,snapshot.rules[i],length);
  if(EVP_Digest(input,32+length,hash,&n,EVP_sha256(),NULL)!=1||n!=32){ok=0;break;}
  for(int j=0;j<8;j++)snprintf(aliases[i]+2*j,3,"%02x",hash[j]);
 }
 *count=snapshot.count;
 OPENSSL_cleanse(&snapshot,sizeof(snapshot));
 OPENSSL_cleanse(input,sizeof(input));
 if(!ok){close(lock);errno=EPERM;return -1;}
 memcpy(filter_alias,aliases[0],sizeof(filter_alias));
 return lock;
}

/* Only the supervisor holds the flash lock. Stage a second verified copy
 * on tmpfs so the unprivileged loader needs no access to /jffs. */
static int stage_files(int flash,int dir,char aliases[16][17],unsigned count){
 struct statfs fs;
 if(fstatfs(dir,&fs)||(unsigned long)fs.f_type!=0x01021994UL)return -1;
 for(int i=0;i<3;i++){
  const struct smart_part *p=&smart_parts[i];
  int in=openat(flash,p->name,O_RDONLY|O_NONBLOCK|O_NOFOLLOW|O_CLOEXEC);
  if(in<0)return -1;
  int out=openat(dir,p->name,O_CREAT|O_EXCL|O_WRONLY|O_CLOEXEC,p->mode);
  if(out<0){close(in);return -1;}
  char buf[32768];
  size_t left=p->bytes;
  while(left){
   ssize_t n=read(in,buf,sizeof(buf));
   if(n<=0 || (size_t)n>left || write(out,buf,n)!=n)break;
   left-=n;
  }
  close(in);
  if(close(out)||left)return -1;
 }
 if(smart_verify(dir))return -1;
 int fd=openat(dir,"cache.conf",O_CREAT|O_EXCL|O_WRONLY|O_CLOEXEC,0400);
 if(fd<0)return -1;
 const char *config=filter_mode?filter_config:smart_config;
 int ok=write(fd,config,strlen(config))==(ssize_t)strlen(config);
 for(unsigned i=0;ok&&i<count;i++){
  char line[64];
  int len=snprintf(line,sizeof(line),"address /%s.invalid/#\n",aliases[i]);
  ok=len>0&&len<(int)sizeof(line)&&write(fd,line,len)==len;
 }
 if(close(fd)||!ok)return -1;
 for(int i=0;i<3;i++)
  if(fchmodat(dir,smart_parts[i].name,i==2?0444:0555,0))return -1;
 return fchmodat(dir,"cache.conf",0444,0)||fchown(dir,0,service_uid())||fchmod(dir,0710)?-1:0;
}

static int smart_drop(uid_t uid,pid_t parent){
 sigset_t mask;
 sigemptyset(&mask);
 struct rlimit core={0,0},mem;
 if(getrlimit(RLIMIT_AS,&mem))return -1;
 if(mem.rlim_cur>(128UL<<20))mem.rlim_cur=128UL<<20;
 mem.rlim_max=mem.rlim_cur;
 return sigprocmask(SIG_SETMASK,&mask,NULL)||setrlimit(RLIMIT_CORE,&core)||
    setrlimit(RLIMIT_AS,&mem)||prctl(PR_SET_NO_NEW_PRIVS,1UL,0UL,0UL,0UL)||
    setgroups(0,NULL)||setgid(uid)||setuid(uid)||
    prctl(PR_SET_PDEATHSIG,SIGKILL)||getppid()!=parent;
}

#include "smart_fixture.h"

static void run_cache(int dir,pid_t parent){
 if(fchdir(dir)||gs_close_inherited(sysconf(_SC_OPEN_MAX),-1,-1,-1)||
    smart_drop(service_uid(),parent))_exit(126);
 char *const args[]={"./libc.so","--library-path",".","./smartdns","-f","-p","-","-c","./cache.conf",NULL};
 char *const env[]={"HOME=.",NULL};
 execve(args[0],args,env);
 _exit(127);
}

static int finish_cache(pid_t child){
 /* Only signal our own unreaped child. A caller can never supply a PID. */
 if(child<=0)return 0;
 kill(child,SIGTERM);
 for(int i=0;i<40;i++){
  pid_t rc=waitpid(child,NULL,WNOHANG);
  if(rc==child)return 0;
  if(rc<0&&errno!=EINTR)return -1;
  usleep(25000);
 }
 kill(child,SIGKILL);
 return waitpid(child,NULL,0)==child?0:-1;
}

static void supervise(int server,int reply,int trial){
 char path[48];
 strcpy(path,filter_mode?"/tmp/.gs7-filter.XXXXXX":"/tmp/.gs7-cache.XXXXXX");
 char aliases[16][17];
 unsigned count=0;
 int rules=-1;
 int status=UNAVAILABLE,dir=-1,flash=-1,sigfd=-1,created=0;
 int control=-1,timer=-1;
 pid_t child=-1,fixture=-1,parent=getpid();
 sigset_t mask;
 sigemptyset(&mask);
 sigaddset(&mask,SIGCHLD);
 sigaddset(&mask,SIGTERM);
 sigaddset(&mask,SIGINT);
 /* A paused child is unhealthy, not dead. Reap both on actual exit. */
 struct sigaction action={.sa_handler=SIG_DFL,.sa_flags=SA_NOCLDSTOP};
 sigemptyset(&action.sa_mask);
 if(sigaction(SIGCHLD,&action,NULL)||setsid()<0||sigprocmask(SIG_SETMASK,&mask,NULL)||
    (sigfd=signalfd(-1,&mask,SFD_CLOEXEC))<0)goto done;
 if(!smart_free(SOCK_DGRAM,service_port())||!smart_free(SOCK_STREAM,service_port())||
    (trial&&!smart_free(SOCK_STREAM,upstream_port()))){status=CONFLICT;goto done;}
 if(trial&&(timer=smart_timer())<0)goto done;
 flash=smart_open_verified();
 if(flash<0){status=INVALID_PACKAGE;goto done;}
 if(filter_mode&&(rules=load_aliases(aliases,&count))<0){
  status=errno==EWOULDBLOCK?CONFLICT:INVALID_PACKAGE;
  goto done;
 }
 if(!mkdtemp(path))goto done;
 created=1;
 dir=open(path,SMART_DIRECTORY);
 if(dir<0||stage_files(flash,dir,aliases,count))goto done;
 if(trial){
  int pair[2];
  if(socketpair(AF_UNIX,SOCK_SEQPACKET|SOCK_CLOEXEC,0,pair))goto done;
  fixture=fork();
  if(!fixture)smart_fixture(pair[1],parent);
  close(pair[1]);
  control=pair[0];
  if(fixture<0||!smart_wait(control,500))goto done;
  int result=smart_result(control);
  if(result!=TRIAL){if(result==CONFLICT)status=CONFLICT;goto done;}
 }
 child=fork();
 if(!child)run_cache(dir,parent);
 if(child<0)goto done;
 /* Fail closed on startup. A live process alone does not prove readiness. */
 int ready=0;
 for(int i=0;i<8;i++){
  if(smart_wait(sigfd,50)||(trial&&smart_wait(timer,0)))goto done;
  if(smart_health(control)){ready=1;break;}
 }
 if(!ready||smart_wait(sigfd,0)||(trial&&smart_wait(timer,0)))goto done;
 smart_send(reply,trial?TRIAL:RUNNING);
 close(reply);
 reply=-1;
 struct pollfd events[]={{server,POLLIN,0},{sigfd,POLLIN,0},{timer,POLLIN,0}};
 while(poll(events,3,-1)>0){
  if(events[2].revents||events[1].revents||events[0].revents!=POLLIN)break;
  int peer=accept4(server,NULL,NULL,SOCK_CLOEXEC|SOCK_NONBLOCK);
  if(peer<0)break;
  char op[2];
  if(smart_root_peer(peer)&&smart_wait(peer,200)&&recv(peer,op,2,0)==1){
   if(*op=='X'){reply=peer;status=STOPPED;break;}
   if(*op=='?'){
    int ok=smart_health(control)&&!smart_wait(sigfd,0);
    smart_send(peer,trial?(ok?TRIAL:TRIAL_FAILED):(ok?RUNNING:DEGRADED));
   }
  }
  close(peer);
 }
done:
 if(finish_cache(child))status=UNAVAILABLE;
 if(control>=0)close(control);
 if(finish_cache(fixture))status=UNAVAILABLE;
 if(dir>=0){
  fchmod(dir,0700);
  unlinkat(dir,"cache.conf",0);
  for(int i=0;i<3;i++)unlinkat(dir,smart_parts[i].name,0);
  close(dir);
 }
 if(created&&rmdir(path))status=UNAVAILABLE;
 if(rules>=0)close(rules);
 if(flash>=0)close(flash);
 close(server);
 if(reply>=0)smart_send(reply,status);
 _exit(0);
}

static int control(char op){
 const struct sockaddr_un *addr=filter_mode?&filter_addr:&smart_addr;
 socklen_t addr_len=filter_mode?FILTER_ADDR_LEN:SMART_ADDR_LEN;
 int fd=socket(AF_UNIX,SOCK_SEQPACKET|SOCK_CLOEXEC|SOCK_NONBLOCK,0);
 if(fd<0)return UNAVAILABLE;
 if(op!='S'&&op!='T'){
  if(connect(fd,(const void *)addr,addr_len))
   return errno==ECONNREFUSED?STOPPED:UNAVAILABLE;
  if(!smart_root_peer(fd))return UNAVAILABLE;
  smart_send(fd,op);
  return smart_result(fd);
 }
 if(bind(fd,(const void *)addr,addr_len))
  return errno==EADDRINUSE?CONFLICT:UNAVAILABLE;
 int pair[2];
 if(listen(fd,4)||socketpair(AF_UNIX,SOCK_SEQPACKET|SOCK_CLOEXEC,0,pair))return UNAVAILABLE;
 pid_t pid=fork();
 if(pid<0)return UNAVAILABLE;
 if(!pid){
  int null=open("/dev/null",O_RDWR);
  if(null<0||dup2(null,0)<0||dup2(null,1)<0||dup2(null,2)<0||
     gs_close_inherited(sysconf(_SC_OPEN_MAX),fd,pair[1],-1))_exit(126);
  supervise(fd,pair[1],op=='T');
 }
 close(fd);
 close(pair[1]);
 return smart_result(pair[0]);
}

int main(int argc,char **argv){
 if(getuid()||geteuid()||argc!=2){puts("{\"ok\":false,\"error\":\"denied\"}");return 1;}
 char op=!strcmp(argv[1],"trial")?'T':
#if !defined(GS_SMART_TRIAL_ONLY) || !GS_SMART_TRIAL_ONLY
         !strcmp(argv[1],"start")?'S':
#endif
         !strcmp(argv[1],"stop")?'X':!strcmp(argv[1],"status")?'?':0;
 if(!op){
  filter_mode=1;
  op=!strcmp(argv[1],"filter")?'T':!strcmp(argv[1],"filter-stop")?'X':!strcmp(argv[1],"filter-status")?'?':0;
 }
 if(!op){puts("{\"ok\":false,\"error\":\"usage\"}");return 2;}
 umask(077);
 static const char *const names[]={"stopped","running","degraded","trial","degraded","conflict","package","unavailable"};
 int result=control(op);
 if(filter_mode&&(result==TRIAL||result==TRIAL_FAILED))
  printf("{\"ok\":true,\"state\":\"%s\",\"filterVerified\":%s}\n",
         result==TRIAL?"filter":"degraded",result==TRIAL?"true":"false");
 else if(result==TRIAL||result==TRIAL_FAILED)
  printf("{\"ok\":true,\"state\":\"%s\",\"cacheVerified\":%s}\n",names[result],result==TRIAL?"true":"false");
 else if(result<=DEGRADED)printf("{\"ok\":true,\"state\":\"%s\"}\n",names[result]);
 else printf("{\"ok\":false,\"error\":\"%s\"}\n",names[result]);
 return result<=TRIAL_FAILED?0:1;
}
