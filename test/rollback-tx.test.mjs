// test/rollback-tx.test.mjs — 非破坏性回退事务（lib/rollback-tx.js + novel_project rollback）。
//
// 借鉴 dsh-novel-beat 成对回退事务（快照先行 + 回读校验 + 可撤销），语义按本仓模型重写：
// 正文多版本文件永不删、账本 append-only 不删行 → 回退 = 归档旧线（archivedChapters +
// rollbackPoint）而非截断；cancel 从 journal 行快照还原 novel.json。
// 红线：① 计划面 dryRun 不落标；② 执行面 journal 快照先行 + 完整性校验 fail-loud；
// ③ cancel 只认「回退后新写了章」这道守卫（快照本就是回退前旧内容，hash 变化不算异常）；
// ④ 回退点收口 progressOf——book-check/简报的「当前值」上界随 rollbackPoint 收到 to。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    planRollback, rollbackBrief, rollbackJournalRow, verifySnapshotIntegrity,
    cancelRollbackGuard, rollbackJournalOf, progressOf, fnvHash,
    unarchiveChapter, markRowsArchivedAbove, unmarkRowsArchived,
    markForeshadowsArchivedAbove, unmarkForeshadows,
} from '../lib/rollback-tx.js';
import { bootPlugin } from './helpers/plugin.mjs';

// ── 纯逻辑面 ────────────────────────────────────────────────────────────

const NOVEL_5 = {
    chapters: { 1: { latest: 1 }, 2: { latest: 1 }, 3: { latest: 2 }, 4: { latest: 1 }, 5: { latest: 1 } },
};
const FACTS = [
    { entity: '沈九', key: '境界', value: '斗师', chapter: 1 },
    { entity: '沈九', key: '境界', value: '斗宗', chapter: 4 }, // 回退后失效
    { entity: '铜铃', key: '持有', value: '沈九', chapter: 3 },
];
const FOSSHADOWS = [
    { id: 'F1', setup: '旧线伏笔', chapter: 2, plan: 8, payoffChapter: null },
    { id: 'F2', setup: '回退线伏笔', chapter: 4, plan: 9, payoffChapter: null },
];

test('planRollback：to=3 → 归档 4-5、失效行点名、仍有效设定截至第3章', () => {
    const plan = planRollback({ novel: NOVEL_5, to: 3, facts: FACTS, foreshadows: FOSSHADOWS });
    assert.equal(plan.ok, true);
    assert.deepEqual(plan.archived, [4, 5]);
    assert.equal(plan.resumeAt, 4);
    assert.equal(plan.staleLines.facts, 1, '第4章的斗宗行失效');
    assert.equal(plan.staleLines.foreshadows, 1, '第4章埋的 F2 失效');
    const valid = plan.validAt;
    assert.deepEqual(valid.find((v) => v.entity === '沈九' && v.key === '境界'),
        { entity: '沈九', key: '境界', value: '斗师', chapter: 1 }, '当前值收回到第3章时点');
    assert.deepEqual(plan.openForeshadows, ['F1'], '旧线未回收伏笔仍在活跃清单');
});

test('planRollback：边界拒绝（无章 / to 越界 / to 非整数）', () => {
    assert.equal(planRollback({ novel: { chapters: {} }, to: 0, facts: [], foreshadows: [] }).ok, false);
    const p1 = planRollback({ novel: NOVEL_5, to: 5, facts: FACTS });
    assert.equal(p1.ok, false);
    assert.match(p1.reason, /必须 < 5/);
    assert.equal(planRollback({ novel: NOVEL_5, to: 5.5, facts: FACTS }).ok, false);
});

test('rollbackBrief：四段齐全（改动/失效/仍有效/续写位置），只列事实不代写正文', () => {
    const plan = planRollback({ novel: NOVEL_5, to: 3, facts: FACTS, foreshadows: FOSSHADOWS });
    assert.equal(plan.brief.length, 4);
    assert.match(plan.brief[0], /第4–5章已归档为旧线/);
    assert.match(plan.brief[1], /1 条事实行 \/ 1 条伏笔行/);
    assert.match(plan.brief[2], /沈九·境界=斗师/);
    assert.match(plan.brief[3], /从第4章接/);
    assert.match(plan.brief[3], /F1/);
});

test('journal 行：snapshot 完整性校验（hash 对得上 / 改字节即拒）', () => {
    const row = rollbackJournalRow({ id: 'rb_1', at: '2026-12-17T00:00:00Z', kind: 'rollback', to: 3, from: 5, archived: [4, 5], novel: NOVEL_5 });
    assert.equal(row.novelHash, fnvHash(JSON.stringify(NOVEL_5)));
    assert.deepEqual(verifySnapshotIntegrity(row), { ok: true, mismatch: [] });
    const tampered = { ...row, snapshot: { ...NOVEL_5, chapters: { 1: {} } } };
    const bad = verifySnapshotIntegrity(tampered);
    assert.equal(bad.ok, false, '快照字节被改 → 完整性校验拒绝（cancel 拿不到可信还原源）');
});

test('cancelRollbackGuard：回退后新写了章 → 拦还原；没新写 → 放行', () => {
    assert.deepEqual(cancelRollbackGuard(NOVEL_5, NOVEL_5).ok, true, '章节集合不变（回退自己写的键不算）→ 放行');
    const after = { ...NOVEL_5, archivedChapters: [4, 5], rollbackPoint: 3 };
    assert.deepEqual(cancelRollbackGuard(NOVEL_5, after).ok, true, '归档标记键差异放行（还原本就是目的）');
    const wroteNew = { ...after, chapters: { ...NOVEL_5.chapters, 6: { latest: 1 } } };
    const guard = cancelRollbackGuard(NOVEL_5, wroteNew);
    assert.equal(guard.ok, false, '★ 回退后写了第6章 → 还原快照会冲掉它，守卫拦下');
    assert.match(guard.mismatch[0], /第6章/);
});

test('progressOf：回退点收口「当前写到第几章」；无回退=裸最大章号', () => {
    assert.equal(progressOf(NOVEL_5), 5);
    assert.equal(progressOf({ ...NOVEL_5, rollbackPoint: 3 }), 3, '回退过 → 收到回退点');
    assert.equal(progressOf({ ...NOVEL_5, rollbackPoint: 0 }), 0, '回退到 0（全部归档）→ 进度清零');
    assert.equal(progressOf({ ...NOVEL_5, rollbackPoint: 9 }), 5, '回退点越界（>最大章）不生效，取裸值');
});

test('rollbackJournalOf：坏行过滤（缺 id / 非 rollback|restore 行）', () => {
    const { rows, corrupted } = rollbackJournalOf([
        { id: 'rb_1', kind: 'rollback', snapshot: {} },
        'garbage',
        { kind: 'rollback' },
        { id: 'rc_1', kind: 'restore', snapshot: {} },
    ]);
    assert.equal(rows.length, 2);
    assert.equal(corrupted, 2);
});

// ── 工具面（真跑 bootPlugin）───────────────────────────────────────────

/** 造「已写 3 章」的现场（轻量模拟：章节索引 + 账本行；不走写章链——
 * 回退事务读的是 novel.chapters 键与账本行的 chapter 字段，不碰正文内容门禁）。 */
async function makeBook(p, exec, B) {
    const { tool } = p;
    const fs = await import('node:fs');
    const path = await import('node:path');
    await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '玄幻' }, exec);
    // 细纲 warn 档（save_chapter 不拒无契约段）
    const meta = path.join(p.root, B, 'novel.json');
    let j = JSON.parse(fs.readFileSync(meta, 'utf8'));
    j.outlineContract = 'warn';
    // 章节索引三章（1/2/3）——正文文件不造（plan/cancel 都不读正文内容，只读索引键）
    j.chapters = {
        '1': { title: '第1章', versions: [1], latest: 1, path: `${B}/正文/第1章-自检-v1.md`, chars: 2200, summary: '自检一章' },
        '2': { title: '第2章', versions: [1], latest: 1, path: `${B}/正文/第2章-自检-v1.md`, chars: 2200, summary: '自检二章' },
        '3': { title: '第3章', versions: [1], latest: 1, path: `${B}/正文/第3章-自检-v1.md`, chars: 2200, summary: '自检三章' },
    };
    fs.writeFileSync(meta, JSON.stringify(j));
    // 每章一条事实行（回退后第2、3章的行应失效）——走合法账本工具面
    for (const n of [1, 2, 3]) {
        await tool('novel_ledger').execute({ action: 'update', book: B, chapter: n, updates: `测试角色|状态|第${n}章活着` }, exec);
    }
    // 一条旧线伏笔（第1章埋，plan 9 → 回退后仍活跃）+ 一条回退线伏笔（第3章埋）
    await tool('novel_ledger').execute({ action: 'foreshadow_setup', book: B, chapter: 1, setup: '旧线伏笔', plan: 9 }, exec);
    await tool('novel_ledger').execute({ action: 'foreshadow_setup', book: B, chapter: 3, setup: '回退线伏笔', plan: 12 }, exec);
}

test('★ 工具面：rollback dryRun → execute → rollback_cancel 闭环', async () => {
    const p = await bootPlugin({});
    const { tool, exec, cleanup, readJson } = p;
    try {
        const B = '回退事务书';
        await makeBook(p, exec, B);
        const metaPath = () => `${B}/novel.json`;
        const journalPath = () => `${B}/.novel/rollback-journal.json`;

        // ① dryRun（缺省）：出计划与简报，**不落标**
        const dry = await tool('novel_project').execute({ action: 'rollback', book: B, to: 1 }, exec);
        assert.equal(dry.executed, undefined, 'dryRun 不带 executed 键');
        assert.deepEqual(dry.rollbackPlan.archived, [2, 3]);
        assert.equal(dry.brief.length, 4);
        assert.equal(dry.rollbackPlan.staleLines.facts, 2, '第2、3章各一条事实行将失效');
        assert.equal(readJson(metaPath()).archivedChapters, undefined, 'dryRun 未落标');

        // ② execute=true：journal 快照先行 + 落标
        const done = await tool('novel_project').execute({ action: 'rollback', book: B, to: 1, execute: true, rollbackNote: '第3章方向不对' }, exec);
        assert.equal(done.executed, true);
        const meta = readJson(metaPath());
        assert.deepEqual(meta.archivedChapters, [2, 3]);
        assert.equal(meta.rollbackPoint, 1);
        const journal = readJson(journalPath());
        assert.equal(journal.length, 1);
        assert.equal(journal[0].kind, 'rollback');
        assert.deepEqual(journal[0].archived, [2, 3]);
        assert.ok(journal[0].snapshot, '行内带执行前 novel.json 全文快照');
        // 正文文件与账本行**全保留不删**（非破坏性）
        assert.ok(readJson(`${B}/账本/facts.json`).length >= 3, '账本行未删（append-only）');

        // ③ progressOf 收口：回退后 book-check 的「当前进度」=1
        const check = await tool('novel_quality').execute({ action: 'check', book: B }, exec);
        assert.ok(typeof check.check.foreshadows.overdue === 'number', 'check 回执结构完好');

        // ④ rollback_cancel：快照还原（清掉归档标记 + 回退点）
        const canceled = await tool('novel_project').execute({ action: 'rollback_cancel', book: B }, exec);
        assert.equal(canceled.canceled, true);
        const meta2 = readJson(metaPath());
        assert.equal(meta2.archivedChapters, undefined, '归档标记已清');
        assert.equal(meta2.rollbackPoint, undefined, '回退点已清');
        const journal2 = readJson(journalPath());
        assert.equal(journal2.length, 2, 'restore 行追加（append-only，不回删）');
        assert.equal(journal2[1].kind, 'restore');
        // 非破坏性复核：cancel 后账本行仍在（回退从未删过任何数据面）
        assert.ok(readJson(`${B}/账本/facts.json`).length >= 3, '账本行 cancel 后仍在');

        // ⑤ cancel 空记录 → 友好回执不炸
        const p2 = await bootPlugin({});
        try {
            await tool('novel_project').execute({ action: 'init', book: '空回退书', title: '空回退书', genre: '玄幻' }, exec);
            const empty = await tool('novel_project').execute({ action: 'rollback_cancel', book: '空回退书' }, exec);
            assert.equal(empty.canceled, false);
            assert.match(empty.next, /没有可撤销/);
        } finally { await p2.cleanup(); }
    } finally {
        await cleanup();
    }
});

test('★ 工具面：cancel 守卫——回退后章节索引多出新键 → 拦还原（fail-loud）', async () => {
    const p = await bootPlugin({});
    const { tool, exec, cleanup } = p;
    const fs = await import('node:fs');
    const path = await import('node:path');
    try {
        const B = '回退守卫书';
        await makeBook(p, exec, B);
        const meta = path.join(p.root, B, 'novel.json');
        await tool('novel_project').execute({ action: 'rollback', book: B, to: 1, execute: true }, exec);
        // 模拟「回退之后又写新章」：章节索引多出快照没有的键 4（守卫判据只看索引键集合）
        const j = JSON.parse(fs.readFileSync(meta, 'utf8'));
        j.chapters['4'] = { title: '第4章', versions: [1], latest: 1, path: `${B}/正文/第4章-新-v1.md`, chars: 2200, summary: '回退后新写' };
        fs.writeFileSync(meta, JSON.stringify(j));
        await assert.rejects(
            () => tool('novel_project').execute({ action: 'rollback_cancel', book: B }, exec),
            /第4章/, '★ 守卫拦下：还原快照会冲掉回退后新写的章');
    } finally {
        await cleanup();
    }
});

test('★ cancel 保留回退之后的非章改动（不再整份快照回写）', async () => {
    const p = await bootPlugin({});
    const { tool, exec, cleanup, readJson } = p;
    try {
        const B = '回退保留书';
        await makeBook(p, exec, B);
        await tool('novel_project').execute({ action: 'rollback', book: B, to: 1, execute: true }, exec);
        // 回退之后新增人物（cast 在 novel.json，不在 chapters——旧守卫只看章节键集合）
        await tool('novel_character').execute({ action: 'save', book: B, name: '回退后新人', card: '外在底色：回退之后才登场的人物' }, exec);
        assert.ok(readJson(`${B}/novel.json`).cast.includes('回退后新人'), '前置：回退后人物已登记');
        const c = await tool('novel_project').execute({ action: 'rollback_cancel', book: B }, exec);
        assert.equal(c.canceled, true);
        const meta = readJson(`${B}/novel.json`);
        assert.ok(meta.cast.includes('回退后新人'), '★ 回退后新增的人物必须保留（旧实现整份快照回写会静默抹掉）');
        assert.equal(meta.archivedChapters, undefined, '归档标记照清');
        assert.equal(meta.rollbackPoint, undefined, '回退点照清');
    } finally {
        await cleanup();
    }
});

// ── H1 收口：回退后续写闭环（进度前移 / 旧线行让位 / 撤销守卫）────────────────
test('★ 纯逻辑：progressOf 以归档集为准，重写移出归档后进度跟着前移', () => {
    const novel = { chapters: {}, archivedChapters: [41, 42, 43], rollbackPoint: 40 };
    for (let n = 1; n <= 60; n += 1) novel.chapters[String(n)] = { title: `第${n}章` };
    assert.equal(progressOf(novel), 40, '旧口径病：归档章永远留在索引里，rollbackPoint < max 恒真 → 永久卡死');
    unarchiveChapter(novel, 41);
    assert.equal(progressOf(novel), 41, '重写 41 → 有效进度 41');
    unarchiveChapter(novel, 42);
    assert.equal(progressOf(novel), 42);
    unarchiveChapter(novel, 43);
    assert.equal(progressOf(novel), 60, '归档集清空 → 回退点一并撤掉，进度=全部章');
    assert.equal(novel.rollbackPoint, undefined, 'rollbackPoint 已删');
    assert.equal(unarchiveChapter(novel, 99), false, '未归档章不动');
});

test('★ 纯逻辑：旧线行打标/摘标 + 伏笔回收作废还原', () => {
    const rows = [
        { entity: '甲', key: '境界', value: '筑基', chapter: 41 },
        { entity: '乙', key: '位置', value: '北荒', chapter: 43 },
    ];
    const { rows: marked, tagged } = markRowsArchivedAbove(rows, 40, 'rb_x1');
    assert.equal(tagged, 2);
    assert.ok(marked.every((r) => r.archived === 'rb_x1'), '行盖上事务 id');
    const back = unmarkRowsArchived(marked, 'rb_other');
    assert.equal(back.changed, 0, '换事务 id 摘标不误伤（嵌套回退各管各的）');
    const back2 = unmarkRowsArchived(marked, 'rb_x1');
    assert.equal(back2.changed, 2);
    assert.ok(back2.rows.every((r) => r.archived === undefined), '标记已摘');

    const fo = markForeshadowsArchivedAbove([
        { id: 'F1', setup: '玉佩', chapter: 45, plan: 60, payoffChapter: null },
        { id: 'F2', setup: '铜铃', chapter: 35, plan: 50, payoffChapter: 48 },
    ], 40, 'rb_x1');
    assert.equal(fo.tagged, 1, '埋设在旧线 → 整行归档');
    assert.equal(fo.unpayoffed, 1, '埋设在线、回收在旧线 → 回收作废');
    assert.equal(fo.rows[1].payoffChapter, null);
    assert.equal(fo.rows[1].payoffArchived, 48, '旧回收章号留痕（cancel 还原用）');
    const foBack = unmarkForeshadows(fo.rows, 'rb_x1');
    assert.equal(foBack.rows[1].payoffChapter, 48, 'cancel 还原旧回收');
    assert.ok(foBack.rows[1].payoffArchived === undefined);
});

test('★ 工具面：回退后新线重写同章不再撞账本冲突，旧线行不进当前值；有新线账时 cancel 被拦', async () => {
    const p = await bootPlugin({});
    const { tool, exec, cleanup, readJson } = p;
    try {
        const B = '回退续写书';
        await makeBook(p, exec, B);
        // 回退到第 1 章：第 2、3 章的账本行打旧线标
        await tool('novel_project').execute({ action: 'rollback', book: B, to: 1, execute: true }, exec);
        const facts = readJson(`${B}/账本/facts.json`);
        const oldRows = facts.filter((f) => f.chapter === 2 || f.chapter === 3);
        assert.ok(oldRows.length >= 2 && oldRows.every((f) => typeof f.archived === 'string' && f.archived !== ''), '旧线行已按事务 id 打标（行保留不删）');
        assert.ok(facts.filter((f) => f.chapter === 1).every((f) => f.archived === undefined), '第 1 章的行不打标');

        // 同章改值：旧实现会撞「同一章内改值被拒绝」（旧线第 2 章的行挡着新线第 2 章）——
        // 打标后旧线行不参与当前值竞逐，新线可以自由改写。
        const upd = await tool('novel_ledger').execute({
            action: 'update', book: B, chapter: 2,
            updates: '测试角色|状态|新线第2章重伤',
        }, exec);
        assert.equal(upd.addedCount, 1, '新线同章落账成功（旧线行已让位）');
        const q = await tool('novel_ledger').execute({ action: 'query', book: B, entity: '测试角色', key: '状态' }, exec);
        const current = q.facts.at(-1);
        assert.equal(current.value, '新线第2章重伤', '当前值取新线行，不是旧线的「第2章活着」');

        // 有新线账（chapter > to 且未打标）→ cancel 被新线账守卫拦下（旧线复活会与新线账纠缠）
        await assert.rejects(
            () => tool('novel_project').execute({ action: 'rollback_cancel', book: B }, exec),
            /新线账/,
            '回退后写了带账的章 → 撤销归档被拦（fail-loud）',
        );
        // 干净书（回退后没写账）→ cancel 照常放行，旧线行摘标复活
        const p2 = await bootPlugin({});
        try {
            const { tool: tool2, exec: exec2, readJson: readJson2 } = p2;
            const B2 = '回退干净书';
            await makeBook(p2, exec2, B2);
            await tool2('novel_project').execute({ action: 'rollback', book: B2, to: 1, execute: true }, exec2);
            const canceled = await tool2('novel_project').execute({ action: 'rollback_cancel', book: B2 }, exec2);
            assert.equal(canceled.canceled, true);
            const facts2 = readJson2(`${B2}/账本/facts.json`);
            assert.ok(facts2.filter((f) => f.chapter >= 2).every((f) => f.archived === undefined), '摘标后旧线行复活为现行线');
        } finally { await p2.cleanup(); }
    } finally {
        await cleanup();
    }
});

test('★ 纯逻辑：unmarkForeshadows 只还原本次事务作废的回收（嵌套回退不复活更早作废的回收）', () => {
    const fo = markForeshadowsArchivedAbove([
        { id: 'F1', setup: '铜铃', chapter: 35, plan: 50, payoffChapter: 48 },
    ], 40, 'rb_A');
    assert.equal(fo.unpayoffed, 1);
    assert.equal(fo.rows[0].payoffArchivedBy, 'rb_A', '作废回收记下事务 id');
    const other = unmarkForeshadows(fo.rows, 'rb_B');
    assert.equal(other.changed, 0, '别的回退事务 id 摘标不还原');
    assert.equal(other.rows[0].payoffChapter, null, '仍保持作废态');
    const back = unmarkForeshadows(fo.rows, 'rb_A');
    assert.equal(back.changed, 1);
    assert.equal(back.rows[0].payoffChapter, 48, '本事务撤销才还原旧回收');
    assert.equal(back.rows[0].payoffArchivedBy, undefined, '事务 id 痕迹一并清掉');
});
