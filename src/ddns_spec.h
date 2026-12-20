#ifndef GS_DDNS_SPEC_H
#define GS_DDNS_SPEC_H
/* Reviewed upstream ddns-go v6.18.2, Linux arm64, decompressed file. */
#define GS_DDNS_BYTES 10879138U
#ifndef GS_DDNS_RESERVE_KIB
#define GS_DDNS_RESERVE_KIB 4096U
#endif
#define GS_DDNS_REQUIRED_KIB ((GS_DDNS_BYTES+1023U)/1024U+GS_DDNS_RESERVE_KIB)
#endif
