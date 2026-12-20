#ifndef GS_PACKAGE_H
#define GS_PACKAGE_H
#include "memrun.h"
#include "async_memory.h"
#ifdef __APPLE__
#include <CommonCrypto/CommonDigest.h>
#define GS_DIGEST(data,n,out) CC_SHA256(data,(CC_LONG)(n),out)
#else
#include <openssl/sha.h>
#define GS_DIGEST(data,n,out) SHA256(data,n,out)
#endif

#define GS_INSTALL "install:memcheck\n"
#define GS_REPAIR "repair:memcheck\n"
#define GS_UPGRADE "upgrade:memcheck\n"
#define GS_ROLLBACK "rollback:memcheck"
#define GS_STAGE GS_HOME "/memcheck.stage"
#define GS_FILE GS_HOME "/memcheck.sh"
#define GS_BYTES 634
#define GS_BYTES11 853
/* SHA-256 of the reviewed 1.0 file. Never trust a digest supplied by a client. */
static int gs_pinned(const char *data){
 static const unsigned char pin[32]={
  0xd3,0xa7,0x71,0x36,0x37,0x78,0xd7,0x61,0xc7,0xaa,0x42,0x31,0x4a,0x30,0x09,0x42,
  0x0b,0xc8,0x51,0xa6,0x3c,0x51,0xc2,0x14,0xc8,0xb9,0xe3,0xbd,0x0b,0x82,0xb1,0x00};
 unsigned char hash[32];
 return GS_DIGEST((const unsigned char *)data,GS_BYTES,hash)&&!memcmp(hash,pin,sizeof(pin));
}

/* The approved rollback image lives in the firmware, never on USB or in
   a mutable backup selected by the client. Recheck it before every switch. */
static const char gs_original[]=
 "#!/bin/sh\n"
 "# GS7 Center memcheck 1.0. Values in KiB.\n"
 "PATH=/bin:/usr/bin:/sbin:/usr/sbin\n"
 "LC_ALL=C\n"
 "export PATH LC_ALL\n"
 "exec awk '\n"
 "/^(MemTotal|MemAvailable|SwapTotal|SwapFree):/ {\n"
 "    if (NF != 3 || $2 !~ /^[0-9]+$/ || $3 != \"kB\" || seen[$1]++) {\n"
 "        bad = 1\n"
 "        exit 1\n"
 "    }\n"
 "    value[$1] = $2\n"
 "    count++\n"
 "}\n"
 "END {\n"
 "    if (bad || count != 4 || value[\"MemTotal:\"] + 0 < 1 ||\n"
 "        value[\"MemAvailable:\"] + 0 > value[\"MemTotal:\"] + 0 ||\n"
 "        value[\"SwapFree:\"] + 0 > value[\"SwapTotal:\"] + 0) exit 1\n"
 "    printf \"%s %s %s %s\\n\", value[\"MemTotal:\"], value[\"MemAvailable:\"], value[\"SwapTotal:\"], value[\"SwapFree:\"]\n"
 "}' /proc/meminfo\n";

static int gs_version(const char *data,size_t n){
 static const unsigned char pin11[32]={
  0x73,0x7a,0x4a,0x95,0x06,0xcd,0x35,0x13,0xfb,0xbf,0x94,0xcd,0x78,0x68,0x31,0x5f,
  0xb6,0xf3,0x21,0x8a,0xa4,0x7e,0x9d,0x14,0xa3,0x3b,0x6e,0xcb,0x0e,0xdf,0x0d,0x72};
 unsigned char hash[32];
 if(n==GS_BYTES)return gs_pinned(data)?10:0;
 if(n==GS_BYTES11&&GS_DIGEST((const unsigned char *)data,n,hash)&&!memcmp(hash,pin11,32))return 11;
 return 0;
}

static int gs_repair_target(const struct stat *original,const struct stat *current){
 mode_t permissions=current->st_mode&07777;
 return S_ISREG(current->st_mode)&&current->st_uid==geteuid()&&
        (permissions==0600||permissions==0400)&&current->st_nlink==1&&
        current->st_dev==original->st_dev&&current->st_ino==original->st_ino&&
        current->st_size==original->st_size;
}

/* Caller holds the directory lock and has already verified the payload.
   Keep the damaged inode available until the new directory entry is synced. */
static int gs_repair(int dir,const struct stat *original,const char *payload){
 struct stat current;
 char tmp[]=GS_HOME "/pkg.XXXXXX",backup[sizeof(tmp)+4],data[GS_BYTES11];
 int old=-1,stage=-1,rc=-1;
 if(!gs_repair_target(original,original))return -1;
 old=open(GS_FILE,O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
 if(old<0)return -1;
 if(flock(old,LOCK_EX|LOCK_NB)||fstat(old,&current)||!gs_repair_target(original,&current))goto done;
 /* A failed read is not evidence that a healthy installation needs repair. */
 if((current.st_size==GS_BYTES||current.st_size==GS_BYTES11)&&
    (read(old,data,current.st_size)!=current.st_size||gs_version(data,current.st_size)))goto done;
 stage=mkstemp(tmp);
 if(stage<0)goto done;
 if(write(stage,payload,GS_BYTES)!=GS_BYTES||fsync(stage)||
    pread(stage,data,sizeof(data),0)!=GS_BYTES||!gs_pinned(data))goto clean;
 if(lstat(GS_FILE,&current)||!gs_repair_target(original,&current))goto clean;
 snprintf(backup,sizeof(backup),"%s.old",tmp);
 if(link(GS_FILE,backup))goto clean;
 if(fsync(dir)||rename(tmp,GS_FILE)){
  unlink(backup);
  goto clean;
 }
 if(fsync(dir)||unlink(backup)){
  /* If storage also refuses rollback, preserve the old inode at backup. */
  if(!rename(backup,GS_FILE))fsync(dir);
  goto done;
 }
 rc=0;
 goto done;
clean:
 unlink(tmp);
done:
 if(stage>=0)close(stage);
 close(old);
 return rc;
}

/* Only a version transition uses this reserved name. After an interrupted
   write the next mutation discards it, never promoting a leftover file. */
static int gs_clear_stage(void){
 struct stat st;
 if(lstat(GS_STAGE,&st))return errno==ENOENT?0:-1;
 if(!gs_repair_target(&st,&st))return -1;
 return unlink(GS_STAGE);
}

/* Caller holds the private directory and active inode locks. No metadata
   pointer is needed: the verified active file itself determines the version. */
static int gs_replace(const char *payload,size_t n,const struct stat *original){
 char check[GS_BYTES11];
 struct stat current;
 int stage,rc=-1;
 if(!gs_version(payload,n))return -1;
 stage=open(GS_STAGE,O_RDWR|O_CREAT|O_EXCL|O_NOFOLLOW,0600);
 if(stage<0)return -1;
 if(write(stage,payload,n)!=(ssize_t)n||fsync(stage)||
    pread(stage,check,n,0)!=(ssize_t)n||memcmp(check,payload,n)||
    fstat(stage,&current)||!gs_repair_target(&current,&current)||current.st_size!=(off_t)n)goto fail;
 if(original&&(lstat(GS_FILE,&current)||!gs_repair_target(original,&current)))goto fail;
 if(rename(GS_STAGE,GS_FILE))goto fail;
 rc=0;
 goto done;
fail:
 unlink(GS_STAGE);
done:
 close(stage);
 return rc;
}

static int gs_package_request(struct gs_job_reply *job,const char *op,const char **state,unsigned long memory[4],
                      const char **version,int *rollback){
 int start=job&&!strcmp(op,GS_START);
 int query=job&&!strncmp(op,GS_POLL,sizeof(GS_POLL)-1);
 int install=!strncmp(op,GS_INSTALL,sizeof(GS_INSTALL)-1);
 int repair=!strncmp(op,GS_REPAIR,sizeof(GS_REPAIR)-1);
 int upgrade=!strncmp(op,GS_UPGRADE,sizeof(GS_UPGRADE)-1);
 int revert=!strcmp(op,GS_ROLLBACK);
 int run=start||!strcmp(op,"run:memcheck"),remove_pkg=!strcmp(op,"remove:memcheck");
 int dir=-1,fd=-1,rc=-1,valid=0;
 struct stat st,current;
 char data[GS_BYTES11],tmp[]=GS_HOME "/pkg.XXXXXX";
 const char *payload=install?op+sizeof(GS_INSTALL)-1:repair?op+sizeof(GS_REPAIR)-1:
                     upgrade?op+sizeof(GS_UPGRADE)-1:revert?gs_original:NULL;
 *state="absent";*version="";*rollback=0;
 if(payload&&gs_version(payload,strlen(payload))!=(upgrade?11:10))return -1;
 if(install&&mkdir(GS_HOME,0700)&&errno!=EEXIST)return -1;
 dir=open(GS_HOME,O_RDONLY|O_DIRECTORY|O_NOFOLLOW);
 if(dir<0)return errno==ENOENT&&!run&&!query&&!payload?0:-1;
 if(fstat(dir,&st)||st.st_uid!=geteuid()||(st.st_mode&0077)||flock(dir,LOCK_EX|LOCK_NB))goto done;
 if((payload||remove_pkg)&&gs_clear_stage())goto done;
 if(repair){
  if(lstat(GS_FILE,&st)||gs_repair(dir,&st,payload))goto done;
  *state="installed";*version="1.0";rc=0;goto done;
 }
 if(remove_pkg){
  /* Never follow a corrupt symlink when removing it. */
  if(lstat(GS_FILE,&st)){
   if(errno==ENOENT)rc=0;
   goto done;
  }
  if(S_ISREG(st.st_mode)){
   fd=open(GS_FILE,O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
   if(fd<0||flock(fd,LOCK_EX|LOCK_NB))goto done;
  }
  if(unlink(GS_FILE)&&errno!=ENOENT)goto done;
  rc=fsync(dir);goto done;
 }
 if(lstat(GS_FILE,&st)){
  if(errno!=ENOENT||run||query||upgrade||revert)goto done;
  if(!install){rc=0;goto done;}
  fd=mkstemp(tmp);
  if(fd<0)goto done;
  if(write(fd,payload,GS_BYTES)!=GS_BYTES||fsync(fd)||rename(tmp,GS_FILE)){
   unlink(tmp);goto done;
  }
  if(fsync(dir))goto done;
  *state="installed";*version="1.0";rc=0;goto done;
 }
 if(gs_repair_target(&st,&st)&&(st.st_size==GS_BYTES||st.st_size==GS_BYTES11)){
  fd=open(GS_FILE,O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
  if(fd>=0&&!fstat(fd,&current)&&gs_repair_target(&st,&current)&&
     read(fd,data,st.st_size)==st.st_size)valid=gs_version(data,st.st_size);
 }
 if(upgrade||revert){
  if(valid!=(upgrade?10:11)||flock(fd,LOCK_EX|LOCK_NB))goto done;
  if(gs_replace(payload,strlen(payload),&st))goto done;
  if(fsync(dir)){
   /* Best effort after failed directory sync. If storage is still failing,
      status revalidates the sole active entry before it can be executed. */
   if(!gs_replace(data,st.st_size,NULL))fsync(dir);
   goto done;
  }
  valid=upgrade?11:10;
 }
 *state=valid?"installed":"invalid";
 *version=valid==10?"1.0":valid==11?"1.1":"";
 *rollback=valid==11&&sizeof(gs_original)-1==GS_BYTES&&gs_pinned(gs_original);
#ifdef __linux__
 if(query){
  if(valid)rc=gs_job_poll(op+sizeof(GS_POLL)-1,&st,job,memory);
  goto done;
 }
#else
 if(start||query)goto done;
#endif
 if(run){
  int stream[2];
  /* Keep the verified inode locked until the diagnostic completes. */
  if(!valid||flock(fd,LOCK_EX|LOCK_NB))goto done;
  close(dir);dir=-1;
  if(pipe(stream))goto done;
  if(write(stream[1],data,st.st_size)!=st.st_size){close(stream[1]);close(stream[0]);goto done;}
  close(stream[1]);
#ifdef __linux__
  if(start)rc=gs_job_start(stream[0],fd,&st,job);
  else
#endif
  rc=gs_memrun(stream[0],memory);
  close(stream[0]);
 }else if(!install||valid==10)rc=0;
done:
 if(fd>=0)close(fd);
 if(dir>=0)close(dir);
 return rc;
}
static inline int gs_package(const char *op,const char **state,unsigned long memory[4],
                             const char **version,int *rollback){
 return gs_package_request(NULL,op,state,memory,version,rollback);
}
#endif
