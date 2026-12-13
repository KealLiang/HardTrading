/* 默认口径（zsSource=bi, pointsOnSegs=false）下，新定位必须与旧定位给出**完全相同**的三买点 */
const fs=require('fs'),path=require('path');
const Chan=require('D:/Trading/plugins/chanlens/core/chan.js');
function readCSV(f){
  const rows=fs.readFileSync(f,'utf8').replace(/^\uFEFF/,'').trim().split(/\r?\n/);const out=[];
  for(let i=1;i<rows.length;i++){const a=rows[i].split(',');
    const k={t:a[0],o:+a[1],c:+a[2],h:+a[3],l:+a[4]};if(isFinite(k.c)&&k.c>0)out.push(k);}
  return out;
}
function oldTri(r){
  const out=[];
  r.zhongshus.forEach(zs=>{
    const pp=r.parts[zs.endPart+1];
    if(!pp) return;
    if(pp.dir<0 && pp.low>zs.ZG) out.push(pp.endK);
    else if(pp.dir>0 && pp.high<zs.ZD) out.push(pp.endK);
  });
  return out.sort((a,b)=>a-b);
}
[['日线','D:/Trading/data/etfs',800],['30m','D:/Trading/data/etfs_bt_30m_adj',800]].forEach(([nm,dir,len])=>{
  const files=fs.readdirSync(dir).filter(f=>f.endsWith('.csv'));
  let n=0,diff=0,checked=0;
  files.forEach(f=>{
    const ks=readCSV(path.join(dir,f)).slice(-len);
    if(ks.length<100) return;
    const r=Chan.analyze(ks,{});
    const a=oldTri(r);
    const b=r.points.filter(p=>p.level===3).map(p=>p._k).sort((x,y)=>x-y);
    checked++; n+=b.length;
    if(JSON.stringify(a)!==JSON.stringify(b)){ diff++; if(diff<3) console.log('  差异',f,a.length,b.length); }
  });
  console.log(`${nm}: ${checked} 只 · 三买 ${n} 个 · 与旧定位不一致的标的 ${diff} 个`);
});
