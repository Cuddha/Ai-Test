#!/usr/bin/env node
/**
 * OOXML 文本覆盖度自查：**自动找出解析器漏掉了哪些内容**。
 *
 * 为什么需要它：docx / pptx 里的内容分散在十几个部件里（正文、页眉页脚、脚注尾注、文本框、
 * 表格、备注、媒体……），靠人一个个猜「还有啥没解析」既慢又容易漏 ——
 * 前几轮就是这么漏掉了文本框、尾注、pptx 表格和备注的。
 *
 * 做法：把包内**所有相关部件里的文本节点**抽出来，逐个检查解析结果里有没有。
 * 凡是「OOXML 里有、解析结果里没有」的，就是一处缺口。
 *
 * 注意几个**故意不算缺口**的情况（见 EXCLUDE）：
 *   · 图片等只有引用的内容（没有文本）
 *   · 域代码 / 页码这类程序生成的文本
 *
 * 用法：
 *   node tools/check-ooxml-coverage.js                      # 跑内置样本
 *   node tools/check-ooxml-coverage.js <file.docx> [more...] # 跑指定文件
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'teacher-dist-redesign/js/resource-vault.js');
const FIX = path.join(__dirname, 'parsers-fixtures');

const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => fs.existsSync(p));

const PORT = 9750 + (process.pid % 60);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let code = 0;
const ok = (m) => console.log('  ✓ ' + m);
const bad = (m) => { console.log('  ✗ ' + m); code = 1; };

/* 抽出解析器那段代码（和 check-parsers 同一套标记） */
function extractParsers() {
  const src = fs.readFileSync(SRC, 'utf8');
  const a = src.indexOf("var NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';");
  const b = src.indexOf('/* ---------- 各预览器 ---------- */');
  if (a < 0 || b < 0 || b <= a) throw new Error('找不到解析器代码段（标记被改动过？）');
  return src.slice(a, b);
}

(async () => {
  if (!CHROME) { console.error('FATAL: 找不到 Chrome / Edge'); process.exit(1); }

  const args = process.argv.slice(2).filter((x) => !x.startsWith('--'));
  const files = args.length
    ? args.map((p) => ({ name: path.basename(p), p: path.resolve(p) }))
    : ['sample-rich.docx', 'sample-rich.pptx', 'sample.docx', 'sample.pptx', 'sample.xlsx']
        .map((n) => ({ name: n, p: path.join(FIX, n) }))
        .filter((f) => fs.existsSync(f.p));

  if (!files.length) { console.error('FATAL: 没有可检查的文件'); process.exit(1); }
  const missingFixture = files.find((f) => !fs.existsSync(f.p));
  if (missingFixture) { console.error('FATAL: 文件不存在: ' + missingFixture.p); process.exit(1); }

  const parsers = extractParsers();
  const payload = {};
  files.forEach((f) => { payload[f.name] = fs.readFileSync(f.p).toString('base64'); });

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-'));
  const proc = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run',
    '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  let ws;
  try {
    for (let i = 0; i < 80; i++) { try { const r = await fetch('http://127.0.0.1:' + PORT + '/json/version'); if (r.ok) break; } catch (e) { /* wait */ } await sleep(250); }
    const t = await (await fetch('http://127.0.0.1:' + PORT + '/json/new?about:blank', { method: 'PUT' })).json();
    ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
    let id = 0; const pend = new Map();
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
    });
    const send = (method, params) => new Promise((resolve, reject) => { const i = ++id; pend.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params: params || {} })); });
    const ev = async (expr) => {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval failed');
      return r.result.value;
    };
    await send('Runtime.enable');

    const script = `
      (function () {
        function esc(s) { return String(s == null ? '' : s); }
        ${parsers}
        var F = ${JSON.stringify(payload)};
        function u8(b) { var s = atob(b), a = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; }
        // 把 HTML 拍平成纯文本（去标签 + 还原几个实体），好跟 OOXML 里的原文比
        function flat(h) {
          return String(h || '').replace(/<[^>]*>/g, ' ')
            .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ');
        }
        // 收集某个部件里所有文本节点，返回「部件名 :: 文本」的清单
        function texts(z, re) {
          var out = [];
          Object.keys(z).forEach(function (n) {
            if (!re.test(n)) return;
            var doc = parseXml(z[n]);
            byLocal(doc, 't').forEach(function (el) {
              var t = (el.textContent || '').trim();
              if (t) out.push({ part: n, text: t });
            });
          });
          return out;
        }

        var jobs = Object.keys(F).map(function (name) {
          var buf = u8(F[name]).buffer;
          var ext = name.split('.').pop().toLowerCase();
          if (ext === 'docx') {
            return unzipAll(buf).then(function (z) {
              return parseDocx(buf).then(function (d) {
                var produced = [flat(d.html), flat(d.header), flat(d.footer)]
                  .concat(d.footnotes.map(function (f) { return flat(f.text); }))
                  .concat((d.comments || []).map(function (c) { return flat(c.text); }))
                  .join('\\u0001');
                return { name: name, kind: 'docx',
                  items: texts(z, /^word\\/(document|header\\d*|footer\\d*|footnotes|endnotes|comments)\\.xml$/),
                  produced: produced };
              });
            });
          }
          if (ext === 'pptx') {
            return unzipAll(buf).then(function (z) {
              return parsePptx(buf).then(function (d) {
                var produced = d.slides.map(function (s) {
                  return [s.title].concat(s.lines)
                    .concat(s.table.map(function (row) { return row.join(' '); }))
                    .concat([s.notes]).join('\\u0001');
                }).join('\\u0001');
                return { name: name, kind: 'pptx',
                  items: texts(z, /^ppt\\/(slides\\/slide\\d+|notesSlides\\/notesSlide\\d+)\\.xml$/),
                  produced: produced };
              });
            });
          }
          return Promise.resolve({ name: name, kind: ext, items: [], produced: '' });
        });
        return Promise.all(jobs);
      })()
    `;

    const results = await ev(script);

    console.log('\n══════════════════════════════════════════════════════════');
    console.log(' OOXML 文本覆盖度自查（OOXML 里有、解析结果里没有 = 缺口）');
    console.log('══════════════════════════════════════════════════════════');

    for (const r of results) {
      if (r.kind !== 'docx' && r.kind !== 'pptx') { console.log('\n  — ' + r.name + '：非 docx/pptx，跳过'); continue; }
      console.log('\n  ' + r.name + '（' + r.kind + '，部件里共 ' + r.items.length + ' 个文本节点）');
      const miss = r.items.filter((x) => r.produced.indexOf(x.text) < 0);
      if (!miss.length) {
        ok('OOXML 里的文本节点**全部**出现在解析结果里');
      } else {
        // 同一段文字可能被拆成多个节点，按文本去重后报告，避免刷屏
        const seen = new Set();
        const uniq = miss.filter((m) => { if (seen.has(m.text)) return false; seen.add(m.text); return true; });
        bad('有 ' + uniq.length + ' 处文本没出现在解析结果里：');
        uniq.slice(0, 20).forEach((m) => console.log('      · [' + m.part + '] ' + m.text.slice(0, 40)));
        if (uniq.length > 20) console.log('      … 还有 ' + (uniq.length - 20) + ' 处');
      }
    }

    console.log('\n' + (code === 0 ? '全部覆盖 ✓' : '存在缺口 ✗') + '\n');
  } catch (e) {
    bad('异常：' + (e && e.message ? e.message : e));
  } finally {
    try { if (ws) ws.close(); } catch (e) { /* ignore */ }
    try { proc.kill(); } catch (e) { /* ignore */ }
  }
  process.exit(code);
})();
