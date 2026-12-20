/* Embedded GS7 modules. Only known IDs and explicit state transitions. */
#include <sys/statvfs.h>
#include <sys/stat.h>
#include <sys/file.h>
#include <fcntl.h>
#include <unistd.h>
#include <string.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#ifndef GS_HOME
#define GS_HOME "/jffs/.gs7-center"
#define GS_DDNS_JFFS 1
#endif
#include "package.h"
#include "ddns_status.h"
#include "ddns_control.h"
#include "volume_web.h"
static const char *gs_names[]={"monitor","subnet","tools","storage","accel"};
#define GS_COUNT (sizeof(gs_names)/sizeof(gs_names[0]))
static int gs_update(const char *op, char *bits){
 int pos=-1,lockfd=-1,fd=-1,result=-1;
 unsigned i;
 struct stat st;
 char next=0, temp[]=GS_HOME "/state.XXXXXX";
 if(strcmp(op,"status")){
  if(!strncmp(op,"on:",3)) next='1';
  else if(!strncmp(op,"off:",4)) next='0';
  else return -1;
  for(i=0;i<GS_COUNT;i++) if(!strcmp(strchr(op,':')+1,gs_names[i]))pos=i;
  if(pos<0)return -1;
 }
 memset(bits,'1',GS_COUNT);bits[GS_COUNT]=0;
 if(lstat(GS_HOME,&st)){
  if(errno!=ENOENT)return -1;
  if(!next)return 0;
  if(mkdir(GS_HOME,0700)||lstat(GS_HOME,&st))return -1;
 }
 if(!S_ISDIR(st.st_mode)||st.st_uid!=geteuid()||(st.st_mode&0077))return -1;
 lockfd=open(GS_HOME,O_RDONLY|O_DIRECTORY|O_NOFOLLOW);
 if(lockfd<0)return -1;
 if(flock(lockfd,LOCK_EX|LOCK_NB))goto done;
 fd=open(GS_HOME "/state",O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
 if(fd>=0){
  if(fstat(fd,&st)||!S_ISREG(st.st_mode)||st.st_size!=GS_COUNT||read(fd,bits,GS_COUNT)!=GS_COUNT||strspn(bits,"01")!=GS_COUNT)goto done;
  close(fd);fd=-1;
 }else if(errno!=ENOENT)goto done;
 if(next&&bits[pos]!=next){
  bits[pos]=next;
  fd=mkstemp(temp);
  if(fd<0)goto done;
  if(write(fd,bits,GS_COUNT)!=GS_COUNT||fsync(fd)||rename(temp,GS_HOME "/state")){unlink(temp);goto done;}
  if(fsync(lockfd))goto done;
 }
 result=0;
done:
 if(fd>=0)close(fd);
 close(lockfd);
 return result;
}
static void gs_reply(FILE *stream,const char *op){
 char bits[GS_COUNT+1];
 unsigned i;
 const char *state,*version;
 int rollback;
 unsigned long memory[4]={0};
 struct gs_job_reply job={0};
 int special=!strcmp(op,GS_START)||!strncmp(op,GS_POLL,sizeof(GS_POLL)-1)||
             !strncmp(op,GS_INSTALL,sizeof(GS_INSTALL)-1)||
             !strncmp(op,GS_REPAIR,sizeof(GS_REPAIR)-1)||
             !strncmp(op,GS_UPGRADE,sizeof(GS_UPGRADE)-1)||!strcmp(op,GS_ROLLBACK)||
             !strcmp(op,"run:memcheck")||!strcmp(op,"remove:memcheck");
#if defined(__linux__) && defined(GS_DDNS_WEB)
 if(!strncmp(op,"volume:",7)){
  if(!GS_DDNS_WEB||gs_update("status",bits)||bits[3]!='1'||gs_volume_command(stream,op+7))
   fputs("{\"ok\":false,\"error\":\"volume_rejected\"}",stream);
  return;
 }
 if(!strncmp(op,"ddns:",5)){
  if(gs_ddns_command(stream,op+5))fputs("{\"ok\":false,\"error\":\"ddns_rejected\"}",stream);
  return;
 }
#endif
 if(gs_update(special?"status":op,bits)||gs_package_request(&job,op,&state,memory,&version,&rollback)){fputs("{\"ok\":false}",stream);return;}
 fprintf(stream,"{\"ok\":true,\"enabled\":{");
 for(i=0;i<GS_COUNT;i++)fprintf(stream,"%s\"%s\":%c",i?",":"",gs_names[i],bits[i]);
 fprintf(stream,"},\"memcheck\":\"%s\"",state);
 fprintf(stream,",\"memcheckVersion\":\"%s\",\"memcheckRollback\":%d",version,rollback);
#ifdef __linux__
 fputs(",\"memcheckAsync\":1",stream);
 if(job.state)fprintf(stream,",\"jobId\":\"%s\",\"jobState\":\"%s\"",job.id,job.state);
#endif
 if(!strcmp(op,"run:memcheck")||(job.state&&!strcmp(job.state,"done")))fprintf(stream,",\"memory\":[%lu,%lu,%lu,%lu]",memory[0],memory[1],memory[2],memory[3]);
 gs_ddns_status(stream);
#if defined(__linux__) && defined(GS_DDNS_WEB)
 if(GS_DDNS_WEB&&bits[3]=='1')fputs(",\"volumeControl\":true",stream);
#endif
 if(bits[3]=='1'){
  struct statvfs space;
  long long avail=-1,total=-1;
  if(!statvfs("/jffs",&space)){
   avail=(long long)space.f_bavail*space.f_frsize/1024;
   total=(long long)space.f_blocks*space.f_frsize/1024;
  }
  fprintf(stream,",\"jffs\":[%lld,%lld]",avail,total);
 }
 if(bits[4]=='1')fprintf(stream,",\"hnat\":%d,\"wed\":%d",access("/sys/module/mtkhnat",F_OK)==0,access("/sys/module/mtk_wed",F_OK)==0);
 fputs("}",stream);
}
static char gs_op[4114];
static void gs_input(char *path,FILE *stream,int len,char *boundary){
 memset(gs_op,0,sizeof(gs_op));
 if(len<1||len>=(int)sizeof(gs_op))return;
 if(fread(gs_op,1,len,stream)!=(size_t)len||memchr(gs_op,0,len))gs_op[0]=0;
}
static void gs_output(char *path,FILE *stream){
 gs_reply(stream,gs_op);memset(gs_op,0,sizeof(gs_op));fflush(stream);
}
