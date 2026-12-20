/* Consume output in memory only. Never expose an upstream line or its fields. */
struct gs_event { unsigned int kind; long long success; };
struct gs_reader { char line[1024]; size_t used; int skip; };

static void classify_line(struct gs_event *event,const char *s){
    if(strstr(s,"Waiting for network connection")||strstr(s,"等待网络连接"))event->kind=1;
    else if(strstr(s,"Failed to get IPv4")||strstr(s,"获取IPv4失败")||strstr(s,"未能获取IPv4"))event->kind=2;
    else if(strstr(s,"Failed to ")||strstr(s,"失败!")||strstr(s,"发生异常"))event->kind=3;
    else if(strstr(s,"has not changed!")||strstr(s,"没有变化"))event->kind=4;
    else if(((strstr(s,"Added domain ")||strstr(s,"Updated domain "))&&strstr(s," successfully! IP: "))||
            ((strstr(s,"新增域名解析 ")||strstr(s,"更新域名解析 "))&&strstr(s," 成功! IP: "))){
        event->kind=5;
        event->success=(long long)time(NULL);
    }
}

static void consume_output(int fd,struct gs_reader *reader,struct gs_event *event){
    char data[2048];
    ssize_t n=read(fd,data,sizeof(data));
    for(ssize_t i=0;i<n;i++){
        if(data[i]=='\n'){
            reader->line[reader->used]=0;
            if(!reader->skip)classify_line(event,reader->line);
            memset(reader,0,sizeof(*reader));
        }else if(!data[i]||reader->used==sizeof(reader->line)-1)reader->skip=1;
        else reader->line[reader->used++]=data[i];
    }
}
