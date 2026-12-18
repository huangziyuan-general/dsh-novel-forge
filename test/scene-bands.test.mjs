// test/scene-bands.test.mjs — 场景分带基线（0.24.x）：
// 对话文戏 / 动作冲突 / 叙事过渡 三带分类、同带基线与回退规则。
//
// 口径：纯规则零模型。引号占比 ≥15% → 对话；动作密度 ≥25/千字 且短句（≤4字）
// 占比 ≥30% → 动作；其余叙事。同带样本 <3 章自动回退全书基线。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    classifySceneBand, computeBandBaselines, selectDimBases,
    judgeAgainstBaseline, styleGateIssues, SCENE_BANDS,
} from '../lib/style.js';

const DIALOGUE = '「你来啦。」她笑着说，「茶刚泡好。」他点点头，「路上冷吧？」她转身去把炉子拨亮。「嗯，风大。」';
const ACTION = '他拔刀。劈。刀光过处，门框断了。追兵扑到。他侧身，格开一记，反手一刀。血溅上墙。';
const NARRATION = '那天之后，驿站的日子回到了原样。铜铃还在檐下，只是不响了。有人路过时，会停一停，听一听。什么也没听见。';

test('场景分类：对话 / 动作 / 叙事三带方向正确', () => {
    assert.equal(classifySceneBand(DIALOGUE), 'dialogue');
    assert.equal(classifySceneBand(ACTION), 'action');
    assert.equal(classifySceneBand(NARRATION), 'narration');
});

test('场景分类：弯引号“”（AGENTS 规定的正文引号）同样判对话带', () => {
    const curly = '“你来啦。”她笑着说，“茶刚泡好。”他点点头，“路上冷吧？”她转身去把炉子拨亮。“嗯，风大。”';
    assert.equal(classifySceneBand(curly), 'dialogue');
    // 直角引号与弯引号混排也要按对白计。
    const mixed = '“你来啦。”她说，「茶刚泡好。」他点点头。';
    assert.equal(classifySceneBand(mixed), 'dialogue');
});

test('场景分类：空文本与异常输入落叙事带（兜底不误伤）', () => {
    assert.equal(classifySceneBand(''), 'narration');
    assert.equal(classifySceneBand(null), 'narration');
    assert.equal(classifySceneBand('# 标题\n'), 'narration');
});

test('场景带全集与标签查表', () => {
    assert.deepEqual(SCENE_BANDS, ['dialogue', 'action', 'narration']);
    assert.equal(typeof selectDimBases('x', null, null, 0).band, 'string');
});

/** 造一章带度量（measureStyleMetrics 的返回形状，只填判定相关维）。 */
function m(o) {
    return { chars: 1000, sentences: 10, syntax: o.syntax ?? 2, modifier: o.modifier ?? 20, abstract: o.abstract ?? 1, action: o.action ?? 30, hedging: 0, blank: 0 };
}

test('选维基线：旧基线缺 mu 不落 0（判 in-band，不误报 100% 偏差）', () => {
    const sel = selectDimBases('narration', null, { chapters: 6, dims: {} }, 6);
    assert.equal(sel.dimBases.syntax.mu, null);
    const judged = judgeAgainstBaseline(m({ syntax: 2 }), { dims: {} }, undefined, sel.dimBases);
    assert.equal(judged.dims.syntax.inBand, true);
});

test('分带基线：每带各算一条 μ/σ，样本不足标 sparse', () => {
    const chapters = [
        { band: 'dialogue', metrics: m({ syntax: 1.5, action: 5 }) },
        { band: 'dialogue', metrics: m({ syntax: 1.8, action: 6 }) },
        { band: 'dialogue', metrics: m({ syntax: 2.1, action: 7 }) },
        { band: 'action', metrics: m({ syntax: 1.2, action: 80 }) },
        { band: 'narration', metrics: m({ syntax: 2.4, action: 10 }) },
    ];
    const { bands, minChapters } = computeBandBaselines(chapters);
    assert.equal(minChapters, 3);
    assert.equal(bands.dialogue.chapters, 3);
    assert.equal(bands.dialogue.sparse, false, '3 章够样本不 sparse');
    assert.equal(bands.action.chapters, 1);
    assert.equal(bands.action.sparse, true, '1 章不足 3 章门槛，sparse');
    assert.equal(bands.narration.chapters, 1);
});

test('选维基线：同带够样本用同带 μ/σ/容差', () => {
    const full = { chapters: 6, dims: { syntax: { mu: 2, sigma: 0.2, tolerance: 30 }, modifier: { mu: 20, sigma: 4, tolerance: 25 }, abstract: { mu: 1, sigma: 0.5, tolerance: 35 }, action: { mu: 40, sigma: 20, tolerance: 50 }, hedging: { mu: 0, sigma: null, tolerance: 35 }, blank: { mu: 0, sigma: null, tolerance: 35 } } };
    const bands = {
        minChapters: 3,
        bands: {
            dialogue: { chapters: 3, sparse: false, dims: { syntax: { mu: 1.8, sigma: 0.2, tolerance: 20 }, modifier: { mu: 15, sigma: 1, tolerance: 30 }, abstract: { mu: 0, sigma: null, tolerance: 35 }, action: { mu: 6, sigma: 1, tolerance: 35 }, hedging: { mu: 0, sigma: null, tolerance: 35 }, blank: { mu: 0, sigma: null, tolerance: 35 } } },
            action: { chapters: 1, sparse: true, dims: {} },
            narration: { chapters: 1, sparse: true, dims: {} },
        },
    };
    const sel = selectDimBases('dialogue', bands, full, 6);
    assert.equal(sel.source, 'band');
    assert.equal(sel.dimBases.syntax.mu, 1.8);
    assert.match(sel.note, /对话文戏/);
    assert.match(sel.note, /同带 3 章/);
});

test('选维基线：同带样本不足回退全书基线，note 说明原因', () => {
    const full = { chapters: 6, dims: { syntax: { mu: 2, sigma: 0.2, tolerance: 30 }, modifier: { mu: 20, sigma: 4, tolerance: 25 }, abstract: { mu: 1, sigma: 0.5, tolerance: 35 }, action: { mu: 40, sigma: 20, tolerance: 50 }, hedging: { mu: 0, sigma: null, tolerance: 35 }, blank: { mu: 0, sigma: null, tolerance: 35 } } };
    const bands = {
        minChapters: 3,
        bands: {
            action: { chapters: 1, sparse: true, dims: { syntax: { mu: 1.2, sigma: null, tolerance: 35 } } },
            dialogue: { chapters: 0, sparse: true, dims: {} },
            narration: { chapters: 4, sparse: false, dims: {} },
        },
    };
    const sel = selectDimBases('action', bands, full, 6);
    assert.equal(sel.source, 'full');
    assert.equal(sel.dimBases.syntax.mu, 2, '回退后 mu 取全书基线');
    assert.match(sel.note, /仅 1 章/);
    assert.match(sel.note, /回退全书基线/);
});

test('选维基线：叙事带永远走全书基线（兜底带成分杂，同带对照无意义）', () => {
    const full = { chapters: 6, dims: { syntax: { mu: 2, sigma: 0.2, tolerance: 30 }, modifier: { mu: 20, sigma: 4, tolerance: 25 }, abstract: { mu: 1, sigma: 0.5, tolerance: 35 }, action: { mu: 40, sigma: 20, tolerance: 50 }, hedging: { mu: 0, sigma: null, tolerance: 35 }, blank: { mu: 0, sigma: null, tolerance: 35 } } };
    const bands = {
        minChapters: 3,
        bands: {
            narration: { chapters: 4, sparse: false, dims: { syntax: { mu: 2.4, sigma: 0.1, tolerance: 10 } } },
        },
    };
    const sel = selectDimBases('narration', bands, full, 6);
    assert.equal(sel.source, 'full');
    assert.equal(sel.dimBases.syntax.mu, 2);
});

test('写章链：动作章 + 同带基线够样本 → 按同带判，出带口径带 gateNote', () => {
    const full = {
        chapters: 8,
        dims: {
            syntax: { mu: 2.2, sigma: 0.3, tolerance: 30 },
            abstract: { mu: 1, sigma: 0.4, tolerance: 35 },
            modifier: { mu: 20, sigma: 4, tolerance: 25 },
            action: { mu: 40, sigma: 20, tolerance: 50 },
            hedging: { mu: 0, sigma: null, tolerance: 35 },
            blank: { mu: 0, sigma: null, tolerance: 35 },
        },
        bands: {
            dialogue: { chapters: 2, sparse: true, dims: {} },
            action: {
                chapters: 3, sparse: false,
                dims: {
                    syntax: { mu: 1.3, sigma: 0.1, tolerance: 15 },
                    abstract: { mu: 0, sigma: null, tolerance: 35 },
                    modifier: { mu: 10, sigma: 2, tolerance: 30 },
                    action: { mu: 70, sigma: 15, tolerance: 30 },
                    hedging: { mu: 0, sigma: null, tolerance: 35 },
                    blank: { mu: 0, sigma: null, tolerance: 35 },
                },
            },
            narration: { chapters: 3, sparse: false, dims: {} },
        },
        bandsMeta: { minChapters: 3 },
    };
    // 本章：动作章（动作密度 80，短句多），句法 1.1（同带 μ=1.3 带内），抽象 3（高于同带 μ=0）
    const gate = styleGateIssues({
        metrics: m({ syntax: 1.1, abstract: 3, action: 80 }),
        baselineRaw: { baseline: full },
        savedChapters: 8,
        band: 'action',
    });
    assert.equal(gate.status, 'ok');
    assert.match(gate.gateNote, /动作冲突/);
    assert.match(gate.gateNote, /同带 3 章/);
    // 全基线口径下句法 1.1 vs μ=2.2 也出带——但同带 μ=1.3 带内，不应报
    const dims = gate.issues.map((i) => i.dim);
    assert.ok(dims.includes('abstract'), '抽象度高应报');
    assert.ok(!dims.includes('syntax'), '句法在同带基线内，不应报');
});

test('写章链：同带基线 sparse 时自动回退全书，gateNote 说明回退原因', () => {
    const full = {
        chapters: 8,
        dims: {
            syntax: { mu: 2.2, sigma: 0.3, tolerance: 30 },
            abstract: { mu: 1, sigma: 0.4, tolerance: 35 },
            modifier: { mu: 20, sigma: 4, tolerance: 25 },
            action: { mu: 40, sigma: 20, tolerance: 50 },
            hedging: { mu: 0, sigma: null, tolerance: 35 },
            blank: { mu: 0, sigma: null, tolerance: 35 },
        },
        bands: {
            dialogue: { chapters: 0, sparse: true, dims: {} },
            action: { chapters: 1, sparse: true, dims: { syntax: { mu: 1.2, sigma: null, tolerance: 35 } } },
            narration: { chapters: 7, sparse: false, dims: {} },
        },
        bandsMeta: { minChapters: 3 },
    };
    const gate = styleGateIssues({
        metrics: m({ syntax: 2.2, abstract: 1 }),
        baselineRaw: { baseline: full },
        savedChapters: 8,
        band: 'action',
    });
    assert.equal(gate.status, 'ok');
    assert.match(gate.gateNote, /仅 1 章/);
    assert.match(gate.gateNote, /回退全书/);
    assert.deepEqual(gate.issues, []);
});

test('写章链：老基线（无 bands 段）零回归——band 传了也照走全基线', () => {
    const legacy = {
        chapters: 8,
        dims: {
            syntax: { mu: 2.2, sigma: 0.3, tolerance: 30 },
            abstract: { mu: 1, sigma: 0.4, tolerance: 35 },
            modifier: { mu: 20, sigma: 4, tolerance: 25 },
            action: { mu: 40, sigma: 20, tolerance: 50 },
            hedging: { mu: 0, sigma: null, tolerance: 35 },
            blank: { mu: 0, sigma: null, tolerance: 35 },
        },
    };
    const gate = styleGateIssues({
        metrics: m({ syntax: 2.2, abstract: 1 }),
        baselineRaw: { baseline: legacy },
        savedChapters: 8,
        band: 'action',
    });
    assert.equal(gate.status, 'ok');
    assert.equal(gate.gateNote, null, '老基线没有 bands 段，gateNote 保持 null（与 0.23 行为一致）');
});
