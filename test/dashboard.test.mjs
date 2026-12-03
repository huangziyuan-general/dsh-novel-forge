import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDashboard } from '../lib/dashboard.js';

test('buildDashboard：进度阶梯读数——逾期/停滞点名进「下一步动作」（report-only，不挡 readiness）', () => {
    const dash = buildDashboard({
        novel: { chapters: { 1: { chars: 2200, latest: 1 }, 2: { chars: 2300, latest: 1 } } },
        // 合法大纲且里程碑未到期 → 基线 readiness=ready；阶梯逾期在场也保持 ready（证明 report-only）
        bookOutline: '### 卷一（第 1-10 章）\n- 第 1-10 章：夺符、立派门。',
        chapterTexts: [],
        continuity: { ok: true, stats: { errors: 0, warnings: 0 }, issues: [] },
        diagnosis: { overall: '良', issues: [] },
        proposals: [],
        // 时点 = 已写最大章 2：力量线第 2 章级未登记实绩 → 逾期 + 停滞对（前级达标后下一级逾期）
        ladders: [
            {
                id: 'L1', name: '力量线',
                rungs: [
                    { chapter: 1, label: '筑基', check: '', reached: 1 },
                    { chapter: 2, label: '开宗', check: '立派门时登账', reached: null },
                ],
            },
        ],
    });
    // drift 透传：算完必须进返回对象（v1.12 真机 H——driftReadout 在路由层算完即弃的回归钉）
    const dashDrift = buildDashboard({ drift: { available: true, segments: [{ from: 1, to: 20, rate: 0.02, baseline: 0.05, drifted: false }], signatureAction: { available: true } } });
    assert.equal(dashDrift.drift?.available, true);
    assert.equal(dashDrift.drift?.signatureAction?.available, true);
    assert.equal(buildDashboard({}).drift, undefined, '无 drift 输入时键省略（lossless）');
    assert.equal(dash.ladders.present, true);
    assert.equal(dash.ladders.lines, 1);
    assert.equal(dash.ladders.overdue, 1, '第 2 章级逾期未登记');
    assert.equal(dash.ladders.stalled, 1, '筑基达标后开宗逾期 = 停滞对');
    assert.ok(dash.actions.some((a) => a.action === 'ladder' && a.level === 'warn' && /该走没走/.test(a.text)),
        '阶梯点名进下一步动作（warn 档，与质量警告同层）');
    // report-only：阶梯问题不改变 readiness（无硬伤/无欠账/大纲在场时仍是 ready）
    assert.equal(dash.readiness, 'ready');
});

test('buildDashboard：空/畸形阶梯台账 → present=false，不掺噪声、不动 actions', () => {
    const dash = buildDashboard({
        novel: { chapters: { 1: { chars: 2200, latest: 1 } } },
        bookOutline: '### 卷一（第 1-10 章）\n- 第 1-10 章：夺符、立派门。',
        chapterTexts: [],
        continuity: { ok: true, stats: { errors: 0, warnings: 0 }, issues: [] },
        diagnosis: { overall: '良', issues: [] },
        proposals: [],
        ladders: [null, { id: 'L9' }, '坏行'], // 畸形行全滤出
    });
    assert.equal(dash.ladders.present, false, '畸形/空台账 = 无阶梯面');
    assert.equal(dash.ladders.lines, 0);
    assert.ok(!dash.actions.some((a) => a.action === 'ladder'), '无台账不出阶梯动作');
    assert.equal(dash.readiness, 'ready');
});

test('buildDashboard：进度、提案、诊断与下一步动作聚合', () => {
    const novel = {
        stage: 'writing',
        chapters: {
            1: { title: '一', chars: 2000, latest: 1, summary: 'a' },
            3: { title: '三', chars: 2400, latest: 2, summary: 'b' },
        },
        proposals: [
            { id: 'P1', chapter: 3, status: 'pending', reason: '补钩子' },
            { id: 'P2', chapter: 3, status: 'pending', missing: true, reason: '' },
        ],
    };
    const dash = buildDashboard({
        novel,
        bookOutline: '### 卷一（第 1-10 章）\n- 第 1-10 章：码头据点战、夺符。',
        chapterTexts: [{ n: 1, text: '他到了码头，夺下符牌。' }],
        continuity: { ok: true, stats: { errors: 0, warnings: 2 }, issues: [] },
        diagnosis: { overall: '可', issues: ['第1章章末无强钩子'] },
        proposals: [
            { id: 'P1', chapter: 3, status: 'pending', reason: '补钩子' },
            { id: 'P2', chapter: 3, status: 'pending', missing: true, reason: '' },
        ],
        charConfig: { platform: 'qidian', charMin: 2000, charMax: 4000, charSource: 'platform' },
    });
    assert.equal(dash.progress.chapterCount, 2);
    assert.equal(dash.progress.maxChapter, 3);
    assert.deepEqual(dash.progress.missingChapters, [2]);
    assert.equal(dash.proposals.pending, 2);
    assert.equal(dash.proposals.missing, 1);
    assert.equal(dash.quality.warnings, 2);
    assert.equal(dash.diagnosis.issueCount, 1);
    assert.ok(dash.actions.some((a) => a.action === 'proposals' && /提案索引缺文件/.test(a.text)));
    assert.ok(dash.actions.some((a) => a.action === 'repair' && /章号断档/.test(a.text)));
    assert.equal(dash.readiness, 'blocked');
});

test('buildDashboard：健康书给 ready，并仍要求下一章 align', () => {
    const dash = buildDashboard({
        novel: { chapters: { 1: { chars: 2200, latest: 1 } } },
        bookOutline: '### 卷一（第 1-20 章）\n- 第 1-20 章：码头据点战、夺符。',
        chapterTexts: [{ n: 1, text: '他到了码头，夺下符牌。' }],
        continuity: { ok: true, stats: { errors: 0, warnings: 0 }, issues: [] },
        diagnosis: { overall: '良', issues: [] },
        proposals: [],
    });
    assert.equal(dash.readiness, 'ready');
    assert.equal(dash.progress.nextChapter, 2);
    assert.ok(dash.actions.some((a) => a.action === 'write' && /novel_outline align/.test(a.text)));
});

test('buildDashboard：平台审稿抽样聚成一份下一步判断，不再只给章级散表', () => {
    const dash = buildDashboard({
        novel: { chapters: { 1: { chars: 2200, latest: 1 } } },
        platformReviews: [
            {
                platform: 'qidian', name: '起点', chapter: 1, score: 70,
                passed: false, errorCount: 1, warningCount: 1,
                checks: [
                    { key: 'ending-hook', label: '章末钩子', ok: false, level: 'error', value: '无', target: '钩子', advice: '补悬念' },
                    { key: 'dialogue-ratio', label: '对话占比', ok: false, level: 'warn', value: '5%', target: '15%-45%', advice: '补对话' },
                ],
            },
            { platform: 'qidian', name: '起点', chapter: 2, score: 90, passed: true, errorCount: 0, warningCount: 0, checks: [] },
        ],
    });
    assert.equal(dash.platformReview.available, true);
    assert.equal(dash.platformReview.scanned, 2);
    assert.equal(dash.platformReview.errors, 1);
    assert.equal(dash.platformReview.warnings, 1);
    assert.equal(dash.platformReview.passed, 1);
    assert.equal(dash.platformReview.avgScore, 80);
    assert.equal(dash.readiness, 'attention');
    assert.equal(dash.actions[0].action, 'review');
    assert.match(dash.actions[0].text, /起点审稿命中 1 条硬伤、1 条警告/);
    assert.deepEqual(dash.platformReview.topIssues.map((x) => x.key), ['ending-hook', 'dialogue-ratio']);
});

// ── #4 漂移体检读数（横向段漂 + 招牌动作曲线，进驾驶舱）─────────────────────
import { driftReadout } from '../lib/dashboard.js';

test('driftReadout：有可核验条款词+招牌动作声明 → 两块 available；全缺 → 两块 false（旧书零回归）', () => {
    // 40 章，前 20 章有「修为」题材词、后 20 章没有（往少了漂）；招牌动作「开火」后 20 章近零
    const promise = [
        '## 可核验条款',
        '修为|修为,境界|1',
        '## 招牌动作',
        '开火|开火,射击|2',
    ].join('\n');
    const C = (n, text) => ({ n, text });
    const early = Array.from({ length: 20 }, (_, i) => C(i + 1, '修为提升开火开火' + '字'.repeat(90)));
    const late = Array.from({ length: 20 }, (_, i) => C(i + 21, '字'.repeat(100)));
    const r = driftReadout({ chapterTexts: [...early, ...late], promiseText: promise });
    assert.equal(r.xray.available, true, '有可核验条款词 → xray 可跑');
    assert.equal(r.signatureAction.available, true, '有招牌动作声明 → 曲线可跑');
    assert.ok(r.signatureAction.collapsed.length > 0, '后 20 章开火近零 → collapsed 点名');

    // 全缺（无条款无招牌动作段）→ 两块都 available:false（旧书零回归，面板整块省略）
    const none = driftReadout({ chapterTexts: [...early, ...late], promiseText: '# 承诺书\n自由散文，无结构化段。' });
    assert.equal(none.xray.available, false);
    assert.equal(none.signatureAction.available, false);
});
