#ifndef GS7_SCHEDULE_H
#define GS7_SCHEDULE_H

/* One explicit, volatile daily snapshot. No daemon, command, plugin, or cron entry.
 * Only a tick can take a sample. Repeated status calls never change the plan. */
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
#ifdef __linux__
#include <sys/sysinfo.h>
#endif

#ifndef GS_JOB_HOME
#define GS_JOB_HOME "/tmp/.gs7-center-jobs"
#endif
#ifndef GS_SCHEDULE_TIME
#define GS_SCHEDULE_TIME() time(NULL)
#endif
#ifndef GS_SCHEDULE_SYNCED
/* This fallback establishes plausibility, not successful NTP synchronization. */
#define GS_SCHEDULE_SYNCED() 1
#endif

enum gs_schedule_result { GS_PLAN_NEW, GS_PLAN_DONE, GS_PLAN_MISSED, GS_PLAN_FAILED };
struct gs_schedule_record {
 uint32_t magic,action,minute,enabled,high_day,last_day,result,reserved;
 uint64_t value;
};

static int gs_schedule_day(uint32_t date){
 static const unsigned days[]={31,28,31,30,31,30,31,31,30,31,30,31};
 unsigned y=date/10000,m=date/100%100,d=date%100;
 return y>=2025&&y<=2099&&m>=1&&m<=12&&d&&d<=days[m-1]+(m==2&&!(y%4));
}

static int gs_schedule_valid(const struct gs_schedule_record *r){
 return r->magic==0x47535031U&&r->reserved==0&&r->action>=1&&r->action<=2&&r->minute<1440&&
        r->enabled<=1&&(!r->high_day||gs_schedule_day(r->high_day))&&
        (!r->last_day||gs_schedule_day(r->last_day))&&r->last_day<=r->high_day&&
        r->result<=GS_PLAN_FAILED&&(!r->last_day)==(r->result==GS_PLAN_NEW)&&
        (!r->value||r->result==GS_PLAN_DONE)&&r->value<=9007199254740991ULL;
}

static int gs_schedule_save(int dir,const struct gs_schedule_record *r){
 int fd,ok;
 if(!gs_schedule_valid(r))return -1;
 /* A previous writer may have died before renaming its private staging file. */
 if(unlinkat(dir,".schedule.new",0)&&errno!=ENOENT)return -1;
 fd=openat(dir,".schedule.new",O_WRONLY|O_CREAT|O_EXCL|O_CLOEXEC|O_NOFOLLOW,0600);
 if(fd<0)return -1;
 ok=write(fd,r,sizeof(*r))==(ssize_t)sizeof(*r);
 if(close(fd)||!ok||renameat(dir,".schedule.new",dir,"schedule")){
  unlinkat(dir,".schedule.new",0);
  return -1;
 }
 return 0;
}

static int gs_schedule_read(int dir,struct gs_schedule_record *r){
 struct stat st;
 int fd=openat(dir,"schedule",O_RDONLY|O_NONBLOCK|O_CLOEXEC|O_NOFOLLOW);
 if(fd<0)return errno==ENOENT?0:-1;
 int ok=!fstat(fd,&st)&&S_ISREG(st.st_mode)&&st.st_nlink==1&&st.st_uid==geteuid()&&
        (st.st_mode&07777)==0600&&st.st_size==(off_t)sizeof(*r)&&
        read(fd,r,sizeof(*r))==(ssize_t)sizeof(*r)&&gs_schedule_valid(r);
 close(fd);
 return ok?1:-1;
}

#ifndef GS_SCHEDULE_SAMPLE
static int gs_schedule_sample(unsigned action,uint64_t *out){
#ifdef __linux__
 struct sysinfo si;
 if(sysinfo(&si)||!si.mem_unit||si.freeram>si.totalram||
    si.freeram>UINT64_MAX/si.mem_unit)return -1;
 *out=action==1?(uint64_t)si.freeram*si.mem_unit/1024:(uint64_t)si.uptime;
 return *out>9007199254740991ULL?-1:0;
#else
 (void)action;(void)out;
 return -1;
#endif
}
#define GS_SCHEDULE_SAMPLE gs_schedule_sample
#endif

static int gs_schedule_apply(FILE *stream,const char *command){
 static const char *actions[]={"none","memory","uptime"};
 static const char *results[]={"waiting","done","skipped","error"};
 struct gs_schedule_record r={0};
 struct stat st;
 struct tm local;
 int dir=-1,has=0,ran=0,changed=0,valid_clock=0;
 unsigned action=0,minute=0,today=0,now_minute=0;
 const char *error="schedule_rejected",*state;
 int enable=!strcmp(command,"enable"),disable=!strcmp(command,"disable");
 int remove_plan=!strcmp(command,"delete"),tick=!strcmp(command,"tick");
 if(!strncmp(command,"set memory ",11))action=1;
 else if(!strncmp(command,"set uptime ",11))action=2;
 if(action){
  const char *s=command+11;
  if(strlen(s)!=5||strspn(s,"0123456789")!=2||s[2]!=':'||
     strspn(s+3,"0123456789")!=2||s[3]>'5')goto done;
  minute=((s[0]-'0')*10+s[1]-'0')*60+(s[3]-'0')*10+s[4]-'0';
  if(minute>=1440)goto done;
 }else if(!enable&&!disable&&!remove_plan&&!tick&&strcmp(command,"status"))goto done;
 error="schedule_storage";
 if(action&&mkdir(GS_JOB_HOME,0700)&&errno!=EEXIST)goto done;
 dir=open(GS_JOB_HOME,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
 if(dir<0){
  if(errno!=ENOENT||action)goto done;
 }else{
  if(fstat(dir,&st)||st.st_uid!=geteuid()||(st.st_mode&07777)!=0700)goto done;
  if(flock(dir,LOCK_EX|LOCK_NB)){error="schedule_busy";goto done;}
  if(remove_plan){
   /* Even a malformed record must be removable. Never follow a link. */
   if(unlinkat(dir,"schedule",0)&&errno!=ENOENT)goto done;
   if(unlinkat(dir,".schedule.new",0)&&errno!=ENOENT)goto done;
  }else{
   has=gs_schedule_read(dir,&r);
   if(has<0)goto done;
  }
 }
 if(action&&(!has||r.action!=action||r.minute!=minute)){
  memset(&r,0,sizeof(r));
  r.magic=0x47535031U;r.action=action;r.minute=minute;changed=1;
 }
 if(enable||disable){
  if(!has){error="schedule_rejected";goto done;}
  changed=r.enabled!=(unsigned)enable;
  r.enabled=enable;
 }
 /* Read local time after acquiring the lock. Never accept a timestamp from a client. */
 time_t wall=GS_SCHEDULE_TIME();
 if(wall!=(time_t)-1&&GS_SCHEDULE_SYNCED()&&localtime_r(&wall,&local)&&
    local.tm_year>=125&&local.tm_year<=199){
  today=(local.tm_year+1900)*10000+(local.tm_mon+1)*100+local.tm_mday;
  now_minute=local.tm_hour*60+local.tm_min;
  valid_clock=gs_schedule_day(today)&&today>=r.high_day;
 }
 if(r.enabled&&valid_clock&&(tick||enable)){
  if(r.high_day<today){r.high_day=today;changed=1;}
  /* Enabling after today's window must not allow a later clock correction
   * to replay that window. At the exact minute only a tick may sample. */
  if(today>r.last_day&&(now_minute>r.minute||(tick&&now_minute==r.minute))){
   changed=1;r.value=0;r.last_day=today;r.result=GS_PLAN_MISSED;
   if(now_minute==r.minute){
    /* Reserve before sampling so interruption cannot trigger a second run. */
    uint64_t value=0;
    r.result=GS_PLAN_FAILED;
    if(gs_schedule_save(dir,&r))goto done;
    if(!GS_SCHEDULE_SAMPLE(r.action,&value)){
     r.result=GS_PLAN_DONE;r.value=value;ran=1;
    }
   }
  }
 }
 if(changed&&gs_schedule_save(dir,&r))goto done;
 error=NULL;
 if(!stream)goto done;
 state=!r.action?"absent":!r.enabled?"disabled":!valid_clock?"clock":
       today>r.last_day?"waiting":results[r.result];
 fprintf(stream,"{\"ok\":true,\"action\":\"%s\",\"at\":\"%02u:%02u\",\"enabled\":%s,"
         "\"clockReady\":%s,\"state\":\"%s\",\"lastDate\":%u,\"ran\":%s,\"value\":",
         actions[r.action],r.minute/60,r.minute%60,r.enabled?"true":"false",
         valid_clock?"true":"false",state,r.last_day,ran?"true":"false");
 if(r.result==GS_PLAN_DONE)fprintf(stream,"%llu",(unsigned long long)r.value);
 else fputs("null",stream);
 fputc('}',stream);
done:
 if(dir>=0)close(dir);
 if(error&&stream)fprintf(stream,"{\"ok\":false,\"error\":\"%s\"}",error);
 return !error&&valid_clock;
}

static inline void gs_schedule_reply(FILE *stream,const char *command){
 (void)gs_schedule_apply(stream,command);
}

/* Called from the normal, serial httpd event loop, never a signal handler.
 * The process-local shortcut is not a substitute for the shared date record.
 * Failed and unsynchronized checks must not consume this minute. */
static inline void gs_schedule_minute(void){
 static time_t checked=(time_t)-1;
 int saved_errno=errno;
 time_t now=GS_SCHEDULE_TIME();
 if(now!=(time_t)-1&&now/60!=checked&&GS_SCHEDULE_SYNCED()&&
    gs_schedule_apply(NULL,"tick"))checked=now/60;
 errno=saved_errno;
}

#endif
