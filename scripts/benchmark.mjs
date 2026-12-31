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
//   node scripts/benchmark.mjs --longform [--chapters 300]  # 长篇规模：合成 N 章书量简报/建索引
//   node scripts/benchmark.mjs --longform --max-ms 5000     # 任一项超上限退出 1（CI 自选阈值）
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jsonMode = process.argv.includes('--json');
const quick = process.argv.includes('--quick');
const longform = process.argv.includes('--longform');
const argValue = (name) => {
    const i = process.argv.indexOf(name);
    if (i < 0) return null;
    const raw = process.argv[i + 1];
    if (raw === undefined || raw === '' || !Number.isFinite(Number(raw))) return null;
    return Number(raw);
};
const longformChapters = Math.max(10, Math.min(2000, argValue('--chapters') ?? 300));
const maxMs = argValue('--max-ms');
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

// ── ④ 长篇规模（--longform）：合成 N 章书，量写前简报与全量建索引 ──
// 此前基准语料只有 6 章，300–1000 章的简报/索引耗时从没被量过（LIMITATIONS
// 自认 10 万块级未测）。合成文本确定性生成（无随机种子漂移），每章约 2200 字、
// 带摘要/承诺条款（触发 xray 段密度体检那条逐章读正文的路径）。
async function benchLongform() {
    const { buildBriefing } = await import('../lib/briefing.js');
    const { indexChapters } = await import('../lib/index-store.js');
    const { pathsFor } = await import('../lib/store.js');
    const { createNodeFsBackend } = await import('../lib/mcp-standalone.js');
    const { createFsio } = await import('../lib/fsio.js');
    const { writeFileSync, mkdirSync, rmSync } = await import('node:fs');

    const N = longformChapters;
    const tmp = path.join(root, '.bench-tmp-longform');
    rmSync(tmp, { recursive: true, force: true });
    const book = '长篇基准书';
    const p = pathsFor(book);
    const scenes = ['码头', '义庄', '山门', '坊市', '渡口', '祠堂', '驿站', '城楼'];
    const chapterText = (n) => {
        const paras = [];
        for (let i = 0; i < 22; i += 1) {
            paras.push(`第${n}章第${i + 1}段：沈诀在${scenes[(n + i) % scenes.length]}停下脚步，听见远处传来第${(n * 7 + i) % 50 + 1}声更鼓。她把寒铁刀换到左手，想起师傅说过的话——境界再高，也高不过人心这一关。雾气漫过石阶，她数着自己的呼吸，一步一步往前走。`);
        }
        return paras.join('\n\n');
    };
    mkdirSync(path.join(tmp, book, '正文'), { recursive: true });
    mkdirSync(path.join(tmp, book, '大纲', '细纲'), { recursive: true });
    mkdirSync(path.join(tmp, book, '账本'), { recursive: true });
    const chapters = {};
    for (let n = 1; n <= N; n += 1) {
        const rel = `正文/第${n}章.md`;
        writeFileSync(path.join(tmp, book, rel), chapterText(n));
        chapters[String(n)] = {
            title: `第${n}章`, path: rel, latest: 1, version: 1, file: rel,
            summary: `沈诀在${scenes[n % scenes.length]}推进线索，境界稳步提升。`,
            chars: 2200,
        };
    }
    writeFileSync(path.join(tmp, book, '大纲', '细纲', `第${N + 1}章.md`),
        `# 第${N + 1}章\n\n## 本章必写场景\n- 码头对峙：沈诀与来客僵持，寒铁刀出鞘\n- 义庄夜话：师傅交代旧事\n`);
    writeFileSync(path.join(tmp, book, '承诺书.md'),
        '# 承诺书\n\n## 可核验条款\n师徒互动|师傅,徒弟|1\n境界成长|境界|1\n');
    const facts = [];
    for (let n = 10; n <= N; n += 10) {
        facts.push({ entity: '沈诀', key: '境界', value: `第${n / 10}层`, chapter: n, status: 'confirmed' });
    }
    writeFileSync(path.join(tmp, book, '账本', '事实.json'), JSON.stringify(facts));
    const novel = {
        title: book, logline: '师徒同行', cast: ['沈诀'], chapters,
        approvals: { outline: { [N + 1]: true } },
    };
    writeFileSync(path.join(tmp, book, 'novel.json'), JSON.stringify(novel));

    const backend = createNodeFsBackend(tmp);
    const io = createFsio({ fs: backend }, { signal: undefined, agent: { session: { header: { cwd: tmp } } } }, tmp);
    const config = { minChapterChars: 1800, maxChapterChars: 5000, contextBudgetChars: 6000, scanTopK: 8, repetitionWindow: 10 };
    const results = [];
    try {
        let briefChars = 0;
        const briefMs = await medianMs(async () => {
            const brief = await buildBriefing({ config, io, book, novel, n: N + 1, p });
            briefChars = brief.totalChars;
        }, quick ? 1 : 3);
        results.push({
            key: 'longform:briefing', per: `${N} 章书第${N + 1}章简报`,
            ms: Math.round(briefMs * 1000) / 1000, covered: briefChars > 0,
            note: `简报 ${briefChars} 字`,
        });
        const indexMs = await medianMs(() => indexChapters({ io, p, book, novel }), 1);
        results.push({
            key: 'longform:index', per: `${N} 章建索引`,
            ms: Math.round(indexMs * 1000) / 1000, covered: true,
        });
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
    return results;
}

async function main() {
    const results = longform
        ? await benchLongform()
        : [await benchStyle(), await benchGatePipeline(), await benchIndex()];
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
    // --max-ms 是调用方自选阈值（CI 想卡回归时显式给），超限退出 1 并点名。
    if (maxMs !== null && Number.isFinite(maxMs)) {
        const over = results.filter((r) => r.ms > maxMs);
        if (over.length > 0) {
            console.error(`benchmark 超上限 ${maxMs}ms：${over.map((r) => `${r.key}=${r.ms}ms`).join(', ')}`);
            process.exit(1);
        }
    }
    process.exit(0);
}

main().catch((error) => {
    console.error('benchmark 崩溃：', error?.message ?? error);
    process.exit(1);
});
