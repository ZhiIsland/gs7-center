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
const {gzipSync,gunzipSync}=require('node:zlib');
const {decodeDeviceArchive:device,decodePanelArchive:panel,encodePanelArchive:pack,uptimeArchive,decodeUptime}=vm.runInNewContext(
 fs.readFileSync('src/bundle.js','utf8')+'\n({decodeDeviceArchive,decodePanelArchive,encodePanelArchive,uptimeArchive,decodeUptime})',
 {Uint8Array,TextEncoder,TextDecoder,atob,CompressionStream,DecompressionStream,Blob});
(async()=>{
 for(const v of ['1.0','1.1']){
  const bytes=fs.readFileSync('docs/plugins/memcheck-'+v+'.tar.gz');
  assert.equal(await device(bytes,v),v==='1.0'?script:JSON.parse(update).script);
  await assert.rejects(device(bytes,v==='1.0'?'1.1':'1.0'));
  for(const i of [0,100,156,512,1024,1536,10239]){
   const tar=gunzipSync(bytes);tar[i]^=1;
   await assert.rejects(device(gzipSync(tar),v));
  }
  await assert.rejects(device(bytes.subarray(0,-1),v));
  await assert.rejects(panel(bytes));
 }
 const pinned=JSON.parse(require('node:child_process').execFileSync('python3',['-B','-c',`
import base64,json,sys
sys.path.insert(0,'tools')
import plugin_sdk as sdk
print(json.dumps({v:[script.decode(),base64.b64encode(sdk.pack_v2(script,'uptime',v)).decode()]
                  for v,script in [('1.0',sdk.UPTIME_V1),('1.1',sdk.UPTIME_V11)]}))
`]));
 assert.deepEqual(uptimeArchive(),uptimeArchive('1.0'));
 assert.equal(await decodeUptime(uptimeArchive()),pinned['1.0'][0]);
 for(const v of ['1.0','1.1']){
  const [payload,archive]=pinned[v],bytes=Buffer.from(archive,'base64');
  assert.deepEqual(gunzipSync(uptimeArchive(v)),gunzipSync(bytes));
  assert.equal(await decodeUptime(bytes,v),payload);
  await assert.rejects(decodeUptime(bytes,v==='1.0'?'1.1':'1.0'));
  await assert.rejects(decodeUptime(bytes.subarray(0,-1),v));
  await assert.rejects(decodeUptime(fs.readFileSync('docs/plugins/memcheck-'+v+'.tar.gz'),v));
  await assert.rejects(device(bytes,v));
  for(const offset of [0,512,1024,1536,1536+payload.length-1,10239]){
   const tar=gunzipSync(bytes);tar[offset]^=1;
   await assert.rejects(decodeUptime(gzipSync(tar),v));
  }
 }
 for(const v of [null,'1.2',1.1,'constructor']){
  assert.throws(()=>uptimeArchive(v));
  await assert.rejects(decodeUptime(uptimeArchive(),v));
 }
 console.log('PASS SDK v2 uptime packages 1.0 and 1.1, version, payload and corruption checks');
 for(const {id} of require('../docs/catalog.json').plugins){
  const data=fs.readFileSync('docs/panels/'+id+'.json');
  const archive=fs.readFileSync('docs/panels/'+id+'.tar.gz');
  assert.deepEqual(Buffer.from(await panel(archive)),data);
  assert.deepEqual(gunzipSync(await pack(data)),gunzipSync(archive));
  const tar=gunzipSync(archive);tar[2048]=1;
  await assert.rejects(panel(gzipSync(tar)));
 }
 await assert.rejects(panel(gzipSync(Buffer.alloc(2000000))));
 await assert.rejects(pack(Buffer.alloc(4097)));
 console.log('PASS USTAR packages, panel round trips, metadata, corruption and expansion limits');
})().catch(e=>{console.error(e);process.exitCode=1});
