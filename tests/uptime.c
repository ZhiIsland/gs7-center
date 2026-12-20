/* Private test process. Only the SDK-pinned program reaches the request handler. */
#include <assert.h>
#define GS_HOME "./config"
#define GS_JOB_HOME "./jobs"
#ifdef __linux__
#include "../src/memrun.h"
static int slow;
static int delayed(int fd,unsigned long values[4],int uptime,const struct gs_diag_control *control){
 if(!slow)return gs_diag_supervise(fd,values,uptime,control);
 /* Block the actual restricted shell on an empty pipe until cancellation. */
 int input[2];
 if(pipe(input))return -1;
 int rc=gs_diag_supervise(input[0],values,uptime,control);
 close(input[0]);close(input[1]);
 return rc;
}
#define gs_diag_supervise delayed
#endif
/* Inject storage faults into this disposable binary only. */
#include <stdio.h>
#include <string.h>
#include <unistd.h>
static int fault, syncs;
static int test_sync(int fd){
 syncs++;
 return fault<=3&&fault==syncs?-1:fsync(fd);
}
static int test_rename(const char *a,const char *b){
 if(fault==4)return -1;
 if(fault==5)_exit(88);
 int rc=rename(a,b);
 if(!rc&&fault==6)_exit(88);
 return rc;
}
static ssize_t test_write(int fd,const void *data,size_t size){
 return write(fd,data,fault==7?size-1:size);
}
static ssize_t test_readback(int fd,void *dest,size_t size,off_t offset){
 ssize_t n=pread(fd,dest,size,offset);
 if(n>0&&fault==8)((char *)dest)[0]^=1;
 return n;
}
#define fsync test_sync
#define rename test_rename
#define write test_write
#define pread test_readback
#include "../src/center_api.h"
#undef fsync
#undef rename
#undef write
#undef pread

static char output[8192];

static const char *request(const char *op){
 FILE *in=tmpfile(),*out=tmpfile();
 assert(in&&out);
 assert(fputs(op,in)>=0);
 rewind(in);
 gs_input(NULL,in,(int)strlen(op),NULL);
 gs_output(NULL,out);
 assert(ftell(out)>0&&ftell(out)<(long)sizeof(output));
 rewind(out);
 output[fread(output,1,sizeof(output)-1,out)]=0;
 fclose(in);fclose(out);
 return output;
}

static void deny(const char *op){
 assert(!strcmp(request(op),"{\"ok\":false}"));
}

static int latest;
static void installed(const char *op){
 assert(strstr(request(op),"\"uptime\":\"installed\""));
 assert(strstr(output,latest?"\"uptimeVersion\":\"1.1\"":"\"uptimeVersion\":\"1.0\""));
 assert(strstr(output,latest?"\"uptimeRollback\":1":"\"uptimeRollback\":0"));
 assert(strstr(output,"\"uptimeRepairVersion\":\"\""));
}

#ifdef __linux__
static void token(const char *op,char id[33]){
 installed(op);
 const char *p=strstr(output,"\"jobId\":\"");
 assert(p&&strstr(output,"\"jobState\":\"running\""));
 p+=strlen("\"jobId\":\"");
 assert(strspn(p,"0123456789abcdef")==32&&p[32]=='"');
 memcpy(id,p,32);id[32]=0;
 assert(!strstr(output,"\"uptimeSeconds\"")&&!strstr(output,"\"memory\""));
}

static void reap(void){
 int status;
 pid_t pid;
 do pid=waitpid(-1,&status,0);while(pid>0||(pid<0&&errno==EINTR));
 assert(errno==ECHILD);
}

static unsigned long seconds(void){
 unsigned long n;
 FILE *file=fopen("/proc/uptime","r");
 assert(file&&fscanf(file,"%lu",&n)==1);
 fclose(file);
 return n;
}

static void cancel_test(void){
 char first[33],other[33],op[80],accepted[33];
 slow=1;
 token(GS_UPTIME_START,first);
 token(GS_START,other);
 slow=0;
 poll(NULL,0,60);
 snprintf(op,sizeof(op),GS_UPTIME_CANCEL "%s",other);deny(op);
 snprintf(op,sizeof(op),GS_CANCEL "%s",first);deny(op);
 snprintf(op,sizeof(op),GS_UPTIME_CANCEL "%s",first);
 long long before=gs_mem_ms();
 token(op,accepted);assert(!strcmp(accepted,first));
 deny(op);
 snprintf(op,sizeof(op),GS_POLL "%s",other);
 installed(op);assert(strstr(output,"\"jobState\":\"running\""));
 snprintf(op,sizeof(op),GS_CANCEL "%s",other);
 token(op,accepted);assert(!strcmp(accepted,other));
 reap();
 assert(gs_mem_ms()-before<1000);
 for(int i=0;i<2;i++){
  snprintf(op,sizeof(op),"%s%s",i?GS_UPTIME_POLL:GS_POLL,i?first:other);
  installed(op);
  assert(strstr(output,"\"jobState\":\"cancelled\"")&&!strstr(output,"\"memory\"")&&
         !strstr(output,"\"uptimeSeconds\""));
 }
 snprintf(op,sizeof(op),GS_UPTIME_CANCEL "%s",first);deny(op);
 puts("PASS independent cancellation of two real blocked jobs without exposing partial results");
}

static void async_test(void){
 char first[33],other[33],op[80];
 unsigned long before=seconds(),received;
 assert(strstr(request("status"),"\"uptimeAsync\":1"));
 token(GS_UPTIME_START,first);
 token(GS_START,other);
 reap();
 snprintf(op,sizeof(op),GS_UPTIME_POLL "%s",other);deny(op);
 snprintf(op,sizeof(op),GS_POLL "%s",first);deny(op);
 snprintf(op,sizeof(op),GS_UPTIME_POLL "%s",first);
 installed(op);
 assert(!strstr(output,"\"memory\""));
 if(geteuid()!=0){
  assert(strstr(output,"\"jobState\":\"failed\"")&&!strstr(output,"\"uptimeSeconds\""));
  puts("PASS refusal without dedicated UID/GID");
 }else{
  const char *p=strstr(output,"\"uptimeSeconds\":");
  assert(strstr(output,"\"jobState\":\"done\"")&&p);
  assert(sscanf(p,"\"uptimeSeconds\":%lu",&received)==1&&received>=before&&received<=seconds());
  char mem[80];
  snprintf(mem,sizeof(mem),GS_POLL "%s",other);
  installed(mem);
  assert(strstr(output,"\"memory\":[")&&!strstr(output,"\"uptimeSeconds\""));
  /* Inspect the actual restricted shell with a constant test-only identity probe.
     No client-supplied code is executed by this test. */
  const char probe[]="test \"$(id -u)\" = 48732 && test \"$(id -g)\" = 48732 && "
                     "test \"$(ulimit -f)\" = 0 && test \"$(ulimit -n)\" -le 32 && echo 0\n";
  int fds[2];unsigned long values[4];
  assert(!pipe(fds)&&write(fds[1],probe,sizeof(probe)-1)==sizeof(probe)-1);
  close(fds[1]);assert(!gs_diagrun(fds[0],values,1)&&!values[0]);close(fds[0]);
  puts("PASS uptime seconds, UID/GID 48732, resource limits and independent async jobs");
 }
 if(geteuid()==0)cancel_test();
 token(GS_UPTIME_START,other);
 reap();
 deny(op);
 snprintf(op,sizeof(op),GS_UPTIME_POLL "%s",other);
 assert(strstr(request(GS_UPTIME_REMOVE),"\"uptime\":\"absent\""));
 deny(op);
}
#endif

static void interrupted(const char *op,int point){
 pid_t pid=fork();
 assert(pid>=0);
 if(!pid){fault=point;request(op);_exit(89);}
 int status;
 assert(waitpid(pid,&status,0)==pid&&WIFEXITED(status)&&WEXITSTATUS(status)==88);
}

static void recover(const char *op,int point){
 fault=point;syncs=0;deny(op);fault=0;
 assert(access(GS_UPTIME_STAGE,F_OK));
}

static void damaged(void){
 int fd=open(GS_UPTIME_FILE,O_WRONLY);
 assert(fd>=0&&write(fd,"X",1)==1);
 close(fd);
 assert(strstr(request("status"),"\"uptime\":\"invalid\""));
 assert(strstr(output,"\"uptimeVersion\":\"\"")&&strstr(output,"\"uptimeRollback\":0"));
 assert(strstr(output,latest?"\"uptimeRepairVersion\":\"1.1\"":"\"uptimeRepairVersion\":\"1.0\""));
 deny(GS_UPTIME_START);
}

static void transitions(const char *old,const char *next){
 char upgrade[1024],repair[1024],fix[1024],wrong[1024];
 snprintf(upgrade,sizeof(upgrade),GS_UPTIME_UPGRADE "%s",next);
 snprintf(repair,sizeof(repair),GS_UPTIME_REPAIR "%s",old);
 snprintf(fix,sizeof(fix),GS_UPTIME_REPAIR "%s",next);
 snprintf(wrong,sizeof(wrong),GS_UPTIME_INSTALL "%s",next);deny(wrong);
 snprintf(wrong,sizeof(wrong),GS_UPTIME_UPGRADE "%s",old);deny(wrong);
 snprintf(wrong,sizeof(wrong),GS_UPTIME_UPGRADE "%s",gs_original);deny(wrong);
 snprintf(wrong,sizeof(wrong),GS_UPGRADE "%s",next);deny(wrong);
 snprintf(wrong,sizeof(wrong),GS_UPTIME_UPGRADE "%s",next);
 wrong[strlen(wrong)-2]^=1;deny(wrong);
 int stale=open(GS_STAGE,O_WRONLY|O_CREAT|O_EXCL,0600);
 assert(stale>=0);close(stale);
 const int errors[]={1,2,4,7,8};
 for(latest=0;latest<2;latest++){
  const char *op=latest?GS_UPTIME_ROLLBACK:upgrade;
  const char *same=latest?fix:repair;
  const char *mismatch=latest?repair:fix;
  installed("status");
  deny(same);deny(mismatch);deny(latest?upgrade:GS_UPTIME_ROLLBACK);
  int locked=open(GS_UPTIME_FILE,O_RDONLY);
  assert(locked>=0&&!flock(locked,LOCK_EX|LOCK_NB));
  deny(op);close(locked);
  for(size_t i=0;i<sizeof(errors)/sizeof(errors[0]);i++){
   recover(op,errors[i]);installed("status");
  }
  damaged();deny(mismatch);deny(op);
  for(int i=1;i<=8;i++){
   if(i==5||i==6)continue;
   recover(same,i);
   assert(strstr(request("status"),"\"uptime\":\"invalid\""));
  }
  installed(same);
  interrupted(op,5);
  assert(!access(GS_UPTIME_STAGE,F_OK));installed("status");
  interrupted(op,6);
  assert(access(GS_UPTIME_STAGE,F_OK));
  assert(!access(GS_STAGE,F_OK));
 }
 latest=0;
 installed("status");
 assert(!unlink(GS_STAGE));
 latest=1;
 installed(upgrade);
 assert(strstr(output,"\"memcheckVersion\":\"1.0\""));
#ifdef __linux__
 async_test();
 latest=0;
 snprintf(wrong,sizeof(wrong),GS_UPTIME_INSTALL "%s",old);
 installed(wrong);
 latest=1;installed(upgrade);
#endif
 latest=0;
 installed(GS_UPTIME_ROLLBACK);
 assert(!strcmp(old,gs_uptime_original));
 puts("PASS uptime 1.1 upgrade, matched repairs, interruption recovery, stage isolation and offline rollback");
}

int main(void){
 char script[GS_UPTIME_BYTES+1]={0},next[GS_UPTIME_BYTES11+1]={0},install[512],other[1024];
 struct stat st;
 unsigned long values[4]={0};
 assert(fread(script,1,GS_UPTIME_BYTES,stdin)==GS_UPTIME_BYTES);
 assert(fread(next,1,sizeof(next),stdin)==GS_UPTIME_BYTES11);
 assert(gs_uptime_version(next,GS_UPTIME_BYTES11)==11);
 assert(gs_uptime_version(script,GS_UPTIME_BYTES)==10);
 assert(!gs_mem_parse("0\n",2,values,1)&&values[0]==0);
 const char *invalid[]={"","1","1 2 3 4\n","-1\n","01.2\n","1\n2\n","12345678901\n"};
 for(unsigned i=0;i<sizeof(invalid)/sizeof(invalid[0]);i++)
  assert(gs_mem_parse(invalid[i],strlen(invalid[i]),values,1));
 assert(strstr(request("status"),"\"uptime\":\"absent\"")&&access(GS_HOME,F_OK));
 snprintf(install,sizeof(install),GS_UPTIME_INSTALL "%s",script);
 install[sizeof(GS_UPTIME_INSTALL)-1]='X';deny(install);
 install[sizeof(GS_UPTIME_INSTALL)-1]=script[0];
 snprintf(other,sizeof(other),GS_UPTIME_INSTALL "%s",gs_original);deny(other);
 snprintf(other,sizeof(other),GS_INSTALL "%s",script);deny(other);
 deny("run:uptime");deny("repair:uptime\n");deny("upgrade:uptime\n");deny(GS_UPTIME_START);
 deny(GS_UPTIME_POLL "short");deny("install:uptime\n");
 assert(access(GS_HOME,F_OK));
 installed(install);
 assert(!stat(GS_UPTIME_FILE,&st)&&st.st_size==GS_UPTIME_BYTES&&(st.st_mode&07777)==0600);
 installed(install);
 int lock=open(GS_UPTIME_FILE,O_RDONLY|O_NOFOLLOW);
 assert(lock>=0&&!flock(lock,LOCK_EX|LOCK_NB));
 deny(GS_UPTIME_START);deny(GS_UPTIME_REMOVE);
 close(lock);
 snprintf(other,sizeof(other),GS_INSTALL "%s",gs_original);
 installed(other);
 assert(strstr(output,"\"memcheck\":\"installed\""));
#ifdef __linux__
 async_test();
 installed(install);
#else
 deny(GS_UPTIME_START);
#endif
 transitions(script,next);
 assert(!chmod(GS_UPTIME_FILE,0644));
 assert(strstr(request("status"),"\"uptime\":\"invalid\""));
 deny(GS_UPTIME_START);deny(install);
 assert(!chmod(GS_UPTIME_FILE,0600));
 int fd=open(GS_UPTIME_FILE,O_WRONLY);
 assert(fd>=0&&write(fd,"X",1)==1);close(fd);
 assert(strstr(request("status"),"\"uptime\":\"invalid\""));
 deny(GS_UPTIME_START);deny(install);
 assert(!truncate(GS_UPTIME_FILE,1));
 assert(strstr(request("status"),"\"uptimeRepairVersion\":\"\""));
 snprintf(other,sizeof(other),GS_UPTIME_REPAIR "%s",script);
 deny(other);
 assert(strstr(request(GS_UPTIME_REMOVE),"\"uptime\":\"absent\""));
 assert(!symlink("memcheck.sh",GS_UPTIME_FILE));
 assert(strstr(request("status"),"\"uptime\":\"invalid\""));
 deny(GS_UPTIME_START);deny(install);
 assert(strstr(request(GS_UPTIME_REMOVE),"\"memcheck\":\"installed\""));
 assert(!access(GS_FILE,F_OK)&&access(GS_UPTIME_FILE,F_OK));
 puts("PASS uptime install, status, digest, locked file, malformed output, cross-plugin rejection and removal");
 return 0;
}
