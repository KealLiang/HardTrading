'use strict';
const fs=require('fs');
global.self=global;
const C=require('D:/Trading/plugins/chanlens/core/chan.js');
const ks=JSON.parse(fs.readFileSync('301511_30m_em.json','utf8')).map(k=>({o:k.o,h:k.h,l:k.l,c:k.c}));
const D=C.DEFAULTS;
function list(tag, over){
  const p=Object.assign({},D,over||{});
  const res=C.analyze(ks,p);
  const last=ks.length-1;
  const pts=(res.points||[]).filter(p2=>p2._k!=null&&last-p2._k<=80)
    .map(p2=>'k'+p2._k+' '+p2.level+(p2.type>0?'买':'卖')+' 距末'+(last-p2._k));
  console.log(tag+'：'+(pts.length?pts.join(' | '):'（一个点都没有）'));
}
list('默认参数                ', {});
list('买卖点基于线段=开        ', {pointsOnSegs:true});
list('顶底最小间隔=2           ', {minFxGap:2});
list('显示买点=关              ', {showBuy:false});
list('买卖点基于线段=开 + 间隔2 ', {pointsOnSegs:true,minFxGap:2});
console.log('');
console.log('末 3 根时间：'+ks.slice(-3).map(k=>k.t).join(' / '));
