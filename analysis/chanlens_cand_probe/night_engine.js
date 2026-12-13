'use strict';
const fs=require('fs');
global.self=global;
const Chan=require('D:/Trading/plugins/chanlens/core/chan.js');
const Scan=(()=>{require('D:/Trading/plugins/chanlens/core/scanner.js');return global.CLScanner;})();
function run(tag, ks, maxLag){
  const res=Chan.analyze(ks,{});
  const pts=(res.points||[]).filter(p=>p._k!=null);
  const last=ks.length-1;
  const sig=Scan.pickSignal(ks,res,{maxLag:maxLag||10});
  const recent=pts.filter(p=>last-p._k<=25);
  console.log('--- '+tag+'  根数 '+ks.length+' 末根 '+ks[last].t+' ---');
  recent.forEach(p=>console.log('    L'+p.level+(p.type>0?'买':'卖')+' @k'+p._k+' '+(ks[p._k]?ks[p._k].t:'?')+' 距末 '+(last-p._k)+' 根'));
  console.log('    pickSignal(10): '+(sig?sig.level+(sig.type>0?'买':'卖')+' markK='+sig.markK+' 滞后 '+(last-sig.markK):'null'));
  const s40=Scan.pickSignal(ks,res,{maxLag:40});
  console.log('    pickSignal(40): '+(s40?s40.level+(s40.type>0?'买':'卖')+' 滞后 '+(last-s40.markK):'null'));
  const cd=Scan.candidates(ks,res,{});
  console.log('    candidates: '+(cd.length?cd.map(c=>'L'+c.level+(c.type>0?'买':'卖')+' 作废'+c.invalid.toFixed(3)).join(' | '):'空'));
}
const em=JSON.parse(fs.readFileSync('301511_30m_em.json','utf8')).map(k=>({o:k.o,h:k.h,l:k.l,c:k.c}));
run('东财 256 根（app 真实取数）', em);
const tdx=JSON.parse(fs.readFileSync('301511_30m.json','utf8')).Rows.map(r=>({o:+r.Open,h:+r.High,l:+r.Low,c:+r.Close}));
run('通达信 700 根', tdx.slice(-700));
run('通达信仅末 256 根（对齐窗口）', tdx.slice(-256));
