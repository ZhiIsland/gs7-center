#ifndef GS_MEMRUN_H
#define GS_MEMRUN_H
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stddef.h>
#include <string.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#ifdef __linux__
#include <sys/syscall.h>
#include <sys/prctl.h>
#include <grp.h>
#include <sys/resource.h>

/* Child only. Preserve stricter inherited limits and never raise a ceiling. */
static int gs_mem_limit(int resource,rlim_t ceiling){
 struct rlimit r;
 if(getrlimit(resource,&r))return -1;
 if(r.rlim_cur>ceiling)r.rlim_cur=ceiling;
 r.rlim_max=r.rlim_cur;
 return setrlimit(resource,&r);
}

static int gs_mem_identity(void){
 if(prctl(PR_SET_NO_NEW_PRIVS,1UL,0UL,0UL,0UL))return -1;
 if(geteuid()==0&&(setgroups(0,NULL)||setgid(65534)||setuid(65534)))return -1;
 return getuid()==0||geteuid()==0||getgid()==0||getegid()==0?-1:0;
}

static int gs_mem_restrict(void){
 return gs_mem_identity()||
        gs_mem_limit(RLIMIT_CORE,0)||gs_mem_limit(RLIMIT_FSIZE,0)||
        gs_mem_limit(RLIMIT_NOFILE,32)||gs_mem_limit(RLIMIT_AS,32UL*1024*1024);
}
#endif

/* Only for the pinned, verified script. This is not a shell sandbox. */
static long long gs_mem_ms(void){
 struct timespec ts;
 if(clock_gettime(CLOCK_MONOTONIC,&ts))return -1;
 return (long long)ts.tv_sec*1000+ts.tv_nsec/1000000;
}

static int gs_mem_parse(const char *s,size_t len,unsigned long values[4]){
 unsigned long tmp[4]={0};
 size_t i=0;
 int k;
 for(k=0;k<4;k++){
  size_t start=i;
  while(i<len&&s[i]>='0'&&s[i]<='9'){
   unsigned long digit=(unsigned long)(s[i++]-'0');
   if(tmp[k]>(ULONG_MAX-digit)/10)return -1;
   tmp[k]=tmp[k]*10+digit;
  }
  if(i==start||i==len||s[i++]!=(k==3?'\n':' '))return -1;
 }
 if(i!=len)return -1;
 memcpy(values,tmp,sizeof(tmp));
 return 0;
}

static void gs_mem_child(int fd,int output,long limit){
 struct sigaction def;
 sigset_t empty;
 char *const args[]={"sh","-s",NULL};
 char *const env[]={"PATH=/usr/bin:/bin",NULL};
 int i,errfd;
 if(setpgid(0,0)||chdir("/"))_exit(126);
 if(dup2(fd,0)<0||dup2(output,1)<0||fcntl(0,F_SETFD,0)<0||fcntl(1,F_SETFD,0)<0)_exit(126);
 errfd=open("/dev/null",O_WRONLY);
 if(errfd<0||dup2(errfd,2)<0)_exit(126);
#ifdef SYS_close_range
 if(syscall(SYS_close_range,3u,~0u,0u)<0)
#endif
 {
  for(i=3;i<limit;i++)if(close(i)<0&&errno!=EBADF)_exit(126);
 }
#ifdef __linux__
 /* Apply after closing inherited descriptors using the original limit. */
 if(gs_mem_restrict())_exit(126);
#endif
 memset(&def,0,sizeof(def));
 def.sa_handler=SIG_DFL;
 sigemptyset(&def.sa_mask);
 for(i=1;i<NSIG;i++){
  if(i!=SIGKILL&&i!=SIGSTOP&&sigaction(i,&def,NULL)&&errno!=EINVAL)_exit(126);
 }
 sigemptyset(&empty);
 if(sigprocmask(SIG_SETMASK,&empty,NULL))_exit(126);
 execve("/bin/sh",args,env);
 _exit(127);
}

static int gs_memrun(int fd,unsigned long values[4]){
 int p[2],status,rc=-1,eof=0;
 long limit=sysconf(_SC_OPEN_MAX);
 long long start=gs_mem_ms(),now;
 sigset_t all,old,held;
 pid_t pid;
 char buf[96];
 size_t used=0;
 if(fd<0||!values||start<0||limit<3||limit>INT_MAX||pipe(p))return -1;
 sigfillset(&all);
 if(fcntl(p[0],F_SETFL,O_NONBLOCK)<0||sigprocmask(SIG_SETMASK,&all,&old)){
  close(p[0]);close(p[1]);return -1;
 }
 pid=fork();
 if(pid==0)gs_mem_child(fd,p[1],limit);
 close(p[1]);
 if(pid<0)goto done;
 /* Keep httpd's chld_reap out of waitpid until our child has been collected. */
 held=old;
 sigaddset(&held,SIGCHLD);
 if(sigprocmask(SIG_SETMASK,&held,NULL))goto stop;
 while((now=gs_mem_ms())>=0&&now-start<1500){
  if(eof){
   pid_t r=waitpid(pid,&status,WNOHANG);
   if(r==pid){
    if(WIFEXITED(status)&&WEXITSTATUS(status)==0)rc=gs_mem_parse(buf,used,values);
    goto done;
   }
   if(r<0&&errno!=EINTR)goto done;
   poll(NULL,0,2);
  }else{
   struct pollfd f={p[0],POLLIN,0};
   int ready=poll(&f,1,(int)(1500-(now-start)));
   ssize_t n;
   if(ready<0&&errno==EINTR)continue;
   if(ready<=0||(f.revents&(POLLNVAL|POLLERR)))break;
   n=read(p[0],buf+used,sizeof(buf)-used);
   if(n<0){
    if(errno==EINTR||errno==EAGAIN)continue;
    break;
   }
   if(n==0)eof=1;
   used+=(size_t)n;
   if(used==sizeof(buf))break;
  }
 }
stop:
 /* Kill the private group and cover the race before setpgid. Never block
    httpd waiting for a stuck task. Its normal handler can reap late exits. */
 kill(-pid,SIGKILL);
 kill(pid,SIGKILL);
 while((now=gs_mem_ms())>=0&&now-start<1650){
  pid_t r=waitpid(pid,NULL,WNOHANG);
  if(r==pid||(r<0&&errno!=EINTR))break;
  poll(NULL,0,2);
 }
done:
 close(p[0]);
 sigprocmask(SIG_SETMASK,&old,NULL);
 return rc;
}
#endif
