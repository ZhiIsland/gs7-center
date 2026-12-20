/* Linux-only fixed diagnostic prototype. Run in an empty temporary directory. */
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/stat.h>
#include <sys/file.h>
#include "../src/memrun.h"

static int pause_runner;
static int fixture(int fd,unsigned long values[4]){
 if(pause_runner){
  assert(!prctl(PR_SET_PDEATHSIG,SIGKILL));
  assert(getppid()>1);
  raise(SIGSTOP);
 }
 return gs_memrun(fd,values);
}
#define GS_HOME "./config"
#define gs_memrun fixture
#include "../tools/memory_job.h"

static int finish(struct memory_job *job,unsigned long values[4]){
 long long start=gs_mem_ms();
 int result;
 while(!(result=memory_poll(job,values))){
  assert(gs_mem_ms()-start<4000);
  poll(NULL,0,5);
 }
 assert(job->pid==0);
 assert(waitpid(-1,NULL,WNOHANG)==-1&&errno==ECHILD);
 return result;
}

int main(void){
 const char *state,*version;
 int rollback,status;
 unsigned long values[4]={0};
 struct memory_job job={0};
 char install[]=GS_INSTALL "#";
 char body[sizeof(GS_INSTALL)+GS_BYTES];
 if(geteuid()==0||getegid()==0){
  assert(memory_start(&job)==-1);
  puts("PASS root refused");
  return 0;
 }
 assert(!mkdir(GS_HOME,0700));
 assert(gs_package(install,&state,values,&version,&rollback)==-1);
 snprintf(body,sizeof(body),"%s%s",GS_INSTALL,gs_original);
 assert(!gs_package(body,&state,values,&version,&rollback));
 for(int expire=0;expire<2;expire++){
  pause_runner=1;
  assert(!memory_start(&job));
  assert(waitpid(job.pid,&status,WUNTRACED)==job.pid&&WIFSTOPPED(status));
  assert(memory_start(&job)==-1);
  assert(!memory_poll(&job,values));
  assert(!gs_package("status",&state,values,&version,&rollback));
  assert(!strcmp(state,"installed"));
  assert(gs_package("remove:memcheck",&state,values,&version,&rollback)==-1);
  if(!expire)assert(!kill(job.pid,SIGCONT));
  assert(finish(&job,values)==(expire?-1:1));
  assert(values[0]&&values[1]<=values[0]);
 }
 pause_runner=0;
 assert(!memory_start(&job)&&finish(&job,values)==1);
 assert(!gs_package("remove:memcheck",&state,values,&version,&rollback));
 assert(!memory_start(&job)&&finish(&job,values)==-1);
 puts("PASS nonblocking status, exclusive run, timeout, reap, retry and missing package");
}
