/* No executable, service account, volume or network required. Exercise the
 * child exit race between waitpid(WNOHANG) and the supervisor's sleep. */
#define main installer_main
#include "ddns_install.c"
#undef main
#include <assert.h>

static int release_fd=-1, forced;
int __real_ppoll(struct pollfd *, nfds_t, const struct timespec *, const sigset_t *);
int __wrap_ppoll(struct pollfd *fds,nfds_t count,const struct timespec *ts,const sigset_t *mask){
    assert(!ts && mask && !sigismember(mask,SIGCHLD));
    if(release_fd>=0){
        assert(write(release_fd,"Q",1)==1);
        release_fd=-1;
        sigset_t pending;
        do {
            assert(!sigpending(&pending));
        } while(!sigismember(&pending,SIGCHLD));
        forced++;
    }
    return __real_ppoll(fds,count,ts,mask);
}

int main(void){
    alarm(6);
    sigset_t blocked,original;
    sigemptyset(&blocked);
    sigaddset(&blocked,SIGCHLD);
    assert(!sigprocmask(SIG_BLOCK,&blocked,&original));
    sigdelset(&original,SIGCHLD);
    struct sigaction action={.sa_handler=child_changed,.sa_flags=SA_NOCLDSTOP};
    sigemptyset(&action.sa_mask);
    assert(!sigaction(SIGCHLD,&action,NULL));
    int command[2],logs[2],gate[2];
    assert(!pipe(command)&&!pipe(logs)&&!pipe(gate));
    pid_t pid=fork();
    assert(pid>=0);
    if(!pid){
        close(logs[1]);
        char byte;
        _exit(read(gate[0],&byte,1)==1&&byte=='Q'?0:1);
    }
    close(logs[1]);
    struct pollfd fds[2]={{command[0],POLLIN,0},{logs[0],POLLIN,0}};
    assert(await_service(pid,fds,&original)==1 && (fds[1].revents&POLLHUP));
    fds[1].fd=-1;
    assert(write(command[1],"?",1)==1);
    assert(await_service(pid,fds,&original)==1 && (fds[0].revents&POLLIN));
    char byte;
    assert(read(command[0],&byte,1)==1 && byte=='?');
    release_fd=gate[1];
    assert(await_service(pid,fds,&original)==0 && forced==1);
    assert(waitpid(pid,NULL,WNOHANG)==-1 && errno==ECHILD);
    puts("PASS closed logs, control still responsive, pending SIGCHLD wakes ppoll and reaps client");
    return 0;
}
