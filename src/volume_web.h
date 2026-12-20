/* Authenticated HTTPS only. No USB filesystem access in the HTTP process.
 * One private, volatile result slot. Never persist request arguments. */
#if defined(__linux__) && defined(GS_DDNS_WEB)
#include "volume_stats.h"
#ifndef GS_VOLUME_CTL
#define GS_VOLUME_CTL "/usr/sbin/gs7-volume"
#endif
enum gs_volume_metric { GS_VOL_NONE, GS_VOL_MEMORY, GS_VOL_UPTIME };
struct gs_volume_job {
 char id[33];
 unsigned char metric; /* Expected response shape for a single-use diagnostic. */
 long long started;
 int action,rc;
};
/* Keep existing indices stable for the volatile job slot. Arguments and
 * completion states belong to a single reviewed operation definition. */
enum gs_volume_scope { GS_VOL_DIRECTORY, GS_VOL_EMPTY, GS_VOL_SWAP, GS_VOL_DDNS, GS_VOL_PICK, GS_VOL_REGISTER, GS_VOL_SWAP_INFO, GS_VOL_DIAG, GS_VOL_DIAG_RUN };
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
 {"devices","ready",GS_VOL_PICK},
 {"candidates","ready",GS_VOL_PICK},
 {"register","ready",GS_VOL_REGISTER},
 {"swap-info",NULL,GS_VOL_SWAP_INFO},
 {"diag-export","ready",GS_VOL_DIAG},
 {"diag-check","verified",GS_VOL_DIAG},
 {"diag-restore","restored",GS_VOL_DIAG},
 {"diag-remove","absent",GS_VOL_DIAG},
 {"diag-run",NULL,GS_VOL_DIAG_RUN}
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

/* Only listings, diagnostic and swap snapshots return data. Check
 * the complete grammar before forwarding a single byte to the browser. */
#define GS_VOLUME_LIST_BYTES 2048
static int gs_volume_mount_id(const char *s){
 size_t n=strlen(s);
 return n&&n<=10&&*s!='0'&&strspn(s,"0123456789")==n&&strtoull(s,NULL,10)<=UINT_MAX;
}

/* Registration only consumes a matching, recently displayed candidate.
 * The CLI must still independently validate the mount before writing. */
#define GS_VOLUME_DISPLAYED (-2)
static int gs_volume_list_valid(const char *data,size_t size,int candidates,char **match){
 const char prefix[]="{\"ok\":true,\"state\":\"ready\",\"devices\":[";
 const char *p=data;
 int count=0,found=0;
 if(size<sizeof(prefix)+2||size>=GS_VOLUME_LIST_BYTES||strlen(data)!=size||
    strncmp(data,prefix,sizeof(prefix)-1))return 0;
 p+=sizeof(prefix)-1;
 while(*p!=']'){
  char label[65],device[22],marker[65],space[17];
  int n=0;
  if(count&&*p++!=',')return 0;
  if(++count>8)return 0;
  if(candidates){
   if(sscanf(p,"{\"label\":\"%64[^\"]\",\"device\":\"%21[^\"]\",\"mountId\":%10[0123456789],\"freeKiB\":%16[0123456789]}%n",
      label,device,marker,space,&n)!=4||!gs_volume_mount_id(marker))return 0;
  }else if(sscanf(p,"{\"label\":\"%64[^\"]\",\"device\":\"%21[^\"]\",\"marker\":\"%64[^\"]\",\"freeKiB\":%16[0123456789]}%n",
     label,device,marker,space,&n)!=4||!gs_volume_component(marker)||strlen(marker)<16)return 0;
  if(n<=0||!gs_volume_component(label)||!gs_volume_device(device)||
     (*space=='0'&&space[1])||strtoull(space,NULL,10)>9007199254740991ULL)return 0;
  if(match&&!strcmp(label,match[2]+9)&&!strcmp(device,match[3])&&!strcmp(marker,match[4]))found++;
  p+=n;
 }
 return (!match||found==1)&&!strcmp(p,"]}\n");
}

/* Only canonical unsigned decimal fields may reach JavaScript. Reject a
 * different plugin's output even when that record is otherwise well formed. */
static int gs_volume_metric_valid(const char *data,size_t size,int metric){
 const int uptime=metric==GS_VOL_UPTIME;
 const char *prefix=uptime?"{\"ok\":true,\"state\":\"done\",\"uptimeSeconds\":":
                           "{\"ok\":true,\"state\":\"done\",\"memory\":[";
 unsigned long long value[4]={0};
 if(size>=GS_VOLUME_LIST_BYTES||strlen(data)!=size||strncmp(data,prefix,strlen(prefix)))return 0;
 const char *p=data+strlen(prefix);
 for(int i=0;i<(uptime?1:4);i++){
  if(i&&*p++!=',')return 0;
  size_t n=strspn(p,"0123456789");
  if(!n||n>16||(n>1&&*p=='0'))return 0;
  value[i]=strtoull(p,NULL,10);
  if(value[i]>9007199254740991ULL)return 0;
  p+=n;
 }
 if(uptime)return value[0]<=9999999999ULL&&!strcmp(p,"}\n");
 return value[0]&&value[1]<=value[0]&&value[3]<=value[2]&&!strcmp(p,"]}\n");
}

/* No paths, sizes outside the supported set or helper diagnostics may
 * escape. Check the exact record both before storage and on collection. */
static int gs_volume_snapshot_valid(const char *data,size_t size,int candidates,int swap_info,int metric){
 if(metric)return gs_volume_metric_valid(data,size,metric);
 if(!swap_info)return gs_volume_list_valid(data,size,candidates,NULL);
 const char *states[]={"absent","inactive","active"};
 const int sizes[]={0,16,32,64,128};
 for(int i=0;i<3;i++){
  for(int j=i?1:0;j<(i?5:1);j++){
   char expected[80];
   int n=snprintf(expected,sizeof(expected),"{\"ok\":true,\"state\":\"%s\",\"sizeMiB\":%d}\n",states[i],sizes[j]);
   if(n>0&&(size_t)n<sizeof(expected)&&(size_t)n==size&&!memcmp(expected,data,size))return 1;
  }
 }
 return 0;
}

static int gs_volume_read_snapshot(int pipefd,int slot,int candidates,int swap_info,int metric){
 char data[GS_VOLUME_LIST_BYTES]={0};
 size_t used=0;
 while(used<sizeof(data)){
  ssize_t n=read(pipefd,data+used,sizeof(data)-used);
  if(n<0&&errno==EINTR)continue;
  if(n<0)return -1;
  if(!n)break;
  used+=(size_t)n;
 }
 return gs_volume_snapshot_valid(data,used,candidates,swap_info,metric)&&
        pwrite(slot,data,used,sizeof(struct gs_volume_job))==(ssize_t)used?0:-1;
}

static int gs_volume_selected(int fd,char **args,long long now){
 struct gs_volume_job prior;
 char data[GS_VOLUME_LIST_BYTES]={0};
 ssize_t n;
 if(pread(fd,&prior,sizeof(prior),0)!=sizeof(prior)||
    prior.rc!=GS_VOLUME_DISPLAYED||(unsigned)prior.action>=GS_VOLUME_ACTION_COUNT||
    strcmp(gs_volume_actions[prior.action].name,"candidates")||prior.started<0||
    now<prior.started||now-prior.started>=60000)return 0;
 n=pread(fd,data,sizeof(data),sizeof(prior));
 return n>0&&gs_volume_list_valid(data,(size_t)n,1,args);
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
    memcmp(id,job.id,33)||job.rc==GS_VOLUME_DISPLAYED||job.started<0||now<job.started||(unsigned)job.action>=GS_VOLUME_ACTION_COUNT||
    now-job.started>=(!strcmp(gs_volume_actions[job.action].name,"ddns-install")?150000:60000)){
  close(fd);return -1;
 }
 int swap_info=gs_volume_actions[job.action].scope==GS_VOL_SWAP_INFO;
 if(job.metric>GS_VOL_UPTIME||((gs_volume_actions[job.action].scope==GS_VOL_DIAG_RUN)!=(job.metric!=0))){
  close(fd);return -1;
 }
 if(!busy&&!job.rc&&(gs_volume_actions[job.action].scope==GS_VOL_PICK||swap_info||job.metric)){
  char data[GS_VOLUME_LIST_BYTES]={0};
  ssize_t n=pread(fd,data,sizeof(data),sizeof(job));
  /* Consume this snapshot once. A later action rechecks the chosen disk. */
  int candidates=!strcmp(gs_volume_actions[job.action].name,"candidates");
  int ok=n>0&&n<(ssize_t)sizeof(data)&&gs_volume_snapshot_valid(data,(size_t)n,candidates,swap_info,job.metric);
  job.rc=GS_VOLUME_DISPLAYED;
  if(ok&&candidates)ok=pwrite(fd,&job,sizeof(job),0)==sizeof(job);
  else if(ftruncate(fd,0))ok=0;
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

static void gs_volume_worker(int slot,char **args,int metric){
 int candidates=!strcmp(args[1],"candidates");
 int swap_info=!strcmp(args[1],"swap-info");
 int status,rc,list=metric||swap_info||candidates||!strcmp(args[1],"devices"),channel[2]={-1,-1},invalid=0;
 pid_t child,got;
 /* Keep the slot until the CLI's own bounded worker has returned. */
 if(gs_job_isolate(-1,-1,slot,list&&!metric?8:!strcmp(args[1],"ddns-install")?96:36)||gs_mem_limit(RLIMIT_CORE,0)||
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
  invalid=gs_volume_read_snapshot(channel[0],slot,candidates,swap_info,metric);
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
 strcpy(request,op);
 args[1]=strsep(&cursor," ");
 for(i=0;i<GS_VOLUME_ACTION_COUNT;i++)
  if(!strcmp(args[1],gs_volume_actions[i].name))break;
 if(i==GS_VOLUME_ACTION_COUNT)return -1;
 enum gs_volume_scope scope=gs_volume_actions[i].scope;
 if(scope==GS_VOL_PICK){
  if(cursor)return -1;
  goto launch;
 }
 int last=(scope==GS_VOL_REGISTER||scope==GS_VOL_SWAP_INFO)?4:5;
 for(int k=2;k<=last;k++){
  if(!cursor||!(args[k]=strsep(&cursor," "))||!*args[k])return -1;
 }
 if(cursor||!gs_volume_component(args[2])||!gs_volume_device(args[3]))return -1;
 if(scope==GS_VOL_REGISTER){
  if(!gs_volume_mount_id(args[4]))return -1;
  goto mount_path;
 }
 if(!gs_volume_component(args[4])||strlen(args[4])<16)return -1;
 if(scope==GS_VOL_SWAP_INFO)goto mount_path;
 if(!gs_volume_component(args[5]))return -1;
 if(gs_volume_actions[i].scope==GS_VOL_DDNS){
  /* The CLI verifies the external program itself. No local copy is needed
   * to start from USB, and this request cannot select a different plugin. */
  if(strcmp(args[5],"ddns-go"))return -1;
 }else if(scope==GS_VOL_DIAG||scope==GS_VOL_DIAG_RUN){
  if(strcmp(args[5],"memcheck")&&strcmp(args[5],"uptime"))return -1;
  if(scope==GS_VOL_DIAG_RUN)job.metric=!strcmp(args[5],"uptime")?GS_VOL_UPTIME:GS_VOL_MEMORY;
 }else if(gs_volume_actions[i].scope==GS_VOL_SWAP){
  if(strcmp(args[5],"16")&&strcmp(args[5],"32")&&strcmp(args[5],"64")&&strcmp(args[5],"128"))return -1;
 }else{
  if(!strcmp(args[5],"gs7-swap"))return -1;
  if(gs_volume_actions[i].scope==GS_VOL_DIRECTORY){args[6]="8388608";args[7]="67108864";}
 }
mount_path:
 snprintf(mount,sizeof(mount),"/tmp/mnt/%s",args[2]);
 args[2]=mount;
launch:
 job.action=i;
 job.rc=-1;
 job.started=gs_mem_ms();
 if(job.started<0||gs_job_token(job.id))return -1;
 fd=gs_job_slot("volume",1);
 if(fd<0)return -1;
 if(flock(fd,LOCK_EX|LOCK_NB)||
    (scope==GS_VOL_REGISTER&&!gs_volume_selected(fd,args,gs_mem_ms()))||ftruncate(fd,0)||
    pwrite(fd,&job,sizeof(job),0)!=sizeof(job))goto done;
 sigfillset(&all);
 if(sigprocmask(SIG_SETMASK,&all,&previous))goto done;
 child=fork();
 if(!child){gs_volume_worker(fd,args,job.metric);_exit(1);}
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
