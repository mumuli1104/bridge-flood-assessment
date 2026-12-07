'use strict';
const areaNames = {filters:'筛选', columns:'列', rows:'行', values:'值'};
const pivotOps = {sum:'求和', avg:'平均值', count:'非空计数', rows:'记录数', min:'最小值', max:'最大值'};
let layout, pivotMode=true, dragField=null;

function resetPivot() {
  layout={filters:[], columns:[], rows:[], values:[]};
  byId('fieldSearch').value='';
  dragField=null;
  refreshPanel();
}
function filterValue(row, field) {return label(row[field]);}
function fieldTitle(item) {return headers[item.field];}
function metricTitle(item) {return fieldTitle(item)+' · '+pivotOps[item.op];}
function addField(field, area) {
  if(area!=='values' && layout[area].some(item=>item.field===field)) return;
  const name=headers[field].replace(/[（(].*?[）)]/g,'').trim();
  const price=/单价$|^售价$|^当日售价$/.test(name);
  layout[area].push({field, op:numeric[field]?(price?'avg':'sum'):'count', keep:null,
    axis:area==='values' && layout.values.length===1?'right':'left',
    type:area==='values' && layout.values.length===1?'line':'bar'});
}
function moveField(from,index,to,at=layout[to].length) {
  const item=layout[from][index];
  if(!item)return;
  if(from!==to && to!=='values' && layout[to].some(other=>other.field===item.field))return;
  layout[from].splice(index,1);
  if(from===to && at>index)at--;
  layout[to].splice(at,0,item);
}
function el(tag,text,cls) {
  const node=document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  if(cls)node.className=cls;
  return node;
}
function button(text,desc,action) {
  const node=el('button',text);node.type='button';node.title=desc;node.setAttribute('aria-label',desc);node.onclick=action;return node;
}
function chooser(title,entries,value,change) {
  const select=el('select');select.setAttribute('aria-label',title);select.title=title;
  for(const [v,t] of entries)select.add(new Option(t,v));
  select.value=value;select.onchange=()=>change(select.value);
  return select;
}
function changed(){refreshPanel();render();}
function enableDrag(node,field,area,index){
  node.draggable=true;
  node.ondragstart=e=>{
    if(e.target.closest('select,input,button')){e.preventDefault();return;}
    dragField={field,area,index};
    e.dataTransfer.setData('text/plain',headers[field]);e.dataTransfer.effectAllowed='copyMove';
  };
  node.ondragend=()=>{dragField=null;};
}
function refreshList(){
  const list=byId('fieldList');list.replaceChildren();
  const query=byId('fieldSearch').value.trim().toLocaleLowerCase();
  headers.forEach((name,field)=>{
    if(!name.toLocaleLowerCase().includes(query))return;
    const line=el('div',undefined,'field-item'),labelNode=el('label'),check=el('input');
    check.type='checkbox';
    check.checked=Object.keys(areaNames).some(area=>layout[area].some(i=>i.field===field));
    check.onchange=()=>{
      if(check.checked)addField(field,numeric[field]&&!/(编号|序号|编码|代码)$/.test(name)?'values':'rows');
      else for(const area of Object.keys(areaNames))layout[area]=layout[area].filter(i=>i.field!==field);
      changed();
    };
    labelNode.append(check,document.createTextNode(name));
    const dest=chooser('添加 '+name+' 到区域',[['','添加到…'],...Object.entries(areaNames)],'',area=>{if(area){addField(field,area);changed();}});
    line.append(labelNode,dest);enableDrag(line,field,null,-1);list.append(line);
  });
  if(query&&!list.childElementCount)list.append(el('p','没有匹配的字段','hint'));
}
function filterPicker(item){
  const values=[...new Set(records.map(row=>filterValue(row,item.field)))].sort(compare);
  const box=el('details'),summary=el('summary');
  const update=()=>{summary.textContent=item.keep===null?'全部取值':'已选 '+item.keep.size+' / '+values.length;};
  update();box.append(summary);
  const checks=[];
  function selectAll(on){
    item.keep=on?null:new Set();
    checks.forEach(c=>c.checked=on);update();render();
  }
  box.append(button('全选','选择所有取值',()=>selectAll(true)),button('清空','清空所有取值',()=>selectAll(false)));
  const group=el('div',undefined,'filter-values');
  for(const value of values){
    const line=el('label'),c=el('input');c.type='checkbox';c.checked=item.keep===null||item.keep.has(value);
    c.onchange=()=>{
      if(item.keep===null)item.keep=new Set(values);
      if(c.checked)item.keep.add(value);else item.keep.delete(value);
      if(item.keep.size===values.length)item.keep=null;
      update();render();
    };
    checks.push(c);line.append(c,document.createTextNode(value));group.append(line);
  }
  box.append(group);return box;
}
function refreshPanel(){
  refreshList();
  for(const [area,name] of Object.entries(areaNames)){
    const zone=byId('zone-'+area);zone.replaceChildren(el('h3',name));
    function drop(e,at){
      if(!dragField)return;
      e.preventDefault();e.stopPropagation();zone.classList.remove('over');
      const {field,area:from,index}=dragField;
      if(from)moveField(from,index,area,at);
      else {
        const n=layout[area].length;addField(field,area);
        if(n<layout[area].length && at<n)moveField(area,n,area,at);
      }
      dragField=null;changed();
    }
    zone.ondragover=e=>{if(dragField){e.preventDefault();zone.classList.add('over');}};
    zone.ondragleave=e=>{if(!zone.contains(e.relatedTarget))zone.classList.remove('over');};
    zone.ondrop=e=>drop(e,layout[area].length);
    if(!layout[area].length)zone.append(el('div','拖入字段','hint'));
    layout[area].forEach((item,index)=>{
      const card=el('div',undefined,'pivot-card'),head=el('div',undefined,'card-head');
      const title=fieldTitle(item);
      head.append(el('strong',title),button('×','移除'+title,()=>{layout[area].splice(index,1);changed();}));
      card.append(head);
      if(area==='values'){
        card.append(chooser(title+' 汇总方式',Object.entries(pivotOps),item.op,v=>{item.op=v;render();}));
        const axes=el('div',undefined,'axis-pair');
        axes.append(chooser(title+' 坐标轴',[['left','左轴'],['right','右轴'],['off','仅表格']],item.axis,v=>{item.axis=v;changed();}));
        if(item.axis!=='off')axes.append(chooser(title+' 图形',[['bar','柱状图'],['line','折线图']],item.type,v=>{item.type=v;render();}));
        card.append(axes);
      }
      if(area==='filters')card.append(filterPicker(item));
      const actions=el('div',undefined,'card-tools');
      actions.append(chooser('移动 '+title,[['','移动到…'],...Object.entries(areaNames).filter(([key])=>key!==area)],'',to=>{if(to){moveField(area,index,to);changed();}}));
      if(layout[area].length>1){
        const up=button('↑','上移'+title,()=>{moveField(area,index,area,index-1);changed();});
        const down=button('↓','下移'+title,()=>{moveField(area,index,area,index+2);changed();});
        up.disabled=index===0;down.disabled=index===layout[area].length-1;actions.append(up,down);
      }
      card.append(actions);enableDrag(card,item.field,area,index);
      card.ondrop=e=>drop(e,index);zone.append(card);
    });
  }
}
function groupParts(row,fields){return fields.map(item=>filterValue(row,item.field));}
function compareParts(a,b){
  for(let i=0;i<Math.min(a.length,b.length);i++){const c=compare(a[i],b[i]);if(c)return c;}
  return a.length-b.length;
}
// Each subtotal has its own accumulator over raw observations, including averages.
function computeCube(source,spec,subtotals,totals){
  const cube=new Map(),rowKeys=new Map(),colKeys=new Map();
  const depth=spec.rows.length, units=new Set();
  const quantity=spec.values.some(v=>v.op==='sum' && ['数量','工程量'].includes(headers[v.field]));
  const unit=quantity?headers.findIndex(h=>['单位','计量单位'].includes(h)):-1;
  let matched=0;
  for(const row of source){
    if(!spec.filters.every(f=>f.keep===null||f.keep.has(filterValue(row,f.field))))continue;
    matched++;
    if(unit>=0)units.add(filterValue(row,unit));
    const r=groupParts(row,spec.rows), c=groupParts(row,spec.columns);
    const rk=JSON.stringify(r), ck=JSON.stringify(c);
    rowKeys.set(rk,r);colKeys.set(ck,c);
    const values=spec.values.map(v=>v.op==='rows'?1:v.op==='count'?(present(row[v.field])?1:0):number(row[v.field]));
    const keys=[rk];
    if(subtotals)for(let n=1;n<depth;n++)keys.push(JSON.stringify(r.slice(0,n)));
    if(totals&&depth)keys.push('[]');
    for(const key of keys){
      if(!cube.has(key))cube.set(key,new Map());
      const cells=cube.get(key);
      for(const col of totals&&c.length?[ck,'[]']:[ck]){
        if(!cells.has(col))cells.set(col,values.map(newBucket));
        const buckets=cells.get(col);
        values.forEach((v,i)=>{if(v!==null)add(buckets[i],v);});
      }
    }
  }
  const rows=[...rowKeys.values()].sort(compareParts),columns=[...colKeys.values()].sort(compareParts);
  const valueAt=(r,c,i)=>{
    const b=cube.get(JSON.stringify(r))?.get(JSON.stringify(c))?.[i];
    const op=spec.values[i].op;
    return result(b,op==='rows'||op==='count'?'sum':op);
  };
  return {rows,columns,valueAt,matched,units};
}
function outline(rows,subtotals,totals){
  const out=[];
  rows.forEach((parts,i)=>{
    out.push({parts,kind:'detail'});
    if(subtotals){
      const next=rows[i+1];
      for(let n=parts.length-1;n>0;n--){
        const prefix=parts.slice(0,n);
        if(!next||prefix.some((v,k)=>v!==next[k]))out.push({parts:prefix,kind:'subtotal'});
      }
    }
  });
  if(totals&&rows.length&&rows[0].length)out.push({parts:[],kind:'total'});
  return out;
}
function renderPivot(){
  clearOutput();
  const spec=layout, totals=byId('grandTotals').checked,subs=byId('subTotals').checked;
  byId('title').textContent='透视图';byId('tableTitle').textContent='数据透视表';
  if(!headers.length||!(spec.values.length||spec.columns.length||spec.rows.length)){
    byId('msg').textContent=headers.length?'将需要汇总的字段添加到“值”，再按需要添加行、列和筛选字段。':'请导入表格并选择表头行。';return;
  }
  const data=computeCube(records,spec,subs,totals);
  byId('meta').textContent='原表 '+records.length+' 行 · 筛选后 '+data.matched+' 行';
  if(data.units.size>1){
    byId('stats').textContent='当前数量包含 '+[...data.units].join('、')+'，跨单位合计没有统一量纲。按单位筛选可查看各自合计。';
  }
  if(!data.matched){byId('msg').textContent='当前筛选条件下没有记录。';return;}
  if(!spec.values.length){
    // List dimension members while the user is still building the report.
    const rowNames=spec.rows.map(fieldTitle);
    const columnNames=spec.columns.length?data.columns.map(c=>c.join(' / ')):[];
    const body=data.rows.map(r=>[...r,...columnNames.map(()=>null)]);
    showTable([...rowNames,...columnNames],body);
    byId('csv').disabled=false;
    byId('msg').textContent='添加值字段可汇总指标并生成透视图。';
    return;
  }
  const columns=data.columns.slice();
  if(totals&&spec.columns.length)columns.push([]);
  const rowHead=spec.rows.length?spec.rows.map(fieldTitle):['行'];
  const values=spec.values;
  const captions=columns.flatMap(c=>values.map(v=>[...(c.length?c:spec.columns.length?['总计']:[]),metricTitle(v)].join(' / ')));
  const lines=outline(data.rows,subs,totals);
  const body=lines.map(({parts,kind})=>{
    const labels=parts.length?parts.slice():[kind==='total'?'总计':'全部'];
    if(kind==='subtotal')labels[labels.length-1]+=' 小计';
    while(labels.length<rowHead.length)labels.push('');
    return [...labels,...columns.flatMap(c=>values.map((_,i)=>data.valueAt(parts,c,i)))];
  });
  showTable([...rowHead,...captions],body,(tr,i)=>{
    const line=lines[i];tr.className='pivot-'+line.kind;
    for(let n=rowHead.length;n<tr.cells.length;n++){
      const cell=tr.cells[n],k=n-rowHead.length;
      if(body[i][n]===null)continue;
      const open=button(cell.textContent,'查看原表记录：'+captions[k],()=>showDetails(spec,line.parts,columns[Math.floor(k/values.length)],values[k%values.length]));
      open.className='cell-detail';cell.replaceChildren(open);
    }
  });
  const table=byId('table');
  if(spec.columns.length){
    const thead=table.tHead, last=thead.rows[0];
    for(let i=rowHead.length;i<last.cells.length;i++)last.cells[i].textContent=metricTitle(values[(i-rowHead.length)%values.length]);
    spec.columns.forEach((field,level)=>{
      const tr=thead.insertRow(level),name=el('th',fieldTitle(field));name.colSpan=rowHead.length;tr.append(name);
      let previous=null,th=null;
      for(const c of columns){
        const prefix=JSON.stringify(c.slice(0,level+1));
        if(th&&prefix===previous){th.colSpan+=values.length;continue;}
        previous=prefix;th=el('th',c.length?c[level]:level===0?'总计':'');th.colSpan=values.length;tr.append(th);
      }
    });
  }
  byId('csv').disabled=false;
  const datasets=[];
  for(const c of data.columns){
    values.forEach((v,i)=>{
      if(v.axis==='off')return;
      const color=COLORS[datasets.length%COLORS.length],right=v.axis==='right';
      datasets.push({type:v.type,yAxisID:right?'yRight':'y',order:v.type==='line'?0:1,
        label:[...c,metricTitle(v),right?'右轴':'左轴'].join(' / '),data:data.rows.map(r=>data.valueAt(r,c,i)),
        borderColor:color,backgroundColor:color+'af',borderWidth:2,borderDash:right&&v.type==='line'?[5,3]:[],spanGaps:false});
    });
  }
  if(!datasets.length){byId('msg').textContent='指标均设为“仅表格”。选择左轴或右轴可显示透视图。';return;}
  const scales={x:{title:{display:!!spec.rows.length,text:rowHead.join(' / ')}}};
  for(const axis of ['left','right']){
    const metrics=values.filter(v=>v.axis===axis);
    if(metrics.length)scales[axis==='left'?'y':'yRight']={type:'linear',position:axis,beginAtZero:metrics.some(v=>v.type==='bar'),
      title:{display:true,text:metrics.map(fieldTitle).join(' / ')},grid:{drawOnChartArea:axis==='left'}};
  }
  chart=new Chart(byId('plot'),{type:'bar',data:{labels:data.rows.map(r=>r.join(' / ')||'全部'),datasets},
    options:{responsive:true,maintainAspectRatio:false,animation:false,scales,plugins:{legend:{position:'bottom'}}}});
  byId('png').disabled=false;
}
function setMode(usePivot){
  pivotMode=usePivot;
  byId('pivotPanel').hidden=!usePivot;
  document.querySelectorAll('.quickConfig').forEach(n=>n.hidden=usePivot);
  byId('workMode').value=usePivot?'pivot':'quick';
  byId('studio').classList.toggle('pivot-layout',usePivot);
  if(headers.length)render();
}

function closeDetails(){
  const dlg=byId('detailDialog');
  if(dlg.open)dlg.close();
  byId('detailTable').replaceChildren();
  byId('detailCsv').onclick=null;
}
function showDetails(spec,rowParts,colParts,metric){
  const rows=[], keyMatch=(r,fields,parts)=>parts.every((v,i)=>filterValue(r,fields[i].field)===v);
  let participating=0;
  records.forEach((r,i)=>{
    if(!spec.filters.every(f=>f.keep===null||f.keep.has(filterValue(r,f.field))))return;
    if(!keyMatch(r,spec.rows,rowParts)||!keyMatch(r,spec.columns,colParts))return;
    const value=r[metric.field];
    if(metric.op==='rows'||(metric.op==='count'?present(value):number(value)!==null))participating++;
    rows.push([sourceRows[i],...headers.map((_,j)=>present(r[j])?(r[j] instanceof Date?label(r[j]):r[j]):null)]);
  });
  const cols=['原表行号',...headers],table=byId('detailTable');table.replaceChildren();
  const head=table.createTHead().insertRow();cols.forEach(h=>head.append(el('th',h)));
  const body=table.createTBody();
  rows.slice(0,100).forEach(r=>{
    const tr=body.insertRow();r.forEach(v=>tr.append(el('td',v===null?'—':v)));
  });
  byId('detailTitle').textContent=metricTitle(metric)+' · 原表记录';
  byId('detailMeta').textContent=[...rowParts,...colParts,'匹配 '+rows.length+' 条','参与汇总 '+participating+' 条'].join(' / ');
  byId('detailCount').textContent=rows.length>100?'预览前 100 条，导出包含全部 '+rows.length+' 条。':'共 '+rows.length+' 条';
  byId('detailCsv').onclick=()=>saveCsv([cols,...rows],'透视单元格原表记录.csv');
  byId('detailClose').onclick=closeDetails;
  byId('detailDialog').showModal();
}
