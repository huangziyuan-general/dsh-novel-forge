// lib/export.js — 把章节汇总成可发布的整本正文。
// assembleBookText / bookStats / buildDocx / buildEpub / parseBookVolumes 是纯函数
// （不碰 io）；collectBookChapters 是「novel.json 章节索引 → assembleBookText 输入」的 io 桥
// （fsio 传入，便于内存单测）。

import { createHash } from 'node:crypto';
import { chapterRelPath } from './store.js';
import { volumeRange } from './gate.js';
import { buildZip } from './zip-write.js';

/**
 * 拼接整本书正文。
 * @param chapters [{chapter?, title, versions:[{version, content}]}]（按章号升序）
 * @param mode 'md' | 'txt'（txt 时去掉 markdown 章节符）
 * @returns string
 */
export function assembleBookText(chapters, mode = 'md') {
    const blocks = [];
    chapters.forEach((c, i) => {
        if (!c) return;
        const latest = [...(c.versions ?? [])].sort((a, b) => b.version - a.version)[0];
        const content = latest?.content?.trim() ?? '';
        if (content === '') return;
        // 用真实章号（c.chapter）；跳章/删章后的洞不会让导出重编号
        const n = Number.isInteger(c.chapter) ? c.chapter : i + 1;
        const title = c.title?.trim() || `第${n}章`;
        const heading = mode === 'md' ? `## 第${n}章 ${title}` : `第${n}章 ${title}`;
        blocks.push(`${heading}\n\n${content}`);
    });
    return blocks.join('\n\n\n');
}

/** 统计可发布正文的概览（章节数/总字数/平均每章）。与 assembleBookText 同口径：空内容章节不计。 */
export function bookStats(chapters) {
    const rows = [];
    for (const c of chapters ?? []) {
        const latest = [...(c.versions ?? [])].sort((a, b) => b.version - a.version)[0];
        const content = latest?.content ?? '';
        if (content.trim() === '') continue;
        rows.push(content.replace(/\s/g, '').length);
    }
    const total = rows.reduce((a, b) => a + b, 0);
    return {
        chapters: rows.length,
        totalChars: total,
        avgChapterChars: rows.length === 0 ? 0 : Math.round(total / rows.length),
    };
}

/**
 * 从 novel.json 的章节索引把「当前正文」逐章读出来，整理成 assembleBookText 要的形状。
 * 0.13.1 之前 REST 导出端点调了不存在的 exportLib.assembleBook(fsio, novel, …)
 * （0.5.x 埋的坏调用）→ 导出按钮从上线起就是 500。
 * @param io  有 readText(rel) 的 fsio（createFsio / createServerFsio 均可）
 * @param novel 解析好的 novel.json（读 chapters 索引）
 * @returns [{chapter, title, versions:[{version, content}]}]（按章号升序；读不出正文的章跳过）
 */
export async function collectBookChapters(io, novel, bookId) {
    const chapters = novel?.chapters ?? {};
    const nos = Object.keys(chapters).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
    const out = [];
    for (const no of nos) {
        const rec = chapters[String(no)];
        const rel = chapterRelPath(rec, bookId);
        if (!rel) continue;
        const content = (await io.readText(rel).catch(() => '')) ?? '';
        out.push({
            chapter: no,
            title: rec?.title ?? `第${no}章`,
            versions: [{ version: rec?.latest ?? 1, content }],
        });
    }
    return out;
}

/**
 * 导出**一个文件**（纯函数）：章节 → {fileName, mime, text?, bytes?}。
 *
 * 工具面（novel_export 写盘）与 REST 面（面板下载回 base64）都走这一条渲染路径——
 * 「面板导出的和工具导出的是不是同一份」这件事不该靠两处代码自觉，靠共用一个函数。
 * 文本格式带尾换行（旧行为）；二进制返回 Buffer（由调用方决定写盘还是 base64）。
 */
export function exportOne(chapters, { format = 'md', fileName = '', mime = '', title = '', author = '', date } = {}) {
    if (format !== 'docx' && format !== 'epub') {
        const as = format === 'md' ? 'md' : 'txt';
        return { fileName, mime, text: `${assembleBookText(chapters, as)}\n`, bytes: null };
    }
    const bytes = format === 'docx'
        ? buildDocx(chapters, { title, author, date })
        : buildEpub(chapters, { title, author, date });
    return { fileName, mime, text: null, bytes };
}

// ── 分卷（P5 导出补齐）────────────────────────────────────────────────────

/**
 * 从全书大纲解析卷清单（纯函数）。
 *
 * 复用 `gate.volumeRange`（**唯一**的卷区间解析实现：认「（1-40章）」「1-40 章」与
 * 「第 71 章起」开区间）——导出与门禁对「这是第几卷」必须同一口径，否则会出现
 * 「门禁说第 80 章在卷二、导出把它切进卷一」。
 *
 * @param bookOutline 全书大纲文本
 * @returns [{name, from, to}]（按 from 升序；无卷结构返回 []）
 */
export function parseBookVolumes(bookOutline) {
    const lines = String(bookOutline ?? '').split('\n');
    const out = [];
    for (const line of lines) {
        if (!/^\s*#{1,6}(?:$|\s|[^#])/.test(line)) continue;
        const range = volumeRange(line);
        if (range === null) continue;
        const name = line.replace(/^\s*#{1,6}\s*/, '')
            .replace(/[（(][^）)]*[)）]\s*$/, '')
            .replace(/第\s*\d+\s*[-–—~～]\s*\d+\s*章.*$/, '')
            .replace(/第\s*\d+\s*章\s*(?:起|开始|往后).*$/, '')
            .trim();
        out.push({ name: name === '' ? `第${out.length + 1}卷` : name, from: range.from, to: range.to });
    }
    return out.sort((a, b) => a.from - b.from);
}

/**
 * 按卷分组章节（纯函数）。落在任何卷区间外的章归「未分卷」（只在该组非空时出现）——
 * 静默丢章比多一个分组坏得多（作者会以为导出成功了）。
 * @param chapters assembleBookText 的输入
 * @param volumes  parseBookVolumes 的产物
 * @returns [{name, chapters}]
 */
export function groupChaptersByVolume(chapters, volumes) {
    const list = Array.isArray(volumes) ? volumes : [];
    if (list.length === 0) return [];
    const groups = list.map((v) => ({ name: v.name, chapters: [] }));
    const loose = { name: '未分卷', chapters: [] };
    const sorted = [...(chapters ?? [])].filter(Boolean).sort((a, b) => (a.chapter ?? 0) - (b.chapter ?? 0));
    for (const c of sorted) {
        const n = Number(c.chapter);
        // 与 gate.volumeSection 同规：重叠时取**最后一个**命中卷（后写的卷说了算）
        const idx = list.map((v, i) => ({ v, i })).filter(({ v }) => n >= v.from && n <= v.to).at(-1);
        if (idx === undefined) loose.chapters.push(c);
        else groups[idx.i].chapters.push(c);
    }
    const kept = groups.filter((g) => g.chapters.length > 0);
    if (loose.chapters.length > 0) kept.push(loose);
    return kept;
}

// ── docx ────────────────────────────────────────────────────────────────

// XML 1.0 非法字符：0x00–0x08 / 0x0B / 0x0C / 0x0E–0x1F（\t\n\r 合法）。
// 来源现实：novel_import 吃旧 txt，换页符（0x0C）常见——不剥的话 Word / 阅读器直接判
// 文件损坏。实体转义管不了它们（它们不是实体问题，是码位非法），必须先剥。
const XML_ILLEGAL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F]/g;

const xmlEscape = (s) => String(s ?? '')
    .replace(XML_ILLEGAL_CHARS, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** 单段 OOXML（heading=true 时用 Heading1 样式——lib/docx.js 的读侧认这个样式）。 */
function docxParagraph(text, { heading = false, indent = false } = {}) {
    const pPr = heading
        ? '<w:pPr><w:pStyle w:val="Heading1"/><w:spacing w:before="240" w:after="120"/></w:pPr>'
        : (indent ? '<w:pPr><w:ind w:firstLineChars="200" w:firstLine="420"/></w:pPr>' : '');
    if (text === '') return `<w:p>${pPr}</w:p>`;
    return `<w:p>${pPr}<w:r><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r></w:p>`;
}

/**
 * 章节 → .docx 字节（纯函数）。
 *
 * 最小可用 OOXML 包（Word/WPS 可开）：`[Content_Types].xml` + `_rels/.rels` +
 * `word/document.xml`，段样式只用 Heading1 + 正文（首行缩进两字符）。**故意不做**页眉页脚/
 * 目录/分节符——那是排版决定，属于作者与投稿模板；这里只保证「投出去能看、能改」。
 *
 * 与 lib/docx.js 的读侧闭环：`docxToMarkdown(buildDocx(...))` 能原样读回正文与章名
 * （test/export-formats.test.mjs 盯着这条）。
 * @param chapters [{chapter,title,versions}]
 * @param {object} meta {title, author, date}
 * @returns {Buffer}
 */
export function buildDocx(chapters, meta = {}) {
    const title = String(meta.title ?? '未命名').trim() || '未命名';
    const body = [docxParagraph(title, { heading: true })];
    if (String(meta.author ?? '').trim() !== '') body.push(docxParagraph(`作者：${meta.author}`));
    for (const c of chapters ?? []) {
        if (!c) continue;
        const latest = [...(c.versions ?? [])].sort((a, b) => b.version - a.version)[0];
        const content = latest?.content?.trim() ?? '';
        if (content === '') continue;
        // chapter 非整数（老数据/导入残缺）不硬造「第0章」——防御分支不该制造怪标题：
        // 有题名就只出题名，题名也空就连标题一起跳过（正文段仍按序导出）。
        const name = Number.isInteger(c.chapter)
            ? `第${c.chapter}章 ${String(c.title ?? '').trim()}`
            : String(c.title ?? '').trim();
        if (name.trim() !== '') body.push(docxParagraph(name.trim(), { heading: true }));
        for (const line of content.split('\n')) {
            const t = line.replace(/\s+$/, '');
            body.push(docxParagraph(t.trim(), { indent: t.trim() !== '' }));
        }
    }
    const documentXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        + `<w:body>${body.join('')}<w:sectPr/></w:body></w:document>`;
    // styles.xml：没有它时 document.xml 里的 Heading1 是**悬空样式引用**——Word/WPS
    // 会静默回落 Normal（能打开、标题却不加粗也不进大纲）。这里补最小样式表，
    // styleId 与 docxParagraph 里的 w:pStyle 逐字对应。
    const styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
        + '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>'
        + '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>'
        + '<w:pPr><w:keepNext/><w:outlineLvl w:val="0"/></w:pPr>'
        + '<w:rPr><w:b/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr></w:style>'
        + '</w:styles>';
    const docRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        + '</Relationships>';
    const contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        + '<Default Extension="xml" ContentType="application/xml"/>'
        + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
        + '</Types>';
    const rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
        + '</Relationships>';
    return buildZip([
        { name: '[Content_Types].xml', data: contentTypes },
        { name: '_rels/.rels', data: rels },
        { name: 'word/document.xml', data: documentXml },
        { name: 'word/styles.xml', data: styles },
        { name: 'word/_rels/document.xml.rels', data: docRels },
    ], meta.date);
}

// ── epub ────────────────────────────────────────────────────────────────

/** 确定性 UUID（同一本书同样的内容 → 同样字节，便于快照/去重）。 */
function stableUuid(seed) {
    const hex = createHash('sha1').update(String(seed ?? '')).digest('hex').slice(0, 32).split('');
    hex[12] = '5';
    hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
    const s = hex.join('');
    return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

/**
 * 章节 → .epub 字节（纯函数，EPUB 3）。
 *
 * 只做「能读」的最小包：mimetype（首条、不压缩）→ META-INF/container.xml →
 * OEBPS/content.opf + nav.xhtml + 每章一个 xhtml。不生成封面/元数据外链/CSS——
 * 平台投稿以 docx 为主，epub 的场景是自读与试读器。
 * @param chapters [{chapter,title,versions}]
 * @param {object} meta {title, author, date, language}
 * @returns {Buffer}
 */
export function buildEpub(chapters, meta = {}) {
    const title = String(meta.title ?? '未命名').trim() || '未命名';
    const author = String(meta.author ?? '').trim();
    const language = String(meta.language ?? 'zh-CN');
    const rows = [];
    for (const c of chapters ?? []) {
        if (!c) continue;
        const latest = [...(c.versions ?? [])].sort((a, b) => b.version - a.version)[0];
        const content = latest?.content?.trim() ?? '';
        if (content === '') continue;
        rows.push({ chapter: Number.isInteger(c.chapter) ? c.chapter : rows.length + 1, title: String(c.title ?? '').trim(), content });
    }
    if (rows.length === 0) throw new Error('没有可导出的正文——先写至少一章再导出 epub');
    const items = rows.map((r, i) => {
        const id = `ch${String(i + 1).padStart(3, '0')}`;
        const paras = r.content.split('\n').map((line) => {
            const t = line.trim();
            return t === '' ? '' : `<p>${xmlEscape(t)}</p>`;
        }).join('\n');
        const xhtml = '<?xml version="1.0" encoding="utf-8"?>\n'
            + '<!DOCTYPE html>\n'
            + `<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${xmlEscape(language)}" lang="${xmlEscape(language)}">\n`
            + `<head><meta charset="utf-8"/><title>第${r.chapter}章 ${xmlEscape(r.title)}</title></head>\n`
            + `<body><h1>第${r.chapter}章 ${xmlEscape(r.title)}</h1>\n${paras}\n</body></html>\n`;
        return { id, href: `${id}.xhtml`, text: xhtml, chapter: r.chapter, title: r.title };
    });
    const navList = items.map((it) => `<li><a href="${it.href}">第${it.chapter}章 ${xmlEscape(it.title)}</a></li>`).join('\n');
    const nav = '<?xml version="1.0" encoding="utf-8"?>\n'
        + '<!DOCTYPE html>\n'
        + '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="' + xmlEscape(language) + '">\n'
        + '<head><meta charset="utf-8"/><title>目录</title></head>\n'
        + `<body><nav epub:type="toc" id="toc"><h1>目录</h1><ol>\n${navList}\n</ol></nav></body></html>\n`;
    const manifest = items.map((it) => `<item id="${it.id}" href="${it.href}" media-type="application/xhtml+xml"/>`).join('\n');
    const spine = items.map((it) => `<itemref idref="${it.id}"/>`).join('\n');
    const modified = (meta.date instanceof Date ? meta.date : new Date(0)).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const uuid = stableUuid(`${title}\u0000${rows[0]?.content?.slice(0, 200) ?? ''}`);
    const opf = '<?xml version="1.0" encoding="utf-8"?>\n'
        + '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">\n'
        + '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\n'
        + `<dc:identifier id="bookid">urn:uuid:${uuid}</dc:identifier>\n`
        + `<dc:title>${xmlEscape(title)}</dc:title>\n`
        + `<dc:language>${xmlEscape(language)}</dc:language>\n`
        + (author === '' ? '' : `<dc:creator>${xmlEscape(author)}</dc:creator>\n`)
        + `<meta property="dcterms:modified">${modified}</meta>\n`
        + '</metadata>\n<manifest>\n'
        + '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>\n'
        + `${manifest}\n</manifest>\n<spine>\n${spine}\n</spine>\n</package>\n`;
    const container = '<?xml version="1.0" encoding="utf-8"?>\n'
        + '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n'
        + '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>\n'
        + '</container>\n';
    return buildZip([
        // ⚠️ mimetype 必须第一条且不压缩（EPUB OCF 规范）——buildZip 全 STORED 且按序写入，
        // 所以顺序在这里定，别在 buildZip 里重排。
        { name: 'mimetype', data: 'application/epub+zip' },
        { name: 'META-INF/container.xml', data: container },
        { name: 'OEBPS/content.opf', data: opf },
        { name: 'OEBPS/nav.xhtml', data: nav },
        ...items.map((it) => ({ name: `OEBPS/${it.href}`, data: it.text })),
    ], meta.date);
}
