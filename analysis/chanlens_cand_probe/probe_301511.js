'use strict';
const fs=require('fs');
global.self=global;
const Chan=require('D:/Trading/plugins/chanlens/core/chan.js');
const Scan=(()=>{require('D:/Trading/plugins/chanlens/core/scanner.js');return global.CLScanner;})();
const p="C:/Users/KealLiang/.workbuddy/projects/d-Coding-apps/909e178e-b060-439e-8cba-5ab5997b7b78/tool-results/mcp-tdx-connector-tdx_kline-1793716002219-1c6641.txt";
const s=fs.readFileSync("D:/Trading/analysis/chanlens_cand_probe/301511_30m.json","utf8");
const j=JSON.parse(s);
const rows=j.Rows.map(r=>({d:r.Data,t:r.Second,o:+r.Open,h:+r.High,l:+r.Low,c:+r.Close}));
console.log('bars',rows.length,'from',rows[0].d,'to',rows[rows.length-1].d,rows[rows.length-1].t);

function run(n){
  const ks=rows.slice(-n).map(r=>({o:r.o,h:r.h,l:r.l,c:r.c}));
  const res=Chan.analyze(ks,{});
  const pts=(res.points||[]).filter(p=>p._k!=null);
  const last=ks.length-1;
  const recent=pts.filter(p=>last-p._k<=40);
  console.log('\n=== 取 '+n+' 根（末根 '+last+'）===');
  recent.forEach(p=>console.log('  L'+p.level+(p.type>0?'买':'卖')+' @k'+p._k+' 价'+(p.price||p.p)+' 距末根 '+(last-p._k)+' 根 '+(p.note||'')));
  const sig=Scan.pickSignal(ks,res,{maxLag:10});
  console.log('  pickSignal(maxLag10):', sig?(sig.level+(sig.type>0?'买':'卖')+' markK='+sig.markK+' 滞后'+(last-sig.markK)):'null（无 10 根内的信号）');
  const cd=Scan.candidates(ks,res,{});
  console.log('  candidates:', cd.length?cd.map(c=>'L'+c.level+(c.type>0?'买':'卖')+' 作废'+c.invalid.toFixed(3)).join(' | '):'空');
  const sig30=Scan.pickSignal(ks,res,{maxLag:40});
  console.log('  pickSignal(maxLag40):', sig30?(sig30.level+(sig30.type>0?'买':'卖')+' 滞后'+(last-sig30.markK)):'null');
}
run(800); run(300); run(200);
