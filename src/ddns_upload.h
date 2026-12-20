/* HTTPS only. One tmpfs slot shared by local transfers and fixed-source
 * downloads. The HTTP process never opens a client-chosen path or runs a
 * client-supplied executable. Only pinned installers can publish to JFFS or USB. */
#if defined(__linux__) && defined(GS_DDNS_WEB)
#include <sys/vfs.h>
#define GS_DDNS_BLOCK 131072U
#define GS_DDNS_MAX_BODY (GS_DDNS_BLOCK+64U)
#define GS_DDNS_TTL 180000
enum gs_ddns_phase { GS_RECEIVING=1,GS_INSTALLING,GS_INSTALLED,GS_FAILED,GS_VERIFIED,GS_ABSENT,GS_BUSY,GS_REPAIRABLE,GS_REPAIRED,
                     GS_VERSION_OLD,GS_VERSION_NEW,GS_VERSION_NO_BACKUP,GS_UPGRADED,GS_ROLLED_BACK };
enum gs_package_target { GS_TARGET_DDNS, GS_SMART_INSTALL, GS_SMART_CHECK, GS_SMART_REMOVE, GS_SMART_REPAIR,
                         GS_DDNS_VERSION,GS_DDNS_UPGRADE,GS_DDNS_ROLLBACK };
static int gs_is_smart(enum gs_package_target target){
 return target>=GS_SMART_INSTALL&&target<=GS_SMART_REPAIR;
}
#define GS_SMART_BYTES 9216268U
#ifndef GS_SMART_CTL
#define GS_SMART_CTL "/usr/sbin/gs7-smart-install"
#endif
struct gs_ddns_upload {
 char token[33];
 long long started;
 unsigned int received;
 enum gs_ddns_phase phase;
 enum gs_package_target target;
 char label[65],device[22],marker[65];
};

static int gs_ddns_save(int fd,const struct gs_ddns_upload *rec){
 return pwrite(fd,rec,sizeof(*rec),0)==sizeof(*rec)?0:-1;
}

/* Reclaim interrupted uploads on the next HTTPS status request. No daemon. */
static void gs_ddns_expire(void){
 int fd=gs_job_slot("ddns-package",-1);
 if(fd<0)return;
 struct gs_ddns_upload rec;
 struct statfs fs;
 long long now=gs_mem_ms();
 if(now>=0&&!flock(fd,LOCK_EX|LOCK_NB)&&!fstatfs(fd,&fs)&&
    (unsigned long)fs.f_type==0x01021994UL&&pread(fd,&rec,sizeof(rec),0)==sizeof(rec)&&
    (rec.started<0||rec.started>now||now-rec.started>=GS_DDNS_TTL)){
  if(ftruncate(fd,0)){close(fd);return;}
 }
 close(fd);
}

/* Bind the entire destination at begin. Chunks and commit cannot redirect it. */
static int gs_ddns_destination(struct gs_ddns_upload *rec,const char *target){
 char copy[154],*cursor=copy,*label,*device,*marker;
 if(strlen(target)>=sizeof(copy))return -1;
 strcpy(copy,target);
 label=strsep(&cursor," ");
 device=strsep(&cursor," ");
 marker=strsep(&cursor," ");
 if(cursor||!marker||!gs_volume_component(label)||!gs_volume_device(device)||
    !gs_volume_component(marker)||strlen(marker)<16)return -1;
 strcpy(rec->label,label);
 strcpy(rec->device,device);
 strcpy(rec->marker,marker);
 return 0;
}

static int gs_ddns_room(int usb,int smart){
 char bits[GS_COUNT+1];
 if(usb&&(gs_update("status",bits)||bits[3]!='1'))return 0;
 struct gs_capacity space;
 unsigned long long needed=GS_DDNS_REQUIRED_KIB;
 const char *state=gs_ddns_probe(&space,&needed);
 if(smart)return !usb&&space.free_kib>=11264&&gs_volume_memory(NULL,NULL)>=65536;
 return (!strcmp(state,"absent")||!strcmp(state,"present"))&&
        space.free_kib>=0&&(unsigned long long)space.free_kib>=(usb?GS_DDNS_RESERVE_KIB:needed)&&gs_volume_memory(NULL,NULL)>=65536;
}

static void gs_ddns_install_job(int fd,struct gs_ddns_upload rec,int download){
 int status;
 pid_t child,got;
 if(gs_job_isolate(-1,-1,fd,150)||gs_mem_limit(RLIMIT_CORE,0)||
    prctl(PR_SET_NO_NEW_PRIVS,1UL,0UL,0UL,0UL))_exit(1);
 child=fork();
 if(!child){
  char *const args[]={GS_DDNS_CTL,rec.target==GS_DDNS_VERSION?"version":
                      rec.target==GS_DDNS_UPGRADE?"upgrade":rec.target==GS_DDNS_ROLLBACK?"rollback":
                      download?"download":"install",NULL};
  char *const smart_args[]={GS_SMART_CTL,rec.target==GS_SMART_CHECK?"check":rec.target==GS_SMART_REMOVE?"remove":rec.target==GS_SMART_REPAIR?"repair":"install",NULL};
  char *const usb_args[]={GS_VOLUME_CTL,"ddns-import",rec.label,rec.device,rec.marker,"ddns-go",NULL};
  char *const env[]={"PATH=/usr/bin:/bin",NULL};
  if(!download&&(rec.target<=GS_SMART_INSTALL||rec.target==GS_DDNS_UPGRADE||rec.target==GS_SMART_REPAIR)&&(lseek(fd,sizeof(rec),SEEK_SET)!=(off_t)sizeof(rec)||dup2(fd,0)<0))_exit(126);
  alarm(130);
  if(gs_is_smart(rec.target))execve(GS_SMART_CTL,smart_args,env);
  else if(rec.label[0])execve(GS_VOLUME_CTL,usb_args,env);
  else execve(GS_DDNS_CTL,args,env);
  _exit(127);
 }
 rec.phase=GS_FAILED;
 if(child>0){
  do{got=waitpid(child,&status,0);}while(got<0&&errno==EINTR);
  if(got==child&&WIFEXITED(status)){
   int code=WEXITSTATUS(status);
   if(rec.target==GS_DDNS_VERSION){
    switch(code){
     case 0: rec.phase=GS_VERSION_OLD;break;
     case 3: rec.phase=GS_ABSENT;break;
     case 4: rec.phase=GS_BUSY;break;
     case 6: rec.phase=GS_VERSION_NEW;break;
     case 7: rec.phase=GS_VERSION_NO_BACKUP;break;
    }
   }else if(!code&&rec.target==GS_DDNS_UPGRADE)rec.phase=GS_UPGRADED;
   else if(!code&&rec.target==GS_DDNS_ROLLBACK)rec.phase=GS_ROLLED_BACK;
   else if(!code)rec.phase=rec.target==GS_SMART_CHECK?GS_VERIFIED:rec.target==GS_SMART_REMOVE?GS_ABSENT:rec.target==GS_SMART_REPAIR?GS_REPAIRED:GS_INSTALLED;
   else if(code==5&&rec.target==GS_SMART_CHECK)rec.phase=GS_REPAIRABLE;
   else if(code==3&&rec.target==GS_SMART_CHECK)rec.phase=GS_ABSENT;
   else if(code==4&&rec.target!=GS_TARGET_DDNS)rec.phase=GS_BUSY;
  }
 }
 memset(rec.label,0,sizeof(rec.label));
 memset(rec.device,0,sizeof(rec.device));
 memset(rec.marker,0,sizeof(rec.marker));
 if(ftruncate(fd,sizeof(rec))||gs_ddns_save(fd,&rec))_exit(1);
 _exit(0);
}

static int gs_ddns_submit(FILE *out,int fd,struct gs_ddns_upload *rec,int download){
 sigset_t all,previous;
 pid_t child;
 rec->phase=GS_INSTALLING;
 rec->started=gs_mem_ms();
 if(rec->started<0||gs_ddns_save(fd,rec))return -1;
 sigfillset(&all);
 if(sigprocmask(SIG_SETMASK,&all,&previous))return -1;
 child=fork();
 if(!child)gs_ddns_install_job(fd,*rec,download);
 sigprocmask(SIG_SETMASK,&previous,NULL);
 if(child<0)return -1;
 fprintf(out,"{\"ok\":true,\"state\":\"running\",\"jobId\":\"%s\"}",rec->token);
 return 0;
}

/* Binary chunks are separate from the 4113-byte text command parser.
 * Explicit length and exact decimal offset reject replay, skips and overlaps. */
static int gs_package_transfer(FILE *out,const char *op,const unsigned char *data,size_t bytes,int smart){
 const unsigned int total=smart?GS_SMART_BYTES:GS_DDNS_BYTES;
 int check=smart&&!strcmp(op,"check");
 int usb=!strncmp(op,"begin-usb ",10),commit_usb=!strncmp(op,"commit-usb ",11);
 int repair=smart&&!strcmp(op,"begin-repair");
 int upgrade=!smart&&!strcmp(op,"begin-upgrade");
 int version=!smart&&!strcmp(op,"version"),rollback=!smart&&!strcmp(op,"rollback");
 int start=upgrade||repair||usb||!strcmp(op,"begin"),download=!strcmp(op,"download"),rc=-1;
 int poll_job=!strncmp(op,"poll ",5),abort_job=!strncmp(op,"abort ",6);
 int remove_client=!strcmp(op,"remove");
 int commit=commit_usb||!strncmp(op,"commit ",7);
 struct gs_ddns_upload rec={0};
 struct statfs fs;
 struct stat st;
 long long now=gs_mem_ms();
 if(!GS_DDNS_WEB||geteuid()!=0||now<0)return -1;
 if(smart&&(download||usb||commit_usb||access(GS_SMART_CTL,X_OK)))return -1;
 if((upgrade||version||rollback)&&access(GS_DDNS_CTL,X_OK))return -1;
 if(!version&&!rollback&&!check&&!remove_client&&!start&&!download&&!poll_job&&!abort_job&&!commit&&!data)return -1;
 int fd=gs_job_slot("ddns-package",1);
 if(fd<0)return -1;
 if(fstatfs(fd,&fs)||(unsigned long)fs.f_type!=0x01021994UL||fstat(fd,&st))goto done;
 int busy=flock(fd,LOCK_EX|LOCK_NB);
 if(busy&&(!poll_job||errno!=EWOULDBLOCK))goto done;
 int found=pread(fd,&rec,sizeof(rec),0)==sizeof(rec);
 int live=found&&rec.started>=0&&now>=rec.started&&now-rec.started<GS_DDNS_TTL;
 if(!busy&&found&&!live&&ftruncate(fd,0))goto done;
 if(version||rollback||check||start||download||remove_client){
  if(live&&rec.phase==GS_RECEIVING)goto done;
  if(version||rollback||(smart&&(check||remove_client))){
   memset(&rec,0,sizeof(rec));
   rec.target=version?GS_DDNS_VERSION:rollback?GS_DDNS_ROLLBACK:check?GS_SMART_CHECK:GS_SMART_REMOVE;
   if(gs_job_token(rec.token)||ftruncate(fd,0))goto done;
   rc=gs_ddns_submit(out,fd,&rec,0);
   goto done;
  }
  if(remove_client){
   if(ftruncate(fd,0))goto done;
   rc=gs_ddns_command(out,"remove");
   goto done;
  }
  if(!gs_ddns_room(usb,smart)||!fs.f_bsize||(!download&&
     (unsigned long long)fs.f_bavail*fs.f_bsize<total+4194304ULL))goto done;
  memset(&rec,0,sizeof(rec));
  if(usb&&gs_ddns_destination(&rec,op+10))goto done;
  if(gs_job_token(rec.token)||ftruncate(fd,0))goto done;
  rec.target=upgrade?GS_DDNS_UPGRADE:repair?GS_SMART_REPAIR:smart?GS_SMART_INSTALL:GS_TARGET_DDNS;
  rec.started=now;rec.phase=GS_RECEIVING;
  if(download){rc=gs_ddns_submit(out,fd,&rec,1);goto done;}
  if(gs_ddns_save(fd,&rec))goto done;
  fprintf(out,"{\"ok\":true,\"state\":\"receiving\",\"jobId\":\"%s\"}",rec.token);
  rc=0;goto done;
 }
 /* The target is fixed before accepting bytes. No cross-plugin polling,
  * abort or commit even when a caller presents a valid token. */
 if((unsigned)rec.target>GS_DDNS_ROLLBACK||smart!=gs_is_smart(rec.target))goto done;
 if(!live||rec.token[32]||strspn(rec.token,"0123456789abcdef")!=32)goto done;
 if(data){
  unsigned int left;
  char expected[64];
  if(rec.phase!=GS_RECEIVING||rec.received>=total||
     st.st_size!=(off_t)(sizeof(rec)+rec.received))goto done;
  snprintf(expected,sizeof(expected),"chunk %s %u",rec.token,rec.received);
  left=total-rec.received;
  if(strcmp(op,expected)||bytes!=(left>GS_DDNS_BLOCK?GS_DDNS_BLOCK:left))goto done;
  if(pwrite(fd,data,bytes,st.st_size)!=(ssize_t)bytes)goto done;
  rec.received+=(unsigned)bytes;
  if(gs_ddns_save(fd,&rec))goto done;
  fprintf(out,"{\"ok\":true,\"state\":\"receiving\",\"received\":%u}",rec.received);
  rc=0;goto done;
 }
 if(strcmp(strchr(op,' ')+1,rec.token))goto done;
 if(poll_job&&rec.phase>=GS_INSTALLING&&rec.phase<=GS_ROLLED_BACK){
  const char *result=busy?"running":rec.phase==GS_INSTALLED?"installed":
   rec.phase==GS_VERSION_OLD?"version_old":rec.phase==GS_VERSION_NEW?"version_new":
   rec.phase==GS_VERSION_NO_BACKUP?"version_no_backup":rec.phase==GS_UPGRADED?"upgraded":
   rec.phase==GS_ROLLED_BACK?"rolled_back":rec.phase==GS_REPAIRABLE?"repairable":rec.phase==GS_REPAIRED?"repaired":
   rec.phase==GS_VERIFIED?"verified":rec.phase==GS_ABSENT?"absent":rec.phase==GS_BUSY?"busy":"failed";
  fprintf(out,"{\"ok\":true,\"state\":\"%s\"}",result);rc=0;
 }else if(rec.phase==GS_RECEIVING){
  if(abort_job&&!ftruncate(fd,0)){
   fputs("{\"ok\":true,\"state\":\"aborted\"}",out);rc=0;
  }else if(commit&&commit_usb==!!rec.label[0]&&rec.received==total&&st.st_size==(off_t)(sizeof(rec)+total)&&gs_ddns_room(commit_usb,smart))
   rc=gs_ddns_submit(out,fd,&rec,0);
 }
done:
 close(fd);
 return rc;
}

#ifndef GS_TRIAL_CTL
#define GS_TRIAL_CTL "/usr/sbin/gs7-smart-service"
#endif

/* Trial jobs have a dedicated volatile slot. An upload cannot prevent stop.
 * Only the fixed helper receives a command, never a host, path or resolver. */
enum gs_trial_state { GS_TRIAL_WAIT, GS_TRIAL_ACTIVE, GS_TRIAL_DEGRADED,
                      GS_TRIAL_STOPPED, GS_TRIAL_CONFLICT,
                      GS_FILTER_ACTIVE, GS_FILTER_DEGRADED, GS_FILTER_STOPPED, GS_TRIAL_FAILED };
struct gs_trial_job { char id[33]; long long started; unsigned char state; };

static int gs_trial_result(const char *op,int code,const char *line,size_t len){
#define GS_TRIAL_EXACT(str) (len==sizeof(str)-1&&!memcmp(line,str,len))
 int filter=!strcmp(op,"filter"),query=!strcmp(op,"filter-status"),stop=!strcmp(op,"filter-stop");
 if(filter||query||stop){
  if(code==1&&filter&&GS_TRIAL_EXACT("{\"ok\":false,\"error\":\"conflict\"}\n"))return GS_TRIAL_CONFLICT;
  if(code!=0)return GS_TRIAL_FAILED;
  if(!filter&&GS_TRIAL_EXACT("{\"ok\":true,\"state\":\"stopped\"}\n"))return GS_FILTER_STOPPED;
  if(!stop&&GS_TRIAL_EXACT("{\"ok\":true,\"state\":\"filter\",\"filterVerified\":true}\n"))return GS_FILTER_ACTIVE;
  if(query&&GS_TRIAL_EXACT("{\"ok\":true,\"state\":\"degraded\",\"filterVerified\":false}\n"))return GS_FILTER_DEGRADED;
  return GS_TRIAL_FAILED;
 }
 if(code==1&&!strcmp(op,"trial")&&GS_TRIAL_EXACT("{\"ok\":false,\"error\":\"conflict\"}\n"))return GS_TRIAL_CONFLICT;
 if(code!=0)return GS_TRIAL_FAILED;
 if(strcmp(op,"trial")&&GS_TRIAL_EXACT("{\"ok\":true,\"state\":\"stopped\"}\n"))return GS_TRIAL_STOPPED;
 if(strcmp(op,"stop")&&GS_TRIAL_EXACT("{\"ok\":true,\"state\":\"trial\",\"cacheVerified\":true}\n"))return GS_TRIAL_ACTIVE;
 if(!strcmp(op,"status")&&GS_TRIAL_EXACT("{\"ok\":true,\"state\":\"degraded\",\"cacheVerified\":false}\n"))return GS_TRIAL_DEGRADED;
#undef GS_TRIAL_EXACT
 return GS_TRIAL_FAILED;
}

static void gs_trial_worker(int slot,struct gs_trial_job job,const char *op){
 int channel[2],status;
 pid_t child,got;
 if(gs_job_isolate(-1,-1,slot,15)||gs_mem_limit(RLIMIT_CORE,0)||
    prctl(PR_SET_NO_NEW_PRIVS,1UL,0UL,0UL,0UL)||pipe2(channel,O_CLOEXEC))_exit(1);
 child=fork();
 if(!child){
  char *const args[]={GS_TRIAL_CTL,(char *)op,NULL},*const env[]={"PATH=/usr/bin:/bin",NULL};
  if(dup2(channel[1],1)<0)_exit(126);
  alarm(10);
  execve(GS_TRIAL_CTL,args,env);
  _exit(127);
 }
 close(channel[1]);
 job.state=GS_TRIAL_FAILED;
 if(child>0){
  char data[96];
  size_t used=0;
  ssize_t n=-1;
  while(used<sizeof(data)){
   n=read(channel[0],data+used,sizeof(data)-used);
   if(n<0&&errno==EINTR)continue;
   if(n<=0)break;
   used+=(size_t)n;
  }
  close(channel[0]);
  do{got=waitpid(child,&status,0);}while(got<0&&errno==EINTR);
  if(n==0&&got==child&&WIFEXITED(status))
   job.state=gs_trial_result(op,WEXITSTATUS(status),data,used);
 }
 _exit(pwrite(slot,&job,sizeof(job),0)==sizeof(job)?0:1);
}

static int gs_trial_command(FILE *out,const char *op){
 static const char *const states[]={"running","trial_active","trial_degraded","trial_stopped","conflict","filter_active","filter_degraded","filter_stopped","failed"};
 int poll_job=!strncmp(op,"poll ",5);
 const char *verb=!strcmp(op,"start")?"trial":!strcmp(op,"status")?"status":!strcmp(op,"stop")?"stop":
                  !strcmp(op,"filter")?"filter":!strcmp(op,"filter-status")?"filter-status":
                  !strcmp(op,"filter-stop")?"filter-stop":NULL;
 if(!GS_DDNS_WEB||geteuid()||(!poll_job&&!verb)||access(GS_TRIAL_CTL,X_OK)||access(GS_SMART_CTL,X_OK))return -1;
 if(poll_job&&(strlen(op+5)!=32||strspn(op+5,"0123456789abcdef")!=32))return -1;
 if(verb&&(!strcmp(verb,"trial")||!strcmp(verb,"filter"))&&gs_volume_memory(NULL,NULL)<65536)return -1;
 int slot=gs_job_slot("smart-trial",poll_job?-1:1);
 if(slot<0)return -1;
 struct gs_trial_job job={0};
 struct statfs fs;
 int busy=flock(slot,LOCK_EX|LOCK_NB),rc=-1;
 long long now=gs_mem_ms();
 if((busy&&(!poll_job||errno!=EWOULDBLOCK))||now<0||fstatfs(slot,&fs)||
    (unsigned long)fs.f_type!=0x01021994UL)goto done;
 if(poll_job){
  if(pread(slot,&job,sizeof(job),0)!=sizeof(job)||memcmp(job.id,op+5,33)||
     job.started<0||now<job.started||now-job.started>=60000||job.state>GS_TRIAL_FAILED)goto done;
  fprintf(out,"{\"ok\":true,\"state\":\"%s\"}",states[busy?GS_TRIAL_WAIT:job.state?job.state:GS_TRIAL_FAILED]);
  rc=0;
 }else{
  sigset_t all,prev;
  job.started=now;
  if(gs_job_token(job.id)||ftruncate(slot,0)||pwrite(slot,&job,sizeof(job),0)!=sizeof(job))goto done;
  sigfillset(&all);
  if(sigprocmask(SIG_SETMASK,&all,&prev))goto done;
  pid_t child=fork();
  if(!child)gs_trial_worker(slot,job,verb);
  sigprocmask(SIG_SETMASK,&prev,NULL);
  if(child<0)goto done;
  fprintf(out,"{\"ok\":true,\"state\":\"running\",\"jobId\":\"%s\"}",job.id);
  rc=0;
 }
done:
 close(slot);
 return rc;
}
#endif
