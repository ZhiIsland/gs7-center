/* System-wide counters only. Never inspect any backing path. */
/* Read all three values from one open, including during swap-off checks. */
static long long gs_volume_memory(long long *total,long long *free_swap) {
    FILE *f=fopen("/proc/meminfo","re");
    char line[256],key[64];
    long long available=-1,n;
    if (!f) return -1;
    while (fgets(line,sizeof(line),f)) {
        if (sscanf(line,"%63s %lld kB",key,&n)!=2 || n<0) continue;
        if (!strcmp(key,"MemAvailable:")) {
            available=n;
            if (!total) break;
        } else if (total && !strcmp(key,"SwapTotal:")) *total=n;
        else if (free_swap && !strcmp(key,"SwapFree:")) *free_swap=n;
    }
    fclose(f);
    return available;
}

static void gs_volume_stats(FILE *out,long long free_kib) {
    char line[256],name[64];
    int ext4=-1,swaps=-1;
    FILE *f=fopen("/proc/filesystems","re");
    if (f) {
        ext4=0;
        while (fgets(line,sizeof(line),f))
            if (sscanf(line,"%63s",name)==1 && !strcmp(name,"ext4")) ext4=1;
        if (ferror(f)) ext4=-1;
        fclose(f);
    }
    f=fopen("/proc/swaps","re");
    if (f) {
        if (fgets(line,sizeof(line),f) && !strncmp(line,"Filename",8)) swaps=0;
        while (swaps>=0 && fgets(line,sizeof(line),f)) {
            if (!strchr(line,'\n')) { swaps=-1; break; }
            swaps++;
        }
        if (ferror(f)) swaps=-1;
        fclose(f);
    }
    long long total=-1,unused=-1,available=gs_volume_memory(&total,&unused);
    fprintf(out,"{\"ok\":true,\"ext4Registered\":%d,\"jffsFreeKiB\":%lld,"
           "\"memAvailableKiB\":%lld,\"swapTotalKiB\":%lld,"
           "\"swapFreeKiB\":%lld,\"activeSwaps\":%d}\n",ext4,free_kib,
           available,total,unused,swaps);
}
