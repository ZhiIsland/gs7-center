#ifndef GS_CHILD_FDS_H
#define GS_CHILD_FDS_H
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stddef.h>
#include <unistd.h>
#ifdef __linux__
#include <sys/syscall.h>
#include <stdint.h>
#endif

/* Called only in a private, single-threaded child or the local CLI. The 58624
 * kernel predates close_range. Walk live descriptors without libc allocation
 * after fork. Directory positions in Linux procfs follow descriptor numbers. */
static int gs_close_inherited(long limit,int a,int b,int c){
 if(limit<3||limit>INT_MAX)return -1;
#if defined(__linux__) && defined(SYS_close_range)
 if(a<3&&b<3&&c<3&&!syscall(SYS_close_range,3U,~0U,0U))return 0;
#endif
#if defined(__linux__) && defined(SYS_getdents64)
 {
  struct gs_dirent64 {
   uint64_t ino;
   int64_t offset;
   unsigned short length;
   unsigned char type;
   char name[];
  };
  union { uint64_t align; char data[2048]; } buf;
  int dir=open("/proc/self/fd",O_RDONLY|O_CLOEXEC|O_DIRECTORY|O_NOFOLLOW);
  if(dir<0)return -1;
  for(;;){
   long size=syscall(SYS_getdents64,dir,buf.data,sizeof(buf.data));
   if(size<0&&errno==EINTR)continue;
   if(size<0)goto fail;
   if(!size)return close(dir);
   for(long pos=0;pos<size;){
    const struct gs_dirent64 *e=(const void *)(buf.data+pos);
    const size_t base=offsetof(struct gs_dirent64,name);
    if((size_t)(size-pos)<=base||e->length<=base||e->length>size-pos||e->length%8)goto fail;
    pos+=e->length;
    if(e->name[0]=='.')continue;
    int fd=0;
    size_t j=0;
    for(;j<e->length-base&&e->name[j];j++){
     int d=e->name[j]-'0';
     if(d<0||d>9||fd>(INT_MAX-d)/10)goto fail;
     fd=fd*10+d;
    }
    if(!j||j==e->length-base)goto fail;
    if(fd>=3&&fd!=dir&&fd!=a&&fd!=b&&fd!=c&&close(fd))goto fail;
   }
  }
fail:
  close(dir);
  return -1;
 }
#else
 for(int i=3;i<limit;i++)
  if(i!=a&&i!=b&&i!=c&&close(i)<0&&errno!=EBADF)return -1;
 return 0;
#endif
}
#endif
