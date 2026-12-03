// test/promise-revisions.test.mjs — 故事承诺书修订历史（lib/promise-revisions.js 纯函数面）。
//
// 三条红线：
//   · appendRevision 不可变追加（不改动入参），v 走 nextRevisionV 的 gap 安全（取 max v + 1）；
//   · 坏行滤出（validRevisionRow）不炸消费面——手改坏的台账行不影响 get/list/append；
//   · revisionViews 倒序（v 大在前）、紧凑（不带全文），getRevision 取不到的 v 返回 null 不炸。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    appendRevision, getRevision, nextRevisionV, revisionViews, validRevisionRow,
} from '../lib/promise-revisions.js';

test('★ nextRevisionV：取 max v + 1（gap 安全）+ 空台账 = 1 + 坏行不掺', () => {
    assert.equal(nextRevisionV([]), 1);
    assert.equal(nextRevisionV(null), 1, 'null 台账 = 空');
    assert.equal(nextRevisionV([{ v: 1, content: 'a' }, { v: 3, content: 'c' }]), 4, '跳号取 max+1');
    assert.equal(nextRevisionV([{ v: 2, content: 'x' }, { v: 'bad' }]), 3, '坏行滤出');
});

test('★ validRevisionRow：v 须正整数、content 须字符串；畸形滤出', () => {
    assert.equal(validRevisionRow({ v: 1, content: 'x' }), true);
    assert.equal(validRevisionRow({ v: 0, content: 'x' }), false, 'v 须 ≥1');
    assert.equal(validRevisionRow({ v: 1, content: 42 }), false, 'content 须字符串');
    assert.equal(validRevisionRow(null), false);
    assert.equal(validRevisionRow({ v: 1 }), false, '缺 content');
});

test('★ appendRevision：不可变追加 + v 递增 + meta 缺省补齐', () => {
    const seed = [{ v: 1, at: 't1', chars: 10, source: 'promise', note: '', content: '第一版' }];
    const next = appendRevision(seed, '第二版', { source: 'promise', at: 't2' });
    assert.equal(next.length, 2, '追加成 2 行');
    assert.equal(next[0].v, 1, '旧行不变（不可变：不改动入参）');
    assert.equal(next[1].v, 2, '新版号 = max+1');
    assert.equal(next[1].content, '第二版');
    assert.equal(next[1].chars, 3, 'chars 自动计');
    assert.equal(next[1].at, 't2');
    assert.equal(next[1].note, '', 'note 缺省空串');
    // 入参不被改动
    assert.equal(seed.length, 1, 'seed 保持 1 行（append 返回新数组）');
    // 坏行入参也被滤出（append 只留有效行）
    const dirty = appendRevision([{ v: 1, content: 'ok' }, { v: 'x' }], '新', { at: 't3' });
    assert.equal(dirty.length, 2, '坏行 {v:x} 被滤掉，只剩 ok + 新');
    // at 必传（时间戳注入点在调用方，模块内不取 now——纯函数纪律）
    assert.throws(() => appendRevision([], '新', {}), /meta\.at/, '缺 at 必须响亮失败，不许静默填当前时间');
    assert.throws(() => appendRevision([], '新', { at: '' }), /meta\.at/, '空串 at 同拒');
});

test('★ getRevision：取到返回行、取不到返回 null 不炸', () => {
    const rows = [{ v: 1, content: '一' }, { v: 2, content: '二' }];
    assert.equal(getRevision(rows, 2).content, '二');
    assert.equal(getRevision(rows, 9), null, '不存在的 v → null');
    assert.equal(getRevision([], 1), null);
    assert.equal(getRevision(null, 1), null, 'null 台账安全');
});

test('★ revisionViews：倒序（v 大在前）+ 紧凑（不带全文）', () => {
    const rows = [{ v: 1, at: 't1', chars: 5, source: 'promise', note: '', content: '一' },
        { v: 2, at: 't2', chars: 9, source: 'promise-restore', note: '回退自 v1', content: '二' }];
    const views = revisionViews(rows);
    assert.deepEqual(views, [
        { v: 2, at: 't2', chars: 9, source: 'promise-restore', note: '回退自 v1' },
        { v: 1, at: 't1', chars: 5, source: 'promise', note: '' },
    ], 'v 倒序 + 只带 5 个视图字段、无 content');
    assert.deepEqual(revisionViews([]), []);
});
