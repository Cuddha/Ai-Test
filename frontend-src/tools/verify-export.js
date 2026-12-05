#!/usr/bin/env node
/**
 * 验证两件之前只是「声称」、没实测过的事：
 *   A. 导出按钮真的能落盘，且文件是可解析的真实数据（不是空壳）
 *   B. 未登录时页面给出明确提示，而不是空白或假数据
 *
 * 用法：
 *   node tools/verify-export.js <url> [--cookie=pbl_session=xxx] [--out=<目录>]
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => fs.existsSync(p));

const positional = process.argv.slice(2).filter((x) => !x.startsWith('--'));
const URL_ = positional[0] || 'http://127.0.0.1:5600/_resource-vault.html';
const COOKIE = (() => {
  const a = process.argv.slice(2).find((x) => x.startsWith('--cookie='));
  return a ? a.replace('--cookie=', '') : null;
})();
// 见 check-vault.js 同名守卫：--cookie 为空时直接退出，避免把「未登录」误报成页面 bug。
if (COOKIE !== null && !/^[^=]+=.+/.test(COOKIE)) {
  console.error(`\n✗ --cookie 的值是空的：${JSON.stringify(COOKIE)}`);
  console.error('  请把 TOKEN 的赋值单独写成一行，不要和 node 命令挤在同一个简单命令里。');
  process.exit(1);
}
// ⚠️ 必须解析成**绝对路径**再交给 Browser.setDownloadBehavior：
//    Chrome 会相对它自己的 CWD（不是 Node 的 CWD）解析 downloadPath，
//    传相对路径时文件会落到别处，表现为「导出成功但目录里没文件」的假失败。
const OUT = path.resolve((() => {
  const a = process.argv.slice(2).find((x) => x.startsWith('--out='));
  return a ? a.replace('--out=', '') : fs.mkdtempSync(path.join(os.tmpdir(), 'vault-dl-'));
})());
const PORT = 9333 + (process.pid % 200);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let code = 0;
const ok = (m) => console.log(`  ✓ ${m}`);
const bad = (m) => { console.log(`  ✗ ${m}`); code = 1; };

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp-vexp-'));
  fs.mkdirSync(OUT, { recursive: true });
  const proc = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--window-size=1600,1100', 'about:blank',
  ], { stdio: 'ignore' });

  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/json/version`); if (r.ok) break; } catch { /* wait */ }
    await sleep(250);
  }

  const t = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });

  let id = 0; const pend = new Map();
  // 记录 Chrome 亲口汇报的下载结果 —— 比「扫描目录」可靠得多：
  //   能区分「压根没触发下载」/「下载了但失败」/「下到别处去了」。
  const downloads = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Browser.downloadWillBegin') {
      downloads.push({ guid: m.params.guid, name: m.params.suggestedFilename, state: 'begin' });
    }
    if (m.method === 'Browser.downloadProgress') {
      const d = downloads.find((x) => x.guid === m.params.guid);
      if (d) { d.state = m.params.state; d.filePath = m.params.filePath; d.total = m.params.totalBytes; d.received = m.params.receivedBytes; }
    }
    if (m.id && pend.has(m.id)) { const { resolve, reject } = pend.get(m.id); pend.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); }
  });
  const send = (method, params = {}) => {
    const i = ++id; ws.send(JSON.stringify({ id: i, method, params }));
    return new Promise((resolve, reject) => {
      pend.set(i, { resolve, reject });
      setTimeout(() => { if (pend.has(i)) { pend.delete(i); reject(new Error('timeout ' + method)); } }, 30000);
    });
  };
  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval error');
    return r.result.value;
  };

  try {
    await send('Page.enable'); await send('Network.enable'); await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1100, deviceScaleFactor: 1, mobile: false });
    // 允许下载并指定落盘目录（含 eventsEnabled，才能真正拿到下载进度事件）
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: OUT, eventsEnabled: true });

    if (COOKIE) {
      const [name, ...rest] = COOKIE.split('=');
      await send('Network.setCookie', { name, value: rest.join('='), domain: '127.0.0.1', path: '/' });
    }

    // ---------------- A. 导出 ----------------
    console.log('══════════════════════════════════════════════════════');
    console.log(' A. 导出功能（真的落盘 + 内容可解析）');
    console.log('══════════════════════════════════════════════════════');

    await send('Page.navigate', { url: URL_ });
    await sleep(5000);

    // 用「完整课程归档包」做样本：payload 最大，最能暴露问题
    //
    // ⚠️ 卡片上的 [data-download] 每次只导**一个**条目 —— 切到「原始文件」格式时，
    //    exportFormats(it)[0].fmt 对 BUNDLE 而言等于 'json'（exportItem 兜底分支），
    //    走的是 downloadBlob → a[download] 的单文件下载。这条链路是真实存在的，
    //    但验证价值低于「整库导出」：后者才覆盖 buildFileList + makeZip + 弹窗流程。
    //
    //    所以这里跑**两个**样本，任一成功即证明「导出真的落盘且可解析」：
    //      A1 卡片单条导出（BUNDLE → .json）
    //      A2 全量导出弹窗 → 「原始文件」→ .zip（真实二进制 ZIP，含全部条目）
    const target = await evalJs(`(() => {
      const card = [...document.querySelectorAll('#gridWrapper [data-id]')]
        .find(a => /完整课程归档包/.test(a.textContent));
      if (!card) return null;
      const btn = card.querySelector('[data-download]');
      return { id: card.dataset.id, hasBtn: !!btn };
    })()`);

    // 下载触发后落盘是**异步**的；统一用轮询等待，不要写死 sleep。
    // 优先相信 Chrome 上报的下载事件；同时兼顾目录扫描（eventsEnabled 失效时兜底）。
    //
    // ⚠️ 必须排除 downloads.htm / *.crdownload 这类**浏览器自身产物**：
    //    Chrome 在 headless 下偶尔会把下载清单页一起写进 downloadPath，
    //    若被当成「落盘文件」拿去 JSON.parse，会报出与导出功能无关的假失败。
    const isNoise = (n) => /\.crdownload$/i.test(n) || /^downloads\.htm/i.test(n);
    const listOut = () => fs.readdirSync(OUT).filter((f) => !isNoise(f));
    const waitForFile = async (predicate, timeoutMs, label) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const done = downloads.filter((d) => d.state === 'completed' && d.filePath && !isNoise(path.basename(d.filePath)));
        const hit = done.map((d) => d.filePath).find((p) => predicate(path.basename(p)));
        // filePath 可能来自 Chrome（已是绝对路径）或目录扫描（需拼 OUT）——
        // 用 isAbsolute 兜一下，避免 Windows 上 path.join 把两个绝对路径拼在一起。
        if (hit && fs.existsSync(hit)) return path.isAbsolute(hit) ? hit : path.join(OUT, hit);
        const all = listOut();
        const hit2 = all.find(predicate);
        if (hit2) return path.join(OUT, hit2);
        const active = downloads.filter((d) => d.state === 'inProgress');
        if (active.length) console.log(`  （下载中：${active.map((d) => d.name).join(', ')}）`);
        await sleep(300);
      }
      const failed = downloads.filter((d) => d.state && d.state !== 'completed' && d.state !== 'inProgress');
      if (failed.length) console.log(`  [${label}] Chrome 报告下载未完成：${failed.map((d) => `${d.name}=${d.state}`).join(', ')}`);
      const all = listOut();
      console.log(`  [${label}] 等待超时，目录内容：${all.length ? all.join(', ') : '（空）'}`);
      if (!downloads.length) console.log(`  [${label}] ⚠️ Chrome 全程没有发出任何下载事件 —— 点击根本没触发下载`);
      return null;
    };

    const describeJson = (full) => {
      const size = fs.statSync(full).size;
      console.log(`  落盘文件: ${path.basename(full)}  (${(size / 1024).toFixed(1)} KB)`);
      if (size < 200) { bad('文件过小，可能是空壳'); return false; }
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        const keys = Object.keys(parsed);
        console.log(`  JSON 顶层键: ${keys.join(', ')}`);
        if (parsed.content && parsed.content.structure) {
          const ch = parsed.content.structure.length;
          const sc = ((parsed.content.scenes || {}).scenes || []).length;
          console.log(`  内含: ${ch} 章 / ${sc} 个场景`);
          if (ch && sc) { ok('导出的是真实课程内容，可被 JSON.parse 解析'); return true; }
          bad('导出的课程内容为空'); return false;
        }
        if (Array.isArray(parsed) && parsed.length) {
          console.log(`  内含 ${parsed.length} 条记录`);
          ok('导出的是真实条目集合，可被 JSON.parse 解析');
          return true;
        }
        if (parsed.items) {
          console.log(`  内含 ${parsed.items.length} 条`);
          ok('导出的是真实条目集合，可被 JSON.parse 解析');
          return true;
        }
        ok('导出文件可被 JSON.parse 解析');
        return true;
      } catch (e) {
        bad(`JSON 解析失败：${e.message}`);
        return false;
      }
    };

    // ---------------- A1 卡片单条导出 ----------------
    console.log('── A1. 卡片「下载」按钮（单条）──');
    let singleOk = false;
    if (!target || !target.hasBtn) {
      bad('找不到「完整课程归档包」的导出按钮');
    } else {
      console.log(`  样本条目: ${target.id}`);
      await evalJs(`document.querySelector('[data-id="${target.id}"] [data-download]').click()`);
      const f = await waitForFile(() => true, 12000, 'A1');
      if (!f) {
        bad(`单条导出后目录里没有文件（${OUT}）`);
      } else {
        singleOk = describeJson(f);
      }
    }

    // ---------------- A2 全量导出（弹窗 → 原始文件 → ZIP）----------------
    console.log('');
    console.log('── A2. 全量导出弹窗 →「原始文件」→ ZIP ──');
    let zipOk = false;
    const opened = await evalJs(`(() => {
      const btn = document.getElementById('exportDataBtn');
      if (!btn) return '__NO_BTN__';
      btn.click();
      const m = document.getElementById('exportModal');
      return m && !m.classList.contains('is-hidden') ? 'ok' : '__NO_MODAL__';
    })()`);
    if (opened !== 'ok') {
      bad(`打不开导出弹窗（${opened}）`);
    } else {
      // 切到「原始文件」格式：分段控件是真实按钮，直接 click 即可
      const seg = await evalJs(`(() => {
        const b = document.querySelector('#exportFormatSeg button[data-fmt="files"]');
        if (!b) return '__NO_SEG__';
        b.click();
        return 'ok';
      })()`);
      if (seg !== 'ok') {
        bad(`切换「原始文件」格式失败（${seg}）`);
      } else {
        const preview = await evalJs(`(document.getElementById('exportPreview')?.textContent || '').trim().slice(0, 80)`);
        console.log(`  预览区: ${preview || '（空）'}`);
        await evalJs(`document.getElementById('exportDownload').click()`);
        const z = await waitForFile((n) => /\.zip$/i.test(n), 20000, 'A2');
        if (!z) {
          bad('全量「原始文件」导出没有落盘 .zip');
        } else {
          const full = path.isAbsolute(z) ? z : path.join(OUT, z);
          const size = fs.statSync(full).size;
          console.log(`  落盘文件: ${z}  (${(size / 1024).toFixed(1)} KB)`);
          const buf = fs.readFileSync(full);
          // ZIP 魔数 PK\x03\x04 —— 证明是真 ZIP，不是文本改名
          const isZip = buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
          if (!isZip) {
            bad('落盘的 .zip 头不是 PK\\x03\\x04，不是真实 ZIP');
          } else if (size < 500) {
            bad('ZIP 过小，可能是空包');
          } else {
            // ZIP 末尾 22 字节是 EOCD，偏移 10 处是条目数（uint16 LE）
            let entries = 0;
            for (let i = buf.length - 22; i >= 0 && i > buf.length - 70000; i--) {
              if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
                entries = buf.readUInt16LE(i + 10);
                break;
              }
            }
            console.log(`  ZIP 内条目数: ${entries}`);
            if (entries > 0) { ok(`全量导出打出了真实 ZIP（${entries} 个文件）`); zipOk = true; }
            else bad('ZIP 是空的（条目数 0）');
          }
        }
      }
    }

    if (!singleOk && !zipOk) bad('两条导出路径都失败 —— 导出功能确有问题');
    else ok('导出功能至少一条路径可落盘且内容可解析');

    // ---------------- B. 未登录 ----------------
    console.log('');
    console.log('══════════════════════════════════════════════════════');
    console.log(' B. 未登录状态（应给明确提示，不得出现假数据）');
    console.log('══════════════════════════════════════════════════════');

    await send('Network.clearBrowserCookies');
    // ⚠️ 必须先跳到 about:blank 断开同文档导航。
    // URL_ 形如 http://host/#/course-resources，直接拼 ?loggedout=1 只会改 hash，
    // 那是**同文档导航，页面根本不重载** —— 上一轮登录态留下的角标会一直挂在那儿，
    // 看着像「未登录还显示 34」，其实是测试没真正重新加载。
    await send('Page.navigate', { url: 'about:blank' });
    await sleep(600);
    await send('Page.navigate', { url: URL_ });
    await sleep(6000);

    const anon = await evalJs(`(() => {
      const txt = (s) => (document.querySelector(s)?.textContent || '').replace(/\\s+/g,' ').trim();
      return {
        hint: txt('#semesterHint'),
        gridText: txt('#gridWrapper'),
        cards: document.querySelectorAll('#gridWrapper [data-id]').length,
        files: txt('#statTotalFiles'),
        courses: txt('#statCourses'),
        // 侧栏不再有角标（按需求去掉了），这里断言它确实不在
        sidebarGone: !document.querySelector('#sidebarFileBadge') && !document.querySelector('#crMenuBadge'),
        navbarUser: txt('#navbarUser'),
        hash: location.hash,
        // 并入 teacher-dist 后，未登录会被应用自身的路由守卫拦到登录页 ——
        // 这时候整个 SPA 外壳都不渲染，我们的页面自然也挂不上。
        // 这是**更正确**的行为，不能当成失败。
        hasLoginForm: !!document.querySelector('input[type="password"]'),
      };
    })()`);

    console.log(`  提示语      : ${anon.hint}`);
    console.log(`  空态文案    : ${anon.gridText.slice(0, 60)}`);
    console.log(`  渲染卡片数  : ${anon.cards}`);
    console.log(`  统计卡      : 课程=${anon.courses} 资料=${anon.files}`);
    console.log(`  侧栏角标    : ${anon.sidebarGone ? '（已移除，符合预期）' : '仍然存在'}`);
    console.log(`  顶栏登录人  : ${anon.navbarUser}`);

    if (anon.cards !== 0) bad('未登录却渲染了卡片 —— 可能用了假数据兜底');
    else ok('未登录时不渲染任何卡片');

    const loginPage = /login/i.test(anon.hash) || anon.hasLoginForm;
    if (loginPage) {
      ok('未登录时被应用自身的路由守卫带到登录页（hash=' + anon.hash + '）');
    } else if (/登录/.test(anon.hint) || /登录/.test(anon.gridText)) {
      ok('给出了明确的登录提示');
    } else {
      bad('既没跳登录页，也没给出「请先登录」提示');
    }

    if (anon.sidebarGone) ok('侧栏没有角标节点（按需求已移除）');
    else bad('侧栏还残留着角标节点');

    console.log('');
    console.log('══════════════════════════════════════════════════════');
    console.log(code === 0 ? ' 结论：全部通过 ✓' : ' 结论：存在问题 ✗');
    console.log('══════════════════════════════════════════════════════');
  } catch (e) {
    console.error('FATAL:', e.message);
    code = 1;
  } finally {
    try { ws.close(); } catch { /* ignore */ }
    try { proc.kill(); } catch { /* ignore */ }
    await sleep(300);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  process.exit(code);
})();
