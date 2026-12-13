'use strict';
const fs=require('fs'),path=require('path');
global.self=global;
const Chan=require('D:/Trading/plugins/chanlens/core/chan.js');
const Scan=(()=>{require('D:/Trading/plugins/chanlens/core/scanner.js');return global.CLScanner;})();
function num(v){const x=parseFloat(v);return isFinite(x)?x:NaN;}
function load(file,cols){const t=fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'');const ls=t.split(/\r?\n/).filter(l=>l.trim());
 const h=ls[0].split(',').map(s=>s.trim());const ix={};for(const k in cols){let i=h.indexOf(cols[k]);if(i<0&&k==='ts')i=0;ix[k]=i;}
 const out=[];for(let i=1;i<ls.length;i++){const c=ls[i].split(',');const o=num(c[ix.o]),hi=num(c[ix.h]),lo=num(c[ix.l]),cl=num(c[ix.c]);
 if(![o,hi,lo,cl].every(isFinite)||cl<=0)continue;out.push({ts:String(c[ix.ts]).trim(),o,h:hi,l:lo,c:cl});}return out;}
const TF=process.argv[2]||'30';
const D=TF==='30'?'D:/Trading/data/etfs_bt_30m_adj':'D:/Trading/data/etfs';
const C=TF==='30'?{ts:'时间',o:'开盘',h:'最高',l:'最低',c:'收盘'}:{ts:'日期',o:'开盘',h:'最高',l:'最低',c:'收盘'};
const res={sig:[],cand:[],none:[]};
for(const f of fs.readdirSync(D).filter(x=>/^\d{6}\.csv$/.test(x)).sort()){
  const rows=load(path.join(D,f),C);const ks=rows.slice(-800).map(r=>({o:r.o,h:r.h,l:r.l,c:r.c}));
  if(ks.length<120)continue;const r=Chan.analyze(ks,{});const s=Scan.pickSignal(ks,r,{maxLag:10});
  const code=f.slice(0,6);
  if(s){res.sig.push(code+':'+(s.note||s.type));continue;}
  const cd=Scan.candidates(ks,r,{});
  if(cd.length)res.cand.push(code+':L'+cd[0].level+(cd[0].type>0?'买':'卖')+' 作废'+cd[0].invalid.toFixed(3)+' 挂'+cd[0].refs.map(v=>v.toFixed(3)).join('/'));
  else res.none.push(code);
}
console.log('最新一根（'+TF+'）：信号 '+res.sig.length+' 只 / 回抽中 '+res.cand.length+' 只 / 等信号 '+res.none.length+' 只');
res.cand.forEach(x=>console.log('  🌟 '+x));
console.log('  信号可见: '+res.sig.join(', '));
