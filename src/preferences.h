#ifndef GS_PREFERENCES_H
#define GS_PREFERENCES_H
/* Two reviewed display preferences. Include after gs_settings_root/room.
   No arbitrary keys, paths, secrets or executable content enter this file. */
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>

#define GS_PREF_FILE "preferences"
#define GS_PREF_STAGE ".preferences.new"
#define GS_PREF_DEFAULT "1MD\n"
#define GS_PREF_LEN (sizeof(GS_PREF_DEFAULT)-1)

static int gs_pref_private(const struct stat *st,dev_t device){
 return S_ISREG(st->st_mode)&&st->st_dev==device&&st->st_uid==geteuid()&&
        (st->st_mode&07777)==0600&&st->st_nlink==1;
}

/* Missing means defaults. Invalid data is neither displayed nor overwritten. */
static int gs_pref_read(int dir,dev_t device,const char *name,char *value){
 struct stat st,opened;
 memcpy(value,GS_PREF_DEFAULT,GS_PREF_LEN);
 if(fstatat(dir,name,&st,AT_SYMLINK_NOFOLLOW))return errno==ENOENT?0:-1;
 if(!gs_pref_private(&st,device)||st.st_size!=GS_PREF_LEN)return -1;
 int fd=openat(dir,name,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
 if(fd<0)return -1;
 int valid=!fstat(fd,&opened)&&gs_pref_private(&opened,device)&&opened.st_ino==st.st_ino&&
           opened.st_size==GS_PREF_LEN&&read(fd,value,GS_PREF_LEN)==GS_PREF_LEN&&
           value[0]=='1'&&(value[1]=='M'||value[1]=='G')&&
           (value[2]=='D'||value[2]=='C')&&value[3]=='\n';
 close(fd);
 return valid?1:-1;
}

static int gs_pref_pair(const char *s){
 return (s[0]=='M'||s[0]=='G')&&(s[1]=='D'||s[1]=='C');
}

static const char *gs_pref_update(const char *command,char *value){
 const char *error="preferences_rejected";
 char path[]=GS_HOME,*name=strrchr(path,'/'),check[GS_PREF_LEN],old[GS_PREF_LEN];
 const int flags=O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC;
 struct stat base,home,current;
 int root=-1,dir=-1,fd=-1,created=0,key=0;
 char next=0;
 const char *restore=NULL;
 if(!GS_DDNS_WEB||!name||name==path)return error;
 if(!strcmp(command,"set memcheck MiB")||!strcmp(command,"reset memcheck")){key=1;next='M';}
 else if(!strcmp(command,"set memcheck GiB")){key=1;next='G';}
 else if(!strcmp(command,"set uptime detailed")||!strcmp(command,"reset uptime")){key=2;next='D';}
 else if(!strcmp(command,"set uptime compact")){key=2;next='C';}
 else if(!strncmp(command,"restore ",8)&&strlen(command)==13&&command[10]==' '&&
         gs_pref_pair(command+8)&&gs_pref_pair(command+11))restore=command+8;
 else if(strcmp(command,"status"))return error;
 *name++=0;
 root=gs_settings_root(path,&base);
 if(root<0)return "preferences_storage";
 dir=openat(root,name,flags);
 if(dir<0&&errno==ENOENT){
  memcpy(value,GS_PREF_DEFAULT,GS_PREF_LEN);
  if(restore){
   if(memcmp(restore,value+1,2)){error="preferences_conflict";goto done;}
   if(!memcmp(restore+3,value+1,2)){error=NULL;goto done;}
  }else if(!key||next==value[key]){error=NULL;goto done;}
  error="preferences_storage";
  if(!gs_settings_room(root,2)||(mkdirat(root,name,0700)&&errno!=EEXIST)||fsync(root))goto done;
  dir=openat(root,name,flags);
 }
 error="preferences_rejected";
 if(dir<0||fstat(dir,&home)||home.st_dev!=base.st_dev||home.st_uid!=geteuid()||
    (home.st_mode&07777)!=0700)goto done;
 if(flock(dir,LOCK_EX|LOCK_NB)){error="preferences_busy";goto done;}
 int present=gs_pref_read(dir,home.st_dev,GS_PREF_FILE,old);
 if(present<0)goto done;
 memcpy(value,old,GS_PREF_LEN);
 /* Compare both previewed values under the same lock before a single replacement. */
 if(restore){
  if(memcmp(restore,old+1,2)){error="preferences_conflict";goto done;}
  memcpy(value+1,restore+3,2);
 }else if(key)value[key]=next;
 if(!memcmp(value,old,GS_PREF_LEN)){error=NULL;goto done;}
 error="preferences_storage";
 if(!gs_settings_room(dir,1))goto done;
 /* A crash can leave an incomplete stage. Never promote or follow it. */
 if(!fstatat(dir,GS_PREF_STAGE,&current,AT_SYMLINK_NOFOLLOW)){
  if(!gs_pref_private(&current,home.st_dev)||unlinkat(dir,GS_PREF_STAGE,0))goto done;
 }else if(errno!=ENOENT)goto done;
 fd=openat(dir,GS_PREF_STAGE,O_CREAT|O_EXCL|O_NOFOLLOW|O_WRONLY|O_CLOEXEC,0600);
 if(fd<0)goto done;
 created=1;
 if(write(fd,value,GS_PREF_LEN)!=GS_PREF_LEN||fsync(fd))goto done;
 int rc=close(fd);fd=-1;
 if(rc||!gs_settings_room(dir,0)||gs_pref_read(dir,home.st_dev,GS_PREF_STAGE,check)!=1||
    memcmp(check,value,GS_PREF_LEN))goto done;
 if(fstatat(root,name,&current,AT_SYMLINK_NOFOLLOW)||current.st_dev!=home.st_dev||
    current.st_ino!=home.st_ino||current.st_uid!=geteuid()||(current.st_mode&07777)!=0700||
    gs_pref_read(dir,home.st_dev,GS_PREF_FILE,check)!=present||memcmp(check,old,GS_PREF_LEN)){
  error="preferences_busy";goto done;
 }
 if(renameat(dir,GS_PREF_STAGE,dir,GS_PREF_FILE))goto done;
 created=0;
 error="preferences_uncertain";
 if(fsync(dir)||gs_pref_read(dir,home.st_dev,GS_PREF_FILE,check)!=1||
    memcmp(check,value,GS_PREF_LEN)||lstat(GS_HOME,&current)||
    current.st_dev!=home.st_dev||current.st_ino!=home.st_ino)goto done;
 error=NULL;
done:
 if(fd>=0)close(fd);
 if(created)unlinkat(dir,GS_PREF_STAGE,0);
 if(dir>=0)close(dir);
 close(root);
 return error;
}

static void gs_preferences_reply(FILE *stream,const char *command){
 char value[GS_PREF_LEN];
 const char *error=gs_pref_update(command,value);
 if(error){fprintf(stream,"{\"ok\":false,\"error\":\"%s\"}",error);return;}
 fprintf(stream,"{\"ok\":true,\"preferences\":{\"memcheck\":{\"unit\":\"%s\"},"
                "\"uptime\":{\"format\":\"%s\"}}}",
         value[1]=='G'?"GiB":"MiB",value[2]=='C'?"compact":"detailed");
}
#endif
