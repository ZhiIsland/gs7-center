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
#include "../src/center_api.h"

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

static void installed(const char *op){
 assert(strstr(request(op),"\"uptime\":\"installed\",\"uptimeVersion\":\"1.0\""));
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

int main(void){
 char script[GS_UPTIME_BYTES+1]={0},install[512],other[1024];
 struct stat st;
 unsigned long values[4]={0};
 assert(fread(script,1,sizeof(script),stdin)==GS_UPTIME_BYTES);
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
 assert(!chmod(GS_UPTIME_FILE,0644));
 assert(strstr(request("status"),"\"uptime\":\"invalid\""));
 deny(GS_UPTIME_START);deny(install);
 assert(!chmod(GS_UPTIME_FILE,0600));
 int fd=open(GS_UPTIME_FILE,O_WRONLY);
 assert(fd>=0&&write(fd,"X",1)==1);close(fd);
 assert(strstr(request("status"),"\"uptime\":\"invalid\""));
 deny(GS_UPTIME_START);deny(install);
 assert(strstr(request(GS_UPTIME_REMOVE),"\"uptime\":\"absent\""));
 assert(!symlink("memcheck.sh",GS_UPTIME_FILE));
 assert(strstr(request("status"),"\"uptime\":\"invalid\""));
 deny(GS_UPTIME_START);deny(install);
 assert(strstr(request(GS_UPTIME_REMOVE),"\"memcheck\":\"installed\""));
 assert(!access(GS_FILE,F_OK)&&access(GS_UPTIME_FILE,F_OK));
 puts("PASS uptime install, status, digest, locked file, malformed output, cross-plugin rejection and removal");
 return 0;
}
