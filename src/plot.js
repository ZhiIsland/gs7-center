const samples=[];
function plot(values){
 const canvas=$('gsPlot');
 if(!canvas)return;
 const now=Date.now();
 samples.push({time:now,...values});
 while(samples.length>91||samples[0].time<now-360000)samples.shift();
 const w=canvas.clientWidth,h=canvas.clientHeight,scale=window.devicePixelRatio||1;
 canvas.width=Math.round(w*scale);canvas.height=Math.round(h*scale);
 const c=canvas.getContext('2d');
 c.scale(scale,scale);
 const left=40,right=w-18,top=9,bottom=h-25,range=Math.max(24000,now-samples[0].time);
 const x=t=>right-(now-t)/range*(right-left),y=v=>bottom-v/100*(bottom-top);
 c.font='11px system-ui';c.fillStyle='#a8b4c8';c.strokeStyle='#2b3342';
 c.textAlign='right';c.beginPath();
 for(let v=0;v<=100;v+=20){
  c.moveTo(left,y(v));c.lineTo(right,y(v));c.fillText(v+'%',left-6,y(v)+4);
 }
 c.textAlign='center';
 for(let i=0;i<=6;i++){
  const t=now-range*(6-i)/6,d=new Date(t);
  c.moveTo(x(t),top);c.lineTo(x(t),bottom);
  c.fillText(d.toTimeString().slice(range<120000?3:0,range<120000?8:5),x(t),h-6);
 }
 c.stroke();c.lineWidth=2;
 for(const [key,color] of [['ram','#42e4ba'],['cpu','#29afff']]){
  c.strokeStyle=c.fillStyle=color;c.beginPath();
  let previous=null;
  for(const s of samples){
   if(!Number.isFinite(s[key])){previous=null;continue}
   const a=x(s.time),b=y(s[key]);
   if(previous&&s.time-previous.time<8000)c.lineTo(a,b);
   else c.moveTo(a,b);
   c.fillRect(a-1.5,b-1.5,3,3);previous=s;
  }
  c.stroke();
 }
}
