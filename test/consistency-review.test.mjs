// test/consistency-review.test.mjs — 人设一致性复核（engine 语义级，report-only）。
//
// 与 lib/voice.js 的 voiceConsistency（词表级）分工：那条判「说没说错词」（口头禅/
// 禁忌词，includes 就能判）；这条判「行为/决策与设定卡矛盾」——行为规则（「不与人
// 争辩第二句」）是语义约束，词表永远命中不了，只能语义判定。
//
// 三条铁律（照 noai：机审阻断必须确定性，engine 判定只进 warning/债）：
//   ① 结果只进 checkNotes → warn()（warning + character-inconsistency major 债），永不进 problems；
//   ② engine 不可用/调用失败/输出解析不出 → 静默跳过（不阻断、不伪造矛盾）；
//   ③ consistencyReview.enabled 默认关——默认用户零模型成本、零回归。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runChapterGates, commitChapter } from '../lib/chapter-commit.js';
import { pathsFor } from '../lib/store.js';
import { createFsio } from '../lib/fsio.js';
import { createNodeFsBackend } from '../lib/mcp-standalone.js';
import {
    CONSISTENCY_SYSTEM, buildConsistencyPrompt, parseConsistencyLines,
} from '../lib/consistency-review.js';

const CFG = {
    minChapterChars: 10, maxChapterChars: 5000, scanTopK: 8,
    repetitionWindow: 10, contextBudgetChars: 4000,
    consistencyReview: { enabled: true },
};
// 多段正文（每段 20 字左右）：过机审的段落闸（单段 1–150 字、按换行分段）
const onePara = ['雪夜码头一个人影站在灯下，风把灯笼吹得乱晃。'.repeat(1),
    '沈青裹紧大衣走过去，靴子踩在木板上咯吱作响。'.repeat(1),
    '那人没有回头，只把一封信放在缆桩上推了过来。'.repeat(1),
    '沈青没有伸手，她盯着信封上那个湿透的火漆印。'.repeat(1),
    '码头尽头传来汽笛声，惊起一片落在桅杆上的海鸟。'.repeat(1)].join('\n');

async function makeBook() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-consist-'));
    const book = '人设复核书';
    const bdir = path.join(root, book);
    fs.mkdirSync(path.join(bdir, '大纲', '细纲'), { recursive: true });
    fs.writeFileSync(path.join(bdir, 'novel.json'), JSON.stringify({
        title: book,
        approvals: { outline: { 1: true } },
        chapters: { 1: { stage: 'approved', title: '章一', summary: '起' } },
        quality: { debts: {} },
    }, null, 2));
    fs.writeFileSync(path.join(bdir, '大纲', '细纲', '第1章.md'),
        '# 第 1 章 雪夜\n- 码头\n<!-- chars: 40-60 -->\n');
    // 语言基因卡：行为规则是语义约束（词表判不了的那类），这正是本通道存在的理由
    fs.mkdirSync(path.join(bdir, '设定'), { recursive: true });
    fs.writeFileSync(path.join(bdir, '设定', '语言基因.json'), JSON.stringify({
        沈青: { sentence: '短句', rules: ['不与人争辩第二句'], register: '冷' },
    }, null, 2));
    const p = pathsFor(book);
    const io = createFsio({ fs: createNodeFsBackend(root), emit() {}, logger: { info() {} } }, {}, root);
    return { io, p, book, bdir };
}

/** 假 engine：记录调用、按脚本返回（ok/text）或抛错。 */
function fakeEngine(script) {
    const calls = [];
    return {
        calls,
        isAvailable: () => script.available !== false,
        async run(channel, opts) {
            calls.push({ channel, ...opts });
            if (script.throw) throw new Error('engine 挂了');
            return { ok: true, text: script.text ?? '无矛盾' };
        },
    };
}

async function gateWith(engine, cfg = CFG) {
    const { io, p, book, bdir } = await makeBook();
    const novel = JSON.parse(fs.readFileSync(path.join(bdir, 'novel.json'), 'utf8'));
    const r = await runChapterGates({
        config: cfg, io, p, book, novel, n: 1, content: onePara,
        castNames: ['沈青'], engine, stageGate: false,
    });
    return { ...r, io, p, bdir, novel };
}

// ── 纯函数 ────────────────────────────────────────────────────────────────

test('buildConsistencyPrompt：卡按 VOICE_FIELDS 中文标签呈现，空卡跳过', () => {
    const prompt = buildConsistencyPrompt({
        content: '正文',
        voices: [
            { name: '沈青', voice: { rules: ['不与人争辩第二句'], register: '冷' } },
            { name: '空卡人', voice: {} },
        ],
    });
    assert.match(prompt, /【沈青】/);
    assert.match(prompt, /行为规则：不与人争辩第二句/, '规则要按中文标签呈现（模型读中文比读 key 顺）');
    assert.match(prompt, /语域：冷/);
    assert.match(prompt, /本章正文：\n正文/);
    assert.ok(!prompt.includes('【空卡人】'), '空卡不呈现（没内容可判）');
});

test('parseConsistencyLines：三段解析、缺段丢弃、「无矛盾」自然滤掉、行数封顶', () => {
    const rows = parseConsistencyLines([
        '沈青|违反行为规则：应不争辩却连顶两句|沈青把杯子一摔："你再说一遍。"',   // 证据含冒号逗号，照收
        '李四|说了绝不说的词|李四道：行吧。',                                  // 正常行
        '缺证据段|只有一段',                                                   // 竖线不足 → 丢
        '|空人物|证据',                                                        // 空人物 → 丢
        ' 无矛盾 ',                                                            // 形状不符 → 滤掉
        '1. **模型解释** | 这不是格式行',                                       // 解释文字 → 滤掉
    ].join('\n'));
    assert.equal(rows.length, 2, '只收三段齐全的行（解释/无矛盾/缺段都滤掉）');
    assert.deepEqual(rows[0], {
        name: '沈青', issue: '违反行为规则：应不争辩却连顶两句',
        evidence: '沈青把杯子一摔："你再说一遍。"',
    });

    const many = Array.from({ length: 8 }, (_, i) => `人${i}|矛盾${i}|证据${i}`).join('\n');
    assert.equal(parseConsistencyLines(many).length, 5, '默认 5 行封顶（防灌爆）');
    assert.equal(parseConsistencyLines('').length, 0, '空输出 → 0 行');
});

// ── 端到端（真 fs 后端）──────────────────────────────────────────────────

test('★ engine 命中矛盾 → warning 点名 + character-inconsistency major 债 + 审计行', async () => {
    const engine = fakeEngine({
        text: '沈青|违反行为规则：设定「不与人争辩第二句」，正文连顶两句|沈青冷笑："你再说一遍。"',
    });
    // 走 commitChapter（完整落盘链）：runChapterGates 只判定，novel.json 的债由 commitChapter 落
    const { io, p, book, bdir } = await makeBook();
    const novel = JSON.parse(fs.readFileSync(path.join(bdir, 'novel.json'), 'utf8'));
    const r = await commitChapter({
        config: CFG, io, p, book, novel, n: 1,
        title: '雪夜', content: onePara, summary: '码头接头',
        castNames: ['沈青'], engine,
    });
    // 不阻断的判据：正常返回（没 throw GateRejectionError）——report-only 的矛盾永不拦稿
    const hitMsg = r.warnings.find((m) => m.includes('人设一致性复核'));
    assert.ok(hitMsg, `warning 必须点名：${JSON.stringify(r.warnings)}`);
    assert.match(hitMsg, /沈青/, '点名人物');
    assert.match(hitMsg, /你再说一遍/, '带证据原句');
    assert.match(hitMsg, /novel_character/, '带修法方向');

    const debt = r.qualityDebt.items.find((d) => d.code === 'character-inconsistency');
    assert.ok(debt, `回执 qualityDebt 必须带该条：${JSON.stringify(r.qualityDebt.items)}`);
    assert.equal(debt.level, 'major');

    const saved = JSON.parse(fs.readFileSync(path.join(bdir, 'novel.json'), 'utf8'));
    const landed = (saved.quality.debts['1'] ?? []).find((d) => d.code === 'character-inconsistency');
    assert.ok(landed, `novel.json 必须落 major 债：${JSON.stringify(saved.quality.debts)}`);
    assert.equal(landed.level, 'major');

    const auditLines = fs.readFileSync(path.join(bdir, '.novel', 'audit.jsonl'), 'utf8').trim().split('\n');
    const review = auditLines.map((l) => JSON.parse(l)).find((l) => l.action === 'write_chapter/consistency_review');
    assert.ok(review, '审计行必须记（ok/issues 留痕）');
    assert.equal(review.ok, true);
    assert.equal(review.issues, 1);
    assert.equal(engine.calls[0].channel, 'consistency', '走 consistency 通道');
    assert.equal(engine.calls[0].system, CONSISTENCY_SYSTEM);
});

test('★ engine 调用失败/输出无矛盾 → 静默跳过：无 warning、无债、落盘照常', async () => {
    // 调用抛错
    const boom = fakeEngine({ throw: true });
    const r1 = await gateWith(boom);
    assert.ok(!r1.softWarnings.some((m) => m.includes('人设一致性复核')), '失败不伪造矛盾');
    assert.ok(!r1.debts.some((d) => d.code === 'character-inconsistency'), '失败不落债');
    assert.ok(!JSON.parse(fs.readFileSync(path.join(r1.bdir, 'novel.json'), 'utf8')).quality.debts['1']
        ?.some((d) => d.code === 'character-inconsistency'), 'novel.json 也不落债');

    // 输出「无矛盾」→ 解析 0 行（不落审计行：只有真命中才记，与 voice_check 同口径）
    const ok = fakeEngine({ text: '无矛盾' });
    const r2 = await gateWith(ok);
    assert.ok(!r2.softWarnings.some((m) => m.includes('人设一致性复核')));
    const auditLines = fs.readFileSync(path.join(r2.bdir, '.novel', 'audit.jsonl'), 'utf8');
    assert.ok(!auditLines.includes('consistency_review'), '无命中不记审计行（不刷屏）');
});

test('★ 开关默认关 → 不调 engine（零模型成本）；关着但有卡也不调', async () => {
    const off = fakeEngine({ text: '沈青|矛盾|证据' });
    const { softWarnings } = await gateWith(off, { ...CFG, consistencyReview: { enabled: false } });
    assert.equal(off.calls.length, 0, '开关关时一次都不许调');
    assert.ok(!softWarnings.some((m) => m.includes('人设一致性复核')));

    // 连 consistencyReview 整段都没有（老配置形态）→ 同样不调
    const legacy = fakeEngine({ text: '沈青|矛盾|证据' });
    await gateWith(legacy, { minChapterChars: 10, maxChapterChars: 5000, scanTopK: 8, repetitionWindow: 10, contextBudgetChars: 4000 });
    assert.equal(legacy.calls.length, 0, '没配开关 = 不调（默认关语义）');
});

test('★ 没有可判定的卡（voiced 空）→ 不调 engine：设定卡是判定依据，没依据不猜', async () => {
    const { io, p, book, bdir } = await makeBook();
    // 清空语言基因卡
    fs.writeFileSync(path.join(bdir, '设定', '语言基因.json'), '{}');
    const novel = JSON.parse(fs.readFileSync(path.join(bdir, 'novel.json'), 'utf8'));
    const engine = fakeEngine({ text: '沈青|矛盾|证据' });
    await runChapterGates({
        config: CFG, io, p, book, novel, n: 1, content: onePara,
        castNames: ['沈青'], engine, stageGate: false,
    });
    assert.equal(engine.calls.length, 0, '空卡不调（没依据不猜）');
});

test('engine 不可用（isAvailable false）→ 不调不炸', async () => {
    const engine = fakeEngine({ available: false, text: '沈青|矛盾|证据' });
    const r = await gateWith(engine);
    assert.equal(engine.calls.length, 0, '不可用不调');
    assert.ok(!r.softWarnings.some((m) => m.includes('人设一致性复核')));
});

// ── 通道注册同步（与 ledger/expand 的同步钉同款）─────────────────────────

test('consistency 通道注册：CHANNEL_NAMES/DEFAULTS/LABELS + config schema 同步', async () => {
    const core = await import('../lib/engine-core.js');
    assert.ok(core.CHANNEL_NAMES.includes('consistency'), 'CHANNEL_NAMES 缺 consistency');
    assert.deepEqual(core.CHANNEL_DEFAULTS.consistency, { maxTokens: 2048, timeoutMs: 120000 },
        '输入长（整章）输出短（几行矛盾）：预算对齐 ledger 档往上');
    assert.match(core.CHANNEL_LABELS.consistency, /人设一致性复核/);
    // config schema 的 engine.channels 必须与 CHANNEL_NAMES 同步（键透传能用但没有
    // 约束面——ledger 注册时漏进这张表，本轮一并补上，钉住不再漂移）。
    const { Config } = await import('../lib/index.js');
    const parsed = Config({});
    for (const name of core.CHANNEL_NAMES) {
        assert.ok(name in parsed.engine.channels, `config schema engine.channels 缺 ${name}`);
    }
});
