// test/audit-fixes.test.mjs — 2026-12 外部审计修复的回归钉。
// 每条对应一个已证实缺陷：修之前红、修之后绿。不要把这里的用例改弱来迁就实现。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyFactUpdates } from '../lib/ledger.js';
import { latestCancellableRollback } from '../lib/rollback-tx.js';
import { checkBooksAllowed, checkCallAllowed, filterToolsForPolicy } from '../lib/mcp-policy.js';
import { DEBT_CODES } from '../lib/quality-debt.js';
import { runIdempotent } from '../lib/request-idempotency.js';
import { commitChapter } from '../lib/chapter-commit.js';
import { pathsFor } from '../lib/store.js';

const NOW = '2026-12-31T00:00:00.000Z';

// ── 账本：补录早章不得绕过同章改值冲突闸 ────────────────────────────────────

test('applyFactUpdates：补录早章后改晚章同键仍冲突（按章序取行，不按数组序）', () => {
    let facts = [];
    facts = applyFactUpdates(facts, [{ entity: '主角', key: '境界', value: '筑基' }], { chapter: 10, now: NOW }).facts;
    // 补录第 3 章（行 append 在数组尾）——回填本身合法
    const backfill = applyFactUpdates(facts, [{ entity: '主角', key: '境界', value: '练气' }], { chapter: 3, now: NOW });
    assert.equal(backfill.conflicts.length, 0, '补录早章是正常回填');
    facts = backfill.facts;
    // 再改第 10 章：同章已有终态「筑基」，必须冲突（旧实现拿尾行第3章当最新行，静默放行）
    const rewrite = applyFactUpdates(facts, [{ entity: '主角', key: '境界', value: '金丹' }], { chapter: 10, now: NOW });
    assert.equal(rewrite.conflicts.length, 1, '同章改值必须被拒');
    assert.equal(rewrite.added.length, 0);
});

test('applyFactUpdates：补录早章同值于未来行不是幂等（时间线起点要落账）', () => {
    let facts = applyFactUpdates([], [{ entity: '主角', key: '境界', value: '筑基' }], { chapter: 10, now: NOW }).facts;
    const backfill = applyFactUpdates(facts, [{ entity: '主角', key: '境界', value: '筑基' }], { chapter: 3, now: NOW });
    assert.equal(backfill.added.length, 1, '第3章起就是筑基与第10章起是两回事');
    // 本章及以前已是同一终态 → 幂等跳过
    const again = applyFactUpdates(backfill.facts, [{ entity: '主角', key: '境界', value: '筑基' }], { chapter: 5, now: NOW });
    assert.equal(again.added.length, 0);
    assert.equal(again.conflicts.length, 0);
});

// ── 回滚 cancel：只撤销尚未撤销的最近一次 ──────────────────────────────────

test('latestCancellableRollback：重复 cancel 不再命中同一回退，嵌套回退够得着外层', () => {
    const rows = [
        { id: 'rb_a', kind: 'rollback' },
        { id: 'rb_b', kind: 'rollback' },
        { id: 'rc_1', kind: 'restore', restores: 'rb_b', note: '撤销 rb_b' },
    ];
    assert.equal(latestCancellableRollback(rows)?.id, 'rb_a', 'B 已撤销，下一次 cancel 应撤销 A');
    const done = [...rows, { id: 'rc_2', kind: 'restore', restores: 'rb_a', note: '撤销 rb_a' }];
    assert.equal(latestCancellableRollback(done), null, '全部撤销后无可撤销记录');
    // 旧日志没有 restores 字段：兼容解析 note
    const legacy = [
        { id: 'rb_old', kind: 'rollback' },
        { id: 'rc_old', kind: 'restore', note: '撤销 rb_old' },
    ];
    assert.equal(latestCancellableRollback(legacy), null);
    assert.equal(latestCancellableRollback([]), null);
});

// ── MCP 权限：未知工具 fail-closed + 书目参数全覆盖 ─────────────────────────

test('MCP：未登记工具调用与列表一律拒绝（fail-closed）', () => {
    assert.match(checkCallAllowed('novel_future_tool', {}, {}), /^CAPABILITY_DENIED:/);
    const visible = filterToolsForPolicy(
        [{ name: 'novel_project' }, { name: 'novel_future_tool' }],
        { project: 'rw' },
    ).map((t) => t.name);
    assert.deepEqual(visible, ['novel_project']);
});

test('MCP 作品白名单：clone/import/library 的书目与文件参数不可绕过', () => {
    const books = ['甲书'];
    assert.equal(checkBooksAllowed('novel_clone_project', { from_book: '甲书', new_book: '甲书副本' }, books)?.startsWith('BOOK_SCOPE_DENIED:'), true,
        'new_book 不在白名单 → 拒');
    assert.match(checkBooksAllowed('novel_clone_project', { from_book: '乙书', new_book: '甲书' }, books), /^BOOK_SCOPE_DENIED:/,
        'from_book 是别书 → 拒（旧实现只查 args.book，clone 根本没有 book 参数）');
    assert.match(checkBooksAllowed('novel_import', { book: '甲书', file: '乙书/正文/第1章.md' }, books), /^BOOK_SCOPE_DENIED:/,
        '借导入之名读别书正文 → 拒');
    assert.equal(checkBooksAllowed('novel_import', { book: '甲书', file: '甲书/素材/原文.txt' }, books), null);
    assert.equal(checkBooksAllowed('novel_import', { book: '甲书', content: '粘贴全文' }, books), null);
    assert.match(checkBooksAllowed('novel_library', { action: 'import', path: '乙书/正文/第1章.md' }, books), /^BOOK_SCOPE_DENIED:/);
    assert.match(checkBooksAllowed('novel_import', { book: '甲书', file: '工作区根的散稿.txt' }, books), /^BOOK_SCOPE_DENIED:/,
        '工作区根目录文件也不在已授权书目目录内');
    assert.match(checkBooksAllowed('novel_library', { action: 'analyze', path: '乙书' }, books), /^BOOK_SCOPE_DENIED:/);
    assert.match(checkBooksAllowed('novel_library', { action: 'analyze', compare_book: '乙书' }, books), /^BOOK_SCOPE_DENIED:/);
    assert.equal(checkBooksAllowed('novel_clone_project', { from_book: '乙书', new_book: '丙书' }, null), null,
        '未配白名单 = 不收窄，行为不变');
});

// ── 人工闸配置面：schema 登记 ───────────────────────────────────────────────

test('Config schema 登记 requireHumanApprove/requireHumanProject（默认 false）', async (t) => {
    const { Config } = await import('../lib/index.js');
    // 无宿主 SDK 时 Config 是构造壳（不可求值）——显式 skip，不假绿；
    // 宿主/CI 环境（setup-dev 后）走真 schemastery 逐项断言。
    if (typeof Config !== 'function') return t.skip('缺 @deepseek-ai/schemastery，Config schema 本次未验证');
    const parsed = Config({});
    assert.equal(parsed.requireHumanApprove, false, 'schema 侧必须有默认值，不能靠宿主透传未登记字段');
    assert.equal(parsed.requireHumanProject, false);
    assert.equal(Config({ requireHumanApprove: true }).requireHumanApprove, true, '显式开启能穿过 schema');
});

// ── stage-force 硬债 ────────────────────────────────────────────────────────

test('stage-gate-forced 债码登记为 hard（与其它 force 放行同档）', () => {
    assert.equal(DEBT_CODES['stage-gate-forced'], 'hard');
});

// ── 幂等：多工作区根同名书不串回放 ─────────────────────────────────────────

test('runIdempotent：不同工作区根同名书同 nonce 并发不互相回放', async () => {
    const makeIo = (cwd) => ({
        cwd,
        async readJson() { return null; },
        async writeJson() { return { version: '1' }; },
        async listNames() { return []; },
    });
    const p = { meta: '甲书/novel.json', invocation: (nonce) => `甲书/.novel/invocations/${nonce}.json`, invocationsDir: '甲书/.novel/invocations' };
    let runs = 0;
    const execute = async () => { runs += 1; await new Promise((r) => setTimeout(r, 20)); return { ok: true, runs }; };
    const [a, b] = await Promise.all([
        runIdempotent({ io: makeIo('/root-a'), p, nonce: 'nonce-1234', operation: 'op', payload: {}, execute }),
        runIdempotent({ io: makeIo('/root-b'), p, nonce: 'nonce-1234', operation: 'op', payload: {}, execute }),
    ]);
    assert.equal(runs, 2, '两个根各执行一次，不能把 A 的结果回放给 B');
    assert.equal(a.replayed, false);
    assert.equal(b.replayed, false);
});

// ── 写章提交：孤儿版本跳号 + stage-force 记债（内存 io，镜像 batch5 替身）──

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

test('commitChapter：孤儿版本文件不卡死本章（跳号落盘、孤儿保留、回执显形）', async () => {
    const book = '孤儿版本书';
    const p = pathsFor(book);
    const orphanRel = p.chapterFile(7, '试探', 1);
    const io = memIo({
        [`${book}/novel.json`]: JSON.stringify({
            title: book, genre: '仙侠', logline: '', stage: 'chapter', phases: {},
            approvals: { outline: { 7: true } }, chapters: {}, cast: [],
        }),
        [`${book}/大纲/细纲/第7章.md`]: '# 第7章 试探\n\n- 对峙。',
        // 上一轮崩溃留下的孤儿：正文已落盘、novel.json 索引里没有它
        [orphanRel]: '这是崩溃前那一稿，内容与本次提交不同。',
    });
    const novel = JSON.parse(io.files.get(`${book}/novel.json`));
    const out = await commitChapter({
        config: TEST_CFG, io, p, book, novel, n: 7, title: '试探',
        content: CHAPTER_TEXT, summary: '试探之章',
    });
    assert.notEqual(out.path, orphanRel, '跳过孤儿占用的 v1');
    assert.ok(io.files.has(out.path), '新版本落盘');
    assert.equal(io.files.get(orphanRel), '这是崩溃前那一稿，内容与本次提交不同。', '孤儿文件保留不覆盖');
    assert.ok(JSON.stringify(out).includes('孤儿'), '回执显形孤儿版本');
});

test('commitChapter：细纲未批准被 force 放行记 hard 债 stage-gate-forced', async () => {
    const book = '细纲强行书';
    const p = pathsFor(book);
    const io = memIo({
        [`${book}/novel.json`]: JSON.stringify({
            title: book, genre: '仙侠', logline: '', stage: 'chapter', phases: {},
            approvals: { outline: {} }, chapters: {}, cast: [],
        }),
        [`${book}/大纲/细纲/第7章.md`]: '# 第7章 试探\n\n- 对峙。',
    });
    const novel = JSON.parse(io.files.get(`${book}/novel.json`));
    const out = await commitChapter({
        config: TEST_CFG, io, p, book, novel, n: 7, title: '试探',
        content: CHAPTER_TEXT, summary: '试探之章',
        force: true, committedBy: 'user',
    });
    const item = out.qualityDebt.items.find((d) => d.code === 'stage-gate-forced');
    assert.ok(item, 'force 越过细纲批准必须进回执债表');
    assert.equal(item.level, 'hard');
    const saved = JSON.parse(io.files.get(`${book}/novel.json`));
    assert.ok(JSON.stringify(saved.quality?.debts ?? {}).includes('stage-gate-forced'),
        'hard 债落盘，hard-debt gate 后续看得见');
});

// ── approve 复验细纲质量门禁（手改/backfill 粗纲不许绕过 save_chapter 的闸）──

test('approveOutline：strict 书细纲缺必写场景段拒批，且不污染 approvals 内存状态', async () => {
    const { approveOutline } = await import('../lib/outline-approve.js');
    const book = '批准复验书';
    const p = pathsFor(book);
    const io = memIo({
        [`${book}/novel.json`]: JSON.stringify({ title: book, outlineContract: 'strict', approvals: { outline: {} }, chapters: {} }),
        [`${book}/大纲/细纲/第7章.md`]: '# 第7章 试探\n\n- 对峙。',
    });
    const novel = JSON.parse(io.files.get(`${book}/novel.json`));
    await assert.rejects(
        () => approveOutline({ io, p, book, novel, chapter: 7, via: 'tool' }),
        /本章必写场景/,
    );
    assert.notEqual(novel.approvals.outline['7'], true, '拒批不许在调用方对象上留下已批准假象');
});

test('approveOutline：必写场景自引禁项拒批（与 save_chapter 同口径）', async () => {
    const { approveOutline } = await import('../lib/outline-approve.js');
    const book = '批准自矛盾书';
    const p = pathsFor(book);
    const outline = [
        '## 本章必写场景', '',
        '- 隔世旧账：翻出三十年前的旧账核对笔迹。', '',
        '## 本章禁止偏离项', '',
        '- 不得出现「三十年」——时间线以账簿为准',
    ].join('\n');
    const io = memIo({
        [`${book}/novel.json`]: JSON.stringify({ title: book, approvals: { outline: {} }, chapters: {} }),
        [`${book}/大纲/细纲/第7章.md`]: outline,
    });
    const novel = JSON.parse(io.files.get(`${book}/novel.json`));
    await assert.rejects(
        () => approveOutline({ io, p, book, novel, chapter: 7, via: 'panel' }),
        /自相矛盾/,
    );
});
