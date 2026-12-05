// test/hard-debt-gate.test.mjs — 硬债分通道结算关（三轮圆桌裁决的落点）。
//
// 三条红线：
//   · 只认 quality-debt 的单一真相表（level=hard / hard 债码），不认伪造级别；
//   · 机器/批量通道遇未结 hard 债 → blocked，force 也不放行（闸只砍机器惯性）；
//   · 人工通道（committedBy='user'）永不 block：复核清单置顶 + force 历史进回执。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { hardDebtGate, pendingHardDebts, HARD_DEBT_REJECT_PREFIX } from '../lib/hard-debt-gate.js';
import { GATE_REJECT_RE, isGateRejection, GateRejectionError } from '../lib/chapter-commit.js';

function novelWith(debts) {
    return { quality: { debts } };
}

test('pendingHardDebts：只取未结 hard（level 或债码），按章号升序', () => {
    const novel = novelWith({
        3: [{ code: 'noai', level: 'minor', message: '局部' }],
        1: [{ code: 'content-gate-forced', level: 'hard', message: '越内容门禁' }],
        2: [{ code: 'outline-banned-forced', message: '越禁项（无 level 靠债码判定）' }],
    });
    const rows = pendingHardDebts(novel);
    assert.deepEqual(rows.map((r) => r.chapter), [1, 2]);
    assert.equal(rows[0].code, 'content-gate-forced');
    assert.equal(rows[1].code, 'outline-banned-forced');
});

test('pendingHardDebts：空债表 / 坏形状不炸，返回空数组', () => {
    assert.deepEqual(pendingHardDebts(null), []);
    assert.deepEqual(pendingHardDebts({}), []);
    assert.deepEqual(pendingHardDebts(novelWith(null)), []);
    assert.deepEqual(pendingHardDebts(novelWith([])), []);
    assert.deepEqual(pendingHardDebts(novelWith({ 1: [null, 'x', { code: 'x', level: 'hard' }] })).length, 1);
});

test('hardDebtGate：机器通道有未结硬债 → block，文案带 force 历史与结清指引', () => {
    const novel = novelWith({ 1: [{ code: 'content-gate-forced', level: 'hard', message: 'A' }] });
    const gate = hardDebtGate({ novel, committedBy: 'agent' });
    assert.equal(gate.machine, true);
    assert.equal(gate.blocked, true);
    assert.equal(gate.count, 1);
    assert.match(gate.reason, /^硬债未结清/);
    assert.match(gate.reason, /第1章 content-gate-forced/);
    assert.match(gate.reason, /novel_quality/);
    // force 也不放行：判定只看通道 + 存量债，没有 force 参数可绕过
    assert.equal(hardDebtGate({ novel, committedBy: 'agent' }).blocked, true);
});

test('hardDebtGate：人工通道永不 block，只出复核清单（force 主权在作者）', () => {
    const novel = novelWith({ 1: [{ code: 'write-rule-forced', level: 'hard', message: 'B' }] });
    const gate = hardDebtGate({ novel, committedBy: 'user' });
    assert.equal(gate.machine, false);
    assert.equal(gate.blocked, false);
    assert.equal(gate.reason, '');
    assert.match(gate.reviewLine, /第1章 write-rule-forced：B/);
});

test('hardDebtGate：无未结硬债 → 两通道都放行', () => {
    const novel = novelWith({ 1: [{ code: 'noai', level: 'minor' }] });
    for (const by of ['agent', 'user']) {
        const gate = hardDebtGate({ novel, committedBy: by });
        assert.equal(gate.blocked, false);
        assert.equal(gate.count, 0);
        assert.equal(gate.reviewLine, '');
    }
});

test('硬债拒稿前缀进 GATE_REJECT_RE（批量不误判为正文级可修复）', () => {
    assert.ok(GATE_REJECT_RE.test(HARD_DEBT_REJECT_PREFIX));
    const err = new GateRejectionError(`${HARD_DEBT_REJECT_PREFIX}机器通道暂停`);
    assert.ok(isGateRejection(err), '硬债拒稿必须被认作门禁拒稿');
});
