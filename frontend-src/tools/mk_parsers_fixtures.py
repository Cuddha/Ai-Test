# -*- coding: utf-8 -*-
"""造一批**真实的** OOXML 样本（xlsx / docx / csv），供解析器单测使用。

刻意不依赖 openpyxl / python-docx —— 直接用 zipfile + 手写 XML，
既能跑通又顺带验证了「我们的解析器面对真实 OOXML 结构」而不是面对某个库的产物。
"""
import io
import os
import zipfile

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'parsers-fixtures')

NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
NS_PKG = 'http://schemas.openxmlformats.org/package/2006/relationships'
NS_CT = 'http://schemas.openxmlformats.org/package/2006/content-types'
NS_W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'


def write(name, data):
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, name), 'wb') as f:
        f.write(data)


def zip_bytes(entries):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
        for path, data in entries:
            # 条目可以是 str（XML 文本）也可以是 bytes（图片等二进制）
            z.writestr(path, data if isinstance(data, bytes) else data.encode('utf-8'))
    return buf.getvalue()


# ---------------------------------------------------------------- xlsx
def build_xlsx():
    shared = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<sst xmlns="%s" count="7" uniqueCount="7">'
        '<si><t>姓名</t></si>'
        '<si><t>科目</t></si>'
        '<si><t>分数</t></si>'
        '<si><t>张三</t></si>'
        # 富文本：多个 <r><t> 片段要拼成一个字符串
        '<si><r><rPr><b/></rPr><t>李</t></r><r><t>四</t></r></si>'
        # 带日文注音 <rPh>：注音不能混进正文
        '<si><t>王五</t><rPh sb="0" eb="2"><t>ワンゴ</t></rPh></si>'
        '<si><t>数学</t></si>'
        '</sst>' % NS_MAIN
    )
    workbook = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="%s" xmlns:r="%s"><sheets>'
        '<sheet name="成绩表" sheetId="1" r:id="rId1"/>'
        '<sheet name="名单" sheetId="2" r:id="rId2"/>'
        '</sheets></workbook>' % (NS_MAIN, NS_REL)
    )
    wb_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="%s">'
        '<Relationship Id="rId1" Type="%s/worksheet" Target="worksheets/sheet1.xml"/>'
        '<Relationship Id="rId2" Type="%s/worksheet" Target="worksheets/sheet2.xml"/>'
        '<Relationship Id="rId3" Type="%s/sharedStrings" Target="sharedStrings.xml"/>'
        '</Relationships>' % (NS_PKG, NS_REL, NS_REL, NS_REL)
    )
    sheet1 = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="%s"><sheetData>'
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>'
        # 第二行用 inlineStr（内联文本）而不是共享字符串
        '<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" t="inlineStr"><is><t>数学</t></is></c><c r="C2"><v>95</v></c></row>'
        '<row r="3"><c r="A3" t="s"><v>4</v></c><c r="B3" t="s"><v>1</v></c><c r="C3"><v>88.5</v></c></row>'
        # 第四行故意跳过 B 列 —— 稀疏单元格要补成空串，不能是 undefined
        '<row r="4"><c r="A4" t="s"><v>5</v></c><c r="C4"><v>72</v></c></row>'
        '</sheetData></worksheet>' % NS_MAIN
    )
    sheet2 = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="%s"><sheetData>'
        '<row r="1"><c r="A1" t="inlineStr"><is><t>学号</t></is></c><c r="B1" t="inlineStr"><is><t>班级</t></is></c></row>'
        '<row r="2"><c r="A2" t="inlineStr"><is><t>2026001</t></is></c><c r="B2" t="inlineStr"><is><t>一班</t></is></c></row>'
        '</sheetData></worksheet>' % NS_MAIN
    )
    ctypes = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="%s">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '</Types>' % NS_CT
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="%s">'
        '<Relationship Id="rId1" Type="%s/officeDocument" Target="xl/workbook.xml"/>'
        '</Relationships>' % (NS_PKG, NS_REL)
    )
    return zip_bytes([
        ('[Content_Types].xml', ctypes),
        ('_rels/.rels', rels),
        ('xl/workbook.xml', workbook),
        ('xl/_rels/workbook.xml.rels', wb_rels),
        ('xl/sharedStrings.xml', shared),
        ('xl/worksheets/sheet1.xml', sheet1),
        ('xl/worksheets/sheet2.xml', sheet2),
    ])


# ---------------------------------------------------------------- docx
def build_docx():
    doc = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="%s"><w:body>'
        '<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>课程教学大纲</w:t></w:r></w:p>'
        '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一章 绪论</w:t></w:r></w:p>'
        # 同一段里混合普通/加粗 run
        '<w:p><w:r><w:t>本课程介绍</w:t></w:r>'
        '<w:r><w:rPr><w:b/></w:rPr><w:t>核心概念</w:t></w:r>'
        '<w:r><w:t>与应用。</w:t></w:r></w:p>'
        # 关掉的加粗（w:val="0"）不能被当成加粗
        '<w:p><w:r><w:rPr><w:b w:val="0"/></w:rPr><w:t>这行不加粗。</w:t></w:r></w:p>'
        # 两个连续列表项 → 应合并成一个 <ul>
        '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>掌握基本方法</w:t></w:r></w:p>'
        '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>完成实验报告</w:t></w:r></w:p>'
        # 只有换行的空段落 → 应被丢弃
        '<w:p><w:r><w:br/></w:r></w:p>'
        '<w:tbl>'
        '<w:tr><w:tc><w:p><w:r><w:t>项目</w:t></w:r></w:p></w:tc>'
        '<w:tc><w:p><w:r><w:t>权重</w:t></w:r></w:p></w:tc></w:tr>'
        '<w:tr><w:tc><w:p><w:r><w:t>平时</w:t></w:r></w:p></w:tc>'
        '<w:tc><w:p><w:r><w:t>40%%</w:t></w:r></w:p></w:tc></w:tr>'
        '</w:tbl>'
        '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>1.1 背景</w:t></w:r></w:p>'
        '</w:body></w:document>' % NS_W
    )
    ctypes = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="%s">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '</Types>' % NS_CT
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="%s">'
        '<Relationship Id="rId1" Type="%s/officeDocument" Target="word/document.xml"/>'
        '</Relationships>' % (NS_PKG, NS_REL)
    )
    return zip_bytes([
        ('[Content_Types].xml', ctypes),
        ('_rels/.rels', rels),
        ('word/document.xml', doc),
    ])


# ---------------------------------------------------------------- csv
CSV = (
    '\ufeff学号,姓名,备注\n'
    '2026001,张三,"含逗号,和引号""的备注"\n'
    '2026002,李四,普通备注\n'
)


# ---------------------------------------------------------------- pptx
def _slide(title, paras, with_title_ph=True):
    """一个 slideN.xml。title 为 None 表示这块版式没有标题占位符。"""
    shapes = ''
    if title is not None:
        shapes += (
            '<p:sp><p:nvSpPr><p:cNvPr id="1" name="Title"/><p:cNvSpPr/>'
            '<p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>'
            '<p:txBody><a:bodyPr/><a:lstStyle/>'
            '<a:p><a:r><a:t>%s</a:t></a:r></a:p></p:txBody></p:sp>' % title
        )
    body = ''
    for p in paras:
        # 段落里故意拆成多个 run —— 解析器必须把 <a:t> 拼回一句
        runs = ''.join('<a:r><a:t>%s</a:t></a:r>' % piece for piece in p)
        body += '<a:p>%s</a:p>' % runs
    shapes += (
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Body"/><p:cNvSpPr/>'
        '<p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr>'
        '<p:txBody><a:bodyPr/><a:lstStyle/>%s</p:txBody></p:sp>' % body
    )
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'
        ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
        '<p:cSld><p:spTree>%s</p:spTree></p:cSld></p:sld>' % shapes
    )


def build_pptx():
    """3 页：第 1 页有标题占位符、第 2 页没有、第 10 页用来验证「按数字排序」。
    文件名是 slide1 / slide2 / slide10 —— 字典序会排成 1,10,2，必须按数字排。"""
    slides = {
        'slide1.xml': _slide('第一章 绪论', [[('分布式系统的',), ('核心概念',)], [('CAP 定理与取舍',)]]),
        'slide2.xml': _slide(None, [[('本页没有标题占位符',)], [('第一行会被当作标题',)]]),
        'slide10.xml': _slide('第十章 总结', [[('一致性协议对比',)], [('复习重点与作业',)]]),
    }
    entries = [
        ('[Content_Types].xml',
         '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
         '<Types xmlns="%s"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
         '<Default Extension="xml" ContentType="application/xml"/></Types>' % NS_CT),
        ('_rels/.rels',
         '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
         '<Relationships xmlns="%s"><Relationship Id="rId1" Type="%s/officeDocument" Target="ppt/presentation.xml"/>'
         '</Relationships>' % (NS_PKG, NS_REL)),
        ('ppt/presentation.xml',
         '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
         '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">'
         '<p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>'),
    ]
    for name, xml in slides.items():
        entries.append(('ppt/slides/' + name, xml))
    return zip_bytes(entries)


# ---------------------------------------------------------------- wav
def build_wav(seconds=0.4, rate=8000, freq=440.0):
    """真能播的 WAV：440Hz 正弦、单声道、16 位。用来验证 <audio> 那条路。"""
    import array
    import math
    n = int(rate * seconds)
    frames = array.array('h')
    for i in range(n):
        # 头尾各做 10ms 淡入淡出，免得有爆音
        env = min(1.0, i / (rate * 0.01), (n - i) / (rate * 0.01))
        frames.append(int(12000 * env * math.sin(2 * math.pi * freq * i / rate)))
    data = frames.tobytes()
    header = (b'RIFF' + (36 + len(data)).to_bytes(4, 'little') + b'WAVEfmt '
              + (16).to_bytes(4, 'little') + (1).to_bytes(2, 'little') + (1).to_bytes(2, 'little')
              + rate.to_bytes(4, 'little') + (rate * 2).to_bytes(4, 'little')
              + (2).to_bytes(2, 'little') + (16).to_bytes(2, 'little')
              + b'data' + len(data).to_bytes(4, 'little'))
    return header + data


# ---------------------------------------------------------------- png
def build_png(w=160, h=100):
    """手写一个合法 PNG（渐变 + 色块），用来验证 <img> 那条路。不引 Pillow。"""
    import struct
    import zlib

    rows = []
    for y in range(h):
        row = bytearray()
        for x in range(w):
            if 20 <= x < 60 and 20 <= y < 60:
                row += bytes((239, 68, 68))          # 红块，方便一眼看出图像真的渲染了
            else:
                row += bytes((int(47 + x * 1.0), int(95 + y * 1.0), 255))
        rows.append(b'\x00' + bytes(row))
    raw = b''.join(rows)

    def chunk(tag, payload):
        body = tag + payload
        return struct.pack('>I', len(payload)) + body + struct.pack('>I', zlib.crc32(body) & 0xFFFFFFFF)

    return (b'\x89PNG\r\n\x1a\n'
            + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw, 9))
            + chunk(b'IEND', b''))


# ---------------------------------------------------------------- pdf
def build_pdf():
    """手写一个最小可用的 PDF（单页 + Helvetica 文本），用来验证 PDF 阅读器。

    不引 reportlab —— 只需一个能渲染的样本，PDF 结构本身很短。
    """
    lines = [
        'Adaptive Tutor System',
        'Course Archive - PDF Preview Sample',
        '',
        'This PDF is rendered by the browser built-in viewer,',
        'inside an iframe fed from a Blob object URL.',
        '',
        'Why not point the iframe at the download URL directly?',
        'Because that endpoint sends Content-Disposition: attachment,',
        'which triggers a download instead of rendering.',
    ]
    content = ['BT', '/F1 20 Tf', '60 780 Td', '(%s) Tj' % lines[0], 'ET']
    content += ['BT', '/F1 11 Tf', '60 740 Td', '14 TL']
    for ln in lines[1:]:
        content.append('(%s) Tj T*' % ln.replace('\\', '\\\\').replace('(', '\\(').replace(')', '\\)'))
    content.append('ET')
    stream = '\n'.join(content).encode('latin-1')

    objs = [
        b'<< /Type /Catalog /Pages 2 0 R >>',
        b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] '
        b'/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
        b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
        b'<< /Length ' + str(len(stream)).encode() + b' >>\nstream\n' + stream + b'\nendstream',
    ]

    out = bytearray(b'%PDF-1.4\n')
    offsets = []
    for i, body in enumerate(objs, start=1):
        offsets.append(len(out))
        out += str(i).encode() + b' 0 obj\n' + body + b'\nendobj\n'
    xref = len(out)
    out += b'xref\n0 ' + str(len(objs) + 1).encode() + b'\n0000000000 65535 f \n'
    for off in offsets:
        out += ('%010d 00000 n \n' % off).encode()
    out += (b'trailer\n<< /Size ' + str(len(objs) + 1).encode() +
            b' /Root 1 0 R >>\nstartxref\n' + str(xref).encode() + b'\n%%EOF\n')
    return bytes(out)


def build_big_xlsx(rows=5000):
    """一张大表（默认 5000 行）—— 专门验证「解析阶段就截断」。

    渲染上限是 MAX_SHEET_ROWS=2000，所以正确表现是：
    底部写「共 5000 行，仅显示前 2000 行」，且 DOM 里真的只有 2000 个数据行。
    只测「能打开」是不够的 —— 必须钉住「解析没有把 5000 行全物化」这件事，
    否则大表在低配机器上会卡住，而小样本永远发现不了。"""
    shared = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<sst xmlns="%s" count="3" uniqueCount="3">'
        '<si><t>学号</t></si><si><t>姓名</t></si><si><t>分数</t></si></sst>' % NS_MAIN
    )
    body = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<worksheet xmlns="%s"><sheetData>' % NS_MAIN,
            '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>']
    for i in range(2, rows + 1):
        body.append(
            '<row r="{i}">'
            '<c r="A{i}" t="inlineStr"><is><t>2026{i:04d}</t></is></c>'
            '<c r="B{i}" t="inlineStr"><is><t>学生{i}</t></is></c>'
            '<c r="C{i}"><v>{v}</v></c>'
            '</row>'.format(i=i, v=60 + i % 40)
        )
    body.append('</sheetData></worksheet>')
    sheet = ''.join(body)

    return zip_bytes([
        ('[Content_Types].xml',
         '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
         '<Types xmlns="%s"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
         '<Default Extension="xml" ContentType="application/xml"/></Types>' % NS_CT),
        ('_rels/.rels',
         '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
         '<Relationships xmlns="%s"><Relationship Id="rId1" Type="%s/officeDocument" Target="xl/workbook.xml"/>'
         '</Relationships>' % (NS_PKG, NS_REL)),
        ('xl/workbook.xml',
         '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
         '<workbook xmlns="%s" xmlns:r="%s"><sheets>'
         '<sheet name="大表" sheetId="1" r:id="rId1"/></sheets></workbook>' % (NS_MAIN, NS_REL)),
        ('xl/_rels/workbook.xml.rels',
         '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
         '<Relationships xmlns="%s">'
         '<Relationship Id="rId1" Type="%s/worksheet" Target="worksheets/sheet1.xml"/>'
         '<Relationship Id="rId2" Type="%s/sharedStrings" Target="sharedStrings.xml"/>'
         '</Relationships>' % (NS_PKG, NS_REL, NS_REL)),
        ('xl/sharedStrings.xml', shared),
        ('xl/worksheets/sheet1.xml', sheet),
    ])


NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
NS_WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
NS_PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture'
NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main'


def _drawing(rid, cx=914400, cy=685800, name='image1.png'):
    """一段标准的「内嵌图片」drawing XML。

    关键：图片字节不在 document.xml 里，这里只有 `<a:blip r:embed="rIdN">` 这个**引用**。
    只解析文本节点的话，图会被静默丢掉 —— 而讲义里图往往比文字还重要。"""
    return (
        '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">'
        f'<wp:extent cx="{cx}" cy="{cy}"/><wp:docPr id="1" name="Picture 1"/>'
        f'<a:graphic><a:graphicData uri="{NS_PIC}">'
        f'<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="{name}"/><pic:cNvPicPr/></pic:nvPicPr>'
        f'<pic:blipFill><a:blip r:embed="{rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>'
        f'<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>'
        f'<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>'
        '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
    )


NS_WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape'


NS_M = 'http://schemas.openxmlformats.org/officeDocument/2006/math'


def _equation():
    """行内公式（OMML）。`<m:oMath>` 是 `<w:p>` 的**直接子节点**，不在 `<w:r>` 里 ——
    只遍历 `w:r` 的话整条公式会消失。"""
    return (
        f'<m:oMath xmlns:m="{NS_M}">'
        '<m:r><m:t>可用性</m:t></m:r><m:r><m:t> = </m:t></m:r>'
        '<m:f><m:num><m:r><m:t>一致性</m:t></m:r></m:num>'
        '<m:den><m:r><m:t>分区容错性</m:t></m:r></m:den></m:f>'
        '</m:oMath>'
    )


def _textbox(text):
    """一个 DrawingML 文本框。文字在 `<wps:txbx><w:txbxContent>` 里 ——
    它不是普通的 <w:r><w:t>，只遍历段落文本的话会被静默丢掉。"""
    return (
        '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">'
        '<wp:extent cx="1828800" cy="914400"/><wp:docPr id="9" name="TextBox 1"/>'
        f'<a:graphic><a:graphicData uri="{NS_WPS}">'
        f'<wps:wsp xmlns:wps="{NS_WPS}"><wps:cNvSpPr txBox="1"/>'
        '<wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1828800" cy="914400"/></a:xfrm>'
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>'
        f'<wps:txbx><w:txbxContent><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:txbxContent></wps:txbx>'
        '</wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
    )


def build_docx_rich():
    """「内容齐全」的 docx：正文 + **内嵌图片** + **文本框** + 表格 +
    **页眉** + **页脚** + **脚注** + **尾注**。

    这是「预览全部内容」的试金石 —— 只解析 document.xml 的 <w:t> 文本节点的话，
    图片、文本框、页眉、页脚、脚注、尾注会全部消失，而它们在讲义里都很常见。"""
    png = build_png(80, 60)

    doc = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="%s" xmlns:r="%s" xmlns:wp="%s" xmlns:a="%s" xmlns:pic="%s"><w:body>'
        '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一章 绪论</w:t></w:r></w:p>'
        '<w:p><w:r><w:t>下面这张图是本章的核心结构：</w:t></w:r></w:p>'
        '<w:p>%s</w:p>'
        '<w:p><w:r><w:t>图 1-1 分布式系统的分层结构</w:t></w:r></w:p>'
        '<w:p>%s</w:p>'
        '<w:p><w:r><w:t>三者关系可以写成：</w:t></w:r>%s</w:p>'
        '<w:p><w:commentRangeStart w:id="1"/><w:r><w:t>这段是被批注的文字</w:t></w:r>'
        '<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p>'
        '<w:p><w:r><w:t>正文里带一个脚注</w:t></w:r>'
        '<w:r><w:footnoteReference w:id="1"/></w:r>'
        '<w:r><w:t>，还有一个尾注</w:t></w:r>'
        '<w:r><w:endnoteReference w:id="1"/></w:r>'
        '<w:r><w:t>。</w:t></w:r></w:p>'
        '<w:tbl>'
        '<w:tr><w:tc><w:p><w:r><w:t>层次</w:t></w:r></w:p></w:tc>'
        '<w:tc><w:p><w:r><w:t>职责</w:t></w:r></w:p></w:tc></w:tr>'
        '<w:tr><w:tc><w:p><w:r><w:t>应用层</w:t></w:r></w:p></w:tc>'
        '<w:tc><w:p><w:r><w:t>业务逻辑</w:t></w:r></w:p></w:tc></w:tr>'
        '</w:tbl>'
        '</w:body></w:document>'
        % (NS_W, NS_R, NS_WP, NS_A, NS_PIC, _drawing('rId10'),
           _textbox('文本框里的内容也要能看到'), _equation())
    )
    header = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:hdr xmlns:w="%s"><w:p><w:r><w:t>分布式系统与共识算法 · 课程讲义</w:t></w:r></w:p></w:hdr>' % NS_W
    )
    footer = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:ftr xmlns:w="%s"><w:p><w:r><w:t>第 1 页 · 教务处制</w:t></w:r></w:p></w:ftr>' % NS_W
    )
    footnotes = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:footnotes xmlns:w="%s">'
        '<w:footnote w:id="1"><w:p><w:r><w:t>出自《Designing Data-Intensive Applications》第 5 章。</w:t></w:r></w:p></w:footnote>'
        '</w:footnotes>' % NS_W
    )
    endnotes = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:endnotes xmlns:w="%s">'
        '<w:endnote w:id="1"><w:p><w:r><w:t>本章延伸阅读见课程网站的书单。</w:t></w:r></w:p></w:endnote>'
        '</w:endnotes>' % NS_W
    )
    comments = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:comments xmlns:w="%s">'
        '<w:comment w:id="1" w:author="李老师" w:date="2026-09-24T10:00:00Z">'
        '<w:p><w:r><w:t>这里建议补一张时序图，学生更容易理解。</w:t></w:r></w:p>'
        '</w:comment>'
        '</w:comments>' % NS_W
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="%s">'
        '<Relationship Id="rId1" Type="%s/header" Target="header1.xml"/>'
        '<Relationship Id="rId2" Type="%s/footer" Target="footer1.xml"/>'
        '<Relationship Id="rId3" Type="%s/footnotes" Target="footnotes.xml"/>'
        '<Relationship Id="rId4" Type="%s/endnotes" Target="endnotes.xml"/>'
        '<Relationship Id="rId5" Type="%s/comments" Target="comments.xml"/>'
        '<Relationship Id="rId10" Type="%s/image" Target="media/image1.png"/>'
        '</Relationships>' % (NS_PKG, NS_R, NS_R, NS_R, NS_R, NS_R, NS_R)
    )
    ctypes = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="%s">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Default Extension="png" ContentType="image/png"/>'
        '</Types>' % NS_CT
    )
    root_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="%s">'
        '<Relationship Id="rId1" Type="%s/officeDocument" Target="word/document.xml"/>'
        '</Relationships>' % (NS_PKG, NS_R)
    )
    return zip_bytes([
        ('[Content_Types].xml', ctypes),
        ('_rels/.rels', root_rels),
        ('word/document.xml', doc),
        ('word/_rels/document.xml.rels', rels),
        ('word/header1.xml', header),
        ('word/footer1.xml', footer),
        ('word/footnotes.xml', footnotes),
        ('word/endnotes.xml', endnotes),
        ('word/comments.xml', comments),
        ('word/media/image1.png', png),
    ])


# ---------------------------------------------------------------- 编码 / 旧格式
# 中文 Windows 上从 Excel 导出的 CSV、记事本另存的 txt **默认就是 GBK**。
# 如果解析器硬按 UTF-8 解，这两份样本会整篇乱码 —— 拿来钉死「编码探测」这条路径。
GBK_CSV = (
    '学号,姓名,备注\n'
    '2026001,张三,从 Excel 导出的 GBK 编码\n'
    '2026002,李四,普通备注\n'
)

GBK_TXT = (
    '分布式系统与共识算法 · 讲义草稿\n'
    '\n'
    '本文件用 GBK 编码保存（中文 Windows 的记事本默认就是它）。\n'
    '按 UTF-8 硬解会变成乱码，正确解码后应当能读出下面这行：\n'
    'CAP 定理指出：一致性、可用性、分区容错性三者不可兼得。\n'
)


def build_gbk_csv():
    return GBK_CSV.encode('gbk')


def build_gbk_txt():
    return GBK_TXT.encode('gbk')


TXT = (
    '分布式系统与共识算法 · 课堂笔记\n'
    '\n'
    '一、CAP 定理\n'
    '    一致性（Consistency）、可用性（Availability）、分区容错性（Partition tolerance）\n'
    '    三者不可兼得，分布式系统只能在 CP 与 AP 之间做取舍。\n'
    '\n'
    '二、Raft 领导者选举\n'
    '    1. 节点有三种状态：Follower / Candidate / Leader\n'
    '    2. 选举超时后转为 Candidate，任期号 +1，向所有节点拉票\n'
    '    3. 获得超过半数选票即当选 Leader\n'
    '    4. 心跳超时会重新触发选举\n'
    '\n'
    '三、课后作业\n'
    '    实现一个 5 节点的 Raft 选举模拟器，打印每个节点的任期与得票。\n'
)


def build_txt():
    return TXT.encode('utf-8')


def _pptx_table():
    """幻灯片里的表格。它挂在 `<p:graphicFrame>` 下，**不是 `<p:sp>`** ——
    只遍历 <p:sp> 的话，表格里的文字会整块消失。"""
    cell = lambda t: (f'<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>'
                      f'<a:p><a:r><a:t>{t}</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>')
    return (
        '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Table 1"/>'
        '<p:cNvGraphicFramePr/></p:nvGraphicFramePr>'
        '<p:xfrm><a:off x="0" y="0"/><a:ext cx="3657600" cy="914400"/></p:xfrm>'
        '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">'
        '<a:tbl><a:tblPr/><a:tblGrid><a:gridCol w="1828800"/><a:gridCol w="1828800"/></a:tblGrid>'
        f'<a:tr h="457200">{cell("层次")}{cell("职责")}</a:tr>'
        f'<a:tr h="457200">{cell("应用层")}{cell("业务逻辑")}</a:tr>'
        '</a:tbl></a:graphicData></a:graphic></p:graphicFrame>'
    )


def build_pptx_rich():
    """带内嵌图片 + **表格** + **演讲者备注**的 pptx。

    图片和备注都只有引用（`<a:blip r:embed>` / rels 里的 notesSlide），
    表格则挂在 `<p:graphicFrame>` 而不是 `<p:sp>` —— 三样都容易被静默漏掉。"""
    png = build_png(80, 60)
    slide = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<p:sld xmlns:p="{NS_P}" xmlns:a="{NS_A}" xmlns:r="{NS_R}">'
        '<p:cSld><p:spTree>'
        '<p:sp><p:nvSpPr><p:cNvPr id="1" name="Title"/><p:cNvSpPr/>'
        '<p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>'
        '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>第一章 绪论</a:t></a:r></a:p></p:txBody></p:sp>'
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Body"/><p:cNvSpPr/>'
        '<p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr>'
        '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>下面这张图是核心结构</a:t></a:r></a:p></p:txBody></p:sp>'
        '<p:pic><p:nvPicPr><p:cNvPr id="3" name="image1.png"/><p:cNvPicPr/></p:nvPicPr>'
        '<p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>'
        '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="685800"/></a:xfrm>'
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>'
        + _pptx_table() +
        '</p:spTree></p:cSld></p:sld>'
    )
    notes = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<p:notes xmlns:p="{NS_P}" xmlns:a="{NS_A}"><p:cSld><p:spTree>'
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder"/><p:cNvSpPr/>'
        '<p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>'
        '<p:txBody><a:bodyPr/><a:lstStyle/>'
        '<a:p><a:r><a:t>讲这页时先问学生：为什么要分层？</a:t></a:r></a:p>'
        '<a:p><a:r><a:t>再点出分层带来的取舍。</a:t></a:r></a:p>'
        '</p:txBody></p:sp>'
        '</p:spTree></p:cSld></p:notes>'
    )
    slide_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="%s">'
        '<Relationship Id="rId1" Type="%s/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>'
        '<Relationship Id="rId2" Type="%s/image" Target="../media/image1.png"/>'
        '<Relationship Id="rId3" Type="%s/notesSlide" Target="../notesSlides/notesSlide1.xml"/>'
        '</Relationships>' % (NS_PKG, NS_R, NS_R, NS_R)
    )
    return zip_bytes([
        ('[Content_Types].xml',
         '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
         '<Types xmlns="%s"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
         '<Default Extension="xml" ContentType="application/xml"/>'
         '<Default Extension="png" ContentType="image/png"/></Types>' % NS_CT),
        ('_rels/.rels',
         '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
         '<Relationships xmlns="%s"><Relationship Id="rId1" Type="%s/officeDocument" Target="ppt/presentation.xml"/>'
         '</Relationships>' % (NS_PKG, NS_R)),
        ('ppt/presentation.xml',
         '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
         f'<p:presentation xmlns:p="{NS_P}" xmlns:r="{NS_R}">'
         '<p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>'),
        ('ppt/slides/slide1.xml', slide),
        ('ppt/slides/_rels/slide1.xml.rels', slide_rels),
        ('ppt/notesSlides/notesSlide1.xml', notes),
        ('ppt/media/image1.png', png),
    ])


def build_legacy_doc():
    """一个**假**的旧版 .doc：只有 OLE 复合文档的魔数 + 填充。

    刻意不追求可解析 —— 这条路径的价值就是「我们不解析它，而是给用户
    一句说得清的说明 + 下载按钮」，所以样本只要扩展名和文件头对就行。"""
    ole = bytes.fromhex('D0CF11E0A1B11AE1')
    return ole + b'\x00' * 40 + b'Adaptive Tutor System legacy doc placeholder'.ljust(480, b'\x00')


# ---------------------------------------------------------------- zip
def build_zip():
    """带目录层级 + 中文文件名的 zip。Python 的 zipfile 会置 UTF-8 标志位。"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('讲义/第一章 绪论.md', '# 第一章 绪论\n\n分布式系统的核心概念与取舍。\n')
        z.writestr('讲义/第二章 CAP 定理.md', '# 第二章 CAP 定理\n\n一致性、可用性、分区容错性三者不可兼得。\n')
        z.writestr('代码/raft_election.py', 'def main():\n    print("raft election")\n')
        z.writestr('数据/成绩表.csv', '学号,分数\n2026001,95\n2026002,88\n')
        z.writestr('README.txt', '分布式系统与共识算法 · 课程资料归档包\n')
    return buf.getvalue()


def _raw_zip(entries):
    """手搓 ZIP：**不置 UTF-8 标志位**（flags=0）、不压缩（method=0）。

    entries 是 [(name_bytes, data_bytes)]。中文老工具（旧版 WinRAR / 好压）打中文名时
    就是这种形态 —— 名字按 GBK 存且不声明编码。
    """
    import struct
    import zlib as _zlib
    parts, cd, off = [], [], 0
    for name, data in entries:
        crc = _zlib.crc32(data) & 0xFFFFFFFF
        lh = struct.pack('<IHHHHHIIIHH', 0x04034B50, 20, 0, 0, 0, 0, crc,
                         len(data), len(data), len(name), 0) + name
        parts.append(lh + data)
        cd.append(struct.pack('<IHHHHHHIIIHHHHHII', 0x02014B50, 20, 20, 0, 0, 0, 0, crc,
                              len(data), len(data), len(name), 0, 0, 0, 0, 0, off) + name)
        off += len(lh) + len(data)
    cd_data = b''.join(cd)
    end = struct.pack('<IHHHHIIH', 0x06054B50, 0, 0, len(entries), len(entries),
                      len(cd_data), off, 0)
    return b''.join(parts) + cd_data + end


def build_zip_gbk_names():
    """文件名用 GBK 存、且不置 UTF-8 标志位的 zip。
    硬按 UTF-8 解会全变乱码 —— 必须走编码探测。"""
    return _raw_zip([
        ('讲义/第一章 绪论.md'.encode('gbk'), '# 第一章 绪论\n'.encode('utf-8')),
        ('代码/示例.py'.encode('gbk'), b'print(1)\n'),
        ('说明.txt'.encode('gbk'), '这是一个 GBK 文件名的压缩包。\n'.encode('gbk')),
    ])


# ---------------------------------------------------------------- 坏文件
# 「扩展名对、内容坏」是真实场景：上传时选错了文件、或传输中断。
# 这些样本用来验证**优雅降级** —— 要给人话，不能只留个裂图图标 / 浏览器报错页。
BROKEN = {
    'broken.xlsx': '这不是一个 xlsx，只是一段普通文本。\n',
    'broken.docx': '这不是一个 docx，只是一段普通文本。\n',
    'broken.pptx': '这不是一个 pptx，只是一段普通文本。\n',
    'broken.png': '这不是一张图片，只是一段普通文本。\n',
    'broken.pdf': '这不是一个 PDF，只是一段普通文本。\n',
    'broken.zip': '这不是一个 zip，只是一段普通文本。\n',
    'broken.mp3': '这不是一个 mp3，只是一段普通文本。\n',
}


ALL = [
    ('sample.xlsx', build_xlsx),
    ('sample.docx', build_docx),
    ('sample.csv', lambda: CSV.encode('utf-8')),
    ('sample.pptx', build_pptx),
    ('sample.wav', build_wav),
    ('sample.png', build_png),
    ('sample.pdf', build_pdf),
    ('sample.txt', build_txt),
    ('sample-gbk.csv', build_gbk_csv),
    ('sample-gbk.txt', build_gbk_txt),
    ('sample-legacy.doc', build_legacy_doc),
    ('sample.zip', build_zip),
    ('sample-gbk.zip', build_zip_gbk_names),
    ('sample-big.xlsx', build_big_xlsx),
    ('sample-rich.docx', build_docx_rich),
    ('sample-rich.pptx', build_pptx_rich),
] + [(name, (lambda t=t: t.encode('utf-8'))) for name, t in BROKEN.items()]


def build_all(verbose=True):
    os.makedirs(OUT, exist_ok=True)
    for name, fn in ALL:
        write(name, fn())
    if verbose:
        print('✓ 样本已生成于', OUT)
        for n in sorted(os.listdir(OUT)):
            print('   %-14s %d 字节' % (n, os.path.getsize(os.path.join(OUT, n))))


if __name__ == '__main__':
    build_all()
