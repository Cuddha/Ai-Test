#!/usr/bin/env node
/**
 * 清理「预览器验收样本」。
 *
 * 为什么单独写一个：验收期间往课程里传了 20 个 sample-* / broken-* 文件，
 * 它们会一直混在资源页里。删用户数据必须**显式确认**，所以：
 *   · 默认**只列不删**（dry-run），看清了再加 --yes；
 *   · 只删 notes 命中指定标记的归档，绝不按文件名/大小之类模糊条件批量删；
 *   · 删完复核，确认真的没了。
 *
 * 用法：
 *   node tools/cleanup-upload-samples.js <url> --cookie=pbl_session=xxx            # 预览
 *   node tools/cleanup-upload-samples.js <url> --cookie=pbl_session=xxx --yes      # 真删
 *   node tools/cleanup-upload-samples.js <url> --cookie=pbl_session=xxx --notes=其他标记
 */
const positional = process.argv.slice(2).filter((x) => !x.startsWith('--'));
const opt = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
  const [k, ...v] = a.replace(/^--/, '').split('=');
  return [k, v.join('=') || true];
}));

const BASE = (() => {
  const u = positional[0] || 'http://127.0.0.1:8326/#/course-resources';
  try { return new URL(u).origin; } catch (e) { return 'http://127.0.0.1:8326'; }
})();
const COOKIE = opt.cookie || '';
const MARK = typeof opt.notes === 'string' ? opt.notes : '预览器验收样本';
const YES = opt.yes === true;

const token = COOKIE ? COOKIE.split('=').slice(1).join('=') : '';
if (!token) {
  console.error('FATAL: 需要 --cookie=pbl_session=xxx');
  console.error('       注意 token 赋值要单独一行，别写成 `TOK=x node ... --cookie="pbl_session=$TOK"`（$TOK 会是空串）。');
  process.exit(1);
}
const H = { Cookie: 'pbl_session=' + token };

const api = async (path, init) => {
  const r = await fetch(BASE + path, Object.assign({ headers: H }, init || {}));
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + (j.message || j.detail || ''));
  return j;
};

(async () => {
  const list = (await api('/api/v1/course/archive-files')).data || [];
  const targets = list.filter((f) => (f.notes || '').indexOf(MARK) >= 0);

  console.log('\n══════════════════════════════════════════════════════');
  console.log(' 清理归档：标记「' + MARK + '」');
  console.log('══════════════════════════════════════════════════════');
  console.log('  归档总数      : ' + list.length);
  console.log('  命中标记      : ' + targets.length);

  if (!targets.length) {
    console.log('\n  没有需要清理的内容 ✓\n');
    process.exit(0);
  }

  targets.forEach((f) => {
    console.log('    · id=' + String(f.id).padEnd(4) + ' ' + (f.courseName || f.courseCode || '?') +
      '  ' + f.fileName);
  });

  if (!YES) {
    console.log('\n  以上为**预览**，未删除任何文件。');
    console.log('  确认无误后加 --yes 真正执行：');
    console.log('    node tools/cleanup-upload-samples.js ' + (positional[0] || '<url>') +
      ' --cookie=pbl_session=*** --yes\n');
    process.exit(0);
  }

  console.log('\n  正在删除…');
  let okN = 0, failN = 0;
  for (const f of targets) {
    try {
      await api('/api/v1/course/archive-file?id=' + encodeURIComponent(f.id), { method: 'DELETE' });
      okN++;
      console.log('    ✓ 已删除 id=' + f.id + '  ' + f.fileName);
    } catch (e) {
      failN++;
      console.log('    ✗ 删除失败 id=' + f.id + '  ' + f.fileName + '  —— ' + e.message);
    }
  }

  // 复核：删完再拉一次列表，确认真的没了（不能只信删除接口的返回）
  const after = ((await api('/api/v1/course/archive-files')).data || []);
  const left = after.filter((f) => (f.notes || '').indexOf(MARK) >= 0);
  console.log('\n  删除 ' + okN + ' 项' + (failN ? '，失败 ' + failN + ' 项' : '') +
    '；复核后仍剩 ' + left.length + ' 项' + (left.length ? ' ✗' : ' ✓'));
  console.log('  归档总数 ' + list.length + ' → ' + after.length + '\n');
  process.exit(left.length ? 1 : 0);
})().catch((e) => { console.error('FATAL: ' + e.message); process.exit(1); });
