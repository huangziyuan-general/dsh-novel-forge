// test/consistency-metrics.test.mjs — 一致性错误分类与密度（CED，reviewed 口径）。
//
// 口径：只统计「真跑过复核」的章——没审过的章没有行（不把「没审」记成「0 错误」）。
// 按类型分桶定位「该补哪类设定」；加权口径把「性格反转」翻倍（最伤设定连贯、最难事后修）。
// 纯函数零 io（与 ledger/quality-debt 同构）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    consistencyCed, recordConsistencyChapter,
    normalizeConsistencyType, CONSISTENCY_ERROR_TYPES,
} from '../lib/consistency-metrics.js';

test('normalizeConsistencyType：命中已知类归位，空/未知落 unknown（不猜语义）', () => {
    assert.equal(normalizeConsistencyType('rule-violation'), 'rule-violation');
    assert.equal(normalizeConsistencyType('taboo-word'), 'taboo-word');
    assert.equal(normalizeConsistencyType('personality-flip'), 'personality-flip');
    assert.equal(normalizeConsistencyType(''), 'unknown');
    assert.equal(normalizeConsistencyType(undefined), 'unknown');
    assert.equal(normalizeConsistencyType('随便什么类别'), 'unknown');
    // 中文标签也能归位（模型可能照着提示词回中文）
    assert.equal(normalizeConsistencyType('禁忌词'), 'taboo-word');
    for (const t of CONSISTENCY_ERROR_TYPES) assert.equal(normalizeConsistencyType(t), t);
});

const base = [
    { chapter: 1, chars: 3000, errors: 1, byType: { 'rule-violation': 1 }, ts: 't' },
    { chapter: 2, chars: 3000, errors: 2, byType: { 'personality-flip': 2 }, ts: 't' },
    { chapter: 3, chars: 4000, errors: 1, byType: { 'taboo-word': 1 }, ts: 't' },
];

test('consistencyCed：raw 与 weighted（性格反转 ×2）两口径分开算', () => {
    const view = consistencyCed(base);
    assert.equal(view.coveredChapters, 3);
    assert.equal(view.chars, 10000);
    assert.equal(view.errors, 4);
    // raw = 总错误数 / 总万字 = 4 / 1 = 4
    assert.equal(view.raw, 4);
    // weighted = (1×1 + 2×2 + 1×1) / 1万字 = 6
    assert.equal(view.weighted, 6);
    assert.equal(view.topType, 'personality-flip');
});

test('consistencyCed：window 只看最近 N 章', () => {
    const view = consistencyCed(base, { window: 1 });
    assert.equal(view.coveredChapters, 1);
    assert.equal(view.chars, 4000);
    assert.equal(view.errors, 1);
});

test('consistencyCed：chars=0 时密度按 0 计（不除零）', () => {
    const view = consistencyCed([{ chapter: 1, chars: 0, errors: 3, byType: {}, ts: 't' }]);
    assert.equal(view.raw, 0);
    assert.equal(view.weighted, 0);
});

test('recordConsistencyChapter：同章重审覆盖旧行（不是叠加），按章号升序', () => {
    let rows = [];
    ({ rows } = recordConsistencyChapter(rows, { chapter: 3, chars: 1000, errors: 1, byType: {}, ts: 'a' }));
    ({ rows } = recordConsistencyChapter(rows, { chapter: 1, chars: 1000, errors: 2, byType: {}, ts: 'b' }));
    ({ rows } = recordConsistencyChapter(rows, { chapter: 3, chars: 1200, errors: 0, byType: {}, ts: 'c' }));
    assert.deepEqual(rows.map((r) => r.chapter), [1, 3], '升序 + 第 3 章只留一行（重审覆盖）');
    assert.equal(rows.find((r) => r.chapter === 3).errors, 0, '重审后错误数覆盖成新值');
    assert.equal(rows.find((r) => r.chapter === 3).ts, 'c');
});

test('recordConsistencyChapter：changed 只在「新章或内容真的变了」时为 true', () => {
    const first = recordConsistencyChapter([], { chapter: 1, chars: 1000, errors: 1, byType: {}, ts: 'a' });
    assert.equal(first.changed, true, '从无到有 = 变了');
    const same = recordConsistencyChapter(first.rows, { chapter: 1, chars: 1000, errors: 1, byType: {}, ts: 'a' });
    assert.equal(same.changed, false, '同章同值重审 = 没变（不能靠章号判）');
    const diff = recordConsistencyChapter(first.rows, { chapter: 1, chars: 1000, errors: 0, byType: {}, ts: 'a' });
    assert.equal(diff.changed, true, '同章不同错误数 = 变了');
});

test('recordConsistencyChapter：坏输入（非数组/缺章号行）降级清空不崩', () => {
    const { rows } = recordConsistencyChapter(null, { chapter: 1, chars: 10, errors: 0, byType: {}, ts: 'x' });
    assert.equal(rows.length, 1);
    const r2 = recordConsistencyChapter([{ bogus: true }, ...rows], { chapter: 2, chars: 10, errors: 0, byType: {}, ts: 'y' });
    assert.ok(r2.rows.every((r) => Number.isInteger(r.chapter)), '坏行被滤掉');
});
