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
const update=fs.readFileSync('docs/plugins/memcheck-1.1.gs7.json');
assert.equal(decode(update,'1.1'),fs.readFileSync('docs/plugins/memcheck-1.1.sh','utf8'));
assert.throws(()=>decode(update));
assert.throws(()=>decode(raw,'1.1'));
assert.throws(()=>decode(update,'2.0'));
for(let n=0;n<update.length;n++){
 const bad=Buffer.from(update);bad[n]^=1;
 assert.throws(()=>decode(bad,'1.1'));
}
console.log('PASS cross-version rejection and upgrade bundle');
