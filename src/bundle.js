// Match the complete reviewed SDK v1 envelope, even on HTTP without Web Crypto.
// The device independently checks the script against the compiled-in digest.
function reviewedPackage(version){
 const approved=version==="1.1"?{"manifest":{"schema":1,"id":"memcheck","name":"内存诊断","version":"1.1","model":"GS7","arch":"aarch64","firmware":"3.0.0.6.102_58624","kind":"diagnostic","size":853,"sha256":"737a4a9506cd3513fbbf94cd7868315fb6f3218aa47e9d14a33b6ecb0edf0d72"},"script":"#!/bin/sh\n# GS7 Center memcheck 1.1. Values in KiB.\nPATH=/bin:/usr/bin:/sbin:/usr/sbin\nLC_ALL=C\nexport PATH LC_ALL\nexec awk '\n/^(MemTotal|MemAvailable|SwapTotal|SwapFree):/ {\n    if (NF != 3 || $2 !~ /^[0-9]+$/ || $3 != \"kB\" || seen[$1]++) {\n        bad = 1\n        exit 1\n    }\n    value[$1] = $2\n    count++\n}\nEND {\n    # Kernels without swap support can omit both counters. Never accept a partial pair.\n    if (!seen[\"SwapTotal:\"] && !seen[\"SwapFree:\"]) {\n        value[\"SwapTotal:\"] = value[\"SwapFree:\"] = 0\n        count += 2\n    }\n    if (bad || count != 4 || value[\"MemTotal:\"] + 0 \u003c 1 ||\n        value[\"MemAvailable:\"] + 0 > value[\"MemTotal:\"] + 0 ||\n        value[\"SwapFree:\"] + 0 > value[\"SwapTotal:\"] + 0) exit 1\n    printf \"%s %s %s %s\\n\", value[\"MemTotal:\"], value[\"MemAvailable:\"], value[\"SwapTotal:\"], value[\"SwapFree:\"]\n}' /proc/meminfo\n"}:
 version==="1.0"?{"manifest":{"schema":1,"id":"memcheck","name":"内存诊断","version":"1.0","model":"GS7","arch":"aarch64","firmware":"3.0.0.6.102_58624","kind":"diagnostic","size":634,"sha256":"d3a771363778d761c7aa42314a3009420bc851a63c51c214c8b9e3bd0b82b100"},"script":"#!/bin/sh\n# GS7 Center memcheck 1.0. Values in KiB.\nPATH=/bin:/usr/bin:/sbin:/usr/sbin\nLC_ALL=C\nexport PATH LC_ALL\nexec awk '\n/^(MemTotal|MemAvailable|SwapTotal|SwapFree):/ {\n    if (NF != 3 || $2 !~ /^[0-9]+$/ || $3 != \"kB\" || seen[$1]++) {\n        bad = 1\n        exit 1\n    }\n    value[$1] = $2\n    count++\n}\nEND {\n    if (bad || count != 4 || value[\"MemTotal:\"] + 0 \u003c 1 ||\n        value[\"MemAvailable:\"] + 0 > value[\"MemTotal:\"] + 0 ||\n        value[\"SwapFree:\"] + 0 > value[\"SwapTotal:\"] + 0) exit 1\n    printf \"%s %s %s %s\\n\", value[\"MemTotal:\"], value[\"MemAvailable:\"], value[\"SwapTotal:\"], value[\"SwapFree:\"]\n}' /proc/meminfo\n"}:null;
 return approved;
}
function decodeDeviceBundle(bytes,version="1.0"){
 const approved=reviewedPackage(version);
 if(!approved||!(bytes instanceof Uint8Array)||!bytes.length||bytes.length>4096)throw Error('插件包大小错误');
 const expected=new TextEncoder().encode(JSON.stringify(approved)+'\n');
 if(bytes.length!==expected.length||bytes.some((value,index)=>value!==expected[index]))
  throw Error('插件包与当前固件支持的版本不一致');
 return approved.script;
}

// Compare the entire USTAR record, including padding and metadata. No paths
// from the archive are opened, even for a user-supplied panel.
function canonicalTar(entries){
 const tar=new Uint8Array(10240),encoder=new TextEncoder();
 let offset=0;
 for(const [name,data] of entries){
  const header=tar.subarray(offset,offset+512);
  const put=(at,text)=>header.set(encoder.encode(text),at);
  put(0,name);put(100,'0000644');put(108,'0000000');put(116,'0000000');
  put(124,data.length.toString(8).padStart(11,'0'));put(136,'00000000000');
  put(148,'        0');put(257,'ustar');put(263,'00');
  put(148,header.reduce((a,b)=>a+b,0).toString(8).padStart(6,'0')+'\x00 ');
  tar.set(data,offset+512);
  offset+=512*(1+Math.ceil(data.length/512));
 }
 return tar;
}
async function archiveStream(bytes,compress){
 if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.length>(compress?10240:4096))throw Error('压缩包大小错误');
 const stream=compress?new CompressionStream('gzip'):new DecompressionStream('gzip');
 const reader=new Blob([bytes]).stream().pipeThrough(stream).getReader();
 const output=new Uint8Array(compress?4096:10240);
 let pos=0;
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   if(pos+value.length>output.length)throw Error('压缩包超过限制');
   output.set(value,pos);pos+=value.length;
  }
 }finally{await reader.cancel().catch(()=>{})}
 if(!compress&&pos!==output.length)throw Error('归档不完整');
 return output.slice(0,pos);
}
function checkTar(tar,entries){
 const expected=canonicalTar(entries);
 if(tar.some((b,i)=>b!==expected[i]))throw Error('压缩包内容或版本不匹配');
}
async function decodeDeviceArchive(bytes,version='1.0'){
 const approved=reviewedPackage(version),encoder=new TextEncoder();
 if(!approved)throw Error('不支持的插件版本');
 if(!(bytes instanceof Uint8Array)||[31,139,8,0,0,0,0,0].some((b,i)=>bytes[i]!==b))throw Error('压缩包头错误');
 checkTar(await archiveStream(bytes,false),[
  ['manifest.json',encoder.encode(JSON.stringify(approved.manifest)+'\n')],
  ['memcheck.sh',encoder.encode(approved.script)]
 ]);
 return approved.script;
}
async function decodePanelArchive(bytes){
 const tar=await archiveStream(bytes,false);
 const size=parseInt(String.fromCharCode(...tar.slice(124,135)),8);
 if(!size||size>4096)throw Error('面板大小错误');
 const data=tar.slice(512,512+size);
 checkTar(tar,[['panel.json',data]]);
 return data;
}
async function encodePanelArchive(bytes){
 if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.length>4096)throw Error('面板大小错误');
 return archiveStream(canonicalTar([['panel.json',bytes]]),true);
}
