#ifndef GS7_TRAFFIC_H
#define GS7_TRAFFIC_H
#include <stdio.h>
#include <string.h>

/* Read one bounded snapshot. Do not report a partial list as a complete one. */
#define GS_TRAFFIC_MAX 32
struct gs_traffic_row { char name[16],rx[21],tx[21]; };

static int gs_traffic_heading(FILE *input,char *line,size_t size,const char *expected){
 char *p;
 if(!fgets(line,size,input)||!strchr(line,'\n'))return 0;
 for(p=line;*p!='\n';p++){
  if(*p==' '||*p=='\t')continue;
  if(*p!=*expected)return 0;
  expected++;
 }
 return !*expected;
}

static int gs_traffic_parse(FILE *input,struct gs_traffic_row *rows){
 static const char names[]="abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-";
 char line[512];
 int count=0,loopback=0;
 if(!gs_traffic_heading(input,line,sizeof(line),"Inter-|Receive|Transmit")||
    !gs_traffic_heading(input,line,sizeof(line),
      "face|bytespacketserrsdropfifoframecompressedmulticast|bytespacketserrsdropfifocollscarriercompressed"))return 0;
 while(fgets(line,sizeof(line),input)){
  char *name=line+strspn(line," \t"),*p;
  size_t length=strspn(name,names);
  int i,skip;
  if(!length||length>=sizeof(rows[0].name)||name[length]!=':'||*name=='.'||*name=='-')return 0;
  name[length]='\0';
  skip=!strcmp(name,"lo");
  if(skip){
   if(loopback)return 0;
   loopback=1;
  }else{
   if(count>=GS_TRAFFIC_MAX)return 0;
   for(i=0;i<count;i++)if(!strcmp(rows[i].name,name))return 0;
   memcpy(rows[count].name,name,length+1);
  }
  p=name+length+1;
  for(i=0;i<16;i++){
   size_t spaces=strspn(p," \t");
   if(i&&!spaces)return 0;
   p+=spaces;
   length=strspn(p,"0123456789");
   if(!length||length>20||(length>1&&*p=='0')||
      (length==20&&memcmp(p,"18446744073709551615",20)>0))return 0;
   if(!skip&&(i==0||i==8)){
    char *value=i?rows[count].tx:rows[count].rx;
    memcpy(value,p,length);
    value[length]='\0';
   }
   p+=length;
  }
  p+=strspn(p," \t");
  if(*p!='\n')return 0;
  if(!skip)count++;
 }
 return ferror(input)?0:count;
}

static void gs_traffic_status(FILE *stream){
 struct gs_traffic_row rows[GS_TRAFFIC_MAX];
 FILE *input=fopen("/proc/net/dev","r");
 int i,count=0;
 if(input){
  count=gs_traffic_parse(input,rows);
  fclose(input);
 }
 fputs(",\"traffic\":[",stream);
 for(i=0;i<count;i++)fprintf(stream,"%s{\"name\":\"%s\",\"rx\":\"%s\",\"tx\":\"%s\"}",
                             i?",":"",rows[i].name,rows[i].rx,rows[i].tx);
 fputs("]",stream);
}
#endif
