/* verify_div2.js —— 只比 lag=1 的信号（bt_hold 的实际口径），并解释剩余差异 */
'use strict';
const fs = require('fs');
const D = JSON.parse(fs.readFileSync('out/bt_div_stock.json', 'utf8'));
const P = JSON.parse(fs.readFileSync('tmp/pack_daily_stock.json', 'utf8'));

const codes = [...new Set(D.rows.map(z => z.code))];
for (const code of codes) {
  const pk = P.packs.find(p => p.code === code);
  if (!pk) continue;

  const engAll = pk.buy.filter(b => b.level === 1 && b.type === 1);
  const engLag1 = engAll.filter(b => b.discT - b.readyK === 1);
  const mineAll = D.rows.filter(z => z.code === code && z.dir < 0 &&
    z.ratio.macdSame != null && z.ratio.macdSame < 0.85);
  /* 复现里 lag 恒为 1（脚本已过滤），再用 readyK 匹配 */
  const mine = new Set(mineAll.map(z => z.readyK));
  const eng = new Set(engLag1.map(b => b.readyK));

  const onlyE = [...eng].filter(k => !mine.has(k));
  const onlyM = [...mine].filter(k => !eng.has(k));
  console.log(code.padEnd(8) +
    ' 引擎L1 全部 ' + String(engAll.size || engAll.length).padStart(4) +
    ' 其中lag=1 ' + String(engLag1.length).padStart(4) +
    ' | 复现 ' + String(mine.size).padStart(4) +
    ' | 交集 ' + String([...eng].filter(k => mine.has(k)).length).padStart(4) +
    ' | 仅引擎 ' + String(onlyE.length).padStart(2) + ' 仅复现 ' + String(onlyM.length).padStart(2));

  /* 仅引擎的样本，看它们的 lag 是不是都 ≠1 */
  const lagOf = k => { const b = engAll.find(x => x.readyK === k); return b ? b.discT - b.readyK : null; };
  if (onlyE.length) {
    const info = onlyE.slice(0, 6).map(k => k + '(lag=' + lagOf(k) + ')');
    console.log('   仅引擎: ' + info.join(' '));
  }
  if (onlyM.length) console.log('   仅复现: ' + onlyM.slice(0, 6).join(' '));
}
