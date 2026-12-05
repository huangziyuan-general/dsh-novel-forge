// test/briefing-snapshot.test.mjs — 写章依据快照（作者可读的信任黑箱补丁）。
//
// 两条红线：只陈述事实不判对错（快照不是门禁）；数字与块名原样来自简报，不另造口径。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { briefingSnapshot } from '../lib/briefing.js';

test('briefingSnapshot：指纹 + 丢弃/截断/冲突逐项翻成人话', () => {
    const brief = {
        basis: { digest: 'abcdef1234567890', version: 1, sources: [] },
        dropped: ['未回收伏笔', '世界书·setting'],
        truncated: [{ name: '本章细纲', original: 900, kept: 300 }],
        conflicts: [{ group: 'g1', winner: '世界观', loser: '人物卡·旧设', reason: 'r' }],
    };
    const out = briefingSnapshot(brief);
    assert.equal(out.digest, 'abcdef1234567890');
    assert.ok(out.lines.some((l) => l.includes('abcdef123456')), '指纹截短展示');
    assert.ok(out.lines.some((l) => l.includes('预算丢弃 2 块') && l.includes('未回收伏笔')));
    assert.ok(out.lines.some((l) => l.includes('被截断 1 块') && l.includes('900→300')));
    assert.ok(out.lines.some((l) => l.includes('设定冲突裁决 1 处') && l.includes('人物卡·旧设')));
});

test('briefingSnapshot：全空简报只有指纹与「无丢弃」，不误报任何裁剪', () => {
    const out = briefingSnapshot({ basis: { digest: 'x' }, dropped: [], truncated: [], conflicts: [] });
    assert.equal(out.lines.length, 2);
    assert.ok(out.lines[1].includes('没有丢弃'));
});

test('briefingSnapshot：坏形状（null/缺字段）不炸，作者永远看得到可读行', () => {
    const out = briefingSnapshot(null);
    assert.equal(out.digest, '');
    assert.ok(out.lines.length >= 1);
    assert.ok(out.lines[0].includes('依据指纹'));
});
