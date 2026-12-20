// Exercise the production parser and its final pre-submit check without a network.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('src/center.js','utf8');
const reviewed=require('./market_fixture.cjs');
const policy=JSON.parse(fs.readFileSync('docs/compatibility.json'));
const expires=Date.parse(policy.expires);
let padding='',now=expires-1,reply=policy,type='application/json',calls=0;
class Clock extends Date {static now(){return now}}
const context=vm.createContext({Date:Clock,URL,TextDecoder,fetch:async(url,options)=>{
 assert.equal(url.href,'https://zhiisland.github.io/gs7-center/compatibility.json');
 assert.equal(options.credentials,'omit');
 assert.equal(options.referrerPolicy,'no-referrer');
 assert.equal(options.redirect,'error');
 assert.equal(options.cache,'no-store');
 calls++;
 return new Response(JSON.stringify(reply)+padding,{headers:{'Content-Type':type}});
}});
vm.runInContext(source.slice(source.indexOf("const marketURL="),source.indexOf('function newer(')),context);
(async()=>{
 const abort=new AbortController();
 const check=(id='memcheck',v='1.0')=>context.beforeDownload(id,v,abort.signal);
 for(const listed of [policy.listed,reviewed.listed,{}, {memcheck:['1.1'],uptime:[]}]){
  reply={...policy,listed};
  for(const [id,versions] of Object.entries(reviewed.listed)){
   for(const v of versions){
    if(listed[id]?.includes(v))(await check(id,v))();
    else await assert.rejects(check(id,v),{unlisted:true});
   }
  }
 }
 // A package can finish downloading after an otherwise valid listing expires.
 reply={...policy,listed:{memcheck:['1.0']}};
 const finalCheck=await check();
 now=expires;
 assert.throws(finalCheck);
 await assert.rejects(check());
 now--;
 await assert.rejects(check('memcheck','1.1'));
 await assert.rejects(check('uptime','1.0'));
 for(const key of Object.keys(policy.target)){
  reply={...reviewed,target:{...policy.target,[key]:'other'}};
  await assert.rejects(check());
 }
 for(const bad of [null,[],{schema:2},{extra:1},{expires:'2027-02-31T00:00:00Z'},
                   {listed:{memcheck:['1.0','1.0']}},{listed:{memcheck:['1.0','2.0']}},
                   {listed:{memcheck:['1.0'],other:[]}},{listed:{memcheck:['1.0'],constructor:[]}},
                   {listed:{memcheck:['1.0'],'cpu-pulse':['1.2.3.4']}},{extra:'x'.repeat(8192)}]){
  reply=bad&&!Array.isArray(bad)?{...reviewed,...bad}:bad;
  await assert.rejects(check());
 }
 padding=' '.repeat(4096);reply={...policy,listed:{memcheck:['1.0']}};
 await assert.rejects(check());padding='';
 reply=reviewed;type='text/html';
 await assert.rejects(check());
 abort.abort();assert.throws(finalCheck);
 console.log('PASS router listing target, sizes, withdrawals, invalid responses, expiry during download and cancellation',calls);
})().catch(e=>{console.error(e);process.exitCode=1});
