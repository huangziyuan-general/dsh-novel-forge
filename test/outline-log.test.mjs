// test/outline-log.test.mjs — 细纲留痕台账（lib/outline-log.js + novel_outline 集成）。
//
// 这条痕接住的是「作者手工改细纲文件、不经工具」那段（仙尊钦定：留轻量 diff 日志，
// 剧情分叉本身不做）。三条红线：
//   · save_chapter 文本**有变化**才落 save 行（无变化 = 无事件，不落）；行内存全文基线；
//   · approve 必落事实行：批准文本 vs 台账基线不一致 → drift=true + 行内增删清单
//     （手改就是在这里变成机器可见的）；无基线（存量书首次）→ noBaseline，不报 drift；
//   · outline_log 只读：紧凑视图不带全文（full:true 才带），坏行过滤不炸。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
    outlineTextDiff, outlineLogRows, appendOutlineLog,
} from '../lib/outline-log.js';
import { pathsFor } from '../lib/store.js';
import { approveOutline } from '../lib/outline-approve.js';
import { bootPlugin } from './helpers/plugin.mjs';

// ── 纯函数面 ────────────────────────────────────────────────────────────

test('diff：行级 trim 归一 + LCS（增/删/改/截断/空基线）', () => {
    const oldT = ['第1章：雨夜。', '- 场景A：问话', '- 场景B：摊牌', '结尾钩子'].join('\n');
    const newT = ['第1章：雨夜。   ', '- 场景A：问话（加了一拍）', '- 场景C：翻墙', '结尾钩子'].join('\n');
    const d = outlineTextDiff(oldT, newT);
    assert.equal(d.changed, true);
    assert.deepEqual(d.added, ['- 场景A：问话（加了一拍）', '- 场景C：翻墙'], '改=旧行removed+新行added，未改行不进清单');
    assert.equal(d.removed.length, 2, '场景B 被删 + 场景A 旧行被换');
    assert.ok(d.removed.includes('- 场景B：摊牌'));
    // trim 归一：行尾空格不算差异
    const same = outlineTextDiff('a\nb  ', 'a\nb');
    assert.equal(same.changed, false, '尾空白不算差异（行级 trim）');
    // 空基线：全量 added
    const first = outlineTextDiff('', oldT);
    assert.equal(first.changed, true);
    assert.equal(first.addedTotal, 4);
    assert.equal(first.removedTotal, 0);
    // 截断：lineLimit=2 时清单截断、总量保留
    const capped = outlineTextDiff('', ['1', '2', '3', '4', '5'].join('\n'), { lineLimit: 2 });
    assert.equal(capped.added.length, 2);
    assert.equal(capped.addedTotal, 5);
    // 无变化
    assert.equal(outlineTextDiff(oldT, oldT).changed, false);
});

test('appendOutlineLog：save 幂等不落行 / approve 恒落行 / 无基线 noBaseline 不报 drift', () => {
    // ① 首记 save（无台账）
    let { log, recorded } = appendOutlineLog(null, {
        chapter: 1, at: '2026-12-17T00:00:00Z', via: 'tool', kind: 'save', text: '第1章：雨夜。\n- 场景A', prevText: '',
    });
    assert.equal(recorded, true, '首次留痕必落行');
    assert.equal(log.length, 1);
    assert.ok(log[0].text.includes('雨夜'), 'save 行存全文基线');
    assert.equal(log[0].drift, undefined, 'save 行不报 drift 键');

    // ② 无变化 save → 不落行
    ({ log, recorded } = appendOutlineLog(log, {
        chapter: 1, at: '2026-12-17T00:01:00Z', via: 'tool', kind: 'save', text: '第1章：雨夜。\n- 场景A', prevText: '',
    }));
    assert.equal(recorded, false, '文本无变化 = 无事件，不落行');
    assert.equal(log.length, 1);

    // ③ 手改后 save（prevText 是当前盘上文件 = 改后文本）→ 落行，diff 对向走 prevText
    ({ log, recorded } = appendOutlineLog(log, {
        chapter: 1, at: '2026-12-17T00:02:00Z', via: 'tool', kind: 'save',
        text: '第1章：雨夜。\n- 场景B', prevText: '第1章：雨夜。\n- 场景A',
    }));
    assert.equal(recorded, true);
    assert.equal(log[1].drift, undefined);
    assert.equal(log[1].addedTotal, 1, 'save 行带 diff 结论（对向=覆盖前文件）');

    // ④ approve 对向走台账基线（第③步更新后的「场景B」）→ 一致 = drift=false
    ({ log } = appendOutlineLog(log, {
        chapter: 1, at: '2026-12-17T00:03:00Z', via: 'panel', kind: 'approve', text: '第1章：雨夜。\n- 场景B',
    }));
    assert.equal(log[2].drift, false, '批准文本与台账基线一致 → drift=false');

    // ⑤ 模拟「save 之后手改、没再 save 就 approve」：批准文本 ≠ 台账基线 → drift=true
    ({ log } = appendOutlineLog(log, {
        chapter: 1, at: '2026-12-17T00:04:00Z', via: 'panel', kind: 'approve',
        text: '第1章：雨夜。\n- 场景B\n- 场景C（手改加的）',
    }));
    assert.equal(log[3].drift, true, '手改段被接住：批准文本相对基线不一致 → drift=true');
    assert.ok(log[3].addedLines?.includes('- 场景C（手改加的）'));
    assert.equal(log[3].text, undefined, 'approve 行不存全文（基线由 save 行维护）');

    // ⑥ 无基线 approve（新章号）→ noBaseline，不报 drift（没得比 ≠ 被改过）
    ({ log } = appendOutlineLog(log, {
        chapter: 9, at: '2026-12-17T00:05:00Z', via: 'tool', kind: 'approve', text: '第9章细纲',
    }));
    assert.equal(log[4].noBaseline, true);
    assert.equal(log[4].drift, undefined, '无基线不产出 drift 键（防假阳性）');

    // ⑦ approve→approve（同章只有 approve 历史、无 save 基线）：第二次 approve 同文本
    //    也必须 noBaseline——approve 行不存全文，没得比 ≠ 被改过（回归 2026-12-21 修复）
    let twice = appendOutlineLog(null, {
        chapter: 5, at: '2026-12-21T00:00:00Z', via: 'tool', kind: 'approve', text: '第5章细纲',
    });
    assert.equal(twice.log[0].noBaseline, true);
    twice = appendOutlineLog(twice.log, {
        chapter: 5, at: '2026-12-21T00:01:00Z', via: 'tool', kind: 'approve', text: '第5章细纲',
    });
    assert.equal(twice.log[1].noBaseline, true, 'approve-only 历史不构成基线 → 仍是无基线');
    assert.equal(twice.log[1].drift, undefined, '两次批准同一文本绝不报 drift');
    assert.equal(twice.log[1].addedTotal, undefined, '不产出全量增删行清单');
});

test('outlineLogRows：坏行过滤不炸（非对象 / 缺章号 / 非数组）', () => {
    const raw = [
        { chapter: 1, kind: 'save' },
        'garbage',
        null,
        { kind: 'approve' },
    ];
    const { rows, corrupted } = outlineLogRows(raw);
    assert.equal(rows.length, 1);
    assert.equal(corrupted, 3);
    assert.deepEqual(outlineLogRows(null), { rows: [], corrupted: 0 });
});

// ── 工具面（真跑 bootPlugin）───────────────────────────────────────────

const OUTLINE_A = '第1章：雨夜。出场：测试角色。事件：收殓无名尸体。';
const OUTLINE_B = '第1章：雨夜。出场：测试角色。事件：收殓无名尸体；新增翻墙出逃情节。';

/** 新書默认 outlineContract=strict 会驳回无契约段细纲——测试走 warn 档（同 helper approveOutline 先例）。 */
function setWarn(p, book) {
    const meta = path.join(p.root, book, 'novel.json');
    const j = JSON.parse(fs.readFileSync(meta, 'utf8'));
    j.outlineContract = 'warn';
    fs.writeFileSync(meta, JSON.stringify(j));
}

test('★ 工具面：save 落行 / 无变化不落 / 手改 approve drift=true / outline_log 视图', async () => {
    const p = await bootPlugin({});
    const { tool, exec, cleanup, read } = p;
    try {
        const B = '细纲留痕书';
        await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '玄幻' }, exec);
        setWarn(p, B);
        const logPath = `${B}/账本/outline-log.json`;

        // ① save_chapter 首存 → 台账落 1 行 save（首存：对向=盘上旧文=空）
        await tool('novel_outline').execute({ action: 'save_chapter', book: B, chapter: 1, outline: OUTLINE_A }, exec);
        let log = p.readJson(logPath);
        assert.equal(log.length, 1, '首次 save 落 1 行');
        assert.equal(log[0].kind, 'save');
        assert.equal(log[0].via, 'tool');
        assert.ok(log[0].text.includes('雨夜'), '行内带全文基线');

        // ② 原样重存 → 不落行（无事件；prevText=盘上文件，diff 恒空）
        await tool('novel_outline').execute({ action: 'save_chapter', book: B, chapter: 1, outline: OUTLINE_A.trim() }, exec);
        log = p.readJson(logPath);
        assert.equal(log.length, 1, '无变化不落行');

        // ③ approve（与基线一致）→ drift=false，回执不带留痕警告
        const r1 = await tool('novel_outline').execute({ action: 'approve', book: B, chapter: 1 }, exec);
        assert.equal(r1.approved, true);
        assert.ok(!(r1.note ?? '').includes('手改'), '无手改：approve 回执不带留痕警告（契约段 warn 提示不算）');
        log = p.readJson(logPath);
        assert.equal(log.length, 2);
        assert.equal(log[1].kind, 'approve');
        assert.equal(log[1].drift, false, '批准文本 = 台账基线 → drift=false');

        // ④ 正常改稿（走工具 save 再 approve）→ 新基线落行，批准无漂移
        await tool('novel_outline').execute({ action: 'save_chapter', book: B, chapter: 1, outline: OUTLINE_B }, exec);
        const r2 = await tool('novel_outline').execute({ action: 'approve', book: B, chapter: 1 }, exec);
        assert.ok(!(r2.note ?? '').includes('手改'), '改稿已走工具留痕 → 批准无漂移（不误报）');
        log = p.readJson(logPath);
        assert.equal(log.length, 4);
        assert.equal(log[2].kind, 'save');
        assert.equal(log[3].drift, false);

        // ⑤ 手改段：绕过工具直接改盘上细纲文件，再 approve
        // —— 等价于作者在 IDE 里改了文件没走工具；drift 必须在这里被接住。
        const outlineRel = `${B}/大纲/细纲/第1章.md`;
        const outlinePath = path.join(p.root, outlineRel);
        fs.writeFileSync(outlinePath, `${read(outlineRel)}\n- 丁案（作者手改）：夜遁出城\n`);
        const r3 = await tool('novel_outline').execute({ action: 'approve', book: B, chapter: 1 }, exec);
        log = p.readJson(logPath);
        const last = log[log.length - 1];
        assert.equal(last.kind, 'approve');
        assert.equal(last.drift, true, '★ 手改段被接住：批准文本 vs 台账基线不一致 → drift=true');
        assert.ok(last.addedLines?.some((l) => l.includes('夜遁出城')), '行内带出新增行');
        assert.ok(typeof r3.note === 'string' && r3.note.includes('手改'), 'approve 回执点名手改（失败必须可见）');

        // ⑥ outline_log 紧凑视图：取最晚 N 条（旧→新序）、drift 计数进 next、不带全文
        const v1 = await tool('novel_outline').execute({ action: 'outline_log', book: B, limit: 3 }, exec);
        assert.equal(v1.outlineLog.rows.length, 3);
        assert.equal(v1.outlineLog.total, 5, '全台账 5 行（save/approve/save/approve/approve[手改drift]）');
        assert.equal(v1.outlineLog.rows.at(-1).drift, true, '最新一条即手改批准行');
        assert.ok(v1.outlineLog.rows.every((r) => r.text === undefined), '紧凑视图不带全文基线（text 键），diff 清单照带');
        assert.match(v1.next, /1 条 drift=true/);

        // ⑦ 按章过滤 + full=true 才带 text；approve 行恒无 text
        const v2 = await tool('novel_outline').execute({ action: 'outline_log', book: B, chapter: 1, full: true }, exec);
        assert.ok(v2.outlineLog.rows.every((r) => r.chapter === 1));
        assert.ok(v2.outlineLog.rows.filter((r) => r.kind === 'save').every((r) => typeof r.text === 'string'), 'full 时 save 行带全文');
        assert.ok(v2.outlineLog.rows.filter((r) => r.kind === 'approve').every((r) => r.text === undefined), 'approve 行无 text 键');
        const v3 = await tool('novel_outline').execute({ action: 'outline_log', book: B, chapter: 42 }, exec);
        assert.equal(v3.outlineLog.rows.length, 0, '无留痕的章空视图');
    } finally {
        await cleanup();
    }
});

test('★ 单一实现面：面板通道（via=panel）经 approveOutline 同记留痕', async () => {
    // REST 面板与 MCP 面都经 lib/outline-approve.js 的单一实现——vía 落进台账行，
    // 这里直调该实现钉住「人通道也有留痕」（面板点批准不是无痕动作）。
    const p = await bootPlugin({});
    const { tool, exec, cleanup } = p;
    try {
        const B = '细纲留痕书B';
        await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '玄幻' }, exec);
        setWarn(p, B);
        await tool('novel_outline').execute({ action: 'save_chapter', book: B, chapter: 2, outline: OUTLINE_A }, exec);
        const io = p.io();
        const novel = p.readJson(`${B}/novel.json`);
        const res = await approveOutline({ io, p: pathsFor(B), book: B, novel, chapter: 2, via: 'panel' });
        assert.equal(res.approved, true);
        const log = p.readJson(`${B}/账本/outline-log.json`);
        const last = log[log.length - 1];
        assert.equal(last.kind, 'approve');
        assert.equal(last.via, 'panel', '面板通道经同一实现同记（via 落进台账行）');
        assert.equal(last.drift, false);
    } finally {
        await cleanup();
    }
});
