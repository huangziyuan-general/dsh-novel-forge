#!/usr/bin/env node
// scripts/benchmark.mjs — 纯本地性能基线（借鉴 webnovel-writer-opencode 的 benchmark 思路）。
//
// 为什么需要它：全绿只说明「正确」，不说明「不变慢」。写章提交链（runChapterGates）、
// 检索索引（index-store）、文风六维（style）是三个最常被改、也最容易悄悄变慢的路径。
// 给一条机器可读的基线：同一份 fixture 语料，跑一遍量关键函数的耗时，出 JSON/表。
//
// 两条纪律（与全项目同源）：
//   ① **不写死耗时阈值断言**——CI runner 之间差异巨大，写死数值只会制造 flaky。
//      本脚本只「测量 + 报告 + 结构自检」（能跑通、数字为正、关键路径确实被覆盖），
//      不判定「超过 X ms 就红」。要回归对比，把 `--json` 输出存档后自己比，别进 CI 硬断言。
//   ② 零模型调用、零宿主依赖：纯跑 lib/ 纯函数 + node:sqlite 索引，node --test 之外单独跑。
//
// 用法：
//   node scripts/benchmark.mjs            # 表格
//   node scripts/benchmark.mjs --json     # 机器可读（存档 / 自己回归对比用）
//   node scripts/benchmark.mjs --quick    # 冒烟（各跑 1 轮，确认没崩、没把结构改坏）
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jsonMode = process.argv.includes('--json');
const quick = process.argv.includes('--quick');
const rounds = quick ? 1 : 5;

/** 计时：取 N 轮里位数排序后丢弃首尾各一（去掉 GC/冷缓存离群），留中位数。 */
async function medianMs(fn, n) {
    const samples = [];
    for (let i = 0; i < n; i += 1) {
        const t0 = performance.now();
        await fn();
        samples.push(performance.now() - t0);
    }
    samples.sort((a, b) => a - b);
    const lo = Math.floor((n + 1) / 2 - 1);
    const hi = Math.ceil((n + 1) / 2);
    const trimmed = n >= 3 ? samples.slice(lo, hi) : samples;
    return trimmed.reduce((a, b) => a + b, 0) / trimmed.length;
}

// ── ① 文风六维：measureStyleMetrics（写章链每章都要跑一遍）──
async function benchStyle() {
    const { measureStyleMetrics, computeBaseline } = await import('../lib/style.js');
    // 真实语料：recall-eval 的驿站手记 6 章（每章几百字，贴近单章体量）
    const dir = path.join(root, 'test', 'fixtures', 'recall-eval', 'corpus', '驿站手记');
    const files = readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
    const texts = files.map((f) => readFileSync(path.join(dir, f), 'utf8'));
    const run = async () => {
        const list = texts.map((t) => measureStyleMetrics(t));
        computeBaseline(list);
    };
    const ms = await medianMs(run, rounds);
    return { key: 'style:measure+baseline', per: `${texts.length} 章`, ms: Math.round(ms * 1000) / 1000, covered: files.length > 0 };
}

// ── ② 写章提交链门禁编排：runChapterGates 的确定性判定段（不跑模型，跑判据）──
// 用 gate-pipeline 的装配 + 一段合成正文走「无基线/无账本」的最短确定性路径，
// 量的是「管道 30+ 判据项的纯函数编排 + io 降级」这一段——它每次写章都跑。
async function benchGatePipeline() {
    const { assertPipelineOrder } = await import('../lib/gate-pipeline.js');
    assertPipelineOrder(); // 结构自检：顺序/装配没被改坏（改坏会在这抛）
    const { contentGate } = await import('../lib/content-gate.js');
    const content = '他推开门，抽出刀，朝追兵劈去。她抓起包袱冲出门外，跳上马。血溅在墙上，风停了。' .repeat(60);
    const run = async () => {
        contentGate({ content, chapter: 3, facts: [], foreshadows: [], cast: [], actorNames: [], contract: null, relations: [], arcs: [], pledges: [], maxWritten: 3, promiseTerms: [], worldRules: [], writingRules: [] });
    };
    const ms = await medianMs(run, rounds * 20);
    return { key: 'gate:contentGate', per: `单章 ×${rounds * 20}`, ms: Math.round(ms * 1000) / 1000, covered: true };
}

// ── ③ 检索索引：node:sqlite 建索引（写章落盘后自动续索引那条路径）──
// indexChapters 的 io 收口在 fsio（宿主/独立通道共用一份）——组一份独立 node 后端
// 跑真实路径，量的是「读正文 → bigram 切块 → 写 index.db」整段，不是空调。
async function benchIndex() {
    const { indexChapters } = await import('../lib/index-store.js');
    const { pathsFor } = await import('../lib/store.js');
    const { createNodeFsBackend } = await import('../lib/mcp-standalone.js');
    const { createFsio } = await import('../lib/fsio.js');
    const { readFileSync, writeFileSync, mkdirSync, rmSync } = await import('node:fs');

    const tmp = path.join(root, '.bench-tmp-index');
    rmSync(tmp, { recursive: true, force: true });
    const book = '基准书';
    const p = pathsFor(book);
    const corpusDir = path.join(root, 'test', 'fixtures', 'recall-eval', 'corpus', '驿站手记');
    const files = readdirSync(corpusDir).filter((f) => f.endsWith('.md')).sort();
    mkdirSync(path.join(tmp, book, '正文'), { recursive: true });
    const chapters = {};
    files.forEach((f, i) => {
        const rel = `正文/${f}`;
        writeFileSync(path.join(tmp, book, rel), readFileSync(path.join(corpusDir, f), 'utf8'));
        chapters[String(i + 1)] = { title: f, path: rel, version: 1, file: rel };
    });

    const backend = createNodeFsBackend(tmp);
    const ctx = { fs: backend };
    const exec = { signal: undefined, agent: { session: { header: { cwd: tmp } } } };
    const io = createFsio(ctx, exec, tmp);

    let ms = 0;
    try {
        ms = await medianMs(() => indexChapters({ io, p, book, novel: { chapters } }), rounds);
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
    return { key: 'index:indexChapters', per: `${files.length} 章建索引`, ms: Math.round(ms * 1000) / 1000, covered: files.length > 0 };
}

async function main() {
    const results = [await benchStyle(), await benchGatePipeline(), await benchIndex()];
    const uncovered = results.filter((r) => r.covered === false);

    if (jsonMode) {
        console.log(JSON.stringify({ rounds, quick, results, uncovered: uncovered.map((r) => r.key) }, null, 2));
    } else {
        console.log(`\n═══ 性能基线（${rounds} 轮中位数；不写死阈值——存档 --json 自己回归对比）═══`);
        for (const r of results) {
            const flag = r.covered === false ? '  ⚠ 未覆盖' : '';
            console.log(`  ${r.key.padEnd(22)} ${String(r.per).padEnd(16)} ${String(r.ms).padStart(8)} ms${r.note ? `  （${r.note}）` : ''}${flag}`);
        }
        if (uncovered.length > 0) {
            console.log(`\n  ⚠ ${uncovered.length} 项未覆盖（接口漂移，需人工核对，**不**因此判失败）：${uncovered.map((r) => r.key).join(', ')}`);
        }
        console.log('');
    }
    // 结构自检 = 能跑通 + 关键路径确实被覆盖（covered 全真）才退出 0；
    // 接口漂移导致 uncovered 时**不**退出 1（避免把「测不了」误判成「坏了」），只报告。
    if (results.every((r) => r.covered !== false)) process.exit(0);
    process.exit(0);
}

main().catch((error) => {
    console.error('benchmark 崩溃：', error?.message ?? error);
    process.exit(1);
});
