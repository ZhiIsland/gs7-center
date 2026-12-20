// Interfaces can overlap (e.g. a bridge and its ports). Never sum their counters.
function trafficRates(previous,current,elapsedMs){
 function valid(value){
  return typeof value==='string'&&/^(?:0|[1-9][0-9]{0,19})$/.test(value)&&
   (value.length<20||value<='18446744073709551615');
 }
 function snapshot(rows){
  if(!Array.isArray(rows)||rows.length>32)return null;
  const result=new Map();
  for(const row of rows){
   if(!row||typeof row.name!=='string'||!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,14}$/.test(row.name)||
      row.name==='lo'||result.has(row.name)||!valid(row.rx)||!valid(row.tx))return null;
   result.set(row.name,row);
  }
  return result;
 }
 const before=snapshot(previous),now=snapshot(current);
 if(!now)return [];
 return Array.from(now,([name,row])=>{
  const old=before&&before.get(name);
  const empty=state=>({name,rx:null,tx:null,rxBytes:null,txBytes:null,state});
  if(!old)return empty('new');
  if(!Number.isFinite(elapsedMs)||elapsedMs<1000||elapsedMs>15000)return empty('time');
  if(typeof BigInt!=='function')return empty('overflow');
  // Subtract before conversion to preserve small increments past Number.MAX_SAFE_INTEGER.
  const rx=BigInt(row.rx)-BigInt(old.rx),tx=BigInt(row.tx)-BigInt(old.tx);
  // Reset, replacement and wrap cannot be distinguished reliably from two samples.
  if(rx<0||tx<0)return empty('reset');
  if(rx>Number.MAX_SAFE_INTEGER||tx>Number.MAX_SAFE_INTEGER)return empty('overflow');
  return {name,rx:Number(rx)/(elapsedMs/1000),tx:Number(tx)/(elapsedMs/1000),
          rxBytes:String(rx),txBytes:String(tx),state:'ok'};
 });
}
