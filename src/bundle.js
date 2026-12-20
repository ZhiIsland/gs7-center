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

// SDK v2, pinned uptime 1.0 and 1.1. Only submit the built-in payload after a complete tar comparison.
function uptimeArchive(version='1.0'){
 const encoded=version==='1.1'?'H4sIAAAAAAAC/+2UT4/bRBTAc/aneDsNbUyNPXZsxxs1VNXy77BaIUDisKTV2B5vhibj4Bl3F9rwCThw6xHxGUBceuDb0PIteGM72aUS4tRyYH4r7byZ93ee52XDpKi40v7XqpajNwNF0jjuVuT1laY0PMjdeUjjeDoCOnoLtEqzBtOP/p88JapY8Q0j88gjoiRz0m612HDiEclwmZOXv7x4+eKnV7//+OrnH/54/tufz39F3RPeKFFLVId+iPtNXfI17j7+fIY71hQr3DCzpjEeVKLZXLLGhJv6FP9SP6TRoyRLI6N+LKTJXAp2IWulRYFnSnyH5unsGMUVi5LU5EqnJWO84knCiqqYFeUsyaMyyqqiTIppxfIszqfHZRZlUU4rXsZVUuVhFidhWmRFhmG3vNkIZWpXZH4+XNZvOCvJ0iOt6UCczabYjIsbcokTIiTT/ZUHJ7UaLo5H+IapuXira/OeNJlXbK24Rxr+TSsa3iXrHNjlY1NGUxeVIsud8x9//y37dl2z8o3m+Jf5D6N49vf5p9j0xM7/2+DWUZALGaiVcwtweOGES80b6J844HD78OWqXnNQvKhlqUAJWXDI61r7zqcPvvhkYfznQauaXlCHrZGc05NHD05PFycOv9rWjQbjAv0hHvECcB7gjlO1sjDTBU/YWpQTza+0B5ei1CsPmAdF3UrtwlMHEFFBZwBH30Pw8Jy+d7y8Ozn3l73k3h8HLjRct40E2jl03rAAtV0LPcTGoAR9iNtZDOZrLi/0asLOw6UL9xZ9AXD7NkyGEAsI4dmza7uotzt2nZ1zXdzZZ3A0WJ59BPcO0vsQGWlMryv3sXQYBFM56rswhqO+F+PQg5C6xnOCQbCGyJS010YeRNR1980x5KzE24aHPb8Setjuuv/7b7mAcX+s2nwSYDv8d8cBNoZ4exP3Wv2Q3n1dt3M+PPvgxlcxic1V+/u7NxNvGyF1BeQd9ZXEEEMH95Hg/qGmORBKnN0dCMxvZNA/RGdksVgsFovFYrFYLBaLxWKxWCwWi8VisVgsFovln/kLPK0sdwAoAAA=':
  version==='1.0'?'H4sIAAAAAAAC/+2UzW7TQBCAc/ZTTLdFbUTqrH+TRgoSKggOVYUAiUMJ1cZeN0sTO+w6tNCGJ+DArUfEM4C49MDb0PIWzDppKAjBqeXAfLa8M7M7M571jkciV5k0pfvcFHntauBIHIbViPw68ph7C7myezwMgxrw2jUwMaXQmL72f3LETDKQI8E6foOplHXYZFyqkWQNlgscOuzs4+nZ6fvzL+/OP7z9evL528knnHsptVFFjtOey1EfFakconbvUQs1oZMBKsKOcYiGTOnRgdA2XOByvGLX4/5u1I59O72vcps5VWIvL0ypErQZ9RqXh14bxYHwo9j6RomP9IMgkEGUea3E4ylPI95PxUYUiDSScbsdtZK4lfC2iFNcnoReEvMwTYLMw7BjqUfK2Hc3rLMzL9bVUqSs12ATuwNhuxXgZuxdklPsEJWLclby3MkM5oWjCc+w3QYxKQt7nkrWycTQyAbT8sVEaVklqxzEwb59DV0kmWG9qfOPv/9YvBoWIr3SHH/t/9D/uf85bjr1/7WwvNTsq7xpBs4yYPPCpsxLqWF2xAGb24Ung2IowcikyFMDRuWJhH5RlK7z4Pbj+13r32lOjJ4JZqFaydna3L29tdXddOThuNAlWBeYGdEkE8B+gFXnyAFEZbC2/RCWuuDB8TGscFh6A81nO3x9o3dzx+1VQvWA39hWmuhUxbEMZb5XDtZWvDrcAi+w8S5MvjX5QR2OFqv7IgXMutDloSrn6rR6XpTfBTPpm1Jj4AbgfSnNOgR1Z+rc3b4DP8qxgTH1vKr65cBjrfIyA3bDPM1Z4yKDM12Fpv09NGffwKkRBEEQBEEQBEEQBEEQBEEQBEEQBEEQBEH8ke9LUVp3ACgAAA==':null;
 if(!encoded)throw Error('不支持的插件版本');
 return Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
}
async function decodeUptime(bytes,version='1.0'){
 if(!(bytes instanceof Uint8Array)||[31,139,8,0,0,0,0,0].some((b,i)=>bytes[i]!==b))throw Error();
 const expected=await archiveStream(uptimeArchive(version),false),actual=await archiveStream(bytes,false);
 if(actual.some((b,i)=>b!==expected[i]))throw Error();
 // The pinned tar contains a one-block manifest, then the payload header.
 const size=parseInt(String.fromCharCode(...expected.subarray(1024+124,1024+135)),8);
 return new TextDecoder('utf-8',{fatal:true}).decode(expected.subarray(1536,1536+size));
}
