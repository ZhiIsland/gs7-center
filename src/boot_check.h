#ifndef GS7_BOOT_CHECK_H
#define GS7_BOOT_CHECK_H
/* LAN HTTPS main loop only. Do not expose this action in the request parser.
 * The helper checks the opt-in marker, client, configuration and per-boot latch
 * independently. A service restart does not reset the latch in /tmp. */
#include <signal.h>
#include <sys/stat.h>
#include <time.h>
#include "child_fds.h"

static void gs_boot_try(void){
 static int checked;
 struct timespec now;
 struct stat marker;
 if(checked||clock_gettime(CLOCK_BOOTTIME,&now)||now.tv_sec<60||
    !nvram_match("ntp_ready","1")||!nvram_match("link_internet","2"))return;
 if(lstat(GS_HOME "/ddns-go/autostart",&marker)){
  if(errno==ENOENT)checked=1;
  return;
 }
 checked=1;
 if(!S_ISREG(marker.st_mode)||marker.st_uid||marker.st_nlink!=1||
    (marker.st_mode&07777)!=0600||geteuid()||getuid())return;
 long limit=sysconf(_SC_OPEN_MAX);
 if(limit<3||limit>1048576)return;
 if(fork()!=0)return;
 char *const args[]={GS_DDNS_CTL,"auto-boot",NULL};
 char *const env[]={"PATH=/usr/bin:/bin",NULL};
 sigset_t mask;
 int fd=open("/dev/null",O_RDWR);
 if(fd<0||dup2(fd,0)<0||dup2(fd,1)<0||dup2(fd,2)<0||
    gs_close_inherited(limit,-1,-1,-1))_exit(126);
 for(int i=1;i<NSIG;i++)signal(i,SIG_DFL);
 sigemptyset(&mask);sigprocmask(SIG_SETMASK,&mask,NULL);
 execve(GS_DDNS_CTL,args,env);
 _exit(127);
}
#endif
