// test/proposal-auto-merge.test.mjs — ④ 不相交修改自动合并（借鉴催更姬三路保守合并，口径自定）。
//
// 病：提案基于 v1、正文已由写章链路走到 v2 → 原行为直接 superseded（「请重新打开提案并合并」）。
// 但大量真实场景双方改动**不相交**（提案改第 2 段、v2 改第 5 段），这种该自动并合，
// 不该每次都把人推到 UI 三路合并面板。重叠冲突段才回落 superseded（冲突交作者裁决）。
//
// 判据（lib/paragraph-merge.js 的 buildThreeWayMerge，0.3.x 起既有）：
// base=提案基线版、proposal=提案稿、current=最新版。0 冲突段 → 自动合并成新版本；
// 有冲突段 → ok:false，applyProposal 回落原 superseded 行为（mergeAttempt 带冲突数/原因可见）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyProposal, attemptAutoMerge } from '../lib/proposals.js';
import { pathsFor } from '../lib/store.js';

const BOOK = '自动合并书';
const CFG = { minChapterChars: 10, maxChapterChars: 9000, repetitionWindow: 10, scanTopK: 8 };

/** 内存 io（与 test/ledger-sync.test.mjs 同构的假 fs，够 applyProposal 跑完整条链）。 */
function memIo(initial = {}) {
    const files = new Map(Object.entries(initial));
    const versions = new Map();
    let seq = 0;
    const bump = (k) => { seq += 1; versions.set(k, `v${seq}`); };
    for (const k of files.keys()) bump(k);
    const stale = (m) => Object.assign(new Error(m), { code: 'FS_STALE_VERSION' });
    return {
        files,
        async readText(p) { return files.has(p) ? files.get(p) : null; },
        async writeText(p, text, mode) {
            if (mode === 'create' && files.has(p)) throw stale(`${p} 已存在`);
            files.set(p, text); bump(p); return { version: versions.get(p) };
        },
        async readJson(p) { return files.has(p) ? JSON.parse(files.get(p)) : null; },
        async readJsonWithVersion(p) {
            return files.has(p)
                ? { value: JSON.parse(files.get(p)), version: versions.get(p) }
                : { value: null, version: null };
        },
        async writeJson(p, v) { files.set(p, JSON.stringify(v)); bump(p); },
        async writeJsonAtVersion(p, v, version) {
            const exists = files.has(p);
            if (version === null || version === undefined) { if (exists) throw stale('已存在'); }
            else if (!exists || versions.get(p) !== version) throw stale('版本不符');
            files.set(p, JSON.stringify(v)); bump(p);
        },
        async appendLine(p, line) { files.set(p, `${files.get(p) ?? ''}${line}\n`); bump(p); },
        async listNames(dir) {
            const prefix = `${dir}/`;
            return [...files.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
        },
    };
}

/**
 * 造一章「基线 v1 + 当前 v2」的现场（提案基于 v1，正文已被别人推进到 v2）：
 * @param v1 基线版全文；@param v2 当前版全文；@param proposalContent 提案稿全文。
 */
function seed({ v1, v2, proposalContent, proposalBaseVersion = 1 }) {
    const p = pathsFor(BOOK);
    const meta = `${BOOK}/正文/第1章-雪夜-v1.md`;
    const meta2 = `${BOOK}/正文/第1章-雪夜-v2.md`;
    const ios = memIo({
        [p.meta]: JSON.stringify({
            title: BOOK, genre: '仙侠', logline: '', stage: 'revising', phases: {},
            approvals: { outline: { 1: true } },
            chapters: {
                '1': {
                    title: '雪夜', versions: [1, 2], latest: 2, chars: v2.length, summary: 's',
                    files: [{ version: 1, file: meta }, { version: 2, file: meta2 }],
                    path: meta2,
                },
            },
            cast: [], proposals: [{
                id: 'P1-abc', chapter: 1, status: 'pending',
                createdAt: '2026-01-01T00:00:00.000Z', baseVersion: proposalBaseVersion,
            }],
        }),
        [p.facts]: JSON.stringify([]),
        [p.cognition]: JSON.stringify([]),
        [p.relations]: JSON.stringify([]),
        [p.foreshadows]: JSON.stringify([]),
        [p.arcs]: JSON.stringify([]),
        [p.pledges]: JSON.stringify([]),
        [p.sceneContracts]: JSON.stringify({}),
        [p.worldbook]: JSON.stringify([]),
        [p.writingRules]: JSON.stringify([]),
        [p.worldRules]: JSON.stringify([]),
        [p.promise]: '',
        [p.proposal('P1-abc')]: JSON.stringify({
            id: 'P1-abc', chapter: 1, status: 'pending',
            baseVersion: proposalBaseVersion, content: proposalContent,
        }),
        [meta]: `${v1}\n`,
        [meta2]: `${v2}\n`,
    });
    return { io: ios, p };
}

// 段落分隔用空行（paragraphs 按 \n+ 切段）；A/B/C 三段各一行。
const P = (a, b, c) => `${a}\n\n${b}\n\n${c}`;
const v1 = P('第一段原文', '第二段原文', '第三段原文');
const v2 = P('第一段原文', '第二段原文', '第三段 v2 改过');

test('④ 不相交改动自动合并：提案改第 1 段、v2 改第 3 段 → 并合成新版本（不回 superseded）', async () => {
    const { io, p } = seed({ v1, v2, proposalContent: P('第一段提案改过', '第二段原文', '第三段原文') });
    const value = await applyProposal(io, BOOK, 'P1-abc', CFG, 'user');
    assert.equal(value.status, 'applied');
    assert.equal(value.autoMerged, true, '不相交改动应自动合并');
    assert.equal(value.version, 3, '合并稿落成 v3（v1/v2 保留不覆盖）');
    const v3 = io.files.get(p.chaptersDir + '/第1章-雪夜-v3.md');
    assert.ok(v3.includes('第一段提案改过'), '合并稿含提案对第 1 段的改动');
    assert.ok(v3.includes('第三段 v2 改过'), '合并稿含 v2 对第 3 段的改动（双方都保住）');
    const entry = JSON.parse(io.files.get(p.meta)).proposals[0];
    assert.equal(entry.status, 'applied');
    assert.equal(entry.appliedVia, 'auto-merge');
});

test('④ 重叠冲突段：提案与 v2 都改第 1 段且改得不一样 → 回落 superseded（不代决）', async () => {
    const v2x = P('第三段原文', '第二段原文', '第三段 v2 改过');
    const { io, p } = seed({ v1, v2: v2x, proposalContent: P('第一段提案改过', '第二段原文', '第三段原文') });
    await assert.rejects(
        () => applyProposal(io, BOOK, 'P1-abc', CFG, 'user'),
        (e) => e.message.includes('superseded') || e.message.includes('重叠') || e.message.includes('v2'),
        '冲突段必须回落陈旧拒绝（不可自动裁决）',
    );
    const entry = JSON.parse(io.files.get(p.meta)).proposals[0];
    assert.equal(entry.status, 'superseded');
    // 没有写出任何新版本（v3 不存在）
    assert.ok(![...io.files.keys()].some((k) => k.endsWith('-v3.md')), '冲突时不得写合并稿');
});

test('④ autoMerge:false 显式关闭 → 不相交也走原 superseded 老行为（兼容旧语义）', async () => {
    const { io, p } = seed({ v1, v2, proposalContent: P('第一段提案改过', '第二段原文', '第三段原文') });
    await assert.rejects(() => applyProposal(io, BOOK, 'P1-abc', CFG, 'user', { autoMerge: false }));
    const entry = JSON.parse(io.files.get(p.meta)).proposals[0];
    assert.equal(entry.status, 'superseded');
});

test('attemptAutoMerge 直接判型：0 冲突段返回合并稿，有冲突段返回 ok:false + 原因', async () => {
    const { io, p } = seed({ v1, v2, proposalContent: P('第一段提案改过', '第二段原文', '第三段原文') });
    const rec = JSON.parse(io.files.get(p.meta)).chapters['1'];
    const proposal = JSON.parse(io.files.get(p.proposal('P1-abc')));
    const ok = await attemptAutoMerge(io, p, rec, proposal, BOOK, 1);
    assert.equal(ok.ok, true);
    assert.ok(ok.content.includes('第一段提案改过') && ok.content.includes('第三段 v2 改过'));

    const conflictSeed = seed({ v1, v2: P('第三段原文', '第二段原文', '第三段 v2 改过'), proposalContent: P('第一段提案改过', '第二段原文', '第三段原文') });
    const rec2 = JSON.parse(conflictSeed.io.files.get(p.meta)).chapters['1'];
    const prop2 = JSON.parse(conflictSeed.io.files.get(p.proposal('P1-abc')));
    const bad = await attemptAutoMerge(conflictSeed.io, p, rec2, prop2, BOOK, 1);
    assert.equal(bad.ok, false);
    assert.ok(bad.conflicts > 0, '重叠冲突段数要透出（不静默）');
    assert.match(bad.reason, /重叠冲突段/);
});
