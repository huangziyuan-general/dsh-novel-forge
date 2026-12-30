// test/ux-cost.test.mjs — 第三轮真机验证「成本/体验/噪声」组的回归护栏（0.21.x）。
//
// 这组用例钉的是**成本与体验**面的修复（真机跑三章实测出来的）：
//   ① 字数：模型没有工具问字数 → 拿 shell 数字数 → 一章重生成四遍（正文成本翻倍）。
//   ② 回执：「还差 N 字」被读成「本章不够、赶紧重写」。
//   ③ 路径：回执不报书稿路径 → 模型靠 find/glob 猜（两轮纯浪费）。
//   ④ 回执渲染：align 回执首行是「已保存：undefined」。
//   ⑤ 文件名：标题里的章号不洗 → 「第2章-第-2-章-·-船票上的名字-v1.md」。
//   ⑥ 首稿标签：一次过的章也说「首稿≠成稿」（自相矛盾）。
//   ⑦ 单一意象：人名被当意象报（「换一个意象」——人名该出现几次就几次）。
//   ⑧ 进度阶梯：级别格与章号格写反 → 报错指错字段，模型照改还是错。
//   ⑨ 承诺书：没有「已兑现」状态 → 已完成的承诺继续硬注入、与新剧情打架。
//   ⑩ 噪声：每次 boot 都往 stderr 刷一行 Star 提示。

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { bootPlugin, chapterOf } from './helpers/plugin.mjs';
import { countChars, computeAudit, auditVerdict } from '../lib/audit.js';
import { sanitizeTitle } from '../lib/versioning.js';
import { topImages } from '../lib/noai-cross.js';
import { parseLadderLines } from '../lib/ladders.js';
import { parsePromiseClauses, promiseClauseStates, renderPromiseForInjection } from '../lib/promise-state.js';
import { firstDraftByChapter, sessionFatigue } from '../lib/health.js';

let h;
before(async () => { h = await bootPlugin(); });
after(() => { h?.cleanup(); });

// ── ① 字数预检（单一口径 + 工具面）────────────────────────────────────────

test('① 字数口径单一实现：先剥 markdown 强调标记，再去空白', () => {
    const text = '**他说**：“走。”\n\n第二段。';
    assert.equal(countChars(text), text.replace(/[\s*]/g, '').length, '口径＝剥强调标记后去空白');
    assert.ok(countChars('**加粗**') < '**加粗**'.length, '** 不计入字数');
});

test('① novel_chars 工具：给字数 + 本书区间 + 达标与否（模型不用再拿 shell 数）', async () => {
    const tool = h.tool('novel_chars');
    const book = '字数预检书';
    await h.tool('novel_project').execute({ action: 'init', book, title: '字数预检书' }, h.exec);
    const out = await tool.execute({ book, text: chapterOf(2600) }, h.exec);
    assert.equal(typeof out.chars, 'number');
    assert.ok(out.chars > 2000 && out.chars < 4000, '字数落在区间内');
    assert.equal(out.status, 'ok', '达标状态');
    assert.equal(out.min, 2000);
    assert.equal(out.target, 3000);
    // 低于下限 → below 且 margin 为负
    const low = await tool.execute({ book, text: '短。' }, h.exec);
    assert.equal(low.status, 'below');
    assert.ok(low.margin < 0);
});

// ── ② 回执措辞 ────────────────────────────────────────────────────────────

test('② 回执：过了下限但未达目标 → 明说「不要重写本章」', () => {
    const content = chapterOf(2200);
    const a = computeAudit({ content });
    const v = auditVerdict(a, { minChapterChars: 2000, maxChapterChars: 4000 }, {});
    const msg = (v.warnings ?? []).find((w) => w.includes('未达目标'));
    assert.ok(msg !== undefined, '应有「未达目标」的提醒');
    assert.match(msg, /不要重写本章/, '必须明说不要重写（否则模型整章重生成）');
});

// ── ③④ 路径与回执渲染 ────────────────────────────────────────────────────

test('③ 简报/status 回执带书稿路径（模型不靠 find/glob 猜）', async () => {
    const book = '路径书';
    await h.tool('novel_project').execute({ action: 'init', book, title: '路径书' }, h.exec);
    const brief = await h.tool('novel_briefing').execute({ book, chapter: 1 }, h.exec);
    assert.ok(brief.paths !== undefined, '简报回执要带 paths');
    assert.ok(brief.paths.root.includes(book));
    assert.ok(brief.paths.outline.includes('细纲'), '要给出本章细纲路径');
    const status = await h.tool('novel_project').execute({ action: 'status', book }, h.exec);
    assert.ok(status.paths !== undefined, 'status 回执要带 paths');
    assert.ok(status.paths.bookOutline.includes('全书大纲'));
});

test('④ align 回执首行不是「已保存：undefined」', async () => {
    const book = '对齐书';
    await h.tool('novel_project').execute({ action: 'init', book, title: '对齐书' }, h.exec);
    await h.tool('novel_outline').execute({
        action: 'save_book', book, outline: '### 卷一（第 1-5 章）\n- 第 1-5 章：查账。',
    }, h.exec);
    const out = await h.tool('novel_outline').execute({ action: 'align', book, chapter: 1 }, h.exec);
    // 渲染函数挂在 tool.output.render（宿主 defineTool 的位置，见 lib/tools/define-tool.js）；
    // 渲染结果是 ContentBlock 数组（textBlock），取其中的 text。
    const blocks = h.tool('novel_outline').output.render({ action: 'align', book, chapter: 1 }, out);
    const text = blocks.map((b) => b?.text ?? '').join('');
    assert.ok(!text.includes('undefined'), '回执里不许出现 undefined');
    assert.ok(!text.startsWith('已保存'), 'align 不是「已保存」动作');
    assert.match(text, /对齐报告/);
});

// ── ⑤ 文件名清洗 ─────────────────────────────────────────────────────────

test('⑤ 标题开头的章号不重复进文件名', () => {
    assert.equal(sanitizeTitle('第 2 章 · 船票上的名字'), '船票上的名字');
    assert.equal(sanitizeTitle('第2章-船票上的名字'), '船票上的名字');
    assert.equal(sanitizeTitle('第三章 风起'), '风起');
    assert.equal(sanitizeTitle('船票上的名字'), '船票上的名字', '普通标题不动');
    assert.equal(sanitizeTitle('第2章'), '第2章', '剥空了退回原文，不丢信息');
});

// ── ⑥ 首稿口径分流 ───────────────────────────────────────────────────────

test('⑥ 首稿标签按事实分流：一次过 → 首稿即成稿', () => {
    const once = firstDraftByChapter(JSON.stringify({ action: 'write_chapter/saved', chapter: 1, chars: 2100, session: 's1' }));
    assert.equal(once.get(1).rejected, false);
    const rejected = firstDraftByChapter([
        JSON.stringify({ action: 'write_chapter/rejected', chapter: 1, chars: 1700, session: 's1' }),
        JSON.stringify({ action: 'write_chapter/saved', chapter: 1, chars: 2100, session: 's1' }),
    ].join('\n'));
    assert.equal(rejected.get(1).rejected, true, '首稿那行是 rejected → 首稿≠成稿');
    const f = sessionFatigue([
        JSON.stringify({ action: 'write_chapter/saved', chapter: 1, chars: 2100, session: 's1' }),
    ].join('\n'), 's1');
    assert.equal(f.rejectedFirstDrafts, 0, '一次过 → 不配说「首稿≠成稿」');
});

// ── ⑦ 单一意象排除人物名 ─────────────────────────────────────────────────

test('⑦ 单一意象判据排除人物名（人名不是意象）', () => {
    // 人名 + 同一个动词 → 高频串就是「人名+动词」（真机实测：人被报成单一意象）
    // 名字用三字：两字名 +「坐在」会把唯一存活的 4-gram 压成「X坐在」（含虚字「在」
    // 被滤掉），3-gram 又被更长的串按包含关系吞掉 → 夹具本身报不出人名。
    const text = [
        '顾晏川坐在柜台后面，翻开旧账。',
        '顾晏川坐在门槛上，把灯挪近了些。',
        '顾晏川坐在船头，看着水面发愣。',
        '顾晏川坐在旧铺子门口，数着雨点。',
        '顾晏川坐在灯下，指尖压着那一行字。',
        '顾晏川坐在岸边的石阶上，没有出声。',
        '顾晏川坐在账房里，把笔搁下了。',
        '顾晏川坐在长凳尽头，盯着门外的雨。',
        '顾晏川坐在纸堆里，半天没动。',
    ].join('\n');
    const withName = topImages(text, { minCount: 3 });
    assert.ok(withName.some((x) => x.term.includes('顾晏川')), '不排除时人名会被当意象');
    const excluded = topImages(text, { minCount: 3, exclude: ['顾晏川'] });
    assert.ok(!excluded.some((x) => x.term.includes('顾晏川')), '排除人物名后不再报');
});

// ── ⑧ 进度阶梯字段换位 ───────────────────────────────────────────────────

test('⑧ 阶梯：级别格与章号格写反 → 自动对调并留痕（不再指错字段）', () => {
    const parsed = parseLadderLines('力量线|第3章前应到|3|突破场景后登账');
    assert.equal(parsed.errors.length, 0, '换位不该报错');
    assert.equal(parsed.lines[0].rungs[0].chapter, 3);
    assert.equal(parsed.lines[0].rungs[0].label, '3');
    assert.equal(parsed.notices.length, 1, '换位要留痕');
    assert.match(parsed.notices[0], /写反/);
});

// ── ⑨ 承诺书状态机 ───────────────────────────────────────────────────────

test('⑨ 承诺：已兑现的条目撤出硬注入（完成的承诺不再约束新章）', () => {
    const md = [
        '## 读者承诺清单',
        '- [x] 两章之内查清洗清河十年前沉船案真相，不挖坑不烂尾。',
        '- 每章结尾留钩子。',
    ].join('\n');
    const states = promiseClauseStates(parsePromiseClauses(md), { chapter: 3 });
    const done = states.filter((s) => s.status === 'fulfilled');
    assert.equal(done.length, 1, '打过勾的算已兑现');
    const { text, withdrawn } = renderPromiseForInjection(md, states);
    assert.equal(withdrawn.length, 1);
    assert.ok(!text.includes('查清洗清河'), '已兑现条目不进注入');
    assert.ok(text.includes('每章结尾留钩子'), '未兑现条目照旧注入');
});

test('⑨ 承诺：带期限且期限已过、没打勾 → 判逾期（欠账要点名）', () => {
    const md = '- 两章之内查清洗清河十年前沉船案真相。';
    const states = promiseClauseStates(parsePromiseClauses(md), { chapter: 3 });
    assert.equal(states[0].deadline, 2, '期限章号解析出来');
    assert.equal(states[0].status, 'overdue');
    const before = promiseClauseStates(parsePromiseClauses(md), { chapter: 2 });
    assert.equal(before[0].status, 'pending', '期限内不算逾期');
});

test('⑨ 承诺：期限写法全覆盖——「前 N 章」「一百章之内」也解析（不再静默漏判逾期）', () => {
    assert.equal(parsePromiseClauses('## 读者承诺\n- 前 3 章竖起悬念。')[0].deadline, 3);
    assert.equal(parsePromiseClauses('- 前3章必须打脸。')[0].deadline, 3);
    assert.equal(parsePromiseClauses('- 一百章之内揭晓身世。')[0].deadline, 100);
    const states = promiseClauseStates(parsePromiseClauses('- 前 3 章验收线。'), { chapter: 4 });
    assert.equal(states[0].status, 'overdue', '前 3 章 = 期限第 3 章，第 4 章已逾期');
});
