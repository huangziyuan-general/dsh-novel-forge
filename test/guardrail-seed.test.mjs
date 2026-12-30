// test/guardrail-seed.test.mjs — 护栏自动派生（lib/guardrail-seed.js 纯函数面）。
//
// 红线：
//   · 阶梯 ← 大纲卷节点（parseMilestones 单一实现）+ 世界书章号兑现点：源缺失 → 0 行 + notes，不猜；
//   · 条款 ← 世界书 always:true keywords：词表 100% 来自本书（不套通用题材词表）；
//   · 弧线基线 ← 人物卡实力行：卡里没提境界/实力 → 不给基线（不猜）；
//   · 合并侧**只补不覆盖**：作者删掉某线/某条款/某基线，重派生不重补（删改即权威）。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    seedLadderFromOutline, seedLadderFromWorldbook, seedPromiseTermLines,
    seedArcBaselines, seedNonNumericLadder, mergeSeedLadders, mergeSeedArcRows, mergeSeedTermLines,
} from '../lib/guardrail-seed.js';

const OUTLINE = [
    '# 全书大纲',
    '## 卷一 青石镇（第 1-30 章）',
    '- 双系统绑定，首日结算链（第 4 章）。',
    '- 黑风寨收网战（第 16-25 章）。',
    '## 卷二 县城（第 31-70 章）',
    '- 称霸县城，卷末钩子秘境邀请函。',
].join('\n');

test('★ 阶梯派生：大纲卷节点 → 「主线」线的级（章号=卷/节点 to）+ 源缺失 0 行带 notes', () => {
    const { lines, notes } = seedLadderFromOutline(OUTLINE);
    assert.equal(lines.length, 1, '一条主线');
    assert.equal(lines[0].name, '主线');
    assert.ok(lines[0].rungs.length >= 2, '卷末/节点各落一级（同章号合并）');
    assert.ok(lines[0].rungs.every((r) => Number.isInteger(r.chapter) && r.chapter >= 1), '章号合法');
    // 无大纲 → 0 行 + 说明（不炸不猜）
    const none = seedLadderFromOutline('');
    assert.equal(none.lines.length, 0);
    assert.ok(none.notes.length > 0, '源缺失进 notes');
});

test('★ 阶梯派生：世界书条目自报「第 N 章」兑现点 → 「设定·<id>」线；没标章号不猜', () => {
    const wb = [
        { id: 'feedback-rules', content: '首日结算链（第4章）揭晓规则。', always: true, keywords: [] },
        { id: 'heimingzhai', content: '黑风寨战书压顶。', always: false, keywords: [] }, // 无章号 → 不派生
    ];
    const { lines, notes } = seedLadderFromWorldbook(wb);
    assert.equal(lines.length, 1);
    assert.equal(lines[0].name, '设定·feedback-rules');
    assert.deepEqual(lines[0].rungs.map((r) => r.chapter), [4]);
    assert.ok(notes.length === 0);
});

test('★ 条款派生：always:true + keywords → 一行式条款行；非常驻/无词不派生', () => {
    const wb = [
        { id: 'dual-system', content: 'x', always: true, keywords: ['系统', '叮', '修为'] },
        { id: 'realm-ladder', content: 'y', always: false, keywords: ['练气'] }, // 非常驻 → 不派生
        { id: 'empty', content: 'z', always: true, keywords: [] },               // 无词 → 无从计数
    ];
    const { lines, notes } = seedPromiseTermLines(wb);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^常驻设定·dual-system\|系统,叮,修为\|1$/, '行式＝条款段单一口径（minHits 缺省 1）');
    assert.equal(notes.length, 0);
});

test('★ 弧线基线：人物卡实力行 → 开书基线（章 1 / flat / 可删改标记）；没提到不猜', () => {
    const cards = {
        沈岳: '# 沈岳\n**外在底色**：沈家族长，练气四层入世（绑定后连破九层）。\n## 关系网\nx',
        沈溪: '# 沈溪\n少年，卡里没写修炼上的基准。',
        沈彪: '',
    };
    const { rows, notes } = seedArcBaselines(['沈岳', '沈溪', '沈彪'], cards, 1, '2026-12-02T00:00:00Z');
    assert.equal(rows.length, 1, '只有沈岳给了基线');
    assert.equal(rows[0].character, '沈岳');
    assert.equal(rows[0].dimension, '开书基线');
    assert.equal(rows[0].chapter, 1, '基线章固定 1（单行 count<2 永不触发停滞误报）');
    assert.equal(rows[0].trend, 'flat');
    assert.match(rows[0].note, /自动生成/);
    assert.equal(rows[0].value, '**外在底色**：沈家族长，练气四层入世（绑定后连破九层）。');
    assert.match(notes.join('；'), /沈溪/, '没提到基准的人进 notes 不猜');
});

test('★ 合并：阶梯只补缺失线名（作者删掉的线不重补）', () => {
    const existing = [{ id: 'L1', name: '力量线', rungs: [{ chapter: 10, label: '筑基', check: '', reached: null }] }];
    const seed = [{ name: '主线', rungs: [{ chapter: 30, label: '卷一收网', check: '' }] }];
    const r1 = mergeSeedLadders(existing, seed);
    assert.deepEqual(r1.added, ['主线']);
    assert.equal(r1.lines.length, 2);
    // 作者把主线删了（existing 里没有「主线」）→ 再派生仍补（这是「只补空缺」语义；
    // 删的是「力量线」这种已派生线，则不会重补）：
    const r2 = mergeSeedLadders([{ id: 'L1', name: '主线', rungs: [] }], seed);
    assert.deepEqual(r2.added, [], '同名线已在 → 不重补（作者管理优先）');
});

test('★ 合并：弧线基线只补缺失 (人物,维度)；同维已有人工推进行不覆盖', () => {
    const existing = [{ character: '沈岳', dimension: '话语权', value: 'x', chapter: 5, trend: 'up', note: '', ts: 't' }];
    const seed = [
        { character: '沈岳', dimension: '开书基线', value: '四层', chapter: 1, trend: 'flat', note: '', ts: 't' },
        { character: '沈岳', dimension: '话语权', value: 'y', chapter: 1, trend: 'flat', note: '', ts: 't' }, // 已有人工行 → 不补
    ];
    const r = mergeSeedArcRows(existing, seed);
    assert.deepEqual(r.added, ['沈岳·开书基线']);
    assert.equal(r.rows.length, 2, '人工行不动');
});

test('★ 合并：条款行段缺失 → 追段（带自动生成标记）；段存在只补缺失行名', () => {
    // 无承诺书 → 追段
    const a = mergeSeedTermLines('', ['常驻设定·dual-system|系统,叮|1']);
    assert.equal(a.sectionExisted, false);
    assert.match(a.md, /## 可核验条款（自动生成，可删改）/);
    assert.match(a.md, /常驻设定·dual-system\|系统,叮\|1/);
    // 段已有该条款 → 不重补
    const b = mergeSeedTermLines(a.md, ['常驻设定·dual-system|系统,叮|1']);
    assert.equal(b.added.length, 0, '同名词条已在段里 → 不重补');
    // 段已有别的条款 → 只补新行名
    const c = mergeSeedTermLines(a.md, ['另一条|词A|1']);
    assert.deepEqual(c.added, ['另一条']);
    assert.match(c.md, /另一条\|词A\|1/);
    assert.match(c.md, /常驻设定·dual-system/, '旧条款保留');
});

// ── seed_ladders 把阶梯写脏的回归钉（2026-12-07 真实书稿三处根因）────────────────

test('★ 主线 label：卷头章区间括注必须整段剥掉（不留「（第」碎句）', () => {
    // 真实书稿实证：「## 卷一·某卷（第1–80章）」→ 节点文本「某卷（第1–80章）」，
    // 旧正则只剥「1–80章）」残留「某卷（第」，join 下一条成「某卷（第；节点…」。
    const { lines } = seedLadderFromOutline([
        '# 大纲',
        '## 卷一·某卷（第1–80章）',
        '- 主角＝某机构编外技术顾问。',
        '## 卷二·另一卷（第81–160章）',
        '- 主角被清算离局。',
    ].join('\n'));
    const main = lines.find((l) => l.name === '主线');
    assert.ok(main, '主线线在场');
    for (const rung of main.rungs) {
        assert.ok(!/\（第/.test(rung.label), `label 不许留半开括号碎句：${rung.label}`);
        assert.ok(!rung.label.includes('1–80') && !rung.label.includes('81–160'), `label 不许留章号区间：${rung.label}`);
    }
});

test('★ 主线 label：带空格的区间（第 1–3 章）同样整段剥掉，卷头主题词不抢具体章节节点', () => {
    const { lines } = seedLadderFromOutline([
        '# 大纲',
        '## 卷一：雨夜（第 1–3 章）',
        '- 第 1 章「多走的一刻」：角色甲发现刻漏每夜多走一刻。',
        '- 第 2 章「钟里旧名」：角色甲开锁窥钟见到旧布卷。',
        '- 第 3 章「三更换人」：角色丙验漏撕开封条一角。',
    ].join('\n'));
    const rung = lines[0].rungs.find((x) => x.chapter === 3);
    assert.ok(rung, '第 3 章有级');
    assert.ok(!/（第|（\s|雨夜；/.test(rung.label), `不得残留区间碎片或卷头占位：${rung.label}`);
    assert.ok(rung.label.includes('多走的一刻'), `label 要带具体章节节点：${rung.label}`);
    assert.ok(!rung.label.includes('第 1–3'), `不得残留章号区间：${rung.label}`);
});

test('★ 非数值弧线：有关键词但无「从X到Y」结构的设定 bullet 不派生（不误抽）', () => {
    // 真实书稿实证：卷内设定 bullet「主角＝某机构顾问…身份错位反复立威」「入某派为外门杂役…」
    // 命中 NON_NUMERIC_LINE 的关键词（身份/打脸）但没有弧线结构，旧实现走
    // slice(0,40) 兜底派生出带「-」「＝」前缀的截断垃圾线。修复后：无结构不派生。
    const { lines } = seedNonNumericLadder([
        '# 大纲',
        '## 卷一·某卷（第1–80章）',
        '- 主角＝某机构编外技术顾问，初版能力、可控八刃；体制内特勤轻视编外的身份错位反复立威。',
        '- 配角＝情报分析员，从盯他的测试数据到盯他这个人，感情线在搭档里长出来。',
        '## 卷二·另一卷（第81–160章）',
        '- 入某派为外门杂役（身份错位第三次打脸）。',
    ].join('\n'));
    assert.equal(lines.length, 1, '只有真弧线 1 条');
    assert.match(lines[0].name, /从盯他的测试数据到盯他这个人线/, '抽到的是配角的感情线');
    for (const l of lines) {
        assert.ok(!/^[-＝]/.test(l.name), `线名不许带 bullet/全等号前缀：${l.name}`);
        assert.ok(l.name.length <= 30, `线名不该是截断长句：${l.name}`);
    }
});
