// test/briefing-budget.test.mjs — P3「上下文预算真实化」：追加段不再是无上限的白吃。
//
// 旧行为：buildContextPack 有 contextBudgetChars 预算，但预简报之后又 push 了二十来段
// 完全不计数——作者调小旋钮压不住体量，回执里的 totalChars 与「预算」两个字对不上。
// 新契约（本文件钉住）：
//   ① contextBudgetChars 只约束**核心包**；追加段有独立硬预算（核心包的一半，下限 1200）；
//   ② 必需段（字数目标/全书方向/认知边界/待批提案）永远装，其余超预算即丢且**点名可见**；
//   ③ 回执给出两本账的用量与上限，且 totalChars === sum(sections)（口径不被篡改）。

import { test } from 'node:test';
import assert from 'node:assert/strict';

const BOOK = '预算书';

/** 假 io：只在被问到时返回准备好的内容，其余空（与 logic.test.mjs 的简报测法同款）。 */
function fakeIo({ rules = [] } = {}) {
    return {
        readText: async (rel) => {
            if (rel.includes('/大纲/细纲/')) return '# 第1章 雪夜\n\n## 本章必写场景\n\n- 码头相遇：她在雾里认出暗号。\n';
            if (rel.includes('全书大纲')) return '# 全书大纲\n\n## 第一卷《风起》第 1–30 章\n';
            return '';
        },
        readJson: async (rel) => {
            if (rel.includes('写法规则')) return rules;
            return null;
        },
        listNames: async () => [],
    };
}

function novelOf(extra = {}) {
    return {
        title: BOOK, genre: '仙侠', logline: '一句话立意：少年出海。', synopsis: '',
        cast: [], chapters: { '1': { title: '雪夜', summary: '上一章她在码头认出了暗号。', path: `${BOOK}/正文/第1章-雪夜-v1.md` } },
        proposals: [], approvals: { outline: { 2: true } },
        ...extra,
    };
}

/** 一批合法写法规则：12 条 × 约 200 字 ≈ 2400 字，足够把追加段预算打穿。 */
function bulkyRules() {
    return Array.from({ length: 12 }, (_, i) => ({
        id: `R${i + 1}`, name: `规则${i + 1}`, type: 'encourage', severity: 'low',
        patterns: [], instruction: '把这一段写厚写实，用具体动作与物件承担情绪，不要用形容词总结。'.repeat(4),
    }));
}

test('★ 预算紧张时按「离阻断判据的远近」装填，不按推入顺序：高优先级的写法规则挤掉先推的未覆盖场景', async () => {
    const { buildBriefing } = await import('../lib/briefing.js');
    // 未覆盖场景（优先级 60）推得早、体积大；写法规则（优先级 70）推得晚、体积小。
    // 剩余预算装不下两者 → 必须留写法规则（它命中即拒稿），丢掉未覆盖场景。
    const missed = Array.from({ length: 50 }, (_, i) => `场景${i + 1}在正文里没有落实的具体事件`);
    const novel = novelOf({
        chapters: {
            '1': { title: '雪夜', summary: 's', path: `${BOOK}/正文/第1章-雪夜-v1.md`, gate: { missedScenes: missed } },
        },
    });
    const rules = Array.from({ length: 4 }, (_, i) => ({
        id: `R${i + 1}`, name: `规则${i + 1}`, type: 'encourage', severity: 'low',
        patterns: [], instruction: '短句收束，别写长段落，段落之间留一个气口，动作先于情绪。',
    }));
    const b = await buildBriefing({
        config: { minChapterChars: 2000, maxChapterChars: 4000, contextBudgetChars: 1000 },
        io: fakeIo({ rules }), book: BOOK, novel, n: 2,
    });
    const names = b.sections.map((s) => s.name);
    assert.ok(names.includes('写法规则（本书纪律）'), '★ 优先级高的（命中即拒稿）必须先装');
    assert.ok(b.dropped.includes('未覆盖场景（历史章欠账）'), '★ 先推但优先级低的让位（否则被丢的会是更贴近阻断判据的那段）');
    assert.ok(b.budget.append <= b.budget.appendBudget, '无论怎么装都不许超预算');
});

test('★ 追加段有自己的硬预算：超了就丢、丢的段点名进 dropped 与 warnings', async () => {
    const { buildBriefing } = await import('../lib/briefing.js');
    // 1000 → 核心包 1000、追加段 1200（下限）；规则段约 2400 字，必然装不下
    const b = await buildBriefing({
        config: { minChapterChars: 2000, maxChapterChars: 4000, contextBudgetChars: 1000 },
        io: fakeIo({ rules: bulkyRules() }), book: BOOK, novel: novelOf(), n: 2,
    });
    assert.ok(b.dropped.includes('写法规则（本书纪律）'), `超预算的追加段必须进 dropped，实得 ${JSON.stringify(b.dropped)}`);
    assert.ok(b.warnings.some((w) => w.includes('追加段超出预算')), '必须有一条人话告警点名这件事');
    assert.ok(b.budget.append <= b.budget.appendBudget, `追加段用量不得超预算：${b.budget.append}/${b.budget.appendBudget}`);
    const names = b.sections.map((s) => s.name);
    assert.ok(names.includes('本章字数目标'), '必需段（字数目标）永远装');
    assert.ok(!names.includes('写法规则（本书纪律）'), '被丢的段不许偷偷留在 sections 里');
});

test('★ 预算充裕时追加段全进：规则段在场，且两本账相加等于 totalChars', async () => {
    const { buildBriefing } = await import('../lib/briefing.js');
    const b = await buildBriefing({
        config: { minChapterChars: 2000, maxChapterChars: 4000, contextBudgetChars: 6000 },
        io: fakeIo({ rules: bulkyRules() }), book: BOOK, novel: novelOf(), n: 2,
    });
    assert.ok(b.sections.some((s) => s.name === '写法规则（本书纪律）'), '6000 预算下（追加段 3000）规则段必须进来');
    assert.equal(b.budget.packBudget, 6000, '核心包预算=contextBudgetChars');
    assert.equal(b.budget.appendBudget, 3000, '追加段预算=核心包的一半');
    assert.equal(b.budget.total, b.totalChars, '回执报的合计必须等于真实注入量');
    const recomputed = b.sections.reduce((acc, s) => acc + s.content.length + s.name.length + 4, 0);
    assert.equal(b.totalChars, recomputed, 'totalChars 口径不得漂移（面板显示的就是模型看到的）');
});

test('★ 简报快照把两本账写成人话（作者能判断「我调旋钮有没有用」）', async () => {
    const { buildBriefing, briefingSnapshot } = await import('../lib/briefing.js');
    const b = await buildBriefing({
        config: { minChapterChars: 2000, maxChapterChars: 4000, contextBudgetChars: 6000 },
        io: fakeIo(), book: BOOK, novel: novelOf(), n: 2,
    });
    const snap = briefingSnapshot(b);
    const line = snap.lines.find((l) => l.includes('预算报账'));
    assert.ok(line, '快照必须有一条预算报账行');
    assert.match(line, /核心包 \d+\/6000/);
    assert.match(line, /追加段 \d+\/3000/);
});
