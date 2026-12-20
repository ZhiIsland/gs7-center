#ifndef GS_PACKAGE_H
#define GS_PACKAGE_H
#ifdef __APPLE__
#include <CommonCrypto/CommonDigest.h>
#define GS_DIGEST(data,n,out) CC_SHA256(data,(CC_LONG)(n),out)
#else
#include <openssl/sha.h>
#define GS_DIGEST(data,n,out) SHA256(data,n,out)
#endif

/* Shared release pins for the installer and the isolated volume worker. */
#define GS_BYTES 634
#define GS_BYTES11 853
#define GS_UPTIME_BYTES 418
#define GS_UPTIME_BYTES11 679
static int gs_uptime_version(const char *data,size_t size){
 static const unsigned char uptime_pin[32]={
  0x35,0xc2,0x22,0x2b,0x33,0x3e,0x35,0xf1,0x7c,0x10,0xd0,0xd5,0x0b,0xda,0x95,0x3a,
  0xd5,0xe6,0x88,0x57,0xc6,0x7c,0x08,0xa6,0xdc,0x22,0xc4,0x1c,0x60,0x4d,0xc3,0xf1};
 static const unsigned char uptime_pin11[32]={
  0x16,0x3d,0xaa,0xef,0xe5,0x5a,0xcf,0xc7,0xcd,0x75,0xb2,0xd2,0x8f,0xcd,0x5c,0x3f,
  0xab,0x84,0xb3,0x9d,0x82,0x82,0xb0,0xfe,0xd4,0xf5,0xfb,0x18,0x45,0x16,0xc8,0xc8};
 unsigned char hash[32];
 if((size!=GS_UPTIME_BYTES&&size!=GS_UPTIME_BYTES11)||
    !GS_DIGEST((const unsigned char *)data,size,hash))return 0;
 if(size==GS_UPTIME_BYTES)return memcmp(hash,uptime_pin,sizeof(hash))?0:10;
 return memcmp(hash,uptime_pin11,sizeof(hash))?0:11;
}

/* SHA-256 of the reviewed 1.0 file. Never trust a digest supplied by a client. */
static int gs_pinned(const char *data){
 static const unsigned char pin[32]={
  0xd3,0xa7,0x71,0x36,0x37,0x78,0xd7,0x61,0xc7,0xaa,0x42,0x31,0x4a,0x30,0x09,0x42,
  0x0b,0xc8,0x51,0xa6,0x3c,0x51,0xc2,0x14,0xc8,0xb9,0xe3,0xbd,0x0b,0x82,0xb1,0x00};
 unsigned char hash[32];
 return GS_DIGEST((const unsigned char *)data,GS_BYTES,hash)&&!memcmp(hash,pin,sizeof(pin));
}

static int gs_version(const char *data,size_t n){
 static const unsigned char pin11[32]={
  0x73,0x7a,0x4a,0x95,0x06,0xcd,0x35,0x13,0xfb,0xbf,0x94,0xcd,0x78,0x68,0x31,0x5f,
  0xb6,0xf3,0x21,0x8a,0xa4,0x7e,0x9d,0x14,0xa3,0x3b,0x6e,0xcb,0x0e,0xdf,0x0d,0x72};
 unsigned char hash[32];
 if(n==GS_BYTES)return gs_pinned(data)?10:0;
 if(n==GS_BYTES11&&GS_DIGEST((const unsigned char *)data,n,hash)&&!memcmp(hash,pin11,32))return 11;
 return 0;
}

#ifndef GS_DIAG_PINS_ONLY
#include "memrun.h"
#include "async_memory.h"

#define GS_INSTALL "install:memcheck\n"
#define GS_REPAIR "repair:memcheck\n"
#define GS_UPGRADE "upgrade:memcheck\n"
#define GS_ROLLBACK "rollback:memcheck"
#define GS_STAGE GS_HOME "/memcheck.stage"
#define GS_FILE GS_HOME "/memcheck.sh"
#define GS_UPTIME_INSTALL "install:uptime\n"
#define GS_UPTIME_UPGRADE "upgrade:uptime\n"
#define GS_UPTIME_REPAIR "repair:uptime\n"
#define GS_UPTIME_ROLLBACK "rollback:uptime"
#define GS_UPTIME_STAGE GS_HOME "/uptime.stage"
#define GS_UPTIME_START "start:uptime"
#define GS_UPTIME_POLL "poll:uptime:"
#define GS_UPTIME_CANCEL "cancel:uptime:"
#define GS_UPTIME_REMOVE "remove:uptime"
#define GS_UPTIME_FILE GS_HOME "/uptime.sh"

static inline int gs_uptime_op(const char *op){
 return !strcmp(op,GS_UPTIME_START)||!strcmp(op,GS_UPTIME_REMOVE)||
        !strcmp(op,GS_UPTIME_ROLLBACK)||
        !strncmp(op,GS_UPTIME_REPAIR,sizeof(GS_UPTIME_REPAIR)-1)||
        !strncmp(op,GS_UPTIME_UPGRADE,sizeof(GS_UPTIME_UPGRADE)-1)||
        !strncmp(op,GS_UPTIME_INSTALL,sizeof(GS_UPTIME_INSTALL)-1)||
        !strncmp(op,GS_UPTIME_CANCEL,sizeof(GS_UPTIME_CANCEL)-1)||
        !strncmp(op,GS_UPTIME_POLL,sizeof(GS_UPTIME_POLL)-1);
}

static const char gs_uptime_original[]=
 "#!/bin/sh\n"
 "# GS7 Center uptime 1.0. Whole seconds since boot.\n"
 "PATH=/bin:/usr/bin:/sbin:/usr/sbin\n"
 "LC_ALL=C\n"
 "export PATH LC_ALL\n"
 "exec awk '\n"
 "{\n"
 "    if (NR != 1 || $0 !~ /^[0-9]+[.][0-9][0-9] [0-9]+[.][0-9][0-9]$/ ||\n"
 "        length($1) > 13 || length($2) > 23) {\n"
 "        bad = 1\n"
 "        exit 1\n"
 "    }\n"
 "    seconds = substr($1, 1, length($1) - 3)\n"
 "}\n"
 "END {\n"
 "    if (bad || NR != 1) exit 1\n"
 "    printf \"%s\\n\", seconds\n"
 "}' /proc/uptime\n";

/* A surviving version line is only a repair hint. It can never authorize
   execution, upgrade or rollback. Reject ambiguous lengths between releases. */
static int gs_uptime_hint(const char *data,size_t size){
 static const char v10[]="# GS7 Center uptime 1.0. Whole seconds since boot.\n";
 static const char v11[]="# GS7 Center uptime 1.1. Whole seconds since boot.\n";
 const size_t offset=sizeof("#!/bin/sh\n")-1;
 if(size<offset+sizeof(v10)-1||data[offset-1]!='\n')return 0;
 if(size!=GS_UPTIME_BYTES11&&!memcmp(data+offset,v10,sizeof(v10)-1))return 10;
 if(size!=GS_UPTIME_BYTES&&!memcmp(data+offset,v11,sizeof(v11)-1))return 11;
 return 0;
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

static int gs_repair_target(const struct stat *original,const struct stat *current){
 mode_t permissions=current->st_mode&07777;
 return S_ISREG(current->st_mode)&&current->st_uid==geteuid()&&
        (permissions==0600||permissions==0400)&&current->st_nlink==1&&
        current->st_dev==original->st_dev&&current->st_ino==original->st_ino&&
        current->st_size==original->st_size;
}

#define GS_OLD GS_HOME "/pkg.memcheck.old"
#define GS_UPTIME_OLD GS_HOME "/pkg.uptime.old"

/* A crash between link and rename leaves exactly two names for the damaged
   inode. Neither a third link nor a different backup permits this recovery. */
static int gs_repair_pair(const char *backup,const struct stat *st){
 struct stat old;
 mode_t mode=st->st_mode&07777;
 return st->st_nlink==2&&S_ISREG(st->st_mode)&&st->st_uid==geteuid()&&
        (mode==0600||mode==0400)&&!lstat(backup,&old)&&S_ISREG(old.st_mode)&&
        old.st_nlink==2&&old.st_dev==st->st_dev&&old.st_ino==st->st_ino;
}

static int gs_recover_repair(int dir,int uptime){
 const char *file=uptime?GS_UPTIME_FILE:GS_FILE;
 const char *backup=uptime?GS_UPTIME_OLD:GS_OLD;
 struct stat st,active,saved;
 char data[GS_BYTES11];
 if(lstat(backup,&saved))return errno==ENOENT?0:-1;
 if(lstat(file,&st)||!S_ISREG(st.st_mode))return -1;
 int fd=open(file,O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
 if(fd<0)return -1;
 int rc=-1;
 if(flock(fd,LOCK_EX|LOCK_NB)||fstat(fd,&active)||st.st_ino!=active.st_ino||
    st.st_dev!=active.st_dev)goto done;
 if(!gs_repair_pair(backup,&active)){
  /* After rename, retain the old inode until the new active file has
     passed the firmware pins and the directory has been synced. */
  if(!gs_repair_target(&saved,&saved)||!gs_repair_target(&st,&active)||
     active.st_size<=0||active.st_size>(off_t)sizeof(data)||
     read(fd,data,sizeof(data))!=active.st_size||
     !(uptime?gs_uptime_version:gs_version)(data,active.st_size)||fsync(dir))goto done;
 }
 struct stat check;
 if(lstat(backup,&check)||check.st_dev!=saved.st_dev||check.st_ino!=saved.st_ino||
    check.st_nlink!=saved.st_nlink||lstat(file,&check)||check.st_dev!=active.st_dev||
    check.st_ino!=active.st_ino||unlink(backup)||fsync(dir))goto done;
 rc=0;
done:
 close(fd);
 return rc;
}

/* Caller holds the directory lock and has already verified the payload.
   Keep the damaged inode available until the new directory entry is synced. */
static int gs_repair(int dir,const struct stat *original,const char *payload,int uptime){
 const char *file=uptime?GS_UPTIME_FILE:GS_FILE;
 const size_t bytes=strlen(payload);
 const int version=uptime?gs_uptime_version(payload,bytes):gs_version(payload,bytes);
 struct stat current;
 const char *tmp=uptime?GS_UPTIME_STAGE:GS_STAGE;
 const char *backup=uptime?GS_UPTIME_OLD:GS_OLD;
 char data[GS_BYTES11];
 int old=-1,stage=-1,rc=-1;
 if(!version||!gs_repair_target(original,original))return -1;
 old=open(file,O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
 if(old<0)return -1;
 if(flock(old,LOCK_EX|LOCK_NB)||fstat(old,&current)||!gs_repair_target(original,&current))goto done;
 /* A failed read is not evidence that a healthy installation needs repair. */
 if(uptime){
  if((current.st_mode&07777)!=0600||current.st_size<1||current.st_size>(off_t)sizeof(data)||
     read(old,data,current.st_size)!=current.st_size||gs_uptime_version(data,current.st_size)||
     gs_uptime_hint(data,current.st_size)!=version)goto done;
 }else if((current.st_size==GS_BYTES||current.st_size==GS_BYTES11)&&
    (read(old,data,current.st_size)!=current.st_size||gs_version(data,current.st_size)))goto done;
 stage=open(tmp,O_RDWR|O_CREAT|O_EXCL|O_NOFOLLOW,0600);
 if(stage<0)goto done;
 if(write(stage,payload,bytes)!=(ssize_t)bytes||fsync(stage)||
    pread(stage,data,sizeof(data),0)!=(ssize_t)bytes||memcmp(data,payload,bytes))goto clean;
 if(lstat(file,&current)||!gs_repair_target(original,&current))goto clean;
 if(link(file,backup))goto clean;
 if(fsync(dir)||rename(tmp,file)){
  unlink(backup);
  goto clean;
 }
 if(fsync(dir)||unlink(backup)){
  /* If storage also refuses rollback, preserve the old inode at backup. */
  if(!rename(backup,file))fsync(dir);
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

/* All writes use the per-plugin reserved name. After an interrupted
   write the next mutation discards it, never promoting a leftover file. */
static int gs_clear_stage(const char *stage_file){
 struct stat st;
 if(lstat(stage_file,&st))return errno==ENOENT?0:-1;
 if(!gs_repair_target(&st,&st))return -1;
 return unlink(stage_file);
}

/* Caller holds the private directory and active inode locks. No metadata
   pointer is needed: the verified active file itself determines the version. */
static int gs_replace(const char *payload,size_t n,const struct stat *original,int uptime){
 const char *file=uptime?GS_UPTIME_FILE:GS_FILE;
 const char *stage_file=uptime?GS_UPTIME_STAGE:GS_STAGE;
 char check[GS_BYTES11];
 struct stat current;
 int stage,rc=-1;
 if(!(uptime?gs_uptime_version(payload,n):gs_version(payload,n)))return -1;
 stage=open(stage_file,O_RDWR|O_CREAT|O_EXCL|O_NOFOLLOW,0600);
 if(stage<0)return -1;
 if(write(stage,payload,n)!=(ssize_t)n||fsync(stage)||
    pread(stage,check,n,0)!=(ssize_t)n||memcmp(check,payload,n)||
    fstat(stage,&current)||!gs_repair_target(&current,&current)||current.st_size!=(off_t)n)goto fail;
 if(original&&(lstat(file,&current)||!gs_repair_target(original,&current)))goto fail;
 if(rename(stage_file,file))goto fail;
 rc=0;
 goto done;
fail:
 unlink(stage_file);
done:
 close(stage);
 return rc;
}

static int gs_package_request(struct gs_job_reply *job,const char *op,const char **state,unsigned long memory[4],
                      const char **version,int *rollback,int uptime){
 const char *file=uptime?GS_UPTIME_FILE:GS_FILE;
 const char *cancel_prefix=uptime?GS_UPTIME_CANCEL:GS_CANCEL;
 int cancel=job&&!strncmp(op,cancel_prefix,strlen(cancel_prefix));
 const char *poll_prefix=cancel?cancel_prefix:uptime?GS_UPTIME_POLL:GS_POLL;
 const char *install_prefix=uptime?GS_UPTIME_INSTALL:GS_INSTALL;
 const char *repair_prefix=uptime?GS_UPTIME_REPAIR:GS_REPAIR;
 const char *upgrade_prefix=uptime?GS_UPTIME_UPGRADE:GS_UPGRADE;
 const char *original=uptime?gs_uptime_original:gs_original;
 const size_t bytes=uptime?GS_UPTIME_BYTES:GS_BYTES;
 int (*identify)(const char *,size_t)=uptime?gs_uptime_version:gs_version;
 int start=job&&!strcmp(op,uptime?GS_UPTIME_START:GS_START);
 int query=job&&!strncmp(op,poll_prefix,strlen(poll_prefix));
 int install=!strncmp(op,install_prefix,strlen(install_prefix));
 int repair=!strncmp(op,repair_prefix,strlen(repair_prefix));
 int upgrade=!strncmp(op,upgrade_prefix,strlen(upgrade_prefix));
 int revert=!strcmp(op,uptime?GS_UPTIME_ROLLBACK:GS_ROLLBACK);
 int run=start||(!uptime&&!strcmp(op,"run:memcheck"));
 int remove_pkg=!strcmp(op,uptime?GS_UPTIME_REMOVE:"remove:memcheck");
 int dir=-1,fd=-1,rc=-1,valid=0;
 struct stat st,current;
 char data[GS_BYTES11];
 const char *payload=install?op+strlen(install_prefix):repair?op+strlen(repair_prefix):
                     upgrade?op+strlen(upgrade_prefix):revert?original:NULL;
 int incoming=payload?identify(payload,strlen(payload)):0;
 *state="absent";*version="";*rollback=0;
 if(payload&&(!incoming||(incoming!=(upgrade?11:10)&&!(uptime&&repair))))return -1;
 if(install&&mkdir(GS_HOME,0700)&&errno!=EEXIST)return -1;
 dir=open(GS_HOME,O_RDONLY|O_DIRECTORY|O_NOFOLLOW);
 if(dir<0)return errno==ENOENT&&!run&&!query&&!payload?0:-1;
 if(fstat(dir,&st)||st.st_uid!=geteuid()||(st.st_mode&0077)||flock(dir,LOCK_EX|LOCK_NB))goto done;
 if((payload||remove_pkg)&&(gs_recover_repair(dir,uptime)||gs_clear_stage(uptime?GS_UPTIME_STAGE:GS_STAGE)))goto done;
 if(repair){
  if(lstat(file,&st)||gs_repair(dir,&st,payload,uptime))goto done;
  valid=incoming;goto report;
 }
 if(remove_pkg){
  /* Never follow a corrupt symlink when removing it. */
  if(lstat(file,&st)){
   if(errno==ENOENT)rc=0;
   goto done;
  }
  if(S_ISREG(st.st_mode)){
   fd=open(file,O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
   if(fd<0||flock(fd,LOCK_EX|LOCK_NB))goto done;
  }
  if(unlink(file)&&errno!=ENOENT)goto done;
  rc=fsync(dir);goto done;
 }
 if(lstat(file,&st)){
  if(errno!=ENOENT||run||query||upgrade||revert)goto done;
  if(!install){rc=0;goto done;}
  if(gs_replace(payload,bytes,NULL,uptime)||fsync(dir))goto done;
  *state="installed";*version="1.0";rc=0;goto done;
 }
 /* A read-only status may offer repair for a matching interrupted pair.
    Never run or upgrade the linked file, even if it looks intact. */
 if(uptime&&!strcmp(op,"status")&&gs_repair_pair(GS_UPTIME_OLD,&st)&&
    st.st_size>0&&st.st_size<=(off_t)sizeof(data)){
  fd=open(file,O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
  if(fd>=0&&read(fd,data,sizeof(data))==st.st_size){
   int hint=gs_uptime_hint(data,st.st_size);
   *version=hint==10?"1.0":hint==11?"1.1":"";
  }
  goto report;
 }
 if(gs_repair_target(&st,&st)&&(uptime?(st.st_size>0&&st.st_size<=(off_t)sizeof(data)&&(st.st_mode&07777)==0600):
                                  (st.st_size==GS_BYTES||st.st_size==GS_BYTES11))){
  fd=open(file,O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
  if(fd>=0&&!fstat(fd,&current)&&gs_repair_target(&st,&current)&&
     read(fd,data,st.st_size)==st.st_size){
   valid=identify(data,st.st_size);
   if(uptime&&!valid){
    int hint=gs_uptime_hint(data,st.st_size);
    *version=hint==10?"1.0":hint==11?"1.1":"";
   }
  }
 }
 if(upgrade||revert){
  if(valid!=(upgrade?10:11)||flock(fd,LOCK_EX|LOCK_NB))goto done;
  if(gs_replace(payload,strlen(payload),&st,uptime))goto done;
  if(fsync(dir)){
   /* Best effort after failed directory sync. If storage is still failing,
      status revalidates the sole active entry before it can be executed. */
   if(!gs_replace(data,st.st_size,NULL,uptime))fsync(dir);
   goto done;
  }
  valid=upgrade?11:10;
 }
report:
 *state=valid?"installed":"invalid";
 if(valid)*version=valid==10?"1.0":"1.1";
 *rollback=valid==11&&strlen(original)==bytes&&identify(original,bytes)==10;
#ifdef __linux__
 if(query){
  if(valid)rc=gs_job_poll(op+strlen(poll_prefix),&st,job,memory,uptime,cancel);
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
  if(start)rc=gs_job_start(stream[0],fd,&st,job,uptime);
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
 return gs_package_request(NULL,op,state,memory,version,rollback,0);
}
#endif /* !GS_DIAG_PINS_ONLY */
#endif
