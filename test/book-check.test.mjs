// test/book-check.test.mjs — 零模型全书静态体检（lib/book-check.js + novel_quality check）。
//
// 口径：只读不落债——报告信号（伏笔超期/活跃上限、契约到期、弧线停走、台账脏行、
// 一致性 CED、noai 近章水位），修稿与结清是别的通道的事。判据全部复用现有纯函数，
// 本测试钉「汇总报告」本身：缺数据不谎报（available:false）、全干净给「通过」总判。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { bookCheckReport, ACTIVE_FORESHADOW_LIMIT, AGING_FORESHADOW_GAP, evidenceChainCheck, aliasDrift } from '../lib/book-check.js';
import { bootPlugin } from './helpers/plugin.mjs';

test('空数据：全干净 → ok=true，总判「通过」（不谎报、不造数）', () => {
    const rep = bookCheckReport({ maxWritten: 10, foreshadows: [], pledges: [], arcs: [], facts: [] });
    assert.ok(rep.summary[0].startsWith('静态体检通过'));
    assert.equal(rep.foreshadows.open, 0);
    assert.equal(rep.pledges.expired, 0);
    assert.equal(rep.arcs.stalled, 0);
    assert.equal(rep.ledgerIssues.count, 0);
});

test('伏笔：超期点名 + 活跃上限（默认 15）', () => {
    // 20 条未回收伏笔（plan=35 > 30，限内不算超期）+ 3 条 plan=10 < 30 → 超期
    const foreshadows = [];
    for (let i = 1; i <= 20; i++) foreshadows.push({ id: `F${i}`, setup: `伏笔${i}`, chapter: 1, plan: 35, payoffChapter: null });
    for (let i = 1; i <= 3; i++) foreshadows.push({ id: `O${i}`, setup: `超期${i}`, chapter: 1, plan: 10, payoffChapter: null });
    const rep = bookCheckReport({ foreshadows, maxWritten: 30 });
    assert.equal(rep.foreshadows.overdue, 3);
    assert.ok(rep.foreshadows.overdueIds?.includes('O1'));
    assert.equal(rep.foreshadows.overLimit, true, '23 > 15 → 清理提醒');
    assert.equal(ACTIVE_FORESHADOW_LIMIT, 15);
    assert.ok(rep.summary.some((s) => s.includes('超期未回收')));
    assert.ok(rep.summary.some((s) => s.includes('超过 15 条')));
    // 回收的伏笔不进活跃计数
    const paid = foreshadows.map((f, i) => (i < 5 ? { ...f, payoffChapter: 2 } : f));
    const rep2 = bookCheckReport({ foreshadows: paid, maxWritten: 30 });
    assert.equal(rep2.foreshadows.open, paid.length - 5);
});

test('契约：到期未登记终态点名（detectExpiredPledges 同判据，只报不落债）', () => {
    const pledges = [
        { id: 'P1', kind: 'pledge', subject: '沈九', statement: '三天内交族谱', chapter: 1, deadlineChapter: 5, status: 'open' },
        { id: 'P2', kind: 'pledge', subject: '沈九', statement: '守约', chapter: 1, deadlineChapter: 5, status: 'kept' },
    ];
    const rep = bookCheckReport({ pledges, maxWritten: 8 });
    assert.equal(rep.pledges.expired, 1, 'P1 到期未登记（P2 已 kept 不算）');
    assert.deepEqual(rep.pledges.expiredIds, ['P1']);
});

test('弧线：停走点名（需 ≥2 次推进 + 距 lastMove ≥15 章，maxWritten ≥20 才判）', () => {
    const arcs = [
        { character: '沈九', dimension: '信任度', value: '1', chapter: 1 },
        { character: '沈九', dimension: '信任度', value: '2', chapter: 10 },
    ];
    const rep = bookCheckReport({ arcs, maxWritten: 40 });
    assert.equal(rep.arcs.stalled, 1);
    assert.match(rep.arcs.stalledLines[0], /沈九·信任度/);
    // 旧书门槛：maxWritten 不足 20 章不判停走（避免新书误报）
    assert.equal(bookCheckReport({ arcs, maxWritten: 5 }).arcs.stalled, 0);
});

test('台账脏行 + 一致性 CED + noai 近章水位（缺数据带 available:false，不谎报）', () => {
    const rep = bookCheckReport({
        facts: [{ entity: '沈九', key: '境界', value: '斗师', chapter: 3 }, { entity: '坏行' }],
        consistencyMetrics: [
            { chapter: 1, chars: 10000, errors: 2, byType: { 'personality-flip': 1, 'taboo-word': 1 } },
        ],
        auditText: '',
        maxWritten: 10,
    });
    assert.equal(rep.ledgerIssues.count, 1, '缺章号行被点名');
    assert.match(rep.ledgerIssues.sample[0], /facts/);
    assert.equal(rep.consistency.available, true);
    assert.equal(rep.consistency.coveredChapters, 1);
    assert.equal(rep.consistency.topType, 'personality-flip', '加权后反转占头名（×2 权重）');
    assert.equal(rep.noai.available, false, '无审计行不带 noai 段');
});

test('伏笔老化（①，无计划且躺 ≥3 章）：超期之外接住「没写 plan 的伏笔」盲区', () => {
    const foreshadows = [
        { id: 'F1', setup: '有计划伏笔', chapter: 1, plan: 35, payoffChapter: null },   // 有计划 → 不算老化
        { id: 'F2', setup: '无计划刚埋', chapter: 28, plan: null, payoffChapter: null }, // 距已写 30 章只有 2 章（<3）→ 不算
        { id: 'F3', setup: '无计划躺久', chapter: 3, plan: null, payoffChapter: null },  // 躺 27 章 → 老化
        { id: 'F4', setup: '已回收', chapter: 1, plan: null, payoffChapter: 20 },        // 已回收 → 不进 open
    ];
    const rep = bookCheckReport({ foreshadows, maxWritten: 30 });
    assert.equal(rep.foreshadows.aging, 1, '只有 F3 老化（无计划 + 未回收 + 躺 ≥3 章）');
    assert.deepEqual(rep.foreshadows.agingIds, ['F3']);
    assert.equal(AGING_FORESHADOW_GAP, 3);
    assert.ok(rep.summary.some((s) => s.includes('无计划且已躺')));
    // 全干净时 aging=0 且 summary 不带老化提示
    const clean = bookCheckReport({ foreshadows: [foreshadows[0], foreshadows[1]], maxWritten: 30 });
    assert.equal(clean.foreshadows.aging, 0);
    assert.ok(!clean.summary.some((s) => s.includes('无计划')));
});

test('证据引文复核（②）：章节重写后已登记引文断链 → 点名；无 evidence 行 / 缺正文 → 不谎报', () => {
    const facts = [
        { entity: '沈九', key: '境界', value: '斗师', chapter: 3, evidence: '斗师大会的匾额还挂在堂上' },
        { entity: '铜铃', key: '持有', value: '沈九', chapter: 5, evidence: '他把铜铃揣进袖中' },
        { entity: '周晚', key: '生死', value: '活', chapter: 7 }, // 无 evidence 字段 → 不参与
    ];
    // 第3章最新正文已重写（引文消失）；第5章正文仍在
    const chapterTexts = { 3: '新正文完全换了', 5: '夜风里，他把铜铃揣进袖中，铃舌撞出一声轻响。' };
    const r = evidenceChainCheck(facts, { chapterTexts });
    assert.equal(r.checked, 2, '只查带 evidence 的两行（周晚·生死无 evidence 不参与）');
    assert.equal(r.broken.length, 1, '沈九·境界 的引文在第3章新正文里找不到了');
    assert.equal(r.broken[0].entity, '沈九');
    assert.equal(r.broken[0].chapter, 3);

    // 全书报告：传 chapterTexts 才出 evidence 段；不传 = 整段省略（零回归）
    const repWith = bookCheckReport({ facts, maxWritten: 10, chapterTexts });
    assert.equal(repWith.evidence.broken, 1);
    assert.ok(repWith.summary.some((s) => s.includes('证据引文')));
    const repWithout = bookCheckReport({ facts, maxWritten: 10 });
    assert.equal(repWithout.evidence, undefined, '没传章节正文 → evidence 段整体省略（键可选）');

    // 该章正文缺失（chapterTexts 没这个键）→ 该行不判、计入 skipped，不谎报断链
    const skipped = evidenceChainCheck(facts, { chapterTexts: {} });
    assert.equal(skipped.skipped, 2);
    assert.equal(skipped.broken.length, 0, '缺正文的章不判断链（缺数据 ≠ 断链）');

    // 无任何 evidence 行 → null（无检查对象）
    assert.equal(evidenceChainCheck([{ entity: 'x', key: 'y', chapter: 1 }]), null);
});

test('别名漂移（③）：核心名相等、写法 ≥2 才报；前缀/不同实体不误报', () => {
    // 真例：沈九 / 沈九(主角) / 沈九（主角） → 核心名都是「沈九」
    const r = aliasDrift(['沈九', '沈九(主角)', '沈九（主角）', '陈', '陈定山', 'john', 'JOHN', 'john.', '青石镇', '黑风寨']);
    assert.equal(r.count, 2, '两组漂移：沈九系 + john 系');
    const byName = Object.fromEntries(r.groups.map((g) => [g.name, g]));
    assert.deepEqual(byName['沈九'].aliases, ['沈九', '沈九(主角)', '沈九（主角）'], '组内写法按长度升序');
    assert.deepEqual(byName['john'].aliases, ['john', 'JOHN', 'john.'], '大小写/尾点归一到同一核心');
    assert.equal(byName['陈'], undefined, '「陈」与「陈定山」是不同实体（前缀≠同人）——误报即判据有病');

    // 单一写法不算漂移
    assert.equal(aliasDrift(['沈九', '青石镇']).count, 0, '两个互不相关的实体名 → 无漂移');
    assert.equal(aliasDrift([]).count, 0);
    assert.equal(aliasDrift(['沈九']).count, 0, '池 <2 名不判');

    // 重复名去重后 = 单一写法 → 不算漂移（重复本身无意义）
    assert.equal(aliasDrift(['沈九', '沈九', '青石镇']).count, 0);

    // 报告联动：aliases 段有漂移才出；summary 点名；无漂移整段省略（零回归）
    const repWith = bookCheckReport({
        facts: [
            { entity: '沈九', key: '境界', value: '斗师', chapter: 1 },
            { entity: '沈九(主角)', key: '位置', value: '城北', chapter: 2 },
        ],
        relations: [{ a: 'john', b: 'JOHN', relation: '盟友', value: '是', chapter: 1 }],
        cognition: [{ subject: '沈九', verb: 'knows', info: '土不会说谎', chapter: 1 }],
        cast: ['陈', '陈定山'],
        maxWritten: 3,
    });
    assert.equal(repWith.aliases.drifted, 2, '沈九系（facts 两写法）+ john 系（relations）');
    assert.ok(repWith.summary.some((s) => s.includes('别名漂移')));
    // cast 里「陈」「陈定山」不同实体 → 不在报告里（不误报）
    assert.ok(!repWith.summary.some((s) => s.includes('陈定山')));

    const repClean = bookCheckReport({
        facts: [{ entity: '沈九', key: '境界', value: '斗师', chapter: 1 }],
        relations: [],
        cognition: [],
        cast: ['青石镇'],
        maxWritten: 3,
    });
    assert.equal(repClean.aliases, undefined, '无漂移 → aliases 段整体省略（键可选，零回归）');
});

test('张力塌陷（②）：pacing 传了才出 tension 段；连续低张力点名、缺分/无塌陷整段省略', () => {
    // 3 连低（≤2 分）→ 出塌陷段
    const pacing = {
        chapters: {
            '1': { types: [], tier: 'normal', tension: 1 },
            '2': { types: [], tier: 'normal', tension: 2 },
            '3': { types: [], tier: 'normal', tension: 1 },
            '4': { types: ['conflict'], tier: 'fast', tension: 4 },
        },
    };
    const rep = bookCheckReport({ pacing, maxWritten: 4 });
    assert.equal(rep.tension.available, true);
    assert.deepEqual(rep.tension.flatRuns, [{ from: 1, to: 3 }], '第1–3章连续 ≤2 分 = 塌陷');
    assert.ok(rep.summary.some((s) => s.includes('张力塌陷')));

    // 无塌陷（高分章）→ tension 段整体省略（键可选，零回归）
    const clean = bookCheckReport({
        pacing: { chapters: { '1': { tension: 3 }, '2': { tension: 4 } } },
        maxWritten: 2,
    });
    assert.equal(clean.tension, undefined, '无塌陷 → tension 段省略');
    // 没传 pacing（旧调用方）→ 同样不出段
    assert.equal(bookCheckReport({ maxWritten: 2 }).tension, undefined, '没传 pacing = 没检查对象');
    // 缺 tension 分的旧记录 → 曲线为空、不谎报塌陷
    const legacy = bookCheckReport({
        pacing: { chapters: { '1': { tier: 'slow' }, '2': { tier: 'slow' }, '3': { tier: 'slow' } } },
        maxWritten: 3,
    });
    assert.equal(legacy.tension, undefined, '旧记录无 tension 分 → 不断链、不谎报');
});

test('★ 工具面：novel_quality check 走真 schema 校验器 + 伏笔/契约数据面联动', async () => {
    const p = await bootPlugin({});
    const { tool, exec, cleanup } = p;
    try {
        const B = '全书体检书';
        await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '玄幻' }, exec);
        // 伏笔（未回收、plan 缺省）+ 契约（到期）落账本面
        await tool('novel_ledger').execute({ action: 'foreshadow_setup', book: B, chapter: 1, setup: '自检伏笔' }, exec);
        await tool('novel_ledger').execute({
            action: 'pledge_setup', book: B, chapter: 1, kind: 'pledge', statement: '三天内交族谱',
            deadlineChapter: 3, subject: '测者甲',
        }, exec);
        const v = await tool('novel_quality').execute({ action: 'check', book: B }, exec);
        assert.equal(v.action, 'check');
        assert.equal(v.check.foreshadows.open, 1, '活跃伏笔 1 条（限内不提醒）');
        assert.equal(v.check.pledges.expired, 0, '契约到期章 3 > 已写章数（0 章正文）→ 不判超期');
        assert.ok(Array.isArray(v.check.summary));
        // 宿主真校验器（同 smoke 先例）：check 回执全键过 output.schema lossless 校验
        const { validateJsonSchemaValue } = await import('@deepseek-ai/dsh-tools');
        assert.deepEqual(
            validateJsonSchemaValue(tool('novel_quality').output.schema, v),
            [], 'novel_quality check 回执违反自身 output.schema',
        );
    } finally {
        await cleanup();
    }
});

test('★ 一致性段不吞兜底文案：CED 全净时 summary 仍有「静态体检通过」', () => {
    const rep = bookCheckReport({
        maxWritten: 10, foreshadows: [], pledges: [], arcs: [], facts: [],
        consistencyMetrics: [{ chapter: 1, chars: 10000, errors: 0, byType: {} }],
    });
    assert.equal(rep.consistency.available, true, '一致性段在');
    assert.ok(rep.summary.some((s) => s.startsWith('静态体检通过')),
        '★ 早返回分支也走兜底（旧实现 summary 为空数组，展示只剩空的「通过」）');
});
