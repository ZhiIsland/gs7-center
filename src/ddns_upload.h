/* HTTPS only. One tmpfs slot shared by local transfers and fixed-source
 * downloads. The HTTP process never opens a client-chosen path or runs a
 * client-supplied executable. Only pinned installers can publish to JFFS or USB. */
#if defined(__linux__) && defined(GS_DDNS_WEB)
#include <sys/vfs.h>
#define GS_DDNS_BLOCK 131072U
#define GS_DDNS_MAX_BODY (GS_DDNS_BLOCK+64U)
#define GS_DDNS_TTL 180000
enum gs_ddns_phase { GS_RECEIVING=1,GS_INSTALLING,GS_INSTALLED,GS_FAILED };
struct gs_ddns_upload {
 char token[33];
 long long started;
 unsigned int received;
 enum gs_ddns_phase phase;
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

static int gs_ddns_room(int usb){
 char bits[GS_COUNT+1];
 if(usb&&(gs_update("status",bits)||bits[3]!='1'))return 0;
 struct gs_capacity space;
 unsigned long long needed=GS_DDNS_REQUIRED_KIB;
 const char *state=gs_ddns_probe(&space,&needed);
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
  char *const args[]={GS_DDNS_CTL,download?"download":"install",NULL};
  char *const usb_args[]={GS_VOLUME_CTL,"ddns-import",rec.label,rec.device,rec.marker,"ddns-go",NULL};
  char *const env[]={"PATH=/usr/bin:/bin",NULL};
  if(!download&&(lseek(fd,sizeof(rec),SEEK_SET)!=(off_t)sizeof(rec)||dup2(fd,0)<0))_exit(126);
  alarm(130);
  if(rec.label[0])execve(GS_VOLUME_CTL,usb_args,env);
  else execve(GS_DDNS_CTL,args,env);
  _exit(127);
 }
 rec.phase=GS_FAILED;
 if(child>0){
  do{got=waitpid(child,&status,0);}while(got<0&&errno==EINTR);
  if(got==child&&WIFEXITED(status)&&WEXITSTATUS(status)==0)rec.phase=GS_INSTALLED;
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
static int gs_ddns_transfer(FILE *out,const char *op,const unsigned char *data,size_t bytes){
 int usb=!strncmp(op,"begin-usb ",10),commit_usb=!strncmp(op,"commit-usb ",11);
 int start=usb||!strcmp(op,"begin"),download=!strcmp(op,"download"),rc=-1;
 int poll_job=!strncmp(op,"poll ",5),abort_job=!strncmp(op,"abort ",6);
 int remove_client=!strcmp(op,"remove");
 int commit=commit_usb||!strncmp(op,"commit ",7);
 struct gs_ddns_upload rec={0};
 struct statfs fs;
 struct stat st;
 long long now=gs_mem_ms();
 if(!GS_DDNS_WEB||geteuid()!=0||now<0)return -1;
 if(!remove_client&&!start&&!download&&!poll_job&&!abort_job&&!commit&&!data)return -1;
 int fd=gs_job_slot("ddns-package",1);
 if(fd<0)return -1;
 if(fstatfs(fd,&fs)||(unsigned long)fs.f_type!=0x01021994UL||fstat(fd,&st))goto done;
 int busy=flock(fd,LOCK_EX|LOCK_NB);
 if(busy&&(!poll_job||errno!=EWOULDBLOCK))goto done;
 int found=pread(fd,&rec,sizeof(rec),0)==sizeof(rec);
 int live=found&&rec.started>=0&&now>=rec.started&&now-rec.started<GS_DDNS_TTL;
 if(!busy&&found&&!live&&ftruncate(fd,0))goto done;
 if(start||download||remove_client){
  if(live&&rec.phase==GS_RECEIVING)goto done;
  if(remove_client){
   if(ftruncate(fd,0))goto done;
   rc=gs_ddns_command(out,"remove");
   goto done;
  }
  if(!gs_ddns_room(usb)||!fs.f_bsize||(!download&&
     (unsigned long long)fs.f_bavail*fs.f_bsize<GS_DDNS_BYTES+4194304ULL))goto done;
  memset(&rec,0,sizeof(rec));
  if(usb&&gs_ddns_destination(&rec,op+10))goto done;
  if(gs_job_token(rec.token)||ftruncate(fd,0))goto done;
  rec.started=now;rec.phase=GS_RECEIVING;
  if(download){rc=gs_ddns_submit(out,fd,&rec,1);goto done;}
  if(gs_ddns_save(fd,&rec))goto done;
  fprintf(out,"{\"ok\":true,\"state\":\"receiving\",\"jobId\":\"%s\"}",rec.token);
  rc=0;goto done;
 }
 if(!live||rec.token[32]||strspn(rec.token,"0123456789abcdef")!=32)goto done;
 if(data){
  unsigned int left;
  char expected[64];
  if(rec.phase!=GS_RECEIVING||rec.received>=GS_DDNS_BYTES||
     st.st_size!=(off_t)(sizeof(rec)+rec.received))goto done;
  snprintf(expected,sizeof(expected),"chunk %s %u",rec.token,rec.received);
  left=GS_DDNS_BYTES-rec.received;
  if(strcmp(op,expected)||bytes!=(left>GS_DDNS_BLOCK?GS_DDNS_BLOCK:left))goto done;
  if(pwrite(fd,data,bytes,st.st_size)!=(ssize_t)bytes)goto done;
  rec.received+=(unsigned)bytes;
  if(gs_ddns_save(fd,&rec))goto done;
  fprintf(out,"{\"ok\":true,\"state\":\"receiving\",\"received\":%u}",rec.received);
  rc=0;goto done;
 }
 if(strcmp(strchr(op,' ')+1,rec.token))goto done;
 if(poll_job&&rec.phase>=GS_INSTALLING&&rec.phase<=GS_FAILED){
  const char *result=busy?"running":rec.phase==GS_INSTALLED?"installed":"failed";
  fprintf(out,"{\"ok\":true,\"state\":\"%s\"}",result);rc=0;
 }else if(rec.phase==GS_RECEIVING){
  if(abort_job&&!ftruncate(fd,0)){
   fputs("{\"ok\":true,\"state\":\"aborted\"}",out);rc=0;
  }else if(commit&&commit_usb==!!rec.label[0]&&rec.received==GS_DDNS_BYTES&&st.st_size==(off_t)(sizeof(rec)+GS_DDNS_BYTES)&&gs_ddns_room(commit_usb))
   rc=gs_ddns_submit(out,fd,&rec,0);
 }
done:
 close(fd);
 return rc;
}
#endif
