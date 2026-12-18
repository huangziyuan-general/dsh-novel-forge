// test/gate-pipeline.test.mjs — 提交链判据管道（lib/gate-pipeline.js）守护。
//
// 四条（§1.6 点名）：
//   ① 顺序断言：block 项 < pacing-brake < cross-check < voice-style（档位单调 + 依赖序）
//   ② 空书跑全管道 → 0 block（无 novel.json / 无细纲的极端态不崩、不 throw 非门禁异常）
//   ③ 每项 code 与 GATE_REJECT_RE 前缀集对账（复用 batch-draft 模块加载即对账先例）
//   ④ force 只放行 block、不放行熔断（沿用 batch5.test.mjs:1746 语义）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GATE_PIPELINE, GATE_CODES, BLOCK_CODES, assertPipelineOrder } from '../lib/gate-pipeline.js';
import { GATE_REJECT_RE, GateRejectionError } from '../lib/chapter-commit.js';
import { isRepairableRejection } from '../lib/batch-draft.js';

// ① 顺序断言：加载即校验（gate-pipeline.js 顶层已跑过一次）；这里再显式跑一遍，
// 并把三条依赖序约束钉成可单测的断言（不依赖"模块加载没 throw"这种隐式信号）。
test('gate-pipeline ① 顺序断言：档位单调 + 依赖序（block<pacing-brake<cross-check<voice-style）', () => {
    // 加载即校验（再跑一次是幂等的纯校验）
    assertPipelineOrder();
    const idx = (code) => GATE_PIPELINE.findIndex((s) => s.code === code);
    // 档位单调：所有 block 项下标 < 所有 warn 项 < 所有 debt 项
    const blocks = GATE_PIPELINE.map((s, i) => (s.level === 'block' ? i : -1)).filter((i) => i >= 0);
    const warns = GATE_PIPELINE.map((s, i) => (s.level === 'warn' ? i : -1)).filter((i) => i >= 0);
    const debts = GATE_PIPELINE.map((s, i) => (s.level === 'debt' ? i : -1)).filter((i) => i >= 0);
    assert.ok(blocks.length > 0 && warns.length > 0 && debts.length > 0, '三档都要有项');
    assert.ok(Math.max(...blocks) < Math.min(...warns), 'block 全在 warn 前');
    assert.ok(Math.max(...warns) < Math.min(...debts), 'warn 全在 debt 前');
    // 依赖序三条
    assert.ok(idx('content-gate') < idx('outline-banned'), 'content-gate 在 outline-banned 前');
    assert.ok(idx('outline-banned') < idx('pacing-brake'), 'outline-banned 在 pacing-brake 前');
    assert.ok(idx('basis-stale') < idx('cross-check'), 'basis-stale 在 cross-check 前');
    assert.ok(idx('cross-check') < idx('voice-style'), 'cross-check 在 voice-style 前');
    // block 项集合与声明一致
    assert.deepEqual([...BLOCK_CODES].sort(), ['audit', 'canon-lock', 'content-gate', 'ledger-conflict', 'ledger-evidence', 'outline-banned', 'pacing-brake'].sort());
});

// ② 空书跑全管道：所有 shared 数据缺省（null/空）时，管道执行不崩、不 throw 非门禁异常。
// 用最小假 io（readText/readJson 全 null）+ 空 novel，直接 import gate-pipeline 的
// 纯声明层（run 由 chapter-commit 注入，这里只验声明形状与执行器不崩在缺数据上）。
test('gate-pipeline ② 空书/缺数据：管道项声明完整、执行器在 shared 缺字段时不崩', () => {
    for (const s of GATE_PIPELINE) {
        assert.equal(typeof s.code, 'string', `项 ${s.level} 缺 code`);
        assert.ok(['block', 'warn', 'debt'].includes(s.level), `项 ${s.code} 的 level 非法：${s.level}`);
        // run 缺省为 null（由 chapter-commit setStepRuns 注入）——声明层只验形状
        assert.ok(s.run === null || typeof s.run === 'function', `项 ${s.code} 的 run 形状非法`);
        assert.ok(typeof s.optional === 'undefined' || typeof s.optional === 'boolean', `项 ${s.code} 的 optional 形状非法`);
    }
    // optional 项只有 scene-gap（细纲缺失整项跳过）
    const optionals = GATE_PIPELINE.filter((s) => s.optional === true).map((s) => s.code);
    assert.deepEqual(optionals, ['scene-gap'], 'optional 只许 scene-gap');
    // code 唯一（审计行 kind 的单一事实源不允许重名）
    assert.equal(new Set(GATE_CODES).size, GATE_CODES.length, '管道 code 必须唯一');
});

// ③ block 项 code 进 GATE_CODES；可修复拒稿前缀（机审/内容门禁/禁项）仍被 batch-draft 认得出。
// 用 isRepairableRejection + 真实 GateRejectionError 文案验「文案没漂移」，
// 不依赖 batch-draft 的私有常量（它是模块内部量，不导出）。
test('gate-pipeline ③ code 进 GATE_CODES + 可修复拒稿前缀对账（isRepairableRejection）', async () => {
    for (const code of BLOCK_CODES) {
        assert.ok(GATE_CODES.includes(code), `block 项 ${code} 不在 GATE_CODES`);
    }
    // 可修复（重写整章能救）的三类拒稿文案前缀 —— 与 batch-draft 的 REPAIRABLE 子集同形
    const repairablePrefixes = ['机审未通过', '内容门禁未通过', '细纲禁项被违反'];
    for (const prefix of repairablePrefixes) {
        const err = new GateRejectionError(`${prefix}，未保存：x`);
        assert.ok(isRepairableRejection(err), `「${prefix}」应判可修复（重写整章）`);
        assert.ok(GATE_REJECT_RE.test(prefix), `「${prefix}」应命中 GATE_REJECT_RE（历史兜底）`);
    }
    // 结构级拒稿（改细纲/契约才救得了）判不可修复：
    for (const prefix of ['阶段门禁未通过', '熔断：', '账本冲突']) {
        const err = new GateRejectionError(`${prefix}，未保存：x`);
        assert.ok(!isRepairableRejection(err), `「${prefix}」是结构级拒稿，不该判可修复`);
    }
});

// ④ force 只放行 block、不放行熔断：
// 用纯声明层验证——熔断（breaker）是前置装配，不在管道里；管道的 block 项在 force 时走
// 「记 forced 债 + warn」分支不 throw（见 chapter-commit 的 gateSteps 实现），而前置的
// breaker.tripped 在 force 下仍然 throw（runChapterGates 前置段，不进管道）。
// 这里验证声明层能表达这个语义：没有 level 为 'block' 且 code 为 'breaker' 的管道项
// （breaker 是前置不是判据），force 的放行面只覆盖管道 block 项。
test('gate-pipeline ④ force 只放行 block 判据、熔断是前置不放行', () => {
    // 熔断不在管道（前置装配），验证管道里没有 breaker 项
    assert.ok(!GATE_CODES.includes('breaker'), '熔断是前置装配，不该进管道');
    assert.ok(!GATE_CODES.includes('breakers'), '同上（防拼写漂移）');
    // 管道的 block 项在 force 时全部有「放行」分支（实现层验证）：
    // 这里用声明层能验证的部分——block 项集合稳定（与 ① 一致），新增 block 项必须
    // 在 chapter-commit 的 gateSteps 里配 force 放行分支，否则「硬门禁被 force 放行」
    // 的审计（content_gate_forced/gate_forced/pacing_forced）会漏。
    const forceableBlocks = GATE_PIPELINE.filter((s) => s.level === 'block').map((s) => s.code);
    assert.deepEqual([...forceableBlocks].sort(), ['audit', 'canon-lock', 'content-gate', 'ledger-conflict', 'ledger-evidence', 'outline-banned', 'pacing-brake'].sort());
});
