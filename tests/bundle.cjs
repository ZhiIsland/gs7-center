const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm');
const raw=fs.readFileSync('docs/plugins/memcheck.gs7.json');
const script=fs.readFileSync('docs/plugins/memcheck.sh','utf8');
const decode=vm.runInNewContext(fs.readFileSync('src/bundle.js','utf8')+'\ndecodeDeviceBundle',{Uint8Array,TextEncoder});
assert.equal(decode(raw),script);
for(let n=0;n<raw.length;n++){
 const bad=Buffer.from(raw);bad[n]^=1;
 assert.throws(()=>decode(bad));
}
for(const bad of [Buffer.alloc(0),Buffer.alloc(4097),raw.subarray(1),Buffer.from(script),Buffer.from(raw.toString().replace('"schema":1','"schema":1,"schema":1'))])
 assert.throws(()=>decode(bad));
console.log('PASS SDK v1 browser decoding and rejection at all byte positions');
