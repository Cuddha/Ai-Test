#!/usr/bin/env node
/**
 * 一键跑全量回归。
 *
 * 为什么需要它：tools/ 下的检查脚本已经有十几个，调用约定还各不相同
 * （有的要 `<url> --cookie=`、有的不要 url、有的只要 url）。
 * 手工拼 `for` 循环的代价是真实发生过的：
 *   · 漏跑过 check-upload-ui / check-vault / check-integrated 这些**真回归**；
 *   · URL 少写 `#/course-resources` 哈希，落到别的路由，第一个界面「碰巧」还能过，
 *     第二个界面取 `#courseCardGrid` 直接 null 抛错 —— 报错位置和真正原因完全对不上。
 * 所以这里把「怎么调、要不要 cookie」固化成一张表，并加两道入口守卫。
 *
 * 用法：
 *   node tools/run-regressions.js [url] --cookie=pbl_session=xxx [--core] [--only=a,b]
 *
 *   --core      只跑核心项（快、无副作用）
 *   --only=...  只跑指定项（逗号分隔，名字不用带 check- 前缀也行）
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path');

const opt = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
  const [k, ...v] = a.replace(/^--/, '').split('=');
  return [k, v.join('=') || true];
}));
const positional = process.argv.slice(2).filter((x) => !x.startsWith('--'));
const URL_ = positional[0] || 'http://127.0.0.1:8326/#/course-resources';
/* 少数工具把传入的 URL 当「应用首页」用，需要根地址而不是带 hash 的资源页地址 */
const ROOT_URL = (() => { try { return new URL(URL_).origin + '/'; } catch (e) { return URL_; } })();
const COOKIE = opt.cookie || '';

/* 表驱动：needs 决定怎么调。extended 标记「慢 / 有副作用（会上传或下载文件）」。 */
const TOOLS = [
  { name: 'check-parsers',         needs: [],                 extended: false, what: '解析器真机单测（xlsx/docx/pptx/csv/zip/编码探测）' },
  { name: 'check-ooxml-coverage',  needs: [],                 extended: false, what: 'OOXML 文本覆盖度自查（自动找漏解析的内容）' },
  { name: 'check-demo',            needs: [],                 extended: false, what: '离线演示页 10 个标签' },
  { name: 'check-all-previews',    needs: ['url', 'cookie'],  extended: false, what: '所有课程的每个条目逐个开预览' },
  { name: 'check-interactions',    needs: ['url', 'cookie'],  extended: false, what: '页面交互（筛选/搜索/排序/视图）' },
  { name: 'check-export',          needs: ['url', 'cookie'],  extended: false, what: '导出面板与真实落盘' },
  { name: 'check-export-formats',  needs: ['url', 'cookie'],  extended: false, what: '各类型导出格式正确' },
  { name: 'check-viewers',         needs: ['url', 'cookie'],  extended: false, what: '各类阅读器渲染' },
  { name: 'check-viewer-interact', needs: ['url', 'cookie'],  extended: false, what: '阅读器内的交互（翻页/切 sheet）' },
  { name: 'check-file-previewers', needs: ['url', 'cookie'],  extended: false, what: '上传资料按类型预览 + 坏文件降级' },
  { name: 'scan-ui',               needs: ['url', 'cookie'],  extended: false, what: '12 个界面几何自检' },
  { name: 'check-integrated',      needs: ['url', 'cookie'],  url: 'root', extended: true, what: '并入 teacher-dist 后的菜单/路由/渲染' },
  { name: 'verify-export',         needs: ['url', 'cookie'],  extended: true,  what: '导出落盘可解析 + 未登录提示' },
  { name: 'check-upload',          needs: ['url', 'cookie'],  extended: true,  what: '走接口上传任意文件（含删除）' },
  { name: 'check-upload-ui',       needs: ['url', 'cookie'],  extended: true,  what: '走真实 UI 上传 + 按钮下载/删除' },
  { name: 'check-vault',           needs: ['url', 'cookie'],  extended: true,  what: '资源页自检（控制台/离线图标/交互）' },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // ── 入口守卫（这两条都是踩过的坑，别让它们安静地跑完）
  if (!/#\//.test(URL_)) {
    console.error('FATAL: URL 少了 SPA 的 hash 路由（应形如 http://host/#/course-resources）。');
    console.error('       少了它页面会落到别的路由，部分检查会「碰巧通过」，报错位置也会和真正原因对不上。');
    process.exit(1);
  }
  const token = COOKIE ? COOKIE.split('=').slice(1).join('=') : '';
  if (COOKIE && !token) {
    console.error('FATAL: --cookie 有值但解析出空 token。');
    console.error('       常见写法错误：`TOK=xxx node tools/... --cookie="pbl_session=$TOK"` ——');
    console.error('       前缀赋值不参与同一简单命令的展开，$TOK 是空串。token 赋值要单独一行。');
    process.exit(1);
  }

  let list = TOOLS;
  if (opt.core) list = list.filter((t) => !t.extended);
  if (opt.only) {
    const want = String(opt.only).split(',').map((s) => s.trim().replace(/^check-/, ''));
    list = TOOLS.filter((t) => want.indexOf(t.name.replace(/^check-/, '')) >= 0);
  }
  if (!list.length) { console.error('FATAL: 没有匹配到任何检查项'); process.exit(1); }

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' 全量回归 · ' + list.length + ' 项' + (opt.core ? '（核心）' : ''));
  console.log('══════════════════════════════════════════════════════════');

  const results = [];
  for (const t of list) {
    const file = path.join(__dirname, t.name + '.js');
    if (!fs.existsSync(file)) { results.push({ ...t, ok: false, note: '脚本不存在' }); console.log('  ✗ ' + t.name + '  脚本不存在'); continue; }
    const args = [file];
    // 少数工具要的是**应用根地址**（它把传入 URL 当首页来断言），不是资源页的哈希地址。
    // 传错的表现很隐蔽：第一个界面「碰巧」还能过，后面才炸。
    const toolUrl = t.url === 'root' ? ROOT_URL : URL_;
    if (t.needs.indexOf('url') >= 0) args.push(toolUrl);
    if (t.needs.indexOf('cookie') >= 0) args.push('--cookie=' + COOKIE);

    process.stdout.write('  … ' + t.name.padEnd(22));
    const t0 = Date.now();
    const r = spawnSync(process.execPath, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const out = (r.stdout || '') + (r.stderr || '');
    const secs = ((Date.now() - t0) / 1000).toFixed(0);

    // 失败判据：非零退出码 / FATAL / 输出里有 ✗
    const fatal = /FATAL/.test(out);
    const badLines = (out.match(/✗/g) || []).length;
    const ok = r.status === 0 && !fatal && badLines === 0;
    const note = fatal ? 'FATAL' : (badLines ? badLines + ' 项失败' : '无失败');
    results.push({ ...t, ok, note, secs });
    process.stdout.write('\r  ' + (ok ? '✓' : '✗') + ' ' + t.name.padEnd(22) +
      note.padEnd(12) + (secs + 's').padStart(5) + '   ' + t.what + '\n');
    await sleep(400);   // 让上一轮的 Chrome 进程彻底退干净，别互相抢端口
  }

  const failed = results.filter((x) => !x.ok);
  console.log('──────────────────────────────────────────────────────────');
  console.log(' ' + (results.length - failed.length) + '/' + results.length + ' 通过' +
    (failed.length ? '   失败：' + failed.map((f) => f.name).join(', ') : ''));
  console.log('══════════════════════════════════════════════════════════\n');
  process.exit(failed.length ? 1 : 0);
})();
