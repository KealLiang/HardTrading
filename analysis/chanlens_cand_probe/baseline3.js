/* 三买/三卖基线：四种 (zsSource × pointsOnSegs) 组合下，信号数与「标记位在中枢之前」的错位数 */
const fs=require('fs'),path=require('path');
const Chan=require('D:/Trading/plugins/chanlens/core/chan.js');
function readCSV(f){
  const rows=fs.readFileSync(f,'utf8').replace(/^\uFEFF/,'').trim().split(/\r?\n/);const out=[];
  for(let i=1;i<rows.length;i++){const a=rows[i].split(',');
    const k={t:a[0],o:+a[1],c:+a[2],h:+a[3],l:+a[4]};if(isFinite(k.c)&&k.c>0)out.push(k);}
  return out;
}
const files=fs.readdirSync('D:/Trading/data/etfs').filter(f=>f.endsWith('.csv'));
const data=files.map(f=>readCSV(path.join('D:/Trading/data/etfs',f)).slice(-800)).filter(k=>k.length>=100);
[['bi',false],['bi',true],['seg',false],['seg',true]].forEach(([zs,ps])=>{
  let n=0,bad=0;
  data.forEach(ks=>{
    const r=Chan.analyze(ks,{zsSource:zs,pointsOnSegs:ps});
    r.points.filter(p=>p.level===3).forEach(p=>{
      n++; const z=r.zhongshus[p.extra&&p.extra.zs];
      if(z && p._k<=z.endK) bad++;
    });
  });
  console.log(`zsSource=${zs.padEnd(3)} pointsOnSegs=${String(ps).padEnd(5)}  三买/三卖=${String(n).padStart(5)}  错位=${String(bad).padStart(5)}`);
});
