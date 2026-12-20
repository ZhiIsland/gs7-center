#include "child_fds.h"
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

#define GS_UPTIME_UID 48732
static int gs_diag_identity(int uptime){
 uid_t uid=uptime?GS_UPTIME_UID:65534;
 if(prctl(PR_SET_NO_NEW_PRIVS,1UL,0UL,0UL,0UL))return -1;
 if(geteuid()==0&&(setgroups(0,NULL)||setgid(uid)||setuid(uid)))return -1;
 if(uptime&&(getuid()!=uid||geteuid()!=uid||getgid()!=uid||getegid()!=uid||
             getgroups(0,NULL)!=0))return -1;
 return getuid()==0||geteuid()==0||getgid()==0||getegid()==0?-1:0;
}

static int gs_mem_restrict(int uptime){
 return gs_diag_identity(uptime)||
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

static int gs_mem_parse(const char *s,size_t len,unsigned long values[4],int uptime){
 unsigned long tmp[4]={0};
 size_t i=0;
 int k;
 int count=uptime?1:4;
 for(k=0;k<count;k++){
  size_t start=i;
  while(i<len&&s[i]>='0'&&s[i]<='9'){
   unsigned long digit=(unsigned long)(s[i++]-'0');
   if(tmp[k]>(ULONG_MAX-digit)/10)return -1;
   tmp[k]=tmp[k]*10+digit;
  }
  if(i==start||i==len||(uptime&&i-start>10)||s[i++]!=(k==count-1?'\n':' '))return -1;
 }
 if(i!=len)return -1;
 memcpy(values,tmp,sizeof(tmp));
 return 0;
}

static void gs_mem_child(int fd,int output,long limit,int uptime){
 struct sigaction def;
 sigset_t empty;
 char *const args[]={"sh","-s",NULL};
 char *const env[]={"PATH=/usr/bin:/bin",NULL};
 int i,errfd;
 if(setpgid(0,0)||chdir("/"))_exit(126);
 if(dup2(fd,0)<0||dup2(output,1)<0||fcntl(0,F_SETFD,0)<0||fcntl(1,F_SETFD,0)<0)_exit(126);
 errfd=open("/dev/null",O_WRONLY);
 if(errfd<0||dup2(errfd,2)<0)_exit(126);
 if(gs_close_inherited(limit,-1,-1,-1))_exit(126);
#ifdef __linux__
 /* Apply after closing inherited descriptors using the original limit. */
 if(gs_mem_restrict(uptime))_exit(126);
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

/* A private job descriptor, inherited only by this task's supervisor.
   No process identity is stored in the record or accepted from the API. */
struct gs_diag_control { int slot; off_t offset; };
#define GS_DIAG_UNREAPED (-2)
static int gs_diag_cancelled(const struct gs_diag_control *control){
 unsigned char flag=0;
 if(!control)return 0;
 return pread(control->slot,&flag,1,control->offset)!=1||flag!=0;
}

static int gs_diag_supervise(int fd,unsigned long values[4],int uptime,const struct gs_diag_control *control){
 int p[2],status,rc=-1,eof=0;
 long limit=sysconf(_SC_OPEN_MAX);
 long long start=gs_mem_ms(),now;
 sigset_t all,old,held;
 pid_t pid;
 char buf[96];
 size_t used=0;
 if(gs_diag_cancelled(control)||fd<0||!values||start<0||limit<3||limit>INT_MAX||pipe(p))return -1;
 sigfillset(&all);
 if(fcntl(p[0],F_SETFL,O_NONBLOCK)<0||sigprocmask(SIG_SETMASK,&all,&old)){
  close(p[0]);close(p[1]);return -1;
 }
 pid=fork();
 if(pid==0)gs_mem_child(fd,p[1],limit,uptime);
 close(p[1]);
 if(pid<0)goto done;
 /* Keep httpd's chld_reap out of waitpid until our child has been collected. */
 held=old;
 sigaddset(&held,SIGCHLD);
 if(sigprocmask(SIG_SETMASK,&held,NULL))goto stop;
 while((now=gs_mem_ms())>=0&&now-start<1500){
  if(gs_diag_cancelled(control))goto stop;
  if(eof){
   pid_t r=waitpid(pid,&status,WNOHANG);
   if(r==pid){
    if(WIFEXITED(status)&&WEXITSTATUS(status)==0)rc=gs_mem_parse(buf,used,values,uptime);
    goto done;
   }
   if(r<0&&errno!=EINTR)goto done;
   poll(NULL,0,2);
  }else{
   struct pollfd f={p[0],POLLIN,0};
   int timeout=(int)(1500-(now-start));
   if(control&&timeout>20)timeout=20;
   int ready=poll(&f,1,timeout);
   ssize_t n;
   if(ready<0&&errno==EINTR)continue;
   if(!ready&&control)continue;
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
 /* Only the direct parent can reach here. Confirm the child is still
    waitable without reaping it, so its PID cannot be recycled during stop. */
#ifdef __linux__
 if(control){
  /* Do not report cancellation without confirmation that the child exited. */
  rc=GS_DIAG_UNREAPED;
  siginfo_t info;
  int result;
  do result=waitid(P_PID,(id_t)pid,&info,WEXITED|WNOHANG|WNOWAIT);while(result&&errno==EINTR);
  if(result)goto done;
 }
#endif
 kill(-pid,SIGKILL);
 kill(pid,SIGKILL);
 while((now=gs_mem_ms())>=0&&now-start<1650){
  pid_t r=waitpid(pid,NULL,WNOHANG);
  if(r==pid){rc=-1;break;}
  if(r<0&&errno!=EINTR)break;
  poll(NULL,0,2);
 }
done:
 close(p[0]);
 sigprocmask(SIG_SETMASK,&old,NULL);
 return rc;
}
static int gs_diagrun(int fd,unsigned long values[4],int uptime){
 return gs_diag_supervise(fd,values,uptime,NULL);
}
static int gs_memrun(int fd,unsigned long values[4]){
 return gs_diagrun(fd,values,0);
}
#endif
