// test/closed-loop.test.mjs — 写章主链路的闭环护栏（M1–M4 / L1 / L2）。
//
// 这一组盯的是「写得进 → 读得出 → 有补救」这条链上曾经断开的地方：
//   M1 未结 major 档质量债不进任何上下文（写下一章时看不见「上一章欠了结构账」）
//   M2 模型面驳回文案指向不存在的 force 入参（模型拿不到那条出路 = 死指令）
//   M3 手工承诺书与 promise_review 互斥（两条承诺书路径互相拆台）
//   M4 承诺书/大纲 live 文件用 stat-写（读-改-写窗口内的并发改动被静默覆盖）
//   L1 repair 拿旧快照整份回写（并发登记的新章记录被抹掉）
//   L2 债码注册表里的死码（登记了却永远产不出的债 = 薛定谔的债）
//
// 用宿主同语义的 node:fs 后端（lib/mcp-standalone.js）——它**真做版本守卫**
//（FS_VERSION_CONFLICT），所以并发用例测的是真语义，不是替身语义。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DEBT_CODES, pendingDebts } from '../lib/quality-debt.js';
import { forceHint } from '../lib/chapter-commit.js';
import { promiseItemsFromMarkdown } from '../lib/reader-promises.js';
import { defineProjectTool } from '../lib/tools/project-tool.js';
import { defineWriteChapterTool, defineBriefingTool } from '../lib/tools/writing-tools.js';
import { createNodeFsBackend } from '../lib/mcp-standalone.js';

const BOOK = '闭环书';
const CFG = {
    minChapterChars: 300, maxChapterChars: 5000, contextBudgetChars: 4000,
    scanTopK: 8, repetitionWindow: 10, skipPresetDeploy: true,
};

/** 假宿主：真 node:fs 后端（带版本守卫）+ 可注入的读/写钩子（模拟并发）。 */
function harness({ onRead, onWrite } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-closed-loop-'));
    const backend = createNodeFsBackend(root);
    if (onWrite) {
        const orig = backend.writeText.bind(backend);
        backend.writeText = async (target, content, intent, ...rest) => {
            const out = await orig(target, content, intent, ...rest);
            await onWrite(String(target?.targetKey ?? ''), content);
            return out;
        };
    }
    if (onRead) {
        const origRead = backend.readText.bind(backend);
        backend.readText = async (target, ...rest) => {
            const override = await onRead(String(target?.targetKey ?? ''));
            if (typeof override === 'string') return override;
            return origRead(target, ...rest);
        };
    }
    const ctx = { fs: backend, emit() {}, logger: { info() {} } };
    const exec = { signal: new AbortController().signal, agent: { session: { header: { cwd: root, id: 'closed-loop' } } } };
    return { root, ctx, exec };
}

const metaPath = (root) => path.join(root, BOOK, 'novel.json');
const readMeta = (root) => JSON.parse(fs.readFileSync(metaPath(root), 'utf8'));
const writeMeta = (root, meta) => fs.writeFileSync(metaPath(root), JSON.stringify(meta));

test('L2 债码注册表：每个码都要有真实生产点（死码 = 薛定谔的债）', () => {
    const libDir = path.join(import.meta.dirname, '..', 'lib');
    const files = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(p);
            else if (entry.name.endsWith('.js') && entry.name !== 'quality-debt.js') files.push(p);
        }
    };
    walk(libDir);
    const sources = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    const orphans = Object.keys(DEBT_CODES).filter((code) => !sources.includes(`'${code}'`) && !sources.includes(`"${code}"`));
    assert.deepEqual(orphans, [], `债码注册表里有死码（无生产点）：${orphans.join('、')}`);
    // 三个曾经挂在表里、实际永远产不出的码（别加回来，除非同时给出生产点）
    assert.equal('noai' in DEBT_CODES, false, 'noai 扣分不进债表（落盘后才有结论、无累积语义）');
    assert.equal('platform-review' in DEBT_CODES, false, '平台审稿是 report-only，不落债');
    assert.equal('machine-audit-forced' in DEBT_CODES, false, '机审不可 force，这条放行路径不存在');
});

test('M1 未结 major 债必须出现在写前简报里（否则下一章看不见，闭环断在这）', async () => {
    const { root, ctx, exec } = harness();
    try {
        const project = defineProjectTool(ctx, CFG, {});
        await project.execute({ action: 'init', book: BOOK, title: BOOK, genre: '悬疑' }, exec);
        const meta = readMeta(root);
        meta.quality = {
            debts: {
                1: [{ code: 'arc-stalled', level: 'major', message: '林岚的弧线 12 章没推进', chapter: 1, ts: '2026-01-01T00:00:00.000Z' }],
                2: [{ code: 'voice-taboo', level: 'minor', message: '局部瑕疵', chapter: 2, ts: '2026-01-01T00:00:00.000Z' }],
            },
        };
        writeMeta(root, meta);
        const out = await defineBriefingTool(ctx, CFG).execute({ book: BOOK, chapter: 3 }, exec);
        assert.ok(out.warnings.some((w) => w.includes('需重规划') && w.includes('arc-stalled')),
            `major 债必须进简报 warnings（实际 warnings：${JSON.stringify(out.warnings)}）`);
        assert.ok(!out.warnings.some((w) => w.includes('voice-taboo')), 'minor 债不进简报（局部瑕疵可以欠着，别把上下文塞满）');
        // 级别筛选口径（纯函数）：major 档只出 major
        const rows = pendingDebts(meta, 'major');
        assert.deepEqual(rows.map((r) => r.code), ['arc-stalled']);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('M2 驳回文案按通道分岔：模型面不指向不存在的 force 入参', async () => {
    assert.match(forceHint(false), /本通道无放行权限/);
    assert.doesNotMatch(forceHint(false), /force:true/, '无放行权限的通道不能说「用 force:true」');
    assert.match(forceHint(true), /force:true/, '有放行权限的通道保持原指引');
    const { root, ctx, exec } = harness();
    try {
        const project = defineProjectTool(ctx, CFG, {});
        await project.execute({ action: 'init', book: BOOK, title: BOOK, genre: '悬疑' }, exec);
        const write = defineWriteChapterTool(ctx, CFG, {});
        await assert.rejects(
            () => write.execute({ book: BOOK, chapter: 1, title: '试探', content: '短。', summary: 'x' }, exec),
            (error) => {
                assert.match(error.message, /本通道无放行权限/, '模型面驳回文案要指向作者面板');
                assert.doesNotMatch(error.message, /force:true/, '模型面没有 force 入参，文案不许指向它');
                return true;
            },
        );
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('M3 手工承诺书派生出结构化清单，promise_review 不再被「手工承诺书」挡死', async () => {
    const calls = [];
    const engine = {
        run: async (channel, request) => {
            calls.push({ channel, request });
            return { ok: true, text: JSON.stringify({ items: [{ id: 'clue', status: 'uncertain', chapter: null, quote: '', advice: '再看看' }] }) };
        },
    };
    const { root, ctx, exec } = harness();
    try {
        const project = defineProjectTool(ctx, CFG, { engine });
        await project.execute({ action: 'init', book: BOOK, title: BOOK, genre: '悬疑' }, exec);
        // 给一本书塞一章（复核要正文）
        const meta = readMeta(root);
        const rel = `${BOOK}/正文/第1章-雨夜-v1.md`;
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), '他翻开案卷，发现第一页缺了一角。');
        meta.chapters = {
            1: { title: '雨夜', versions: [1], latest: 1, path: rel, files: [{ version: 1, file: rel }], chars: 18, summary: '' },
        };
        writeMeta(root, meta);
        // 手工承诺书：带「## 读者承诺清单」段 → 派生出结构化清单
        const manual = ['# 故事承诺书', '', '## 读者承诺清单', '', '- clue｜线索有伏笔：关键线索必须提前出现。'].join('\n');
        await project.execute({ action: 'promise', book: BOOK, promise: manual }, exec);
        const stored = JSON.parse(fs.readFileSync(path.join(root, BOOK, '.novel', 'reader-promises.json'), 'utf8'));
        assert.deepEqual(stored.items.map((i) => i.id), ['clue'], '手工承诺书要派生出结构化清单（不再清空）');
        // promise_review 现在可用（此前手工承诺书会把它永久挡死）
        const reviewed = await project.execute({ action: 'promise_review', book: BOOK }, exec);
        assert.equal(reviewed.advisory, true);
        assert.equal(calls.length, 1, '复核要真调一次引擎');
        assert.match(calls[0].request.prompt, /线索有伏笔/, '复核用的是承诺书派生的清单');
        // 纯函数口径：清单段优先，条款段兜底，都没有 → 空
        assert.deepEqual(promiseItemsFromMarkdown(manual).map((i) => i.id), ['clue']);
        assert.deepEqual(promiseItemsFromMarkdown('## 可核验条款\n师徒互动|师傅,徒弟|1').map((i) => i.label), ['师徒互动']);
        assert.deepEqual(promiseItemsFromMarkdown('没有清单段的承诺书'), []);
        // 清单段写成自然行文条目（无 id｜label 格式）也要派生出清单——手工承诺书常见写法
        const natural = promiseItemsFromMarkdown([
            '## 读者承诺清单',
            '- 前三章内让异常变成可追查的线索链，不悬置。',
            '- 每章给一次微兑现：信息揭示或情绪落点。',
        ].join('\n'));
        assert.deepEqual(natural.map((i) => i.label), ['前三章内让异常变成可追查的线索链', '每章给一次微兑现']);
        assert.deepEqual(natural.map((i) => i.id), ['term-1', 'term-2']);
        // 结构化条目与自然条目混写：两者都保留，自然条目不许被静默丢弃
        const mixed = promiseItemsFromMarkdown([
            '## 读者承诺清单',
            '- clue｜线索有伏笔：关键线索必须提前出现。',
            '- 每章给一次微兑现。',
        ].join('\n'));
        assert.deepEqual(mixed.map((i) => i.id), ['clue', 'term-1']);
        assert.deepEqual(mixed.map((i) => i.label), ['线索有伏笔', '每章给一次微兑现']);
        // 手工承诺书**没有**清单段 → 复核明确报错并给出补法（不再指向会覆盖承诺书的模板）
        await project.execute({ action: 'promise', book: BOOK, promise: '只有一段散文，没有清单。' }, exec);
        await assert.rejects(() => project.execute({ action: 'promise_review', book: BOOK }, exec), /手工承诺书/);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('M4 承诺书写入走读时版本守卫：期间被别人改过 → 响亮失败，不静默覆盖', async () => {
    const { root, ctx, exec } = harness({
        onWrite: async (key) => {
            // 承诺书修订台账落盘后，模拟「另一个进程改了 live 承诺书」
            if (key.endsWith('promise-revisions.json')) {
                fs.appendFileSync(path.join(root, BOOK, '设定', '故事承诺书.md'), '\n并发改动\n');
            }
        },
    });
    try {
        const project = defineProjectTool(ctx, CFG, {});
        await project.execute({ action: 'init', book: BOOK, title: BOOK, genre: '悬疑' }, exec);
        await project.execute({ action: 'promise', book: BOOK, promise: '第一版承诺书' }, exec);
        // 第二次写：期间被改 → 版本冲突（响亮失败）
        await assert.rejects(
            () => project.execute({ action: 'promise', book: BOOK, promise: '第二版承诺书' }, exec),
            /版本冲突/,
        );
        const live = fs.readFileSync(path.join(root, BOOK, '设定', '故事承诺书.md'), 'utf8');
        assert.match(live, /并发改动/, '并发改动不许被静默覆盖掉');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('L1 repair 以最新 novel.json 为基底：并发登记的新章不能被旧快照抹掉', async () => {
    let armed = false;
    let served = false;
    let stale = null;
    const { root, ctx, exec } = harness({
        onRead: async (key) => {
            // 让 repair 的「快照」比磁盘旧一拍：第一次读 novel.json 返回旧内容
            if (!armed || served) return null;
            if (!key.endsWith('novel.json')) return null;
            served = true;
            return stale;
        },
    });
    try {
        const project = defineProjectTool(ctx, CFG, {});
        await project.execute({ action: 'init', book: BOOK, title: BOOK, genre: '悬疑' }, exec);
        // 快照 = 只有第 1 章的旧状态
        stale = fs.readFileSync(metaPath(root), 'utf8');
        // 并发写入：别人登记了第 2 章（文件与索引都在）
        const meta = readMeta(root);
        const rel = `${BOOK}/正文/第2章-并发章-v1.md`;
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), '这一章是并发期间登记的。');
        meta.chapters = {
            ...(meta.chapters ?? {}),
            2: { title: '并发章', versions: [1], latest: 1, path: rel, files: [{ version: 1, file: rel }], chars: 14, summary: '' },
        };
        writeMeta(root, meta);
        armed = true;
        await project.execute({ action: 'repair', book: BOOK }, exec);
        const after = readMeta(root);
        assert.ok(after.chapters?.['2'], '并发登记的新章不能被 repair 的旧快照抹掉');
        assert.ok(fs.existsSync(path.join(root, rel)), '正文文件也不该被动');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
