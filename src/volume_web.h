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
enum gs_volume_scope { GS_VOL_DIRECTORY, GS_VOL_EMPTY, GS_VOL_SWAP, GS_VOL_DDNS, GS_VOL_PICK };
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
 {"ddns-install","ready",GS_VOL_DDNS},
 {"devices","ready",GS_VOL_PICK}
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

/* The bounded listing is the sole operation allowed to return data. Check
 * the complete grammar before forwarding a single byte to the browser. */
#define GS_VOLUME_LIST_BYTES 2048
static int gs_volume_list_valid(const char *data,size_t size){
 const char prefix[]="{\"ok\":true,\"state\":\"ready\",\"devices\":[";
 const char *p=data;
 int count=0;
 if(size<sizeof(prefix)+2||size>=GS_VOLUME_LIST_BYTES||strlen(data)!=size||
    strncmp(data,prefix,sizeof(prefix)-1))return 0;
 p+=sizeof(prefix)-1;
 while(*p!=']'){
  char label[65],device[22],marker[65],space[17];
  int n=0;
  if(count&&*p++!=',')return 0;
  if(++count>8||sscanf(p,"{\"label\":\"%64[^\"]\",\"device\":\"%21[^\"]\",\"marker\":\"%64[^\"]\",\"freeKiB\":%16[0123456789]}%n",
     label,device,marker,space,&n)!=4||n<=0||!gs_volume_component(label)||
     !gs_volume_device(device)||!gs_volume_component(marker)||strlen(marker)<16||
     (*space=='0'&&space[1])||strtoull(space,NULL,10)>9007199254740991ULL)return 0;
  p+=n;
 }
 return !strcmp(p,"]}\n");
}

static int gs_volume_read_list(int pipefd,int slot){
 char data[GS_VOLUME_LIST_BYTES]={0};
 size_t used=0;
 while(used<sizeof(data)){
  ssize_t n=read(pipefd,data+used,sizeof(data)-used);
  if(n<0&&errno==EINTR)continue;
  if(n<0)return -1;
  if(!n)break;
  used+=(size_t)n;
 }
 return gs_volume_list_valid(data,used)&&
        pwrite(slot,data,used,sizeof(struct gs_volume_job))==(ssize_t)used?0:-1;
}

static int gs_volume_poll(FILE *out,const char *id){
 struct gs_volume_job job;
 static const char *const errors[]={"uncertain","denied","usage","unavailable","busy",
  "not_empty","uncertain","active","low_memory","swap_failed","download"};
 int fd,busy;
 long long now=gs_mem_ms();
 if(strlen(id)!=32||strspn(id,"0123456789abcdef")!=32)return -1;
 fd=gs_job_slot("volume",-1);
 if(fd<0)return -1;
 busy=flock(fd,LOCK_EX|LOCK_NB);
 if((busy&&errno!=EWOULDBLOCK)||pread(fd,&job,sizeof(job),0)!=sizeof(job)||
    memcmp(id,job.id,33)||job.started<0||now<job.started||(unsigned)job.action>=GS_VOLUME_ACTION_COUNT||
    now-job.started>=(!strcmp(gs_volume_actions[job.action].name,"ddns-install")?150000:60000)){
  close(fd);return -1;
 }
 if(!busy&&!job.rc&&gs_volume_actions[job.action].scope==GS_VOL_PICK){
  char data[GS_VOLUME_LIST_BYTES]={0};
  ssize_t n=pread(fd,data,sizeof(data),sizeof(job));
  /* Consume this snapshot once. A later action rechecks the chosen disk. */
  int ok=!ftruncate(fd,0)&&n>0&&gs_volume_list_valid(data,(size_t)n);
  close(fd);
  if(!ok)return -1;
  fputs(data,out);
  return 0;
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
 int status,rc,list=!strcmp(args[1],"devices"),channel[2]={-1,-1},invalid=0;
 pid_t child,got;
 /* Keep the slot until the CLI's own bounded worker has returned. */
 if(gs_job_isolate(-1,-1,slot,list?8:!strcmp(args[1],"ddns-install")?96:36)||gs_mem_limit(RLIMIT_CORE,0)||
    prctl(PR_SET_NO_NEW_PRIVS,1UL,0UL,0UL,0UL))_exit(1);
 if(list&&pipe2(channel,O_CLOEXEC))_exit(1);
 child=fork();
 if(!child){
  if(list&&dup2(channel[1],1)<0)_exit(1);
  char *const env[]={"PATH=/usr/bin:/bin",NULL};
  execve(GS_VOLUME_CTL,args,env);
  _exit(127);
 }
 if(child<0)_exit(1);
 if(list){
  close(channel[1]);
  invalid=gs_volume_read_list(channel[0],slot);
  close(channel[0]);
 }
 do{got=waitpid(child,&status,0);}while(got<0&&errno==EINTR);
 if(got!=child||!WIFEXITED(status))_exit(1);
 rc=WEXITSTATUS(status);
 if(!rc&&invalid)rc=3;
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
 if(!strcmp(op,"devices")){
  for(i=0;i<GS_VOLUME_ACTION_COUNT;i++)if(gs_volume_actions[i].scope==GS_VOL_PICK)break;
  if(i==GS_VOLUME_ACTION_COUNT)return -1;
  args[1]="devices";
  goto launch;
 }
 strcpy(request,op);
 for(i=1;i<=5;i++){
  if(!cursor||!(args[i]=strsep(&cursor," "))||!*args[i])return -1;
 }
 if(cursor||!gs_volume_component(args[2])||!gs_volume_device(args[3])||
    !gs_volume_component(args[4])||strlen(args[4])<16||!gs_volume_component(args[5]))return -1;
 for(i=0;i<GS_VOLUME_ACTION_COUNT;i++)
  if(!strcmp(args[1],gs_volume_actions[i].name))break;
 if(i>=GS_VOLUME_ACTION_COUNT||gs_volume_actions[i].scope==GS_VOL_PICK)return -1;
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
launch:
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
