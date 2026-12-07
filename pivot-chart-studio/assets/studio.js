'use strict';
const byId = id => document.getElementById(id);
const COLORS = ['#13776a','#ca663d','#537eb3','#92719c','#8b832f','#638b62','#a65172','#4f7390'];
const TYPES = {bar:'柱状图', horizontal:'横向条形图', line:'折线图', scatter:'散点图'};
const AGGS = {sum:'合计', avg:'平均值', max:'最大值', min:'最小值', count:'记录数', raw:'明细'};
const INITIAL_FILE = /*INITIAL_FILE*/null;
let records=[], headers=[], numeric=[], dates=[], matrix=[], chart=null, exportRows=[], file=null, revision=0;
const sheetViews=new Map();
let activeSheet=null, sourceRows=[];
const format = new Intl.NumberFormat('zh-CN',{maximumFractionDigits:5});
const present = v => v !== null && v !== undefined && String(v).trim() !== '';
function label(v) {
  if (v instanceof Date) return v.toISOString().replace(/T00:00:00\.000Z$/, '').replace('T',' ').replace(/\.000Z$/,'');
  return present(v) ? String(v).trim() : '（空白）';
}
function number(v) {
  if (!present(v) || typeof v==='boolean' || v instanceof Date) return null;
  if (typeof v==='number') return Number.isFinite(v) ? v : null;
  const raw=String(v).trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\d{1,3}(?:,\d{3})+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?$/i.test(raw)) return null;
  const n=Number(raw.replaceAll(',','').replace('%',''))/(raw.endsWith('%')?100:1);
  return Number.isFinite(n)?n:null;
}
function options(id,entries,initial) {
  const select=byId(id);
  select.replaceChildren(...entries.map(([value,text])=>new Option(text,String(value))));
  if(initial!==undefined) select.value=String(initial);
}
function csvData(text) {
  text=text.replace(/^\uFEFF/,'');
  const first=text.split(/\r?\n/)[0].replace(/"(?:[^"]|"")*"/g,'');
  const delimiter=[',','\t',';'].sort((a,b)=>first.split(b).length-first.split(a).length)[0];
  const rows=[]; let row=[],cell='',quoted=false;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(c==='"' && (quoted || cell==='')){
      if(quoted && text[i+1]==='"'){cell+='"';i++;} else quoted=!quoted;
    }else if(c===delimiter && !quoted){row.push(cell);cell='';}
    else if((c==='\n'||c==='\r')&&!quoted){if(c==='\r'&&text[i+1]==='\n') i++;row.push(cell);rows.push(row);row=[];cell='';}
    else cell+=c;
  }
  if(quoted) throw Error('CSV 引号未闭合，请检查文件。');
  if(row.length||cell) {row.push(cell);rows.push(row);}
  return rows;
}
function decodeCsv(bytes) {
  const arr=new Uint8Array(bytes);
  if(arr[0]===255&&arr[1]===254) return new TextDecoder('utf-16le').decode(bytes);
  if(arr[0]===254&&arr[1]===255) return new TextDecoder('utf-16be').decode(bytes);
  try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
  catch{return new TextDecoder('gb18030').decode(bytes);}
}
function clearOutput(msg='') {
  byId('pager').hidden=true;
  closeDetails();
  if(chart) chart.destroy();
  chart=null; exportRows=[];
  byId('msg').textContent=msg; byId('stats').textContent='';byId('meta').textContent='';
  byId('table').replaceChildren();byId('note').textContent='';
  byId('csv').disabled=byId('png').disabled=true;
}
function openStudio() {
  byId('welcome').hidden = true;
  byId('studio').hidden = false;
}
function clearFields() {
  headers=[];records=[];resetPivot();
  for (const id of ['x','y','yRight','series','filter','match']) options(id, []);
  byId('fields').hidden = true;
  byId('filterWrap').hidden = true;
}
async function importFile(item) {
  openStudio();
  sheetViews.clear();activeSheet=null;
  clearFields();
  setMode(true);
  const token=++revision;
  clearOutput('正在读取文件…');
  file=item;matrix=[];headers=[];records=[];
  byId('source').textContent=item.name;options('sheet',[]);options('x',[]);options('y',[]);
  try{
    if(/\.csv$/i.test(item.name)){
      const data=csvData(decodeCsv(await item.arrayBuffer()));
      if(token!==revision)return;
      options('sheet',[[0,'CSV']]);loadMatrix(data);
    }else if(/\.xlsx$/i.test(item.name)){
      const sheets=await readXlsxFile(item,{getSheets:true});
      if(token!==revision)return;
      if(!sheets.length)throw Error('文件中没有工作表。');
      options('sheet',sheets.map(s=>[s.name,s.name]));
      await changeSheet();
    }else throw Error('请选择 XLSX 或 CSV 文件。');
  }catch(e){if(token===revision)clearOutput('读取失败：'+e.message);}
}
async function changeSheet() {
  if(!file||!file.name.toLowerCase().endsWith('.xlsx'))return;
  if(activeSheet!==null && headers.length)sheetViews.set(activeSheet,{
    header:Number(byId('headrow').value),layout,sub:byId('subTotals').checked,total:byId('grandTotals').checked
  });
  activeSheet=null;
  const name=byId('sheet').value, saved=sheetViews.get(name);
  const token=++revision;
  matrix=[];records=[];headers=[];
  clearFields();
  clearOutput('正在读取工作表…');
  try{
    // An empty cached string formula can omit <v>. Decode before trimming strings.
    const raw=await readXlsxFile(file,{sheet:name,trim:false});
    if(token!==revision)return;
    activeSheet=name;
    loadMatrix(raw.map(row=>row.map(v=>typeof v==='string'?v.trim():v)),saved);
  }catch(e){if(token===revision)clearOutput('工作表读取失败：'+e.message);}
}
function inferHeader(data){
  const sample=data.slice(0,40);
  const scores=sample.map(row=>{
    const cells=row.filter(present);
    const names=cells.filter(v=>typeof v==='string' && number(v)===null);
    return names.length + new Set(names).size / 4;
  });
  // Titles and metadata normally fill fewer columns than the field row.
  const threshold=Math.max(...scores,0)*0.85;
  const index=sample.findIndex((row,i)=>row.some(present)&&scores[i]>=threshold);
  return Math.max(0,index);
}
function loadMatrix(data,saved) {
  matrix=data;
  byId('headrow').max=Math.max(1,data.length);
  byId('headrow').value=saved?saved.header:inferHeader(data)+1;
  setHeader();
  if(saved && headers.length){
    layout=saved.layout;byId('subTotals').checked=saved.sub;byId('grandTotals').checked=saved.total;
    changed();
  }
}
function setHeader() {
  const idx=Number(byId('headrow').value)-1;
  headers=[];records=[];
  if(!Number.isInteger(idx)||!matrix[idx]?.some(present)){clearFields();clearOutput('请选择包含字段名称的表头行。');return;}
  const width=matrix.slice(idx).reduce((w,r)=>Math.max(w,r.length),0);
  const used=new Set();
  headers=Array.from({length:width},(_,i)=>{
    const base=present(matrix[idx][i])?label(matrix[idx][i]):'列 '+(i+1);
    let name=base, suffix=2;while(used.has(name))name=base+' ('+(suffix++)+')';
    used.add(name);return name;
  });
  byId('fields').hidden = false;
  byId('fieldCount').textContent = '查看当前工作表的 ' + headers.length + ' 个字段';
  byId('fieldNames').textContent = headers.join('、');
  records=[];sourceRows=[];
  for(let i=idx+1;i<matrix.length;i++){
    if(matrix[i].some(present)){records.push(matrix[i]);sourceRows.push(i+1);}
  }
  numeric=[];dates=[];
  headers.forEach((_,i)=>{
    const sample=records.filter(r=>present(r[i])).slice(0,200).map(r=>r[i]);
    numeric[i]=sample.length>0&&sample.filter(v=>number(v)!==null).length/sample.length>=.8;
    dates[i]=sample.length>0&&sample.every(v=>v instanceof Date || /^\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:\s.*)?$/.test(String(v)));
  });
  resetPivot();
  const fields=headers.map((h,i)=>[i,h]), optional=[[-1,'无'],...fields];
  const x=Math.max(0,numeric.findIndex(v=>!v)), y=numeric.findIndex((v,i)=>v&&i!==x);
  options('yRight',[[-1,'无（单轴）'],...fields],-1);
  byId('rightType').value='line';byId('rightAgg').disabled=false;byId('rightAgg').value='sum';
  options('x',fields,x);options('y',fields,y<0?Math.min(x+1,width-1):y);
  options('series',optional,-1);options('filter',optional,-1);
  byId('kind').value='auto';byId('bin').value='';byId('agg').value=y<0?'count':'sum';
  byId('order').value='x';byId('trend').checked=true;setFilters();
}
function setFilters(){
  const i=Number(byId('filter').value);
  byId('filterWrap').hidden=i<0;
  const values=i<0?[]:[...new Set(records.map(r=>label(r[i])))].sort(compare);
  options('match',values.map(v=>[v,v]));
  byId('match').selectedIndex=-1;
  render();
}
function compare(a,b){return String(a).localeCompare(String(b),'zh-CN',{numeric:true});}
function demo(){
  setMode(false);
  openStudio();
  revision++;activeSheet=null;file=null;byId('source').textContent='销售明细 · 示例数据';
  options('sheet',[[0,'每日销售']]);
  const data=[['商品','日期','售价（元）','销量（件）']];
  const products=[['咖啡',18,37],['红茶',12,49],['气泡水',8,62]];
  for(let day=1;day<=12;day++)products.forEach(([name,base,qty],i)=>{
    const delta=(day*3+i)%7-3;
    data.push([name,'2026-06-'+String(day).padStart(2,'0'),base+delta,qty-3*delta+(day*5+i)%9]);
  });
  loadMatrix(data);
  byId('x').value='2';byId('y').value='3';byId('series').value='0';render();
}
function newBucket(){return {n:0,sum:0,min:Infinity,max:-Infinity};}
function add(b,value){b.n++;b.sum+=value;b.min=Math.min(b.min,value);b.max=Math.max(b.max,value);}
function result(b,op){if(!b||b.n===0)return null;return ({count:b.n,sum:b.sum,avg:b.sum/b.n,max:b.max,min:b.min})[op];}
function regression(points){
  let n=0,mx=0,my=0,sxx=0,syy=0,sxy=0,lo=Infinity,hi=-Infinity;
  for(const {x,y} of points){
    n++;const dx=x-mx,dy=y-my;mx+=dx/n;my+=dy/n;
    sxx+=dx*(x-mx);syy+=dy*(y-my);sxy+=dx*(y-my);lo=Math.min(lo,x);hi=Math.max(hi,x);
  }
  const slope=n>1&&sxx>0?sxy/sxx:null;
  return {n,r:slope!==null&&syy>0?Math.max(-1,Math.min(1,sxy/Math.sqrt(sxx*syy))):null,
    line:slope===null?[]:[lo,hi].map(x=>({x,y:my+slope*(x-mx)}))};
}
function scatterView(rows, cfg){
  const {x,y,s}=cfg,groups=new Map(),table=[];
  for(const row of rows){
    const g=s<0?'全部':label(row[s]);if(!groups.has(g))groups.set(g,[]);
    const a=number(row[x]),b=number(row[y]);if(a===null||b===null)continue;
    groups.get(g).push({x:a,y:b});table.push(s<0?[a,b]:[a,b,g]);
  }
  const datasets=[],stats=[];
  for(const [g,points] of groups){
    const color=COLORS[stats.length%COLORS.length],reg=regression(points);
    datasets.push({label:g,data:points,backgroundColor:color+'af',borderColor:color,pointRadius:4});
    stats.push(g+' · n = '+reg.n+' · r = '+(reg.r===null?'未定义':reg.r.toFixed(3)));
    if(byId('trend').checked&&reg.line.length)datasets.push({label:g+' 趋势',data:reg.line,type:'line',pointRadius:0,borderWidth:1.7,borderDash:[6,4],borderColor:color,fill:false});
  }
  return {data:{datasets},cols:[headers[x],headers[y],...(s<0?[]:[headers[s]])],table,
    valid:table.length,stats:stats.join('　 /　 '),metric:headers[y]};
}
function pivotView(rows,cfg){
  const {x,s,bin}=cfg, raw=cfg.op==='raw', sort=byId('order').value;
  const metrics=[{field:cfg.y,op:cfg.op}];
  if(cfg.dual)metrics.push({field:cfg.right,op:raw?'raw':byId('rightAgg').value});
  const names=metrics.map(m=>m.op==='count'?'记录数':headers[m.field]+' · '+AGGS[m.op]);
  const validCounts=metrics.map(()=>0), groups=new Set(), categories=new Map(), detail=[];
  let valid=0;
  for(const row of rows){
    const axisValue=number(row[x]);
    if(bin>0&&axisValue===null)continue;
    const lower=bin>0?Number((Math.floor(Number((axisValue/bin).toPrecision(15)))*bin).toPrecision(12)):null;
    const key=bin>0?'['+lower+', '+Number((lower+bin).toPrecision(12))+')':label(row[x]);
    const rank=lower??row[x], group=s<0?'全部':label(row[s]);
    groups.add(group);
    const vals=metrics.map(m=>m.op==='count'?1:number(row[m.field]));
    vals.forEach((v,i)=>{if(v!==null)validCounts[i]++;});
    const hasValue=vals.some(v=>v!==null);
    if(hasValue)valid++;
    if(raw){
      if(hasValue)detail.push({key,group,rank,vals});
      continue;
    }
    if(!categories.has(key))categories.set(key,{key,rank,cells:new Map(),primary:newBucket()});
    const item=categories.get(key);
    if(!item.cells.has(group))item.cells.set(group,metrics.map(()=>newBucket()));
    vals.forEach((v,i)=>{if(v!==null)add(item.cells.get(group)[i],v);});
    if(vals[0]!==null)add(item.primary,vals[0]);
  }
  const items=raw?detail:[...categories.values()], series=[...groups];
  const primary=item=>raw?item.vals[0]:result(item.primary,cfg.op);
  if(sort==='value')items.sort((a,b)=>(primary(b)??-Infinity)-(primary(a)??-Infinity));
  if(sort==='x')items.sort((a,b)=>typeof a.rank==='number'&&typeof b.rank==='number'?a.rank-b.rank:compare(label(a.rank),label(b.rank)));
  const labels=items.map(item=>item.key), datasets=[];
  metrics.forEach((m,i)=>{
    series.forEach((group,j)=>{
      const base=s<0?names[i]:group;
      const name=cfg.dual?(i?'右轴 · ':'左轴 · ')+(s<0?'':group+' · ')+names[i]:base;
      const color=COLORS[(j+(cfg.dual&&i&&series.length===1?1:0))%COLORS.length];
      const data=items.map(item=>raw?(item.group===group?item.vals[i]:null):result(item.cells.get(group)?.[i],m.op));
      const style={label:name,data,backgroundColor:color+(i?'85':'c9'),borderColor:color,borderWidth:2,pointRadius:3,spanGaps:false};
      if(cfg.dual){
        style.yAxisID=i?'yRight':'y';
        style.type=i?byId('rightType').value:cfg.kind;
        style.order=style.type==='line'?0:1;
        if(i&&style.type==='line'){style.borderDash=[5,3];style.pointStyle='rectRot';}
      }
      datasets.push(style);
    });
  });
  const cols=raw?[headers[x],...(s<0?[]:[headers[s]]),...names]:[headers[x],...datasets.map(set=>set.label)];
  const table=items.map((item,index)=>raw?[item.key,...(s<0?[]:[item.group]),...item.vals]:[item.key,...datasets.map(set=>set.data[index])]);
  return {data:{labels,datasets},table,cols,valid,validCounts,stats:'',metric:names[0],rightMetric:names[1]};
}
function showTable(cols,rows,decorate){
  const table=byId('table');table.replaceChildren();
  function fill(tr,values,tag){
    for(const v of values){const c=document.createElement(tag);
      c.textContent=v===null?'—':typeof v==='number'?format.format(v):v;tr.append(c);}
  }
  fill(table.createTHead().insertRow(),cols,'th');
  const body=table.createTBody(), size=100;
  function page(start){
    body.replaceChildren();
    rows.slice(start,start+size).forEach((row,i)=>{
      const tr=body.insertRow();fill(tr,row,'td');if(decorate)decorate(tr,start+i);
    });
    const end=Math.min(start+size,rows.length);
    byId('note').textContent=rows.length>size?'显示第 '+(start+1)+'–'+end+' 行，共 '+rows.length+' 行':'共 '+rows.length+' 行';
    byId('pager').hidden=rows.length<=size;
    byId('prevPage').disabled=start===0;byId('nextPage').disabled=end===rows.length;
    byId('prevPage').onclick=()=>page(Math.max(0,start-size));
    byId('nextPage').onclick=()=>page(end);
    table.parentElement.scrollTop=0;
  }
  page(0);
  exportRows=[cols,...rows];
}
function render(){
  if(pivotMode){renderPivot();return;}
  clearOutput();
  if(!headers.length){clearOutput('请选择有表头的数据区域。');return;}
  const x=Number(byId('x').value),y=Number(byId('y').value),s=Number(byId('series').value);
  let kind=byId('kind').value;
  const right=Number(byId('yRight').value);
  const compatible=['auto','bar','line'].includes(kind);
  const dual=compatible&&right>=0;
  byId('rightField').hidden=!compatible;
  byId('rightOpts').hidden=!dual;
  if(kind==='auto'&&dual)kind=dates[x]?'line':'bar';
  if(kind==='auto')kind=dates[x]?'line':numeric[x]&&numeric[y]?'scatter':'bar';
  const scatter=kind==='scatter',op=byId('agg').value;
  byId('trendWrap').hidden=!scatter;byId('pivotOpts').hidden=scatter;
  byId('binWrap').hidden=scatter||!numeric[x]||op==='raw';
  const bin=byId('binWrap').hidden?0:Number(byId('bin').value);
  const f=Number(byId('filter').value);
  const selected=new Set(Array.from(byId('match').selectedOptions,option=>option.value));
  const rows=records.filter(r=>f<0||selected.size===0||selected.has(label(r[f])));
  if(bin<0){clearOutput('分段宽度须为正数，或留空。');return;}
  const aggRight=byId('rightAgg');
  if(op==='raw'&&!aggRight.disabled){aggRight.dataset.saved=aggRight.value;aggRight.value='raw';aggRight.disabled=true;}
  if(op!=='raw'&&aggRight.disabled){aggRight.disabled=false;aggRight.value=aggRight.dataset.saved||'sum';}
  const cfg={x,y,s,op,bin,right,dual,kind};
  const view=scatter?scatterView(rows,cfg):pivotView(rows,cfg);
  const title=scatter?headers[x]+'与'+headers[y]:'按'+headers[x]+'查看'+view.metric+(dual?' / '+view.rightMetric:'');
  byId('title').textContent=title;byId('tableTitle').textContent=scatter?'配对明细':op==='raw'?'逐条明细':'透视结果';
  byId('meta').textContent=TYPES[kind]+'　·　原表 '+records.length+' 行　·　筛选后 '+rows.length+' 行　·　有效 '+view.valid+' 行　·　排除 '+(rows.length-view.valid)+' 行';
  byId('stats').textContent=dual?'左轴有效 '+view.validCounts[0]+' 行　·　右轴有效 '+view.validCounts[1]+' 行':view.stats;
  showTable(view.cols,view.table);
  byId('csv').disabled=view.table.length===0;
  if(!view.valid){byId('msg').textContent=scatter?'当前选择没有有效数值对，请检查横纵轴或筛选条件。':'当前条件下没有可统计的数据。';return;}
  const horizontal=kind==='horizontal', chartType=horizontal?'bar':kind;
  chart=new Chart(byId('plot'),{type:chartType,data:view.data,options:{
    responsive:true,maintainAspectRatio:false,animation:false,indexAxis:horizontal?'y':'x',
    plugins:{legend:{display:s>=0||dual,position:'bottom',labels:{boxWidth:12,filter:item=>!scatter||view.data.datasets[item.datasetIndex].type!=='line'}}},
    scales:{x:{title:{display:true,text:horizontal?view.metric:headers[x]},grid:{display:scatter||horizontal},ticks:{maxTicksLimit:12}},
      y:{title:{display:true,text:horizontal?headers[x]:view.metric},beginAtZero:kind==='bar'||kind==='horizontal',position:'left',ticks:{maxTicksLimit:12}},
      ...(dual?{yRight:{type:'linear',position:'right',beginAtZero:byId('rightType').value==='bar',title:{display:true,text:view.rightMetric},grid:{drawOnChartArea:false},ticks:{maxTicksLimit:12}}}:{})}
  }});
  byId('png').disabled=byId('csv').disabled=false;
}
function save(blob,name){
  const url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),10000);
}
function csvCell(v){
  let text=v===null?'':typeof v==='number'?String(Number(v.toPrecision(15))):String(v);
  if(typeof v==='string'&&/^[\s]*[=+@-]/.test(text))text="'"+text;
  return '"'+text.replaceAll('"','""')+'"';
}
function saveCsv(rows,name){save(new Blob(['\uFEFF',rows.map(r=>r.map(csvCell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}),name);}
byId('csv').onclick=()=>saveCsv(exportRows,'分析结果.csv');
byId('png').onclick=()=>{
  const src=byId('plot'), out=document.createElement('canvas');
  out.width=src.width;out.height=src.height+68;
  const ctx=out.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,out.width,out.height);
  ctx.fillStyle='#183d36';ctx.font='bold 18px sans-serif';ctx.fillText(byId('title').textContent,14,25,out.width-28);
  ctx.font='12px sans-serif';ctx.fillText(byId('meta').textContent,14,47,out.width-28);
  ctx.drawImage(src,0,60);out.toBlob(blob=>{if(blob)save(blob,'分析图.png');});
};
byId('file').onchange=e=>{const item=e.target.files[0];if(item)importFile(item);e.target.value='';};
byId('clearMatch').onclick=()=>{byId('match').selectedIndex=-1;render();};
byId('sheet').onchange=changeSheet;byId('headrow').onchange=setHeader;
byId('workMode').onchange=e=>setMode(e.target.value==='pivot');
byId('fieldSearch').oninput=refreshList;
byId('subTotals').onchange=byId('grandTotals').onchange=render;
byId('billDemo').onclick=()=>{
  revision++;activeSheet=null;file=null;openStudio();setMode(true);
  byId('source').textContent='工程量清单 · 模拟数据';
  options('sheet',[[0,'工程量清单']]);
  loadMatrix([
    ['编号','分部工程','项目名称','单位','数量','单价（元）','合价（元）','标段'],
    ['001','护岸','土方开挖','m³',100,25,2500,'一标'],
    ['002','护岸','土方开挖','m³',20,30,600,'二标'],
    ['003','护岸','混凝土浇筑','m³',10,520,5200,'一标'],
    ['004','河道','土方开挖','m³',200,22,4400,'二标'],
    ['005','河道','清淤','m³',80,35,2800,'一标'],
    ['006','河道','清淤','m³',40,38,1520,'二标']
  ]);
  for(const [field,area] of [[3,'filters'],[7,'columns'],[1,'rows'],[2,'rows'],[4,'values'],[6,'values']])addField(field,area);
  changed();
};
byId('pick').onclick=()=>byId('file').click();
byId('demo').onclick=demo;byId('filter').onchange=setFilters;
for(const id of ['x','y','yRight','rightAgg','rightType','kind','series','agg','order','bin','match','trend'])byId(id).onchange=render;
Chart.defaults.font.family='Inter, Microsoft YaHei, sans-serif';
Chart.defaults.color='#49635c';Chart.defaults.borderColor='#e1e8e4';
if(INITIAL_FILE){
  const bytes=Uint8Array.from(atob(INITIAL_FILE.base64),c=>c.charCodeAt(0));
  importFile(new File([bytes],INITIAL_FILE.name));
}
