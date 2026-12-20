from pathlib import Path
def amend(name,anchor,replacement):
 p=Path(name)
 s=p.read_bytes()
 assert s.count(anchor.encode())==1,anchor
 p.write_bytes(s.replace(anchor.encode(),replacement.encode()))
anchor="struct mime_handler mime_handlers[] =\n{"
amend('web.c',anchor,'#define GS_SCHEDULE_SYNCED() (nvram_get_int("ntp_ready")==1)\n#define GS_DDNS_WEB do_ssl\n#include "center_api.h"\n'+anchor+'''
    { "gs7_center.cgi", "application/json", no_cache_IE7, gs_input, gs_output, do_auth },''')
anchor='boundary = cookies = referer = useragent = NULL;'
amend('httpd.c',anchor,'int center_header = 0;\n\t'+anchor)
anchor='else if ( strncasecmp( cur, "Referer:", 8 ) == 0 )'
amend('httpd.c',anchor,'''else if (!strncasecmp(cur,"X-GS7-Center:",13)) {
            cp=cur+13;
            cp+=strspn(cp," \\t");
            center_header = strcspn(cp,"\\r\\n")==1 && *cp=='1';
            cur=cp+strlen(cp)+1;
        }
        '''+anchor)
anchor='if (match(handler->pattern, url) || customized_match(handler->pattern, url))\n\t\t{'
amend('httpd.c',anchor,anchor+'''
            if (!strcmp(handler->pattern,"gs7_center.cgi")) {
                if (strcmp(file,"gs7_center.cgi") || fromapp || !referer || !center_header ||
                    strcasecmp(method,"POST") || cl<1 || (cl>=4114 && (!do_ssl || cl>131136)) || mime_exception ||
                    !handler->auth || !x_Setting) {
                    send_error(403,"Forbidden",NULL,"Center request rejected.");
                    return;
                }
                do_referer |= CHECK_REFERER;
            }''')
# Dispatch in the normal LAN HTTPS loop, never inside SIGALRM.
anchor = '\t\t\tcheck_alive_flag = 0;\n\t\t}'
amend('httpd.c', anchor, anchor[:-1] + '''
            if (do_ssl && !http_ipv6_only && http_ifname &&
                nvram_match("lan_ifname", http_ifname)) {
                extern void gs_schedule_heartbeat(void);
                gs_schedule_heartbeat();
            }
        }''')
anchor = '#include "center_api.h"'
amend('web.c', anchor, anchor + '''
#include "boot_check.h"
void gs_schedule_heartbeat(void) {
    int saved_errno = errno;
    gs_schedule_minute();
    gs_boot_try();
    errno = saved_errno;
}''')
