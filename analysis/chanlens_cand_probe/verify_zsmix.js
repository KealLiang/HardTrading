/* 验证：zsSource=seg + pointsOnSegs=false（默认买卖点口径）时，
   三买的 parts[zs.endPart+1] 是否错位（用线段中枢的 endPart 去索引笔数组） */
const fs=require('fs'),path=require('path');
const P='D:/Trading/plugins/chanlens/core/';
const Chan=require(P+'chan.js');
function readCSV(f){
  const rows=fs.readFileSync(f,'utf8').replace(/^\uFEFF/,'').trim().split(/\r?\n/);const out=[];
  for(let i=1;i<rows.length;i++){const a=rows[i].split(',');
    const k={t:a[0],o:+a[1],c:+a[2],h:+a[3],l:+a[4]};if(isFinite(k.c)&&k.c>0)out.push(k);}
  return out;
}
const DIR='D:/Trading/data/etfs';
const files=fs.readdirSync(DIR).filter(f=>f.endsWith('.csv'));
let segPts=0, bad=0, before=0, same=0;
const samples=[];
files.forEach(f=>{
  const ks=readCSV(path.join(DIR,f)).slice(-800);
  if(ks.length<100) return;
  const r=Chan.analyze(ks,{zsSource:'seg',pointsOnSegs:false});
  const bis=r.bis, zss=r.zhongshus;
  r.points.filter(p=>p.level===3).forEach(p=>{
    segPts++;
    // 找这个三买对应的中枢：extra.zs
    const zs=zss[p.extra&&p.extra.zs];
    if(!zs) return;
    // 正确应该：pp 是中枢之后紧邻的那一笔；pp.endK > zs.endK
    if(p._k <= zs.endK) { before++; if(samples.length<5) samples.push({f,t:p._k,zsEndK:zs.endK,dir:p.type}); }
    else same++;
  });
});
console.log('seg 中枢 + 笔买卖点：三买/三卖共', segPts, '个');
console.log('其中标记位在中枢结束之前（索引错位的铁证）：', before, before?('('+(100*before/segPts).toFixed(1)+'%)'):'');
console.log('正常在中枢之后：', same);
samples.forEach(s=>console.log('  例', s.f, '点K='+s.t, '中枢endK='+s.zsEndK, 'dir='+s.dir));
