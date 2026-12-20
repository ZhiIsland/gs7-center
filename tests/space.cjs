// Standalone calculation and rendering tests. Only the DOM operations used by space.js are mocked.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const nodes=[];
function add(parent,tag,textContent='',className=''){
 const node={tag,textContent,className,value:'',style:{},setAttribute(k,v){this[k]=v}};
 nodes.push(node);
 return node;
}
const panel={
 querySelector:tag=>nodes.find(n=>n.tag===tag),
 querySelectorAll:tag=>nodes.filter(n=>n.tag===tag)
};
const source=fs.readFileSync(path.join(__dirname,'../src/space.js'),'utf8');
const draw=vm.runInNewContext(source+'\ndrawSpaceBudget',{add});
draw(panel,null);
const [size,reserve]=panel.querySelectorAll('input');
const result=panel.querySelector('output');
const fill=(a,b)=>{
 size.value=a;
 size.oninput();
 reserve.value=b;
 reserve.oninput();
 return result.textContent;
};
for(const snapshot of [null,undefined,[],[0,0],[2,1],[-1,4],[1,-4],[1.5,2],[1,Infinity],
                       [1,'4'],[NaN,4],[1,Number.MAX_SAFE_INTEGER+1],[1,4,5],['',2]]){
 draw(panel,snapshot);
 assert.ok(size.disabled&&reserve.disabled);
 assert.match(result.textContent,/暂无/);
}
draw(panel,[-1,-1]);
assert.ok(size.disabled&&reserve.disabled);
assert.match(result.textContent,/只能读取/);
draw(panel,[10*1024,32*1024]);
assert.ok(!size.disabled&&!reserve.disabled);
assert.equal(size.value,'');
assert.equal(reserve.value,'');
assert.match(result.textContent,/当前可用 10 MiB/);
assert.match(fill('8',''),/请填写/);
assert.match(fill('8','0'),/余 2 MiB/);
assert.match(fill('8.25','1.75'),/刚好/);
assert.match(fill('8.25','2.75'),/还差 1 MiB/);
assert.match(fill('9.999','.001'),/还差 1 KiB/);
assert.match(fill('0.001','0'),/余 10238 KiB/);
for(const bad of ['-1','1e6','0x10','1.2345','Infinity','NaN','1 MiB','9'.repeat(400)]){
 assert.match(fill(bad,'0'),/有效数字/);
 assert.match(fill('1',bad),/有效数字/);
}
assert.match(fill('0','1'),/有效数字/);
assert.match(fill(' 1 ',' 2 '),/余 7 MiB/);
draw(panel,[0,4096]);
assert.match(result.textContent,/还差 3 MiB/);
draw(panel,null);
assert.match(result.textContent,/暂无/);
draw(panel,[3072,4096]);
assert.match(result.textContent,/刚好/);
assert.equal(panel.querySelectorAll('input').length,2);
assert.equal(panel.querySelectorAll('output').length,1);
console.log('PASS JFFS budget, conservative KiB rounding, invalid inputs and snapshot changes');
