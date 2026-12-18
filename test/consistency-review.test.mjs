// test/consistency-review.test.mjs — 一致性复核的矛盾行解析（3/4 段兼容 + 确定性类别归一）。
//
// 当前提示词是 4 段（人物|类别|描述|证据）；模型漏类别段 / 旧格式是 3 段（人物|描述|证据）。
// 判型纪律（不猜语义）：第 2 段归一化后命中已知类别闭集 → 当类别段；否则按 3 段老格式，
// type 落 unknown。证据段可含竖线（slice 兜底），与 ledger 抽取同口径。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseConsistencyLines } from '../lib/consistency-review.js';

test('解析：4 段格式，类别段归一到已知类', () => {
    const raw = [
        '沈九|rule-violation|设定卡写「不与人争辩第二句」，正文里他连吼三句|他吼道：「都怪你！」',
        '铜铃|taboo-word|绝不说「滚」，正文里说出口|滚出去。',
        '老顾|personality-flip|设定「谨慎多疑」，正文里他贸然闯营|他拔刀就冲进营里。',
    ].join('\n');
    const rows = parseConsistencyLines(raw);
    assert.equal(rows.length, 3);
    assert.deepEqual(rows.map((r) => r.type), ['rule-violation', 'taboo-word', 'personality-flip']);
    assert.equal(rows[0].name, '沈九');
    assert.equal(rows[0].issue, '设定卡写「不与人争辩第二句」，正文里他连吼三句');
    assert.equal(rows[0].evidence, '他吼道：「都怪你！」');
});

test('解析：3 段老格式兼容（无类别段），type 落 unknown', () => {
    const rows = parseConsistencyLines('沈九|行为与设定卡矛盾|他明明怕火却跳进火堆');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].type, 'unknown');
    assert.equal(rows[0].issue, '行为与设定卡矛盾');
    assert.equal(rows[0].evidence, '他明明怕火却跳进火堆');
});

test('解析：证据原句含竖线时兜底切段（slice 不吞证据）', () => {
    const rows = parseConsistencyLines('沈九|rule-violation|描述|他说：「A|B」原句含竖线');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].evidence, '他说：「A|B」原句含竖线');
});

test('解析：「无矛盾」与乱形行被滤掉（形状不符自然丢弃，不靠关键字猜）', () => {
    const rows = parseConsistencyLines('无矛盾\n\n# 说明：这是解释不是矛盾行\n- 序号行也不是');
    assert.deepEqual(rows, []);
});

test('解析：类别段给中文标签也能归位（模型照提示词回中文）', () => {
    const rows = parseConsistencyLines('沈九|禁忌词|绝不说词出口|滚。');
    assert.equal(rows[0].type, 'taboo-word');
});

test('解析：4 段但类别拼写错位（下划线变体）整行拒收，不降级成 3 段污染证据', () => {
    // rule_violation 归一不到已知类：退化成 3 段会把类别词当成 issue、把「issue|证据」
    // 拼成一条伪证据——宁可丢行也不能静默记错。大小写变体（RULE-VIOLATION）属正常归一，不在此列。
    assert.deepEqual(parseConsistencyLines('沈九|rule_violation|设定要求谨慎|他拔刀就冲'), []);
    assert.equal(parseConsistencyLines('沈九|RULE-VIOLATION|设定要求谨慎|他拔刀就冲')[0].type, 'rule-violation');
    // 纯中文 3 段不受影响（证据原句本身可以含竖线）。
    const keep = parseConsistencyLines('沈九|设定要求谨慎|他拔刀就冲|一刀劈开门');
    assert.equal(keep.length, 1);
    assert.equal(keep[0].issue, '设定要求谨慎');
});

test('解析：maxLines 封顶（防灌爆，与 ledger 抽取同口径）', () => {
    const raw = Array.from({ length: 8 }, (_, i) => `人物${i}|unknown|描述|证据`).join('\n');
    const rows = parseConsistencyLines(raw, { maxLines: 3 });
    assert.equal(rows.length, 3);
});
