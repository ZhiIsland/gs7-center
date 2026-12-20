/* Linux-only regression for the pre-close_range path used on GS7. */
#define _GNU_SOURCE
#include <assert.h>
#include <stdio.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <sys/syscall.h>
#include <time.h>
#undef SYS_close_range
#include "../src/child_fds.h"

static long long now(void){
 struct timespec t;
 assert(!clock_gettime(CLOCK_PROCESS_CPUTIME_ID,&t));
 return (long long)t.tv_sec*1000000000+t.tv_nsec;
}

static void test_child(int keep){
 int fd=open("/dev/null",O_RDONLY);
 assert(fd>=3);
 for(int i=4;i<300;i++)assert(dup2(fd,i)==i);
 assert(dup2(fd,777)==777);
 struct rlimit limit;
 assert(!getrlimit(RLIMIT_NOFILE,&limit));
 limit.rlim_cur=512;
 assert(!setrlimit(RLIMIT_NOFILE,&limit));
 assert(!gs_close_inherited(512,keep?5:-1,keep?276:-1,keep?290:-1));
 for(int i=0;i<=777;i++){
  int opened=fcntl(i,F_GETFD);
  if(i<3||(keep&&(i==5||i==276||i==290)))assert(opened>=0);
  else assert(opened==-1&&errno==EBADF);
 }
}

static void measure(int limit){
 long long old=0,current=0;
 for(int round=0;round<7;round++){
  for(int order=0;order<2;order++){
   for(int i=0;i<8;i++)assert(open("/dev/null",O_RDONLY)>=3);
   long long start=now();
   if((order+round)%2){
    for(int i=3;i<limit;i++)close(i);
    old+=now()-start;
   }else{
    assert(!gs_close_inherited(limit,-1,-1,-1));
    current+=now()-start;
   }
  }
 }
 printf("limit=%d, 8 live descriptors, mean CPU ns over 7 rounds: loop=%lld proc=%lld\n",limit,old/7,current/7);
}

int main(void){
 for(int keep=0;keep<=1;keep++){
  pid_t pid=fork();
  assert(pid>=0);
  if(!pid){test_child(keep);_exit(0);}
  int status;
  assert(waitpid(pid,&status,0)==pid&&WIFEXITED(status)&&!WEXITSTATUS(status));
 }
 /* Time the isolated test process only. Never change parent resources. */
 measure(1024);
 measure(65536);
 printf("PASS dense and sparse descriptors, retained locks and lowered soft limit\n");
 return 0;
}
