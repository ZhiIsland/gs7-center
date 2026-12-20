// Match the complete reviewed SDK v1 envelope, even on HTTP without Web Crypto.
// The device independently checks the script against the compiled-in digest.
function decodeDeviceBundle(bytes){
 const approved={"manifest":{"schema":1,"id":"memcheck","name":"内存诊断","version":"1.0","model":"GS7","arch":"aarch64","firmware":"3.0.0.6.102_58624","kind":"diagnostic","size":634,"sha256":"d3a771363778d761c7aa42314a3009420bc851a63c51c214c8b9e3bd0b82b100"},"script":"#!/bin/sh\n# GS7 Center memcheck 1.0. Values in KiB.\nPATH=/bin:/usr/bin:/sbin:/usr/sbin\nLC_ALL=C\nexport PATH LC_ALL\nexec awk '\n/^(MemTotal|MemAvailable|SwapTotal|SwapFree):/ {\n    if (NF != 3 || $2 !~ /^[0-9]+$/ || $3 != \"kB\" || seen[$1]++) {\n        bad = 1\n        exit 1\n    }\n    value[$1] = $2\n    count++\n}\nEND {\n    if (bad || count != 4 || value[\"MemTotal:\"] + 0 \u003c 1 ||\n        value[\"MemAvailable:\"] + 0 > value[\"MemTotal:\"] + 0 ||\n        value[\"SwapFree:\"] + 0 > value[\"SwapTotal:\"] + 0) exit 1\n    printf \"%s %s %s %s\\n\", value[\"MemTotal:\"], value[\"MemAvailable:\"], value[\"SwapTotal:\"], value[\"SwapFree:\"]\n}' /proc/meminfo\n"};
 if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.length>4096)throw Error('插件包大小错误');
 const expected=new TextEncoder().encode(JSON.stringify(approved)+'\n');
 if(bytes.length!==expected.length||bytes.some((value,index)=>value!==expected[index]))
  throw Error('插件包与当前固件支持的版本不一致');
 return approved.script;
}
