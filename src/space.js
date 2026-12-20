// The caller supplies a dedicated container and the latest [available KiB, total KiB] snapshot.
function drawSpaceBudget(panel,jffs){
 function field(row,title){
  const label=add(row,'label');
  label.style.flex='1 1 190px';
  label.style.minWidth='0';
  add(label,'small',title);
  const input=add(label,'input');
  input.type='text';
  input.inputMode='decimal';
  input.autocomplete='off';
  input.style.width='100%';
  input.style.display='block';
  return input;
 }
 if(!panel.querySelector('output')){
  add(panel,'h2','路由器内置空间');
  add(panel,'p','输入插件解压后的大小，看看路由器能否装下。');
  const row=add(panel,'div','','row');
  field(row,'新包解压后用量（MiB）');
  field(row,'希望保留的空间（MiB）');
  add(panel,'output').setAttribute('role','status');
  add(panel,'small','每项向上取整到 KiB。估算不含其他临时文件和文件系统开销，不能保证安装成功。');
 }
 const [size,reserve]=panel.querySelectorAll('input');
 const result=panel.querySelector('output');
 const valid=Array.isArray(jffs)&&jffs.length===2&&Number.isSafeInteger(jffs[0])&&
  Number.isSafeInteger(jffs[1])&&jffs[0]>=0&&jffs[1]>0&&jffs[0]<=jffs[1];
 size.disabled=reserve.disabled=!valid;
 function parse(value){
  if(!/^(?:\d+(?:\.\d{1,3})?|\.\d{1,3})$/.test(value))return NaN;
  return Math.ceil(Number(value)*1024);
 }
 function format(kib){
  if(kib%1024===0)return (kib/1024)+' MiB';
  return kib+' KiB（约 '+(kib/1024).toFixed(3)+' MiB）';
 }
 function update(){
  result.className='note';
  if(!valid){
   result.textContent=jffs?'暂无可用容量数据。内置存储可能尚未就绪或只能读取，请稍后刷新状态。':'暂无可用容量数据，请确认存储空间模块已启用并刷新状态。';
   return;
  }
  const a=size.value.trim(),b=reserve.value.trim();
  const free='当前可用 '+format(jffs[0])+'。';
  if(!a||!b){result.textContent=free+'请填写两项用量，保留空间可填 0。';return}
  const unpacked=parse(a),keep=parse(b);
  if(!(unpacked>0)||!Number.isSafeInteger(unpacked+keep)){
   result.textContent='请填写有效数字，最多三位小数。新包用量须大于 0，保留空间不能为负。';
   return;
  }
  const margin=jffs[0]-unpacked-keep;
  if(margin>=0)result.className='';
  result.textContent=free+(margin<0?'空间不足，还差 '+format(-margin):
   margin===0?'刚好放得下，额外余量为 0 MiB':'预计放得下，扣除预留后还余 '+format(margin))+'。';
 }
 size.oninput=reserve.oninput=update;
 update();
}
