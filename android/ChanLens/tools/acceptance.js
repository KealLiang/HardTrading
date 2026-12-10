/* ==========================================================================
 * acceptance.js —— 真机功能验收一把过（配合 tools/devtools_eval.js 使用）
 *
 *   node tools/devtools_eval.js --file tools/acceptance.js
 *
 * 覆盖：数据源日/周线、名称反查、自选补名、取点放标记（落点必须跟着手指走）、
 * 跨级别跟随、悬浮按钮组、全屏与画布高度。
 * 注意：这里会真的去点按钮、真的切全屏，跑完会留下一个标记，
 * 想恢复干净状态就再跑一次 CLMobile.clearMark()。
 *
 * 触摸用页面内合成 TouchEvent：锁屏时 CDP 的 Input.dispatchTouchEvent 会挂住，
 * 而 touch.js 监听的就是 document 上的 touchstart/touchend，路径一致。
 * ========================================================================== */
(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const t0 = Date.now();
  const out = {};

  /** 在画布横向 ratio 处点一下（走 touch.js 的完整链路） */
  const tapCanvasAt = ratio => new Promise(res => {
    const c = document.querySelector('canvas.cl-chart');
    const v = c.__clv, rect = c.getBoundingClientRect(), L = v.layout();
    const px = L.left + (L.right - L.left) * ratio;
    const t = new Touch({
      identifier: 3, target: c,
      clientX: rect.left + px, clientY: rect.top + rect.height * 0.5
    });
    const ev = (type, tl, cl) => new TouchEvent(type, {
      touches: tl, changedTouches: cl, targetTouches: tl, bubbles: true, cancelable: true
    });
    c.dispatchEvent(ev('touchstart', [t], [t]));
    setTimeout(() => {
      // touchend 的 changedTouches 必须带上这一根，否则 JS 侧取不到坐标
      c.dispatchEvent(ev('touchend', [], [t]));
      setTimeout(() => res({ px: px }), 150);
    }, 120);
  });

  /* ------------------------------------------------------------ 数据链路 */
  const probe = async (code, period) => {
    try {
      const r = await CLMarket.fetchKline(code, period, 300, 1);
      return { source: r.source, bars: r.klines.length, first: r.klines[0] && r.klines[0].t, last: r.klines[r.klines.length - 1] && r.klines[r.klines.length - 1].t };
    } catch (e) { return 'ERR ' + e.message; }
  };
  out.klineDay = await probe('512880', 'day');
  out.klineWeek = await probe('512880', 'week');
  try { out.name1 = (await CLMarket.fetchName('512880')).name; } catch (e) { out.name1 = 'ERR ' + e.message; }
  try { out.name2 = (await CLMarket.fetchName('159915')).name; } catch (e) { out.name2 = 'ERR ' + e.message; }
  try { out.fillNames = await CLMobile.fillNames(); } catch (e) { out.fillNames = 'ERR ' + e.message; }

  /* ------------------------------------------------------------ 悬浮按钮 */
  const btn = k => document.querySelector('.cl-fab-btn[data-k="' + k + '"]');
  const canvasH = () => {
    const c = document.querySelector('canvas.cl-chart');
    return { css: Math.round(c.clientHeight), buf: c.height, dpr: devicePixelRatio };
  };
  out.fab = {
    buttons: [...document.querySelectorAll('.cl-fab-btn')].map(b => b.dataset.k),
    markedCls: document.querySelector('.cl-fab').classList.contains('cl-fab-marked')
  };

  /* ------------------------------------------------------------ 标记线 */
  const v = document.querySelector('canvas.cl-chart').__clv;
  out.mark = { before: CLMobile.getMark() };
  if (CLMobile.getMark() != null) CLMobile.clearMark();
  await sleep(200);

  // 点「标记」只进入取点模式，不该自己替用户标在屏幕中点
  btn('mark').click();
  await sleep(300);
  out.mark.armed = CLMobile.isMarkArmed();
  out.mark.armedMark = CLMobile.getMark();        // 应为 null
  out.mark.armedBtn = btn('mark').textContent;    // 应为「取消」
  out.mark.armedTip = !!document.querySelector('.cl-arm-tip');

  // 在画布 30% 处点一下：标记必须落在那里
  const tap = await tapCanvasAt(0.30);
  await sleep(250);
  out.mark.afterSet = CLMobile.getMark();
  out.mark.label = CLMobile.markLabel();
  out.mark.tapX = Math.round(tap.px);
  out.mark.markX = Math.round(CLMobile.markX(v));
  out.mark.offPx = +Math.abs(CLMobile.markX(v) - tap.px).toFixed(1);
  out.mark.centerT = v.klines[Math.round((v._range.i0 + v._range.i1) / 2)]._t;  // 应 ≠ afterSet
  out.mark.notCenter = out.mark.afterSet !== out.mark.centerT;
  out.mark.gotoShown = getComputedStyle(btn('goto')).display !== 'none';

  // 故意把窗口挪走，再点「定位」，看标记有没有回到画面里
  v.window = { t0: v.maxT() - 3600e3 * 24 * 20, t1: v.maxT() };
  v.draw();
  await sleep(200);
  out.mark.visibleAfterPan = (() => {
    const t = CLMobile.getMark();
    return t >= v.window.t0 && t <= v.window.t1;
  })();
  btn('goto').click();
  await sleep(400);
  out.mark.visibleAfterGoto = (() => {
    const t = CLMobile.getMark();
    return t >= v.window.t0 && t <= v.window.t1;
  })();
  out.mark.offCenter = Math.round(
    Math.abs((v.window.t0 + v.window.t1) / 2 - CLMobile.getMark()) / (v.window.t1 - v.window.t0) * 100
  ) + '%';

  /* ------------------------------------------------------------ 全屏 */
  out.fullscreen = { before: CLMobile.isFullscreen(), canvasBefore: canvasH() };
  btn('full').click();
  await sleep(700);
  out.fullscreen.after = CLMobile.isFullscreen();
  out.fullscreen.canvasAfter = canvasH();
  out.fullscreen.barHidden = getComputedStyle(document.querySelector('.app-bar')).display === 'none';
  out.fullscreen.statusHidden = getComputedStyle(document.querySelector('.cl-status')).display === 'none';
  out.fullscreen.btnText = btn('full').textContent;
  out.fullscreen.viewport = innerWidth + 'x' + innerHeight;

  // 退出全屏，恢复原状
  if (CLMobile.isFullscreen()) { btn('full').click(); await sleep(600); }
  out.fullscreen.restored = !CLMobile.isFullscreen();

  /* -------------------------------------------------- 缠论心法 + 缠论K线 */
  const logo = document.getElementById('logoBtn');
  const modal = document.getElementById('mantraModal');
  logo.click();
  await sleep(450);
  const mBody = modal.querySelector('.app-mantra-body');
  const mBox = modal.querySelector('.app-modal-box').getBoundingClientRect();
  out.mantra = {
    opened: !modal.classList.contains('hidden'),
    sections: modal.querySelectorAll('.app-mantra-body h3').length,
    box: Math.round(mBox.width) + 'x' + Math.round(mBox.height) +
         ' / 视口 ' + innerWidth + 'x' + innerHeight,
    fits: mBox.width <= innerWidth && mBox.height <= innerHeight,
    scrollable: mBody.scrollHeight > mBody.clientHeight,
    bodyFont: getComputedStyle(mBody).fontSize,
    closeBtnH: Math.round(document.getElementById('mantraClose').getBoundingClientRect().height)
  };
  document.getElementById('mantraClose').click();
  await sleep(300);
  out.mantra.closedByBtn = modal.classList.contains('hidden');

  const vv = document.querySelector('canvas.cl-chart').__clv;
  const kModeSel = (() => {
    const p = [...document.querySelectorAll('.cl-param')]
      .find(x => (x.textContent || '').indexOf('K 线形态') >= 0);
    return p ? p.querySelector('select') : null;
  })();
  out.kline = { hasSelect: !!kModeSel, barsRaw: vv.klines.length, mergedFlag: !!vv._mergedBars };
  if (kModeSel) {
    kModeSel.value = 'merged';
    kModeSel.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(1000);
    const vm = document.querySelector('canvas.cl-chart').__clv;
    const r = vm.data.result;
    out.kline.barsMerged = vm.klines.length;
    out.kline.mergedFlag = !!vm._mergedBars;
    out.kline.hasCount = vm.klines.some(k => k._n > 1);
    out.kline.structure = r.bis.length + '/' + r.segs.length + '/' + r.zhongshus.length + '/' + r.points.length;
    kModeSel.value = 'raw';
    kModeSel.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(800);
    out.kline.restored = !document.querySelector('canvas.cl-chart').__clv._mergedBars;
  }

  out.ms = Date.now() - t0;
  return JSON.stringify(out, null, 2);
})()
