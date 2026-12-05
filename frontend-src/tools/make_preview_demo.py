# -*- coding: utf-8 -*-
"""生成一个自包含的预览演示页（不依赖后端、不依赖 Docker）。

为什么要它：真实应用跑在 Docker 里，而 Docker 起不来时没法验收。
这个页面把**真实解析器代码** + **真实样式表** + **真实样本**全内联进一个 HTML，
双击即可打开，看到的 Excel / Word / PPT / 文本 / 图片 / 音频 / PDF 阅读器效果和应用里一致。

样本统一由 tools/mk_parsers_fixtures.py 产出，这里只负责内联。

产物：frontend-src/_preview-demo/index.html
"""
import base64
import io
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mk_parsers_fixtures as fixtures  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SRC_JS = os.path.join(ROOT, 'teacher-dist-redesign/js/resource-vault.js')
CSS = os.path.join(ROOT, 'teacher-dist/css/course-resources.css')
VAULT = os.path.join(ROOT, 'teacher-dist/js/vendor/iconify-icons-vault.js')
RUNTIME = os.path.join(ROOT, 'teacher-dist/js/vendor/iconify-icon.min.js')
OUT = os.path.join(ROOT, '_preview-demo')


def read(path):
    with io.open(path, encoding='utf-8') as f:
        return f.read()


def extract_parsers():
    src = read(SRC_JS)
    a = src.index("var NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';")
    b = src.index('/* ---------- 各预览器 ---------- */')
    return src[a:b]


DEMO_JS = r"""
/* ===== 演示页渲染：markup 与应用里的预览器保持一致，样式表也是同一份 ===== */
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function b64ToU8(b) {
  var s = atob(b), a = new Uint8Array(s.length);
  for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
  return a;
}
function pvToolbar(html) { document.getElementById('tb').innerHTML = html; }
function setStage(html) { document.getElementById('stage').innerHTML = html; }
function showErr(e) {
  setStage('<div class="pv-empty"><b>无法预览</b><br>' + esc(e && e.message || e) + '</div>');
}

var FILES = window.__FILES__;
var urls = [];
function objUrl(blob) { var u = URL.createObjectURL(blob); urls.push(u); return u; }
function releaseAll() { urls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) {} }); urls = []; }

var PAGE_ROWS = 2000, MAX_COLS = 80;

function renderSheet(d, enc) {
  var sheets = (d.sheets || []).filter(function (s) { return (s.rows || []).length; });
  if (!sheets.length) return showErr(new Error('表格里没有可显示的数据'));
  var si = 0;
  var shown = PAGE_ROWS;              // 首屏画多少；「显示更多」每次加一批
  function draw() {
    var s = sheets[si], rows = s.rows || [], nCols = 0;
    rows.slice(0, shown).forEach(function (r) { if (r.length > nCols) nCols = r.length; });
    nCols = Math.min(nCols, MAX_COLS);
    var head = '<tr><th class="pv-corner"></th>';
    for (var c = 0; c < nCols; c++) head += '<th>' + colName(c) + '</th>';
    head += '</tr>';
    var body = '';
    var upTo = Math.min(rows.length, shown);
    for (var r = 0; r < upTo; r++) {
      var line = rows[r] || [];
      body += '<tr><th class="pv-rownum">' + (r + 1) + '</th>';
      for (var c2 = 0; c2 < nCols; c2++) {
        var v = line[c2] === undefined ? '' : String(line[c2]);
        var num = v !== '' && /^-?\d+(\.\d+)?$/.test(v.replace(/,/g, ''));
        body += '<td' + (num ? ' class="is-num"' : '') + '>' + esc(v) + '</td>';
      }
      body += '</tr>';
    }
    var tabs = sheets.length > 1 ? '<div class="pv-sheet-tabs">' + sheets.map(function (x, i) {
      return '<button class="pv-sheet-tab' + (i === si ? ' is-on' : '') + '" data-i="' + i + '">' + esc(x.name) + '</button>';
    }).join('') + '</div>' : '';
    pvToolbar('<span class="pv-label"><iconify-icon icon="mdi:file-excel-outline" width="14"></iconify-icon> 电子表格</span>' +
      '<span class="pv-spacer"></span><span class="pv-label">' + sheets.length + ' 个工作表</span>');
    var rest = rows.length - upTo;
    var rowText;
    if (s.totalRows && s.totalRows > rows.length) rowText = '共 ' + s.totalRows + ' 行（文件过大，已加载前 ' + rows.length + ' 行）';
    else if (s.truncated) rowText = '已加载前 ' + rows.length + ' 行（文件更大）';
    else if (s.totalRows) rowText = '共 ' + s.totalRows + ' 行';
    else rowText = rows.length + ' 行';
    setStage('<div class="pv-sheet">' + tabs +
      '<div class="pv-sheet-scroll"><table class="pv-sheet-table"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>' +
      (rest > 0 ? '<div class="pv-sheet-more"><button class="btn btn-dark" id="more">显示更多（还有 ' + rest + ' 行）</button>' +
        '<span class="pv-sheet-progress">已显示 ' + upTo + ' / ' + rows.length + ' 行</span></div>' : '') +
      '<div class="pv-sheet-note">' + esc(s.name) + ' · ' + rowText + ' × ' + nCols + ' 列' +
        (enc ? ' · 编码 ' + esc(enc) : '') + '</div></div>');
    var more = document.getElementById('more');
    if (more) more.onclick = function () { shown += PAGE_ROWS; draw(); };
    Array.prototype.forEach.call(document.querySelectorAll('.pv-sheet-tab'), function (b) {
      b.onclick = function () { si = parseInt(b.dataset.i, 10) || 0; shown = PAGE_ROWS; draw(); };
    });
  }
  draw();
}

function renderPdf() {
  pvToolbar('<span class="pv-label"><iconify-icon icon="mdi:file-pdf-box" width="14"></iconify-icon> PDF 文档</span>' +
    '<span class="pv-spacer"></span><button class="btn btn-ghost" id="openwin">' +
    '<iconify-icon icon="mdi:open-in-new" width="14"></iconify-icon> 新窗口打开</button>');
  var url = objUrl(new Blob([b64ToU8(FILES.pdf)], { type: 'application/pdf' }));
  setStage('<div class="pv-pdf"><iframe class="pv-pdf-frame" src="' + url + '" title="PDF 预览"></iframe></div>');
  document.getElementById('openwin').onclick = function () { window.open(url, '_blank'); };
}

function renderWord() {
  pvToolbar('<span class="pv-label"><iconify-icon icon="mdi:file-word-outline" width="14"></iconify-icon> Word 文档</span>' +
    '<span class="pv-spacer"></span><span class="pv-label">DOCX</span>');
  parseDocx(b64ToU8(FILES.docx).buffer).then(function (doc) {
    // 图片只是占位符，字节在同一个 zip 的 word/media 下 —— 换成 blob URL
    function resolve(h) {
      return String(h || '').replace(/\u0000IMG:([^\u0000]+)\u0000/g, function (m, rid) {
        var im = doc.images[rid];
        if (!im) return '';
        return '<img class="docx-img" src="' + objUrl(new Blob([im.bytes], { type: im.mime })) + '" alt="">';
      });
    }
    var parts = '';
    if (doc.header) parts += '<div class="docx-hf">' + resolve(doc.header) + '</div>';
    parts += resolve(doc.html) || '<p class="pv-md-empty">（文档没有正文内容）</p>';
    if (doc.footnotes && doc.footnotes.length) {
      parts += '<div class="docx-footnotes"><h4>脚注与尾注</h4><ol>' + doc.footnotes.map(function (f) {
        return '<li><b>[' + esc(f.id) + ']</b> ' +
          (f.kind ? '<em class="docx-fn-kind">' + esc(f.kind) + '</em> ' : '') +
          resolve(f.text) + '</li>';
      }).join('') + '</ol></div>';
    }
    if (doc.comments && doc.comments.length) {
      parts += '<div class="docx-comments"><h4>批注</h4><ol>' + doc.comments.map(function (c) {
        return '<li><b>[批注 ' + esc(c.id) + ']</b> ' +
          (c.author ? '<em class="docx-fn-kind">' + esc(c.author) + '</em> ' : '') +
          resolve(c.text) + '</li>';
      }).join('') + '</ol></div>';
    }
    if (doc.footer) parts += '<div class="docx-hf docx-hf-b">' + resolve(doc.footer) + '</div>';
    setStage('<div class="pv-word-scroll"><div class="pv-word">' + parts + '</div></div>');
  }).catch(showErr);
}

function renderPptx() {
  pvToolbar('<span class="pv-label"><iconify-icon icon="mdi:file-powerpoint-outline" width="14"></iconify-icon> PowerPoint 演示文稿</span>' +
    '<span class="pv-spacer"></span><span class="pv-label" id="pos"></span>');
  parsePptx(b64ToU8(FILES.pptx).buffer).then(function (deck) {
    var slides = deck.slides, images = deck.images;
    var picUrls = {};
    function picUrl(k) {
      if (!picUrls[k]) {
        var im = images[k];
        if (!im) return '';
        picUrls[k] = objUrl(new Blob([im.bytes], { type: im.mime }));
      }
      return picUrls[k];
    }
    var cur = 0;
    function draw() {
      var s = slides[cur];
      var pics = s.pics || [], table = s.table || [];
      setStage('<div class="pv-ppt"><div class="pv-slide-col">' +
          '<div class="pv-slide" id="slide"></div>' +
          '<div class="pv-slide-nav">' +
            '<button class="btn btn-ghost" id="prev">上一页</button>' +
            '<button class="btn btn-dark" id="next">下一页</button>' +
            '<span class="pv-count" id="cnt"></span></div>' +
          '<div class="pv-thumbs" id="thumbs"></div></div>' +
        '<div class="pv-side" id="side"></div></div>');
      document.getElementById('slide').innerHTML =
        '<h3>' + esc(s.title) + '</h3>' +
        (s.lines.length ? '<ul>' + s.lines.map(function (b) { return '<li>' + esc(b) + '</li>'; }).join('') + '</ul>'
                        : '<div class="pv-slide-md">（本页只有标题）</div>') +
        (pics.length ? '<div class="pv-slide-pics">' + pics.map(function (k) {
          var u = picUrl(k); return u ? '<img src="' + u + '" alt="">' : '';
        }).join('') + '</div>' : '') +
        (table.length ? '<table class="pv-slide-table">' + table.map(function (row, ri) {
          return '<tr>' + row.map(function (c) {
            return (ri === 0 ? '<th>' : '<td>') + esc(c) + (ri === 0 ? '</th>' : '</td>');
          }).join('') + '</tr>';
        }).join('') + '</table>' : '') +
        '<span class="pv-slide-no">' + (cur + 1) + ' / ' + slides.length + '</span>';
      document.getElementById('cnt').textContent = '第 ' + (cur + 1) + ' / ' + slides.length + ' 页';
      document.getElementById('pos').textContent = '第 ' + (cur + 1) + ' / ' + slides.length + ' 页';
      document.getElementById('thumbs').innerHTML = slides.map(function (x, i) {
        return '<div class="pv-thumb' + (i === cur ? ' is-on' : '') + '" data-i="' + i + '">' +
          '<b>' + (i + 1) + '. ' + esc(String(x.title).slice(0, 13)) + '</b>' +
          esc(String(x.lines[0] || '').slice(0, 28)) + '</div>';
      }).join('');
      document.getElementById('side').innerHTML =
        '<div class="pv-panel"><h5>幻灯片目录</h5><ul>' + slides.map(function (x, i) {
          return '<li data-go="' + i + '"' + (i === cur ? ' class="is-on"' : '') + '>' +
            (i + 1) + '. ' + esc(String(x.title).slice(0, 24)) + '</li>';
        }).join('') + '</ul></div>' +
        '<div class="pv-panel"><h5>本页信息</h5><ul><li>标题：' + esc(s.title) + '</li>' +
        '<li>正文段落：' + s.lines.length + ' 段</li>' +
        (table.length ? '<li>表格：' + table.length + ' 行</li>' : '') +
        '<li>全篇共 ' + slides.length + ' 页</li></ul></div>' +
        (s.notes ? '<div class="pv-panel"><h5>演讲者备注</h5><p class="pv-notes">' + esc(s.notes) + '</p></div>' : '');
      function go(i) { cur = (i + slides.length) % slides.length; draw(); }
      document.getElementById('prev').onclick = function () { go(cur - 1); };
      document.getElementById('next').onclick = function () { go(cur + 1); };
      document.getElementById('thumbs').onclick = function (e) {
        var t = e.target.closest('[data-i]'); if (t) go(+t.dataset.i);
      };
      document.getElementById('side').onclick = function (e) {
        var t = e.target.closest('[data-go]'); if (t) go(+t.dataset.go);
      };
    }
    draw();
  }).catch(showErr);
}

function renderImage() {
  pvToolbar('<span class="pv-label"><iconify-icon icon="mdi:file-image-outline" width="14"></iconify-icon> 图片</span>' +
    '<span class="pv-spacer"></span><span class="pv-label">PNG</span>');
  var url = objUrl(new Blob([b64ToU8(FILES.png)], { type: 'image/png' }));
  setStage('<div class="pv-image"><img src="' + url + '" alt="示例图片"></div>');
}

function renderAudio() {
  pvToolbar('<span class="pv-label"><iconify-icon icon="mdi:file-music-outline" width="14"></iconify-icon> 音频</span>' +
    '<span class="pv-spacer"></span><span class="pv-label">WAV</span>');
  var url = objUrl(new Blob([b64ToU8(FILES.wav)], { type: 'audio/wav' }));
  setStage('<div class="pv-media"><audio src="' + url + '" controls preload="metadata">您的浏览器不支持音频播放。</audio></div>');
}

function renderText() {
  var txt = new TextDecoder().decode(b64ToU8(FILES.txt)).replace(/^\uFEFF/, '');
  var lines = txt.split('\n'), shown = lines.slice(0, 5000);
  pvToolbar('<span class="pv-label"><iconify-icon icon="mdi:text-box-outline" width="14"></iconify-icon> 文本</span>' +
    '<span class="pv-spacer"></span><span class="pv-label">' + lines.length + ' 行</span>');
  setStage('<div class="pv-text"><pre class="pv-text-gutter">' +
    shown.map(function (_, i) { return i + 1; }).join('\n') + '</pre>' +
    '<pre class="pv-text-body">' + shown.map(esc).join('\n') + '</pre></div>');
}

function renderFallback() {
  pvToolbar('<span class="pv-label"><iconify-icon icon="mdi:file-outline" width="14"></iconify-icon> 归档文件</span>');
  setStage('<div class="pv-filecard">' +
    '<div class="pv-filecard-icon"><iconify-icon icon="mdi:folder-zip-outline" width="52"></iconify-icon></div>' +
    '<h3>课程资料归档包.zip</h3><p>ZIP 文件 · 2.4 MB，已完整落库存档。</p>' +
    '<p class="pv-filecard-hint">这类格式浏览器里没有可靠的在线预览方式，下载后用本地软件打开即可。</p>' +
    '<button class="btn btn-dark"><iconify-icon icon="mdi:download" width="15"></iconify-icon> 下载原文件</button></div>');
}

var TABS = {
  pdf: renderPdf,
  xlsx: function () { parseXlsx(b64ToU8(FILES.xlsx).buffer).then(renderSheet).catch(showErr); },
  bigxlsx: function () { parseXlsx(b64ToU8(FILES.bigxlsx).buffer).then(renderSheet).catch(showErr); },
  csv: function () { var d = decodeText(b64ToU8(FILES.csv)); renderSheet(parseCsv(d.text), d.enc); },
  gbkcsv: function () { var d = decodeText(b64ToU8(FILES.gbkcsv)); renderSheet(parseCsv(d.text), d.enc); },
  docx: renderWord,
  pptx: renderPptx,
  png: renderImage,
  wav: renderAudio,
  txt: renderText,
  zip: renderFallback
};
function go(k) {
  releaseAll();
  Array.prototype.forEach.call(document.querySelectorAll('.demo-tab'), function (b) {
    b.classList.toggle('is-on', b.dataset.k === k);
  });
  TABS[k]();
}
"""

HTML = r"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>存入资料预览 · 演示页</title>
<style>
__CSS__
/* —— 演示页自己的外壳，不属于应用样式 —— */
body { margin: 0; background: #eef1f6; font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; }
.demo-wrap { max-width: 1180px; margin: 0 auto; padding: 26px 22px 60px; }
.demo-head h1 { margin: 0 0 6px; font-size: 21px; color: #0f172a; }
.demo-head p { margin: 0 0 18px; font-size: 13px; color: #64748b; line-height: 1.8; }
.demo-head code { background: #e2e8f0; border-radius: 4px; padding: 1px 5px; font-size: 12px; }
.demo-tabs { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
.demo-tab {
  font-size: 13px; color: #475569; background: #fff; border: 1px solid #dbe2ea;
  border-radius: 9px; padding: 8px 16px; cursor: pointer; transition: all .15s;
  display: inline-flex; align-items: center; gap: 6px;
}
.demo-tab:hover { border-color: #c7d2fe; color: #2f5fff; }
.demo-tab.is-on { background: #2f5fff; border-color: #2f5fff; color: #fff; font-weight: 600; }
.demo-card { background: #fff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 16px 18px; box-shadow: 0 2px 14px rgba(15,23,42,.05); }
.demo-note { margin-top: 14px; font-size: 12px; color: #94a3b8; line-height: 1.8; }
</style>
</head>
<body>
<div class="demo-wrap">
  <div class="demo-head">
    <h1>存入课程资料 · 按真实类型预览</h1>
    <p>
      这是<strong>离线自包含</strong>的演示页：<code>真实解析器代码</code> + <code>真实样式表</code> + <code>真实样本</code> 全部内联，
      不依赖后端与 Docker。点标签切换，看到的就是应用里点开卡片后的效果。
    </p>
  </div>
  <div class="demo-tabs">
    <button class="demo-tab is-on" data-k="pdf"><iconify-icon icon="mdi:file-pdf-box" width="15"></iconify-icon> PDF</button>
    <button class="demo-tab" data-k="xlsx"><iconify-icon icon="mdi:file-excel-outline" width="15"></iconify-icon> Excel</button>
    <button class="demo-tab" data-k="bigxlsx"><iconify-icon icon="mdi:file-excel-outline" width="15"></iconify-icon> Excel（5000 行）</button>
    <button class="demo-tab" data-k="csv"><iconify-icon icon="mdi:file-delimited-outline" width="15"></iconify-icon> CSV</button>
    <button class="demo-tab" data-k="gbkcsv"><iconify-icon icon="mdi:file-delimited-outline" width="15"></iconify-icon> CSV（GBK）</button>
    <button class="demo-tab" data-k="docx"><iconify-icon icon="mdi:file-word-outline" width="15"></iconify-icon> Word</button>
    <button class="demo-tab" data-k="pptx"><iconify-icon icon="mdi:file-powerpoint-outline" width="15"></iconify-icon> PowerPoint</button>
    <button class="demo-tab" data-k="png"><iconify-icon icon="mdi:file-image-outline" width="15"></iconify-icon> 图片</button>
    <button class="demo-tab" data-k="wav"><iconify-icon icon="mdi:file-music-outline" width="15"></iconify-icon> 音频</button>
    <button class="demo-tab" data-k="txt"><iconify-icon icon="mdi:text-box-outline" width="15"></iconify-icon> 文本</button>
    <button class="demo-tab" data-k="zip"><iconify-icon icon="mdi:folder-zip-outline" width="15"></iconify-icon> 无阅读器格式</button>
  </div>
  <div class="cr-scope">
    <div class="demo-card">
      <div class="pv-stage">
        <div class="pv-toolbar" id="tb"></div>
        <div id="stage"></div>
      </div>
    </div>
  </div>
  <div class="demo-note">
    xlsx / docx / pptx 本质是 ZIP + XML：<code>DataView</code> 解 ZIP 中央目录 +
    浏览器原生 <code>DecompressionStream('deflate-raw')</code> 解压 + 内置 <code>DOMParser</code> 解 XML。
    零第三方库、离线可用，后端也不用改。<br>
    PDF / 图片 / 音频走 <code>Blob → objectURL</code>：下载端点带
    <code>Content-Disposition: attachment</code>，直接把 URL 给 iframe 会变成下载。
  </div>
</div>
<script>__RUNTIME__</script>
<script>__VAULT__</script>
<script>
__PARSERS__
__FILES_ASSIGN__
__DEMO__
Array.prototype.forEach.call(document.querySelectorAll('.demo-tab'), function (b) {
  b.onclick = function () { go(b.dataset.k); };
});
go('pdf');
</script>
</body>
</html>
"""


def main():
    fixtures.build_all(verbose=False)
    os.makedirs(OUT, exist_ok=True)

    def b64(name):
        with open(os.path.join(fixtures.OUT, name), 'rb') as f:
            return base64.b64encode(f.read()).decode()

    # 文本样本：直接拿 resource-vault.js 的解析器那一段，行号 + 内容都真实
    txt_b64 = base64.b64encode(extract_parsers().encode('utf-8')).decode()

    files = {
        'pdf': b64('sample.pdf'), 'xlsx': b64('sample.xlsx'), 'csv': b64('sample.csv'),
        'gbkcsv': b64('sample-gbk.csv'),
        # docx / pptx 用「内容齐全」的样本：带内嵌图片 + 页眉页脚脚注，
        # 正好演示「全部内容」这件事（普通的纯文本样本由解析器单测覆盖）
        'docx': b64('sample-rich.docx'), 'pptx': b64('sample-rich.pptx'),
        'png': b64('sample.png'), 'wav': b64('sample.wav'), 'txt': txt_b64,
        'bigxlsx': b64('sample-big.xlsx'),
    }

    html = (HTML
            .replace('__CSS__', read(CSS))
            .replace('__RUNTIME__', read(RUNTIME))
            .replace('__VAULT__', read(VAULT))
            .replace('__PARSERS__', extract_parsers())
            .replace('__DEMO__', DEMO_JS)
            .replace('__FILES_ASSIGN__',
                     'window.__FILES__ = ' + repr(files).replace("'", '"') + ';'))

    out = os.path.join(OUT, 'index.html')
    with io.open(out, 'w', encoding='utf-8') as f:
        f.write(html)
    print('✓ 演示页已生成：%s（%.0f KB）' % (out, os.path.getsize(out) / 1024))


if __name__ == '__main__':
    main()
