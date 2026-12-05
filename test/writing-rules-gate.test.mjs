// test/writing-rules-gate.test.mjs — 书级写法规则进提交链（⑭ 维）回归钉。
//
// 钦定（2026-12-04，用户问「这次修改能从代码层级解决格言式聊天/低级语病吗」）：
// 写法规则此前只进简报 + 手动 noai 扫描（report-only），提交链零拦截——模型把病句
// 写完就落盘。现接进 content-gate ⑭ 维（与 ⑫⑬ 同档同接线形状）：
//   forbidden 命中 ≥1 → blocking（write-rule-forbidden，force 可放行→审计+hard 债 write-rule-forced）
//   risk 成片 ≥2      → warning（write-rule-risk，近 3 章 ≥2 章落 minor 批次债）
//   encourage          → 不进门禁（不罚缺失，只走简报推荐位）
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { writingRulesGateHits, writingRulesRiskDebtItems, validRuleRow } from '../lib/writing-rules.js';
import { DEBT_CODES } from '../lib/quality-debt.js';
import { contentGate } from '../lib/content-gate.js';

const RULES = [
    { id: 'R1', name: '金句腔', type: 'forbidden', severity: 'high', patterns: ['不在此列', '规矩是'], instruction: '对白一律落地' },
    { id: 'R2', name: '玄学词', type: 'risk', severity: 'medium', patterns: ['听天由命'], instruction: '换成具体动作' },
    { id: 'R3', name: '对白加毛边', type: 'encourage', severity: 'low', patterns: [], instruction: '对白加口语摩擦' },
];

test('forbidden 命中 ≥1 → blocking（确定性词面错误，错了就是错）', () => {
    const hits = writingRulesGateHits('铁疙瘩不在此列。', RULES);
    assert.equal(hits.blocking.length, 1);
    assert.equal(hits.blocking[0].code, 'write-rule-forbidden');
    assert.equal(hits.blocking[0].rule, '金句腔');
    assert.equal(hits.blocking[0].hits, 1);
    assert.ok(hits.blocking[0].message.includes('对白一律落地'), '处方随命中带出（模型看到拒绝理由就改）');

    // 零命中 → 空
    const clean = writingRulesGateHits('他转身走了。', RULES);
    assert.equal(clean.blocking.length, 0);
});

test('risk 单词不计、成片 ≥2 才报（与 noai-scan 同一口径，不判死刑）', () => {
    const single = writingRulesGateHits('扔出去基本听天由命。', RULES);
    assert.equal(single.warnings.length, 0, '单词正常（同 noai-scan 的 risk 阈值纪律）');
    const dense = writingRulesGateHits('扔出去听天由命。接不住也听天由命。', RULES);
    assert.equal(dense.warnings.length, 1);
    assert.equal(dense.warnings[0].code, 'write-rule-risk');
});

test('encourage 不进门禁（命中不罚、缺失不拦）', () => {
    const hits = writingRulesGateHits('「哪能啊，我从不赖账。」'.repeat(5), RULES);
    assert.equal(hits.blocking.length + hits.warnings.length, 0);
});

test('台账空 / 没传 → 整段静默（零回归，旧书没台账照旧跑）', () => {
    assert.equal(writingRulesGateHits('铁疙瘩不在此列。', []).blocking.length, 0);
    assert.equal(writingRulesGateHits('铁疙瘩不在此列。', null).blocking.length, 0);
    assert.equal(writingRulesRiskDebtItems({ content: 'x', chapter: 1, rules: [] }).length, 0);
});

test('坏行先滤（validRuleRow 同工具口径）', () => {
    const hits = writingRulesGateHits('铁疙瘩不在此列。', [...RULES, { name: '缺型缺词', patterns: 'x' }]);
    assert.equal(hits.blocking.length, 1, '坏行不炸、合法行照判');
});

test('★ content-gate ⑭ 维：forbidden 进 blocking（模型写章当场拒稿），risk 进 warning 不进 blocking', () => {
    const gate = contentGate({
        content: '稽查员拦住他：“编外时段是十一点半之后。铁疙瘩不在此列。”',
        chapter: 2,
        writingRules: RULES,
    });
    assert.equal(gate.ok, false, 'forbidden 命中必须拒稿');
    assert.ok(gate.blocking.some((b) => b.code === 'write-rule-forbidden'));
    assert.ok(gate.checks.writingRules !== undefined, '判定结果进 checks（回显面）');

    // risk 成片 → warning，但**不拒稿**
    const riskGate = contentGate({
        content: '他扔出去基本听天由命。接不住了，还是听天由命。',
        chapter: 3,
        writingRules: RULES,
    });
    assert.equal(riskGate.ok, true, 'risk 是 warning 维，不得进 blocking');
    assert.ok(riskGate.warnings.some((w) => w.code === 'write-rule-risk'));

    // 不传 writingRules（旧调用方）→ 无 ⑭ 命中，零回归
    const bare = contentGate({ content: '铁疙瘩不在此列。', chapter: 4 });
    assert.equal(bare.blocking.filter((b) => b.code === 'write-rule-forbidden').length, 0);
});

test('risk 批次债：近 3 章 ≥2 章成片才落（窗口纪律同 ⑫⑬）', () => {
    const dense = '扔出去听天由命。接不住也听天由命。';
    const clean = '他抬手拦住了门。';
    assert.equal(
        writingRulesRiskDebtItems({ content: dense, chapter: 3, rules: RULES, history: [
            { no: 1, content: clean }, { no: 2, content: clean },
        ] }).length, 0, '单章成片不落债');
    const items = writingRulesRiskDebtItems({ content: dense, chapter: 3, rules: RULES, history: [
        { no: 1, content: clean }, { no: 2, content: dense },
    ] });
    assert.equal(items.length, 1);
    assert.equal(items[0].code, 'write-rule-risk');
    assert.equal(writingRulesRiskDebtItems({ content: dense, chapter: 0, rules: RULES }).length, 0, '章号 <1 不产债');
});

test('债码登记在 DEBT_CODES 单一真相（minor/hard 两档）', () => {
    assert.equal(DEBT_CODES['write-rule-risk'], 'minor');
    assert.equal(DEBT_CODES['write-rule-forced'], 'hard', 'force 越过 forbidden = 硬门禁放行，与 content-gate-forced 同档');
});
