// test/canon-locks.test.mjs — canon 锁定（作者钉死的设定，AI 不能静默改 canon）。
//
// 口径：纯函数零 io（与 lib/ledger.js 同构）。确定性字符串比对——「斗师」与「斗师巅峰」
// 是否等价由作者决定，不由编辑距离决定；坏行进 errors 不炸整批；写路径结构损坏 fail-loud。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    parseCanonLockLines, reconcileCanonLocks, canonLockConflicts,
    canonLocksOf, canonLocksStrict, lockKey,
} from '../lib/canon-locks.js';

test('解析：行式「实体|键|值|理由|章号」，后两段可省、坏行进 errors', () => {
    const text = [
        '沈九|境界|斗师|第12章确立|12',
        '# 这是注释行，应跳过',
        '铜铃|持有|沈九',
        '坏行只有两段',
        '坏章号|键|值|x|0',
    ].join('\n');
    const { locks, errors } = parseCanonLockLines(text);
    assert.equal(locks.length, 2, `应解析出 2 条（收到 ${locks.length}）`);
    assert.equal(locks[0], '沈九|境界|斗师|第12章确立|12');
    assert.equal(locks[1], '铜铃|持有|沈九||', '理由章号缺省给空（形状唯一五段）');
    assert.equal(errors.length, 2, '两段不齐全 + 章号 0 各进一条 error');
});

test('台账合并：同键重复后登记的覆盖，删除按 subject|field 键', () => {
    const { locks, added, removed, errors } = reconcileCanonLocks(
        ['沈九|境界|斗师||12'],
        '沈九|境界|斗师巅峰|作者改主意|20\n新人物|生死|活||',
        '',
    );
    assert.deepEqual(errors, []);
    // 同键（沈九|境界）：后登记的「斗师巅峰」覆盖旧「斗师」
    assert.equal(locks.length, 2);
    assert.ok(locks.includes('沈九|境界|斗师巅峰|作者改主意|20'));
    assert.ok(locks.includes('新人物|生死|活||'));
    assert.equal(removed.length, 0);

    const r2 = reconcileCanonLocks(locks, '', '沈九|境界');
    assert.equal(r2.removed.length, 1, '按 subject|field 删该键全部锁');
    assert.equal(r2.locks.length, 1);
});

test('冲突判定：命中锁定键且新值≠锁定值 → 冲突；同值/未命中 → 无冲突', () => {
    const locks = ['沈九|境界|斗师||12', '铜铃|持有|沈九||'];
    const updates = [
        { entity: '沈九', key: '境界', value: '斗师' },        // 同值幂等，不算冲突
        { entity: '铜铃', key: '持有', value: '老顾' },          // 改值，冲突
        { entity: '路人', key: '位置', value: '门口' },          // 未命中锁定键
    ];
    const conflicts = canonLockConflicts(locks, updates);
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].subject, '铜铃');
    assert.equal(conflicts[0].field, '持有');
    assert.equal(conflicts[0].locked, '沈九');
    assert.equal(conflicts[0].attempted, '老顾');
});

test('读路径 canonLocksOf：null/裸数组/对象壳都兼容，坏结构标 corrupted', () => {
    assert.deepEqual(canonLocksOf(null), { locks: [], corrupted: false });
    assert.deepEqual(canonLocksOf(['a|b|c']), { locks: ['a|b|c'], corrupted: false });
    assert.deepEqual(canonLocksOf({ locks: ['a|b|c'] }), { locks: ['a|b|c'], corrupted: false });
    assert.equal(canonLocksOf({ bogus: 1 }).corrupted, true, '对象壳没有 locks 段 = 结构坏');
});

test('写路径 canonLocksStrict：结构损坏抛错（fail-loud，不给静默口子）', () => {
    assert.throws(() => canonLocksStrict({ bogus: 1 }), /结构损坏/);
    assert.deepEqual(canonLocksStrict(null), []);
    assert.deepEqual(canonLocksStrict(['a|b|c']), ['a|b|c']);
});

test('lockKey：subject|field 不含 value（一把锁一个值）', () => {
    assert.equal(lockKey('沈九|境界|斗师'), lockKey('沈九|境界|斗师巅峰'), '同键不同值，key 相同');
    assert.notEqual(lockKey('沈九|境界'), lockKey('沈九|位置'));
});

// ── 1.15.11 修复回归：读路径 fail-loud（损坏 ≠ 无锁）─────────────────────────

test('★ 坏 canon-locks.json：写章链中止（此前 .catch(() => null) 吞错 = 损坏即失守）', async () => {
    const { bootPlugin, chapterOf } = await import('./helpers/plugin.mjs');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const p = await bootPlugin({});
    const { tool, exec, cleanup } = p;
    try {
        const B = '坏锁书';
        await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '玄幻' }, exec);
        await tool('novel_ledger').execute({ action: 'canon_lock', book: B, canon: '沈九|境界|斗师|第1章确立|1' }, exec);
        await p.approveOutline(B, 1);
        const write = () => tool('novel_write_chapter').execute({
            book: B, chapter: 1, title: '初稿', content: chapterOf(2400), summary: '第一版',
            facts_updates: '沈九|境界|大斗师',
        }, exec);
        // 对照组：锁完好 → 冲突拒稿（证明 gate 对本输入真生效，防探针假阳性）
        await assert.rejects(write, (e) => e.message.includes('canon 锁定冲突'), '对照组：完好锁必须拒稿');
        // 把锁文件改坏（模拟手工编辑失误）→ 写章必须 fail-loud 中止，而不是静默无锁放行
        fs.writeFileSync(path.join(p.root, B, '账本', 'canon-locks.json'), '[{"subject": 坏');
        await assert.rejects(write, (e) => e.message.includes('不是合法 JSON'),
            '★ 损坏的锁文件必须中止写入（损坏≠无锁）');
    } finally {
        await cleanup();
    }
});
