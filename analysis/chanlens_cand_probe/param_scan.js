'use strict';
const fs=require('fs');
global.self=global;
const C=require('D:/Trading/plugins/chanlens/core/chan.js');
const ks=JSON.parse(fs.readFileSync('301511_30m_em.json','utf8')).map(k=>({o:k.o,h:k.h,l:k.l,c:k.c}));
const D=C.DEFAULTS;
function has1b(params){
  const res=C.analyze(ks,params);
  const pts=(res.points||[]).filter(p=>p._k!=null&&p.level===1&&p.type>0);
  const last=ks.length-1;
  return pts.filter(p=>last-p._k<=30).map(p=>'k'+p._k+'(距末'+(last-p._k)+')');
}
console.log('默认参数：', has1b(Object.assign({},D)).join(', ')||'无一买');
console.log('');
console.log('单参数改动后一买是否还在：');
const trials=[
  ['zsSource','seg'],
  ['pointsOnSegs',true],
  ['divMode','seg'],
  ['segAlgo','strict'],
  ['divFallbackAmplitude',false],
  ['divMinForceRatio',1.0],
  ['merge',false],
  ['featureMerge',false],
  ['biRequireBreak',false],
  ['minFxGap',2],
  ['fxConfirmBars',2],
  ['showBuy',false]
];
trials.forEach(([k,v])=>{
  const p=Object.assign({},D); p[k]=v;
  const r=has1b(p);
  console.log('  '+k+'='+JSON.stringify(v)+' → '+(r.length?r.join(', '):'❌ 一买消失'));
});
