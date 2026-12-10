/**
 * 静态自检：语法 + 资源引用 + 关键契约
 * 用法： node tools/check_web.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const ASSETS = path.join(ROOT, 'app', 'src', 'main', 'assets');
const SRC = 'D:/Trading/plugins/chanlens';

let bad = 0;
const fail = (m) => { bad++; console.log('  [FAIL] ' + m); };
const ok = (m) => console.log('  [ok]   ' + m);

console.log('== 1. assets 是否已同步 ==');
[
  'core/indicators.js', 'core/chan.js', 'core/market.js',
  'chart/renderer.js', 'ui/panel.js', 'ui/panel.css',
  'app/app.js', 'app/app.css', 'app/mantra-content.js', 'content/datasource.js'
].forEach(f => {
  const a = path.join(ASSETS, f);
  const s = path.join(SRC, f);
  if (!fs.existsSync(a)) return fail('assets 缺失 ' + f);
  if (!fs.existsSync(s)) return fail('源文件缺失 ' + f);
  if (fs.readFileSync(a).equals(fs.readFileSync(s))) ok(f + ' 与插件一致');
  else fail(f + ' 与插件不一致，请重跑 sync_web.py');
});

console.log('== 2. 移动端脚本语法 ==');
['mobile/bridge.js', 'mobile/patch.js', 'mobile/mark.js',
  'mobile/names.js', 'mobile/ui.js', 'mobile/touch.js'].forEach(f => {
  const p = path.join(ASSETS, f);
  if (!fs.existsSync(p)) return fail('缺失 ' + f);
  try {
    new vm.Script(fs.readFileSync(p, 'utf8'), { filename: f });
    ok(f);
  } catch (e) { fail(f + ' -> ' + e.message); }
});

console.log('== 3. index.html 引用完整性 ==');
const html = fs.readFileSync(path.join(ASSETS, 'index.html'), 'utf8');
const refs = [
  ...[...html.matchAll(/src="([^"]+)"/g)].map(m => m[1]),
  ...[...html.matchAll(/href="([^"]+\.css)"/g)].map(m => m[1])
];
refs.forEach(r => {
  if (fs.existsSync(path.join(ASSETS, r))) ok(r);
  else fail('引用不存在: ' + r);
});

console.log('== 4. 加载顺序契约 ==');
const order = refs.filter(r => r.endsWith('.js')).map(r => refs.indexOf(r));
const at = (name) => refs.findIndex(r => r === name);
const must = [
  ['mobile/bridge.js', 'core/chan.js'],
  ['mobile/bridge.js', 'app/app.js'],
  ['chart/renderer.js', 'mobile/patch.js'],
  ['ui/panel.js', 'mobile/patch.js'],
  ['mobile/patch.js', 'app/app.js'],
  ['app/app.js', 'mobile/ui.js'],
  // 标记线：patch.js 先包 draw（算高度），mark.js 再包一层（补画标记），
  // 顺序反了的话标记会被原图覆盖掉，或者高度算错。
  ['chart/renderer.js', 'mobile/mark.js'],
  ['mobile/patch.js', 'mobile/mark.js'],
  ['mobile/mark.js', 'app/app.js'],
  // 补名要读 ChanLensApp.watchlist()，必须晚于 app.js
  ['app/app.js', 'mobile/names.js'],
  // 全屏/悬浮按钮：要包一层 mark.js 的三个入口同步按钮状态，且要等面板 DOM 就绪
  ['mobile/ui.js', 'mobile/fullscreen.js'],
  ['mobile/mark.js', 'mobile/fullscreen.js'],
  ['app/app.js', 'mobile/fullscreen.js'],
  // 长按→右键是给 app.js 已绑好的 contextmenu 补事件，必须晚于 app.js
  ['app/app.js', 'mobile/cats.js'],
  ['mobile/ui.js', 'mobile/cats.js']
];
must.forEach(([a, b]) => {
  if (at(a) >= 0 && at(b) >= 0 && at(a) < at(b)) ok(a + ' 早于 ' + b);
  else fail(a + ' 必须早于 ' + b);
});

console.log('== 5. 桥接契约：JS 调用的每个原生方法都要存在 ==');
const kt = fs.readFileSync(
  path.join(ROOT, 'app', 'src', 'main', 'java', 'com', 'keal', 'chanlens', 'JsBridge.kt'), 'utf8');
const allMobile = ['bridge.js', 'patch.js', 'mark.js', 'names.js', 'ui.js', 'touch.js',
  'fullscreen.js', 'cats.js']
  .map(f => fs.readFileSync(path.join(ASSETS, 'mobile', f), 'utf8')).join('\n');
const called = new Set();
[...allMobile.matchAll(/CLAndroid\.(\w+)/g)].forEach(m => called.add(m[1]));
[...allMobile.matchAll(/'(\w+)'\s*,\s*JSON\.stringify/g)].forEach(m => called.add(m[1]));
called.forEach(fn => {
  if (new RegExp('fun\\s+' + fn + '\\s*\\(').test(kt)) ok('CLAndroid.' + fn + '()');
  else fail('Kotlin 未实现 CLAndroid.' + fn + '()');
});

console.log('== 5.5 插件源码要用的 DOM id，index.html 里必须都有 ==');
/* app.js 是 sync_web.py 同步过来的插件代码，它按 id 取元素；
   而 index.html 是安卓端手写的骨架、不在同步范围内。
   插件加了新元素（比如自选股分类的 catBtn / catModal / ctxMenu）而骨架没跟上时：
   轻则功能在手机上没入口，重则整段初始化直接抛错。
   这条检查就是为了让这种漂移在打包前就红掉，而不是装到手机上才发现。 */
const htmlIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map(m => m[1]));
/* 动作按钮（自选区 / 右上角 / 参数面板「操作」区）由 CLPanel 的两张动作表动态
   渲染，不在 index.html 里静态存在 —— 从表里把这些 id 读出来加进白名单。
   之前 index.html 里写死一串 span、手机端 ui.js 里另有一份 id 清单，
   漏一处就静默失效（v1.9.3 的「切换」按钮就是这么丢的），现在这两份都不存在了。
   1.9.5 起动作表按「两块快捷区」拆开：WATCH_ACTIONS（自选/针对股票）与
   CHART_ACTIONS（右上角/针对图表），参数「操作」区把两块并列展示。 */
const panelSrc = fs.readFileSync(path.join(ASSETS, 'ui', 'panel.js'), 'utf8');
const actBlock = ['WATCH_ACTIONS', 'CHART_ACTIONS'].map(name => {
  const m = panelSrc.match(new RegExp('var ' + name + ' = \\[([\\s\\S]*?)\\n  \\];'));
  return m ? m[1] : '';
}).join('\n');
const keyRe = /key:\s*'([^']+)'/g;
const idRe = /id:\s*'([^']+)'/g;
const actionKeys = [...actBlock.matchAll(keyRe)].map(m => m[1]);
const dynIds = new Set();
[...actBlock.matchAll(idRe)].forEach(m => dynIds.add(m[1]));
actionKeys.forEach(k => { dynIds.add('act_' + k); dynIds.add('pact_' + k); });
if (actionKeys.length >= 10)
  ok('动作表解析到 ' + actionKeys.length + ' 个动作（自选组 + 右上角组，参数区并列展示）');
else fail('动作表没解析出来或项数异常，动态按钮 id 白名单会失效: ' + actionKeys.length);

/* 信号徽标的滞后交易日换算表（app.js BARS_PER_DAY）必须覆盖全部周期 id——
   漏了哪个周期，那个周期的徽标就静默退化成不带数字（v1.9.7 及之前 60m 如此）。 */
const appSrc = fs.readFileSync(path.join(ASSETS, 'app', 'app.js'), 'utf8');
const periodsBlock = (panelSrc.match(/var PERIODS = \[([\s\S]*?)\n  \];/) || [])[1] || '';
const periodIds = [...periodsBlock.matchAll(/id:\s*'([^']+)'/g)].map(m => m[1]);
const bpdBlock = (appSrc.match(/var BARS_PER_DAY = \{([\s\S]*?)\};/) || [])[1] || '';
const bpdKeys = new Set([...bpdBlock.matchAll(/['"]?([a-z0-9]+)['"]?\s*:/g)].map(m => m[1]));
const missing = periodIds.filter(id => !bpdKeys.has(id));
if (periodIds.length && !missing.length)
  ok('BARS_PER_DAY 换算表覆盖全部 ' + periodIds.length + ' 个周期（' + periodIds.join('/') + '）');
else fail('BARS_PER_DAY 缺周期换算，徽标会不带数字: 缺 ' + missing.join('/') +
          '（表里有 ' + [...bpdKeys].join('/') + '）');

/* 1.9.9 缓存策略：非交易时段长 TTL + 「重算」强制清全部缓存。
   任何一环缺失，重算就名不副实（v1.9.9 前 background 缓存从来没被清过）。 */
const mktSrc = fs.readFileSync(path.join(ASSETS, 'core', 'market.js'), 'utf8');
const datasrc = fs.readFileSync(path.join(ASSETS, 'content', 'datasource.js'), 'utf8');
/* background/ 不进 APK（安卓壳没有扩展 background），从插件源读 */
const swSrc = fs.readFileSync(path.join(SRC, 'background', 'service_worker.js'), 'utf8');
for (const fn of ['marketOpen', 'marketNextOpen', 'cacheTTLFor'])
  (mktSrc.includes(fn) ? ok : fail)('market.js 导出交易时段函数 ' + fn);
const ttlWritten = /ttl:\s*ttlForNow\(\)/.test(datasrc) || /ttl:\s*ttlForNow\(\)/.test(mktSrc);
if (/var LOCAL_TTL/.test(datasrc) && /hit\.ttl/.test(datasrc) && ttlWritten)
  ok('datasource 缓存 TTL 写入时定死在条目上（hit.ttl，非交易时段活到下次开盘）');
else fail('datasource 动态 TTL 没接上（应写 hit.ttl = ttlForNow()）');
if (/CL_CLEAR_CACHE/.test(datasrc) && /CL_CLEAR_CACHE/.test(swSrc))
  ok('「清缓存」消息贯通：datasource 发 CL_CLEAR_CACHE → service_worker 清请求缓存');
else fail('CL_CLEAR_CACHE 链路断了（datasource 或 service_worker 缺处理）');
if (/function forceRecalc[\s\S]{0,600}clearCache\(\)/.test(appSrc) &&
    /function lightRecalc[\s\S]{0,300}rebuild\(\{ note: '已重算（请求缓存未清/.test(appSrc) &&
    /\(ev && ev\.shiftKey\) \? forceRecalc\(\) : lightRecalc\(\)/.test(appSrc))
  ok('「重算」短按=lightRecalc（防误触，不清请求缓存），长按/Shift=forceRecalc（清全部缓存）');
else fail('「重算」短按/强制路径没分家（应 lightRecalc/forceRecalc 二选一，Shift 走强制）');

/* 两块快捷区必须真的分开：自选区不能混进图表动作（1.9.4 把它们并成一张表，
   自选抽屉里凭空多出「全览/重算/重置参数…」，v1.9.5 拆回来） */
const watchBlock = (panelSrc.match(/var WATCH_ACTIONS = \[([\s\S]*?)\n  \];/) || [])[1] || '';
const chartBlock = (panelSrc.match(/var CHART_ACTIONS = \[([\s\S]*?)\n  \];/) || [])[1] || '';
const keysOf = s => [...s.matchAll(keyRe)].map(m => m[1]);
const watchKeys = keysOf(watchBlock), chartKeys = keysOf(chartBlock);
const overlap = watchKeys.filter(k => chartKeys.indexOf(k) >= 0);
if (watchKeys.length >= 5 && chartKeys.length >= 6 && !overlap.length)
  ok('两块快捷区独立：自选 ' + watchKeys.length + ' 项 / 右上角 ' + chartKeys.length +
     ' 项，无交叉');
else fail('自选组与右上角组划分不对: 自选=' + watchKeys.length +
          ' 右上角=' + chartKeys.length + ' 交叉=' + overlap.join(','));

/* 手机端还有两份「手抄的」动作清单兜底，必须和动作表对得上：
     ui.js       ACTION_LABEL   —— key → 面板按钮文案（拿不到 runAction 时的退路）
     quickbar.js PANEL_ACTIONS  —— 右上角候选表
   1.9.5 的 bug 就出在这：CHART_ACTIONS 里有 kline（切换），ui.js 的表没有，
   于是右上角「切换」点了静默没反应（面板里同一个按钮正常）。主路径现在直连
   app.js 的 runAction，但兜底表漏项照样会在别的环境复发，这里卡死。 */
const uiSrc = fs.readFileSync(path.join(ASSETS, 'mobile', 'ui.js'), 'utf8');
const qbSrc = fs.readFileSync(path.join(ASSETS, 'mobile', 'quickbar.js'), 'utf8');
const uiKeys = [...((uiSrc.match(/var ACTION_LABEL = \{([\s\S]*?)\n  \};/) || [])[1] || '')
  .matchAll(/(\w+):\s*'/g)].map(m => m[1]);
const qbKeys = [...((qbSrc.match(/var PANEL_ACTIONS = \[([\s\S]*?)\n  \];/) || [])[1] || '')
  .matchAll(/k:\s*'([^']+)'/g)].map(m => m[1]);
const missUi = actionKeys.filter(k => uiKeys.indexOf(k) < 0);
const missQb = chartKeys.filter(k => qbKeys.indexOf(k) < 0);
if (uiKeys.length && qbKeys.length && !missUi.length && !missQb.length)
  ok('手机端两份动作清单与动作表一致（ui.js ' + uiKeys.length +
     ' 项 / quickbar ' + qbKeys.length + ' 项）');
else fail('手机端动作清单漏项（会导致对应按钮点了没反应）: ui=' +
          missUi.join(',') + ' quickbar=' + missQb.join(',') +
          ' 解析到 ui=' + uiKeys.length + ' qb=' + qbKeys.length);

/* 触发动作必须走 app.js 的唯一入口 runAction，不能只靠「按文案找面板按钮」 */
const appSrcForAct = fs.readFileSync(path.join(ASSETS, 'app', 'app.js'), 'utf8');
if (/ChanLensApp\.runAction/.test(uiSrc) && /runAction:\s*runAction/.test(appSrcForAct))
  ok('手机端触发动作直连 app.js 的 runAction（不再按文案找面板按钮）');
else fail('手机端仍靠文案匹配触发动作，或 app.js 没导出 runAction');

const jsForIds = fs.readFileSync(path.join(ASSETS, 'app', 'app.js'), 'utf8') + '\n' + allMobile;
const usedIds = [...new Set(
  [...jsForIds.matchAll(/getElementById\('([^']+)'\)/g)].map(m => m[1])
)].sort();
const missingIds = usedIds.filter(id => !htmlIds.has(id) && !dynIds.has(id));
if (!missingIds.length)
  ok('JS 用到的 ' + usedIds.length + ' 个 id 都在 index.html 里（另 ' +
     dynIds.size + ' 个由 ACTIONS 动态生成）');
else fail('index.html 缺少这些元素: ' + missingIds.join(', '));

/* 动作表不能出现重复 key —— 重复会让后渲染的按钮顶掉前面的入口 */
const dupKeys = actionKeys.filter((k, i) => actionKeys.indexOf(k) !== i);
if (!dupKeys.length) ok('ACTIONS 无重复 key');
else fail('ACTIONS 有重复 key: ' + dupKeys.join(', '));

/* 手机端不再按 id 枚举按钮（枚举清单会漏掉新动作），必须改成从工具区 DOM 里取 */
if (!/\['addBtn', 'importBtn'/.test(allMobile) && /\.app-side-add/.test(allMobile))
  ok('手机端从工具区 DOM 取动作按钮（不再有会漏项的硬编码 id 清单）');
else fail('手机端仍在按 id 枚举工具区按钮，加动作会漏');

console.log('== 6. 关键 API 契约 ==');
const renderer = fs.readFileSync(path.join(ASSETS, 'chart', 'renderer.js'), 'utf8');
['zoomBy', 'panBy', 'zoomFull', 'zoomReset'].forEach(m => {
  if (renderer.includes('ChartView.prototype.' + m)) ok('renderer 暴露 ' + m);
  else fail('renderer 缺少 ' + m);
});
// 标记线依赖这几个坐标换算方法，renderer 一改名标记就会画歪或消失
['x', 'indexAt', 'layout', 'minT', 'maxT'].forEach(m => {
  if (renderer.includes('ChartView.prototype.' + m)) ok('renderer 暴露 ' + m + '（标记线依赖）');
  else fail('renderer 缺少 ' + m + '，标记线会画不出来');
});
// _range / _price 是 draw() 里算完放在实例上的内部字段，标记线要读
if (/this\._range\s*=/.test(renderer) && /this\._price\s*=/.test(renderer))
  ok('renderer 在 draw 中维护 _range / _price（标记线读取）');
else fail('renderer 不再维护 _range / _price，mark.js 的定位会失效');

const touch = fs.readFileSync(path.join(ASSETS, 'mobile', 'touch.js'), 'utf8');
const patchJs = fs.readFileSync(path.join(ASSETS, 'mobile', 'patch.js'), 'utf8');
if (/__clv/.test(touch) && /__clv/.test(patchJs))
  ok('patch.js 写入 __clv，touch.js 读取 __clv');
else fail('__clv 契约断裂');

// 长按 -> 标记线：touch.js 负责手势，mark.js 负责落点与绘制
const markJs = fs.readFileSync(path.join(ASSETS, 'mobile', 'mark.js'), 'utf8');
if (/CLMobile\.markAt/.test(touch) && /M\.markAt\s*=/.test(markJs))
  ok('touch.js 长按调用 CLMobile.markAt，mark.js 实现');
else fail('长按标记的契约断裂（touch.js ↔ mark.js）');

// 取点模式：按钮只进入"待放置"，落点由接下来点在画布上的那一下决定。
// 这条链路跨三个文件（按钮 → arm 状态 → touch tap），断一处就退回"标在中心点"。
const fsJsEarly = fs.readFileSync(path.join(ASSETS, 'mobile', 'fullscreen.js'), 'utf8');
if (/M\.armMark\s*=/.test(markJs) && /M\.toggleArmMark/.test(fsJsEarly))
  ok('按钮进入取点模式（armMark），不再自己替用户选位置');
else fail('armMark 契约断裂，标记会退回"标在屏幕中点"');
if (/CLMobile\.tapMark/.test(touch) && /M\.tapMark\s*=/.test(markJs))
  ok('touch.js 的 tap 回落 CLMobile.tapMark（取点位置生效）');
else fail('tapMark 契约断裂，点了图也标不上');
if (/clampToWindow/.test(markJs))
  ok('落点 clamp 到可视窗口（点在价格轴上不会标到窗口外）');
else fail('落点没 clamp，点在图边缘会标出窗口、线画不出来');

// 补名：names.js 改的是 ChanLensApp.watchlist() 里的对象，必须确认它存在
const namesJs = fs.readFileSync(path.join(ASSETS, 'mobile', 'names.js'), 'utf8');
const appJs = fs.readFileSync(path.join(ASSETS, 'app', 'app.js'), 'utf8');
if (/ChanLensApp\.watchlist/.test(namesJs) && /watchlist:\s*function/.test(appJs))
  ok('names.js 通过 ChanLensApp.watchlist() 取列表（避免改插件源码）');
else fail('names.js 依赖的 ChanLensApp.watchlist() 不存在了');

// 全屏 + 悬浮按钮组：按钮调的每个 mark.js 入口都要真的存在，
// 否则点下去静默失败（按钮还在，功能没了 —— 正是这次要修的问题）
const fsJs = fs.readFileSync(path.join(ASSETS, 'mobile', 'fullscreen.js'), 'utf8');
['markCenter', 'gotoMark', 'clearMark', 'hasMark'].forEach(m => {
  if (new RegExp('M\\.' + m + '\\s*=').test(markJs) && new RegExp('M\\.' + m).test(fsJs))
    ok('fullscreen.js 调用 mark.js 的 ' + m + '()');
  else fail('mark.js 缺少 ' + m + '()，悬浮按钮会静默失效');
});

// 全屏 class 必须与 CSS 对得上，改了一边忘另一边就会「点了没反应」
const mobileCss = fs.readFileSync(path.join(ASSETS, 'mobile', 'mobile.css'), 'utf8');
if (/cl-fullscreen/.test(fsJs) && /\.cl-mobile\.cl-fullscreen/.test(mobileCss))
  ok('fullscreen.js 切换 cl-fullscreen，CSS 里有对应规则');
else fail('cl-fullscreen 的 JS 与 CSS 不匹配');

// 高度自纠正必须跳过脱离文档流的兄弟，否则全屏时画布算不高
if (/pos === 'absolute' \|\| pos === 'fixed'/.test(patchJs))
  ok('fitCanvas 跳过 absolute/fixed 兄弟（全屏时画布才能撑满）');
else fail('fitCanvas 会把悬浮层算进高度，全屏后画布被压矮');

console.log('== 7. CSS 结构 ==');
// 手工编辑 CSS 很容易留下「注释没闭合」或「规则外的游离文本」，
// 浏览器会静默跳过整条规则，不报错，排查起来很痛苦。这里提前拦一道。
['ui/panel.css', 'app/app.css', 'mobile/mobile.css'].forEach(f => {
  const css = fs.readFileSync(path.join(ASSETS, f), 'utf8');
  const opens = (css.match(/\/\*/g) || []).length;
  const closes = (css.match(/\*\//g) || []).length;
  if (opens !== closes) return fail(f + ' 注释不配对: /*=' + opens + ' */=' + closes);

  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const chunks = stripped.split('}');
  const stray = chunks.slice(0, -1).filter(c => c.trim() && !c.includes('{'));
  if (stray.length) return fail(f + ' 规则外游离文本: ' + JSON.stringify(stray[0].trim().slice(0, 60)));

  const ob = (stripped.match(/{/g) || []).length;
  const cb = (stripped.match(/}/g) || []).length;
  if (ob !== cb) return fail(f + ' 花括号不配对: {=' + ob + ' }=' + cb);
  ok(f + ' 结构正常');
});

/* ---------- 追踪通知链路（1.9.11）---------- */
const manifestXml = fs.readFileSync(path.join(ROOT, 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
const bridgeKt = fs.readFileSync(path.join(ROOT, 'app', 'src', 'main', 'java', 'com', 'keal', 'chanlens', 'JsBridge.kt'), 'utf8');
if (/android\.permission\.POST_NOTIFICATIONS/.test(manifestXml))
  ok('AndroidManifest 声明 POST_NOTIFICATIONS（targetSdk 34 运行时权限）');
else fail('Manifest 缺 POST_NOTIFICATIONS 权限，Android 13+ 通知会被静默丢弃');
if (/@JavascriptInterface[\s\S]{0,140}fun notify\(title: String, body: String, code: String\)/.test(bridgeKt) &&
    /IMPORTANCE_HIGH/.test(bridgeKt) && /MainActivity::class\.java/.test(bridgeKt))
  ok('JsBridge.notify 暴露给 JS：渠道 IMPORTANCE_HIGH + 点通知回 MainActivity（code extra 跳对应股）');
else fail('JsBridge.notify 缺失或渠道/跳转没配齐');
if (/EXTRA_TRACK_CODE/.test(bridgeKt) && /EXTRA_TRACK_CODE/.test(
      fs.readFileSync(path.join(ROOT, 'app', 'src', 'main', 'java', 'com', 'keal', 'chanlens', 'MainActivity.kt'), 'utf8')) &&
    /notifyNative\(title, body, code\)/.test(appSrc) &&
    /notifyNative\(\(rec\.name \|\| code\) \+ ' 追踪提醒', r\.text, code\)/.test(appSrc))
  ok('点通知跳对应股：notify 带 code → PendingIntent extra → MainActivity onNewIntent/冷启动 URL');
else fail('点通知跳对应股链路没贯通（EXTRA_TRACK_CODE）');
if (/window\.CLAndroid && typeof window\.CLAndroid\.notify === 'function'/.test(appSrc))
  ok('app.js notifyNative 走 CLAndroid.notify（桌面插件无原生桥自动降级 toast）');
else fail('app.js notifyNative 没接 CLAndroid.notify');
if (/ChanLensApp\.refreshTracked/.test(fs.readFileSync(path.join(ASSETS, 'mobile', 'ui.js'), 'utf8')) &&
    /function refreshTracked/.test(appSrc) && /refreshTracked: refreshTracked/.test(appSrc))
  ok('onResume → ChanLensApp.refreshTracked（切回 app 只拉追踪股行情查一遍）');
else fail('onResume 没挂 refreshTracked 链路');
if (/cl-act-title', '测试'/.test(panelSrc) && /onTestNotify/.test(panelSrc) && /onTestNotify/.test(appSrc))
  ok('参数面板「测试」块 + 「通知」按钮（走真实通知链路，真机手动验证入口）');
else fail('面板「测试」块没接上（onTestNotify）');

/* ---------- 追踪周期可选 + 渠道震动（1.9.12）---------- */
if (/'周期选择'/.test(panelSrc) && /key: 'trackPeriod'/.test(panelSrc) &&
    /params\.trackPeriod = params\.trackPeriod \|\| 'daily'/.test(panelSrc))
  ok('面板「周期选择」分组：扫描周期 + 追踪周期（trackPeriod 默认日线）');
else fail('追踪周期选项没进面板（trackPeriod / 周期选择）');
if (/function syncTrackPeriod/.test(appSrc) &&
    /syncTrackPeriod\(state && state\.params\)/.test(appSrc) &&
    /syncTrackPeriod\(rstParams\)/.test(appSrc) &&
    /setTrackPeriod: function/.test(appSrc))
  ok('syncTrackPeriod 三处同步（启动恢复/参数变化/重置）+ setTrackPeriod 导出');
else fail('追踪周期同步点不全（syncTrackPeriod）');
if (/if \(rec\.period !== '30m'\) \{/.test(appSrc) &&
    /ensureSignal\(code, rec\.period \|\| TRACK_PERIOD\)/.test(appSrc) &&
    !/if \(rec\.period === '30m'\) return;/.test(appSrc))
  ok('30m 追踪只跳过「30 分时机」分支；本级别反向信号照常检查（跟着 rec.period 走）');
else fail('checkTimingAll 的周期分支不对（30m 卡不许整段 return —— 会把反向信号一起跳掉）');
if (/追踪（' \+ \(PERIOD_LABEL\[TRACK_PERIOD\]/.test(appSrc) && /正在按' \+ perCN/.test(appSrc))
  ok('菜单「追踪（级别…）」与作战卡提示跟随所选追踪周期');
else fail('追踪入口文案没有跟随 TRACK_PERIOD');
if (/track_v2/.test(bridgeKt) && /enableVibration\(true\)/.test(bridgeKt) &&
    /vibrationPattern/.test(bridgeKt))
  ok('通知渠道 track_v2 显式开震动（IMPORTANCE_HIGH 在 HyperOS 默认不震，换 ID 才生效）');
else fail('通知渠道没开震动（track_v2 / enableVibration）');
if (/deleteNotificationChannel\("track"\)/.test(bridgeKt))
  ok('旧渠道 track 幂等清除（系统设置不再出现两条同名「追踪提醒」）');
else fail('旧渠道残留没清（deleteNotificationChannel）');
if (/watchlist\[i\]\.code === code && watchlist\[i\]\.name/.test(appSrc))
  ok('跳转/直达后先查自选本地取名（零请求立即显示，网络取名兜底）');
else fail('setCurrent 没有本地取名兜底');

/* ---------- 追踪口径与速查手册对齐（2026-10-24）---------- */
const trackSrc = fs.readFileSync(path.join(SRC, 'core', 'track.js'), 'utf8');
const scannerSrc = fs.readFileSync(path.join(SRC, 'core', 'scanner.js'), 'utf8');
const chanSrc = fs.readFileSync(path.join(SRC, 'core', 'chan.js'), 'utf8');
const mantraSrc = fs.readFileSync(path.join(SRC, 'app', 'mantra-content.js'), 'utf8');
if (/条件单（唯一必做）/.test(trackSrc) && /时间单（盘后看）/.test(trackSrc) &&
    /0\.5×ATR20/.test(trackSrc) && !/refreshTarget/.test(trackSrc) &&
    !/减 1\/3；/.test(trackSrc))
  ok('track.js 按手册三层重写：条件单（∓0.5×ATR20）+ 时间单 + 卖点可选，目标层已移除');
else fail('track.js 还是旧口径（目标/减1/3/refreshTarget）');
if (/advanceCond/.test(appSrc) && /advanceTimer/.test(appSrc) &&
    /CLTrack\.timerN\(res\.zhongshus\)/.test(appSrc) && /CLIndicators\.atr\(ks, 20\)/.test(appSrc))
  ok('app.js 每次重算推进：动盈 → 条件单触发价 → 时间单 N 根（中枢均长×1.5）');
else fail('app.js 没有推进条件单/时间单');
if (/TRADE_PERIODS = \{ '30m': 1, '60m': 1, 'daily': 1 \}/.test(appSrc) &&
    /!TRADE_PERIODS\[p\]/.test(appSrc))
  ok('扫描/追踪周期收窄为 30m/60m/日线（手册只认这三档）');
else fail('周期选择没收窄到手册三档');
const periodGroup = (panelSrc.match(/group: '周期选择'[\s\S]{0,800}?\n    \}/) || [''])[0];
if (periodGroup && !/id: '15m'/.test(periodGroup) && !/id: 'weekly'/.test(periodGroup) &&
    /id: '30m'/.test(periodGroup) && /id: 'daily'/.test(periodGroup))
  ok('面板「周期选择」下拉只有 30m/60m/日线（旧配置在 loadState 里落回日线）');
else fail('「周期选择」下拉不是三档: ' + periodGroup.slice(0, 120));
if (!/label: '目标'/.test(appSrc) && /label: '条件单'/.test(appSrc) &&
    !/alertedTarget|alertedTrail/.test(appSrc))
  ok('图上价位线 = 失效/动盈/条件单（目标线与目标/动盈独立报警已删除）');
else fail('图上价位线或盯梢标记还是旧口径');
if (/止损距离中位 5\.9%/.test(appSrc) && !/★ 回测验证/.test(appSrc) &&
    !/唯一有统计优势/.test(appSrc))
  ok('三买标注改为「止损距离中位 5.9%，别加仓」（手册：三买风险最大）');
else fail('三买标注还是「回测验证」');

/* ---------- 2.0.0：条件单价格 2 位小数 + 心法配色 + 版本号 ---------- */
const rendererSrc = fs.readFileSync(path.join(SRC, 'chart', 'renderer.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(SRC, 'app', 'app.css'), 'utf8');
const gradleKt = fs.readFileSync(path.join(ROOT, 'app', 'build.gradle.kts'), 'utf8');
if (/function round2\(v\)/.test(trackSrc) && /function fmt2\(v\)/.test(trackSrc) &&
    /round2\(condBase \+ \(long \? -0\.5 : 0\.5\) \* atr20\)/.test(trackSrc) &&
    /round2\(base \+ \(rec\.dir > 0 \? -0\.5 : 0\.5\) \* atr20\)/.test(trackSrc) &&
    /fmt2\(trig\)/.test(trackSrc))
  ok('条件单价格全链路 2 位小数（buildPlan/advanceCond/check 共用 round2·fmt2，不会显示与触发不一致）');
else fail('条件单价格精度没统一（round2/fmt2）');
if (/function fmtCond\(v\)/.test(appSrc) && /fmtCond\(trig\)/.test(appSrc) &&
    /fmtCond: fmtCond/.test(appSrc) && /priceText: fmtCond\(rec\.condStop\)/.test(appSrc))
  ok('app.js 展示条件单用 fmtCond（HUD/卡片/价位线标签），失效位与动盈仍按原精度');
else fail('app.js 还有地方用旧精度写条件单');
if (/gp\.priceText != null \? gp\.priceText : fmtPrice\(gp\.price\)/.test(rendererSrc))
  ok('图上价位线标签支持预格式化 priceText（条件单 2 位，其余走 fmtPrice）');
else fail('renderer 价位线标签没接 priceText');
const heartCss = (cssSrc.match(/\.app-mantra-body \.m-heart \{[\s\S]*?\}/) || [''])[0];
if (heartCss && !/#2b6cb0/.test(heartCss) && /#c9a86a/.test(heartCss))
  ok('心法收尾金句改暖棕金调（不再与「知道了」主按钮同色）');
else fail('心法金句配色还是主按钮蓝: ' + heartCss.slice(0, 100));
/* ---------- 2.4.1：参数改草稿 + 保存按钮（防手机误触） ---------- */
if (/var LIVE_PARAM = \{ klineMode: 1, dataSource: 1, scanPeriod: 1, trackPeriod: 1 \}/.test(panelSrc) &&
    /var store = isLive \? state\.params : draft;/.test(panelSrc) &&
    /else markDirty\(it\.key\);/.test(panelSrc) &&
    /id = 'param_save'/.test(panelSrc) &&
    /Object\.keys\(draft\)\.forEach\(function \(k\) \{ state\.params\[k\] = draft\[k\]; \}\);/.test(panelSrc))
  ok('参数改动只写草稿，点「保存参数」才落盘并重算（K 线形态仍即时）');
else fail('参数保存草稿机制不完整（会即时生效，手机上仍易误触）');

if (/buySizeCap|CAP = 50/.test(trackSrc) && /单笔封顶 ' \+ CAP/.test(trackSrc))
  ok('「做多少」仓位封顶 50%（2.4.1 由 10% 提高）');
else fail('仓位封顶没改到 50%');

/* ---------- 2.4.2：第 3 句改叫「做多少」，卖点不再读成减仓 ---------- */
if (/'做多少：' \+ sizeTxt/.test(trackSrc) && /'做多少：失效位写成具体数字才能算/.test(trackSrc) &&
    !/sizeLine = '买多少/.test(trackSrc) &&
    /<b>做多少<\/b>：R ÷（入场价 − 止损价）/.test(mantraSrc) && !/封顶 10%/.test(mantraSrc))
  ok('第 3 句改叫「做多少」（卡片两处 + 速查手册同步，手册封顶数值也不再是旧的 10%）');
else fail('「买多少」没改干净 / 速查手册没同步');

if (/versionName = "2\.6\.3"/.test(gradleKt) && /versionCode = 60/.test(gradleKt) &&
    /v2\.6\.3/.test(panelSrc))
  ok('版本号 2.6.3（versionCode 60）+ 面板脚注同步');
else fail('版本号没升到 2.6.3 / 面板脚注没改');

/* ---------- 2.5.1：动盈不再吸收信号前的历史结构 ---------- */
if (/var after = \(markK != null && b\.startK != null && b\.startK >= markK\);/.test(scannerSrc) &&
    !/markK == null \|\|/.test(scannerSrc))
  ok('refsFor：markK 缺失不再放行全部反向笔（老记录不吸信号前几个月的动盈）');
else fail('refsFor 的 markK 判据没改干净（仍会 markK == null 全放行）');

/* ---------- 2.5.1：时间单文案说人话（去掉 N 根 / 已启动） ---------- */
if (/'已持' \+ rec\.bars \+ '根'/.test(appSrc) && !/' 已启动'/.test(appSrc) &&
    /规则上限 ' \+ d\.timerN \+ ' 根；/.test(appSrc) &&
    /根还没启动（上限 '/.test(trackSrc) &&
    /规定根数内一直没启动 → 减半/.test(mantraSrc) && /超过时间单规定根数/.test(mantraSrc) &&
    !/N 根不启动/.test(mantraSrc))
  ok('时间单四处文案改大白话（图上 / 作战卡 / 通知 / 速查手册），不再出现「N 根」「已启动」');
else fail('时间单文案没改干净（四处：app.js 状态行 + 卡片、track.js 通知、手册两条）');

/* ---------- 2.5.1：三图改两图（删「次次级」） ---------- */
if (/var CHART_COUNT = 2;/.test(appSrc) && /chartCount: CHART_COUNT/.test(appSrc) &&
    !/chartCount: 3/.test(appSrc) && /slice\(0, CHART_COUNT\)/.test(appSrc) &&
    /两图联动/.test(appSrc) && !/三图联动/.test(appSrc) &&
    /return \[Math\.round\(avail \* 0\.55\), Math\.round\(avail \* 0\.45\)\]/.test(appSrc))
  ok('三图改两图：chartCount=2、高度两档、级别截断到 2、状态栏文案改「两图」');
else fail('三图改两图没改干净（chartCount / 高度 / 级别截断 / 文案）');

/* ---------- 2.6.0：追踪状态独立推进（不再只由 rebuild 触发） ---------- */
if (/function syncTrackStates\(force\)/.test(appSrc) &&
    /syncTrackStates\(\);   \/\/ 2\.6\.0/.test(appSrc) &&
    /return syncTrackStates\(\);/.test(appSrc) &&
    /syncTrackStates: function \(force\)/.test(appSrc) &&
    /trackSyncQuiet\[key\] = !ch;/.test(appSrc))
  ok('2.6.0：全部追踪股按节奏独立推进（10 分钟一轮 / 无变化退 30 分钟），不再依赖打开那只股的图');
else fail('追踪独立推进没接上（syncTrackStates / 定时器 / onResume / 退避）');

/* ---------- 2.6.0：推进锚点从下标改时间戳 ---------- */
if (/var markK = CLScanner\.resolveMarkK\(ks, rec\.markT, rec\.markK\);/.test(appSrc) &&
    /markT: sig\.t \|\| null/.test(appSrc) && /rec\.markT = sig\.t \|\| null;/.test(trackSrc) &&
    /function idxOfT\(klines, t\)/.test(scannerSrc) &&
    /idxOfT: idxOfT, resolveMarkK: resolveMarkK/.test(scannerSrc) &&
    !/rec\.entry != null \? rec\.entry : null, rec\.markK\)/.test(appSrc))
  ok('2.6.0：推进锚点用时间戳重定位（窗口滑动后 bars 会涨、动盈不会静默消失）');
else fail('锚点没改成时间戳（markT / resolveMarkK / 仍在直接用 rec.markK）');

/* ---------- 2.6.1：每 10 分钟重算带来的三个副作用 ---------- */
if (/function advanceCond\(rec, atr20, rearm\)/.test(trackSrc) &&
    /if \(rearm\) rec\.alertedStop = false;/.test(trackSrc) &&
    /if \(CLTrack\.advanceCond\(rec, atr20, trailMoved\)\) changed = true;/.test(appSrc) &&
    /var trailMoved = CLTrack\.advanceTrail\(/.test(appSrc))
  ok('2.6.1：只有动盈上移才复位「已触发」标记（ATR 抖动不再让同一笔破位反复提醒）');
else fail('条件单复位判据没改成「动盈上移」（advanceCond 的 rearm 参数 / 调用点）');

if (/var st = !!t\.started \|\| !!rec\.started;/.test(trackSrc) &&
    /var timerN = rec\.timerN != null \? rec\.timerN : CLTrack\.timerN\(res\.zhongshus\);/.test(appSrc) &&
    /if \(bars != null && rec\.bars != null && bars < rec\.bars\) bars = rec\.bars;/.test(appSrc))
  ok('2.6.1：时间单口径锁死 —— 启动不可退回、上限 N 首次算定后冻结、已持根数只增不减');
else fail('时间单三个口径没锁死（started 粘住 / N 冻结 / bars 单调）');

if (/function tkey\(t\)/.test(scannerSrc) && /if \(k0\.slice\(8\) === '0000'\)/.test(scannerSrc) &&
    /var keepTop = listEl\.scrollTop;/.test(appSrc) && /listEl\.scrollTop = keepTop;/.test(appSrc))
  ok('2.6.1：时间串归一化（跨源格式差异不再落到当天最后一根）+ 列表重绘保留滚动位置');
else fail('时间串归一化 / 列表滚动位置没处理');

if (/var MAX_PER_ROUND = 12;/.test(appSrc) && /todo\.sort\(function \(a, b\)/.test(appSrc))
  ok('2.6.1：每轮推进入队上限 12 只、最久没算过的优先（切回 App 时不会一次打爆数据源）');
else fail('每轮上限 / 优先级排序没加');

/* ---------- 2.6.2：全量 review 的四个修复 ---------- */
if (/if \(parts\[zi\]\.startK != null && zs\.endK != null && parts\[zi\]\.startK >= zs\.endK\)/.test(chanSrc) &&
    !/var pp = parts\[zs\.endPart \+ 1\];/.test(chanSrc))
  ok('2.6.2：三类买卖点按 K 位置找「中枢之后的第一笔」，不再拿 endPart 直接索引 parts（线段中枢+笔买卖点会错位）');
else fail('三类买卖点仍用 zs.endPart 直接索引 parts（混用口径时点位错位）');

if (/if \(rec\.period !== '30m'\) \{/.test(appSrc) &&
    !/if \(rec\.period === '30m'\) return;/.test(appSrc))
  ok('2.6.2：30m 卡只跳过「30 分时机」，本级别反向信号不再被一并 return 掉');
else fail('checkTimingAll 里 30m 仍整段 return（本级别反向永远收不到）');

if (/sigCache\[period \+ '\|' \+ code\] = sig \|\| \{ none: true, period: period, ts: Date\.now\(\) \}/.test(appSrc) &&
    /if \(c\.ts && \(Date\.now\(\) - c\.ts\) < SCAN\.freshMs\) return null;/.test(appSrc))
  ok('2.6.2：「无信号」缓存带时间戳，过期后重新拉（反向检查不再读到永久空结果）');
else fail('sigCache 的无信号仍是永久缓存');

if (/hangLine: hangLineOf/.test(trackSrc) &&
    /s = CLTrack\.hangLine\(rec\.dir, rec\.condStop, fmtCond, rec\.trail != null\)/.test(appSrc) &&
    /创新低就把触发价往下挪/.test(trackSrc))
  ok('2.6.2：查看已存计划时第 4 句按当前 condStop 重画（卡面价与状态区一致），做空写「创新低往下挪」');
else fail('第 4 句仍是建卡快照价 / 做空方向写反');

/* ---------- 2.6.3：缠论K线的一字板塌缩只在显示层补回 ---------- */
const mergedSrc = fs.readFileSync(path.join(SRC, 'chart', 'mergedview.js'), 'utf8');

if (/if \(m\.high === m\.low && m\.ei > m\.si\)/.test(mergedSrc) &&
    /var h = m\.high, l = m\.low, fixed = false;/.test(mergedSrc) &&
    /_fix: fixed/.test(mergedSrc) && /_sl: m\.low, _sh: m\.high/.test(mergedSrc) &&
    !/m\.high\s*=[^=]/.test(mergedSrc) && !/m\.low\s*=[^=]/.test(mergedSrc))
  ok('2.6.3：塌缩柱只在显示层撑开（mk 的 h/l），merged 结构值不被改写');
else fail('2.6.3 的显示层修正缺失，或写回了结构值');

if (/if \(km\._fix\) \{/.test(rendererSrc) && /setLineDash\(\[3, 2\]\)/.test(rendererSrc) &&
    /（原始覆盖）/.test(rendererSrc))
  ok('2.6.3：修正柱画虚线框 + 中间实心段，信息条标「原始覆盖」');
else fail('2.6.3 的虚线框 / 实心段 / 信息条标注没到位');

/* ---------- 2.5.0：重新追踪 + 仓位按条件单距离 + 可开股数 ---------- */
if (/var riskBase = byCond \? condStop : stop/.test(trackSrc) &&
    /按条件单触发价/.test(trackSrc) &&
    /\(long \? '可买股数' : '可开股数'\)/.test(trackSrc))
  ok('做多少的止损距离按条件单触发价（ATR 缺失退回失效位）；空头股数叫「可开股数」');
else fail('仓位口径没改按条件单 / 可开股数没做');

if (/id="trackRetrack"/.test(html) && /openTrackCard\(item, false, undefined, per\)/.test(appSrc) &&
    /delete sigCache\[per \+ '\|' \+ item\.code\]/.test(appSrc) &&
    /\.cl-btn\.cl-warn\s*\{/.test(fs.readFileSync(path.join(ASSETS, 'app', 'app.css'), 'utf8')))
  ok('作战卡「重新追踪」：清缓存重新取数、保持原级别、黄色按钮样式到位');
else fail('重新追踪按钮/链路不完整（按钮、清缓存、原级别、cl-warn 样式）');

/* ---------- 2.1.0：等待卡（无信号也能预设） ---------- */
if (!/等信号出现再追/.test(appSrc) &&
    /trackCtx = \{ item: item, viewMode: false, sig: null, period: per, plan: null, pending: true \}/.test(appSrc) &&
    /CLTrack\.makePending\(ctx\.item\.code/.test(appSrc))
  ok('无信号点「追踪」不再被拒：打开等待卡，确认后只登记代码+级别');
else fail('无信号仍被拦（等信号出现再追 / 没有 makePending 建卡）');
const pendDueBlock = (appSrc.match(/function pendingDue\(rec, now\) \{[\s\S]*?\n  \}/) || [''])[0];
if (/rec\.period === 'daily'/.test(pendDueBlock) && /15 \* 60 \+ 5/.test(pendDueBlock) &&
    /PEND_MS = 5 \* 60 \* 1000/.test(appSrc) && /wd === 0 \|\| wd === 6/.test(pendDueBlock) &&
    /if \(hm > 15 \* 60 \+ 5\) return false;/.test(pendDueBlock) &&
    !/lastCloseCheck/.test(pendDueBlock))
  ok('等待卡检查分级别：日线收盘后一次、分钟级只在盘中（2.4.1 回滚收盘后自动补查）、周末不查');
else fail('等待卡检查时间门不对（回滚不完整）: ' + pendDueBlock.slice(0, 140));
const pendUpBlock = (appSrc.match(/function checkPendingUpgrade\(code, rec, force\) \{[\s\S]*?\n  \}/) || [''])[0];
if (pendUpBlock && /CLDataSource\.getKlines\(code, rec\.period/.test(pendUpBlock) &&
    !/sigCache\[.*\]\s*;?\s*\/\/.*读/.test(pendUpBlock) &&
    /CLTrack\.upgrade\(rec, sig, plan\)/.test(pendUpBlock) &&
    /notifyNative\(\(rec\.name \|\| code\) \+ ' 信号出现'/.test(pendUpBlock))
  ok('信号出现 → upgrade 补全作战卡 + 推通知；靠 getKlines 现算，不读 sigCache 的「无信号」永久缓存');
else fail('等待卡升级链路不完整（getKlines/upgrade/notifyNative）');
/* 2.3.2：检查时间戳必须在真拿到 K 线之后才盖 —— 日线一天只有一次机会，
   盖在请求前的话，取数失败就整天不再查，信号要晚一天才发现。 */
{
  const iStamp = pendUpBlock.indexOf('rec.lastPendCheck = ');
  const iEmpty = pendUpBlock.indexOf('if (!ks.length)');
  if (iStamp > 0 && iEmpty > 0 && iStamp > iEmpty)
    ok('检查时间戳只在取数成功后盖（取数失败当天还能重试，不会漏掉日线唯一一次机会）');
  else fail('时间戳还在发请求前就盖了：取数失败会吞掉当天的检查');
}
if (/if \(rec\.pending\) return false;\s+\/\/ 等待卡没有动盈/.test(appSrc) &&
    /trCand \? '回抽中' : '待信号'/.test(appSrc) &&
    /pend\.pending === true/.test(fs.readFileSync(path.join(SRC, 'tests', 'test_track.js'), 'utf8')))
  ok('等待态不推进动盈/条件单，列表徽标显示「待信号」，单测覆盖 makePending/upgrade');
else fail('等待态隔离不彻底（advanceTrackState/徽标/单测）');

/* ---------- 2.1.1：等待卡的图上标签 + 卡片文案 + 真实 5 分钟轮询 ---------- */
const rendSrc = fs.readFileSync(path.join(ASSETS, 'chart', 'renderer.js'), 'utf8');
if (/this\.planNoteBg \|\| '#2b3a4a'/.test(rendSrc) && /this\.planNoteBg2 \|\| '#2b3a4a'/.test(rendSrc))
  ok('标签底色可由 app 指定（等待态紫 / 已建卡深蓝）');
else fail('renderer 不支持自定义标签底色');
if (/追踪中 ' \+ pcn0 \+ ' ｜ 等信号/.test(appSrc) &&
    /买点做多 \/ 卖点做空 · 出现即提醒/.test(appSrc) &&
    /view\.planNoteBg = '#5b3a8e'/.test(appSrc) && /view\.planNoteBg = null/.test(appSrc))
  ok('等待卡图上两行标签（追踪中 X ｜ 等信号 / 出现即提醒）+ 紫底 + 每帧重置');
else fail('等待卡图上标签没按确认方案改（两行/紫底/重置）');
if (!/不编数字/.test(appSrc) && !/根内确立/.test(appSrc) &&
    /每天收盘后查一次/.test(appSrc) && /每 10 分钟查一次/.test(appSrc))
  ok('等待卡不写实现细节（maxLag 窗口 / 自我解释），检查节奏按真实值写');
else fail('等待卡文案还有实现细节或节奏写得不是真实值');


/* ---------- 2.2.0：回抽候选（等待卡在信号之前就给作废线 + 挂单价） ---------- */
const scanSrc = fs.readFileSync(path.join(ASSETS, 'core', 'scanner.js'), 'utf8');
if (/function candidates\(klines, res, opts\)/.test(scanSrc) &&
    /中枢上沿 ZG/.test(scanSrc) && /一买低点/.test(scanSrc) && /一卖高点/.test(scanSrc) &&
    /candidates: candidates/.test(scanSrc))
  ok('candidates()：三买/二买/三卖/二卖共用一套判定，作废线分别取 ZG/ZD 与一买低点/一卖高点');
else fail('candidates() 没实现或没导出（作废线来源不全）');
if (!/level === 1 \)\)/.test(scanSrc) && !/背驰/.test(scanSrc.split('function candidates')[1] || ''))
  ok('候选不含一买/一卖（背驰是整笔 MACD 面积，回抽途中算不准，不做）');
else fail('候选里混进了一买/一卖判定');
if (/if \(o\.zsSource === 'seg' \|\| o\.pointsOnSegs\) return out;/.test(scanSrc))
  ok('中枢/买卖点来自线段时直接不给候选（索引口径不同，宁可没有也不给错位数字）');
else fail('候选没做线段口径防护');
if (/touchCandidate\(code, rec, ks, res\);/.test(appSrc) &&
    /delete rec\.cand;\s+\/\/ 信号已接管/.test(appSrc) &&
    /CLScanner\.candidates\(ks, res, \{\}\)/.test(appSrc))
  ok('候选搭在等待卡已有的那次 getKlines 上（不新增请求），信号出现后候选自动清掉');
else fail('候选没接到等待卡链路 / 升级后没清候选');
const candBlock = (appSrc.match(/function touchCandidate\(code, rec, ks, res\) \{[\s\S]*?\n  \}/) || [''])[0];
if (/rec\.candSeen/.test(candBlock) && /rec\.candDead/.test(candBlock) &&
    /seen\.key !== key/.test(candBlock) && /dseen\.key !== prev\.key/.test(candBlock))
  ok('去重：同一条候选只提醒一次（出现/作废各一次），靠 key 变化识别新候选，不按天重推');
else fail('候选去重不完整（会重复通知）');
/* 2.3.0：纵轴常显最新价 —— 涨红跌绿，与十字光标的蓝块区分 */
if (/ChartView\.prototype\.drawPriceAxis = function \(\) \{\s*\n\s*this\._lastTagY = null;/.test(rendererSrc) &&
    /up \? this\.theme\.up : this\.theme\.down/.test(rendererSrc) &&
    /this\._lastTagY != null && Math\.abs\(pTagY - this\._lastTagY\) < 16/.test(rendererSrc))
  ok('纵轴常显最新价（涨红跌绿 + 白描边），十字光标读数会避让不重叠');
else fail('纵轴现价标签没实现 / 与十字光标标签会叠在一起');
if (/回抽中，作废线 /.test(candBlock) && /挂单参考 /.test(candBlock) &&
    /跌破作废线撤单/.test(candBlock) && /候选作废，撤单/.test(candBlock))
  ok('通知文案写清作废线与挂单价，并明确「跌破作废线撤单 / 候选作废」');
else fail('候选通知文案不完整');
if (/追踪中 ' \+ pcn0 \+ ' ｜ 回抽中 · ' \+ kind0 \+ '候选'/.test(appSrc) &&
    /view\.planNoteBg = '#8a5a1f'/.test(appSrc) &&
    /label: '挂单1'/.test(appSrc) && /label: '挂单2'/.test(appSrc) && /label: '作废'/.test(appSrc))
  ok('图上：候选态标签改琥珀色两行（回抽中/作废 挂单 x/y）+ 三根价位线（作废/挂单1/挂单2）');
else fail('候选态图上显示不完整');
if (/trCand \? '回抽中' : '待信号'/.test(appSrc) && /sig\.track\.pending\.cand/.test(cssSrc))
  ok('列表徽标：等待中→回抽中（琥珀虚线），一眼看出该去挂单了');
else fail('候选态徽标没改');

console.log('\n' + (bad ? '存在问题: ' + bad + ' 项' : '全部通过'));
process.exit(bad ? 1 : 0);
