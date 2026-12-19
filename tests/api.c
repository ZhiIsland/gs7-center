#define GS_HOME "./config"
#include "../src/center_api.h"
int main(int argc,char **argv){
 if(argc!=2)return 2;
 FILE *in=tmpfile();
 if(!in)return 3;
 fputs(argv[1],in);
 int n=ftell(in);
 rewind(in);
 gs_input(NULL,in,n,NULL);
 gs_output(NULL,stdout);
 fclose(in);
 return 0;
}
