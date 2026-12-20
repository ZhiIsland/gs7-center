#!/bin/sh
# GS7 Center memcheck 1.1. Values in KiB.
PATH=/bin:/usr/bin:/sbin:/usr/sbin
LC_ALL=C
export PATH LC_ALL
exec awk '
/^(MemTotal|MemAvailable|SwapTotal|SwapFree):/ {
    if (NF != 3 || $2 !~ /^[0-9]+$/ || $3 != "kB" || seen[$1]++) {
        bad = 1
        exit 1
    }
    value[$1] = $2
    count++
}
END {
    # Kernels without swap support can omit both counters. Never accept a partial pair.
    if (!seen["SwapTotal:"] && !seen["SwapFree:"]) {
        value["SwapTotal:"] = value["SwapFree:"] = 0
        count += 2
    }
    if (bad || count != 4 || value["MemTotal:"] + 0 < 1 ||
        value["MemAvailable:"] + 0 > value["MemTotal:"] + 0 ||
        value["SwapFree:"] + 0 > value["SwapTotal:"] + 0) exit 1
    printf "%s %s %s %s\n", value["MemTotal:"], value["MemAvailable:"], value["SwapTotal:"], value["SwapFree:"]
}' /proc/meminfo
