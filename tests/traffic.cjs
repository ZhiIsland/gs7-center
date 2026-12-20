const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const code=fs.readFileSync(path.join(__dirname,'../src/traffic.js'),'utf8')+'\ntrafficRates';
const rates=vm.runInThisContext(code);
const row=(name,rx='0',tx='0')=>({name,rx,tx});
const first=Object.freeze([Object.freeze(row('eth0','9007199254740993','18446744073709551611')),
                           Object.freeze(row('br0','1','3'))]);
const second=Object.freeze([Object.freeze(row('br0','4001','8003')),
                            Object.freeze(row('eth0','9007199254740994','18446744073709551615')),
                            Object.freeze(row('ppp0'))]);
const empty=(name,state)=>({name,state,rx:null,tx:null,rxBytes:null,txBytes:null});
assert.deepEqual(rates(first,second,4000),[
 {name:'br0',rx:1000,tx:2000,rxBytes:'4000',txBytes:'8000',state:'ok'},
 {name:'eth0',rx:0.25,tx:1,rxBytes:'1',txBytes:'4',state:'ok'},
 empty('ppp0','new')
]);
assert.deepEqual(rates(null,first,0),[empty('eth0','new'),empty('br0','new')]);
assert.deepEqual(rates(second,[row('ppp0')],15000),
 [{name:'ppp0',rx:0,tx:0,rxBytes:'0',txBytes:'0',state:'ok'}]);
assert.deepEqual(rates(second,[row('eth0','9007199254740994','0')],1000),[empty('eth0','reset')]);
assert.deepEqual(rates(first,[row('br0','0','9')],4000),[empty('br0','reset')]);
assert.deepEqual(rates(first,[row('br0','18446744073709551615','3')],4000),[empty('br0','overflow')]);
for(const ms of [0,999,15001,-1,NaN,Infinity,'4000',null]){
 assert.deepEqual(rates(first,[row('br0')],ms),[empty('br0','time')]);
}
for(const invalid of [null,{},[null],[row('lo')],[row('br0'),row('br0')],Array(1),Array(33).fill(row('ok')),
 [row('bad/name')],[row('verylongname1234')],[row('bad\n')],[row('a',1)],[row('a','-1')],
 [row('a','1e6')],[row('a','00')],[row('a','0','18446744073709551616')]]){
 assert.deepEqual(rates(first,invalid,4000),[]);
 assert.equal(rates(invalid,first,4000)[0].state,'new');
}
const legacy=vm.runInNewContext(code,{BigInt:undefined});
assert.equal(legacy(first,second,4000)[0].state,'overflow');
assert.equal(rates([row('__proto__')],[row('__proto__','5')],2500)[0].rx,2);
console.log('PASS per-interface traffic rates, exact deltas, timing, replacement, wrap and precision guards');
