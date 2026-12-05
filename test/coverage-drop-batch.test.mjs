// test/coverage-drop-batch.test.mjs — coverage-drop 只停批量起草这一条机器通道。
//
// 裁决：coverage-drop 是「宁松勿漏」的启发式旗标（quality-trend.js 近 3 章 <80%），
// 不满足确定性 block 的门槛 → 只停批量起草；单章 scene-not-covered 恒 warn、人工常开。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { planDraftBatch } from '../lib/batch-draft.js';

const BASE_NOVEL = {
    chapters: {}, approvals: { outline: { 1: true, 2: true } }, gateFailures: {},
};

test('planDraftBatch：coverageDrop=false 保持原有拦截口径（零回归）', () => {
    const plan = planDraftBatch({
        novel: BASE_NOVEL, from: 1, count: 2,
        availableOutlines: [1, 2], approvedOutlines: [1, 2],
    });
    assert.deepEqual(plan.ready, [1, 2]);
    assert.equal(plan.warnings.some((w) => w.includes('覆盖率')), false);
});

test('planDraftBatch：coverageDrop=true 逐章拦下批量，force 也不放行', () => {
    const plan = planDraftBatch({
        novel: BASE_NOVEL, from: 1, count: 2,
        availableOutlines: [1, 2], approvedOutlines: [1, 2],
        coverageDrop: true, force: true,
    });
    assert.deepEqual(plan.ready, []);
    assert.equal(plan.blocked.length, 2);
    for (const item of plan.items) {
        assert.match(item.reason, /coverage-drop/);
        assert.match(item.reason, /单章人工保存不受影响/);
    }
    assert.ok(plan.warnings.some((w) => w.includes('coverage-drop')));
});
