'use strict';
/* 把 tdx MCP 返回的文本（JSON + 尾部元数据）转成 CSV */
const fs = require('fs');
const src = process.argv[2];
const dst = process.argv[3];
const txt = fs.readFileSync(src, 'utf8');
const start = txt.indexOf('{');
if (start < 0) throw new Error('no json');
let depth = 0, end = -1, inStr = false, esc = false;
for (let i = start; i < txt.length; i++) {
  const c = txt[i];
  if (inStr) {
    if (esc) esc = false;
    else if (c === '\\') esc = true;
    else if (c === '"') inStr = false;
    continue;
  }
  if (c === '"') { inStr = true; continue; }
  if (c === '{') depth++;
  else if (c === '}') { depth--; if (depth === 0) { end = i; break; } }
}
const o = JSON.parse(txt.slice(start, end + 1));
const rows = o.Rows || [];
const pad = n => String(n).padStart(2, '0');
const lines = rows.map(r => {
  const d = String(r.Data), sec = +r.Second;
  const hh = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60);
  const dt = d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8) + ' ' + pad(hh) + ':' + pad(mm) + ':00';
  return [dt, +r.Open, +r.High, +r.Low, +r.Close, +r.Volume].join(',');
});
fs.writeFileSync(dst, 'datetime,open,high,low,close,volume\n' + lines.join('\n') + '\n', 'utf8');
console.log('rows=' + rows.length);
console.log('first=' + lines[0]);
console.log('last=' + lines[lines.length - 1]);
