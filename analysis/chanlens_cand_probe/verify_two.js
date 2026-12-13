'use strict';
const fs=require('fs');
global.self=global;
const Chan=require('D:/Trading/plugins/chanlens/core/chan.js');
const Scan=(()=>{require('D:/Trading/plugins/chanlens/core/scanner.js');return global.CLScanner;})();
const Ind=require('D:/Trading/plugins/chanlens/core/indicators.js');
function run(tag, ks){
  const res=Chan.analyze(ks,{});
  const atr=Ind.atr(ks,20);
  const sig=Scan.pickSignal(ks,res,{maxLag:10});
  console.log('=== '+tag+'  根数 '+ks.length+' 末收 '+(+ks[ks.length-1].c)+'  ATR20 '+(atr?atr.toFixed(4):'-'));
  if(!sig){console.log('  pickSignal: null');return;}
  const last=ks.length-1;
  const r=sig.refs||{};
  console.log('  信号 L'+sig.level+(sig.type>0?'买':'卖')+' '+(sig.note||'')+' markK='+sig.markK+' 滞后'+(last-sig.markK)+' 信号价 '+(+(ks[sig.markK].c)).toFixed(2));
  console.log('  stopBuy '+r.stopBuy+'  stopSell '+r.stopSell+'  lastClose '+r.lastClose);
  const stop=r.stopBuy;
  console.log('  失效位 '+stop+'  条件单 '+(stop!=null&&atr? (Math.round((stop-0.5*atr)*100)/100):'-')+
              '  （差 '+(stop!=null&&atr?(stop-0.5*atr):0).toFixed(2)+'）');
  console.log('  该级别 一买低点参照：', (res.points||[]).filter(p=>p.type>0&&p.level===1).map(p=>'k'+p._k+'/'+(p.price!=null?p.price:p.p)).slice(-3).join(' , '));
}
const em=JSON.parse(fs.readFileSync('301511_30m_em.json','utf8')).map(k=>({o:k.o,h:k.h,l:k.l,c:k.c}));
run('11-03 15:00 截断（图1 建卡时刻）', em);
if(fs.existsSync('301511_30m_1104.json')){
  const em2=JSON.parse(fs.readFileSync('301511_30m_1104.json','utf8')).map(k=>({o:k.o,h:k.h,l:k.l,c:k.c}));
  run('11-04 15:00（图2 建卡时刻）', em2);
}
