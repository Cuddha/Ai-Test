#!/usr/bin/env node
/**
 * 解析器单测：把 resource-vault.js 里的「ZIP 读取 + xlsx/docx/csv 解析」那段代码
 * 抽出来，丢进**真实 Chromium**（headless，走 CDP）里跑，喂真实 OOXML 样本，比对结果。
 *
 * 覆盖：ZIP 中央目录解析 / deflate-raw 解压 / 共享字符串（含富文本 run 拼接、<rPh> 注音剔除）/
 *      inlineStr / 稀疏单元格补空 / docx 标题与列表与表格 / CSV 的 BOM 与引号转义。
 *
 * 为什么不用 Node 直接跑：解析器依赖浏览器的 DOMParser / DecompressionStream / Blob.stream()，
 * Node 里没有 DOMParser，用 polyfill 测等于测了个假的。
 *
 * 用法： node tools/check-parsers.js
 * 样本缺失时会自动调 tools/mk_parsers_fixtures.py 生成。
 */
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'teacher-dist-redesign/js/resource-vault.js');
const FIX = path.join(__dirname, 'parsers-fixtures');

const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => fs.existsSync(p));

const PORT = 9700 + (process.pid % 60);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let code = 0;
const ok = (m) => console.log('  ✓ ' + m);
const bad = (m) => { console.log('  ✗ ' + m); code = 1; };

/* 样本不存在就现场生成 —— 免得第一次 clone 的人卡在「找不到 sample.xlsx」 */
function ensureFixtures() {
  const need = ['sample.xlsx', 'sample.docx', 'sample.csv', 'sample.pptx', 'sample-gbk.csv',
                'sample-gbk.txt', 'sample.zip', 'sample-gbk.zip', 'broken.zip', 'sample-big.xlsx',
                'sample-rich.docx', 'sample-rich.pptx'];
  if (need.every((n) => fs.existsSync(path.join(FIX, n)))) return;
  console.log('（样本缺失，正在生成…）');
  const r = spawnSync('python', [path.join(__dirname, 'mk_parsers_fixtures.py')], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('生成样本失败，请手动运行 tools/mk_parsers_fixtures.py');
}

/* 抽出待测代码：从命名空间/变量声明起，到「各预览器」之前。
   起点选在这里而不是 ZIP 读取器那行 —— 这样 NS_REL / NS_W 用的是**真实声明**，
   测试脚手架不必自己复制一份常量（复制过就会漏掉 NS_W）。 */
function extractParsers() {
  const src = fs.readFileSync(SRC, 'utf8');
  const a = src.indexOf("var NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';");
  const b = src.indexOf('/* ---------- 各预览器 ---------- */');
  if (a < 0 || b < 0 || b <= a) throw new Error('找不到解析器代码段（标记被改动过？）');
  return src.slice(a, b);
}

const b64 = (p) => fs.readFileSync(p).toString('base64');

(async () => {
  if (!CHROME) { console.error('FATAL: 找不到 Chrome / Edge'); process.exit(1); }
  ensureFixtures();
  const parsers = extractParsers();
  const files = {
    xlsx: b64(path.join(FIX, 'sample.xlsx')),
    docx: b64(path.join(FIX, 'sample.docx')),
    csv: b64(path.join(FIX, 'sample.csv')),
    pptx: b64(path.join(FIX, 'sample.pptx')),
    gbkCsv: b64(path.join(FIX, 'sample-gbk.csv')),
    gbkTxt: b64(path.join(FIX, 'sample-gbk.txt')),
    zip: b64(path.join(FIX, 'sample.zip')),
    gbkZip: b64(path.join(FIX, 'sample-gbk.zip')),
    brokenZip: b64(path.join(FIX, 'broken.zip')),
    bigXlsx: b64(path.join(FIX, 'sample-big.xlsx')),
    docxRich: b64(path.join(FIX, 'sample-rich.docx')),
    pptxRich: b64(path.join(FIX, 'sample-rich.pptx')),
  };

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pvparse-'));
  const proc = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run',
    '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });

  let ws;
  try {
    for (let i = 0; i < 80; i++) {
      try { const r = await fetch('http://127.0.0.1:' + PORT + '/json/version'); if (r.ok) break; } catch (e) { /* wait */ }
      await sleep(250);
    }
    const t = await (await fetch('http://127.0.0.1:' + PORT + '/json/new?about:blank', { method: 'PUT' })).json();
    ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
    });

    let id = 0; const pend = new Map();
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pend.has(m.id)) {
        const p = pend.get(m.id); pend.delete(m.id);
        m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
      }
    });
    const send = (method, params) => new Promise((resolve, reject) => {
      const i = ++id; pend.set(i, { resolve, reject });
      ws.send(JSON.stringify({ id: i, method, params: params || {} }));
    });
    const ev = async (expr) => {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval failed');
      return r.result.value;
    };

    await send('Runtime.enable');

    // 注入：esc 桩 + NS_REL + 抽出的解析器 + 跑三种格式
    const script = `
      (function () {
        function esc(s) {
          return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        }
        var NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        ${parsers}        var F = ${JSON.stringify(files)};
        function u8(b) { var s = atob(b), a = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; }
        var out = {};
        // 图片的 bytes 是 Uint8Array，直接 returnByValue 会序列化成一坨下标对象 —— 只回摘要
        function imgSummary(m) {
          var o = {};
          Object.keys(m).forEach(function (k) { o[k] = { mime: m[k].mime, size: m[k].bytes.length }; });
          return o;
        }
        return Promise.all([
          parseXlsx(u8(F.xlsx).buffer).then(function (r) { out.xlsx = r; }),
          parseDocx(u8(F.docx).buffer).then(function (d) { out.docx = d; }),
          parsePptx(u8(F.pptx).buffer).then(function (d) { out.pptx = d; }),
          parseDocx(u8(F.docxRich).buffer).then(function (d) {
            out.docxRich = { html: d.html, header: d.header, footer: d.footer,
                             footnotes: d.footnotes, comments: d.comments,
                             images: imgSummary(d.images) };
          }),
          parsePptx(u8(F.pptxRich).buffer).then(function (d) {
            out.pptxRich = { slides: d.slides, images: imgSummary(d.images) };
          }),
          parseXlsx(u8(F.bigXlsx).buffer).then(function (r) { out.bigXlsx = r; }),
          Promise.resolve().then(function () {
            out.csv = parseCsv(new TextDecoder().decode(u8(F.csv)));
            // 编码探测：GBK 的 CSV / TXT 必须被判成 GBK 并解出正常中文
            var gc = decodeText(u8(F.gbkCsv));
            out.gbkCsv = { enc: gc.enc, rows: parseCsv(gc.text).sheets[0].rows };
            out.gbkTxt = decodeText(u8(F.gbkTxt));
            // 反证：GBK 字节用严格 UTF-8 解**应当失败**，否则这份样本没测到点子上
            try { new TextDecoder('utf-8', { fatal: true }).decode(u8(F.gbkCsv)); out.gbkIsStrictUtf8 = true; }
            catch (e) { out.gbkIsStrictUtf8 = false; }
            // zip 目录：只读中央目录、不解压
            out.zip = listZip(u8(F.zip).buffer).map(function (e) { return e.name; }).sort();
            out.gbkZip = listZip(u8(F.gbkZip).buffer).map(function (e) { return e.name; }).sort();
            try { listZip(u8(F.brokenZip).buffer); out.brokenZipThrew = false; }
            catch (e) { out.brokenZipThrew = true; }
          })
        ]).then(function () { return out; });
      })()
    `;

    console.log('\n══════════════════════════════════════════');
    console.log(' 解析器真机单测（Chromium）');
    console.log('══════════════════════════════════════════');

    const r = await ev(script);

    /* ---- xlsx ---- */
    const expectXlsx = [
      ['姓名', '科目', '分数'],
      ['张三', '数学', '95'],
      ['李四', '科目', '88.5'],
      ['王五', '', '72'],
    ];
    if (r.xlsx.sheets.length === 2) ok('xlsx：解出 2 个工作表'); else bad('xlsx：工作表数 = ' + r.xlsx.sheets.length);
    if (r.xlsx.sheets[0].name === '成绩表') ok('xlsx：sheet 名「成绩表」'); else bad('xlsx：sheet 名 = ' + r.xlsx.sheets[0].name);
    const j = JSON.stringify(r.xlsx.sheets[0].rows);
    if (j === JSON.stringify(expectXlsx)) ok('xlsx：成绩表内容正确（含富文本拼接 / inlineStr / 稀疏列补空）');
    else bad('xlsx：成绩表内容不符\n      实得 ' + j + '\n      期望 ' + JSON.stringify(expectXlsx));
    if (JSON.stringify(r.xlsx.sheets[1].rows[1]) === JSON.stringify(['2026001', '一班'])) ok('xlsx：第二个工作表内容正确');
    else bad('xlsx：第二个工作表 = ' + JSON.stringify(r.xlsx.sheets[1].rows));

    /* ---- docx ---- */
    const expectDocx = '<h1 class="docx-title">课程教学大纲</h1><h1>第一章 绪论</h1>' +
      '<p>本课程介绍<strong>核心概念</strong>与应用。</p><p>这行不加粗。</p>' +
      '<ul><li>掌握基本方法</li><li>完成实验报告</li></ul>' +
      '<table><tr><th>项目</th><th>权重</th></tr><tr><td>平时</td><td>40%</td></tr></table>' +
      '<h2>1.1 背景</h2>';
    if (r.docx.html === expectDocx) ok('docx：标题 / 段落 / 加粗 / 列表合并 / 表格 全部正确');
    else bad('docx：输出不符\n      实得 ' + JSON.stringify(r.docx.html) + '\n      期望 ' + JSON.stringify(expectDocx));

    /* ---- pptx ---- */
    const expectPptx = [
      { title: '第一章 绪论', lines: ['分布式系统的核心概念', 'CAP 定理与取舍'], pics: [], table: [], notes: '' },
      { title: '本页没有标题占位符', lines: ['第一行会被当作标题'], pics: [], table: [], notes: '' },
      { title: '第十章 总结', lines: ['一致性协议对比', '复习重点与作业'], pics: [], table: [], notes: '' },
    ];
    const jp = JSON.stringify(r.pptx.slides);
    if (jp === JSON.stringify(expectPptx)) {
      ok('pptx：标题占位符识别 / 段内 run 拼接 / 无标题版式兜底 / **按数字排序**（1,2,10 而非 1,10,2）全对');
    } else {
      bad('pptx：输出不符\n      实得 ' + jp + '\n      期望 ' + JSON.stringify(expectPptx));
    }

    /* ---- 「内容齐全」的 docx：图片 / 页眉 / 页脚 / 脚注一个都不能少 ---- */
    // 这四样都**不在** document.xml 的文本节点里，只靠 <w:t> 解析会全部消失。
    const rich = r.docxRich;
    const richImg = Object.keys(rich.images);
    if (richImg.length === 1 && rich.images[richImg[0]].mime === 'image/png' && rich.images[richImg[0]].size > 100) {
      ok('docx-rich：内嵌图片按 rId 取到了（' + richImg[0] + ' → image/png，' + rich.images[richImg[0]].size + ' 字节）');
    } else {
      bad('docx-rich：图片没取到 ' + JSON.stringify(richImg));
    }
    if (rich.html.indexOf('\u0000IMG:' + richImg[0] + '\u0000') >= 0) {
      ok('docx-rich：正文里落了图片占位符（由预览器换成 blob URL）');
    } else {
      bad('docx-rich：正文里没有图片占位符');
    }
    if (rich.header.indexOf('分布式系统与共识算法 · 课程讲义') >= 0) ok('docx-rich：页眉解析正确');
    else bad('docx-rich：页眉丢失 —— ' + JSON.stringify(rich.header));
    if (rich.footer.indexOf('第 1 页 · 教务处制') >= 0) ok('docx-rich：页脚解析正确');
    else bad('docx-rich：页脚丢失 —— ' + JSON.stringify(rich.footer));
    const fns = (rich.footnotes || []).filter(function (f) { return f.kind === '脚注'; });
    if (fns.length === 1 && fns[0].text.indexOf('Designing Data-Intensive') > 0) {
      ok('docx-rich：脚注解析正确（正文里还有 <sup> 引用标记）');
    } else {
      bad('docx-rich：脚注丢失 —— ' + JSON.stringify(rich.footnotes));
    }
    if (rich.html.indexOf('docx-fn') >= 0) ok('docx-rich：正文里的脚注引用渲染成了上标');
    else bad('docx-rich：正文里没有脚注引用标记');
    // 文本框：文字在 <wps:txbx><w:txbxContent> 里，不是普通段落
    if (rich.html.indexOf('文本框里的内容也要能看到') >= 0) ok('docx-rich：文本框里的文字也解析到了');
    else bad('docx-rich：文本框内容丢失 —— ' + JSON.stringify(rich.html.slice(0, 200)));
    // 尾注：正文里输出了 [id] 标记，就**必须**有对应的尾注正文，否则是悬空引用
    const ends = (rich.footnotes || []).filter(function (f) { return f.kind === '尾注'; });
    if (ends.length === 1 && ends[0].text.indexOf('延伸阅读') > 0) {
      ok('docx-rich：尾注解析正确（不是悬空引用）');
    } else {
      bad('docx-rich：尾注丢失或悬空 —— ' + JSON.stringify(rich.footnotes));
    }
    // 行内公式：<m:oMath> 是 <w:p> 的直接子节点，不在 <w:r> 里
    if (rich.html.indexOf('docx-eq') >= 0 && rich.html.indexOf('一致性') >= 0 &&
        rich.html.indexOf('分区容错性') >= 0) {
      ok('docx-rich：行内公式解析到了（OMML 文字没丢，分式补了 /）');
    } else {
      bad('docx-rich：公式丢失或不全 —— ' + JSON.stringify(rich.html.slice(0, 260)));
    }
    // 批注：正文里只有锚点，正文在 word/comments.xml
    if ((rich.comments || []).length === 1 && rich.comments[0].text.indexOf('时序图') > 0 &&
        rich.comments[0].author === '李老师') {
      ok('docx-rich：批注解析正确（含作者）');
    } else {
      bad('docx-rich：批注丢失 —— ' + JSON.stringify(rich.comments));
    }
    if (rich.html.indexOf('docx-cmt') >= 0) ok('docx-rich：正文里的批注锚点渲染成了上标');
    else bad('docx-rich：正文里没有批注锚点');

    /* ---- 「内容齐全」的 pptx：图片 / 表格 / 演讲者备注 ---- */
    const rp = r.pptxRich;
    const rpImg = Object.keys(rp.images);
    if (rp.slides[0].pics.length === 1 && rpImg.length === 1 && rp.images[rpImg[0]].mime === 'image/png') {
      ok('pptx-rich：幻灯片里的图片取到了（' + rp.slides[0].pics[0] + '，' + rp.images[rpImg[0]].size + ' 字节）');
    } else {
      bad('pptx-rich：图片没取到 slides[0].pics=' + JSON.stringify(rp.slides[0].pics) + ' images=' + JSON.stringify(rpImg));
    }
    if (rp.slides[0].title === '第一章 绪论') ok('pptx-rich：文字与图片共存（没有因为加了图片把文本弄丢）');
    else bad('pptx-rich：标题丢失 —— ' + JSON.stringify(rp.slides[0].title));
    // 表格挂在 <p:graphicFrame> 而不是 <p:sp>，只遍历 <p:sp> 会整块丢掉
    const tbl = rp.slides[0].table || [];
    if (tbl.length === 2 && tbl[0][0] === '层次' && tbl[0][1] === '职责' && tbl[1][1] === '业务逻辑') {
      ok('pptx-rich：表格解析正确（2 行 × 2 列，挂在 graphicFrame 下也没漏）');
    } else {
      bad('pptx-rich：表格丢失或串位 —— ' + JSON.stringify(tbl));
    }
    // 演讲者备注在 ppt/notesSlides/ 下，靠 rels 的 notesSlide 关系定位
    if ((rp.slides[0].notes || '').indexOf('为什么要分层') > 0) {
      ok('pptx-rich：演讲者备注解析正确');
    } else {
      bad('pptx-rich：备注丢失 —— ' + JSON.stringify(rp.slides[0].notes));
    }

    /* ---- 通用护栏：解析结果里不该出现字面量 "undefined" ----
       `out += f()` 里 f 在某条分支上 `return;`（而不是 return '' / continue），
       就会把字符串 "undefined" 拼进 HTML —— 这个坑**只在看图时才看得见**，
       断言不专门查就发现不了（真实发生过：docx 正文里冒出一行 undefined）。 */
    const leaky = [];
    if (rich.html.indexOf('undefined') >= 0) leaky.push('docx-rich.html');
    if (r.docx.html.indexOf('undefined') >= 0) leaky.push('docx.html');
    if (rp.slides.some(function (s) {
      return String(s.title).indexOf('undefined') >= 0 ||
        (s.lines || []).some(function (l) { return l.indexOf('undefined') >= 0; }) ||
        (s.table || []).some(function (row) {
          return row.some(function (c) { return c.indexOf('undefined') >= 0; });
        });
    })) leaky.push('pptx-rich.slides');
    if (leaky.length) bad('解析结果里漏出了字面量 undefined：' + leaky.join(', '));
    else ok('解析结果里没有字面量 undefined 泄漏（out += f() 的常见坑）');

    /* ---- csv ---- */
    const expectCsv = [['学号', '姓名', '备注'], ['2026001', '张三', '含逗号,和引号"的备注'], ['2026002', '李四', '普通备注']];
    const jc = JSON.stringify(r.csv.sheets[0].rows);
    if (jc === JSON.stringify(expectCsv)) ok('csv：去 BOM / 引号内逗号 / 双引号转义 全部正确');
    else bad('csv：输出不符\n      实得 ' + jc + '\n      期望 ' + JSON.stringify(expectCsv));

    /* ---- 编码探测（GBK）---- */
    if (r.gbkIsStrictUtf8) {
      bad('编码探测：样本竟然能被严格 UTF-8 解出来，这份 GBK 样本没有测到点子上');
    } else {
      ok('编码探测：GBK 样本确实不是合法 UTF-8（严格模式会抛，说明探测逻辑真的被触发了）');
    }
    const expectGbk = [['学号', '姓名', '备注'], ['2026001', '张三', '从 Excel 导出的 GBK 编码'], ['2026002', '李四', '普通备注']];
    if (r.gbkCsv.enc === 'GBK') ok('编码探测：GBK 的 CSV 被判成 GBK（不是硬按 UTF-8 解）');
    else bad('编码探测：GBK CSV 判定为 ' + r.gbkCsv.enc);
    const jg = JSON.stringify(r.gbkCsv.rows);
    if (jg === JSON.stringify(expectGbk)) ok('编码探测：GBK CSV 解出正确中文（「学号 / 张三」没有变成乱码）');
    else bad('编码探测：GBK CSV 内容不符\n      实得 ' + jg);
    if (r.gbkTxt.enc === 'GBK' && r.gbkTxt.text.indexOf('分区容错性三者不可兼得') > 0) {
      ok('编码探测：GBK 的 TXT 同样正确解出（长句无乱码）');
    } else {
      bad('编码探测：GBK TXT 异常 enc=' + r.gbkTxt.enc + ' 片段=' + String(r.gbkTxt.text).slice(0, 40));
    }

    /* ---- zip 目录（只读中央目录，不解压）---- */
    const expectZip = ['README.txt', '代码/raft_election.py', '数据/成绩表.csv',
                       '讲义/第一章 绪论.md', '讲义/第二章 CAP 定理.md'].sort();
    if (JSON.stringify(r.zip) === JSON.stringify(expectZip)) {
      ok('zip：列目录正确（含中文目录层级，5 个条目）');
    } else {
      bad('zip：目录不符\n      实得 ' + JSON.stringify(r.zip));
    }
    // 名字用 GBK 存、不置 UTF-8 标志位的包 —— 硬按 UTF-8 解会全变乱码
    const expectGbkZip = ['代码/示例.py', '说明.txt', '讲义/第一章 绪论.md'].sort();
    if (JSON.stringify(r.gbkZip) === JSON.stringify(expectGbkZip)) {
      ok('zip：GBK 文件名的包也解对了（老工具打的包不会声明 UTF-8 标志位）');
    } else {
      bad('zip：GBK 包目录不符\n      实得 ' + JSON.stringify(r.gbkZip));
    }
    if (r.brokenZipThrew) ok('zip：坏文件抛错而不是返回空目录（上层才能给出人话提示）');
    else bad('zip：坏文件竟然没抛错');

    /* ---- 大表：全部解析（上限 20000 未触发），行数信息要准确 ---- */
    const big = r.bigXlsx.sheets[0];
    if (big.totalRows === 5000) ok('大表：真实行数识别正确（totalRows=5000）');
    else bad('大表：totalRows=' + big.totalRows + '（应为 5000）');
    if (big.rows.length === 5000) ok('大表：5000 行全部解析出来了（解析闸门 20000，未触发 —— 内容要够得着）');
    else bad('大表：只解析出 ' + big.rows.length + ' 行（应为 5000）');
    if (big.rows[0] && big.rows[0][0] === '学号' && big.rows[4999] && big.rows[4999][1] === '学生5000') {
      ok('大表：首尾行内容正确（表头 + 第 5000 行）');
    } else {
      bad('大表：内容不符 首行=' + JSON.stringify(big.rows[0]) + ' 末行=' + JSON.stringify(big.rows[4999]));
    }

    console.log('\n' + (code === 0 ? '全部通过 ✓' : '存在失败 ✗') + '\n');
  } catch (e) {
    bad('异常：' + (e && e.message ? e.message : e));
  } finally {
    try { if (ws) ws.close(); } catch (e) { /* ignore */ }
    try { proc.kill(); } catch (e) { /* ignore */ }
  }
  process.exit(code);
})();
