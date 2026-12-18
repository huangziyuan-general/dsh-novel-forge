// lib/gate-pipeline.js — 提交链判定段管道（声明 + 薄执行器 + 顺序断言）。
//
// 为什么单独一层：runChapterGates（lib/chapter-commit.js）的 30+ 条判据此前硬编码在
// 1173 行函数体里，编排顺序只活在注释里（「contentGate 必须在 gmetrics 前」「pacing 在
// 所有硬门禁后」「voice 在 cross-check 后」）。每加一条判据要在函数体里找插入点、靠
// 读注释定位置，重构极易破坏顺序。本文件把判据提出来**声明成有序数组**——
// 执行序 = 数组序，依赖序约束用数组下标的模块加载断言钉死，不再靠注释。
//
// 纪律（与 chapter-commit 既有不变量对齐）：
//   · 本文件**不放判据逻辑**——纯函数判定仍在 lib/*.js（content-gate/pacing/noai...），
//     管道项只做「调纯函数 + 决定 block/warn/debt + 记审计 + 记债」，不抄第二份判定。
//   · 执行器 runGatePipeline 在 chapter-commit.js 的 runChapterGates 里被调用；行为
//     逐字等价于原函数体（同序、同 kind、同 throw 文案、同审计行）——本文件是**重排**，
//     不是改判。
//   · 顺序断言只在模块加载时跑一次（纯校验），不在每次提交跑（零运行期开销）。

/**
 * 管道项形状。
 * @typedef {object} GateStep
 * @property {string} code   判据代码——进 write_chapter/rejected 的 kind 与 recordRejection 的 code（单一事实源）。
 * @property {'block'|'warn'|'debt'} level  执行档位。
 * @property {(ctx: object) => Promise<void>|void} run  执行体。
 * @property {boolean} [optional] true=前置数据缺失时整项跳过（如 outline-overlap 需细纲）。
 */

/**
 * 管道（数组序 = 执行序 = 依赖序）。
 *
 * 前置装配（quoteNorm/阶段门禁/细纲/熔断/io shared 读取）留在 chapter-commit.js 函数体，
 * 不进管道——它们是「装配」不是「判据」。管道只收「判定 + 处置」项。
 *
 * 依赖序约束（用下标断言，不再散在注释）：
 *   · block 项先于 warn 项先于 debt 项（被驳的稿不花算力）；
 *   · content-gate(index 3) < outline-banned(index 4)（否则隐藏人物泄露永远轮不到触发）；
 *   · pacing-brake(index 5) 在所有 block 判定之后、pacing-cool(6) 之前（刹车可阻断，冷却只报）；
 *   · basis-stale(7) < cross-check(8) < voice-style(9)（既有 warnings 顺序一字不动）。
 */
export const GATE_PIPELINE = [
    // ── ④ 机审（blocking）：字数/重复/要素覆盖/非成稿；E15 同回合重发锚定在 run 内 ──
    { code: 'audit', level: 'block', run: null },
    // ── ⑤.2 账本证据 grounding（blocking）：facts_evidence 逐字核正文 ──
    { code: 'ledger-evidence', level: 'block', run: null },
    // ── ⑤ 账本同章改值冲突（blocking）：同 entity+key 同章改值 → 拒 ──
    { code: 'ledger-conflict', level: 'block', run: null },
    // ── ⑤.5 内容门禁（blocking）：死人复活/占位符/隐藏人物泄底/未知补齐... ──
    { code: 'content-gate', level: 'block', run: null },
    // ── canon 锁定（blocking，force 可放行）：facts_updates 改了作者钉死的设定 ──
    // 确定性比对（同 subject+field 新值≠锁定值即冲突），插 content-gate 后——
    // 内容门禁是「正文硬伤」，canon 是「设定主权」，先拦正文再拦设定。
    { code: 'canon-lock', level: 'block', run: null },
    // ── ⑤.6 细纲禁项命中（blocking，force 可放行）：必写场景覆盖率只 warn（scene-gap 项） ──
    { code: 'outline-banned', level: 'block', run: null },
    // ── ⑤.7 反向刹车（blocking，force 可放行）：主线一口气解决 ──
    { code: 'pacing-brake', level: 'block', run: null },
    // ── ② 节奏冷却/档位（report-only）：事件冷却/快慢档配额，只报不拦 ──
    { code: 'pacing-cool', level: 'warn', run: null },
    // ── ④.7 简报陈旧（report-only）：basis 指纹漂移 ──
    { code: 'basis-stale', level: 'warn', run: null },
    // ── ⑥ 跨章 AI 味（report-only）：跨章频次判据，在 basis 之后 ──
    { code: 'cross-check', level: 'warn', run: null },
    // ── ⑤.8/⑤.9/⑤.10 语言基因 + 文风基线 + 碎句（report-only，在 cross 之后，噪音预算 ≤3） ──
    { code: 'voice-style', level: 'warn', run: null },
    // ── ⑤.6 必写场景漏写（warn）：scene-not-covered / outline-overlap（outline-overlap 可选） ──
    { code: 'scene-gap', level: 'warn', run: null, optional: true },
    // ── ⑤.7 漏账嫌疑（debt，report-only）：正文断言新值但无 facts_updates ──
    { code: 'no-ledger', level: 'debt', run: null },
    // ── 弧线停走 + ⑩.5/⑫.5/⑩.6/⑩.7/⑭ 批次债（debt）：promise/ledger-flavor/signature/xray/对白机械/写法规则risk ──
    { code: 'arc-promise', level: 'debt', run: null },
];

/**
 * 装配 run：按 **code** 注入（runs 是 { [code]: fn } 对象）——跨文件用名字对名字，
 * 位置耦合（数组下标对数组下标）没有护栏，挪一项就全体错位且无断言可拦。
 * 管道里每个 step 都必须在 runs 里有函数：缺一个当场 throw（漏装配响亮失败，
 * 不留给运行期 step.run===null 时静默跳过）。
 */
export function setStepRuns(runs) {
    for (const step of GATE_PIPELINE) {
        const fn = runs?.[step.code];
        if (typeof fn !== 'function') {
            throw new Error(`gate-pipeline 装配缺项：step「${step.code}」没有对应的 run 函数`);
        }
        step.run = fn;
    }
}

/**
 * 顺序断言（模块加载即校验，纯校验零运行期开销）。
 * 任一约束被破坏（如新增 block 项插到 warn 后）在 import 时 throw，不静默漂移。
 *
 * ⚠ 后果是**响亮失败而非带病运行**：本文件在 `assertPipelineOrder()` 于模块顶层
 * 即调用，一旦约束被破坏，`lib/index.js` 的 import 链会在**插件激活时** throw——
 * `failOnStartupError:false` 的宿主下表现为插件**静默激活失败**（工具一个都注册不上）。
 * 这是刻意的取舍（改坏顺序宁可整插件起不来，也不让门禁按错误顺序跑）。
 * **改 `GATE_PIPELINE` 顺序前，先本地 `npm test`（含 `test/gate-pipeline.test.mjs`
 * 的顺序/装配断言）确认能过再动**，别把破坏顺序的改动直接提交。
 */
export function assertPipelineOrder() {
    const idx = (code) => GATE_PIPELINE.findIndex((s) => s.code === code);
    // ① 档位单调：block 项的最大下标 < 任一 warn 项；warn 项最大下标 < 任一 debt 项。
    const lastBlock = Math.max(...GATE_PIPELINE.map((s, i) => (s.level === 'block' ? i : -1)));
    const firstWarn = Math.min(...GATE_PIPELINE.map((s, i) => (s.level === 'warn' ? i : Infinity)));
    const lastWarn = Math.max(...GATE_PIPELINE.map((s, i) => (s.level === 'warn' ? i : -1)));
    const firstDebt = Math.min(...GATE_PIPELINE.map((s, i) => (s.level === 'debt' ? i : Infinity)));
    if (lastBlock >= firstWarn) throw new Error(`gate-pipeline 顺序违规：block 项下标 ${lastBlock} 不早于首个 warn 项 ${firstWarn}`);
    if (lastWarn >= firstDebt) throw new Error(`gate-pipeline 顺序违规：warn 项下标 ${lastWarn} 不早于首个 debt 项 ${firstDebt}`);
    // ② content-gate 在 canon-lock 前，canon-lock 在 outline-banned 前
    //（正文硬伤先拦；设定主权（canon 锁定）次之；细纲禁项再次）
    if (idx('content-gate') >= idx('canon-lock')) throw new Error('gate-pipeline 顺序违规：content-gate 必须在 canon-lock 前');
    if (idx('canon-lock') >= idx('outline-banned')) throw new Error('gate-pipeline 顺序违规：canon-lock 必须在 outline-banned 前');
    // ③ pacing-brake 在 outline-banned 后、pacing-cool 前
    if (idx('outline-banned') >= idx('pacing-brake')) throw new Error('gate-pipeline 顺序违规：outline-banned 必须在 pacing-brake 前');
    if (idx('pacing-brake') >= idx('pacing-cool')) throw new Error('gate-pipeline 顺序违规：pacing-brake 必须在 pacing-cool 前');
    // ④ basis-stale < cross-check < voice-style（既有 warnings 顺序）
    if (idx('basis-stale') >= idx('cross-check')) throw new Error('gate-pipeline 顺序违规：basis-stale 必须在 cross-check 前');
    if (idx('cross-check') >= idx('voice-style')) throw new Error('gate-pipeline 顺序违规：cross-check 必须在 voice-style 前');
}

// 加载即校验：约束被破坏时 import 本文件就 throw（同 batch-draft REPAIRABLE_REJECT_PREFIXES 对账先例）。
assertPipelineOrder();

/** 全部 block 项的 code 集合（供测试与 batch-draft 对账）。 */
export const BLOCK_CODES = GATE_PIPELINE.filter((s) => s.level === 'block').map((s) => s.code);
/** 全部 code（kind 枚举的单一事实源）。 */
export const GATE_CODES = GATE_PIPELINE.map((s) => s.code);
