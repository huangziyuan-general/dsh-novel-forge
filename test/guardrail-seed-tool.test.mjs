// test/guardrail-seed-tool.test.mjs — 护栏自动派生的工具面（真走 bootPlugin，AGENTS.md「客户端行为测试要真跑」）。
//
// 红线：
//   · guardrail_seed：init → 大纲 → 世界书 → 人物卡 之后跑，从**本书源文件**派生可删改默认
//     护栏（阶梯/可核验条款段/弧线基线）落盘——不是通用题材词表（写商战的书不会被套修仙词）；
//   · **只补缺不覆盖**：作者删掉派生线/条款/基线后重跑不重补（删改即权威）；
//   · 源缺失（没大纲/没世界书）→ 相应面 0 派生 + notes 说明，不炸不猜；
//   · 承诺书派生条款段带「自动生成，可删改」标记（作者一眼看得出这是派生不是权威）。

import { test } from 'node:test';
import assert from 'node:assert/strict';

const { bootPlugin } = await import('./helpers/plugin.mjs');

const OUTLINE = [
    '# 全书大纲',
    '## 卷一 青石镇（第 1-30 章）',
    '- 双系统绑定，首日结算链（第 4 章）。',
    '## 卷二 县城（第 31-70 章）',
    '- 称霸县城，卷末钩子。',
].join('\n');

test('★ guardrail_seed：从本书源文件派生三面护栏（词表 100% 来自本书）', async () => {
    const p = await bootPlugin({});
    const { tool, exec, read, readJson, exists, cleanup } = p;
    try {
        const B = '护栏派生书';
        await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '东方玄幻' }, exec);
        await tool('novel_outline').execute({ action: 'save_book', book: B, outline: OUTLINE }, exec);
        // 世界书：常驻设定词（系统/叮）——派生条款的词表来源（本书自己写的，不是通用表）
        await tool('novel_worldbook').execute({
            action: 'add', book: B, id: 'dual-system', always: true,
            keywords: '系统,叮,练气', content: '双系统镜像（第4章首日结算链）。',
        }, exec);
        // 人物卡：沈岳实力行 → 弧线基线
        await tool('novel_character').execute({
            action: 'save', book: B, name: '沈岳',
            card: '# 沈岳\n**外在底色**：族长，练气四层入世。\n',
        }, exec);

        const r = await tool('novel_project').execute({ action: 'guardrail_seed', book: B }, exec);
        assert.equal(r.action, 'guardrail_seed');
        // 阶梯：大纲卷节点派生「主线」（+ 世界书章号兑现点「设定·dual-system」）
        assert.equal(r.guardrailSeed.seeded.ladders, true, '阶梯派生');
        assert.ok(r.guardrailSeed.added.ladders.includes('主线'), '主线线在场');
        assert.ok(r.guardrailSeed.added.ladders.some((n) => n.startsWith('设定·dual-system')), '世界书兑现点在');
        // 弧线基线：沈岳实力行
        assert.equal(r.guardrailSeed.seeded.arcs, true, '弧线基线派生');
        assert.ok(r.guardrailSeed.added.arcs.includes('沈岳·开书基线'));
        // 可核验条款：世界书常驻词
        assert.equal(r.guardrailSeed.seeded.terms, true, '条款派生');
        assert.match(read(`${B}/设定/故事承诺书.md`), /## 可核验条款（自动生成，可删改）/);
        assert.match(read(`${B}/设定/故事承诺书.md`), /常驻设定·dual-system\|系统,叮,练气\|1/);
        // 落盘形状对（ladder 行 id 合法 / 基线行章 1）
        const ladders = readJson(`${B}/账本/阶梯.json`);
        assert.ok(ladders.every((l) => typeof l.id === 'string' && l.id.startsWith('L')), '阶梯线 id 走 L 前缀');
        // 真实书稿实证（L4×5）：多条新线同批派生时 id 必须递增不撞——旧实现 map 里读原数组
        // （新行还没填 id），每条都算出同一个 id，台账按 id 查就全乱了
        const ids = ladders.map((l) => l.id);
        assert.equal(new Set(ids).size, ids.length, `阶梯 id 全局唯一（实际 ${ids.join(' ')}）`);
        const arcs = readJson(`${B}/账本/arcs.json`);
        assert.ok(arcs.every((a) => a.chapter === 1 && a.trend === 'flat' && a.note.includes('自动生成')));
        // P0 金手指形态诊断：guardrail_seed 回执顺带出（升级触发×可计数共现风险档）
        assert.equal(typeof r.guardrailSeed.goldfinger.risk, 'string', 'goldfinger 诊断在场');
        assert.equal(typeof r.guardrailSeed.goldfinger.countHits, 'number');
        assert.equal(typeof r.guardrailSeed.goldfinger.nonNumericLadderLines, 'number');

        // 幂等：再跑一次不重补
        const r2 = await tool('novel_project').execute({ action: 'guardrail_seed', book: B }, exec);
        assert.equal(r2.guardrailSeed.seeded.ladders, false, '同名线已在 → 不重补');
        assert.equal(r2.guardrailSeed.seeded.terms, false, '条款已在 → 不重补');
    } finally { cleanup(); }
});

test('★ 只补缺不覆盖：作者改过的护栏不被派生重置（改名/改级保留）', async () => {
    const p = await bootPlugin({});
    const { tool, exec, readJson, writeJson, cleanup } = p;
    try {
        const B = '护栏改的书';
        await tool('novel_project').execute({ action: 'init', book: B, title: B }, exec);
        await tool('novel_outline').execute({ action: 'save_book', book: B, outline: OUTLINE }, exec);
        await tool('novel_project').execute({ action: 'guardrail_seed', book: B }, exec);
        // 作者**改**了「主线」的级（保留线名、改章号）→ 重跑 seed 不重置成派生值（同名线＝已管理）
        const ladders = readJson(`${B}/账本/阶梯.json`);
        const main = ladders.find((l) => l.name === '主线');
        main.rungs = [{ chapter: 999, label: '作者改的级', check: '作者改的验证法', reached: null }];
        writeJson(`${B}/账本/阶梯.json`, ladders);
        await tool('novel_project').execute({ action: 'guardrail_seed', book: B }, exec);
        const after = readJson(`${B}/账本/阶梯.json`);
        const mainAfter = after.find((l) => l.name === '主线');
        assert.equal(mainAfter.rungs.length, 1, '作者改的线不被派生覆盖');
        assert.equal(mainAfter.rungs[0].chapter, 999, '派生不重置作者的改动');
        assert.equal(mainAfter.rungs[0].label, '作者改的级');
    } finally { cleanup(); }
});

test('★ 源缺失：没大纲/没世界书 → 相应面 0 派生 + notes，不炸', async () => {
    const p = await bootPlugin({});
    const { tool, exec, cleanup } = p;
    try {
        const B = '护栏缺源书';
        await tool('novel_project').execute({ action: 'init', book: B, title: B }, exec);
        // 只有人物卡，没大纲没世界书
        await tool('novel_character').execute({ action: 'save', book: B, name: '甲', card: '# 甲\n实力：练气三层。\n' }, exec);
        const r = await tool('novel_project').execute({ action: 'guardrail_seed', book: B }, exec);
        assert.equal(r.guardrailSeed.seeded.ladders, false, '没大纲没世界书 → 阶梯不派生');
        assert.equal(r.guardrailSeed.seeded.terms, false, '没世界书 → 条款不派生');
        assert.equal(r.guardrailSeed.seeded.arcs, true, '有人物卡 → 弧线基线照派生');
        assert.ok(r.guardrailSeed.notes.some((n) => n.includes('大纲与世界书都还没有')), '缺源进 notes');
    } finally { cleanup(); }
});
