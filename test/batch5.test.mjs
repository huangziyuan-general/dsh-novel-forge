// test/batch5.test.mjs — 第五批（D1 旁路引擎 / D2 并发起草 / G1 检索）的纯逻辑与集成测试。
//
// 这一批碰的是模型调用与并发，所以测试的重点不是「功能通不通」，而是**边界行为对不对**：
//   引擎：截断不许重试、鉴权失败不许重试、限流要退避重试、用户取消立刻停、无宿主要降级；
//   批量：并发生成但串行提交、失败不整批回滚、没有场景契约就不许提速；
//   检索：中文二元切分、指纹增量、标签增强、命中比例闸门。
//
// 全程不打真网络：llm 服务是假的，io 是内存盘。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    createEngine, classifyFinish, retryDelayMs, buildUserMessage, describeEngineError,
    StreamCollector, deadline, CHANNEL_DEFAULTS, DEFAULT_RETRIES, MAX_TIMER_DELAY_MS,
} from '../lib/engine.js';
import {
    buildPolishPrompt, buildProofreadPrompt, extractChapterText, parseTags,
    GUARD_PROFILES, POLISH_SYSTEM, PROOFREAD_SYSTEM, runRevisionTask, runAnnotateTask, polishIssues,
} from '../lib/engine-tasks.js';
import {
    bigrams, ftsQuery, chunkChapter, hashChunk, makeSnippet, hitRatio,
    normalizeForIndex, parseChapterSpec, INDEX_RELATIVE,
} from '../lib/retrieval.js';
import {
    planDraftBatch, deriveTitleSummary, mapWithConcurrency, buildDraftPrompt,
    runDraftBatch, MAX_CONCURRENCY, draftSystem, buildContinuationPrompt, findContinuationRepeat,
    isRepairableRejection, buildRepairPrompt,
} from '../lib/batch-draft.js';
import { GateRejectionError } from '../lib/chapter-commit.js';
import { createRecoveryRecorder } from '../lib/recovery.js';
import { pathsFor } from '../lib/store.js';
import { updateJson, isVersionConflict } from '../lib/fsio.js';

// ── 测试脚手架：假 llm 服务 + 内存 io ────────────────────────────────────────

/** 假 llm：按 chunk 脚本产出流；记录调用次数与最后一次 options。 */
function fakeLlm(chunks, { fail = null } = {}) {
    const state = { count: 0, last: null };
    return {
        get count() { return state.count; },
        get last() { return state.last; },
        stream(options) {
            state.count += 1;
            state.last = options;
            return (async function* () {
                if (fail !== null) throw fail;
                for (const c of chunks) yield c;
            })();
        },
    };
}

const textChunks = (text, finish = { kind: 'stop' }) => [
    { type: 'block-start', index: 0, blockType: 'text' },
    ...(text === '' ? [] : [{ type: 'text-delta', index: 0, text }]),
    { type: 'finish', reason: finish },
];

const ctxWith = (llm, route = { provider: 'test-provider', model: 'test-model' }) => ({ llm, agentDefaultModel: route });
const noSleep = () => Promise.resolve();

/** 内存盘 io：够 chapter-commit / briefing / proposals 用。 */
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
        // ↓ 与 lib/fsio.js 的两个适配器同名同义：版本来自读的那一刻，写时不符即冲突。
        //   替身必须镜像真机，否则 updateJson 的重放路径压根测不到。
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
                const error = new Error(`FS_STALE_VERSION: ${p}（期望 ${version}，实际 ${files.has(p) ? String(files.get(p)).length : '不存在'}）`);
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

/** 三段互不重复的第三人称正文（机审的跨章重复检测是真的会比对的）。 */
const CHAPTER_TEXTS = {
    1: '雪落了一夜。测试角色把刀横在膝上，听着码头方向的橹声。那盏风灯在雾里晃，晃到第三次的时候，她站了起来。她认得那个节奏——三长两短，是义庄的暗号。\n\n她推开门，风把檐下的灯笼吹得直转。台阶上摆着一只湿透的布鞋，鞋尖朝着屋里，像是有人站在门外，把鞋脱了才进来。\n\n她没有捡那只鞋。她只是把刀换到了左手。',
    2: '来客把斗笠摘下来，放在门槛上，露出半张被火燎过的脸。测试角色没有让开，手还搭在刀柄上。两人就那么僵着，谁也没先开口。\n\n远处传来更夫的梆子声，敲了四下。她数错了，却没人纠正她。斗笠上的雪化成水，一滴一滴落在门槛里侧，积成一小片深色。\n\n她终于侧过身，让出了半扇门。来客却没有动。',
    3: '供桌底下压着一张湿透的纸，墨迹晕开，只剩半个「寒」字。她把纸凑近烛火，纸角立刻卷了起来，焦味钻进鼻子。\n\n（待补：这一段还没想好怎么写。）\n\n她把纸按回供桌底下，站起来的时候，膝盖上的旧伤又开始响。',
};

// ── D1：引擎纯函数 ─────────────────────────────────────────────────────────

test('engine: classifyFinish 按 finish.kind 分流——截断/工具调用/取消一律不重试', () => {
    assert.equal(classifyFinish({ kind: 'stop' }).ok, true);

    const truncated = classifyFinish({ kind: 'max-tokens' });
    assert.equal(truncated.code, 'TRUNCATED');
    assert.equal(truncated.retryable, false, '输出被截断时重试同样截断——必须交给调用方拆批');

    assert.equal(classifyFinish({ kind: 'aborted' }).code, 'ABORTED');
    assert.equal(classifyFinish({ kind: 'tool-calls' }).code, 'TOOL_CALLS');
    assert.equal(classifyFinish({ kind: 'tool-calls' }).retryable, false);

    // error 的可重试性由 failure.code 决定，不是一律重试
    assert.equal(classifyFinish({ kind: 'error', failure: { code: 'RATE_LIMIT' } }).retryable, true);
    assert.equal(classifyFinish({ kind: 'error', failure: { code: 'AUTH' } }).retryable, false);
    assert.equal(classifyFinish({ kind: 'error', failure: { code: 'AUTH' } }).message, '模型服务返回错误');
    assert.equal(classifyFinish({ kind: 'error', failure: { message: '明细', code: 'AUTH' } }).message, '明细');
    assert.equal(classifyFinish({ kind: '什么鬼' }).code, 'UNKNOWN_FINISH');
});

test('engine: retryDelayMs 指数退避、带抖动、封顶', () => {
    assert.equal(retryDelayMs(1, { rand: () => 0 }), 200, 'base 400 的一半是下界');
    assert.equal(retryDelayMs(1, { rand: () => 1 }), 400);
    assert.equal(retryDelayMs(2, { rand: () => 1 }), 800);
    assert.ok(retryDelayMs(20, { rand: () => 1 }) <= 6000, '必须封顶，否则重试间隔会失控');
    assert.ok(retryDelayMs(1, { rand: () => 0.5 }) > retryDelayMs(1, { rand: () => 0 }));
});

test('engine: buildUserMessage 带插件归因（消息级 source，DSH v4 产出方 kind）', () => {
    const m = buildUserMessage('正文', 'my-plugin');
    assert.equal(m.role, 'user');
    assert.equal(m.content[0].type, 'text');
    assert.equal(m.content[0].text, '正文');
    // 会话格式 v4：kind 必须是产出方自有 kind（plugin:<名>），plugin 字段随迁移丢弃；
    // 旧 wrapper { kind: 'plugin', plugin } 会被宿主持久化层硬拒。
    assert.deepEqual(m.source, { kind: 'plugin:my-plugin' });
    assert.equal('plugin' in m.source, false, 'v4 不再携带 plugin 字段');
    assert.equal(typeof m.id, 'string');
    assert.notEqual(buildUserMessage('a').id, buildUserMessage('b').id, 'id 必须唯一，否则宿主会判重复消息');
});

test('engine: StreamCollector 只拼正文块，推理块与工具调用分开计数', () => {
    const c = new StreamCollector();
    c.push({ type: 'block-start', index: 0, blockType: 'text' });
    c.push({ type: 'text-delta', index: 0, text: '正文' });
    c.push({ type: 'reasoning-delta', index: 1, text: '内心戏' });
    c.push({ type: 'text-delta', index: 2, text: '后续' });
    c.push({ type: 'tool-call-delta', index: 3, id: 'x', argumentsDelta: '{}' });
    c.push({ type: 'usage', usage: { inputTokens: 1, outputTokens: 2 } });
    c.push({ type: 'finish', reason: { kind: 'stop' } });
    assert.equal(c.text, '正文后续');
    assert.equal(c.reasoning, '内心戏');
    assert.equal(c.toolCallCount, 1);
    assert.equal(c.usage.outputTokens, 2);
    assert.equal(c.finish.kind, 'stop');

    // 流没给 finish 时按 stop 兜底（对齐宿主 BlockAssembler）
    assert.equal(new StreamCollector().finish.kind, 'stop');
    // 脏 chunk 不许把收集器打崩
    const dirty = new StreamCollector();
    dirty.push(null); dirty.push(42); dirty.push({ type: '未知' });
    assert.equal(dirty.text, '');
});

test('engine: deadline 超时以 code 中断，可释放；超上限直接拒绝', async () => {
    const d = deadline(undefined, 10, 'MY_TIMEOUT');
    assert.equal(d.signal.aborted, false);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(d.signal.aborted, true);
    assert.equal(d.signal.reason.code, 'MY_TIMEOUT', '要能分清「用户取消」与「超时」');
    d.dispose();
    assert.throws(() => deadline(undefined, MAX_TIMER_DELAY_MS + 1, 'X'), /不能超过/);
    const off = deadline(undefined, 0, 'X');
    assert.equal(off.signal.aborted, false);
});

test('engine: describeEngineError 给人话（面板要能直接展示）', () => {
    assert.equal(describeEngineError({ code: 'AUTH', message: 'x' }).message, '凭证无效');
    assert.match(describeEngineError({ code: 'AUTH', message: 'x' }).advice, /key|登录/);
    const unknown = describeEngineError({ code: 'WEIRD', message: '原始信息' });
    assert.equal(unknown.code, 'WEIRD');
    assert.equal(unknown.message, '原始信息');
});

// ── D1：引擎行为（假 llm）──────────────────────────────────────────────────

test('engine: 默认继承会话路由，通道可覆写；带 sessionId 的归因默认关闭', async () => {
    const llm = fakeLlm(textChunks('结果'));
    const engine = createEngine({
        ctx: ctxWith(llm),
        config: { engine: { channels: { polish: { provider: 'cheap', model: 'cheap-model', maxTokens: 100 } } } },
        sleep: noSleep,
    });
    assert.equal(engine.isAvailable(), true);

    assert.deepEqual(engine.routeFor('polish'), { provider: 'cheap', model: 'cheap-model', source: 'channel' });
    assert.deepEqual(engine.routeFor('draft'), { provider: 'test-provider', model: 'test-model', source: 'default' });
    assert.equal(engine.budgetFor('polish').maxTokens, 100);
    assert.equal(engine.budgetFor('polish').timeoutMs, CHANNEL_DEFAULTS.polish.timeoutMs);
    assert.equal(engine.budgetFor('draft').retries, DEFAULT_RETRIES);

    await engine.run('draft', { system: 's', prompt: 'p' });
    assert.equal(llm.last.provider, 'test-provider');
    assert.equal(llm.last.sessionId, undefined, '默认不带 sessionId——正是为了不污染会话历史');

    const attributed = createEngine({ ctx: ctxWith(llm), config: { engine: { attachSession: true } }, sleep: noSleep });
    await attributed.run('draft', { prompt: 'p', sessionId: 'sess-1' });
    assert.equal(llm.last.sessionId, 'sess-1');
});

test('engine: DSH 0.4 的 agentDefaultModel 是 Service（只有 currentSelection），routeFor 能取到路由并透传 reasoningEffort', async () => {
    const llm = fakeLlm(textChunks('润色结果'));
    let calls = 0;
    const service = {
        currentSelection() {
            calls += 1;
            return { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high' };
        },
        // 真实 DSH 0.4 Service 没有 .provider/.model 属性（旧实现据此恒落空 → NO_ROUTE）
    };
    const ctx = { llm, get(name) { return name === 'agentDefaultModel' ? service : undefined; } };
    const engine = createEngine({ ctx, config: {}, sleep: noSleep });
    assert.deepEqual(engine.routeFor('polish'), { provider: 'deepseek', model: 'deepseek-chat', source: 'default', reasoningEffort: 'high' });
    assert.equal(calls, 1);
    const r = await engine.run('polish', { prompt: 'p' });
    assert.equal(r.ok, true);
    assert.equal(llm.last.provider, 'deepseek');
    assert.equal(llm.last.model, 'deepseek-chat');
    assert.equal(llm.last.reasoningEffort, 'high');
});

test('engine: 当前会话已选模型优先于默认路由（agent.model.current()）；未选时回落 currentSelection；通道覆写最高优先', async () => {
    const llm = fakeLlm(textChunks('结果'));
    const defaultService = { currentSelection: () => ({ provider: 'default-p', model: 'default-m' }) };
    const sessionAgent = { model: { current: () => ({ provider: 'sess-p', model: 'sess-m' }) } };
    const agents = { get: (id) => (id === 'sess-1' ? sessionAgent : undefined) };
    const ctx = {
        llm, agents,
        get(name) {
            if (name === 'agents') return agents;
            if (name === 'agentDefaultModel') return defaultService;
            return undefined;
        },
    };
    const engine = createEngine({ ctx, config: {}, sleep: noSleep });
    assert.deepEqual(engine.routeFor('polish', { sessionId: 'sess-1' }), { provider: 'sess-p', model: 'sess-m', source: 'session' });
    assert.deepEqual(engine.routeFor('polish', { sessionId: 'other', sessionIds: ['sess-1'] }), { provider: 'sess-p', model: 'sess-m', source: 'session' });
    assert.deepEqual(engine.routeFor('polish', { sessionId: 'none' }), { provider: 'default-p', model: 'default-m', source: 'default' });
    const r = await engine.run('polish', { prompt: 'p', sessionId: 'sess-1' });
    assert.equal(r.ok, true);
    assert.equal(r.route.source, 'session');
    assert.equal(llm.last.model, 'sess-m');
    const override = createEngine({ ctx, config: { engine: { channels: { polish: { provider: 'ch', model: 'ch-m' } } } }, sleep: noSleep });
    assert.deepEqual(override.routeFor('polish', { sessionId: 'sess-1' }), { provider: 'ch', model: 'ch-m', source: 'channel' });
});

test('engine: cordis 未 inject 的属性访问抛错时，readService 必须落到 ctx.get（desktop profile 实证场景）', async () => {
    // cordis 真机语义：服务已注册但未列入本 fiber 的 inject 时，ctx[prop] 访问**抛错**
    // （"cannot get property X without inject"），ctx.get(prop) 才是正确解析路径。
    // 旧 readService 单 try 包双路——第一路抛错短路，get 永不执行 → desktop profile
    // 上引擎恒 503（issue #10）。本用例用 Proxy 精确复刻该语义。
    const llm = fakeLlm(textChunks('结果'));
    const throwingCtx = new Proxy({}, {
        get(target, prop) {
            if (prop === 'llm') throw new Error('cannot get property "llm" without inject');
            if (prop === 'get') return (name) => (name === 'llm' ? llm : undefined);
            if (prop === 'agentDefaultModel') return { provider: 'test-provider', model: 'test-model' };
            return target[prop];
        },
    });
    const engine = createEngine({ ctx: throwingCtx, config: {}, sleep: noSleep });
    assert.equal(engine.isAvailable(), true, 'llm 在 ctx.get 上可达，引擎应视为可用');
    const r = await engine.run('polish', { prompt: 'p' });
    assert.equal(r.ok, true, '读取应成功（旧实现此处 ENGINE_UNAVAILABLE）');
    assert.match(r.text, /结果/);
});

test('engine: subagents 服务特征按 0.2.x 校准（startActivation 在场即视为服务存在）', () => {
    // 0.2.x SubagentService 公开面没有 start（engine-diag 方法表实证）——旧特征恒 false。
    const legacy = createEngine({ ctx: { subagents: { start: () => {} } }, config: {} });
    assert.equal(legacy.isAvailable(), true, '旧宿主 start 特征保留');
    const modern = createEngine({ ctx: { subagents: { startActivation: () => {} } }, config: {} });
    assert.equal(modern.isAvailable(), true, '0.2.x startActivation 特征命中');
});

test('engine: startActivation-only 的 subagents + llm 缺席 → run 返回可读错误（不 TypeError）', async () => {
    const engine = createEngine({
        ctx: { subagents: { startActivation: () => {} } },
        config: {}, sleep: noSleep,
    });
    const r = await engine.run('polish', {});
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'ENGINE_UNAVAILABLE');
    assert.match(r.error.message, /startActivation/, '文案应点名 0.2.x 服务面而非谎报「两个都不可用」');
});

test('engine: 无宿主 llm / 无路由 / 预先取消 各自返回可读错误，不抛', async () => {
    const noHost = createEngine({ ctx: {}, config: {} });
    const r1 = await noHost.run('polish', {});
    assert.equal(r1.ok, false);
    assert.equal(r1.error.code, 'ENGINE_UNAVAILABLE');
    assert.equal(noHost.isAvailable(), false);
    assert.match(noHost.unavailableReason(), /模型服务/);

    const noRoute = createEngine({ ctx: { llm: fakeLlm([]) }, config: {}, sleep: noSleep });
    assert.equal((await noRoute.run('polish', {})).error.code, 'NO_ROUTE');

    const ac = new AbortController();
    ac.abort();
    const llm = fakeLlm(textChunks('x'));
    const engine = createEngine({ ctx: ctxWith(llm), config: {}, sleep: noSleep });
    const r2 = await engine.run('polish', { signal: ac.signal });
    assert.equal(r2.error.code, 'ABORTED');
    assert.equal(llm.count, 0, '已经取消就别再发请求');

    const unknown = await engine.run('不存在的通道', {});
    assert.equal(unknown.error.code, 'UNKNOWN_CHANNEL');
});

test('engine: cordis 风格 ctx——未注册服务的属性访问会抛，装配与调用都不得炸（0.13.1 真机事故回归）', async () => {
    // 真机 cordis 的 ctx 是 proxy：访问未注册（未进 fiber store）的属性**直接 throw**。
    // boot 时宿主服务大多还没注册 → 装配期探测 isAvailable() 曾把整个 boot 炸掉
    // （"cannot get property 'llm' without inject"）。修法：readService 全程捕获。
    const throwingCtx = new Proxy({}, {
        get(_t, prop) {
            if (prop === 'logger') return { info() {}, warn() {} }; // logger 由宿主 mixin，已注册
            throw new Error(`cannot get property "${String(prop)}" without inject`);
        },
    });
    const engine = createEngine({ ctx: throwingCtx, config: {}, sleep: noSleep });
    assert.equal(engine.isAvailable(), false, '装配期 llm 未注册 → 不可用，但不抛');
    assert.match(engine.unavailableReason(), /模型服务/);
    const r = await engine.run('polish', { prompt: 'p' });
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'ENGINE_UNAVAILABLE', '拿不到服务给可读错误，不是异常');
});

test('engine: 重试策略——限流退避重试、鉴权不重试、空输出算失败', async () => {
    const rate = fakeLlm([], { fail: Object.assign(new Error('429'), { code: 'RATE_LIMIT' }) });
    const e1 = createEngine({ ctx: ctxWith(rate), config: { engine: { retries: 2 } }, sleep: noSleep });
    const r1 = await e1.run('polish', {});
    assert.equal(r1.ok, false);
    assert.equal(r1.error.code, 'RATE_LIMIT');
    assert.equal(rate.count, 3, '1 次首发 + 2 次重试');

    const auth = fakeLlm([], { fail: Object.assign(new Error('bad key'), { code: 'AUTH' }) });
    const e2 = createEngine({ ctx: ctxWith(auth), config: {}, sleep: noSleep });
    assert.equal((await e2.run('polish', {})).error.code, 'AUTH');
    assert.equal(auth.count, 1, '鉴权失败重试无意义');

    const empty = fakeLlm(textChunks(''));
    const e3 = createEngine({ ctx: ctxWith(empty), config: { engine: { retries: 1 } }, sleep: noSleep });
    assert.equal((await e3.run('polish', {})).error.code, 'EMPTY_RESPONSE');
    assert.equal(empty.count, 2);

    const cut = fakeLlm(textChunks('半截', { kind: 'max-tokens' }));
    const e4 = createEngine({ ctx: ctxWith(cut), config: {}, sleep: noSleep });
    const r4 = await e4.run('polish', {});
    assert.equal(r4.error.code, 'TRUNCATED');
    assert.equal(r4.partialText, '半截', '截断正文必须交回调用方做恢复候选');
    assert.equal(cut.count, 1, '截断重试也会截断——一次就够，交回调用方拆批');
});

test('engine: 超时真的中断（不理会 signal 的适配器也拖不住我们）', async () => {
    const stubborn = {
        stream: () => (async function* () {
            await new Promise((r) => setTimeout(r, 400));
            yield { type: 'finish', reason: { kind: 'stop' } };
        })(),
    };
    const engine = createEngine({ ctx: ctxWith(stubborn), config: { engine: { retries: 0 } }, sleep: noSleep });
    const t0 = Date.now();
    const r = await engine.run('polish', { timeoutMs: 40 });
    const spent = Date.now() - t0;
    assert.equal(r.error.code, 'ENGINE_TIMEOUT');
    assert.ok(spent < 250, `应当在超时后立刻返回，实际花了 ${spent}ms`);
});

// ── D1：内部工序（润色/校对/打标）────────────────────────────────────────

test('engine-tasks: extractChapterText 只做保守清理（围栏 + 短前言）', () => {
    assert.equal(extractChapterText('```markdown\n第一段。\n第二段。\n```'), '第一段。\n第二段。');
    assert.equal(extractChapterText('以下是润色后的正文：\n\n第一段。'), '第一段。');
    assert.equal(extractChapterText('第一段。\n\n第二段。'), '第一段。\n\n第二段。');
    assert.equal(extractChapterText(''), '');
    // 多围栏时取最长的那块（模型偶尔会先给一小段示例）
    assert.equal(extractChapterText('```\n短\n```\n```\n长得多的正文内容在这里\n```'), '长得多的正文内容在这里');
});

test('engine-tasks: extractChapterText 健全性闸——无围栏的原始模型输出（英文推理链+正文）绝不当正文入库（真机 2026-09-21 P1 实锤）', () => {
    const original = '雨是酉时下起来的。先细，后密。沈十六挑着油担走西三街。'.repeat(60); // ~2000 中文字
    // 真机事故形状：英文推理开头 + 中文正文混在 59KB 原始输出里，无围栏
    const blob = 'Let me analyze this task carefully. I am asked to rewrite Chapter 1 of a Chinese novel. '
        + 'The task is a revision/editing task with a specific list of issues to address.\n\n'
        + (original + '\n\n').repeat(8); // 8 倍长度、中文占比被英文稀释
    assert.equal(extractChapterText(blob, original), '', '长度超 3 倍 + 中文占比 <50% 必须判抽取失败，返回空串走 EMPTY_AFTER_EXTRACT');
    // 单独命中任一条也拦
    const mostlyEnglish = 'x'.repeat(6000) + '一点中文。';
    assert.equal(extractChapterText(mostlyEnglish, original), '', '中文占比过低的原始输出不得入库');
    // 合法形态不受影响：无围栏的纯中文整章输出（≤3 倍长度）照旧放行
    const plain = '这是没有围栏的纯中文润色结果，模型直接给了正文。' + original;
    assert.equal(extractChapterText(plain, original), plain, '合法无围栏输出必须原样放行（fallback 是给干净输出用的）');
});

test('engine-tasks: parseTags 清洗编号与标点、去重、限量', () => {
    assert.deepEqual(parseTags('飞刀 雪夜 码头'), ['飞刀', '雪夜', '码头']);
    assert.deepEqual(parseTags('1. 飞刀，2. 雪夜、3. 码头'), ['飞刀', '雪夜', '码头']);
    assert.deepEqual(parseTags('飞刀 飞刀 雪夜'), ['飞刀', '雪夜']);
    assert.equal(parseTags('飞刀 雪夜 码头 义庄 白事 灯笼 供桌').length, 5, '最多 5 个');
    assert.deepEqual(parseTags('一 俩'), [], '单字标签没有检索价值');
});

test('engine-tasks: 提示词带病灶与禁项；校对档守卫比润色档严', () => {
    const p = buildPolishPrompt({
        chapter: 7, title: '雪夜',
        content: '原文。',
        issues: [{ paragraph: 2, chars: 260, aiScore: 55, issues: ['段落过长（260 字）'] }],
        forbidden: ['香炉', '陆寒'],
        guidance: '只收紧第二场，别动结尾。',
    });
    assert.match(p, /第 7 章/);
    assert.match(p, /¶2/);
    assert.match(p, /段落过长/);
    assert.match(p, /本章禁项/);
    assert.match(p, /香炉/);
    assert.match(p, /原文。/);
    assert.match(p, /只收紧第二场/);

    const q = buildProofreadPrompt({ chapter: 1, title: 'T', content: '正文' });
    assert.match(q, /正文/);
    assert.doesNotMatch(q, /病灶/);

    assert.ok(GUARD_PROFILES.proofread.growthLimit < GUARD_PROFILES.polish.growthLimit, '校对不该让篇幅涨');
    assert.ok(GUARD_PROFILES.proofread.minSim > GUARD_PROFILES.polish.minSim, '校对的「同源」要求更严');
    assert.match(POLISH_SYSTEM, /标题原样保留/);
    assert.match(PROOFREAD_SYSTEM, /不许改动句式/);
});

test('engine-tasks: 审稿项 ID 稳定；上下文超限只裁可选项且保留原稿/禁项/指导', async () => {
    const original = '第一章 雪夜\n\n她坐在灯下，把刀横在膝上，听着外面的橹声一遍遍地响。';
    const issues = polishIssues(`${original}\n\n${'他看见雨。'.repeat(80)}\n\n${'她听见风。'.repeat(80)}`, { top: 3 });
    assert.ok(issues.length >= 2, '测试需要至少两条可选病灶');
    assert.deepEqual(issues.map((x) => x.id), polishIssues(`${original}\n\n${'他看见雨。'.repeat(80)}\n\n${'她听见风。'.repeat(80)}`, { top: 3 }).map((x) => x.id));
    const prompts = [];
    const engine = { run: async (_channel, request) => {
        prompts.push(request.prompt);
        if (prompts.length === 1) return { ok: false, attempts: 1, route: null, error: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'too large' } };
        return { ok: true, attempts: 1, route: null, text: original, usage: null };
    } };
    const book = '修订降载书';
    const io = memIo({ [`${book}/novel.json`]: JSON.stringify({ title: book, chapters: { 1: { title: '雪夜', latest: 1, files: [{ version: 1, file: `${book}/正文/1.md` }] } }, proposals: [] }) });
    const result = await runRevisionTask(engine, io, book, {
        mode: 'polish', chapter: 1, title: '雪夜', content: original, issues,
        forbidden: ['禁词'], guidance: '保留章末停顿',
    });
    assert.equal(result.ok, true);
    assert.equal(prompts.length, 2);
    assert.ok(prompts[1].length < prompts[0].length);
    for (const required of [original, '禁词', '保留章末停顿']) assert.ok(prompts[1].includes(required), `第二次提示词必须保留：${required}`);
    assert.match(result.warnings.join('\n'), /仅重建一次/);
});

test('engine-tasks: 润色端到端落提案；改标题被保守守卫拦下（不落提案）', async () => {
    const original = '第一章 雪夜\n\n她坐在灯下，把刀横在膝上，听着外面的橹声一遍遍地响，像是有人在水里走路。';
    const book = '引擎测试书';
    const io = memIo({
        [`${book}/novel.json`]: JSON.stringify({ title: book, chapters: { 1: { title: '雪夜', version: 1, path: `${book}/正文/第1章-雪夜-v1.md`, latest: 1, files: [{ file: `${book}/正文/第1章-雪夜-v1.md`, version: 1 }] } }, proposals: [] }),
        [`${book}/正文/第1章-雪夜-v1.md`]: original,
    });

    // ① 正常润色 → 出提案
    const engine = createEngine({
        ctx: ctxWith(fakeLlm(textChunks('第一章 雪夜\n\n她坐在灯下，把刀横在膝上，听外面橹声一遍遍地响，像有人在水中走路。'))),
        config: {}, sleep: noSleep,
    });
    const ok = await runRevisionTask(engine, io, book, { mode: 'polish', chapter: 1, title: '雪夜', content: original });
    assert.equal(ok.ok, true);
    assert.match(ok.proposalId, /^P1-/);
    assert.equal(ok.mode, 'polish');
    assert.ok(io.files.has(`${book}/.novel/proposals/${ok.proposalId}.json`), '提案必须落盘');
    const novel = JSON.parse(io.files.get(`${book}/novel.json`));
    assert.equal(novel.proposals.length, 1);
    assert.equal(novel.proposals[0].status, 'pending');
    assert.equal(io.files.get(`${book}/正文/第1章-雪夜-v1.md`), original, '引擎永远不许改正文');

    // ② 模型把标题改了 → 守卫拦下，不落提案
    const bad = createEngine({
        ctx: ctxWith(fakeLlm(textChunks('第一章 雪夜（润色版）\n\n她坐在灯下，把刀横在膝上。'))),
        config: {}, sleep: noSleep,
    });
    const blocked = await runRevisionTask(bad, io, book, { mode: 'proofread', chapter: 1, title: '雪夜', content: original });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.error.code, 'GUARD_BLOCKED');
    assert.ok(blocked.blocked.some((b) => b.code === 'heading-changed'));
    assert.equal(JSON.parse(io.files.get(`${book}/novel.json`)).proposals.length, 1, '被拦下就不该多出提案');

    // ③ 引擎失败 → 人话错误，不抛
    const down = createEngine({ ctx: {}, config: {} });
    const failed = await runRevisionTask(down, io, book, { mode: 'polish', chapter: 1, title: '雪夜', content: original });
    assert.equal(failed.ok, false);
    assert.equal(failed.error.code, 'ENGINE_UNAVAILABLE');
});

test('engine-tasks: 打标产出标签；模型不给标签时报错而不是塞空标签', async () => {
    const engine = createEngine({ ctx: ctxWith(fakeLlm(textChunks('码头 斗笠 雪夜 送别'))), config: {}, sleep: noSleep });
    const ok = await runAnnotateTask(engine, '他戴着斗笠站在码头。');
    assert.equal(ok.ok, true);
    assert.ok(ok.tags.includes('斗笠'));

    const silent = createEngine({ ctx: ctxWith(fakeLlm(textChunks('   '))), config: {}, sleep: noSleep });
    const r = await runAnnotateTask(silent, '正文');
    assert.equal(r.ok, false);
});

// ── G1：检索纯函数 ─────────────────────────────────────────────────────────

test('retrieval: bigrams 中文二元切分；ftsQuery 保留字符过滤防注入语法', () => {
    assert.deepEqual(bigrams('斗笠人'), ['斗笠', '笠人']);
    assert.deepEqual(bigrams('a b'), ['ab'], '空白不参与切分');
    assert.deepEqual(bigrams('刀'), []);
    assert.equal(ftsQuery('斗笠'), '"斗笠"');
    // 空白不参与切分：'斗笠 码头' 的片段是 斗笠/笠码/码头（索引侧同样处理，因此查询侧一致）
    assert.equal(ftsQuery('斗笠 码头'), '"斗笠" OR "笠码" OR "码头"');
    assert.equal(ftsQuery('刀'), '"刀"', '单字查询退化为整词');
    assert.equal(ftsQuery(''), '');
    // 审查 L2：防注入从「引号转义」收紧为「保留字符不进 gram」——旧实现把 `"` 转义成
    // `""` 后语法不炸，但引号本身成了检索字（查「斗笠"人」会去找字面含引号的文本）。
    // 现在 gram 内根本不含保留字符，`"..."` 包裹内没有可逃逸的引号，注入面同样关死。
    const nasty = ftsQuery('a"b');
    assert.equal(nasty, '"ab"', '引号被剔除后照常连字成 gram');
    assert.ok(!nasty.includes('""'), '不再依赖引号转义');
    assert.ok(!ftsQuery('斗笠"人').split(' OR ').some((p) => p.slice(1, -1).includes('"')), '每个 gram 的引号内都是纯文本');
    assert.equal(normalizeForIndex('  多   空格  '), '多 空格');
});

test('retrieval: chunkChapter 按段聚块、序号递增、指纹只吃内容与语料', () => {
    const body = ['第一段内容。'.repeat(10), '第二段内容。'.repeat(10), '第三段内容。'.repeat(3)].join('\n\n');
    const chunks = chunkChapter(body, { chapter: 5, target: 60 });
    assert.ok(chunks.length >= 2, '超过目标字数要切块');
    assert.deepEqual(chunks.map((c) => c.seq), chunks.map((_, i) => i));
    assert.ok(chunks.every((c) => c.chapter === 5));
    assert.ok(chunks.every((c) => c.text.length > 0), '不该产出空块');
    assert.equal(chunkChapter('', { chapter: 1 }).length, 0);

    const plain = chunkChapter('同一段正文。', { chapter: 1 })[0];
    const tagged = chunkChapter('同一段正文。', { chapter: 1, tags: '飞刀 雪夜' })[0];
    // ★ 标签**不进**指纹（v1.3.0 改）。标签是派生属性（模型对「这段文字写什么」的
    // 描述），不是这段文字的一部分。标签进了指纹，打标这个动作就会改掉块的指纹
    // → 下次建索引整章判为「更新」→ 被章级继承的那份标签重写 → 给第 2 段打的标签
    // 盖到第 1、3、4 段身上（已复现的张冠李戴）。
    assert.equal(plain.hash, tagged.hash, '标签变了指纹不该变——标签是派生属性，不是内容的一部分');
    assert.match(plain.hash, /^[0-9a-f]{16}$/);
    // 指纹 = hash(正文\0语料)。**语料必须进指纹**：同一段文字换个语料种类
    // 若指纹不变，增量索引会因「没变」跳过它，库里就留着旧的语料标记——隔离闸门漏了。
    assert.equal(plain.hash, hashChunk(`${plain.text}\u0000project`), '指纹 = hash(正文\\0语料)');
    const other = chunkChapter('同一段正文。', { chapter: 1, corpus: 'reference' })[0];
    assert.notEqual(plain.hash, other.hash, '语料变了指纹要变');
});

test('retrieval: makeSnippet 定位命中；hitRatio 反映片段命中比例；parseChapterSpec 解析范围', () => {
    const text = '他戴着斗笠站在码头等人，雪落在斗笠上。';
    assert.match(makeSnippet(text, '斗笠', { width: 10 }), /斗笠/);
    assert.equal(makeSnippet(text, '不存在', { width: 6 }), text.slice(0, 6), '没命中就退回开头片段');
    assert.equal(hitRatio('他戴着斗笠站在码头', '斗笠'), 1);
    assert.equal(hitRatio('完全无关的内容', '斗笠'), 0);
    assert.ok(hitRatio('戴斗笠的人', '戴斗笠的人') === 1);

    assert.deepEqual(parseChapterSpec('1-3', [1, 2, 3, 4]), [1, 2, 3]);
    assert.deepEqual(parseChapterSpec('3,5,7', [1, 2, 3, 4, 5, 6, 7]), [3, 5, 7]);
    assert.deepEqual(parseChapterSpec('3-', [1, 2, 3, 4, 5]), [3, 4, 5], '开口区间到最后一章');
    assert.deepEqual(parseChapterSpec('6-9', [1, 2, 3]), [], '不存在的章要滤掉');
    assert.equal(parseChapterSpec('', [1]), null, 'null = 全部');
    assert.equal(INDEX_RELATIVE, '.novel/index.db', '索引跟书走，删书即删索引');
});

// ── D2：批量起草 ───────────────────────────────────────────────────────────

test('batch-draft: draftSystem 字数与段落规格由 config 现算（不再写死 2000–4000/3000）', () => {
    // 写死的数字一旦与配置漂移，批量路径就成了唯一说错话的地方——真机病根之一
    const a = draftSystem({ minChapterChars: 2000, maxChapterChars: 4000 });
    assert.ok(a.includes('2000–4000 字、目标 3000 字左右'), '下限/上限/目标都要现算出来');
    assert.ok(a.includes('不要一句一段'), '要带段落规格（模型对「3000 字」无感，对「单段 70–150 字」才有操作性）');
    assert.ok(a.includes('具体物件起头') && a.includes('他看见'), '批量路径没有 preset，句首/感知动词链必须写进 draftSystem');
    assert.ok(a.includes('单段写足 70–150 字'), '单段规格由下限换算（2000/30 → 70）');

    const b = draftSystem({ minChapterChars: 1500, maxChapterChars: 3000 });
    assert.ok(b.includes('1500–3000 字、目标 2300 字左右'), '换配置后数字必须跟着变');
    assert.ok(!b.includes('3000 字左右'), '不得残留上一套配置的目标值');
});

test('batch-draft: planDraftBatch 逐类拦截（已写/无细纲/未批/熔断）且 force 可放行', () => {
    const novel = {
        chapters: { 1: { path: 'x', title: 't' } },
        approvals: { outline: { 2: true, 3: true } },
        gateFailures: { 4: 3 },
    };
    const plan = planDraftBatch({ novel, from: 1, count: 4, availableOutlines: [1, 2, 3, 4], approvedOutlines: [2, 3, 4] });
    const byChapter = Object.fromEntries(plan.items.map((i) => [i.chapter, i]));
    assert.match(byChapter[1].reason, /已有正文/);
    assert.equal(byChapter[2].blocked, false);
    assert.equal(byChapter[3].blocked, false);
    assert.match(byChapter[4].reason, /熔断/);
    assert.deepEqual(plan.ready, [2, 3]);
    assert.equal(plan.blocked.length, 2);

    // 细纲缺失
    const p2 = planDraftBatch({ novel, from: 5, count: 1, availableOutlines: [], approvedOutlines: [] });
    assert.match(p2.items[0].reason, /细纲不存在/);

    // 未批准
    const p3 = planDraftBatch({ novel: { chapters: {}, approvals: { outline: {} }, gateFailures: {} }, from: 2, count: 1, availableOutlines: [2], approvedOutlines: [] });
    assert.match(p3.items[0].reason, /未批准/);

    // force 放行未批准（但「已有正文」与「熔断」仍不放行——前者走提案、后者需改细纲/场景契约清零，避免被反复硬压改写绕过）
    const p4 = planDraftBatch({
        novel, from: 1, count: 4, availableOutlines: [1, 2, 3, 4], approvedOutlines: [], force: true,
    });
    assert.equal(p4.items.find((i) => i.chapter === 1).blocked, true);
    assert.equal(p4.items.find((i) => i.chapter === 4).blocked, true, '熔断不认 force：force 下仍拦截，逼回去改设定');
    assert.deepEqual(p4.ready, [2, 3]);

    // 章号不连续要提醒（衔接只能靠细纲）
    const p5 = planDraftBatch({ novel: { chapters: {}, approvals: { outline: { 1: true, 3: true } }, gateFailures: {} }, from: 1, count: 3, availableOutlines: [1, 3], approvedOutlines: [1, 3] });
    assert.deepEqual(p5.ready, [1, 3]);
    assert.ok(p5.warnings.some((w) => w.includes('不连续')));
});

test('batch-draft: deriveTitleSummary 从细纲取标题与梗概', () => {
    const a = deriveTitleSummary('# 第3章 雪夜的来客\n\n- 码头相遇：她在雾里认出义庄的暗号。', 3);
    assert.equal(a.title, '第3章 雪夜的来客');
    assert.match(a.summary, /码头相遇/);

    const b = deriveTitleSummary('第 5 章 空棺\n\n供桌下有张湿透的纸。', 5);
    assert.equal(b.title, '第 5 章 空棺');

    const c = deriveTitleSummary('', 9);
    assert.equal(c.title, '第 9 章');
    assert.match(c.summary, /细纲未提供梗概/);
});

test('batch-draft: mapWithConcurrency 保序、限并发、可取消', async () => {
    let inFlight = 0;
    let peak = 0;
    const items = [1, 2, 3, 4, 5, 6];
    const out = await mapWithConcurrency(items, 2, async (n) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight -= 1;
        return n * 10;
    });
    assert.deepEqual(out, [10, 20, 30, 40, 50, 60], '结果必须与输入同序（提交阶段要靠这个顺序）');
    assert.ok(peak <= 2, `并发不得超过上限，实际峰值 ${peak}`);

    // 单个失败不影响其它项
    const mixed = await mapWithConcurrency([1, 2, 3], 3, async (n) => {
        if (n === 2) throw new Error('boom');
        return n;
    }).catch(() => 'threw');
    assert.ok(mixed instanceof Array, '异常必须收进 results，不得 reject 整批（《某悬疑本》审查 P0-1：导出函数不得依赖调用方自带 try/catch）');
    assert.ok(mixed[0] === 1 && mixed[2] === 3, '未抛错的项结果原样保留');
    assert.ok(mixed[1] instanceof Error && mixed[1].message === 'boom', '抛错项以 Error 实例占位');

    // 同步抛错同样收进 results（旧实现同步 throw 会炸掉整个 worker → Promise.all reject）
    const sync = await mapWithConcurrency(['a', 'b', 'c'], 2, (item) => {
        if (item === 'b') throw new Error('同步炸');
        return item.toUpperCase();
    });
    assert.deepEqual(sync[0], 'A');
    assert.ok(sync[1] instanceof Error && sync[1].message === '同步炸', 'fn 同步抛错也要被收编');
    assert.equal(sync[2], 'C');

    // 取消：不再启动新任务
    const ac = new AbortController();
    const started = [];
    const r = await mapWithConcurrency([1, 2, 3, 4, 5], 1, async (n) => {
        started.push(n);
        if (n === 2) ac.abort();
        return n;
    }, { signal: ac.signal });
    assert.deepEqual(started, [1, 2]);
    assert.equal(r[4], undefined);
});

test('batch-draft: runDraftBatch 并发生成、串行提交；失败不整批回滚', async () => {
    const book = '批量测试书';
    const files = {
        [`${book}/novel.json`]: JSON.stringify({
            title: book, genre: '仙侠', logline: '', stage: 'chapter', phases: {},
            approvals: { outline: { 1: true, 2: true, 3: true } },
            chapters: {}, cast: [], proposals: [], gateFailures: {},
        }),
        // 场景契约在场才会放开并发（D2 的上下文预算刹车）——这里给足三章
        [`${book}/设定/场景契约.json`]: JSON.stringify({
            1: { scene: '码头', participants: [], hidden: [], settings: [], forbidden: [], notes: '' },
            2: { scene: '义庄', participants: [], hidden: [], settings: [], forbidden: [], notes: '' },
            3: { scene: '供桌', participants: [], hidden: [], settings: [], forbidden: [], notes: '' },
        }),
        [`${book}/大纲/细纲/第1章.md`]: '# 第1章 雪夜\n\n- 码头相遇：她在雾里认出暗号。',
        [`${book}/大纲/细纲/第2章.md`]: '# 第2章 斗笠\n\n- 摘斗笠：露出被火燎过的脸。',
        [`${book}/大纲/细纲/第3章.md`]: '# 第3章 湿纸\n\n- 供桌下：半张纸只剩一个寒字。',
    };
    const io = memIo(files);
    const p = pathsFor(book);

    /** 假引擎：按提示词里的章号回不同正文；第 3 章故意回占位符（会被内容门禁拦下）。 */
    const generation = [];
    let inFlight = 0; let peak = 0;
    const engine = {
        async run(channel, { prompt }) {
            assert.equal(channel, 'draft', '批量起草走 draft 通道');
            const n = Number(prompt.match(/【第 (\d+) 章/)[1]);
            generation.push(n);
            inFlight += 1;
            peak = Math.max(peak, inFlight);
            await new Promise((r) => setTimeout(r, 8));
            inFlight -= 1;
            return {
                ok: true, finishKind: 'stop', attempts: 1,
                route: { provider: 'p', model: 'm', source: 'default' },
                usage: { inputTokens: 100 + n, outputTokens: 200 + n },
                text: CHAPTER_TEXTS[n],
            };
        },
    };

    const novel = JSON.parse(files[`${book}/novel.json`]);
    const result = await runDraftBatch({
        engine, config: TEST_CFG, io, p, book, novel, from: 1, count: 3, concurrency: 2,
    });

    // ① 并发确实发生了（2 章同时在飞）
    assert.equal(result.concurrency, 2);
    assert.ok(peak >= 2, `并发生成没生效，峰值 ${peak}`);
    assert.deepEqual([...generation].sort(), [1, 2, 3]);

    // ② 1、2 章落盘，第 3 章被内容门禁拦下 —— 失败不整批回滚
    assert.equal(result.stats.planned, 3);
    assert.equal(result.stats.committed, 2);
    assert.equal(result.stats.failed, 1);
    const ch3 = result.results.find((r) => r.chapter === 3);
    assert.equal(ch3.ok, false);
    assert.equal(ch3.stage, 'commit', '是在提交阶段被硬约束拦下的，不是生成失败');
    assert.match(ch3.reason, /内容门禁|占位/);

    // ③ 章节文件与索引真的落盘了，标题来自细纲
    const saved = JSON.parse(io.files.get(`${book}/novel.json`));
    assert.equal(Object.keys(saved.chapters).sort().join(','), '1,2');
    assert.equal(saved.chapters['1'].title, '第1章 雪夜');
    assert.equal(saved.chapters['1'].summary, '码头相遇：她在雾里认出暗号。');
    assert.ok(io.files.has(saved.chapters['1'].path), '正文文件必须存在');
    assert.ok(result.results.find((r) => r.chapter === 1).path.includes('第1章'));

    // ④ 提交是串行的：第 2 章的重复检测能看见第 1 章（并发生成不代表并发落账）
    assert.equal(saved.chapters['2'].chars, CHAPTER_TEXTS[2].replace(/\s/g, '').length);
    assert.equal(saved.stage, 'writing', '写章顺带推进阶段');

    // ⑤ 每一章都留了审计
    const auditText = io.files.get(`${book}/.novel/audit.jsonl`) ?? '';
    assert.match(auditText, /write_chapter\/saved/);

    // ⑥ 逐章留痕与模型指标进入同一检查点；重开面板不依赖本次内存结果
    assert.equal(result.checkpoint.records.length, 3);
    const successRecord = result.checkpoint.records.find((record) => record.chapter === 1);
    assert.equal(successRecord.status, 'completed');
    assert.equal(successRecord.stage, 'commit');
    assert.equal(successRecord.attempts, 1);
    assert.deepEqual(successRecord.route, { provider: 'p', model: 'm', source: 'default' });
    assert.deepEqual(successRecord.usage, { inputTokens: 101, outputTokens: 201 });
    assert.ok(Number.isFinite(successRecord.durationMs) && successRecord.durationMs >= 0);
    const rejectedRecord = result.checkpoint.records.find((record) => record.chapter === 3);
    assert.equal(rejectedRecord.status, 'failed');
    assert.equal(rejectedRecord.stage, 'commit');
    assert.match(rejectedRecord.reason, /内容门禁|占位/);
    assert.deepEqual(rejectedRecord.usage, { inputTokens: 103, outputTokens: 203 });
    const persisted = JSON.parse(io.files.get(p.batchCheckpoint));
    assert.deepEqual(persisted.records, result.checkpoint.records);
    assert.deepEqual(persisted.completed, [1, 2]);
    assert.deepEqual(persisted.failed, [3]);
});

test('batch-draft: 生成失败也持久化错误码、阶段与调用指标', async () => {
    const book = '生成失败留痕书';
    const meta = `${book}/novel.json`;
    const io = memIo({
        [meta]: JSON.stringify({
            title: book, stage: 'chapter', phases: {},
            approvals: { outline: { 1: true } },
            chapters: {}, cast: [], proposals: [], gateFailures: {},
        }),
        [`${book}/大纲/细纲/第1章.md`]: '# 第1章 雨夜\n\n- 雨声遮住了门外的脚步。',
    });
    const engine = {
        async run() {
            return {
                ok: false, attempts: 2,
                route: { provider: 'p', model: 'm', source: 'default' },
                usage: { inputTokens: 30, outputTokens: 0 },
                partialText: '第1章 雨夜\n\n已经写出但没能完成的一半正文。',
                error: { code: 'ENGINE_TIMEOUT', message: '模型调用超时', advice: '稍后重试' },
            };
        },
    };
    const p = pathsFor(book);
    const result = await runDraftBatch({
        engine, config: TEST_CFG, io, p, book,
        novel: JSON.parse(io.files.get(meta)), from: 1, count: 1, concurrency: 1,
    });
    assert.equal(result.stats.failed, 1);
    assert.equal(result.checkpoint.status, 'partial');
    assert.equal(result.checkpoint.records.length, 1);
    const [record] = result.checkpoint.records;
    assert.equal(record.status, 'failed');
    assert.equal(record.stage, 'generate');
    assert.equal(record.code, 'ENGINE_TIMEOUT');
    assert.match(record.reason, /模型调用超时/);
    assert.equal(record.attempts, 2);
    assert.deepEqual(record.usage, { inputTokens: 30, outputTokens: 0 });
    assert.ok(Number.isFinite(record.durationMs) && record.durationMs >= 0);
    assert.deepEqual(JSON.parse(io.files.get(p.batchCheckpoint)).records, [record]);
    assert.deepEqual(result.checkpoint.completed, []);
    assert.deepEqual(result.checkpoint.failed, [1]);
    const recovery = JSON.parse(io.files.get(p.recoveryCandidate(record.recoveryId)));
    assert.equal(recovery.status, 'failed');
    assert.match(recovery.partialText, /没能完成的一半正文/);
    assert.equal(recovery.runId, result.checkpoint.runId);
    assert.ok(recovery.attemptId.includes('-C1'));
    assert.match(recovery.sourceHash, /^[0-9a-f]{16}$/);
    assert.equal(JSON.parse(io.files.get(meta)).chapters?.[1], undefined, '恢复候选绝不自动成为正文');
});

test('batch-draft: 上下文超限只重建一次，缩减后成功再提交', async () => {
    const book = '上下文重建书';
    const meta = `${book}/novel.json`;
    const world = Array.from({ length: 12 }, (_unused, index) => ({
        id: `W${index + 1}`, title: `设定${index + 1}`, content: `第${index + 1}组可选背景。`.repeat(300),
    }));
    const io = memIo({
        [meta]: JSON.stringify({ title: book, stage: 'chapter', phases: {}, approvals: { outline: { 1: true } }, chapters: {}, cast: ['测试角色'], proposals: [], gateFailures: {} }),
        [`${book}/大纲/细纲/第1章.md`]: '# 第1章 雪夜\n\n- 码头相遇：她在雾里认出暗号。',
        [`${book}/人物/测试角色.md`]: '角色经历与关系。'.repeat(1500),
        [`${book}/设定/世界书.json`]: JSON.stringify(world),
        [`${book}/设定/场景契约.json`]: JSON.stringify({
            1: { scene: '码头', participants: ['测试角色'], hidden: [], settings: world.map((entry) => entry.id), forbidden: [], notes: '' },
        }),
    });
    const prompts = [];
    const engine = {
        async run(_channel, { prompt }) {
            prompts.push(prompt);
            if (prompts.length === 1) return { ok: false, attempts: 1, partialText: ' discarded ', error: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'too large', advice: 'reduce' } };
            return { ok: true, attempts: 1, text: CHAPTER_TEXTS[1], route: null, usage: null };
        },
    };
    const p = pathsFor(book);
    const result = await runDraftBatch({
        // 本用例数的是**起草**调用次数（重建一次 → 共 2 次），账本抽取默认开会多一次，
        // 显式关掉才能让 prompts 数组只反映起草。
        engine, config: { ...TEST_CFG, ledgerExtract: { enabled: false } }, io, p, book,
        novel: JSON.parse(io.files.get(meta)), from: 1, count: 1,
    });
    assert.equal(prompts.length, 2, '只允许一次缩减重建');
    assert.ok(prompts[1].length < prompts[0].length, '第二次必须真的减载，不是原样重试');
    assert.equal(result.results[0].committed, true);
    assert.equal(result.checkpoint.records[0].attempts, 2);
    assert.match(result.results[0].warnings.join('\n'), /按字符从 4000 缩到 3000/);
    const candidates = [...io.files.keys()].filter((name) => name.includes('/.novel/recovery/'));
    const saved = JSON.parse(io.files.get(candidates[0]));
    assert.equal(saved.status, 'committed');
    assert.equal(saved.partialText, '', '已提交候选不保留一份可误恢复的旧正文');
});

test('★ batch-draft: 会话纪律段不进起草提示词（旁路引擎没有 novel_* 工具可调，也不会向用户汇报）', async () => {
    // 真跑一遍批量起草，抓**实际发给引擎的提示词**——不是 grep 源码。
    // 「每一步直接发起调用」这类话对会话执笔人是纪律，对单次补全的起草引擎是诱导：
    // 它的系统提示第 1 条就是「只输出正文，不要任何解释/前言」。
    const book = '受众门控书';
    const files = {
        [`${book}/novel.json`]: JSON.stringify({
            title: book, genre: '仙侠', logline: '', stage: 'chapter', phases: {},
            approvals: { outline: { 1: true } },
            chapters: {}, cast: [], gateFailures: {},
            // 有 pending 提案——正是要验证「待批提案」段不会被拼进批量提示词（引擎不做交付汇报）
            proposals: [{ id: 'P1-x', chapter: 1, status: 'pending' }],
        }),
        [`${book}/大纲/细纲/第1章.md`]: '# 第1章 雪夜\n\n- 码头相遇：她在雾里认出暗号。',
    };
    const io = memIo(files);
    const prompts = [];
    const engine = {
        async run(_channel, { prompt }) {
            prompts.push(prompt);
            return {
                ok: true, finishKind: 'stop', attempts: 1,
                route: { provider: 'p', model: 'm', source: 'default' },
                text: CHAPTER_TEXTS[1],
            };
        },
    };
    await runDraftBatch({
        // 本用例数的是**起草**调用次数：账本抽取默认开，会多一次 ledger 通道调用，
        // 与「受众门控」无关，显式关掉以保持计数语义（默认行为由 batch5 的 P3 用例覆盖）。
        engine, config: { ...TEST_CFG, ledgerExtract: { enabled: false } }, io, p: pathsFor(book), book,
        novel: JSON.parse(files[`${book}/novel.json`]), from: 1, count: 1, concurrency: 1,
    });
    assert.equal(prompts.length, 1, '一章一次起草调用');
    const prompt = prompts[0];
    for (const name of ['待批提案（唯一真相）', '交付纪律（收尾怎么走）', '输出预算纪律（回合怎么开）']) {
        assert.ok(!prompt.includes(name), `「${name}」是给会话执笔人的纪律，不该出现在批量起草提示词里`);
    }
    assert.ok(!prompt.includes('禁止调用宿主 present'), 'present 禁令同样不该出现（起草引擎不负责交付）');
    assert.ok(prompt.includes('本章字数目标'), '写作规格（字数/段落）对两条路径都有效，必须留在提示词里');
    assert.ok(prompt.includes('【第 1 章 · 写前简报】'), '上下文包本体照旧注入（门控只关纪律段，不关前文）');
});

test('batch-draft: 没有场景契约时把并发压回 1（上下文预算 ×N 的刹车）', async () => {
    const book = '无契约书';
    const files = {
        [`${book}/novel.json`]: JSON.stringify({
            title: book, stage: 'chapter', phases: {},
            approvals: { outline: { 1: true, 2: true } },
            chapters: {}, cast: [], proposals: [], gateFailures: {},
        }),
        [`${book}/大纲/细纲/第1章.md`]: '# 第1章\n\n- 场景一。',
        [`${book}/大纲/细纲/第2章.md`]: '# 第2章\n\n- 场景二。',
    };
    const io = memIo(files);
    const engine = {
        async run(_c, { prompt }) {
            const n = Number(prompt.match(/【第 (\d+) 章/)[1]);
            return { ok: true, finishKind: 'stop', attempts: 1, route: { provider: 'p', model: 'm', source: 'default' }, text: CHAPTER_TEXTS[n] };
        },
    };
    const result = await runDraftBatch({
        engine, config: TEST_CFG, io, p: pathsFor(book), book,
        novel: JSON.parse(files[`${book}/novel.json`]), from: 1, count: 2, concurrency: 4,
    });
    assert.equal(result.concurrency, 1, '没有场景契约就不许提速');
    assert.ok(result.warnings.some((w) => w.includes('并发降到 1')));

    // 有契约的章节数足够时才放开
    const withContracts = memIo({
        ...files,
        [`${book}/设定/场景契约.json`]: JSON.stringify({
            1: { scene: '码头', participants: [], hidden: [], settings: [], forbidden: [], notes: '' },
            2: { scene: '义庄', participants: [], hidden: [], settings: [], forbidden: [], notes: '' },
        }),
    });
    const faster = await runDraftBatch({
        engine, config: TEST_CFG, io: withContracts, p: pathsFor(book), book,
        novel: JSON.parse(files[`${book}/novel.json`]), from: 1, count: 2, concurrency: 2,
    });
    assert.equal(faster.concurrency, 2, '有契约就该按用户要的并发跑');
    assert.ok(faster.stats.committed === 2);
});

// ── 0.13.1 补六：web profile 模型传输（llm 不在根 fiber → subagents 备用通道）────────

/** 活父 agent 替身：宿主 start 请求的 parent 必填（agent id 与 session id 同源）。 */
const fakeParent = (id = 'sess-1') => ({ id, options: {}, session: { header: {} } });
const fakeAgents = (parent) => ({ get: (id) => (id === parent.id ? parent : undefined) });

test('engine: 无 ctx.llm 时经 subagents 跑通——web profile 主路径（真机 ctx.llm 解析不到）', async () => {
    const calls = [];
    const subagents = {
        start(provider, opts) {
            calls.push({ provider, opts });
            return { result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: '润色后的正文' }] }) };
        },
    };
    const parent = fakeParent();
    const engine = createEngine({
        ctx: { subagents, agents: fakeAgents(parent), agentDefaultModel: { provider: 'p1', model: 'm1' } },
        config: {}, sleep: noSleep,
    });
    assert.equal(engine.isAvailable(), true, 'subagents 可用即视为具备模型能力');
    const r = await engine.run('polish', { system: '系统提示', prompt: '正文', sessionId: parent.id });
    assert.equal(r.ok, true);
    assert.equal(r.text, '润色后的正文');
    assert.equal(r.finishKind, 'stop');
    assert.deepEqual(r.route, { provider: 'p1', model: 'm1', source: 'default' }, 'agentDefaultModel 继承路由来源如实标 default');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].provider, 'spawn', 'mnemon 同款 spawn provider');
    assert.equal(calls[0].opts.parent, parent, 'parent 必填（缺了宿主 resolveChildDepth 直接 TypeError 炸进程）');
    assert.equal(calls[0].opts.persona, '系统提示', 'system 走 persona');
    // 0.13.2 第三轮：默认不设限（tokenCap=0 → agentOptions 不带 maxTokens，继承宿主默认）
    assert.deepEqual(calls[0].opts.agentOptions, { provider: 'p1', model: 'm1' });
    assert.ok(!('maxTokens' in calls[0].opts.agentOptions), '不设限时不该传 maxTokens');
    assert.deepEqual(calls[0].opts.toolFilter, { allow: [] }, '纯文本任务不带工具');
});

test('engine: 显式配置 channels.polish.maxTokens=0 也走继承宿主默认（0=不设限），不回落 base 值', async () => {
    // 旧 budgetFor 的 positive(0, base) 会把 0 误规约回 base.maxTokens(8192)——
    // 用户显式写 0 想「继承宿主」却仍被套上限。新逻辑 capOf 保持 0 → agentOptions
    // 不带 maxTokens。覆盖「默认分支」之外的这条显式配置分支。
    const calls = [];
    const subagents = {
        start(_p, opts) { calls.push(opts); return { result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'ok' }] }) }; },
    };
    const parent = fakeParent();
    const engine = createEngine({
        ctx: { subagents, agents: fakeAgents(parent) },
        config: { engine: { channels: { polish: { maxTokens: 0 } } } },
        sleep: noSleep,
    });
    const r = await engine.run('polish', { prompt: '正文', sessionId: parent.id });
    assert.equal(r.ok, true);
    assert.ok(!('maxTokens' in calls[0].agentOptions), '显式 0 → 继承宿主默认，agentOptions 不带 maxTokens');
});

test('engine: 子代理 stopReason 非 completed / 空内容 / output 字符串形态 → 各自可读结果', async () => {
    const parent = fakeParent();
    const mk = (start) => createEngine({
        ctx: { subagents: { start }, agents: fakeAgents(parent) },
        config: {}, sleep: noSleep,
    });
    const fail = mk(() => ({ result: Promise.resolve({ stopReason: 'error' }) }));
    const r = await fail.run('proofread', { prompt: 'x', sessionId: parent.id });
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'SUBAGENT_FAILED');
    // 无 agentDefaultModel：路由继承，不报 NO_ROUTE（直连路径才要求显式路由）
    assert.deepEqual(r.route, { provider: '(inherited)', model: '(inherited)', source: 'subagent' });

    const empty = mk(() => ({ result: Promise.resolve({ stopReason: 'completed', output: [] }) }));
    const r2 = await empty.run('polish', { prompt: 'x', sessionId: parent.id });
    assert.equal(r2.ok, false);
    assert.equal(r2.error.code, 'EMPTY_RESPONSE');

    // output 直接给字符串（API 变形防御）
    const str = mk(() => ({ result: Promise.resolve({ stopReason: 'completed', output: '字符串形态' }) }));
    const r3 = await str.run('polish', { prompt: 'x', sessionId: parent.id });
    assert.equal(r3.ok, true);
    assert.equal(r3.text, '字符串形态');
});

test('engine: ★ start() 缺 parent 的历史病灶三连——不传 session / 会话无活 agent / start 被拒 → 全部结构化失败，绝不炸进程', async () => {
    // 0.13.2 真机事故回归：start 返回 rejected promise 且调用方不 await →
    // unhandled rejection 把整个 dsh web 进程打挂（"fatal load failure"）。
    const parent = fakeParent();
    const boom = createEngine({
        ctx: {
            subagents: { start: () => Promise.reject(new TypeError("Cannot read properties of undefined (reading 'options'))")) },
            agents: fakeAgents(parent),
        },
        config: {}, sleep: noSleep,
    });
    const r = await boom.run('polish', { prompt: 'x', sessionId: parent.id });
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'ENGINE_FAILURE', 'start 的 rejection 必须被收编成结构化失败');

    // 没穿 sessionId（旧客户端/旧端点）→ 人话指引，不碰 start
    let touched = false;
    const noSession = createEngine({
        ctx: { subagents: { start: () => { touched = true; return { result: Promise.resolve({ stopReason: 'completed', output: [] }) }; } }, agents: fakeAgents(parent) },
        config: {}, sleep: noSleep,
    });
    const r2 = await noSession.run('polish', { prompt: 'x' });
    assert.equal(r2.ok, false);
    assert.equal(r2.error.code, 'NO_PARENT_AGENT');
    assert.equal(touched, false, '拿不到父 agent 就不该发起 start');

    // 会话没有活 agent（历史会话已关）→ 同样 NO_PARENT_AGENT
    const deadSession = createEngine({
        ctx: { subagents: { start: () => { touched = true; return { result: Promise.resolve({ stopReason: 'completed', output: [] }) }; } }, agents: { get: () => undefined } },
        config: {}, sleep: noSleep,
    });
    const r3 = await deadSession.run('polish', { prompt: 'x', sessionId: 'gone' });
    assert.equal(r3.ok, false);
    assert.equal(r3.error.code, 'NO_PARENT_AGENT');
    assert.equal(touched, false);
});

test('engine: subagents 只能经 ctx.get() 解析时也可用（cordis 作用域链形态，补六真机复诊）', async () => {
    // 真机复诊：novel-forge 未在顶层 inject 声明 subagents 时，cordis 不会把服务
    // 物化到插件 ctx 的 fiber store——属性访问落空，但作用域链 ctx.get() 仍能解析。
    // 探测必须双路都试，否则「服务在进程里存在（mnemon 能用）我却拿不到」。
    const calls = [];
    const subagents = {
        start(provider, opts) {
            calls.push({ provider, opts });
            return { result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: '校对结果' }] }) };
        },
    };
    const parent = fakeParent('sess-9');
    const ctx = new Proxy({}, {
        get(_t, prop) {
            if (prop === 'get') return (name) => (name === 'subagents' ? subagents : name === 'agents' ? fakeAgents(parent) : undefined);
            if (prop === 'agentDefaultModel') return { provider: 'p9', model: 'm9' };
            if (prop === 'logger') return { info() {}, warn() {} };
            return undefined;
        },
    });
    const engine = createEngine({ ctx, config: {}, sleep: noSleep });
    assert.equal(engine.isAvailable(), true, 'get() 能解析 subagents → 视为具备模型能力');
    const r = await engine.run('proofread', { prompt: '正文', sessionId: parent.id });
    assert.equal(r.ok, true);
    assert.equal(r.text, '校对结果');
    assert.equal(calls[0].provider, 'spawn');
    assert.equal(calls[0].opts.parent, parent, 'get() 解析到的 agents 服务同样要给出活父 agent');
    assert.equal(calls[0].opts.agentOptions.provider, 'p9', '继承路由照带给子代理');
});

test('engine: 无 sessionId 时回退 currentInitiator——会话内工具路径（打标/检索）不识字也能锚到父会话', async () => {
    const calls = [];
    const parent = fakeParent('live-agent');
    const subagents = {
        start(provider, opts) {
            calls.push({ provider, opts });
            return { result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: '标签' }] }) };
        },
    };
    const engine = createEngine({
        ctx: { subagents, agents: { get: () => undefined, currentInitiator: () => parent } },
        config: {}, sleep: noSleep,
    });
    const r = await engine.run('annotate', { prompt: '正文片段' });
    assert.equal(r.ok, true);
    assert.equal(calls[0].opts.parent, parent, '发起边界里的 agent 兜底当父');
});

test('plugin inject: 顶层必须声明 subagents（声明是 cordis 物化服务的唯一开关——漏声明 = 真机静默 ENGINE_UNAVAILABLE 且全测试仍绿）', async () => {
    const mod = await import('../lib/index.js');
    assert.ok(Array.isArray(mod.inject) && mod.inject.includes('subagents'),
        `inject = [${(mod.inject ?? []).join(', ')}]——缺 subagents 声明，润色/校对在 web profile 必挂`);
});

// ── parent 候选链（0.13.2 真机复诊升级）：显式会话没锚到 → 试书的归属会话
//    （创建它的会话 agent 大概率活着、工作区必然是书所在工作区）──

test('★ sessionIds 候选链：显式 sessionId 锚不到时，书的归属会话兜住 parent', async () => {
    const bookParent = fakeParent('session-book-owner');
    const started = [];
    const engine = createEngine({
        ctx: {
            subagents: { start: (p, opts) => { started.push(opts); return { result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: '校对稿' }] }) }; } },
            agents: fakeAgents(bookParent),
        },
        config: {}, sleep: noSleep,
    });
    // 面板传来的会话（slot 旧 id）在注册表里没有活 agent；书的归属会话有
    const r = await engine.run('proofread', { prompt: 'x', sessionId: 'session-slot-stale', sessionIds: ['session-book-owner'] });
    assert.equal(r.ok, true, '候选链第二个 id 应锚定成功');
    assert.equal(r.text, '校对稿');
    assert.equal(started.length, 1);
    assert.equal(started[0].parent, bookParent, 'parent 用的是书归属会话的活 agent');
});

test('★ 候选全空 + currentInitiator 无 → NO_PARENT_AGENT，报错列出试过的 id', async () => {
    const engine = createEngine({
        ctx: {
            subagents: { start: () => { throw new Error('不应 start'); } },
            agents: { get: () => undefined, currentInitiator: () => undefined },
        },
        config: {}, sleep: noSleep,
    });
    const r = await engine.run('polish', { prompt: 'x', sessionId: 'session-stale', sessionIds: ['session-dead'] });
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'NO_PARENT_AGENT');
    assert.ok(r.error.message.includes('session-stale'), '报错要列出试过的 id 便于分清哪头丢的');
    assert.ok(r.error.message.includes('session-dead'));
});

// ── parent 解析等待重试（真机实锤：agent 注册表懒注册——重启后逐个出现、
//    会话关闭即消失。第一轮全落空等 2 秒再试，跨过注册窗口期）──

test('★ 第一轮锚不到、agent 随后注册出现 → 等待重试后锚定成功', async () => {
    const parent = fakeParent('session-late');
    let getCalls = 0;
    const waited = [];
    const engine = createEngine({
        ctx: {
            subagents: { start: (p, opts) => ({ result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: '成了' }] }) }) },
            agents: { get: (id) => { getCalls += 1; return getCalls >= 2 ? parent : undefined; } },
        },
        config: {}, sleep: (ms) => { waited.push(ms); return Promise.resolve(); },
    });
    const r = await engine.run('polish', { prompt: 'x', sessionId: 'session-late' });
    assert.equal(r.ok, true, '第二轮应锚定成功');
    assert.equal(r.text, '成了');
    assert.ok(waited.includes(2000), '重试前要等 PARENT_RETRY_DELAY_MS（实际等待：' + JSON.stringify(waited) + '）');
    assert.ok(getCalls >= 2, '至少解析两轮（实际 ' + getCalls + ' 次）');
});

// ── 0.13.2 补七：父 agent 按需物化（agents.resume 兜底）─────────────────────
// 真机复诊：真机测试会话存在，但其 agent 不在注册表（会话没开着就不驻留）——
// 只查 get 的候选链对「面板旁路调用」结构性不可用，必须能按需把会话 agent 拉起来。

test('engine: 候选会话未驻留时经 agents.resume 按需物化 parent——面板旁路的正路', async () => {
    const parent = fakeParent('sess-9');
    const resumeCalls = [];
    const agents = {
        get: () => undefined,
        // 镜像宿主真机契约（dsh-api-session-controller 实证）：resume 返回发布句柄，
        // Agent 本体在 .agent 上——替身绝不许镜像自己的实现（0.4.2/0.4.3 两次学费）。
        resume: async (opts) => { resumeCalls.push(opts); return { agent: parent }; },
    };
    let gotParent;
    const engine = createEngine({
        ctx: {
            subagents: { start: (_p, opts) => { gotParent = opts.parent; return { result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: '润色稿' }] }) }; } },
            agents,
            agentDefaultModel: { provider: 'p1', model: 'm1' },
        },
        config: {}, sleep: noSleep,
    });
    const r = await engine.run('polish', { prompt: '正文', sessionId: 'sess-9' });
    assert.equal(r.ok, true, 'resume 物化成功 → 调用放行');
    assert.equal(r.text, '润色稿');
    assert.deepEqual(resumeCalls[0], { resumeSessionId: 'sess-9' }, '按 resumeSessionId 拉起持久化会话');
    assert.equal(gotParent, parent, '宿主句柄必须解包 .agent 后当 parent（句柄直传会让宿主在 parent.options 处 TypeError）');
    assert.notEqual(gotParent?.agent, parent, '传给宿主的必须是 Agent 本体，不是 {agent} 句柄');
});

test('engine: resume 故障（缺 persistence 等）回退 currentInitiator，不炸', async () => {
    const parent = fakeParent('init-1');
    const engine = createEngine({
        ctx: {
            subagents: { start: () => ({ result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'ok' }] }) }) },
            agents: { get: () => undefined, resume: async () => { throw new Error('session persistence is not configured'); }, currentInitiator: () => parent },
            agentDefaultModel: { provider: 'p1', model: 'm1' },
        },
        config: {}, sleep: noSleep,
    });
    const r = await engine.run('polish', { prompt: 'x', sessionId: 'sess-x' });
    assert.equal(r.ok, true, 'resume 抛错 → 落到发起边界，整体仍成功');
});

test('engine: 候选会话已驻留（get 命中）时绝不触发 resume——零副作用路径优先', async () => {
    const parent = fakeParent('sess-1');
    let resumeCalled = false;
    const engine = createEngine({
        ctx: {
            subagents: { start: () => ({ result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'ok' }] }) }) },
            agents: { get: (id) => (id === 'sess-1' ? parent : undefined), resume: async () => { resumeCalled = true; return { agent: parent }; } },
            agentDefaultModel: { provider: 'p1', model: 'm1' },
        },
        config: {}, sleep: noSleep,
    });
    const r = await engine.run('polish', { prompt: 'x', sessionId: 'sess-1' });
    assert.equal(r.ok, true);
    assert.equal(resumeCalled, false, 'get 已命中就不该去物化');
});

test('engine: NO_PARENT_AGENT 自带诊断——agents 服务整个不可解析时点名 inject 缺声明', async () => {
    // 0.13.2 真机复诊：inject 漏声明 agents → readService('agents') 落空 →
    // get/resume/currentInitiator 三路全空。报错必须自己说出这一层，不许让下轮排查再猜。
    const engine = createEngine({ ctx: { subagents: { start: () => { throw new Error('不应走到 start'); } } }, config: {}, sleep: noSleep });
    const r = await engine.run('polish', { prompt: 'x', sessionId: 'sess-1' });
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'NO_PARENT_AGENT');
    assert.match(r.error.message, /agents 服务不可解析/);
    assert.match(r.error.message, /inject/);
});

test('engine: NO_PARENT_AGENT 自带诊断——resume 抛错时把宿主拒绝原因带出来', async () => {
    const engine = createEngine({
        ctx: {
            subagents: { start: () => { throw new Error('不应走到 start'); } },
            agents: { get: () => undefined, resume: async () => { throw new Error('session persistence is not configured'); } },
        },
        config: {}, sleep: noSleep,
    });
    const r = await engine.run('polish', { prompt: 'x', sessionId: 'sess-1' });
    assert.equal(r.error.code, 'NO_PARENT_AGENT');
    assert.match(r.error.message, /resume 失败：session persistence is not configured/);
});

test('engine: stopReason=max-tokens → OUTPUT_TRUNCATED 专门错误（当前上限进报错，重试无意义）', async () => {
    const engine = createEngine({
        ctx: {
            subagents: { start: () => ({ result: Promise.resolve({ stopReason: 'max-tokens' }) }) },
            agents: { get: () => fakeParent('sess-1') },
            agentDefaultModel: { provider: 'p1', model: 'm1' },
        },
        config: {}, sleep: noSleep,
    });
    const r = await engine.run('polish', { prompt: 'x', sessionId: 'sess-1' });
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'OUTPUT_TRUNCATED', 'max-tokens 不该落在笼统的 SUBAGENT_FAILED 里');
    assert.match(r.error.message, /继承宿主默认上限/, '默认不设限时报错要如实说明继承语义');
    assert.match(r.error.advice, /engine\.channels\.polish\.maxTokens/);
});

test('engine: 通道显式配置 maxTokens 时传给子代理，截断报错带具体数字', async () => {
    const engine = createEngine({
        ctx: {
            subagents: { start: (_p, opts) => { seen = opts.agentOptions; return { result: Promise.resolve({ stopReason: 'max-tokens' }) }; } },
            agents: { get: () => fakeParent('sess-1') },
            agentDefaultModel: { provider: 'p1', model: 'm1' },
        },
        config: { engine: { channels: { polish: { maxTokens: 8192 } } } }, sleep: noSleep,
    });
    let seen;
    const r = await engine.run('polish', { prompt: 'x', sessionId: 'sess-1' });
    assert.equal(r.error.code, 'OUTPUT_TRUNCATED');
    assert.equal(seen.maxTokens, 8192, '显式配置要生效');
    assert.match(r.error.message, /8192/);
});

// ── 0.13.3 补八：父锚定收敛——批量起草并发前只锚定一次 ──────────────────────
// 复盘：并发>1 时每章各自走 anchorChain，多章并发 agents.resume 同一持久化
// 会话有撞宿主持久化写锁的风险。收敛面：engine.anchor() 解析一次 →
// run({ parent }) 把预解析的父 agent 传给每一章。

test('engine: anchor() 独立可用——get 命中直接返回活父 agent，不碰 start', async () => {
    const parent = fakeParent('sess-3');
    const engine = createEngine({
        ctx: {
            subagents: { start: () => { throw new Error('anchor 不该 start'); } },
            agents: { get: (id) => (id === 'sess-3' ? parent : undefined) },
        },
        config: {}, sleep: noSleep,
    });
    const a = await engine.anchor({ sessionId: 'sess-3' });
    assert.equal(a.ok, true);
    assert.equal(a.parent, parent);
});

test('engine: run({ parent }) 用预解析的父 agent，全程不再碰 agents 注册表', async () => {
    let getCalls = 0;
    const parent = fakeParent('sess-7');
    let gotParent;
    const engine = createEngine({
        ctx: {
            subagents: { start: (_p, opts) => { gotParent = opts.parent; return { result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'ok' }] }) }; } },
            agents: {
                get: (id) => { getCalls += 1; return id === 'sess-7' ? parent : undefined; },
                resume: async () => { throw new Error('预解析后不该再 resume'); },
            },
            agentDefaultModel: { provider: 'p1', model: 'm1' },
        },
        config: {}, sleep: noSleep,
    });
    const a = await engine.anchor({ sessionId: 'sess-7' });
    assert.equal(a.ok, true);
    const afterAnchor = getCalls;
    const r = await engine.run('polish', { prompt: 'x', sessionId: 'sess-7', parent: a.parent });
    assert.equal(r.ok, true);
    assert.equal(getCalls, afterAnchor, '预解析 parent 后 run 不该再查注册表');
    assert.equal(gotParent, parent, '预解析的 parent 原样传给宿主 start');
});

test('batch-draft: 并发>1 时父锚定只发生一次（防多章并发 resume 同一会话）', async () => {
    const book = '锚定收敛书';
    const files = {
        [`${book}/novel.json`]: JSON.stringify({
            title: book, stage: 'chapter', phases: {},
            approvals: { outline: { 1: true, 2: true } },
            chapters: {}, cast: [], proposals: [], gateFailures: {},
        }),
        // 契约给足两章，并发不被上下文预算刹车压回 1
        [`${book}/设定/场景契约.json`]: JSON.stringify({
            1: { scene: '码头', participants: [], hidden: [], settings: [], forbidden: [], notes: '' },
            2: { scene: '义庄', participants: [], hidden: [], settings: [], forbidden: [], notes: '' },
        }),
        [`${book}/大纲/细纲/第1章.md`]: '# 第1章 雪夜\n\n- 码头相遇：她在雾里认出暗号。',
        [`${book}/大纲/细纲/第2章.md`]: '# 第2章 斗笠\n\n- 摘斗笠：露出被火燎过的脸。',
    };
    const io = memIo(files);
    const parent = fakeParent('sess-anchor');
    let anchorCalls = 0;
    const seenParents = [];
    const engine = {
        // 收敛面替身：anchor 一次；run 必须收到预解析的 parent
        async anchor(_opts) { anchorCalls += 1; return { ok: true, parent }; },
        async run(_channel, { prompt, parent: p }) {
            seenParents.push(p);
            const n = Number(prompt.match(/【第 (\d+) 章/)[1]);
            return { ok: true, finishKind: 'stop', attempts: 1, route: { provider: 'p', model: 'm', source: 'default' }, text: CHAPTER_TEXTS[n] };
        },
    };
    const result = await runDraftBatch({
        // 本用例数的是**起草**调用（seenParents.length），账本抽取默认开会多一次
        // 无 parent 的 ledger 调用，与「锚定只发生一次」无关——显式关掉。
        engine, config: { ...TEST_CFG, ledgerExtract: { enabled: false } }, io, p: pathsFor(book), book,
        novel: JSON.parse(files[`${book}/novel.json`]), from: 1, count: 2, concurrency: 2,
        sessionId: 'sess-anchor',
    });
    assert.equal(result.concurrency, 2);
    assert.equal(anchorCalls, 1, '锚定必须只发生一次');
    assert.equal(seenParents.length, 2);
    assert.ok(seenParents.every((p) => p === parent), '每一章都拿到同一个预解析 parent');
    assert.ok(result.stats.committed === 2, '收敛不改变批量起草的功能结果');
});

test('batch-draft: 引擎无 anchor（旧替身/降级）时不炸——并发照跑，行为与旧版一致', async () => {
    const book = '无锚面书';
    const files = {
        [`${book}/novel.json`]: JSON.stringify({
            title: book, stage: 'chapter', phases: {},
            approvals: { outline: { 1: true, 2: true } },
            chapters: {}, cast: [], proposals: [], gateFailures: {},
        }),
        [`${book}/设定/场景契约.json`]: JSON.stringify({
            1: { scene: '码头', participants: [], hidden: [], settings: [], forbidden: [], notes: '' },
            2: { scene: '义庄', participants: [], hidden: [], settings: [], forbidden: [], notes: '' },
        }),
        [`${book}/大纲/细纲/第1章.md`]: '# 第1章 雪夜\n\n- 码头相遇。',
        [`${book}/大纲/细纲/第2章.md`]: '# 第2章 斗笠\n\n- 摘斗笠。',
    };
    const io = memIo(files);
    const engine = {
        async run(_c, { prompt }) {
            const n = Number(prompt.match(/【第 (\d+) 章/)[1]);
            return { ok: true, finishKind: 'stop', attempts: 1, route: { provider: 'p', model: 'm', source: 'default' }, text: CHAPTER_TEXTS[n] };
        },
    };
    const result = await runDraftBatch({
        engine, config: TEST_CFG, io, p: pathsFor(book), book,
        novel: JSON.parse(files[`${book}/novel.json`]), from: 1, count: 2, concurrency: 2,
    });
    assert.equal(result.concurrency, 2, '没有 anchor 面也不该把并发压回 1');
    assert.ok(result.stats.committed === 2);
});

// ── H2：novel.json 读-改-写的乐观并发（读时捕获版本 + 冲突重放）──────────────

test('isVersionConflict：认得宿主两类守卫失败（版本不符 / 读时不存在）', () => {
    for (const code of ['FS_STALE_VERSION', 'FS_NOT_OBSERVED', 'FS_VERSION_CONFLICT']) {
        const error = new Error(`${code}: 书/novel.json`);
        error.code = code;
        assert.equal(isVersionConflict(error), true, `${code} 必须判为冲突`);
    }
    assert.equal(isVersionConflict(new Error('FS_SANDBOX_DENIED: 越界')), false, '沙箱拒绝不是冲突，不得被重试吞掉');
    assert.equal(isVersionConflict(new Error('网络错误')), false);
});

test('★ updateJson：读写之间被人插一刀，两边的更新都留得下来（H2 根因）', async () => {
    const book = '并发书';
    const meta = `${book}/novel.json`;
    const io = memIo({ [meta]: JSON.stringify({ title: book, proposals: [] }) });

    // 模拟另一端：在本次「读→写」之间提交一次自己的更新（真机上就是面板另一路的写入）
    const realWriteAt = io.writeJsonAtVersion.bind(io);
    let tripped = false;
    io.writeJsonAtVersion = async (p, value, version) => {
        if (!tripped && p === meta) {
            tripped = true;
            const other = JSON.parse(io.files.get(meta));
            other.proposals.push({ id: 'OTHER', chapter: 2, status: 'pending', createdAt: 't' });
            await io.writeJson(p, other);
        }
        return realWriteAt(p, value, version);
    };

    const { written, attempts } = await updateJson(io, meta, (novel) => {
        novel.proposals.push({ id: 'MINE', chapter: 1, status: 'pending', createdAt: 't' });
        return { value: novel, result: { ids: novel.proposals.map((x) => x.id) } };
    });
    assert.equal(written, true);
    assert.ok(attempts >= 2, '★ 必须真的撞上冲突并重放，否则这条用例什么都没测');
    const ids = JSON.parse(io.files.get(meta)).proposals.map((x) => x.id).sort();
    assert.deepEqual(ids, ['MINE', 'OTHER'],
        '陈旧对象整体覆盖会把 OTHER 抹掉（幽灵提案的成因）——重读重放后两边的更新都该在');
});

test('★ updateJson：mutator 返回 undefined = 不改不写，written:false 且不凭空造文件（未落盘守卫的前提）', async () => {
    // project-tool 的 platform/chars/phase/set_stage 都靠 `written` 判「到底落没落」。
    // 这条锁死 updateJson 的契约：读回来是 null（文件不存在）时 mutator 收到 undefined，
    // 返回 undefined → 绝不写盘、written:false。原语一旦漂成「undefined 也写」或
    // 「written 恒 true」，上面四处的未落盘守卫会静默失效。
    const meta = '不存在书/novel.json';
    const io = memIo({});
    let saw = 'not-called';
    const { written, result } = await updateJson(io, meta, (latest) => {
        saw = latest;
        if (!latest || typeof latest !== 'object') return undefined;
        return { value: latest };
    });
    assert.equal(saw, undefined, '文件缺失时 mutator 应收到 undefined（current.value===null 归一）');
    assert.equal(written, false, 'mutator 返回 undefined 必须判为未写');
    assert.equal(result, undefined, '未写时 result 为空');
    assert.equal(io.files.has(meta), false, '未落盘绝不能凭空创建 novel.json');
});

test('★ 并发登记提案：两份提案索引都在 novel.json 里（不产生幽灵提案）', async () => {
    const { submitRevisionProposal } = await import('../lib/proposals.js');
    const book = '提案并发书';
    const meta = `${book}/novel.json`;
    const novel = {
        title: book, stage: 'writing', chapters: { 1: { title: '第一章', latest: 1, files: [], path: `${book}/正文/第1章-第一章-v1.md` } },
        proposals: [], cast: [],
    };
    const io = memIo({ [meta]: JSON.stringify(novel) });

    // 第一份登记在写回前，第二份已经落盘 → 第一份必须重放而不是覆盖掉它
    const realWriteAt = io.writeJsonAtVersion.bind(io);
    let injected = false;
    io.writeJsonAtVersion = async (p, value, version) => {
        if (!injected && p === meta) {
            injected = true;
            const cur = JSON.parse(io.files.get(meta));
            cur.proposals.push({ id: 'EARLY', chapter: 1, status: 'pending', createdAt: 't0' });
            await io.writeJson(p, cur);
        }
        return realWriteAt(p, value, version);
    };

    await submitRevisionProposal(io, book, { chapter: 1, content: '正文 A', reason: 'A' });
    assert.ok(injected, '前置：确实制造了一次读-改-写竞态');
    const ids = JSON.parse(io.files.get(meta)).proposals.map((x) => x.id).sort();
    assert.ok(ids.includes('EARLY'), '插进去的那条不能被抹掉');
    assert.equal(ids.length, 2, `两条提案都该在索引里，实际：${ids.join(',')}`);
});

test('★ rememberSession：只重放归属增量，不许拿调用方手上的旧快照整体回写', async () => {
    const { rememberSession } = await import('../lib/tools/common.js');
    const book = '归属并发书';
    const meta = `${book}/novel.json`;
    const io = memIo({
        [meta]: JSON.stringify({
            title: book, sessions: [],
            proposals: [{ id: 'PANEL-1', chapter: 1, status: 'pending', createdAt: 't' }],
        }),
    });
    io.sessionId = 'sess-9';
    // 调用方手上是**更早**读到的快照（没有面板刚登记的那条提案）
    const stale = JSON.parse(io.files.get(meta));
    stale.proposals = [];

    const added = await rememberSession(io, pathsFor(book), stale);
    assert.equal(added, true, '补录成功要回 true（调用方据此判断）');

    const onDisk = JSON.parse(io.files.get(meta));
    assert.deepEqual(onDisk.sessions, ['sess-9'], '归属要落到盘上');
    assert.deepEqual(onDisk.proposals.map((x) => x.id), ['PANEL-1'],
        '★ 旧快照整体回写会把面板刚登记的提案抹掉（幽灵提案的另一条成因）——只能重放增量');
    assert.deepEqual(stale.sessions, ['sess-9'], '调用方手上的对象也要同步归属，免得它随后 saveBook 又把它写丢');
});

// ── 安全跟进项③：commitChapter 合入走增量（驳回计数不丢并发递增）─────────────

test('★ commitChapter 驳回合入：计数键走增量，撞版本冲突重放也不双记（跟进项③）', async () => {
    const { commitChapter } = await import('../lib/chapter-commit.js');
    const book = '增量合入书';
    const meta = `${book}/novel.json`;
    // 盘上 latest 带着「并发写入」：第 7 章已被别的通道驳回 5 次、别章有计数、有一条待批提案
    const io = memIo({
        [meta]: JSON.stringify({
            title: book, genre: '仙侠', logline: '', stage: 'chapter', phases: {},
            approvals: { outline: { 7: true } },
            chapters: Object.fromEntries([1, 2, 3, 4, 5, 6].map((k) => [k, { title: `第${k}章`, latest: 1, files: [], summary: 's' }])), cast: [],
            proposals: [{ id: 'P9-x-y', chapter: 9, status: 'pending', createdAt: 't' }],
            gateFailures: { 7: 5, 9: 1, '9:last': { code: 'audit', detail: '别章', at: 't0' } },
        }),
        [`${book}/大纲/细纲/第7章.md`]: '# 第7章 试探\n\n- 对峙：来客与测试角色僵持。',
    });
    const p = pathsFor(book);
    // 调用方快照：并发写入发生**之前**读的——第 7 章还没有计数
    const novel = JSON.parse(io.files.get(meta));
    novel.gateFailures = {};
    novel.proposals = [];

    // 第一刀：合入写回前，并发通道又给第 7 章 +1（latest 5→6）并登记一条提案
    const realWriteAt = io.writeJsonAtVersion.bind(io);
    let injected = false;
    io.writeJsonAtVersion = async (fp, value, version) => {
        if (!injected && fp === meta) {
            injected = true;
            const cur = JSON.parse(io.files.get(meta));
            cur.gateFailures['7'] = (Number(cur.gateFailures['7']) || 0) + 1;
            cur.proposals.push({ id: 'PANEL-7', chapter: 7, status: 'pending', createdAt: 't1' });
            await io.writeJson(meta, cur);
        }
        return realWriteAt(fp, value, version);
    };

    await assert.rejects(
        // 驳回体必须是**成稿规模**（不低于机审下限的四分之一）：低于该阈值的提交按设计判为
        // 「非成稿/工具探测」，**不推进熔断计数**（lib/chapter-commit.js 的 T1），本用例要验的
        // 「计数键走增量合入」就根本不会发生。这里用一段超过下限四分之一、仍不足下限的正文：
        // 照样被驳回，但走的是正常的驳回计数路径。
        () => commitChapter({ config: TEST_CFG, io, p, book, novel, n: 7, title: '试探', content: '这一段只是占位正文，用来凑到成稿规模，好让驳回发生在计数路径上', summary: 's' }),
        /机审未通过/,
    );
    assert.ok(injected, '前置：确实撞上一次版本冲突并重放');

    const saved = JSON.parse(io.files.get(meta));
    assert.equal(saved.gateFailures['7'], 7,
        '★ latest 6 + 本次递增 1 = 7；旧的绝对值覆盖会写成 1（丢 5），重放再跑一遍也不能双记');
    assert.equal(saved.gateFailures['9'], 1, '别章计数原样保留');
    assert.deepEqual(saved.proposals.map((x) => x.id), ['P9-x-y', 'PANEL-7'],
        '并发期间的提案登记不被驳回路径的合入抹掉');
    assert.equal(saved.chapters?.['7'], undefined, '驳回路径不写章节记录');
});

test('★ commitChapter 成功合入：本章计数清零、并发字段存活；越书路径不进重复窗口（跟进项①③）', async () => {
    const { commitChapter } = await import('../lib/chapter-commit.js');
    const book = '成功合入书';
    const meta = `${book}/novel.json`;
    // 盘上已有一章但其路径越书（污染索引）——文件内容与本章正文完全相同：
    // 若收口失效，它会作为「上一章」进重复检测 → 重复率 100% → 机审必拒；
    // 收口生效 → 按缺章跳过 → 成功落盘。用成败差异把「读没读越界文件」变成可断言行为。
    const polluted = {
        title: book, genre: '仙侠', logline: '', stage: 'chapter', phases: {},
        approvals: { outline: { 7: true } },
        chapters: {
            ...Object.fromEntries([1, 2, 4, 5, 6].map((k) => [k, { title: `第${k}章`, latest: 1, files: [], summary: 's' }])),
            3: { title: '旧章', versions: [1], files: [{ version: 1, file: '别的书/正文/第3章-v1.md' }],
                latest: 1, path: '别的书/正文/第3章-v1.md', chars: 100, summary: '' },
        },
        cast: [], proposals: [{ id: 'P9-x-y', chapter: 9, status: 'pending', createdAt: 't' }],
        gateFailures: { 7: 5, 9: 1 },
    };
    const io = memIo({
        [meta]: JSON.stringify(polluted),
        [`${book}/大纲/细纲/第7章.md`]: '# 第7章 试探\n\n- 对峙。',
        ['别的书/正文/第3章-v1.md']: CHAPTER_TEXTS[1],
    });
    const p = pathsFor(book);
    // 调用方快照：并发驳回计数发生**之前**读的（否则熔断闸先拦——快照 count 5 ≥ 阈值 3）
    const novel = JSON.parse(io.files.get(meta));
    novel.gateFailures = {};

    const out = await commitChapter({
        config: TEST_CFG, io, p, book, novel, n: 7, title: '试探',
        content: CHAPTER_TEXTS[1], summary: '试探之章',
    });
    const saved = JSON.parse(io.files.get(meta));
    assert.equal(saved.gateFailures['7'], undefined, '成功落盘 → 本章计数清零（即使并发期间被抬到 5）');
    assert.equal(saved.gateFailures['9'], 1, '别章计数保留');
    assert.deepEqual(saved.proposals.map((x) => x.id), ['P9-x-y'], '并发提案存活');
    assert.equal(saved.chapters['7'].path, out.path, '本章记录合入最新文档');
    assert.ok(io.files.has(out.path), '正文文件已落盘');
    assert.equal(saved.stage, 'writing', '成功路径才推进阶段');
});

test('★ commitChapter extraDebts（P2 批量账本盲区）：追加债随本章债表落盘并进回执，不另开写盘路径', async () => {
    const { commitChapter } = await import('../lib/chapter-commit.js');
    const { makeDebt, debtLevelOf } = await import('../lib/quality-debt.js');
    assert.equal(debtLevelOf('batch-no-ledger'), 'major', 'batch-no-ledger 债码已登记为 major');
    const book = '批量盲区书';
    const meta = `${book}/novel.json`;
    const io = memIo({
        [meta]: JSON.stringify({
            title: book, genre: '仙侠', logline: '', stage: 'chapter', phases: {},
            approvals: { outline: { 7: true } },
            chapters: Object.fromEntries([1, 2, 3, 4, 5, 6].map((k) => [k, { title: `第${k}章`, latest: 1, files: [], summary: 's' }])), cast: [],
        }),
        [`${book}/大纲/细纲/第7章.md`]: '# 第7章 试探\n\n- 对峙：来客与测试角色僵持。',
    });
    const p = pathsFor(book);
    const novel = JSON.parse(io.files.get(meta));
    // 模拟批量路径：成功提交 + 追加一条 batch-no-ledger 债（该章没有账本通道）
    const out = await commitChapter({
        config: TEST_CFG, io, p, book, novel, n: 7, title: '试探',
        content: CHAPTER_TEXTS[1], summary: '试探之章',
        extraDebts: [makeDebt({ code: 'batch-no-ledger', message: '批量起草未落账', chapter: 7, ts: 't' })],
    });
    // ① 回执：追加债在当次 qualityDebt 里可见（level 是合并后最重档）
    assert.equal(out.qualityDebt.level, 'major');
    assert.ok(out.qualityDebt.items.some((d) => d.code === 'batch-no-ledger'), '追加债进回执 items');
    // ② 落盘：债随同一份 saveBookMerged 进 novel.json.quality.debts（章号键）
    const saved = JSON.parse(io.files.get(meta));
    const debtItems = saved.quality?.debts?.['7'] ?? [];
    assert.ok(debtItems.some((d) => d.code === 'batch-no-ledger'), '★ 追加债落盘（与门禁债同章同表）');
    // ③ 不传 extraDebts 时行为不变：空债照旧覆盖旧账（重写干净 = 清零语义不回归）
    const out2 = await commitChapter({
        config: TEST_CFG, io, p, book, novel, n: 7, title: '试探',
        content: CHAPTER_TEXTS[2], summary: '重写',
    });
    const saved2 = JSON.parse(io.files.get(meta));
    assert.ok(!((saved2.quality?.debts?.['7'] ?? []).some((d) => d.code === 'batch-no-ledger')),
        '不追加即不欠债——重写的章把上次的盲区债清零（空债覆盖旧账语义不回归）');
    // 重写未跑简报：batch 债清零；无简报只回执警告不记债（不污染清零语义）
    assert.ok(out2.warnings.some((w) => w.includes('没有简报记录')), '无简报回执警告');
    assert.equal(out2.qualityDebt.level, 'none');
});

test('★ P2 强方案端到端：ledgerExtract.enabled → 批量提交后抽账本行、batch-no-ledger 债换 ledger-pending', async () => {
    const { pendingLedgerExtract } = await import('../lib/ledger-extract.js');
    const book = '批量强方案书';
    const files = {
        [`${book}/novel.json`]: JSON.stringify({
            title: book, genre: '仙侠', logline: '', stage: 'chapter', phases: {},
            approvals: { outline: { 1: true, 2: true } },
            chapters: {}, cast: [], proposals: [], gateFailures: {},
        }),
        [`${book}/设定/场景契约.json`]: JSON.stringify({
            1: { scene: '码头', participants: [], hidden: [], settings: [], forbidden: [], notes: '' },
            2: { scene: '义庄', participants: [], hidden: [], settings: [], forbidden: [], notes: '' },
        }),
        [`${book}/大纲/细纲/第1章.md`]: '# 第1章 雪夜\n\n- 码头相遇：她在雾里认出暗号。',
        [`${book}/大纲/细纲/第2章.md`]: '# 第2章 斗笠\n\n- 摘斗笠：露出被火燎过的脸。',
    };
    const io = memIo(files);
    const p = pathsFor(book);
    // 假引擎：draft 通道回正文（与既有用例同文），ledger 通道回**证据可校验**的账本行。
    // 正文里确实写了「境界升至筑基三层」（CHAPTER_TEXTS[1] 不含，故用含该句的固定文本），
    // ledger 行必须与之逐字对上才会落账（双校验真的在跑）。
    const CHAPTER_WITH_STATE = CHAPTER_TEXTS[1].replace(
        '她认得那个节奏——三长两短，是义庄的暗号。',
        '她认得那个节奏——三长两短，是义庄的暗号。沈诀的境界升至筑基三层，握着的刀换成了新打的寒铁。');
    const ledgerCalls = [];
    const engine = {
        async run(channel, { prompt }) {
            if (channel === 'ledger') {
                ledgerCalls.push(1);
                return {
                    ok: true, attempts: 1, route: null,
                    text: '沈诀|境界|筑基三层|沈诀的境界升至筑基三层\n沈诀|持有|寒铁|握着的刀换成了新打的寒铁',
                };
            }
            const n = Number(prompt.match(/【第 (\d+) 章/)[1]);
            return {
                ok: true, finishKind: 'stop', attempts: 1,
                route: { provider: 'p', model: 'm', source: 'default' },
                usage: { inputTokens: 100 + n, outputTokens: 200 + n },
                text: n === 1 ? CHAPTER_WITH_STATE : CHAPTER_TEXTS[2],
            };
        },
    };
    const novel = JSON.parse(files[`${book}/novel.json`]);
    const result = await runDraftBatch({
        engine, config: { ...TEST_CFG, ledgerExtract: { enabled: true, maxLines: 8 } },
        io, p, book, novel, from: 1, count: 2,
    });
    assert.equal(result.stats.committed, 2, '两章落盘');
    // ① 批次返回时抽取已逐章等落账（下一章门禁要读 facts）；排空链尾兜底
    await pendingLedgerExtract(book);
    // ② 账本真的落了 pending 行（每章 2 行，证据双校验通过）
    const facts = JSON.parse(io.files.get(p.facts));
    const ch1 = facts.filter((f) => f.chapter === 1);
    assert.equal(ch1.length, 2, '★ 第1章抽出 2 行 pending 账本行');
    assert.ok(ch1.every((f) => f.status === 'pending'), 'status 一律 pending（不进门禁硬判）');
    assert.ok(ch1.every((f) => f.evidence !== undefined), '证据随行落账（可回溯正文原句）');
    // ③ 债对账：batch-no-ledger major → ledger-pending minor（盲区已关、待复核）
    const saved = JSON.parse(io.files.get(p.meta));
    const codes = (saved.quality?.debts?.['1'] ?? []).map((d) => d.code);
    assert.ok(codes.includes('ledger-pending'), '★ 债被换成 ledger-pending（minor）');
    assert.ok(!codes.includes('batch-no-ledger'), '原 major 债被换掉，不再欠「盲区」账');
    // ④ 批次级警示口径切换：enabled 时提示「已后台排队」，不再是「没有账本通道」
    assert.ok(result.warnings.some((w) => w.includes('账本自动抽取已逐章完成')), '收尾警示走强方案口径（批次返回时抽取已落账）');
    assert.equal(ledgerCalls.length, 2, '两章各抽一次（按书串行链不漏章）');
});

test('★ P3：批量抽取默认开——不传 ledgerExtract 也抽（记忆链不再断在批量路径）', async () => {
    const { pendingLedgerExtract } = await import('../lib/ledger-extract.js');
    const book = '批量默认开书';
    const files = {
        [`${book}/novel.json`]: JSON.stringify({
            title: book, genre: '仙侠', logline: '', stage: 'chapter', phases: {},
            approvals: { outline: { 1: true } },
            chapters: {}, cast: [], proposals: [], gateFailures: {},
        }),
        [`${book}/设定/场景契约.json`]: JSON.stringify({
            1: { scene: '码头', participants: [], hidden: [], settings: [], forbidden: [], notes: '' },
        }),
        [`${book}/大纲/细纲/第1章.md`]: '# 第1章 雪夜\n\n- 码头相遇：她在雾里认出暗号。',
    };
    const io = memIo(files);
    const p = pathsFor(book);
    const ledgerCalls = [];
    const engine = {
        async run(channel, { prompt }) {
            if (channel === 'ledger') { ledgerCalls.push(1); return { ok: true, attempts: 1, route: null, text: '' }; }
            const n = Number(prompt.match(/【第 (\d+) 章/)[1]);
            return {
                ok: true, finishKind: 'stop', attempts: 1, route: null,
                usage: { inputTokens: 1, outputTokens: 1 }, text: CHAPTER_TEXTS[1],
            };
        },
    };
    const novel = JSON.parse(files[`${book}/novel.json`]);
    // P3：默认翻成**开**——不传 ledgerExtract 也抽（记忆链不能因为「没显式开」就断）
    const result = await runDraftBatch({ engine, config: TEST_CFG, io, p, book, novel, from: 1, count: 1 });
    assert.equal(result.stats.committed, 1);
    await pendingLedgerExtract(book);
    assert.equal(ledgerCalls.length, 1, '★ 默认开：每章调一次 ledger 通道抽账本');
    const saved = JSON.parse(io.files.get(p.meta));
    const codes = (saved.quality?.debts?.['1'] ?? []).map((d) => d.code);
    assert.ok(!codes.includes('batch-no-ledger'), '抽成功 → 不再欠「账本盲区」的 major 债');
});

test('P2 强方案可显式关：enabled:false → 不抽（零模型成本），batch-no-ledger 债保留', async () => {
    const { pendingLedgerExtract } = await import('../lib/ledger-extract.js');
    const book = '批量显式关书';
    const files = {
        [`${book}/novel.json`]: JSON.stringify({
            title: book, genre: '仙侠', logline: '', stage: 'chapter', phases: {},
            approvals: { outline: { 1: true } },
            chapters: {}, cast: [], proposals: [], gateFailures: {},
        }),
        [`${book}/设定/场景契约.json`]: JSON.stringify({
            1: { scene: '码头', participants: [], hidden: [], settings: [], forbidden: [], notes: '' },
        }),
        [`${book}/大纲/细纲/第1章.md`]: '# 第1章 雪夜\n\n- 码头相遇：她在雾里认出暗号。',
    };
    const io = memIo(files);
    const p = pathsFor(book);
    const ledgerCalls = [];
    const engine = {
        async run(channel, { prompt }) {
            if (channel === 'ledger') { ledgerCalls.push(1); return { ok: true, attempts: 1, route: null, text: '' }; }
            const n = Number(prompt.match(/【第 (\d+) 章/)[1]);
            return {
                ok: true, finishKind: 'stop', attempts: 1, route: null,
                usage: { inputTokens: 1, outputTokens: 1 }, text: CHAPTER_TEXTS[1],
            };
        },
    };
    const novel = JSON.parse(files[`${book}/novel.json`]);
    const result = await runDraftBatch({
        engine, config: { ...TEST_CFG, ledgerExtract: { enabled: false, maxLines: 8 } },
        io, p, book, novel, from: 1, count: 1,
    });
    assert.equal(result.stats.committed, 1);
    assert.equal(ledgerCalls.length, 0, '★ 显式关：ledger 通道一次都不调（零模型成本）');
    // 债保留：batch-no-ledger major 还在（盲区可见可结清）
    const saved = JSON.parse(io.files.get(p.meta));
    assert.ok((saved.quality?.debts?.['1'] ?? []).some((d) => d.code === 'batch-no-ledger'));
    assert.equal(pendingLedgerExtract(book), null, 'enabled:false → 没有抽取链');
    // 批次警示走 P2-lite 口径（「没有账本通道」）
    assert.ok(result.warnings.some((w) => w.includes('没有账本通道')));
});


// ── 熔断不认 force（E2 收紧）：tripped 后 force:true 也必须 throw ──────────────

test('★ commitChapter 熔断：tripped 后 force:true 照样拒绝（不 bypass、不递增计数）', async () => {
    const { commitChapter } = await import('../lib/chapter-commit.js');
    const book = '熔断不认force书';
    const meta = `${book}/novel.json`;
    const io = memIo({
        [meta]: JSON.stringify({
            title: book, genre: '仙侠', logline: '', stage: 'chapter', phases: {},
            approvals: { outline: { 7: true } },
            chapters: {}, cast: [],
            gateFailures: { 7: 3, '7:last': { code: 'audit', detail: '字数不足', at: 't0' } },
        }),
        [`${book}/大纲/细纲/第7章.md`]: '# 第7章 试探\n\n- 对峙：来客与测试角色僵持。',
    });
    const p = pathsFor(book);
    const novel = JSON.parse(io.files.get(meta));
    const before = io.files.get(meta);
    await assert.rejects(
        () => commitChapter({
            config: TEST_CFG, io, p, book, novel, n: 7, title: '试探',
            content: CHAPTER_TEXTS[1], summary: '试探之章', force: true,
        }),
        /熔断/,
        '★ force 放行的是内容判定（细纲门禁/内容门禁/禁项），不是熔断——某完结本实证：force 循环硬压与不 force 一模一样',
    );
    assert.equal(novel.gateFailures['7'], 3, '熔断拒绝发生在计数递增之前，不涨计数');
    assert.equal(io.files.get(meta), before, '被熔断拦下的调用不写盘（盘上状态原样）');
});

// ── 审查批 L1：检查点并发守卫（saveCk 读盘让路 + 版本守卫写）──────────────────

test('batch-draft: 别人的运行中检查点不被覆盖——startedAt 不再被并发刷新', async () => {
    const book = '检查点让路书';
    const meta = `${book}/novel.json`;
    // 另一个进程 3 分钟前启动的运行中检查点（未过期）：本批无论跑多久都不得动它，
    // 否则 resume 侧的 10 分钟防重入窗口被反复重置（审查 L1 的 409 误拒根因）。
    const foreignStartedAt = new Date(Date.now() - 3 * 60_000).toISOString();
    const ckPath = `${book}/.novel/batch-checkpoint.json`;
    const io = memIo({
        [meta]: JSON.stringify({
            title: book, stage: 'chapter', phases: {},
            approvals: { outline: { 1: true } },
            chapters: {}, cast: [], proposals: [], gateFailures: {},
        }),
        [`${book}/大纲/细纲/第1章.md`]: '# 第1章\n\n- 场景一。',
        [ckPath]: JSON.stringify({
            book, from: 1, count: 2, concurrency: 1, force: false,
            status: 'running', startedAt: foreignStartedAt, completed: [1], failed: [],
        }),
    });
    const engine = {
        async run(_c, { prompt }) {
            const n = Number(prompt.match(/【第 (\d+) 章/)[1]);
            return { ok: true, finishKind: 'stop', attempts: 1, route: { provider: 'p', model: 'm', source: 'default' }, text: CHAPTER_TEXTS[n] };
        },
    };
    const result = await runDraftBatch({
        engine, config: TEST_CFG, io, p: pathsFor(book), book,
        novel: JSON.parse(io.files.get(meta)), from: 1, count: 1, concurrency: 1,
    });
    assert.equal(result.stats.committed, 1, '让路只让检查点，不拦正路：批量照常完成');
    const ck = JSON.parse(io.files.get(ckPath));
    assert.equal(ck.startedAt, foreignStartedAt, '他人的运行中检查点原样保留（startedAt 不被本批刷新）');
    assert.deepEqual(ck.completed, [1], 'completed 同样保持他人的，不合并不覆盖');
});

test('batch-draft: 盘上检查点已过期（>10min）时正常接管', async () => {
    const book = '检查点接管书';
    const meta = `${book}/novel.json`;
    const ckPath = `${book}/.novel/batch-checkpoint.json`;
    const staleStartedAt = new Date(Date.now() - 11 * 60_000).toISOString();
    const io = memIo({
        [meta]: JSON.stringify({
            title: book, stage: 'chapter', phases: {},
            approvals: { outline: { 1: true } },
            chapters: {}, cast: [], proposals: [], gateFailures: {},
        }),
        [`${book}/大纲/细纲/第1章.md`]: '# 第1章\n\n- 场景一。',
        [ckPath]: JSON.stringify({
            book, from: 1, count: 1, concurrency: 1, force: false,
            status: 'running', startedAt: staleStartedAt, completed: [], failed: [],
        }),
    });
    const engine = {
        async run() {
            return { ok: true, finishKind: 'stop', attempts: 1, route: { provider: 'p', model: 'm', source: 'default' }, text: CHAPTER_TEXTS[1] };
        },
    };
    await runDraftBatch({
        engine, config: TEST_CFG, io, p: pathsFor(book), book,
        novel: JSON.parse(io.files.get(meta)), from: 1, count: 1, concurrency: 1,
    });
    const ck = JSON.parse(io.files.get(ckPath));
    assert.notEqual(ck.startedAt, staleStartedAt, '过期检查点被本批接管（startedAt 换新）');
    assert.equal(ck.status, 'done', '跑完后状态落 done（resume 侧不再 409）');
});

// ── 短稿有界续写（1.6.x，仅批量路径）────────────────────────────────────────

function continuationFixture(book) {
    const meta = `${book}/novel.json`;
    const files = {
        [meta]: JSON.stringify({
            title: book, genre: '仙侠', logline: '', stage: 'chapter', phases: {},
            approvals: { outline: { 1: true } },
            chapters: {}, cast: [], proposals: [], gateFailures: {},
        }),
        [`${book}/大纲/细纲/第1章.md`]: '# 第1章 冰面\n\n- 冰面裂开：他把绳索收回手里。',
    };
    return { io: memIo(files), novel: JSON.parse(files[meta]), p: pathsFor(book) };
}

test('续写提示：只补差额、带最后一段衔接锚点、明确不许重复', () => {
    const prompt = buildContinuationPrompt({
        prompt: 'BASE', draft: '第一段。\n\n最后一段的结尾。', minChars: 200, maxChars: 300,
    });
    assert.match(prompt, /续写指令/);
    assert.match(prompt, /不要重复初稿/);
    assert.match(prompt, /最后一段的结尾/);
    assert.match(prompt, /最多不超过 2\d\d 字/);
});

test('续写重合：整份初稿或原段落被复述时必须在合并前识别', () => {
    const first = '冰面上裂开一道细缝。他把绳索取回手里。\n\n她蹲下去，看见裂纹正向河岸延伸。';
    assert.equal(findContinuationRepeat(first, `${first}\n\n身后的人递来火把。`), '整份初稿');
    assert.equal(findContinuationRepeat(first, '她蹲下去，看见裂纹正向河岸延伸。'), '初稿段落');
    assert.equal(findContinuationRepeat(first, '身后的人没有出声，只把火把往前递了递。'), null);
});

test('续写近似复述：改标点/个别同义词后整份复述必须被拦', () => {
    const draft = '冰面上裂开一道细缝。他把绳索取回手里，又看了看天色。\n\n她蹲下去，看见裂纹正向河岸延伸，指尖在冰上停了很久。';
    // 精确包含已不成立（两段各改一处），但公共序列占比 >0.8
    const repeated = '冰面上裂开一道细缝，他把绳索取回手里，又看了看天色。\n\n她蹲下去，看见裂纹正向岸边延伸，指尖在冰上停了很久。';
    assert.equal(findContinuationRepeat(draft, repeated), '初稿段落（近似）');
});

test('续写近似复述：从末段承接、只重述半句衔接语必须放行', () => {
    const draft = '冰面上裂开一道细缝。他把绳索取回手里，又看了看天色。\n\n她蹲下去，看见裂纹正向河岸延伸，指尖在冰上停了很久。';
    // 只承接末段半句（「指尖在冰上停了很久」9 字），后面是新内容
    const continuation = '指尖在冰上停了很久之后，她站起来，把绳索在手上绕了两圈，才朝裂缝深处走去。';
    assert.equal(findContinuationRepeat(draft, continuation), null);
});

test('批量短稿：未截断且低于下限 → 续写一次，合并后照常过门禁落盘', async () => {
    const book = '续写本';
    const { io, novel, p } = continuationFixture(book);
    const first = '冰面上裂开一道细缝。他把绳索取回手里，后退了半步。';
    const second = '风从裂缝里灌上来，带着河底的腥气。\n\n他蹲下去，用刀背敲了敲冰面，裂纹又向前爬了一尺。身后的人没有出声，只把火把往前递了递，火苗被风吹得贴在木柄上。\n\n他数着裂纹的走向，确认冰层下面不是空膛，才把绳索重新绕回肩头。';
    const prompts = [];
    const engine = {
        async run(channel, { prompt }) {
            assert.equal(channel, 'draft');
            prompts.push(prompt);
            return {
                ok: true, finishKind: 'stop', attempts: 1,
                route: { provider: 'p', model: 'm', source: 'default' },
                usage: prompts.length === 1
                    ? { inputTokens: 10, outputTokens: 20, totalTokens: 30 }
                    : { inputTokens: 5, outputTokens: 7, totalTokens: 12 },
                text: prompts.length === 1 ? first : second,
            };
        },
    };
    const cfg = { ...TEST_CFG, minChapterChars: 100, maxChapterChars: 400 };
    const result = await runDraftBatch({ engine, config: cfg, io, p, book, novel, from: 1, count: 1, concurrency: 1 });

    assert.equal(prompts.length, 2, '只续写一次');
    assert.match(prompts[1], /续写指令/);
    assert.match(prompts[1], /只补写差额/);
    assert.equal(result.results[0].ok, true, JSON.stringify(result.results[0]));
    assert.equal(result.results[0].committed, true, '合并稿正常过完整提交门禁');
    assert.match((result.results[0].warnings ?? []).join('\n'), /短稿续写/);
    const saved = io.files.get(result.results[0].path);
    assert.ok(saved.includes(first) && saved.includes('风从裂缝里灌上来'), '两段都在，没有裁剪');
    assert.ok(saved.replace(/\s/g, '').length >= 100);
    const record = result.checkpoint.records.find((item) => item.chapter === 1);
    assert.equal(record.attempts, 2);
    assert.deepEqual(record.usage, { inputTokens: 15, outputTokens: 27, totalTokens: 42 });
});

test('批量续写复述初稿：拒绝合并与落章，完整稿留在恢复候选', async () => {
    const book = '续写重复本';
    const { io, novel, p } = continuationFixture(book);
    const first = '冰面上裂开一道细缝。他把绳索取回手里。\n\n她蹲下去，看见裂纹正向河岸延伸。';
    const addition = '身后的人没有出声，只把火把往前递了递。';
    let calls = 0;
    const engine = {
        async run() {
            calls += 1;
            return {
                ok: true, finishKind: 'stop', attempts: 1, route: null, usage: null,
                text: calls === 1 ? first : `${first}\n\n${addition}`,
            };
        },
    };
    const result = await runDraftBatch({
        engine, config: { ...TEST_CFG, minChapterChars: 100, maxChapterChars: 400 },
        io, p, book, novel, from: 1, count: 1, concurrency: 1,
    });
    assert.equal(calls, 2);
    assert.equal(result.results[0].ok, false);
    assert.equal(result.results[0].code, 'CONTINUATION_REPEAT');
    assert.equal([...io.files.keys()].some((key) => key.includes(`${book}/正文/第1章`)), false);
    const recovery = JSON.parse(io.files.get(p.recoveryCandidate(result.results[0].recoveryId)));
    assert.equal(recovery.partialText, `${first}\n\n${first}\n\n${addition}`);
});

test('批量续写近似复述：改标点/同义词后复述初稿同样拒绝合并与落章', async () => {
    const book = '续写近似重复本';
    const { io, novel, p } = continuationFixture(book);
    const first = '冰面上裂开一道细缝。他把绳索取回手里，后退了半步。\n\n她蹲下去，看见裂纹正向河岸延伸，指尖在冰上停了很久。';
    const repeated = '冰面上裂开一道细缝，他把绳索取回手里，后退了半步。\n\n她蹲下去，看见裂纹正向岸边延伸，指尖在冰上停了很久。';
    let calls = 0;
    const engine = {
        async run() {
            calls += 1;
            return {
                ok: true, finishKind: 'stop', attempts: 1, route: null, usage: null,
                text: calls === 1 ? first : `${repeated}\n\n身后的人没有出声，只把火把往前递了递。`,
            };
        },
    };
    const result = await runDraftBatch({
        engine, config: { ...TEST_CFG, minChapterChars: 100, maxChapterChars: 400 },
        io, p, book, novel, from: 1, count: 1, concurrency: 1,
    });
    assert.equal(calls, 2);
    assert.equal(result.results[0].ok, false);
    assert.equal(result.results[0].code, 'CONTINUATION_REPEAT');
    assert.match(result.results[0].reason, /近似/);
    assert.equal([...io.files.keys()].some((key) => key.includes(`${book}/正文/第1章`)), false);
});

test('续写恢复记录：第二次调用的累计 delta 不覆盖初稿', async () => {
    const { io, p } = continuationFixture('续写恢复本');
    const recorder = createRecoveryRecorder({ io, p, book: '续写恢复本', runId: 'run', chapter: 1, sourceHash: 'h' });
    const first = '初稿甲。\n\n初稿乙。';
    await recorder.start();
    await recorder.onDelta({ type: 'text-delta', text: first }, { text: first, attempt: 1 });
    await recorder.beginContinuation(first);
    await recorder.onDelta({ type: 'text-delta', text: '续写丙。' }, { text: '续写丙。', attempt: 1 });
    await recorder.finish(null, { status: 'failed', error: { code: 'ABORTED', message: '中断' } });
    const saved = JSON.parse(io.files.get(p.recoveryCandidate(recorder.candidate.id)));
    assert.equal(saved.partialText, `${first}\n\n续写丙。`);
    assert.equal(saved.engineAttempt, 1);
});

test('批量截断稿：不续写（交给截断门禁），只调一次模型', async () => {
    const book = '截断本';
    const { io, novel, p } = continuationFixture(book);
    let calls = 0;
    const truncated = '冰面上裂开一道细缝。他把绳索取回手里，后退了半步。\n\n风从裂缝里灌上来，带着河底的腥气。他蹲下去，用刀背敲了敲冰面，裂纹又向前爬了一尺。\n\n身后的人没有出声，只把火把往前递了递，火苗被风吹得贴在木柄';
    const engine = {
        async run() {
            calls += 1;
            return { ok: true, finishKind: 'stop', attempts: 1, route: { provider: 'p', model: 'm', source: 'default' }, text: truncated };
        },
    };
    const cfg = { ...TEST_CFG, minChapterChars: 80, maxChapterChars: 400 };
    const result = await runDraftBatch({ engine, config: cfg, io, p, book, novel, from: 1, count: 1, concurrency: 1 });
    assert.equal(calls, 1, '截断稿不续写');
    assert.equal(result.results[0].ok, false);
    assert.equal(result.results[0].stage, 'commit');
    assert.match(result.results[0].reason, /截断/);
});

test('批量续写超上限：绝不裁剪，整章按生成失败处理', async () => {
    const book = '续写越界本';
    const { io, novel, p } = continuationFixture(book);
    let calls = 0;
    const engine = {
        async run() {
            calls += 1;
            return {
                ok: true, finishKind: 'stop', attempts: 1, route: { provider: 'p', model: 'm', source: 'default' },
                text: calls === 1 ? '冰面裂开了。' : '风从裂缝里灌上来。'.repeat(30),
            };
        },
    };
    const cfg = { ...TEST_CFG, minChapterChars: 100, maxChapterChars: 150 };
    const result = await runDraftBatch({ engine, config: cfg, io, p, book, novel, from: 1, count: 1, concurrency: 1 });
    assert.equal(calls, 2);
    assert.equal(result.results[0].ok, false);
    assert.equal(result.results[0].code, 'CONTINUATION_OVERFLOW');
    assert.match(result.results[0].reason, /不裁剪/);
    assert.equal([...io.files.keys()].some((k) => k.includes(`${book}/正文/第1章`)), false, '没有落盘任何截断/裁剪版本');
});

// ── 审查批 L2：FTS5 保留字符不进 gram ─────────────────────────────────────────

test('retrieval: bigrams/ftsQuery 对保留字符——引号不再是检索字', () => {
    assert.deepEqual(bigrams('斗笠"人'), ['斗笠', '笠人'], '引号被剔除后照常连字');
    assert.deepEqual(bigrams('a(b)c'), ['ab', 'bc'], '括号同');
    assert.ok(!bigrams('a"b(c)d*e:f^g,h').some((g) => /["(){}[\]*:^,]/.test(g)), '保留字符集合全数不进 gram');
    for (const part of ftsQuery('斗笠"人').split(' OR ')) {
        const inner = part.replace(/^"/, '').replace(/"$/, '');
        assert.ok(!inner.includes('"'), `gram 引号内不得再有引号：${part}`);
    }
    assert.equal(ftsQuery('"""'), '', '全是保留字符的查询 → 空表达式（fallback 不做 quote(raw)）');
    assert.equal(ftsQuery('   '), '', '纯空白照旧空表达式');
    assert.equal(ftsQuery('"搜"索'), '"搜索"', '剔除引号后正常出 gram（单字 fallback 同样剔除保留字符）');
});

// ── 有界修复回环（draftRepair，默认关）────────────────────────────────────
// 三条红线：① 正文级拒稿才进回环（结构级重写救不了）；② 默认关＝零回归
// （被拒章保持原 failed 语义、零额外引擎调用）；③ 预算耗尽落 needs-attention
// 终态（区别于默认 failed，面板/检查点能指认「修复救不了，该改细纲」）。

test('isRepairableRejection：正文级拒稿可修，结构级拒稿与普通异常不可修', () => {
    for (const msg of ['内容门禁未通过，未保存：占位符', '机审未通过，未保存：字数不足', '细纲禁项被违反，未保存：禁项「香炉」']) {
        assert.ok(isRepairableRejection(new GateRejectionError(msg)), `可修：${msg.slice(0, 12)}`);
    }
    for (const msg of ['阶段门禁未通过：细纲未批准', '书目不存在（提交中途被删？）', '第3章细纲文件缺失', '熔断：第3章已连续被驳回 3 次', '账本冲突，未保存：']) {
        assert.ok(!isRepairableRejection(new GateRejectionError(msg)), `不可修（结构级）：${msg.slice(0, 12)}`);
    }
    assert.ok(!isRepairableRejection(new Error('普通异常（io 挂了）')), '非门禁拒稿不在回环里修');
    assert.ok(!isRepairableRejection(null));
});

test('buildRepairPrompt：驳回原因/字数区间/原稿/整章重写指令全进提示词', () => {
    const p = buildRepairPrompt({
        prompt: '初稿提示', draft: '原稿正文', rejection: '内容门禁未通过：占位符',
        minChars: 60, maxChars: 2000,
    });
    assert.ok(p.includes('初稿提示'), '初稿提示是底座（同一次简报材料）');
    assert.ok(p.includes('内容门禁未通过：占位符'), '驳回原因喂回');
    assert.ok(p.includes('原稿正文'), '上一版原稿供对照');
    assert.ok(p.includes('60–2000'), '字数区间重申');
    assert.ok(p.includes('整章重写'), '明确整章重写不是打补丁');
});

// 夹具正文须 ≥ TEST_CFG.minChapterChars（60 字）——短稿会进生成阶段的续写路径，
// 把提交回环的测试面带偏（续写回吐同文被复述检测拦下，章死在生成阶段）。
const REPAIR_REJECTED_TEXT = '（待补：这一段还没想好怎么写，先用一句话占住位置。）他把半张湿纸按回桌下，纸角的焦味钻进鼻子。门外的雨又落了一阵，檐水一线，打在青石板上。';
const REPAIR_CLEAN_TEXT = '他把灯芯拨亮了一截，火光在墙上映出人影。\n\n门外传来第二声叩击，比第一声更急。他走到门边，从门缝里看了一眼：巷口站着一个撑伞的陌生人，伞骨是新的。\n\n他没有开门，退回到灯下，把那张湿纸重新摊开。纸角还带着焦味，半字「寒」在烛光里晃。';

function repairFixture() {
    const book = '修复回环书';
    const files = {
        [`${book}/novel.json`]: JSON.stringify({
            title: book, stage: 'chapter', phases: {}, approvals: { outline: { 1: true } },
            chapters: {}, cast: [], proposals: [], gateFailures: {},
        }),
        [`${book}/大纲/细纲/第1章.md`]: '# 第1章 灯下\n\n- 灯下叩门：门外来了撑伞人。',
    };
    const io = memIo(files);
    return { book, io, p: pathsFor(book), novel: JSON.parse(files[`${book}/novel.json`]) };
}

test('★ draftRepair 回环：内容门禁拒 → 喂回 draft 整章重写 → 修复版过门禁落盘', async () => {
    const { book, io, p, novel } = repairFixture();
    const calls = [];
    const engine = {
        async run(channel, { prompt }) {
            calls.push(prompt);
            const text = prompt.includes('【修复指令') ? REPAIR_CLEAN_TEXT : REPAIR_REJECTED_TEXT;
            return { ok: true, attempts: 1, route: { provider: 'p', model: 'm', source: 'default' }, usage: { inputTokens: 10, outputTokens: 20 }, text };
        },
    };
    const result = await runDraftBatch({
        engine, config: { ...TEST_CFG, draftRepair: { enabled: true, rounds: 2 } },
        io, p, book, novel, from: 1, count: 1, concurrency: 1,
    });
    // 修复版落盘（不是被拒的占位版）
    assert.equal(result.results[0].ok, true, '修复后提交成功');
    assert.equal(result.results[0].committed, true);
    const saved = JSON.parse(io.files.get(`${book}/novel.json`));
    assert.equal(saved.chapters['1'].path !== undefined, true, '正文落盘');
    assert.equal(calls.filter((c) => c.includes('【修复指令')).length, 1, '恰好一轮修复');
    const record = result.checkpoint.records.find((r) => r.chapter === 1);
    assert.equal(record.status, 'completed');
    assert.equal(record.repairRounds, 1, '完成记录带上修复轮数');
    assert.equal(result.checkpoint.status, 'done');
});

test('★ draftRepair 回环：修复预算耗尽仍被拒 → needs-attention 终态 + 批次警示', async () => {
    const { book, io, p, novel } = repairFixture();
    let repairCalls = 0;
    const engine = {
        async run(_channel, { prompt }) {
            if (prompt.includes('【修复指令')) repairCalls += 1;
            return { ok: true, attempts: 1, route: { provider: 'p', model: 'm', source: 'default' }, usage: { inputTokens: 10, outputTokens: 20 }, text: REPAIR_REJECTED_TEXT };
        },
    };
    const result = await runDraftBatch({
        engine, config: { ...TEST_CFG, draftRepair: { enabled: true, rounds: 1 } },
        io, p, book, novel, from: 1, count: 1, concurrency: 1,
    });
    assert.equal(repairCalls, 1, 'rounds=1 只烧一轮修复');
    const r = result.results[0];
    assert.equal(r.ok, false);
    assert.equal(r.needsAttention, true, '修复救不了 → needsAttention 显形');
    assert.equal(r.repairRounds, 1);
    const record = result.checkpoint.records.find((x) => x.chapter === 1);
    assert.equal(record.status, 'needs-attention', '终态区别于默认 failed（面板能指认该改细纲）');
    assert.match(record.note, /改细纲/);
    assert.deepEqual(result.checkpoint.failed, [1]);
    assert.equal(result.checkpoint.status, 'partial');
    assert.equal(result.stats.needsAttention, 1);
    assert.ok(result.warnings.some((w) => w.includes('修复预算耗尽')), '批次收尾警示点名 needs-attention 章');
    // 正文层面没修好：没有任何正文落盘
    assert.equal(JSON.parse(io.files.get(`${book}/novel.json`)).chapters['1'], undefined);
});

test('★ draftRepair 默认关：门禁拒稿零额外引擎调用，原 failed 语义零回归', async () => {
    const { book, io, p, novel } = repairFixture();
    const calls = [];
    const engine = {
        async run(_channel, { prompt }) {
            calls.push(prompt);
            return { ok: true, attempts: 1, route: { provider: 'p', model: 'm', source: 'default' }, usage: { inputTokens: 10, outputTokens: 20 }, text: REPAIR_REJECTED_TEXT };
        },
    };
    const result = await runDraftBatch({
        engine, config: TEST_CFG, io, p, book, novel, from: 1, count: 1, concurrency: 1,
    });
    assert.equal(calls.length, 1, '环关：只有生成阶段的 1 次调用，修复零调用');
    const r = result.results[0];
    assert.equal(r.ok, false);
    assert.equal(r.needsAttention, undefined, '原语义：无 needsAttention 键');
    assert.equal(r.repairRounds, undefined, '原语义：无 repairRounds 键');
    const record = result.checkpoint.records.find((x) => x.chapter === 1);
    assert.equal(record.status, 'failed', '原终态 failed 不变（断点续跑语义零回归）');
    assert.equal(result.stats.needsAttention, 0);
});
