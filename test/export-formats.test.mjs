// test/export-formats.test.mjs — P5「导出补齐」：docx / epub / 分卷。
//
// 三件事各钉一条链：
//   ① docx 必须与 lib/docx.js 的**读侧闭环**（我们自己的导入器能原样读回章名与正文）——
//      这一条同时验了 OOXML 结构与 ZIP 写侧（中央目录/CRC/偏移），比"能打开"强得多；
//   ② epub 必须满足 OCF 的硬要求：mimetype 是**第一条且不压缩**，container/opf/nav 齐；
//   ③ 分卷必须与门禁同一份卷区间解析（gate.volumeRange），且**不许静默丢章**。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    buildDocx, buildEpub, parseBookVolumes, groupChaptersByVolume, assembleBookText,
} from '../lib/export.js';
import { docxToMarkdown, unzipEntry } from '../lib/docx.js';

const CHAPTERS = [
    { chapter: 1, title: '雪夜', versions: [{ version: 1, content: '码头的雾很重，她把灯笼拧亮了一格。\n\n他认得那枚当票。' }] },
    { chapter: 2, title: '义庄', versions: [{ version: 2, content: '最里面那口棺材没盖。' }] },
];

test('★ docx 与导入器闭环：写出去的字节能被 lib/docx.js 读回章名与正文', () => {
    const bytes = buildDocx(CHAPTERS, { title: '测试书' });
    assert.ok(Buffer.isBuffer(bytes) && bytes.length > 0);
    const md = docxToMarkdown(bytes);
    assert.ok(md.includes('# 测试书'), '书名行（Heading1）必须被读侧认成标题');
    assert.ok(md.includes('# 第1章 雪夜'), `章标题必须读得回来：\n${md}`);
    assert.ok(md.includes('# 第2章 义庄'), '第二章标题在场');
    assert.ok(md.includes('码头的雾很重，她把灯笼拧亮了一格。'), '正文逐字保留');
    assert.ok(md.includes('他认得那枚当票。'), '段内换行后的段落也在');
    // 确认是真的 ZIP（不是自造容器）：中央目录结尾记录存在
    assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50, 'EOCD 签名必须在尾部');
});

test('★ docx 最小包结构：Content_Types + _rels + document.xml 三件套齐', () => {
    const bytes = buildDocx(CHAPTERS, { title: '测试书', author: '某作者' });
    const types = unzipEntry(bytes, '[Content_Types].xml');
    const rels = unzipEntry(bytes, '_rels/.rels');
    const doc = unzipEntry(bytes, 'word/document.xml');
    assert.ok(types !== null && types.toString('utf8').includes('wordprocessingml.document.main+xml'));
    assert.ok(rels !== null && rels.toString('utf8').includes('officeDocument'));
    assert.ok(doc !== null && doc.toString('utf8').includes('<w:body>'));
    assert.ok(doc.toString('utf8').includes('某作者'), '作者行随文档写入');
});

test('★ docx 样式表闭环：Heading1 必须有定义且被 document 引用（不许悬空样式）', () => {
    const bytes = buildDocx(CHAPTERS, { title: '测试书' });
    const types = unzipEntry(bytes, '[Content_Types].xml').toString('utf8');
    const docRels = unzipEntry(bytes, 'word/_rels/document.xml.rels');
    const styles = unzipEntry(bytes, 'word/styles.xml');
    assert.ok(types.includes('/word/styles.xml'), 'Content_Types 必须登记 styles.xml（否则 Word 视为坏的包）');
    assert.ok(types.includes('wordprocessingml.styles+xml'), 'styles 的内容类型必须正确');
    assert.ok(docRels !== null && docRels.toString('utf8').includes('relationships/styles'), 'document 必须通过 rels 引用 styles.xml');
    assert.ok(styles !== null && styles.toString('utf8').includes('w:styleId="Heading1"'), 'Heading1 样式必须真实定义');
    const doc = unzipEntry(bytes, 'word/document.xml').toString('utf8');
    assert.ok(doc.includes('<w:pStyle w:val="Heading1"/>'), 'document 里的 Heading1 引用与 styles.xml 的 styleId 一致');
});

test('★ epub：mimetype 必须是第一条且不压缩（OCF 硬要求），container/opf/nav/章节齐', () => {
    const bytes = buildEpub(CHAPTERS, { title: '测试书', author: '某作者' });
    // mimetype 条目：local header 就在文件开头，method = 0（STORED），名字长度 8
    assert.equal(bytes.readUInt32LE(0), 0x04034b50, '第一条必须是 local header');
    assert.equal(bytes.readUInt16LE(8), 0, 'mimetype 必须不压缩（STORED）');
    assert.equal(bytes.toString('utf8', 30, 38), 'mimetype', 'mimetype 必须是第一条');
    assert.equal(bytes.toString('utf8', 38, 58), 'application/epub+zip', 'mimetype 内容必须逐字正确');
    const container = unzipEntry(bytes, 'META-INF/container.xml').toString('utf8');
    assert.ok(container.includes('OEBPS/content.opf'));
    const opf = unzipEntry(bytes, 'OEBPS/content.opf').toString('utf8');
    assert.match(opf, /version="3.0"/);
    assert.match(opf, /<dc:identifier id="bookid">urn:uuid:[0-9a-f-]{36}</);
    assert.match(opf, /<item id="nav" href="nav.xhtml"[^>]*properties="nav"/);
    assert.match(opf, /<spine>[\s\S]*ch001[\s\S]*ch002[\s\S]*<\/spine>/);
    const nav = unzipEntry(bytes, 'OEBPS/nav.xhtml').toString('utf8');
    assert.ok(nav.includes('第1章 雪夜') && nav.includes('第2章 义庄'), '目录两条都在');
    const ch1 = unzipEntry(bytes, 'OEBPS/ch001.xhtml').toString('utf8');
    assert.ok(ch1.includes('<h1>第1章 雪夜</h1>'));
    assert.ok(ch1.includes('码头的雾很重，她把灯笼拧亮了一格。'));
});

test('★ epub 拒绝空书：没有正文时报错，不产出打不开的空包', () => {
    assert.throws(() => buildEpub([], { title: '空书' }), /没有可导出的正文/);
    assert.throws(() => buildEpub([{ chapter: 1, title: 'x', versions: [{ version: 1, content: '   ' }] }]), /没有可导出的正文/);
});

test('★ 分卷解析与门禁同源：闭区间 + 开区间两种卷头都认', () => {
    const outline = [
        '# 全书大纲',
        '## 第一卷《风起》第 1–30 章',
        '- 少年出海',
        '## 第二卷《潮落》（第 31-60 章）',
        '## 第三卷《归墟》第 61 章起',
    ].join('\n');
    const vols = parseBookVolumes(outline);
    assert.equal(vols.length, 3, `三卷都要认出来：${JSON.stringify(vols)}`);
    assert.deepEqual(vols.map((v) => v.from), [1, 31, 61]);
    assert.equal(vols[0].name, '第一卷《风起》', '卷名要剥掉区间尾巴');
    assert.equal(vols[1].name, '第二卷《潮落》', '括号写法的区间也要剥掉');
    assert.equal(vols[2].to, Number.POSITIVE_INFINITY, '「第 61 章起」是开区间');
});

test('★ 分卷分组：区间外的章归「未分卷」，绝不静默丢章', () => {
    const vols = parseBookVolumes('## 第一卷《风起》第 1–2 章');
    const chapters = [
        { chapter: 1, title: 'a', versions: [{ version: 1, content: '甲' }] },
        { chapter: 2, title: 'b', versions: [{ version: 1, content: '乙' }] },
        { chapter: 9, title: 'c', versions: [{ version: 1, content: '丙' }] },
    ];
    const groups = groupChaptersByVolume(chapters, vols);
    assert.equal(groups.length, 2, '一卷 + 未分卷');
    assert.equal(groups[0].chapters.length, 2);
    assert.equal(groups[1].name, '未分卷');
    assert.equal(groups[1].chapters[0].chapter, 9);
    const total = groups.reduce((acc, g) => acc + g.chapters.length, 0);
    assert.equal(total, chapters.length, '★ 分组前后章数必须相等（丢章就是数据事故）');
});

test('★ 无卷结构时不分卷（回落到整本），assembleBookText 仍按真实章号', () => {
    assert.deepEqual(parseBookVolumes('# 大纲\n- 只有情节，没有卷头'), []);
    assert.deepEqual(groupChaptersByVolume(CHAPTERS, []), []);
    const text = assembleBookText(CHAPTERS, 'md');
    assert.ok(text.includes('## 第1章 雪夜') && text.includes('## 第2章 义庄'));
    // 同内容同时间戳 → 同字节（可复现，便于快照/去重）
    assert.deepEqual(buildEpub(CHAPTERS, { title: 'x' }), buildEpub(CHAPTERS, { title: 'x' }));
});

test('★ 二进制落盘走宿主 writeFile（不偷懒 base64 塞文本通道），守卫语义与 writeText 同构', async () => {
    const { createServerFsio } = await import('../lib/fsio.js');
    const writes = [];
    const files = new Map([['书/导出/《测试书》.docx', { type: 'file', version: 3, text: '' }]]);
    const fakeCtx = {
        fs: {
            async resolve(p) { return `/abs/${p}`; },
            async stat(target) { return files.get(target.slice(5)) ?? null; },
            async writeText() { throw new Error('docx 不该走文本通道'); },
            async writeFile(target, bytes, intent) { writes.push({ target, bytes, intent }); return { version: 4 }; },
        },
    };
    const fsio = createServerFsio(fakeCtx, '/root');
    const bytes = buildDocx(CHAPTERS, { title: '测试书' });
    await fsio.writeBytes('书/导出/《测试书》.docx', bytes);
    assert.equal(writes.length, 1);
    assert.ok(Buffer.isBuffer(writes[0].bytes), '字节原样交给 writeFile');
    assert.equal(writes[0].bytes.length, bytes.length);
    assert.deepEqual(writes[0].intent, { kind: 'replaceIfVersion', version: 3 }, '已有文件 → 守卫写（不静默覆盖）');
    assert.equal(writes[0].target, '/abs/书/导出/《测试书》.docx');
});

test('★ 宿主没有 writeFile 时响亮报错（不产出半截文件、不静默降级成文本）', async () => {
    const { createServerFsio } = await import('../lib/fsio.js');
    const fakeCtx = {
        fs: {
            async resolve(p) { return `/abs/${p}`; },
            async stat() { return null; },
            async writeText() { throw new Error('不该走文本通道'); },
        },
    };
    const fsio = createServerFsio(fakeCtx, '/root');
    await assert.rejects(() => fsio.writeBytes('书/导出/x.epub', buildEpub(CHAPTERS, { title: 'x' })), /没有 writeFile/);
});
