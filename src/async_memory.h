#ifndef GS_ASYNC_MEMORY_H
#define GS_ASYNC_MEMORY_H
#define GS_START "start:memcheck"
#define GS_POLL "poll:memcheck:"
struct gs_job_reply { char id[33]; const char *state; };
#ifdef __linux__
#ifndef GS_JOB_HOME
#define GS_JOB_HOME "/tmp/.gs7-center-jobs"
#endif
#ifndef GS_JOB_TTL_MS
#define GS_JOB_TTL_MS 30000
#endif
struct gs_job_record {
 char id[33];
 long long started;
 dev_t device;
 ino_t inode;
 struct timespec changed;
 unsigned long values[4];
 unsigned char complete;
};

/* One volatile slot. No request values in file names or process IDs. */
static int gs_job_slot(const char *name,int start){
 struct stat st;
 int dir,fd=-1;
 if(start&&mkdir(GS_JOB_HOME,0700)&&errno!=EEXIST)return -1;
 dir=open(GS_JOB_HOME,O_DIRECTORY|O_RDONLY|O_NOFOLLOW|O_CLOEXEC);
 if(dir<0)return -1;
 if(!fstat(dir,&st)&&st.st_uid==geteuid()&&(st.st_mode&07777)==0700){
  fd=openat(dir,name,O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC|
            (start?(O_RDWR|O_CREAT):O_RDONLY),0600);
  if(fd>=0&&(fstat(fd,&st)||!S_ISREG(st.st_mode)||st.st_uid!=geteuid()||
      (st.st_mode&07777)!=0600||st.st_nlink!=1)){
   close(fd);fd=-1;
  }
 }
 close(dir);
 return fd;
}

static int gs_job_isolate(int input,int lock,int slot,unsigned seconds){
 int i,nullfd;
 long limit=sysconf(_SC_OPEN_MAX);
 struct sigaction def;
 sigset_t empty;
 if(limit<6||limit>INT_MAX||slot<3)return -1;
 memset(&def,0,sizeof(def));
 def.sa_handler=SIG_DFL;
 sigemptyset(&def.sa_mask);
 for(i=1;i<NSIG;i++)
  if(i!=SIGSTOP&&i!=SIGKILL&&sigaction(i,&def,NULL)&&errno!=EINVAL)return -1;
 sigemptyset(&empty);
 if(chdir("/")||sigprocmask(SIG_SETMASK,&empty,NULL))return -1;
 alarm(seconds);
 nullfd=open("/dev/null",O_RDWR);
 if(nullfd<0)return -1;
 for(i=0;i<3;i++)if(dup2(nullfd,i)<0)return -1;
#ifdef SYS_close_range
 int highest=input>lock?input:lock;
 if(slot>highest)highest=slot;
 if(!syscall(SYS_close_range,(unsigned)highest+1,~0u,0u))limit=highest+1;
#endif
 for(i=3;i<limit;i++)
  if(i!=input&&i!=lock&&i!=slot&&close(i)<0&&errno!=EBADF)return -1;
 return 0;
}

static int gs_job_token(char id[33]){
 int rng,i;
 unsigned char token[16];
 const char hex[]="0123456789abcdef";
 rng=open("/dev/urandom",O_RDONLY|O_CLOEXEC);
 if(rng<0)return -1;
 ssize_t n=read(rng,token,sizeof(token));
 close(rng);
 if(n!=sizeof(token))return -1;
 for(i=0;i<16;i++){
  id[2*i]=hex[token[i]>>4];
  id[2*i+1]=hex[token[i]&15];
 }
 id[32]=0;
 return 0;
}

static int gs_job_start(int input,int lock,const struct stat *st,struct gs_job_reply *reply){
 struct gs_job_record rec={0};
 sigset_t all,previous;
 int slot,rc=-1;
 pid_t pid;
 if(gs_job_token(rec.id))return -1;
 rec.started=gs_mem_ms();
 rec.device=st->st_dev;rec.inode=st->st_ino;rec.changed=st->st_ctim;
 slot=gs_job_slot("memory",1);
 if(slot<0)return -1;
 if(rec.started<0||flock(slot,LOCK_EX|LOCK_NB)||ftruncate(slot,0)||
    pwrite(slot,&rec,sizeof(rec),0)!=sizeof(rec))goto done;
 sigfillset(&all);
 if(sigprocmask(SIG_SETMASK,&all,&previous))goto done;
 pid=fork();
 if(pid==0){
  /* Keep both inherited file locks until exit. Publish completion last. */
  if(input<3||lock<3||gs_job_isolate(input,lock,slot,4)||gs_mem_identity()||gs_memrun(input,rec.values))_exit(1);
  if(pwrite(slot,rec.values,sizeof(rec.values),offsetof(struct gs_job_record,values))!=sizeof(rec.values))_exit(1);
  rec.complete=1;
  _exit(pwrite(slot,&rec.complete,1,offsetof(struct gs_job_record,complete))==1?0:1);
 }
 sigprocmask(SIG_SETMASK,&previous,NULL);
 if(pid>0){
  memcpy(reply->id,rec.id,sizeof(rec.id));
  reply->state="running";rc=0;
 }
done:
 close(slot);
 return rc;
}

static int gs_job_poll(const char *id,const struct stat *st,struct gs_job_reply *reply,unsigned long values[4]){
 struct gs_job_record rec;
 int slot,busy,rc=-1;
 long long now=gs_mem_ms();
 if(strlen(id)!=32||strspn(id,"0123456789abcdef")!=32)return -1;
 slot=gs_job_slot("memory",0);
 if(slot<0)return -1;
 busy=flock(slot,LOCK_SH|LOCK_NB);
 if(busy&&errno!=EWOULDBLOCK)goto done;
 if(pread(slot,&rec,sizeof(rec),0)!=sizeof(rec)||memcmp(rec.id,id,33)||
    rec.started<0||now<rec.started||now-rec.started>=GS_JOB_TTL_MS||
    rec.device!=st->st_dev||rec.inode!=st->st_ino||
    rec.changed.tv_sec!=st->st_ctim.tv_sec||rec.changed.tv_nsec!=st->st_ctim.tv_nsec)goto done;
 memcpy(reply->id,id,33);
 reply->state=busy?"running":"failed";
 if(!busy&&rec.complete==1&&rec.values[0]&&rec.values[1]<=rec.values[0]&&rec.values[3]<=rec.values[2]){
  memcpy(values,rec.values,sizeof(rec.values));
  reply->state="done";
 }
 rc=0;
done:
 close(slot);
 return rc;
}
#endif
#endif
