// test/reliability.test.mjs — 可靠性收尾回归钉：提交事务日志恢复、
// 破坏性动作人工闸、批准指纹 TOCTOU 复验。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { commitChapter } from '../lib/chapter-commit.js';
import { recoverCommitJournal, writeCommitIntent, releaseCommitIntent } from '../lib/commit-journal.js';
import { assertDestructiveAllowed } from '../lib/project-gates.js';
import { pathsFor } from '../lib/store.js';

function memIo(initial = {}) {
    const files = new Map(Object.entries(initial));
    const api = {
        cwd: '/mem',
        files,
        async stat(p) {
            return files.has(p) ? { target: p, info: { type: 'file', version: String(files.get(p)).length } } : null;
        },
        async abs(p) { return `/mem/${p}`; },
        async readText(p) { return files.has(p) ? files.get(p) : null; },
        async readJson(p) {
            const t = await api.readText(p);
            return t === null ? null : JSON.parse(t);
        },
        async writeText(p, text, mode) {
            if (mode === 'create' && files.has(p)) {
                const error = new Error(`FS_NOT_OBSERVED: ${p} 已存在`);
                error.code = 'FS_NOT_OBSERVED';
                throw error;
            }
            files.set(p, text);
            return { version: String(text).length };
        },
        async writeJson(p, value) { return api.writeText(p, `${JSON.stringify(value, null, 2)}\n`); },
        async readTextWithVersion(p) {
            return files.has(p) ? { text: files.get(p), version: String(files.get(p)).length } : { text: null, version: null };
        },
        async readJsonWithVersion(p) {
            const { text, version } = await api.readTextWithVersion(p);
            return { value: text === null ? null : JSON.parse(text), version };
        },
        async writeTextAtVersion(p, text, version) {
            if (version === null || version === undefined) return api.writeText(p, text, 'create');
            if (!files.has(p) || String(files.get(p)).length !== version) {
                const error = new Error(`FS_STALE_VERSION: ${p}`);
                error.code = 'FS_STALE_VERSION';
                throw error;
            }
            files.set(p, text);
            return { version: String(text).length };
        },
        async writeJsonAtVersion(p, value, version) {
            return api.writeTextAtVersion(p, `${JSON.stringify(value, null, 2)}\n`, version);
        },
        async appendLine(p, line) { return api.writeText(p, `${files.get(p) ?? ''}${line}\n`); },
        async listNames() { return []; },
    };
    return api;
}

const TEST_CFG = {
    minChapterChars: 60, maxChapterChars: 20000, contextBudgetChars: 4000,
    scanTopK: 8, repetitionWindow: 10,
};
const CHAPTER_TEXT = '雪落了一夜。测试角色把刀横在膝上，听着码头方向的橹声。那盏风灯在雾里晃，晃到第三次的时候，她站了起来。她认得那个节奏——三长两短，是义庄的暗号。\n\n她推开门，风把檐下的灯笼吹得直转。台阶上摆着一只湿透的布鞋，鞋尖朝着屋里，像是有人站在门外，把鞋脱了才进来。\n\n她没有捡那只鞋。她只是把刀换到了左手。';


test('commit-journal：崩溃在 novel.json 后、账本前 → 恢复幂等重放账本增量', async () => {
    const book = '事务日志书';
    const p = pathsFor(book);
    const novel = { title: book, chapters: { 1: { title: '雪夜', latest: 1 } }, cast: [] };
    const io = memIo({ [`${book}/novel.json`]: JSON.stringify(novel) });
    await writeCommitIntent(io, p, {
        chapter: 1,
        groundedUpdates: [{ entity: '主角', key: '境界', value: '练气' }],
        cognitions: [{ subject: '主角', verb: '知道', info: '暗号', chapter: 1 }],
        now: '2026-12-31T00:00:00.000Z',
    });
    const notes = await recoverCommitJournal({ io, p, novel });
    assert.equal(notes.length, 1);
    const facts = JSON.parse(io.files.get(p.facts));
    assert.equal(facts.length, 1);
    assert.equal(facts[0].value, '练气');
    assert.equal(JSON.parse(io.files.get(p.cognition)).length, 1);
    assert.equal(JSON.parse(io.files.get(p.commitJournal)), null, '恢复后清日志');
    // 再恢复一次：无事发生、不重复落账
    assert.deepEqual(await recoverCommitJournal({ io, p, novel }), []);
});

test('commit-journal：章未入索引的意图作废，账本不动', async () => {
    const book = '事务作废书';
    const p = pathsFor(book);
    const novel = { title: book, chapters: {}, cast: [] };
    const io = memIo({ [`${book}/novel.json`]: JSON.stringify(novel) });
    await writeCommitIntent(io, p, {
        book,
        chapter: 3,
        groundedUpdates: [{ entity: '主角', key: '境界', value: '筑基' }],
        cognitions: [],
        now: '2026-12-31T00:00:00.000Z',
    });
    // 模拟「写入者已经死了」（真实崩溃 = 进程没了；在飞登记随之消失）：
    releaseCommitIntent(book);
    const notes = await recoverCommitJournal({ io, p, book });
    assert.ok(notes[0].includes('作废'));
    assert.equal(io.files.has(p.facts), false, '正文未落盘，账本不许先落');
    assert.equal(JSON.parse(io.files.get(p.commitJournal)), null);
});

test('commit-journal：并发在飞的意图**不许**被当成崩溃作废（响亮失败）', async () => {
    // 这条是「静默丢账本增量」的老病根：另一笔提交正在飞（意图已写、novel.json 未落），
    // 此时来一次恢复若把它当崩溃丢弃 → 那笔账本增量永久消失。必须响亮拦下。
    const book = '在飞意图书';
    const p = pathsFor(book);
    const io = memIo({ [`${book}/novel.json`]: JSON.stringify({ title: book, chapters: {}, cast: [] }) });
    await writeCommitIntent(io, p, {
        book,
        chapter: 3,
        groundedUpdates: [{ entity: '主角', key: '境界', value: '筑基' }],
        cognitions: [],
        now: new Date().toISOString(),
    });
    await assert.rejects(
        () => recoverCommitJournal({ io, p, book }),
        /提交事务日志还在/,
        '在飞意图必须响亮拦下，不许静默作废',
    );
    assert.notEqual(JSON.parse(io.files.get(p.commitJournal)), null, '在飞意图必须留在盘上');
    assert.equal(io.files.has(p.facts), false, '被拦下时账本不许落');
    releaseCommitIntent(book);
});

test('commit-journal：日志损坏/为空 → 响亮失败，不许吞成「没有意图」', async () => {
    const book = '坏日志书';
    const p = pathsFor(book);
    const io = memIo({
        [`${book}/novel.json`]: JSON.stringify({ title: book, chapters: {}, cast: [] }),
        [p.commitJournal]: '{ 这不是合法 JSON',
    });
    await assert.rejects(
        () => recoverCommitJournal({ io, p, book }),
        /提交事务日志读不出来/,
        '读不出日志 ≠ 没有意图——吞掉就是静默丢账本增量',
    );
});

test('commit-journal：合法 JSON 但错形状（{} / [] / chapter 非整数）也响亮失败，写入不静默覆盖', async () => {
    const book = '错形状日志书';
    const p = pathsFor(book);
    for (const bad of ['{}', '[]', '{"chapter":"x"}', '{"chapter":1,"groundedUpdates":"oops"}']) {
        const io = memIo({ [p.commitJournal]: bad });
        await assert.rejects(
            () => recoverCommitJournal({ io, p, book }),
            /提交事务日志形状损坏/,
            `恢复时错形状日志必须响亮失败（当前内容：${bad}）`,
        );
        await assert.rejects(
            () => writeCommitIntent(io, p, {
                chapter: 2, now: new Date().toISOString(),
                groundedUpdates: [{ entity: '甲', key: '境界', value: '筑基' }],
            }),
            /提交事务日志形状损坏/,
            `写入前遇到错形状日志必须响亮失败，不许静默覆盖（当前内容：${bad}）`,
        );
        assert.equal(io.files.get(p.commitJournal), bad, '损毁日志必须原样保留，等人工核对');
    }
});

test('assertDestructiveAllowed：requireHumanProject 开着时模型面拒绝破坏性动作', () => {
    assert.throws(
        () => assertDestructiveAllowed({ requireHumanProject: true }, '清空回收站（trash_purge）'),
        /人工动作/,
    );
    assert.doesNotThrow(() => assertDestructiveAllowed({ requireHumanProject: false }, '清空回收站'));
    assert.doesNotThrow(() => assertDestructiveAllowed({}, '清空回收站'), '直传配置 undefined 按关处置');
});

test('commit-journal：恢复重放冲突 → 记 hard 债 + 清日志（不锁死全书，账目可见）', async () => {
    // 冲突曾把书写死：每次提交都卡在恢复这一步抛错，而 novel_ledger update 又拒同章改值
    // ——作者在产品内无解。现在冲突转成一条 hard 债（复核清单置顶）+ 清日志 + 显形说明：
    // 书继续写得动（机器通道被 hard 债挡住，人工通道照旧），账目在债里看得见。
    const book = '日志冲突书';
    const p = pathsFor(book);
    const novel = { title: book, chapters: { 1: { title: '雪夜', latest: 1 } }, cast: [] };
    const io = memIo({
        [`${book}/novel.json`]: JSON.stringify(novel),
        [p.facts]: JSON.stringify([{ entity: '主角', key: '境界', value: '炼气', chapter: 1, status: 'confirmed', ts: 't0' }]),
    });
    await writeCommitIntent(io, p, {
        book,
        chapter: 1,
        groundedUpdates: [{ entity: '主角', key: '境界', value: '筑基' }],
        cognitions: [], now: '2026-12-31T00:00:00.000Z',
    });
    releaseCommitIntent(book);
    const notes = await recoverCommitJournal({ io, p, book });
    assert.ok(notes.length === 1 && notes[0].includes('冲突'), `冲突要显形：${JSON.stringify(notes)}`);
    assert.equal(JSON.parse(io.files.get(p.commitJournal)), null, '冲突后清日志（不许反复卡住全书）');
    assert.equal(JSON.parse(io.files.get(p.facts))[0].value, '炼气', '冲突账本行不被改写');
    const after = JSON.parse(io.files.get(`${book}/novel.json`));
    const debts = after.quality?.debts?.['1'] ?? [];
    assert.ok(debts.some((d) => d.code === 'commit-journal-conflict' && d.level === 'hard'),
        `冲突要记 hard 债（作者复核清单置顶）：${JSON.stringify(debts)}`);
});

test('commitChapter TOCTOU：提交窗口内批准指纹被换 → 落盘前拒写且意图作废', async () => {
    const book = '指纹竞态书';
    const p = pathsFor(book);
    const outline = '# 第1章 雪夜\n\n- 对峙：僵持。';
    const printA = createHash('sha1').update(outline, 'utf8').digest('hex');
    // 磁盘上的批准指纹已被并发换纲改成另一份；调用方快照还拿着旧指纹
    const diskNovel = {
        title: book, cast: [], chapters: {},
        approvals: { outline: { 1: true }, outlinePrints: { 1: 'deadbeef' } },
    };
    const io = memIo({
        [`${book}/novel.json`]: JSON.stringify(diskNovel),
        [`${book}/大纲/细纲/第1章.md`]: outline,
    });
    const snapshotNovel = structuredClone(diskNovel);
    snapshotNovel.approvals.outlinePrints[1] = printA;
    await assert.rejects(
        () => commitChapter({
            config: TEST_CFG, io, p, book, novel: snapshotNovel, n: 1, title: '雪夜',
            content: CHAPTER_TEXT, summary: '雪夜',
            // 带一条账本增量：意图在落盘前已写入事务日志，被拒后必须清掉
            updates: [{ entity: '主角', key: '境界', value: '练气' }],
        }),
        /批准在提交窗口内被变更|批准的是另一份细纲/,
    );
    assert.equal(JSON.parse(io.files.get(p.commitJournal)), null, '落盘前被拒：意图必须作废（不留待重放）');
    assert.equal(io.files.has(p.facts), false, '被拒的账本增量不得落盘');
});

test('commitChapter：简报细纲被挤掉记 hard 债，硬块截断记 major 债', async () => {
    const { recordBasis } = await import('../lib/tools/common.js');
    const book = '简报截断书';
    const p = pathsFor(book);
    const io = memIo({
        [`${book}/novel.json`]: JSON.stringify({
            title: book, approvals: { outline: { 1: true } }, chapters: {}, cast: [],
        }),
        [`${book}/大纲/细纲/第1章.md`]: '# 第1章 雪夜\n\n- 对峙：僵持。',
    });
    const novel = JSON.parse(io.files.get(`${book}/novel.json`));
    const { computeBasis } = await import('../lib/basis.js');
    const basis = computeBasis({
        outline: '# 第1章 雪夜\n\n- 对峙：僵持。', contract: null, worldbook: [], facts: [],
        extra: { bookOutline: '', promise: '', writingRules: [], logline: '\n', strategy: '' },
    });
    basis.integrity = { hardDropped: ['本章细纲'], hardTruncated: [] };
    await recordBasis(io, p, 1, basis);
    const out = await commitChapter({
        config: TEST_CFG, io, p, book, novel, n: 1, title: '雪夜',
        content: CHAPTER_TEXT, summary: '雪夜',
    });
    assert.ok(out.qualityDebt.items.some((d) => d.code === 'briefing-outline-dropped' && d.level === 'hard'),
        `细纲被挤掉要记 hard 债：${JSON.stringify(out.qualityDebt.items)}`);
});

test('commit-journal minVersion：提案新版本未落索引时意图作废', async () => {
    const book = '提案意图书';
    const p = pathsFor(book);
    const novel = { title: book, chapters: { 1: { title: '雪夜', latest: 1 } }, cast: [] };
    const io = memIo({ [`${book}/novel.json`]: JSON.stringify(novel) });
    await writeCommitIntent(io, p, {
        book,
        chapter: 1,
        groundedUpdates: [{ entity: '主角', key: '境界', value: '筑基' }],
        cognitions: [], now: '2026-12-31T00:00:00.000Z', minVersion: 2,
    });
    releaseCommitIntent(book);
    const notes = await recoverCommitJournal({ io, p, book });
    assert.ok(notes[0].includes('作废'), '新版本未落索引，账本不许先行');
    assert.equal(io.files.has(p.facts), false);
});

test('索引内容哈希：正文改过后 staleIndexedChapters 报过期，续建后清零', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, readFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { indexChapters, staleIndexedChapters } = await import('../lib/index-store.js');
    const root = mkdtempSync(join(tmpdir(), 'nf-idx-'));
    const book = '索引哈希书';
    const p = pathsFor(book);
    const rel = p.chapterFile(1, '雪夜', 1);
    mkdirSync(join(root, book, '正文'), { recursive: true });
    writeFileSync(join(root, rel), '雪夜里他把刀横在膝上，听着码头方向的橹声，风灯在雾里晃了三次。');
    const io = {
        cwd: root,
        async abs(x) { return join(root, x); },
        async readText(x) { try { return readFileSync(join(root, x), 'utf8'); } catch { return null; } },
    };
    const novel = { title: book, chapters: { 1: { title: '雪夜', latest: 1, path: rel, files: [{ version: 1, file: rel }] } } };
    const built = await indexChapters({ io, p, book, novel, embed: null });
    assert.equal(built.ok, true, built.reason ?? '');
    assert.deepEqual(await staleIndexedChapters({ io, p, book, novel }), []);
    writeFileSync(join(root, rel), '改过的正文：他把刀收回鞘里，转身走进雨幕，再没有回头看那盏灯。');
    assert.deepEqual(await staleIndexedChapters({ io, p, book, novel }), [1], '正文改过必须报过期');
    await indexChapters({ io, p, book, novel, only: [1], embed: null });
    assert.deepEqual(await staleIndexedChapters({ io, p, book, novel }), [], '续建后清零');
});

test('索引过期检查：仓外改动（version 不变、size 变）也要检出过期', async () => {
    // 宿主 version 只认经后端的写：用户在 Obsidian / Git 里改的正文**不换 version**。
    // 只看 version 的快路径会把那种改动永远漏掉 → 召回的仍是被否掉的旧稿。
    // size 是仓内既有先例（lib/server-workspace.js 的 cachedText）用的兜底维度。
    const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { indexChapters, staleIndexedChapters } = await import('../lib/index-store.js');
    const root = mkdtempSync(join(tmpdir(), 'nf-idx-size-'));
    const book = '索引仓外改动书';
    const p = pathsFor(book);
    const rel = p.chapterFile(1, '雪夜', 1);
    mkdirSync(join(root, book, '正文'), { recursive: true });
    writeFileSync(join(root, rel), '雪夜里他把刀横在膝上，听着码头方向的橹声，风灯在雾里晃了三次。');
    const io = {
        cwd: root,
        async abs(x) { return join(root, x); },
        async readText(x) { try { return readFileSync(join(root, x), 'utf8'); } catch { return null; } },
        // version 恒定（模拟仓外编辑绕过宿主写通道），size 跟着真实文件走
        async stat(x) {
            try {
                const s = statSync(join(root, x));
                return { target: x, info: { type: 'file', version: 'v-constant', size: s.size } };
            } catch { return null; }
        },
    };
    const novel = { title: book, chapters: { 1: { title: '雪夜', latest: 1, path: rel, files: [{ version: 1, file: rel }] } } };
    const built = await indexChapters({ io, p, book, novel, embed: null });
    assert.equal(built.ok, true, built.reason ?? '');
    assert.deepEqual(await staleIndexedChapters({ io, p, book, novel }), [], '刚建完索引不过期');
    // 仓外改稿：version 不变，长度变了（size 兜底的适用面——同长度的改写
    // 连 size 都不变，那是 version+size 双快路径的已知边界，与仓内 cachedText 同口径）
    writeFileSync(join(root, rel), '改过的正文：他把刀收回鞘里，转身走进雨幕，再没有回头看那盏灯，也没有再想她说过的那句话。');
    assert.deepEqual(await staleIndexedChapters({ io, p, book, novel }), [1], '仓外改动（version 不变、size 变）必须报过期');
});

test('索引过期检查走版本快路径：版本没变不读正文，版本变了才读', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, readFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { indexChapters, staleIndexedChapters } = await import('../lib/index-store.js');
    const root = mkdtempSync(join(tmpdir(), 'nf-idxver-'));
    const book = '版本快路径书';
    const p = pathsFor(book);
    const rel = p.chapterFile(1, '雪夜', 1);
    mkdirSync(join(root, book, '正文'), { recursive: true });
    const file = join(root, rel);
    const fresh = '雪夜里他把刀横在膝上，听着码头方向的橹声，风灯在雾里晃了三次。';
    writeFileSync(file, fresh);
    let reads = 0;
    const io = {
        cwd: root,
        async abs(x) { return join(root, x); },
        // 版本 = 内容长度（宿主每写一次 version 就变，这里用可复现的替身）
        async stat(x) {
            try { const t = readFileSync(join(root, x), 'utf8'); return { target: x, info: { type: 'file', version: String(t.length) } }; }
            catch { return null; }
        },
        async readText(x) { reads += 1; try { return readFileSync(join(root, x), 'utf8'); } catch { return null; } },
    };
    const novel = { title: book, chapters: { 1: { title: '雪夜', latest: 1, path: rel, files: [{ version: 1, file: rel }] } } };
    const built = await indexChapters({ io, p, book, novel, embed: null });
    assert.equal(built.ok, true, built.reason ?? '');
    assert.equal(reads, 1, '建索引读一次正文');
    assert.deepEqual(await staleIndexedChapters({ io, p, book, novel }), [], '新鲜章不报过期');
    assert.equal(reads, 1, '版本没变：检查只 stat 不读正文（热路径不许读全书）');
    writeFileSync(file, `${fresh}（改）`);
    assert.deepEqual(await staleIndexedChapters({ io, p, book, novel }), [1], '版本变了要读正文核对并报过期');
    assert.equal(reads, 2, '版本变了才读这一次');
});

test('commit-journal：同书已有别人的在飞意图时写入响亮失败，不许覆盖', async () => {
    const book = '并发意图书';
    const p = pathsFor(book);
    const io = memIo({});
    const intent = { chapter: 1, groundedUpdates: [{ entity: '主角', key: '境界', value: '筑基' }], now: '2026-12-31T00:00:00.000Z' };
    assert.equal(await writeCommitIntent(io, p, intent), true);
    await assert.rejects(
        () => writeCommitIntent(io, p, { ...intent, chapter: 2 }),
        /在飞提交意图/,
        '另一笔提交在飞必须响亮失败，不许互相覆盖（覆盖 = 先者崩溃恢复时账本增量静默丢失）',
    );
    assert.equal(JSON.parse(io.files.get(p.commitJournal)).chapter, 1, '先者的意图必须原样还在');
    // 同一笔意图重入（提案应用在 updateJson 重放内会重走）：幂等认下，不报错
    assert.equal(await writeCommitIntent(io, p, intent), true, '同一笔意图的重放重入要幂等');
});

test('commitChapter：其余硬块截断记 major 债，完整性齐全不记债', async () => {
    const { recordBasis } = await import('../lib/tools/common.js');
    const { computeBasis } = await import('../lib/basis.js');
    const run = async (name, integrity) => {
        const book = name;
        const p = pathsFor(book);
        const io = memIo({
            [`${book}/novel.json`]: JSON.stringify({
                title: book, approvals: { outline: { 1: true } }, chapters: {}, cast: [],
            }),
            [`${book}/大纲/细纲/第1章.md`]: '# 第1章 雪夜\n\n- 对峙：僵持。',
        });
        const novel = JSON.parse(io.files.get(`${book}/novel.json`));
        const basis = computeBasis({
            outline: '# 第1章 雪夜\n\n- 对峙：僵持。', contract: null, worldbook: [], facts: [],
            extra: { bookOutline: '', promise: '', writingRules: [], logline: '\n', strategy: '' },
        });
        basis.integrity = integrity;
        await recordBasis(io, p, 1, basis);
        return commitChapter({
            config: TEST_CFG, io, p, book, novel, n: 1, title: '雪夜',
            content: CHAPTER_TEXT, summary: '雪夜',
        });
    };
    // 正例：细纲没丢、其余硬块（事实账本）被截断 → major（此前这个分支零覆盖）
    const out = await run('简报截断书甲', { hardDropped: [], hardTruncated: ['事实账本（战斗结果）'] });
    assert.ok(out.qualityDebt.items.some((d) => d.code === 'briefing-hard-truncated' && d.level === 'major'),
        `硬块截断要记 major 债：${JSON.stringify(out.qualityDebt.items)}`);
    // 负例：完整性齐全 → 一条 briefing-* 债都不许记（记了就是误伤）
    const clean = await run('简报截断书乙', { hardDropped: [], hardTruncated: [] });
    assert.ok(!clean.qualityDebt.items.some((d) => String(d.code).startsWith('briefing-')),
        `完整性齐全不记债：${JSON.stringify(clean.qualityDebt.items)}`);
});
