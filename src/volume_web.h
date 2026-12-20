/* Authenticated HTTPS only. No USB filesystem access in the HTTP process.
 * One private, volatile result slot. Never persist request arguments. */
#if defined(__linux__) && defined(GS_DDNS_WEB)
#include "volume_stats.h"
#ifndef GS_VOLUME_CTL
#define GS_VOLUME_CTL "/usr/sbin/gs7-volume"
#endif
struct gs_volume_job {
 char id[33];
 long long started;
 int action,rc;
};
/* Keep existing indices stable for the volatile job slot. Arguments and
 * completion states belong to a single reviewed operation definition. */
enum gs_volume_scope { GS_VOL_DIRECTORY, GS_VOL_EMPTY, GS_VOL_SWAP, GS_VOL_DDNS };
static const struct {
 const char *name,*result;
 enum gs_volume_scope scope;
} gs_volume_actions[]={
 {"prepare","ready",GS_VOL_DIRECTORY},
 {"check","ready",GS_VOL_DIRECTORY},
 {"remove-empty","absent",GS_VOL_EMPTY},
 {"swap-prepare","ready",GS_VOL_SWAP},
 {"swap-on","active",GS_VOL_SWAP},
 {"swap-off","inactive",GS_VOL_SWAP},
 {"swap-remove","absent",GS_VOL_SWAP},
 {"ddns-export","ready",GS_VOL_DDNS},
 {"ddns-check","verified",GS_VOL_DDNS},
 {"ddns-start","running_usb",GS_VOL_DDNS},
 {"ddns-restore","restored",GS_VOL_DDNS},
 {"ddns-remove","absent",GS_VOL_DDNS},
 {"ddns-install","ready",GS_VOL_DDNS}
};
#define GS_VOLUME_ACTION_COUNT (sizeof(gs_volume_actions)/sizeof(gs_volume_actions[0]))

static int gs_volume_component(const char *s){
 const char *alpha="abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
 size_t n=strlen(s);
 return n&&n<=64&&strchr(alpha,*s)&&
        strspn(s,"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")==n;
}

static int gs_volume_device(const char *s){
 int part;
 for(part=0;part<2;part++){
  size_t n=strspn(s,"0123456789");
  if(!n||n>10||(n>1&&*s=='0')||strtoull(s,NULL,10)>UINT_MAX)return 0;
  s+=n;
  if(!part&&*s++!=':')return 0;
 }
 return !*s;
}

static int gs_volume_poll(FILE *out,const char *id){
 struct gs_volume_job job;
 static const char *const errors[]={"uncertain","denied","usage","unavailable","busy",
  "not_empty","uncertain","active","low_memory","swap_failed","download"};
 int fd,busy;
 long long now=gs_mem_ms();
 if(strlen(id)!=32||strspn(id,"0123456789abcdef")!=32)return -1;
 fd=gs_job_slot("volume",0);
 if(fd<0)return -1;
 busy=flock(fd,LOCK_SH|LOCK_NB);
 if((busy&&errno!=EWOULDBLOCK)||pread(fd,&job,sizeof(job),0)!=sizeof(job)||
    memcmp(id,job.id,33)||job.started<0||now<job.started||(unsigned)job.action>=GS_VOLUME_ACTION_COUNT||
    now-job.started>=(!strcmp(gs_volume_actions[job.action].name,"ddns-install")?150000:60000)){
  close(fd);return -1;
 }
 close(fd);
 if(busy||!job.rc)
  fprintf(out,"{\"ok\":true,\"state\":\"%s\"}",busy?"running":gs_volume_actions[job.action].result);
 else
  fprintf(out,"{\"ok\":true,\"state\":\"failed\",\"error\":\"%s\"}",
          job.rc==124?"timeout":errors[job.rc>0&&job.rc<=10?job.rc:0]);
 return 0;
}

static void gs_volume_worker(int slot,char **args){
 int status,rc;
 pid_t child,got;
 /* Keep the slot until the CLI's own bounded worker has returned. */
 if(gs_job_isolate(-1,-1,slot,!strcmp(args[1],"ddns-install")?96:36)||gs_mem_limit(RLIMIT_CORE,0)||
    prctl(PR_SET_NO_NEW_PRIVS,1UL,0UL,0UL,0UL))_exit(1);
 child=fork();
 if(!child){
  char *const env[]={"PATH=/usr/bin:/bin",NULL};
  execve(GS_VOLUME_CTL,args,env);
  _exit(127);
 }
 if(child<0)_exit(1);
 do{got=waitpid(child,&status,0);}while(got<0&&errno==EINTR);
 if(got!=child||!WIFEXITED(status))_exit(1);
 rc=WEXITSTATUS(status);
 _exit(pwrite(slot,&rc,sizeof(rc),offsetof(struct gs_volume_job,rc))==sizeof(rc)?0:1);
}

static int gs_volume_command(FILE *out,const char *op){
 struct gs_volume_job job={0};
 char request[256],mount[80],*cursor=request,*args[9]={GS_VOLUME_CTL};
 unsigned i;
 int fd,rc=-1;
 sigset_t all,previous;
 pid_t child;
 if(!strcmp(op,"status")){gs_volume_stats(out,-1);return 0;}
 if(!strncmp(op,"poll ",5))return gs_volume_poll(out,op+5);
 if(strlen(op)>=sizeof(request))return -1;
 strcpy(request,op);
 for(i=1;i<=5;i++){
  if(!cursor||!(args[i]=strsep(&cursor," "))||!*args[i])return -1;
 }
 if(cursor||!gs_volume_component(args[2])||!gs_volume_device(args[3])||
    !gs_volume_component(args[4])||strlen(args[4])<16||!gs_volume_component(args[5]))return -1;
 for(i=0;i<GS_VOLUME_ACTION_COUNT;i++)
  if(!strcmp(args[1],gs_volume_actions[i].name))break;
 if(i>=GS_VOLUME_ACTION_COUNT)return -1;
 if(gs_volume_actions[i].scope==GS_VOL_DDNS){
  /* The CLI verifies the external program itself. No local copy is needed
   * to start from USB, and this request cannot select a different plugin. */
  if(strcmp(args[5],"ddns-go"))return -1;
 }else if(gs_volume_actions[i].scope==GS_VOL_SWAP){
  if(strcmp(args[5],"16")&&strcmp(args[5],"32")&&strcmp(args[5],"64")&&strcmp(args[5],"128"))return -1;
 }else{
  if(!strcmp(args[5],"gs7-swap"))return -1;
  if(gs_volume_actions[i].scope==GS_VOL_DIRECTORY){args[6]="8388608";args[7]="67108864";}
 }
 snprintf(mount,sizeof(mount),"/tmp/mnt/%s",args[2]);
 args[2]=mount;
 job.action=i;
 job.rc=-1;
 job.started=gs_mem_ms();
 if(job.started<0||gs_job_token(job.id))return -1;
 fd=gs_job_slot("volume",1);
 if(fd<0)return -1;
 if(flock(fd,LOCK_EX|LOCK_NB)||ftruncate(fd,0)||
    pwrite(fd,&job,sizeof(job),0)!=sizeof(job))goto done;
 sigfillset(&all);
 if(sigprocmask(SIG_SETMASK,&all,&previous))goto done;
 child=fork();
 if(!child){gs_volume_worker(fd,args);_exit(1);}
 sigprocmask(SIG_SETMASK,&previous,NULL);
 if(child>0){
  fprintf(out,"{\"ok\":true,\"jobId\":\"%s\",\"state\":\"running\"}",job.id);
  rc=0;
 }
done:
 close(fd);
 return rc;
}
#endif
