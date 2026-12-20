#ifndef GS_DDNS_STATUS_H
#define GS_DDNS_STATUS_H
#include "ddns_spec.h"
#ifdef GS_DDNS_JFFS
#include <sys/vfs.h>
#endif

/* Metadata snapshot only. Never open the executable, config or staging file.
 * "present" does not authenticate bytes or imply service readiness. */
static const char *gs_ddns_probe(long long *avail, unsigned long long *required){
 char path[]=GS_HOME,*name=strrchr(path,'/');
 int flags=O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC,fd,next,i;
 struct stat base,st;
 struct statvfs fs;
 const char *dirs[2],*result="unknown";
#ifdef GS_DDNS_JFFS
 struct statfs mount_info;
 uid_t owner=0;
#else
 uid_t owner=geteuid(); /* host-only fixture */
#endif
 if(!name||name==path)return result;
 *name++=0;
 dirs[0]=name;dirs[1]="ddns-go";
 fd=open(path,flags);
 if(fd<0)return result;
#ifdef GS_DDNS_JFFS
 if(fstatfs(fd,&mount_info)||(unsigned long)mount_info.f_type!=0x24051905UL)goto done;
#endif
 if(fstat(fd,&base))goto done;
 if(!fstatvfs(fd,&fs)&&fs.f_frsize){
  unsigned long long unit=fs.f_frsize,reserve=GS_DDNS_RESERVE_KIB*1024ULL;
  unsigned long long blocks=(GS_DDNS_BYTES+unit-1)/unit+(reserve+unit-1)/unit;
  *required=(blocks*unit+1023)/1024;
  if(!(fs.f_flag&ST_RDONLY))*avail=fs.f_bavail*unit/1024;
 }
 for(i=0;i<2;i++){
  next=openat(fd,dirs[i],flags);
  if(next<0){
   if(errno==ENOENT)result="absent";
   else if(errno==ELOOP||errno==ENOTDIR||errno==EACCES)result="invalid";
   goto done;
  }
  close(fd);fd=next;
  if(fstat(fd,&st))goto done;
  if(st.st_dev!=base.st_dev||st.st_uid!=owner||(st.st_mode&07777)!=0700){
   result="invalid";goto done;
  }
 }
 if(fstatat(fd,"client",&st,AT_SYMLINK_NOFOLLOW)){
  if(errno==ENOENT)result="absent";
 }else{
  result=S_ISREG(st.st_mode)&&st.st_dev==base.st_dev&&st.st_uid==owner&&
         st.st_nlink==1&&(st.st_mode&07777)==0500&&st.st_size==GS_DDNS_BYTES?
         "present":"invalid";
 }
done:
 close(fd);
 return result;
}

static void gs_ddns_status(FILE *stream){
 long long avail=-1;
 unsigned long long required=GS_DDNS_REQUIRED_KIB;
 const char *state=gs_ddns_probe(&avail,&required);
 fprintf(stream,",\"ddnsGo\":{\"state\":\"%s\",\"freeKiB\":%lld,\"requiredKiB\":%llu",state,avail,required);
#if defined(__linux__) && defined(GS_DDNS_WEB)
 if(GS_DDNS_WEB)fputs(",\"control\":true,\"upload\":true,\"download\":true,\"remove\":true",stream);
#endif
 fputc('}',stream);
}
#endif
