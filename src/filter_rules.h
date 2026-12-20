#ifndef GS_FILTER_RULES_H
#define GS_FILTER_RULES_H

/* Linux only. Rules are literals, never shell input, URLs or DNS queries.
 * The trial keeps a shared lock on a separate inode across rule replacements. */
#include <openssl/sha.h>
#include <stddef.h>
#include <stdlib.h>
#include <sys/statvfs.h>
#ifdef GS_DDNS_JFFS
#define SMART_REQUIRE_UBIFS 1
#endif
#include "smart_files.h"

#define GS_FILTER_EMPTY "00000000000000000000000000000000"
struct gs_filter_snapshot {
    char rules[16][128];
    unsigned count;
    char revision[33];
    int rollback;
};

/* Fixed width, byte fields only. The digest detects storage damage, not
 * authorship. A one-step undo and the current list are published together. */
struct gs_filter_record {
    char tag[4],revision[33],active[2048],previous[2048];
    unsigned char digest[32];
};

static inline int gs_filter_word(const char *set,const char *name) {
    char needle[130];
    snprintf(needle,sizeof(needle)," %s ",name);
    return strstr(set,needle)!=NULL;
}

static inline int gs_filter_name(const char *name) {
    size_t len=strlen(name);
    if (!len || len>127) return 0;
    const char *tld=strrchr(name,'.');
    if (!tld || strlen(++tld)<2 || strspn(tld,"abcdefghijklmnopqrstuvwxyz")!=strlen(tld) ||
        gs_filter_word(" local lan invalid localhost localdomain home internal intranet corp private"
                       " test example arpa onion alt i2p router domain mesh linklocal ",tld)) return 0;
    const char *start=name;
    for (const char *p=name;;p++) {
        if (*p && *p!='.') {
            if (!(*p>='a'&&*p<='z') && !(*p>='0'&&*p<='9') && *p!='-') return 0;
            continue;
        }
        if (p==start || p-start>63 || start[0]=='-' || p[-1]=='-') return 0;
        if (!*p) break;
        start=p+1;
    }
    /* Explicit common multi-label suffixes, not a complete PSL database. */
    if (gs_filter_word(" github.io pages.dev blogspot.com appspot.com cloudfront.net vercel.app netlify.app ",name))
        return 0;
    if (strlen(tld)==2 && strchr(name,'.')==tld-1) {
        char label[64]={0};
        memcpy(label,name,(size_t)(tld-name-1));
        if (gs_filter_word(" ac co com edu gov go gouv net ne org or mil nom id asn gen ltd plc sch"
                           " me firm biz info name pro int ",label)) return 0;
    }
    return 1;
}

static inline int gs_filter_parse(const char *body,struct gs_filter_snapshot *s) {
    memset(s->rules,0,sizeof(s->rules));
    s->count=0;
    while (1) {
        size_t n=strcspn(body,"\n");
        if (!n || n>127 || s->count>=16) return 0;
        char *rule=s->rules[s->count];
        memcpy(rule,body,n);
        rule[n]=0;
        if (!gs_filter_name(rule)) return 0;
        for (unsigned i=0;i<s->count;i++) if (!strcmp(rule,s->rules[i])) return 0;
        s->count++;
        if (!body[n]) return 1;
        body+=n+1;
    }
}

static inline int gs_filter_revision(const char *id) {
    return strspn(id,"0123456789abcdef")==32;
}

static inline int gs_filter_random(char revision[33]) {
    unsigned char raw[16];
    int fd=open("/dev/urandom",O_RDONLY|O_CLOEXEC);
    if (fd<0) return -1;
    ssize_t n=read(fd,raw,sizeof(raw));
    close(fd);
    if (n!=(ssize_t)sizeof(raw)) return -1;
    for (int i=0;i<16;i++) snprintf(revision+2*i,3,"%02x",raw[i]);
    return strcmp(revision,GS_FILTER_EMPTY)?0:-1;
}

static inline int gs_filter_private(int dir,const char *name,int fd) {
    struct stat st;
    return !fstat(fd,&st) && S_ISREG(st.st_mode) && !st.st_uid && st.st_nlink==1 &&
        (st.st_mode&07777)==0600 && smart_bound(dir,name,fd);
}

static inline int gs_filter_bound(int dir,int lock) {
    int home=smart_home(0);
    if (home<0) return 0;
    struct stat st;
    int ok=smart_bound(home,"filter",dir) && !fstat(dir,&st) &&
        !st.st_uid && (st.st_mode&07777)==0700 && gs_filter_private(dir,"lock",lock) &&
        !fstat(lock,&st) && !st.st_size;
    close(home);
    return ok;
}

/* Missing on a read is an empty list. A missing lock alongside a record,
 * an unexpected file type or a replaced path must never mean "no rules". */
static inline int gs_filter_lock(int create,int write_lock,int *directory) {
    int home=smart_home(create);
    if (home<0) return -1;
    int dir=-1,fd=-1,error=EPERM;
    struct stat st;
    if (create) {
        if (!mkdirat(home,"filter",0700)) {
            if (fsync(home)) goto done;
        } else if (errno!=EEXIST) goto done;
    }
    dir=smart_private(home,"filter");
    if (dir<0) { error=errno; goto done; }
    if (fstatat(dir,"lock",&st,AT_SYMLINK_NOFOLLOW)) {
        if (errno!=ENOENT || !fstatat(dir,"rules",&st,AT_SYMLINK_NOFOLLOW) || errno!=ENOENT) goto done;
        if (!create) { error=ENOENT; goto done; }
        fd=openat(dir,"lock",O_CREAT|O_EXCL|O_RDWR|O_NOFOLLOW|O_CLOEXEC,0600);
        if (fd<0 || fsync(fd) || fsync(dir)) goto done;
    } else {
        if (!S_ISREG(st.st_mode)) goto done;
        fd=openat(dir,"lock",O_RDONLY|O_NONBLOCK|O_NOFOLLOW|O_CLOEXEC);
    }
    if (fd<0 || !gs_filter_private(dir,"lock",fd)) goto done;
    if (flock(fd,(write_lock?LOCK_EX:LOCK_SH)|LOCK_NB)) { error=errno; goto done; }
    if (!gs_filter_bound(dir,fd)) goto done;
    close(home);
    *directory=dir;
    return fd;
done:
    if (fd>=0) close(fd);
    if (dir>=0) close(dir);
    close(home);
    errno=error;
    return -1;
}

static inline int gs_filter_read(int dir,const char *name,struct gs_filter_record *r,
                                 struct gs_filter_snapshot *s) {
    struct stat st;
    memset(s,0,sizeof(*s));
    strcpy(s->revision,GS_FILTER_EMPTY);
    memset(r,0,sizeof(*r));
    if (fstatat(dir,name,&st,AT_SYMLINK_NOFOLLOW)) return errno==ENOENT?0:-1;
    if (!S_ISREG(st.st_mode) || st.st_size!=(off_t)sizeof(*r)) return -1;
    int fd=openat(dir,name,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_NOATIME|O_CLOEXEC);
    if (fd<0) return -1;
    char extra;
    int ok=gs_filter_private(dir,name,fd) && read(fd,r,sizeof(*r))==(ssize_t)sizeof(*r) &&
        !read(fd,&extra,1) && gs_filter_private(dir,name,fd);
    close(fd);
    unsigned char hash[32];
    if (!ok || !SHA256((const unsigned char *)r,offsetof(struct gs_filter_record,digest),hash) ||
        memcmp(r->digest,hash,32) || memcmp(r->tag,"GSF1",4) || r->revision[32] ||
        !gs_filter_revision(r->revision) || !strcmp(r->revision,GS_FILTER_EMPTY) ||
        r->active[2047] || r->previous[2047] ||
        (r->previous[0] && !gs_filter_parse(r->previous,s)) || !gs_filter_parse(r->active,s))
        return -1;
    memcpy(s->revision,r->revision,33);
    s->rollback=r->previous[0]!=0;
    return 1;
}

/* Only a verified snapshot reaches the service. Never hold a directory lock
 * across a trial. The shared file lock excludes set, rollback and clear. */
static inline int gs_filter_acquire(struct gs_filter_snapshot *s) {
    memset(s,0,sizeof(*s));
    int dir,lock=gs_filter_lock(0,0,&dir);
    if (lock<0) return -1;
    struct gs_filter_record r;
    int state=gs_filter_read(dir,"rules",&r,s);
    int ok=state==1 && gs_filter_bound(dir,lock);
    close(dir);
    OPENSSL_cleanse(&r,sizeof(r));
    if (ok) return lock;
    OPENSSL_cleanse(s,sizeof(*s));
    close(lock);
    errno=state==0?ENOENT:EPERM;
    return -1;
}

static inline int gs_filter_clean(int dir) {
    int fd=openat(dir,".new",O_PATH|O_NOFOLLOW|O_CLOEXEC);
    if (fd<0) return errno==ENOENT?0:-1;
    int rc=gs_filter_private(dir,".new",fd)?unlinkat(dir,".new",0):-1;
    close(fd);
    return rc;
}

static inline int gs_filter_room(int dir) {
    struct statvfs fs;
    return !fstatvfs(dir,&fs) && !(fs.f_flag&ST_RDONLY) && fs.f_frsize &&
        fs.f_bavail<=fs.f_blocks && fs.f_blocks<=UINT64_MAX/fs.f_frsize &&
        fs.f_bavail*fs.f_frsize>=1024*1024;
}

static inline int gs_filter_commit(int dir,int lock,const struct gs_filter_record *old,
                                   struct gs_filter_record *next,struct gs_filter_snapshot *s) {
    struct gs_filter_record check;
    int stage=-1,created=0,rc=-1;
    if (!gs_filter_bound(dir,lock) || gs_filter_clean(dir)) return -1;
    if (next) {
        memcpy(next->tag,"GSF1",4);
        if (gs_filter_random(next->revision) || !gs_filter_room(dir) ||
            !SHA256((const unsigned char *)next,offsetof(struct gs_filter_record,digest),next->digest))
            return -1;
        stage=openat(dir,".new",O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
        if (stage<0) return -1;
        created=1;
        if (write(stage,next,sizeof(*next))!=(ssize_t)sizeof(*next) || fsync(stage) ||
            !gs_filter_room(dir) || gs_filter_read(dir,".new",&check,s)!=1 ||
            memcmp(&check,next,sizeof(check))) goto done;
    }
    if (gs_filter_read(dir,"rules",&check,s)<0 || memcmp(&check,old,sizeof(check)) ||
        !gs_filter_bound(dir,lock)) goto done;
    if (next) {
        if (!gs_filter_private(dir,".new",stage) || renameat(dir,".new",dir,"rules")) goto done;
        created=0;
    } else if (old->active[0] && unlinkat(dir,"rules",0)) goto done;
    if (fsync(dir) || !gs_filter_bound(dir,lock) ||
        gs_filter_read(dir,"rules",&check,s)!=(next?1:0) ||
        (next && memcmp(&check,next,sizeof(check)))) goto done;
    rc=0;
done:
    if (created && gs_filter_private(dir,".new",stage)) unlinkat(dir,".new",0);
    if (stage>=0 && close(stage)) rc=-1;
    return rc;
}

static inline int gs_filter_rules(FILE *out,const char *cmd) {
    int dir=-1,lock=-1;
    int list=!strcmp(cmd,"list"),set=!strncmp(cmd,"set ",4);
    int undo=!strncmp(cmd,"rollback ",9),clear=!strncmp(cmd,"clear ",6);
    const char *id=NULL,*body=NULL,*error="filter_invalid";
    struct gs_filter_snapshot s={.revision=GS_FILTER_EMPTY};
    struct gs_filter_record old={0},next={0};
    if (!list) {
        if (!set && !undo && !clear) goto done;
        id=cmd+(set?4:undo?9:6);
        if (!gs_filter_revision(id) || id[32]!=(set?'\n':0)) goto done;
        if (set) {
            body=id+33;
            if (strlen(body)>=sizeof(next.active) || !gs_filter_parse(body,&s)) goto done;
            strcpy(next.active,body);
        }
    }
    error="filter_storage";
    lock=gs_filter_lock(set && !strncmp(id,GS_FILTER_EMPTY,32),!list,&dir);
    if (lock<0) {
        if (errno==EWOULDBLOCK) { error="filter_busy"; goto done; }
        if (errno!=ENOENT || set) {
            if (errno==ENOENT) error="filter_conflict";
            goto done;
        }
    } else if (gs_filter_read(dir,"rules",&old,&s)<0 || !gs_filter_bound(dir,lock)) goto done;
    if (!list) {
        if (strncmp(id,s.revision,32)) { error="filter_conflict"; goto done; }
        if (undo && !s.rollback) { error="filter_no_rollback"; goto done; }
        if (set) strcpy(next.previous,old.active);
        else if (undo) strcpy(next.active,old.previous);
        if (lock>=0 && (!set || strcmp(next.active,old.active)) &&
            gs_filter_commit(dir,lock,&old,clear?NULL:&next,&s)) goto done;
    }
    error=NULL;
done:
    if (lock>=0) close(lock);
    if (dir>=0) close(dir);
    OPENSSL_cleanse(&old,sizeof(old));
    OPENSSL_cleanse(&next,sizeof(next));
    if (error) {
        OPENSSL_cleanse(&s,sizeof(s));
        fprintf(out,"{\"ok\":false,\"error\":\"%s\"}",error);
        return -1;
    }
    fprintf(out,"{\"ok\":true,\"revision\":\"%s\",\"rules\":[",s.revision);
    for (unsigned i=0;i<s.count;i++) fprintf(out,"%s\"%s\"",i?",":"",s.rules[i]);
    fprintf(out,"],\"rollback\":%s}",s.rollback?"true":"false");
    OPENSSL_cleanse(&s,sizeof(s));
    return 0;
}
#endif
