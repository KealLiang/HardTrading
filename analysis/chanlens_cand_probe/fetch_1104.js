const HDR={'Referer':'https://quote.eastmoney.com/','User-Agent':'Mozilla/5.0 (Linux; Android 14; 23127PN0CC) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36'};
function secid(c){return /^(6|9|5|11|68)/.test(c)?'1.'+c:'0.'+c;}
(async()=>{
  const u='https://push2his.eastmoney.com/api/qt/stock/kline/get?secid='+secid('301511')+
    '&klt=30&fqt=1&lmt=800&end=20500101&fields1=f1,f2,f3,f4,f5,f6'+
    '&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&ut=fa5fd1943c7b386f172d6893dbfba10b';
  const r=await fetch(u,{headers:HDR}); const j=await r.json();
  const ks=j.data.klines.map(l=>{const p=l.split(',');return {t:p[0],o:+p[1],c:+p[2],h:+p[3],l:+p[4]};});
  require('fs').writeFileSync('301511_30m_1104.json',JSON.stringify(ks));
  console.log('根数',ks.length,'末根',ks[ks.length-1].t,ks[ks.length-1].c,'| 最低附近',Math.min(...ks.slice(-20).map(k=>k.l)));
})();
