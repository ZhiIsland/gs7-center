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
#include "traffic.h"
#if defined(__linux__) && defined(GS_DDNS_WEB)
#include "schedule.h"
#include "filter_rules.h"
#endif
static const char *gs_names[]={"monitor","subnet","tools","storage","accel"};
#define GS_COUNT (sizeof(gs_names)/sizeof(gs_names[0]))
static int gs_update_state(const char *op, char *bits,int polling){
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
 /* A volume worker can own this directory lock while exporting or
  * restoring. A poll reads only the atomically renamed switch snapshot.
  * Keep the lock mandatory for every mutation and new operation. */
 if((next||!polling)&&flock(lockfd,LOCK_EX|LOCK_NB))goto done;
 fd=openat(lockfd,"state",O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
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
static int gs_update(const char *op,char *bits){
 return gs_update_state(op,bits,0);
}
#include "ddns_upload.h"
#if defined(__linux__) && defined(GS_DDNS_WEB)
/* Restore only the fixed built-in switches in gs_names order. The client
 * supplies an expected snapshot, never a file name or serialized settings. */
static int gs_settings_root(char *path,struct stat *base){
 int fd=open(path,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
 if(fd<0)return -1;
 if(fstat(fd,base)){close(fd);return -1;}
#ifdef GS_DDNS_JFFS
 struct statfs volume;
 struct stat system_root;
 if(geteuid()!=0||fstatfs(fd,&volume)||(unsigned long)volume.f_type!=0x24051905UL||
    stat("/",&system_root)||base->st_dev==system_root.st_dev){close(fd);return -1;}
#endif
 return fd;
}
static unsigned long long gs_settings_blocks(unsigned long long unit,int staging){
 const unsigned long long reserve=4096ULL*1024;
 return reserve/unit+(reserve%unit!=0)+staging;
}
static int gs_settings_room(int fd,int staging){
 struct statvfs fs;
 if(fstatvfs(fd,&fs)||!fs.f_frsize||(fs.f_flag&ST_RDONLY)||fs.f_bavail>fs.f_blocks||
    fs.f_frsize>UINT_MAX||fs.f_blocks>LLONG_MAX/fs.f_frsize)return 0;
 return fs.f_bavail>=gs_settings_blocks(fs.f_frsize,staging);
}
#include "preferences.h"
static void gs_settings_status(FILE *stream,const struct gs_capacity *space){
 long long available=-1,required=-1;
 int valid=space->unit!=0;
#ifdef GS_DDNS_JFFS
 struct stat system_root;
 valid=valid&&geteuid()==0&&!stat("/",&system_root)&&space->device!=system_root.st_dev;
#endif
 if(valid){
  available=space->free_kib;
  required=(gs_settings_blocks(space->unit,1)*space->unit+1023)/1024;
 }
 fprintf(stream,",\"settingsRestore\":true,\"settingsFreeKiB\":%lld,\"settingsRequiredKiB\":%lld",
         available,required);
}
static int gs_settings_read(int dir,dev_t dev,const char *name,char *bits){
 struct stat st,opened;
 memset(bits,'1',GS_COUNT);bits[GS_COUNT]=0;
 if(fstatat(dir,name,&st,AT_SYMLINK_NOFOLLOW))return errno==ENOENT?0:-1;
 if(!S_ISREG(st.st_mode)||st.st_dev!=dev||st.st_uid!=geteuid()||
    st.st_nlink!=1||(st.st_mode&07777)!=0600||st.st_size!=GS_COUNT)return -1;
 int fd=openat(dir,name,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
 if(fd<0)return -1;
 int valid=!fstat(fd,&opened)&&st.st_dev==opened.st_dev&&st.st_ino==opened.st_ino&&
           read(fd,bits,GS_COUNT)==GS_COUNT&&strspn(bits,"01")==GS_COUNT;
 close(fd);
 return valid?1:-1;
}
static const char *gs_settings_restore(const char *op,char *bits){
 const char prefix[]="settings:restore ";
 const char *error="settings_rejected",*old,*next;
 char path[]=GS_HOME,*name=strrchr(path,'/'),stage[48],check[GS_COUNT+1];
 struct stat base,home,current;
 int root=-1,dir=-1,fd=-1,created=0;
 int flags=O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC;
 if(!GS_DDNS_WEB||!name||name==path||strncmp(op,prefix,sizeof(prefix)-1))return error;
 old=op+sizeof(prefix)-1;
 if(strlen(old)!=2*GS_COUNT+1||old[GS_COUNT]!=' '||strspn(old,"01")!=GS_COUNT)return error;
 next=old+GS_COUNT+1;
 if(strspn(next,"01")!=GS_COUNT)return error;
 *name++=0;
 error="settings_storage";
 root=gs_settings_root(path,&base);
 if(root<0||!gs_settings_room(root,1))goto done;
 dir=openat(root,name,flags);
 if(dir<0&&errno==ENOENT){
  memset(bits,'1',GS_COUNT);bits[GS_COUNT]=0;
  if(memcmp(bits,old,GS_COUNT)){error="settings_conflict";goto done;}
  if(!strcmp(bits,next)){error=NULL;goto done;}
  if((mkdirat(root,name,0700)&&errno!=EEXIST)||fsync(root))goto done;
  dir=openat(root,name,flags);
 }
 error="settings_rejected";
 if(dir<0||fstat(dir,&home)||home.st_dev!=base.st_dev||home.st_uid!=geteuid()||
    (home.st_mode&07777)!=0700)goto done;
 if(flock(dir,LOCK_EX|LOCK_NB)){error="settings_busy";goto done;}
 int present=gs_settings_read(dir,home.st_dev,"state",bits);
 if(present<0)goto done;
 if(memcmp(bits,old,GS_COUNT)){error="settings_conflict";goto done;}
 if(!strcmp(bits,next)){error=NULL;goto done;}
 error="settings_storage";
 if(!gs_settings_room(dir,1))goto done;
 snprintf(stage,sizeof(stage),".state.restore.%ld",(long)getpid());
 fd=openat(dir,stage,O_CREAT|O_EXCL|O_WRONLY|O_NOFOLLOW|O_CLOEXEC,0600);
 if(fd<0)goto done;
 created=1;
 if(write(fd,next,GS_COUNT)!=GS_COUNT||fsync(fd))goto done;
 int rc=close(fd);fd=-1;
 if(rc||!gs_settings_room(dir,0)||gs_settings_read(dir,home.st_dev,stage,check)!=1||
    strcmp(check,next))goto done;
 /* Recheck both bindings after the slow sync. All regular on/off requests
  * take the same directory lock, including across this compare and rename. */
 if(fstatat(root,name,&current,AT_SYMLINK_NOFOLLOW)||home.st_ino!=current.st_ino||
    home.st_dev!=current.st_dev||gs_settings_read(dir,home.st_dev,"state",check)!=present||
    strcmp(check,bits)){error="settings_conflict";goto done;}
 if(renameat(dir,stage,dir,"state"))goto done;
 created=0;
 error="settings_uncertain";
 if(fsync(dir)||gs_settings_read(dir,home.st_dev,"state",bits)!=1||strcmp(bits,next)||
    lstat(GS_HOME,&current)||home.st_dev!=current.st_dev||home.st_ino!=current.st_ino)goto done;
 error=NULL;
done:
 if(fd>=0)close(fd);
 if(created)unlinkat(dir,stage,0);
 if(dir>=0)close(dir);
 if(root>=0)close(root);
 return error;
}
#endif
static void gs_reply(FILE *stream,const char *op){
 char bits[GS_COUNT+1];
 unsigned i;
 const char *state,*version,*uptime_state,*uptime_version;
 int rollback,uptime_rollback,restored=0,uptime=gs_uptime_op(op);
 unsigned long memory[4]={0};
 struct gs_job_reply job={0};
 int special=uptime||!strncmp(op,"cancel:memcheck:",sizeof("cancel:memcheck:")-1)||!strcmp(op,GS_START)||!strncmp(op,GS_POLL,sizeof(GS_POLL)-1)||
             !strncmp(op,GS_INSTALL,sizeof(GS_INSTALL)-1)||
             !strncmp(op,GS_REPAIR,sizeof(GS_REPAIR)-1)||
             !strncmp(op,GS_UPGRADE,sizeof(GS_UPGRADE)-1)||!strcmp(op,GS_ROLLBACK)||
             !strcmp(op,"run:memcheck")||!strcmp(op,"remove:memcheck");
#if defined(__linux__) && defined(GS_DDNS_WEB)
 if(!strncmp(op,"preferences:",12)){gs_preferences_reply(stream,op+12);return;}
 if(!strncmp(op,"schedule:",9)){
  if(!GS_DDNS_WEB||!strcmp(op+9,"tick"))fputs("{\"ok\":false}",stream);
  else gs_schedule_reply(stream,op+9);
  return;
 }
 if(GS_DDNS_WEB&&!strcmp(op,"status"))gs_ddns_expire();
 if(!strncmp(op,"settings:",9)){
  const char *error=gs_settings_restore(op,bits);
  if(error){fprintf(stream,"{\"ok\":false,\"error\":\"%s\"}",error);return;}
  restored=1;op="status";
 }
 if(!strncmp(op,"volume:",7)){
  if(!GS_DDNS_WEB||gs_update_state("status",bits,!strncmp(op+7,"poll ",5))||bits[3]!='1'||gs_volume_command(stream,op+7))
   fputs("{\"ok\":false,\"error\":\"volume_rejected\"}",stream);
  return;
 }
 if(!strncmp(op,"filter:",7)){
  if(!GS_DDNS_WEB||geteuid()||access(GS_SMART_CTL,X_OK)||access(GS_TRIAL_CTL,X_OK))
   fputs("{\"ok\":false,\"error\":\"filter_unavailable\"}",stream);
  else gs_filter_rules(stream,op+7);
  return;
 }
 if(!strncmp(op,"sdns:",5)){
  if(gs_trial_command(stream,op+5)&&gs_package_transfer(stream,op+5,NULL,0,1))fputs("{\"ok\":false,\"error\":\"smart_rejected\"}",stream);
  return;
 }
 if(!strncmp(op,"ddns:",5)){
  const char *cmd=op+5;
  int transfer=!strcmp(cmd,"version")||!strcmp(cmd,"rollback")||!strcmp(cmd,"begin-upgrade")||
               !strncmp(cmd,"begin-usb ",10)||!strncmp(cmd,"commit-usb ",11)||
               !strcmp(cmd,"remove")||!strcmp(cmd,"begin")||!strcmp(cmd,"download")||!strncmp(cmd,"abort ",6)||
               !strncmp(cmd,"commit ",7)||!strncmp(cmd,"poll ",5);
  if(transfer?gs_package_transfer(stream,cmd,NULL,0,0):gs_ddns_command(stream,cmd))fputs("{\"ok\":false,\"error\":\"ddns_rejected\"}",stream);
  return;
 }
#endif
 if(!strcmp(op,"traffic")){
  if(gs_update("status",bits)||bits[0]!='1'){fputs("{\"ok\":false}",stream);return;}
  fputs("{\"ok\":true",stream);
  gs_traffic_status(stream);
  fputs("}",stream);
  return;
 }
 /* Inspect the other package before mutating or launching the requested one.
    A later lock conflict must not hide an already issued job ID. */
 if((!restored&&gs_update(special?"status":op,bits))||
    (!uptime&&gs_package_request(NULL,"status",&uptime_state,memory,&uptime_version,&uptime_rollback,1))||
    gs_package_request(&job,uptime?"status":op,&state,memory,&version,&rollback,0)||
    (uptime&&gs_package_request(&job,op,&uptime_state,memory,&uptime_version,&uptime_rollback,1))){
  fputs(restored?"{\"ok\":false,\"error\":\"settings_uncertain\"}":"{\"ok\":false}",stream);return;
 }
 fprintf(stream,"{\"ok\":true,\"enabled\":{");
 for(i=0;i<GS_COUNT;i++)fprintf(stream,"%s\"%s\":%c",i?",":"",gs_names[i],bits[i]);
 fprintf(stream,"},\"memcheck\":\"%s\"",state);
 fprintf(stream,",\"memcheckVersion\":\"%s\",\"memcheckRollback\":%d",version,rollback);
 fprintf(stream,",\"uptime\":\"%s\",\"uptimeVersion\":\"%s\",\"uptimeRollback\":%d,"
                "\"uptimeRepairVersion\":\"%s\"",uptime_state,
         !strcmp(uptime_state,"installed")?uptime_version:"",uptime_rollback,
         !strcmp(uptime_state,"invalid")?uptime_version:"");
#ifdef __linux__
 fputs(",\"memcheckAsync\":1,\"uptimeAsync\":1,\"diagnosticCancel\":true",stream);
 if(job.state)fprintf(stream,",\"jobId\":\"%s\",\"jobState\":\"%s\"",job.id,job.state);
#endif
 if(uptime&&job.state&&!strcmp(job.state,"done"))fprintf(stream,",\"uptimeSeconds\":%lu",memory[0]);
 else if(!strcmp(op,"run:memcheck")||(job.state&&!strcmp(job.state,"done")))fprintf(stream,",\"memory\":[%lu,%lu,%lu,%lu]",memory[0],memory[1],memory[2],memory[3]);
 struct gs_capacity space;
 gs_ddns_status(stream,&space);
#if defined(__linux__) && defined(GS_DDNS_WEB)
 if(GS_DDNS_WEB){
  gs_settings_status(stream,&space);
  if(!geteuid()&&!access(GS_DDNS_CTL,X_OK))fputs(",\"ddnsVersions\":true",stream);
  fputs(",\"dailyCheck\":true,\"pluginPreferences\":true,\"ddnsAuto\":true",stream);
 }
 if(GS_DDNS_WEB&&!access(GS_SMART_CTL,X_OK)){
  fputs(",\"smartInstall\":true",stream);
  if(!geteuid()&&!access(GS_TRIAL_CTL,X_OK))fputs(",\"smartTrial\":true,\"filterTrial\":true",stream);
 }
 if(GS_DDNS_WEB&&bits[3]=='1')fputs(",\"volumeControl\":true,\"volumeDdns\":true,\"volumeDdnsInstall\":true,\"volumeDdnsImport\":true,\"volumePicker\":true,\"volumeSetup\":true,\"volumeSwapInfo\":true,\"volumeDiagnostics\":true",stream);
#endif
 if(bits[0]=='1')fputs(",\"trafficAvailable\":true",stream);
 if(bits[3]=='1')fprintf(stream,",\"jffs\":[%lld,%lld]",space.free_kib,space.total_kib);
 if(bits[4]=='1')fprintf(stream,",\"hnat\":%d,\"wed\":%d",access("/sys/module/mtkhnat",F_OK)==0,access("/sys/module/mtk_wed",F_OK)==0);
 fputs("}",stream);
}
static char gs_op[4114];
#if defined(__linux__) && defined(GS_DDNS_WEB)
static unsigned char *gs_block;
static size_t gs_block_size;
static int gs_block_smart;
static void gs_drop_block(void){
 free(gs_block);gs_block=NULL;gs_block_size=0;gs_block_smart=0;
}
#endif
static void gs_input(char *path,FILE *stream,int len,char *boundary){
 memset(gs_op,0,sizeof(gs_op));
#if defined(__linux__) && defined(GS_DDNS_WEB)
 gs_drop_block();
 if(GS_DDNS_WEB&&len>11&&len<=(int)GS_DDNS_MAX_BODY){
  if(fread(gs_op,1,11,stream)!=11){gs_op[0]=0;return;}
  if(!memcmp(gs_op,"ddns:chunk ",11)||!memcmp(gs_op,"sdns:chunk ",11)){
   gs_block_smart=gs_op[0]=='s';
   gs_op[0]=0;
   gs_block_size=(size_t)len-11;
   gs_block=malloc(gs_block_size);
   if(!gs_block||fread(gs_block,1,gs_block_size,stream)!=gs_block_size)gs_drop_block();
   return;
  }
  if(len>=(int)sizeof(gs_op)||fread(gs_op+11,1,len-11,stream)!=(size_t)len-11||memchr(gs_op,0,len))gs_op[0]=0;
  return;
 }
#endif
 if(len<1||len>=(int)sizeof(gs_op))return;
 if(fread(gs_op,1,len,stream)!=(size_t)len||memchr(gs_op,0,len))gs_op[0]=0;
}
static void gs_output(char *path,FILE *stream){
#if defined(__linux__) && defined(GS_DDNS_WEB)
 if(gs_block){
  unsigned char *line=memchr(gs_block,'\n',gs_block_size);
  int rc=-1;
  if(line&&line-gs_block<56&&!memchr(gs_block,0,line-gs_block)){
   char header[64]="chunk ";
   memcpy(header+6,gs_block,line-gs_block);
   rc=gs_package_transfer(stream,header,line+1,gs_block_size-(line+1-gs_block),gs_block_smart);
  }
  if(rc)fputs(gs_block_smart?"{\"ok\":false,\"error\":\"smart_rejected\"}":"{\"ok\":false,\"error\":\"ddns_rejected\"}",stream);
  gs_drop_block();
 }else
#endif
 gs_reply(stream,gs_op);
 memset(gs_op,0,sizeof(gs_op));fflush(stream);
}
