#!/usr/bin/env node
// scripts/recall-eval.mjs — 召回评测入口（零模型、零网络、索引只进内存）。
//
// 用法：
//   node scripts/recall-eval.mjs --suite test/fixtures/recall-eval/sample-suite.json
//   缺省语料目录：test/fixtures/recall-eval/corpus/<suite.book>/（与题集同目录，口径稳定可复跑）
//   可选：--corpus-dir <dir>  覆盖语料目录
//         --limit 8  --min-hit-ratio 0.25  --json <path>（报告落盘，便于改参前后对比）
//         --fail-under <0..1>（CI 门禁：passRate 低于阈值才非零退出；缺省纯报告模式恒 0）
//
// 流程：读语料目录 → validateSuite 题集自检（假题先报，不跑分）→ 按 upto 分组建
// :memory: 索引（模拟「写作进行到第 N 章当日」的语料上限）→ 逐题 searchChunks →
// **块全文**判分（红线①：不用 snippet）→ 报告。
//
// 语料即普通书稿目录：文件名带 ch<数字>（某书-ch4.md / ch24-draft.txt 皆可）。
// 缺省语料放 test/fixtures/recall-eval/corpus/<book>/，不依赖工作区 tmp/（tmp 是临时区，
// 混着 release-notes / monitor 等，复用会让评测语料面随 tmp 内容漂移——口径必须稳定）。
// 仓库里只许放**合成样本**：真实书稿是作者私有内容，题集与语料请放仓库外，用 --suite /
// --corpus-dir 指过去（评测不需要也不应该把稿件搬进公开仓库）。
// 索引是派生物——评测全程内存库，不落盘、不碰书稿的 .novel/index.db。
//
// 退出码语义：缺省 = 纯报告（跑通即 0，哪怕 0% 通过——召回调优不是构建门禁）。
//   --fail-under 0.8 = CI 门禁，passRate < 0.8 才非零。两条模式分开，别耦死。

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
    openIndex, chunkChapter, upsertChunks, searchChunks, CORPUS_PROJECT,
} from '../lib/retrieval.js';
import { gradeCase, validateSuite, scoreSuite } from '../lib/recall-eval.js';

// ── CLI ─────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
    const args = { limit: 8, minHitRatio: 0.25, json: null, corpusDir: null, suite: null, failUnder: null };
    for (let i = 2; i < argv.length; i += 1) {
        const a = argv[i];
        if (a === '--corpus-dir') args.corpusDir = argv[++i];
        else if (a === '--suite') args.suite = argv[++i];
        else if (a === '--limit') args.limit = Number(argv[++i]);
        else if (a === '--min-hit-ratio') args.minHitRatio = Number(argv[++i]);
        else if (a === '--json') args.json = argv[++i];
        else if (a === '--fail-under') args.failUnder = Number(argv[++i]);
        else if (a === '--help' || a === '-h') args.help = true;
        else throw new Error(`未知参数：${a}`);
    }
    if (args.help) return args;
    if (!args.suite) throw new Error('缺 --suite（题集 JSON）');
    if (args.failUnder !== null && (!Number.isFinite(args.failUnder) || args.failUnder < 0 || args.failUnder > 1)) {
        throw new Error('--fail-under 必须在 [0,1]');
    }
    if (!Number.isFinite(args.limit) || args.limit < 1) throw new Error('--limit 必须是正整数');
    if (!Number.isFinite(args.minHitRatio) || args.minHitRatio < 0 || args.minHitRatio > 1) {
        throw new Error('--min-hit-ratio 必须在 [0,1]');
    }
    return args;
}

// ── 语料与索引 ───────────────────────────────────────────────────────────────

/** 文件名解析章号：某书-ch4.md / ch24-draft.txt → 4 / 24；解析不出则跳过。 */
function chapterOf(fileName) {
    const m = basename(fileName).match(/ch(\d+)/i) ?? basename(fileName).match(/第(\d+)章/);
    return m === null ? null : Number(m[1]);
}

function loadCorpus(dir) {
    const chapters = [];
    const notes = [];
    for (const name of readdirSync(dir).sort()) {
        if (!/\.(md|txt)$/i.test(name)) continue;
        const ch = chapterOf(name);
        if (ch === null || !Number.isFinite(ch) || ch < 1) {
            notes.push(`跳过（文件名无章号）：${name}`);
            continue;
        }
        chapters.push({ chapter: ch, file: name, text: readFileSync(join(dir, name), 'utf8') });
    }
    chapters.sort((a, b) => a.chapter - b.chapter);
    return { chapters, notes };
}

/**
 * 建内存索引。@param upto 语料上限（null = 全量）——模拟「写到第 N 章当日」，
 * 只把 chapter <= upto 的章切块入库。每个不同的 upto 建独立库（本地毫秒级，不值复用）。
 */
async function buildMemoryIndex(chapters, upto) {
    const opened = await openIndex(':memory:');
    if (!opened.ok) throw new Error(`内存索引打不开：${opened.reason}`);
    const db = opened.db;
    const used = chapters.filter((c) => upto === null || c.chapter <= upto);
    const chunks = used.flatMap((c) => chunkChapter(c.text, { chapter: c.chapter, corpus: CORPUS_PROJECT }));
    upsertChunks(db, chunks, new Set(used.map((c) => c.chapter)));
    return { db, chunkCount: chunks.length, chapterCount: used.length };
}

/** 检索 + 取块全文（红线①：判分不用 snippet，用 chunks.text）。 */
function recall(db, query, { limit, minHitRatio }) {
    const hits = searchChunks(db, query, { limit, minHitRatio, corpora: [CORPUS_PROJECT] });
    const stmt = db.prepare('SELECT text FROM chunks WHERE ch = ? AND seq = ?');
    return hits.map((h) => ({ ...h, text: stmt.get(h.chapter, h.seq)?.text ?? '' }));
}

// ── 报告 ────────────────────────────────────────────────────────────────────

const pct = (v) => (v === null ? '—' : `${(v * 100).toFixed(1)}%`);

function printReport({ suite, corpusInfo, scored, graded, args }) {
    const lines = [];
    lines.push(`召回评测 · ${suite.book ?? '(未命名)'}`
        + `（语料 ${corpusInfo.chapterCount} 章 / 题集 ${scored.total} 题 / limit ${args.limit} / minHitRatio ${args.minHitRatio}）`);
    lines.push('─'.repeat(56));
    lines.push(`总判：passed ${scored.passed}/${scored.total}（${pct(scored.passRate)}）`
        + ` · 引文命中 ${scored.quoteHits}/${scored.quoteTotal}（${pct(scored.quoteHitRate)}）`);
    lines.push('分桶：');
    for (const [cat, b] of Object.entries(scored.byCategory)) {
        lines.push(`  ${cat.padEnd(11)} ${String(b.passed).padStart(2)}/${String(b.total).padStart(2)}（${pct(b.passRate)}）`
            + ` · 引文 ${pct(b.quoteHitRate)}`);
    }
    if (scored.chapterMisses.length > 0) {
        lines.push(`跨章复现（引文命中但期望章不在召回集合）：${scored.chapterMisses.join('、')}`);
    }
    const failed = graded.filter((g) => !g.grade.pass);
    if (failed.length > 0) {
        lines.push('失败题：');
        for (const { item, grade } of failed) {
            const miss = grade.perQuote.filter((q) => !q.found).map((q) => `「${q.quote}」`).join('');
            const top = item._topHit ? `（top 命中 ch${item._topHit.chapter}#${item._topHit.seq}）` : '';
            lines.push(`  ${item.id} ${item.q}${top}`);
            lines.push(`      未命中引文：${miss || '（全部未找到）'}`
                + ` · 期望章被召回：${grade.chapterHit === false ? '否' : '是'}`
                + ` · bestRank：${grade.bestRank ?? '—'}`);
        }
    }
    return lines.join('\n');
}

// ── 主流程 ──────────────────────────────────────────────────────────────────

async function main() {
    const args = parseArgs(process.argv);
    if (args.help) {
        console.log('用法：node scripts/recall-eval.mjs --suite <题集.json> [--corpus-dir <书稿目录>] [--limit 8] [--min-hit-ratio 0.25] [--json out.json] [--fail-under 0..1]');
        console.log('  缺省语料目录：test/fixtures/recall-eval/corpus/<suite.book>/；--fail-under 缺省 = 纯报告模式（跑通即 0）');
        process.exit(0);
    }

    const suite = JSON.parse(readFileSync(args.suite, 'utf8'));
    // 缺省语料目录：题集所在目录下的 corpus/<book>/（口径稳定，不依赖工作区 tmp/）。
    // 显式 --corpus-dir 优先。
    const { dirname, join } = await import('node:path');
    const defaultCorpusDir = join(dirname(args.suite), 'corpus', suite.book ?? '');
    const corpusDir = args.corpusDir ?? defaultCorpusDir;
    let loaded;
    try {
        loaded = loadCorpus(corpusDir);
    } catch (e) {
        throw new Error(`读不到语料目录「${corpusDir}」：${e.code === 'ENOENT' ? '目录不存在（--corpus-dir 指错了？）' : e.message}`);
    }
    const { chapters, notes } = loaded;
    console.error(`语料目录：${corpusDir}${args.corpusDir ? '' : '（缺省 corpus/<book>，可用 --corpus-dir 覆盖）'}`);
    if (chapters.length === 0) throw new Error(`语料目录没有可解析的章节：${corpusDir}`);

    // 红线②：题集自检先于判分——假题比低分更害人
    const corpusTexts = new Map(chapters.map((c) => [c.chapter, c.text]));
    const check = validateSuite(suite, corpusTexts);
    if (!check.ok) {
        console.error(`题集自检未过（${check.errors.length} 处）：`);
        for (const e of check.errors) console.error(`  - ${e}`);
        process.exit(1);
    }

    const byUpto = new Map();
    for (const c of suite.cases) {
        const k = c.upto ?? null;
        if (!byUpto.has(k)) byUpto.set(k, []);
        byUpto.get(k).push(c);
    }

    const graded = [];
    const corpusInfo = { chapterCount: chapters.length };
    for (const [upto, cases] of byUpto) {
        const { db, chunkCount } = await buildMemoryIndex(chapters, upto);
        try {
            for (const c of cases) {
                const hits = recall(db, c.q, { limit: args.limit, minHitRatio: args.minHitRatio });
                const grade = gradeCase({
                    quotes: c.expectQuotes,
                    expectChapter: c.expectChapter,
                    recalled: hits,
                });
                graded.push({ item: { ...c, _topHit: hits[0] ?? null, _upto: upto, _chunks: chunkCount }, grade });
            }
        } finally {
            db.close();
        }
    }

    const scored = scoreSuite(graded);
    const report = printReport({ suite, corpusInfo, scored, graded, args });
    console.log(report);
    if (notes.length > 0) console.error(`\n语料备注：\n${notes.map((n) => `  - ${n}`).join('\n')}`);

    if (args.json) {
        writeFileSync(args.json, JSON.stringify({
            suite: suite.book, corpusDir, args: {
                limit: args.limit, minHitRatio: args.minHitRatio,
            }, scored,
            cases: graded.map(({ item, grade }) => ({
                id: item.id, q: item.q, upto: item._upto,
                pass: grade.pass, chapterHit: grade.chapterHit, bestRank: grade.bestRank,
                perQuote: grade.perQuote,
            })),
        }, null, 2));
        console.error(`\n报告已落盘：${args.json}`);
    }

    // 缺省纯报告模式：跑通即 0（召回调优不是构建门禁）。--fail-under 才做门禁。
    if (args.failUnder !== null && (scored.passRate ?? 0) < args.failUnder) {
        console.error(`门禁未过：passRate ${pct(scored.passRate)} < fail-under ${args.failUnder}`);
        process.exit(1);
    }
    process.exit(0);
}

main().catch((e) => { console.error(e.stack ?? e.message); process.exit(2); });
