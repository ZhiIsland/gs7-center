#ifndef GS_PACKAGE_H
#define GS_PACKAGE_H
#include "memrun.h"
#ifdef __APPLE__
#include <CommonCrypto/CommonDigest.h>
#define GS_DIGEST(data,n,out) CC_SHA256(data,(CC_LONG)(n),out)
#else
#include <openssl/sha.h>
#define GS_DIGEST(data,n,out) SHA256(data,n,out)
#endif

#define GS_INSTALL "install:memcheck\n"
#define GS_FILE GS_HOME "/memcheck.sh"
#define GS_BYTES 634
/* SHA-256 of the reviewed 1.0 file. Never trust a digest supplied by a client. */
static int gs_pinned(const char *data){
 static const unsigned char pin[32]={
  0xd3,0xa7,0x71,0x36,0x37,0x78,0xd7,0x61,0xc7,0xaa,0x42,0x31,0x4a,0x30,0x09,0x42,
  0x0b,0xc8,0x51,0xa6,0x3c,0x51,0xc2,0x14,0xc8,0xb9,0xe3,0xbd,0x0b,0x82,0xb1,0x00};
 unsigned char hash[32];
 return GS_DIGEST((const unsigned char *)data,GS_BYTES,hash)&&!memcmp(hash,pin,sizeof(pin));
}
static int gs_package(const char *op,const char **state,unsigned long memory[4]){
 int install=!strncmp(op,GS_INSTALL,sizeof(GS_INSTALL)-1);
 int run=!strcmp(op,"run:memcheck"),remove_pkg=!strcmp(op,"remove:memcheck");
 int dir=-1,fd=-1,rc=-1,valid=0;
 struct stat st;
 char data[GS_BYTES],tmp[]=GS_HOME "/pkg.XXXXXX";
 const char *payload=install?op+sizeof(GS_INSTALL)-1:NULL;
 *state="absent";
 if(install&&(strlen(payload)!=GS_BYTES||!gs_pinned(payload)))return -1;
 if(install&&mkdir(GS_HOME,0700)&&errno!=EEXIST)return -1;
 dir=open(GS_HOME,O_RDONLY|O_DIRECTORY|O_NOFOLLOW);
 if(dir<0)return errno==ENOENT&&!run&&!install?0:-1;
 if(fstat(dir,&st)||st.st_uid!=geteuid()||(st.st_mode&0077)||flock(dir,LOCK_EX|LOCK_NB))goto done;
 if(remove_pkg){
  /* The directory serializes name changes. A running diagnostic owns only
     the file lock. Never follow a corrupt symlink when removing it. */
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
  if(errno!=ENOENT||run)goto done;
  if(!install){rc=0;goto done;}
  fd=mkstemp(tmp);
  if(fd<0)goto done;
  if(write(fd,payload,GS_BYTES)!=GS_BYTES||fsync(fd)||rename(tmp,GS_FILE)){
   unlink(tmp);goto done;
  }
  if(fsync(dir))goto done;
  *state="installed";rc=0;goto done;
 }
 if(S_ISREG(st.st_mode)&&st.st_uid==geteuid()&&st.st_size==GS_BYTES&&
    !(st.st_mode&0077)&&st.st_nlink==1){
  fd=open(GS_FILE,O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
  valid=fd>=0&&read(fd,data,sizeof(data))==GS_BYTES&&gs_pinned(data);
 }
 *state=valid?"installed":"invalid";
 if(run){
  int stream[2];
  /* Acquire in directory -> file order, then let status and unrelated
     updates proceed while the parent retains the diagnostic's lock. */
  if(!valid||flock(fd,LOCK_EX|LOCK_NB))goto done;
  close(dir);dir=-1;
  /* Only execute the verified snapshot, never reopen the path in the shell. */
  if(pipe(stream))goto done;
  if(write(stream[1],data,sizeof(data))!=GS_BYTES){close(stream[1]);close(stream[0]);goto done;}
  close(stream[1]);
  rc=gs_memrun(stream[0],memory);
  close(stream[0]);
 }else if(!install||valid)rc=0;
done:
 if(fd>=0)close(fd);
 if(dir>=0)close(dir);
 return rc;
}
#endif
