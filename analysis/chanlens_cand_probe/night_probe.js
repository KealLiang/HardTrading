'use strict';
const HDR = { 'Referer': 'https://quote.eastmoney.com/', 'User-Agent': 'Mozilla/5.0 (Linux; Android 14; 23127PN0CC) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36' };
function secid(c){ if(/^(6|9|5|11|68)/.test(c)) return '1.'+c; return '0.'+c; }
async function em(code, period, klt, limit){
  const u = 'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid='+secid(code)+
    '&klt='+klt+'&fqt=1&lmt='+limit+'&end=20500101&fields1=f1,f2,f3,f4,f5,f6'+
    '&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&ut=fa5fd1943c7b386f172d6893dbfba10b';
  const r = await fetch(u,{headers:HDR});
  const j = await r.json();
  const d = j&&j.data;
  if(!d||!d.klines) throw new Error('no data');
  const ks = d.klines.map(l=>{const p=l.split(',');return {t:p[0],o:+p[1],c:+p[2],h:+p[3],l:+p[4]};});
  return {name:d.name, ks};
}
(async()=>{
  for (const [code,per,klt] of [['301511','30m','30'],['301511','daily','101']]) {
    try{
      const {name,ks} = await em(code,per,klt,800);
      console.log('=== '+code+' '+(name||'')+' '+per+' 东财 800 根 ===');
      console.log('  根数 '+ks.length+'  首根 '+ks[0].t+'  末根 '+ks[ks.length-1].t+'  末收 '+ks[ks.length-1].c);
      console.log('  末 6 根: '+ks.slice(-6).map(k=>k.t+'@'+k.c).join(' | '));
      const fs=require('fs');
      fs.writeFileSync('301511_'+per+'_em.json', JSON.stringify(ks));
    }catch(e){ console.log('=== '+code+' '+per+' 东财失败: '+e.message); }
  }
})();
