// Local HTTP loopback + deterministic response fixtures. Never contact an appliance.
const assert=require('node:assert/strict');
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const code=fs.readFileSync(path.join(__dirname,'../src/speed.js'),'utf8')+'\nmountSpeed';
const resource='/images/New_ui/GT-bg_header_18.png';
const size=680034,png=Buffer.alloc(size);
png.set([137,80,78,71,13,10,26,10]);
function setup(origin,request){
 const controls={},listeners=new Map(),timers=new Map();
 let now=0,id=0;
 const location=new URL(origin);
 const events={
  addEventListener(type,fn){assert(!listeners.has(type));listeners.set(type,fn)},
  removeEventListener(type,fn){assert.equal(listeners.get(type),fn);listeners.delete(type)}
 };
 const document={...events,hidden:false};
 const window={...events,fetch:request,AbortController,ReadableStream};
 function add(parent,tag,textContent='',className=''){
  return controls[tag]={style:{},setAttribute(){},remove(){this.removed=true},textContent,className};
 }
 function button(parent,text,onclick){
  const b=add(parent,'button',text);b.onclick=onclick;return b;
 }
 const mount=vm.runInNewContext(code,{
  window,document,location,add,button,AbortController,fetch:request,performance:{now:()=>now},
  setTimeout(fn,delay){assert.equal(delay,8000);timers.set(++id,fn);return id},
  clearTimeout(key){timers.delete(key)}
 });
 const cleanup=mount({});
 const click=()=>controls.button.onclick();
 function idle(){
  assert.equal(listeners.size,0);
  assert.equal(timers.size,0);
  assert(controls.progress.hidden);
 }
 return {controls,click,cleanup,idle,document,window,listeners,timers,advance(ms){now+=ms}};
}
function reply(url,data=png,headers={},extra={}){
 const res=new Response(data,{headers:{'Content-Type':'image/png',...headers}});
 return {url,status:200,body:res.body,headers:res.headers,...extra};
}
async function loopback(){
 let count=0,inflight=0,peak=0;
 const server=http.createServer((req,res)=>{
  assert.equal(req.method,'GET');
  assert.equal(req.url,resource);
  assert(!req.headers.referer);
  count++;peak=Math.max(peak,++inflight);
  res.on('finish',()=>inflight--);
  res.writeHead(200,{'Content-Type':'image/png','Content-Length':size});
  res.write(png.subarray(0,3));
  res.end(png.subarray(3));
 });
 try{
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const ui=setup(origin,(url,options)=>{
   assert.equal(url,origin+resource);
   assert.equal(options.mode,'same-origin');
   assert.equal(options.credentials,'same-origin');
   assert.equal(options.redirect,'error');
   assert.equal(options.cache,'no-store');
   assert.equal(options.referrerPolicy,'no-referrer');
   ui.advance(125);
   return fetch(url,options);
  });
  assert.equal(count,0);
  await ui.click();
  assert.equal(count,8);assert.equal(peak,1);
  assert.match(ui.controls.output.textContent,/43\.5 Mbps .*5\.44 MB.*1\.00 秒/);
  assert.equal(ui.controls.progress.value,size*8);
  ui.idle();ui.cleanup();ui.cleanup();assert(ui.controls.section.removed);
 }finally{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
 }
}
async function fixtures(){
 const origin='https://192.168.50.1:8443';
 for(const bad of ['https://10.example.com','https://172.32.0.2','https://8.8.8.8','https://www.asusrouter.com','file:///tmp/test']){
  let calls=0;
  const ui=setup(bad,()=>calls++);
  ui.click();assert.equal(calls,0);assert.match(ui.controls.output.textContent,/内网 IP/);
  ui.idle();ui.cleanup();
 }
 for(const test of [origin,'http://10.20.3.4','https://172.16.1.1','https://[fd00::1]','http://localhost:3010']){
  let count=0;
  const ui=setup(test,url=>{
   count++;assert.equal(url,test+resource);ui.advance(2200);return reply(url);
  });
  await ui.click();assert.equal(count,1);assert.match(ui.controls.output.textContent,/2\.5 Mbps/);
  ui.idle();ui.cleanup();
 }
 for(const request of [
  url=>reply(url,png,{'Content-Type':'text/html'}),url=>reply(url,png,{'Content-Length':'999'}),
  url=>reply(url,png,{'Content-Encoding':'gzip'}),url=>reply(url,png,{}, {status:403}),
  url=>reply(url,png,{}, {redirected:true}),url=>reply('https://external.invalid/'),
  url=>reply(url,Buffer.alloc(size)),url=>reply(url,png.subarray(0,size-1)),
  url=>reply(url,Buffer.concat([png,Buffer.alloc(1)])),url=>reply(url,png,{}, {body:null}),
  ()=>Promise.reject(Error('offline'))
 ]){
  let count=0;
  const ui=setup(origin,url=>{count++;ui.advance(2500);return request(url)});
  await ui.click();assert.equal(count,1);assert.match(ui.controls.output.textContent,/未能完成/);
  ui.idle();ui.cleanup();
 }
 for(const reason of ['stop','hidden','pagehide','timeout','close']){
  let signal,resolveSlow,calls=0;
  const ui=setup(origin,(url,opt)=>{
   calls++;
   if(calls>1){ui.advance(2500);return reply(url)}
   signal=opt.signal;return new Promise(resolve=>{resolveSlow=()=>resolve(reply(url))});
  });
  const pending=ui.click();
  assert.equal(calls,1);assert.equal(ui.timers.size,1);assert.equal(ui.listeners.size,2);
  if(reason==='stop')ui.click();
  if(reason==='timeout')ui.timers.values().next().value();
  if(reason==='hidden'){ui.document.hidden=true;ui.listeners.get('visibilitychange')({type:'visibilitychange'})}
  if(reason==='pagehide')ui.listeners.get('pagehide')({type:'pagehide'});
  if(reason==='close')ui.cleanup();
  assert(signal.aborted);assert.equal(calls,1);assert.equal(ui.listeners.size+ui.timers.size,0);
  if(reason!=='close'){
   ui.idle();assert.match(ui.controls.output.textContent,reason==='timeout'?/超时/:/已停止/);
   ui.document.hidden=false;await ui.click();assert.match(ui.controls.output.textContent,/Mbps/);
  }
  const last=ui.controls.output.textContent;
  resolveSlow();await pending;
  assert.equal(ui.controls.output.textContent,last);ui.cleanup();
 }
 // Cancellation while already reading a streamed body must also release its lock.
 let started,streamController;
 const reading=new Promise(resolve=>{started=resolve});
 const stream=new ReadableStream({
  start(controller){streamController=controller;controller.enqueue(png.subarray(0,3))},
  pull(){started()}
 });
 const middle=setup(origin,(url,options)=>{
  options.signal.addEventListener('abort',()=>streamController.error(new Error('aborted')),{once:true});
  return reply(url,png,{}, {body:stream});
 });
 const pending=middle.click();
 await reading;middle.click();await pending;
 assert.equal(stream.locked,false);assert.match(middle.controls.output.textContent,/已停止/);
 middle.idle();middle.cleanup();
 const late=setup(origin,url=>{late.advance(8000);return reply(url)});
 await late.click();assert.match(late.controls.output.textContent,/超时/);late.idle();late.cleanup();
 const unsupported=setup(origin,()=>assert.fail());
 unsupported.window.ReadableStream=null;unsupported.click();
 assert.match(unsupported.controls.output.textContent,/不支持/);unsupported.idle();unsupported.cleanup();
}
(async()=>{
 await loopback();await fixtures();
 console.log('PASS speed loopback, private origin, serial byte and time limits, cancellation, retry and cleanup');
})().catch(e=>{console.error(e);process.exitCode=1});
