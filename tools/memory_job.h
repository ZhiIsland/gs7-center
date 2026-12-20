/* P3 prototype for a single-threaded, unprivileged owner with a private
 * package directory and default SIGCHLD handling. Not linked into httpd. */
#ifndef GS_MEMORY_JOB_H
#define GS_MEMORY_JOB_H
#include <sys/socket.h>
#include "package.h"

struct memory_job {
 pid_t pid;
 int socket;
 long long started;
 int expired;
};

static int memory_start(struct memory_job *job){
 int pair[2];
 long long now=gs_mem_ms();
 if(job->pid||now<0||geteuid()==0||getegid()==0)return -1;
 if(socketpair(AF_UNIX,SOCK_DGRAM|SOCK_CLOEXEC,0,pair))return -1;
 pid_t pid=fork();
 if(!pid){
  const char *state,*version;
  int rollback;
  unsigned long values[4]={0};
  close(pair[0]);
  if(gs_package("run:memcheck",&state,values,&version,&rollback))_exit(1);
  if(send(pair[1],values,sizeof(values),MSG_DONTWAIT)!=sizeof(values))_exit(1);
  _exit(0);
 }
 close(pair[1]);
 if(pid<0){close(pair[0]);return -1;}
 *job=(struct memory_job){pid,pair[0],now,0};
 return 0;
}

/* 0 pending, 1 complete, -1 failed. Caller polls until reaped, even after
 * timeout. Never signal a PID after waitpid reports it is no longer ours. */
static int memory_poll(struct memory_job *job,unsigned long values[4]){
 int status,rc=-1;
 if(job->pid<=0)return -1;
 pid_t result=waitpid(job->pid,&status,WNOHANG);
 if(result<0&&errno==EINTR)return 0;
 if(!result){
  long long now=gs_mem_ms();
  if(!job->expired&&(now<0||now-job->started>=2200)){
   job->expired=1;
   kill(job->pid,SIGKILL);
  }
  return 0;
 }
 if(result>0&&!job->expired&&WIFEXITED(status)&&WEXITSTATUS(status)==0){
  unsigned long tmp[4];
  if(recv(job->socket,tmp,sizeof(tmp),MSG_DONTWAIT|MSG_TRUNC)==sizeof(tmp)){
   memcpy(values,tmp,sizeof(tmp));
   rc=1;
  }
 }
 close(job->socket);
 *job=(struct memory_job){0};
 return rc;
}
#endif
