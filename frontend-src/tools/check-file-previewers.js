#!/usr/bin/env node
/**
 * 「存入课程资料」的阅读器验收：打开资源页，逐个点开**手动上传的条目**，验证对应阅读器真的渲染出内容。
 *
 * 为什么单独写一个：上传件走的是 `format === 'file'` 分支（按扩展名分派 PDF / 表格 / Word / 图片 / 文本），
 * 和生成内容那套预览器完全不同的代码路径。check-all-previews.js 只保证「弹窗打开了、有内容」，
 * 这里要的是**每种类型各自的阅读器都出对了东西**。
 *
 * 前置：至少上传过一个 pdf / xlsx / docx / csv / txt，以及一个无阅读器格式（zip）。
 *
 * 用法： node tools/check-file-previewers.js <url> --cookie=pbl_session=xxx
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => fs.existsSync(p));

const opt = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
  const [k, ...v] = a.replace(/^--/, '').split('=');
  return [k, v.join('=') || true];
}));
const positional = process.argv.slice(2).filter((x) => !x.startsWith('--'));
const URL_ = positional[0] || 'http://127.0.0.1:8326/#/course-resources';
const COOKIE = opt.cookie || null;
const PORT = 9600 + (process.pid % 60);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let code = 0;
const ok = (m) => console.log('  ✓ ' + m);
const bad = (m) => { console.log('  ✗ ' + m); code = 1; };

/* 每种扩展名 → 该阅读器的「出对了东西」判据。
   判据都落在**阅读器特有的 DOM**上，不是「舞台非空」—— 那样兜底卡片也能蒙混过关。

   ⚠️ PDF 要 `noText`：iframe 是跨文档的，父页**读不到它的 innerText**
   （同源也一样，iframe 的 innerText 恒为空）。硬要求 `txt > 0` 会误报失败。
   改判：iframe 有尺寸 + `src` 是 blob:（iframe 是**导航**，必须走 fetch→Blob→objectURL）。

   ⚠️ 媒体正好相反：`<audio>`/`<video>`/`<img>` 是**子资源**，
   `Content-Disposition: attachment` 拦不住它们，所以走的是**直连下载地址**（src 以 http: 开头）。
   这里除了 src，还要断言**时长 > 0** —— 那才证明浏览器真的从直连地址加载成功了，
   光看「元素在、尺寸不为 0」是不够的（空播放器也满足）。 */
const EXPECT = {
  pdf:  { sel: '.pv-pdf-frame',            name: 'PDF 阅读器（iframe）',  noText: true, needBlob: true },
  xlsx: { sel: '.pv-sheet-table tbody tr', name: '电子表格',              needText: true },
  xls:  { sel: '.pv-sheet-table tbody tr', name: '电子表格',              needText: true },
  csv:  { sel: '.pv-sheet-table tbody tr', name: '电子表格',              needText: true },
  docx: { sel: '.pv-word',                 name: 'Word 文档',             needText: true },
  pptx: { sel: '.pv-slide h3',             name: 'PowerPoint 演示文稿',   needText: true },
  png:  { sel: '.pv-image img',            name: '图片',                  noText: true, needImg: true },
  jpg:  { sel: '.pv-image img',            name: '图片',                  noText: true, needImg: true },
  jpeg: { sel: '.pv-image img',            name: '图片',                  noText: true, needImg: true },
  gif:  { sel: '.pv-image img',            name: '图片',                  noText: true, needImg: true },
  webp: { sel: '.pv-image img',            name: '图片',                  noText: true, needImg: true },
  wav:  { sel: '.pv-media audio',          name: '音频播放器',            noText: true, needDirect: true, needDur: true },
  mp3:  { sel: '.pv-media audio',          name: '音频播放器',            noText: true, needDirect: true, needDur: true },
  mp4:  { sel: '.pv-media video',          name: '视频播放器',            noText: true, needDirect: true, needDur: true },
  txt:  { sel: '.pv-text-body',            name: '文本（行号槽 + 正文）',  needText: true },
  zip:  { sel: '.pv-zip-list li',          name: '压缩包内容清单',         needText: true },
  doc:  { sel: '.pv-filecard',             name: '旧版 .doc 说明卡片',     needText: true },
  xls:  { sel: '.pv-filecard',             name: '旧版 .xls 说明卡片',     needText: true },
  ppt:  { sel: '.pv-filecard',             name: '旧版 .ppt 说明卡片',     needText: true },
};

/* 「扩展名对、内容坏」的样本（上传时选错文件 / 传输中断）：
   要求**优雅降级** —— 舞台出现 `.pv-empty` 且带人话提示，
   而不是一个裂图图标、浏览器自带的报错页、或静默空白。
   这类样本走的是和正常样本**完全不同**的分支，必须单独断言。 */
const BROKEN_RE = /^broken\./;

/* 针对特定样本的内容断言：光「有行 / 有字」不够，要证明**中文没乱码**。
   GBK 的 CSV 若被按 UTF-8 硬解，首格会变成「瀛﹀彿」这种乱码 —— 必须比字面值。
   这是「编码探测」在真实应用里唯一能被证伪的判据。 */
const CONTENT_ASSERT = {
  'sample-gbk.csv': { sel: '.pv-sheet-table tbody tr td', equals: '学号' },
  'sample-gbk.txt': { sel: '.pv-text-body', contains: '分区容错性三者不可兼得' },
  // 大表：文案要写明「共 5000 行」；首屏只画 2000 行，但点「显示更多」必须能看到**全部 5000 行**
  'sample-big.xlsx': {
    sel: '.pv-sheet-note', contains: '共 5000 行',
    rows: 2000, moreClicks: 2, moreRows: 5000,
  },
  // 「内容齐全」的 docx：图片 / 页眉 / 页脚 / 脚注 / 尾注 / 文本框**都不在 document.xml 的文本节点里**
  'sample-rich.docx': {
    sel: '.docx-img', nat: true,
    alsoHas: ['分布式系统与共识算法 · 课程讲义', '第 1 页 · 教务处制', '脚注与尾注',
              '出自《Designing', '延伸阅读', '文本框里的内容也要能看到'],
  },
  // pptx 同理：图片只有引用，表格挂在 graphicFrame 下，备注在 notesSlides 下
  'sample-rich.pptx': {
    sel: '.pv-slide-pics img', nat: true,
    alsoHas: ['层次', '职责', '业务逻辑', '为什么要分层'],
  },
};

(async () => {
  if (!CHROME) { console.error('FATAL: 找不到 Chrome / Edge'); process.exit(1); }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cfp-'));
  const proc = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run',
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
      else if (m.method === 'Runtime.exceptionThrown') { errs.push(m.params.exceptionDetails.exception?.description || 'err'); }
      else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') { errs.push('console: ' + (m.params.args || []).map((a) => a.value || a.description || '').join(' ')); }
    });
    const send = (method, params) => new Promise((resolve, reject) => { const i = ++id; pend.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params: params || {} })); });
    const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval'); return r.result.value; };

    await Promise.all([send('Page.enable'), send('Runtime.enable')]);
    if (!COOKIE || COOKIE === true) { console.error('FATAL: 缺少 --cookie=pbl_session=xxx'); process.exit(1); }
    const token = COOKIE.split('=').slice(1).join('=');
    if (!token) { console.error('FATAL: --cookie 解析出空 token（别写成 `TOK=x node ... --cookie="pbl_session=$TOK"`）'); process.exit(1); }
    await send('Network.setCookie', { name: 'pbl_session', value: token, domain: '127.0.0.1', path: '/' });
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: URL_ });
    await sleep(9000);

    console.log('\n══════════════════════════════════════════');
    console.log(' 存入资料阅读器验收');
    console.log('══════════════════════════════════════════');

    // 手动上传的条目 id 形如 FILE-<archiveId>；切到「全部学期 / 全部归档资料」确保都在列表里
    await ev("(function(){var s=document.querySelector('#semesterCardGrid [data-sem=\"ALL\"]');if(s)s.click();})()");
    await sleep(500);
    await ev("(function(){var c=document.querySelector('[data-cat=\"ALL\"]');if(c)c.click();})()");
    await sleep(600);

    const items = await ev("Array.from(document.querySelectorAll('#gridWrapper [data-id]'))" +
      ".filter(function(e){return /^FILE-/.test(e.dataset.id);})" +
      ".map(function(e){var card=e.querySelector('[data-preview]');" +
      "return {id:e.dataset.id, name:(e.querySelector('h4')||e.querySelector('.card-title')||{}).textContent||''};})");

    if (!items.length) {
      bad('页面上没有找到手动上传的条目（FILE-*）—— 先上传几个文件再跑');
    } else {
      console.log('  共 ' + items.length + ' 个上传条目\n');
    }

    for (const it of items) {
      const ext = (String(it.name).toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || '';
      const exp = EXPECT[ext];
      const isBroken = BROKEN_RE.test(it.name);
      // 坏文件期望的是**错误卡片**，不是正常阅读器
      const sel = isBroken ? '.pv-empty' : (exp ? exp.sel : '.pv-filecard');
      const errBefore = errs.length;
      await ev("(function(){var x=document.getElementById('previewClose');if(x&&!document.getElementById('previewModal').classList.contains('is-hidden'))x.click();})()");
      await sleep(120);
      await ev("(function(){var t=document.querySelector('#gridWrapper [data-id=\"" + it.id + "\"] [data-preview]');if(t)t.click();})()");
      // 图片的 onerror 是异步事件，要留够时间才会翻成错误卡片
      await sleep(isBroken ? 1900 : (ext === 'pdf' ? 2200 : 1100));

      const r = await ev("(function(){var el=document.querySelector('" + sel + "');" +
        "var st=document.getElementById('previewStage');" +
        "return {open:!document.getElementById('previewModal').classList.contains('is-hidden')," +
        "found:!!el, w:el?el.getBoundingClientRect().width:0, h:el?el.getBoundingClientRect().height:0," +
        "txt:el?(el.innerText||'').trim().length:0," +
        // iframe / img / audio / video 的 src 都读一遍；blob: 前缀证明走的是 fetch→Blob→objectURL
        "src:el&&el.src?String(el.src).slice(0,5):''," +
        // 图片要 naturalWidth>0 才算**真的解码出来了**（元素在但图裂了也算 0）
        "nat:el&&el.naturalWidth?el.naturalWidth:0," +
        // 媒体走**直连下载地址**（子资源，disposition 拦不住），所以这里查 http: 而不是 blob:
        "dur:el&&isFinite(el.duration)?Math.round(el.duration*10)/10:0," +
        "badge:(document.getElementById('previewBadge')||{}).textContent||''," +
        "stageText:(st?st.innerText:'').slice(0,60).replace(/\\n/g,' | ')};})()");

      const newErr = errs.slice(errBefore);
      const textOk = exp && exp.noText ? true : r.txt > 0;
      const blobOk = exp && exp.needBlob ? r.src === 'blob:' : true;
      const imgOk = exp && exp.needImg ? r.nat > 0 : true;
      // 直连地址（http:）+ 真的解出了时长 —— 后者才能证明浏览器**确实从直连地址加载成功**
      // ⚠️ r.src 是 String(el.src).slice(0,5)，含冒号 —— 比的是 'http:' 不是 'http'
      const directOk = exp && exp.needDirect ? r.src === 'http:' : true;
      const durOk = exp && exp.needDur ? r.dur > 0 : true;

      // 特定样本的内容断言（编码 / 截断 / **图片有没有丢** / 关键文字在不在）
      let contentOk = true, contentMsg = '';
      const ca = CONTENT_ASSERT[it.name];
      if (ca) {
        if (ca.equals !== undefined || ca.contains !== undefined) {
          const got = await ev("(function(){var e=document.querySelector('" + ca.sel + "');" +
            "return e?(e.innerText||'').trim():'';})()");
          contentOk = ca.equals !== undefined ? got === ca.equals : got.indexOf(ca.contains) >= 0;
          contentMsg += ca.equals !== undefined
            ? ' 首格="' + String(got).slice(0, 16) + '"'
            : ' 含「' + ca.contains.slice(0, 10) + '」=' + contentOk;
        }
        // 断言渲染出来的行数（首屏分批是否生效）
        if (ca.rows !== undefined) {
          const n = await ev("document.querySelectorAll('.pv-sheet-table tbody tr').length");
          contentOk = contentOk && n === ca.rows;
          contentMsg += ' 首屏行数=' + n;
        }
        // 点若干次「显示更多」，断言最终能看到全部行 —— 这才叫「内容够得着」
        if (ca.moreClicks) {
          for (let i = 0; i < ca.moreClicks; i++) {
            await ev("(function(){var b=document.getElementById('pvSheetMore');if(b)b.click();})()");
            await sleep(220);
          }
          const n2 = await ev("document.querySelectorAll('.pv-sheet-table tbody tr').length");
          const btnGone = await ev("!document.getElementById('pvSheetMore')");
          contentOk = contentOk && n2 === ca.moreRows && btnGone;
          contentMsg += ' 点' + ca.moreClicks + '次后行数=' + n2 + (btnGone ? '（按钮已消失）' : '（按钮还在 ✗）');
        }
        // 断言图片**真的解码出来了**（元素在但图裂了 naturalWidth 也是 0）
        if (ca.nat) {
          const n = await ev("(function(){var e=document.querySelector('" + ca.sel + "');" +
            "return e&&e.naturalWidth?e.naturalWidth:0;})()");
          contentOk = contentOk && n > 0;
          contentMsg += ' 图片宽=' + n + 'px';
        }
        // 断言舞台上出现了这些文字（页眉 / 页脚 / 脚注之类容易被静默丢掉的块）
        if (ca.alsoHas) {
          const stageTxt = await ev("(function(){var s=document.getElementById('previewStage');" +
            "return s?(s.innerText||''):'';})()");
          const miss = ca.alsoHas.filter(function (s) { return stageTxt.indexOf(s) < 0; });
          contentOk = contentOk && !miss.length;
          contentMsg += ' 缺失块=' + (miss.length ? miss.join('/') : '无');
        }
      }

      const pass = isBroken
        ? (r.open && r.found && r.txt > 10 && newErr.length === 0)
        : (r.open && r.found && r.w > 0 && r.h > 0 && textOk && blobOk && imgOk && directOk && durOk && contentOk && newErr.length === 0);
      if (!pass) code = 1;
      const label = (it.name || it.id).padEnd(22);
      if (isBroken) {
        console.log('  ' + (pass ? '✓' : '✗') + ' ' + label + ' 优雅降级为错误卡片' +
          '  [提示 ' + r.txt + ' 字]' +
          (newErr.length ? '  错误: ' + newErr[0].slice(0, 110) : '') +
          (!pass ? '  舞台: ' + r.stageText : ''));
      } else if (exp) {
        console.log('  ' + (pass ? '✓' : '✗') + ' ' + label + ' ' + exp.name +
          '  [' + Math.round(r.w) + '×' + Math.round(r.h) +
          (exp.needImg ? ' natural=' + r.nat + 'px'
                       : exp.noText ? ' src=' + (r.src || '—') + (exp.needDur ? ' 时长=' + r.dur + 's' : '')
                                    : ' 字符=' + r.txt) + ']' +
          contentMsg +
          (newErr.length ? '  错误: ' + newErr[0].slice(0, 110) : '') +
          (!pass ? '  舞台: ' + r.stageText : ''));
      } else {
        console.log('  ' + (pass ? '✓' : '✗') + ' ' + label + ' （.txt/.csv 之外的未知类型）徽标=' + r.badge +
          (newErr.length ? '  错误: ' + newErr[0].slice(0, 110) : ''));
      }
    }

    // 覆盖度检查：EXPECT 里有一堆同义词（xls/csv 都是表格、jpg/png 都是图片…），
    // 要求全上传不现实 —— 只要求每种**阅读器**至少被一个代表扩展名验到。
    const REQUIRED = ['pdf', 'xlsx', 'docx', 'pptx', 'png', 'wav', 'txt', 'zip', 'doc'];
    const seen = new Set(items.map((x) => (String(x.name).toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1]));
    const missing = REQUIRED.filter((k) => !seen.has(k));
    console.log('');
    if (missing.length) bad('缺少这些类型的样本，未验到：' + missing.join(', '));
    else ok('PDF / 表格 / Word / PowerPoint / 图片 / 音频 / 文本 / 旧版格式卡片 / 兜底卡片 —— 九种路径都已验到');

    console.log('\n' + (code === 0 ? '全部通过 ✓' : '存在失败 ✗') + '\n');
  } catch (e) {
    bad('异常：' + (e && e.message ? e.message : e));
  } finally {
    try { if (ws) ws.close(); } catch (e) { /* ignore */ }
    try { proc.kill(); } catch (e) { /* ignore */ }
  }
  process.exit(code);
})();
