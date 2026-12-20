/* Installer only. USB transfers, initial installs and restore stay pinned
 * to expected (6.18.2). Both internal builds have exactly GS_DDNS_BYTES. */
#include <sys/syscall.h>
#define PREVIOUS ".client.previous"
static const unsigned char next_expected[32]={
    0xa4,0x2d,0x77,0x0e,0x97,0x7a,0x31,0x2a,0x5c,0x07,0xfc,0xef,0x68,0x1b,0xfd,0x24,
    0xa8,0x4e,0xcf,0x3f,0x01,0x24,0xc6,0x2f,0x99,0x3f,0x8d,0x4d,0xeb,0xb0,0x88,0x6e
};

enum client_version { CLIENT_UNKNOWN, CLIENT_BASE, CLIENT_NEXT };
static enum client_version identify(const unsigned char *hash){
    if(!memcmp(hash,expected,sizeof(expected)))return CLIENT_BASE;
    if(!memcmp(hash,next_expected,sizeof(next_expected)))return CLIENT_NEXT;
    return CLIENT_UNKNOWN;
}

/* No two-rename emulation. A filesystem without exchange support leaves
 * the original client in place and the caller discards its own staging file. */
static int exchange_clients(int dir){
#ifdef SYS_renameat2
    return syscall(SYS_renameat2,dir,PREVIOUS,dir,CLIENT,2U); /* RENAME_EXCHANGE */
#else
    (void)dir;
    errno=ENOSYS;
    return -1;
#endif
}
