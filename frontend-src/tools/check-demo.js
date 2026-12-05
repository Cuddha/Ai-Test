#!/usr/bin/env node
/**
 * 离线演示页验收：逐标签点开、断言各自渲染出东西、截图、收集控制台错误。
 *
 * 为什么值得单独一个工具：演示页是把 `resource-vault.js` 里的**解析器代码抽出来**内联生成的
 * （见 tools/make_preview_demo.py 的 extract_parsers），抽取靠两个注释标记定位。
 * 一旦有人改了标记、或新增的解析器引用了抽取范围外的东西，演示页会静默坏掉 ——
 * 而它恰恰是「Docker 起不来时唯一能验收的东西」，坏在这里代价很大。
 *
 * 前置：先跑 `python tools/make_preview_demo.py` 生成页面。
 * 用法： node tools/check-demo.js
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => fs.existsSync(p));

const PAGE = path.resolve(__dirname, '../_preview-demo/index.html');
const OUT = path.resolve(__dirname, '../_preview-demo');
const PORT = 9800 + (process.pid % 60);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 每个标签的判据：都落在**该渲染器特有的 DOM** 上，不是「舞台非空」 */
const TABS = {
  pdf:    (i) => i.iframe,
  xlsx:   (i) => i.rows > 0 && i.tabs > 1,
  bigxlsx: (i) => i.rows === 2000 && i.moreBtn,   // 首屏 2000 行 + 「显示更多」按钮在
  csv:    (i) => i.rows > 0,
  gbkcsv: (i) => i.rows > 0 && i.firstCell === '学号',      // 中文没乱码才算过
  docx:   (i) => i.wordH > 80 && i.docxImgNat > 0,   // 演示页用的是带图的样本，图必须解码出来
  pptx:   (i) => i.slideH > 80 && i.picNat > 0,
  png:    (i) => i.nat > 0,                                  // 真的解码出来了
  wav:    (i) => i.media,
  txt:    (i) => i.txtLen > 1000,
  zip:    (i) => i.card,
};

(async () => {
  if (!CHROME) { console.error('FATAL: 找不到 Chrome / Edge'); process.exit(1); }
  if (!fs.existsSync(PAGE)) { console.error('FATAL: 演示页不存在，先跑 python tools/make_preview_demo.py'); process.exit(1); }

  let code = 0;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-'));
  const proc = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--allow-file-access-from-files',
    '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  let ws;
  try {
    for (let i = 0; i < 80; i++) { try { const r = await fetch('http://127.0.0.1:' + PORT + '/json/version'); if (r.ok) break; } catch (e) { /* wait */ } await sleep(250); }
    const t = await (await fetch('http://127.0.0.1:' + PORT + '/json/new?about:blank', { method: 'PUT' })).json();
    ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });

    let id = 0; const pend = new Map(); const errs = [];
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
      else if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || 'err');
      else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errs.push('console: ' + (m.params.args || []).map((a) => a.value || a.description || '').join(' '));
    });
    const send = (method, params) => new Promise((resolve, reject) => { const i = ++id; pend.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params: params || {} })); });
    const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval'); return r.result.value; };

    await Promise.all([send('Page.enable'), send('Runtime.enable')]);
    await send('Emulation.setDeviceMetricsOverride', { width: 1240, height: 980, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: 'file:///' + PAGE.replace(/\\/g, '/') });
    await sleep(2500);

    console.log('\n══════════════════════════════════════════');
    console.log(' 离线演示页验收');
    console.log('══════════════════════════════════════════');

    for (const k of Object.keys(TABS)) {
      const before = errs.length;
      const exists = await ev("!!document.querySelector('.demo-tab[data-k=\"" + k + "\"]')");
      if (!exists) { console.log('  ✗ ' + k.padEnd(7) + ' 标签不存在（演示页没重新生成？）'); code = 1; continue; }
      await ev("document.querySelector('.demo-tab[data-k=\"" + k + "\"]').click()");
      await sleep(k === 'pdf' ? 1700 : 800);
      const info = await ev("(function(){var s=document.getElementById('stage');var img=s.querySelector('img');" +
        "var fc=s.querySelector('.pv-sheet-table tbody tr td');" +
        "return {h:s.getBoundingClientRect().height," +
        "rows:s.querySelectorAll('.pv-sheet-table tbody tr').length," +
        "tabs:s.querySelectorAll('.pv-sheet-tab').length," +
        "firstCell:fc?(fc.innerText||'').trim():''," +
        "nat:img?img.naturalWidth:0," +
        "media:!!s.querySelector('audio,video')," +
        "iframe:!!s.querySelector('.pv-pdf-frame')," +
        "card:!!s.querySelector('.pv-filecard')," +
        "thumbs:s.querySelectorAll('.pv-thumb').length," +
        // docx 的内嵌图 / pptx 幻灯片里的图：元素在不算数，naturalWidth>0 才是真的解码了
        "docxImgNat:(function(){var e=s.querySelector('.docx-img');return e&&e.naturalWidth?e.naturalWidth:0;})()," +
        "picNat:(function(){var e=s.querySelector('.pv-slide-pics img');return e&&e.naturalWidth?e.naturalWidth:0;})()," +
        "moreBtn:!!document.getElementById('more')," +
        "txtLen:((s.querySelector('.pv-text-body')||{}).innerText||'').length," +
        "wordH:(s.querySelector('.pv-word')||{getBoundingClientRect:function(){return {height:0};}}).getBoundingClientRect().height," +
        "slideH:(s.querySelector('.pv-slide')||{getBoundingClientRect:function(){return {height:0};}}).getBoundingClientRect().height};})()");
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(OUT, 'shot-' + k + '.png'), Buffer.from(shot.data, 'base64'));
      const newErr = errs.slice(before);
      const good = info.h > 40 && TABS[k](info) && newErr.length === 0;
      if (!good) code = 1;
      console.log('  ' + (good ? '✓' : '✗') + ' ' + k.padEnd(7) + ' 高度=' + Math.round(info.h) +
        (info.rows ? ' 表行=' + info.rows : '') +
        (info.firstCell ? ' 首格="' + info.firstCell.slice(0, 8) + '"' : '') +
        (info.nat ? ' 图片宽=' + info.nat + 'px' : '') +
        (info.media ? ' 播放器=有' : '') +
        (info.iframe ? ' iframe=有' : '') +
        (info.card ? ' 卡片=有' : '') +
        (info.thumbs ? ' 缩略图=' + info.thumbs : '') +
        (info.wordH ? ' 纸张高=' + Math.round(info.wordH) : '') +
        (info.docxImgNat ? ' 文档图=' + info.docxImgNat + 'px' : '') +
        (info.slideH ? ' 画布高=' + Math.round(info.slideH) : '') +
        (info.picNat ? ' 幻灯图=' + info.picNat + 'px' : '') +
        (newErr.length ? '  错误: ' + newErr[0].slice(0, 120) : ''));
    }

    console.log('\n' + (code === 0 ? '全部通过 ✓' : '存在失败 ✗') + '\n');
  } catch (e) {
    console.log('  ✗ 异常：' + (e && e.message ? e.message : e)); code = 1;
  } finally {
    try { if (ws) ws.close(); } catch (e) { /* ignore */ }
    try { proc.kill(); } catch (e) { /* ignore */ }
  }
  process.exit(code);
})();
