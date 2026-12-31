// test/engine-http.test.mjs — BYO 直连 HTTP 传输（第三传输）的纯逻辑与传输行为：
//   ① 纯函数：端点规范化 / 请求体 / 响应解析 / 状态码映射 / env 解析（正反例）；
//   ② 传输行为：成功 / 重试（429→成功、网络错误→成功）/ 不重试（401、截断）/ 空响应重试，
//      fetch 全部注入替身——替身必须镜像真机（真 fetch 收到非 2xx 不会抛，要 res.ok 判断）；
//   ③ engine.js 集成：无宿主 ctx + engine.http → run() 走 HTTP 传输；有 llm 时 HTTP 永不接管。

import { test } from 'node:test';
import assert from 'node:assert/strict';

const core = await import('../lib/engine-http.js');
const { chatEndpoint, buildChatBody, parseChatResponse, mapHttpStatus, httpConfigFromEnv, runHttpChat } = core;
const { createEngine } = await import('../lib/engine.js');

const BUDGET = { maxTokens: 512, timeoutMs: 60000, retries: 2 };

/** 真 fetch 形状的替身响应（非 2xx 不抛，调用方判 res.ok）。 */
function mockRes(status, body) {
    return {
        ok: status >= 200 && status < 300,
        status,
        text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    };
}

const okPayload = (text = '标签甲 标签乙', usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }) => ({
    choices: [{ message: { content: text }, finish_reason: 'stop' }],
    usage,
});

// ── 纯函数区 ────────────────────────────────────────────────────────────────

test('chatEndpoint：拼尾段、吃尾斜杠、拒非 http 协议', () => {
    assert.equal(chatEndpoint('https://api.deepseek.com/v1'), 'https://api.deepseek.com/v1/chat/completions');
    assert.equal(chatEndpoint('http://localhost:11434/v1/'), 'http://localhost:11434/v1/chat/completions');
    assert.throws(() => chatEndpoint('api.example.com/v1'), /http/);
    assert.throws(() => chatEndpoint('file:///etc/passwd'), /http/);
});

test('buildChatBody：system 进 messages、maxTokens≤0 不传、stream 固定 false', () => {
    const body = buildChatBody({ model: 'm1', system: 'SYS', prompt: 'P1', maxTokens: 512 });
    assert.deepEqual(body.messages, [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'P1' }]);
    assert.equal(body.model, 'm1');
    assert.equal(body.max_tokens, 512);
    assert.equal(body.stream, false);
    const noCap = buildChatBody({ model: 'm1', prompt: 'P1', maxTokens: 0 });
    assert.equal(noCap.max_tokens, undefined, 'tokenCap=0 = 不设限（provider 默认）');
    const noSys = buildChatBody({ model: 'm1', prompt: 'P1', maxTokens: 10 });
    assert.deepEqual(noSys.messages, [{ role: 'user', content: 'P1' }], 'system 缺席不塞空 system 消息');
});

test('parseChatResponse：string / content parts / 推理链不算正文 / usage 透传', () => {
    const r1 = parseChatResponse(okPayload('标签甲 标签乙'));
    assert.equal(r1.ok, true);
    assert.equal(r1.text, '标签甲 标签乙');
    assert.equal(r1.finishKind, 'stop');
    assert.equal(r1.usage.total_tokens, 15);

    const parts = parseChatResponse({ choices: [{ message: { content: [{ type: 'text', text: '甲' }, { type: 'text', text: '乙' }] }, finish_reason: 'stop' }] });
    assert.equal(parts.text, '甲乙', 'content parts 数组要拼接');

    const reasoning = parseChatResponse({ choices: [{ message: { content: '正文', reasoning_content: '思考链不算' }, finish_reason: 'stop' }] });
    assert.equal(reasoning.text, '正文');

    const noUsage = parseChatResponse({ choices: [{ message: { content: 'x' }, finish_reason: 'stop' }] });
    assert.equal(noUsage.usage, null, 'usage 缺席 = null（宿主 lossless 口径）');
});

test('parseChatResponse 反例：截断不重试 / tool_calls / 空响应可重试 / 非法形状', () => {
    const trunc = parseChatResponse({ choices: [{ message: { content: '半截' }, finish_reason: 'length' }] });
    assert.equal(trunc.ok, false);
    assert.equal(trunc.code, 'TRUNCATED');
    assert.equal(trunc.retryable, false, '截断重试只会再截断');

    const tools = parseChatResponse({ choices: [{ message: { content: '' }, finish_reason: 'tool_calls' }] });
    assert.equal(tools.code, 'TOOL_CALLS');
    assert.equal(tools.retryable, false);

    const empty = parseChatResponse({ choices: [{ message: { content: '  ' }, finish_reason: 'stop' }] });
    assert.equal(empty.code, 'EMPTY_RESPONSE');
    assert.equal(empty.retryable, true, '空响应是瞬时故障（与 engine.run 同口径）');

    const bad = parseChatResponse({ error: 'not openai shape' });
    assert.equal(bad.ok, false);
    assert.equal(bad.retryable, false, '形状不对不是瞬时故障，重试无意义');

    const noChoices = parseChatResponse({ choices: [] });
    assert.equal(noChoices.code, 'EMPTY_RESPONSE');
});

test('mapHttpStatus：429 可重试 / 凭证与端点错不重试 / 5xx 可重试', () => {
    assert.equal(mapHttpStatus(429).retryable, true);
    assert.equal(mapHttpStatus(429).code, 'RATE_LIMIT');
    assert.equal(mapHttpStatus(401).code, 'AUTH');
    assert.equal(mapHttpStatus(401).retryable, false, '凭证错重试无意义');
    assert.equal(mapHttpStatus(404).code, 'NO_ADAPTER');
    assert.equal(mapHttpStatus(400).code, 'INVALID_REQUEST');
    assert.equal(mapHttpStatus(503).retryable, true);
    assert.equal(mapHttpStatus(418).retryable, false);
});

test('httpConfigFromEnv：全缺 = 不启用；三缺二 fail-fast；协议错提前报', () => {
    assert.deepEqual(httpConfigFromEnv({}), { config: null, error: null }, '全缺 = 静默不启用（既有行为不变）');
    const half = httpConfigFromEnv({ NOVEL_FORGE_API_BASE: 'https://x/v1' });
    assert.equal(half.config, null);
    assert.match(half.error, /NOVEL_FORGE_MODEL/);
    const full = httpConfigFromEnv({ NOVEL_FORGE_API_BASE: 'https://x/v1', NOVEL_FORGE_API_KEY: 'k', NOVEL_FORGE_MODEL: 'm' });
    assert.deepEqual(full.config, { baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' });
    assert.equal(full.error, null);
    const badProto = httpConfigFromEnv({ NOVEL_FORGE_API_BASE: 'ftp://x', NOVEL_FORGE_MODEL: 'm' });
    assert.equal(badProto.config, null);
    assert.match(badProto.error, /http/);
});

// ── 传输行为（fetch 注入替身）───────────────────────────────────────────────

test('runHttpChat：成功路径——文本/usage/attempts/route 齐全，带 key 与 token 上限', async () => {
    let captured = null;
    const res = await runHttpChat({
        channel: 'annotate', config: { baseUrl: 'https://x/v1', apiKey: 'sekret', model: 'm1' }, budget: BUDGET,
        system: 'SYS', prompt: 'P', maxTokens: 256,
        fetchImpl: async (url, init) => {
            captured = { url, init };
            return mockRes(200, okPayload());
        },
        sleep: async () => {},
    });
    assert.equal(res.ok, true);
    assert.equal(res.attempts, 1);
    assert.equal(res.text, '标签甲 标签乙');
    assert.deepEqual(res.route, { provider: 'byo-http', model: 'm1', source: 'byo-http' });
    assert.equal(captured.url, 'https://x/v1/chat/completions');
    assert.equal(captured.init.headers.authorization, 'Bearer sekret');
    assert.equal(JSON.parse(captured.init.body).max_tokens, 256, '显式 maxTokens 覆写通道默认');
});

test('runHttpChat：onDelta 补发一次且块形状与 llm 路径一致（{type:text-delta,text}）；回调抛错不毁结果', async () => {
    const seen = [];
    const res = await runHttpChat({
        channel: 'draft', config: { baseUrl: 'https://x.test/v1', model: 'm1' }, budget: BUDGET,
        prompt: 'P', maxTokens: 100, timeoutMs: 5000, retries: 0,
        fetchImpl: async () => mockRes(200, okPayload('完整正文')),
        onDelta: async (chunk, info) => { seen.push({ chunk, info }); },
    });
    assert.equal(res.ok, true);
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0].chunk, { type: 'text-delta', text: '完整正文' });
    assert.equal(seen[0].info.attempt, 1);

    const thrown = [];
    const warn = console.warn;
    console.warn = (...args) => thrown.push(args);
    try {
        const res2 = await runHttpChat({
            channel: 'draft', config: { baseUrl: 'https://x.test/v1', model: 'm1' }, budget: BUDGET,
            prompt: 'P', maxTokens: 100, timeoutMs: 5000, retries: 0,
            fetchImpl: async () => mockRes(200, okPayload('正文二')),
            onDelta: async () => { throw new Error('UI 已卸载'); },
        });
        assert.equal(res2.ok, true, '回调抛错不应把已成功的模型结果变成失败');
        assert.equal(res2.text, '正文二');
        assert.equal(thrown.length, 1, '回调失败留一条告警，不静默');
    } finally {
        console.warn = warn;
    }
});

test('runHttpChat：无 key 不带 authorization 头；tokenCap=0 不传 max_tokens', async () => {
    let captured = null;
    await runHttpChat({
        channel: 'polish', config: { baseUrl: 'http://localhost:11434/v1', apiKey: '', model: 'qwen' }, budget: { maxTokens: 0, timeoutMs: 1000, retries: 0 },
        prompt: 'P',
        fetchImpl: async (url, init) => { captured = { init }; return mockRes(200, okPayload('正文')); },
        sleep: async () => {},
    });
    assert.equal(captured.init.headers.authorization, undefined, '本地 ollama 无凭证端点不塞空头');
    assert.equal(JSON.parse(captured.init.body).max_tokens, undefined);
});

test('runHttpChat：429 退避重试后成功（attempts=2）', async () => {
    let calls = 0;
    const res = await runHttpChat({
        channel: 'annotate', config: { baseUrl: 'https://x/v1', model: 'm1' }, budget: BUDGET,
        prompt: 'P',
        fetchImpl: async () => {
            calls += 1;
            return calls === 1 ? mockRes(429, 'rate limited') : mockRes(200, okPayload());
        },
        sleep: async () => {},
        rand: () => 0,
    });
    assert.equal(res.ok, true);
    assert.equal(res.attempts, 2);
    assert.equal(calls, 2);
});

test('runHttpChat：401 不重试直接失败；错误带人话 advice', async () => {
    let calls = 0;
    const res = await runHttpChat({
        channel: 'annotate', config: { baseUrl: 'https://x/v1', model: 'm1' }, budget: BUDGET,
        prompt: 'P',
        fetchImpl: async () => { calls += 1; return mockRes(401, 'bad key'); },
        sleep: async () => {},
    });
    assert.equal(res.ok, false);
    assert.equal(res.attempts, 1, '凭证错重试无意义');
    assert.equal(calls, 1);
    assert.equal(res.error.code, 'AUTH');
    assert.match(res.error.message, /凭证/);
});

test('runHttpChat：截断（finish=length）不重试——重试只会再截断', async () => {
    let calls = 0;
    const res = await runHttpChat({
        channel: 'annotate', config: { baseUrl: 'https://x/v1', model: 'm1' }, budget: BUDGET,
        prompt: 'P',
        fetchImpl: async () => { calls += 1; return mockRes(200, { choices: [{ message: { content: '半截' }, finish_reason: 'length' }] }); },
        sleep: async () => {},
    });
    assert.equal(res.ok, false);
    assert.equal(calls, 1, '截断不烧重试');
    assert.equal(res.error.code, 'TRUNCATED');
});

test('runHttpChat：网络错误（fetch 抛 FETCH_FAILED/ECONNREFUSED）走重试通道', async () => {
    let calls = 0;
    const res = await runHttpChat({
        channel: 'annotate', config: { baseUrl: 'https://x/v1', model: 'm1' }, budget: { maxTokens: 8, timeoutMs: 1000, retries: 1 },
        prompt: 'P',
        fetchImpl: async () => {
            calls += 1;
            if (calls === 1) {
                const err = new TypeError('fetch failed');
                err.cause = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
                throw err;
            }
            return mockRes(200, okPayload());
        },
        sleep: async () => {},
        rand: () => 0,
    });
    assert.equal(res.ok, true);
    assert.equal(res.attempts, 2, 'ECONNREFUSED 在可重试集合里，第二次成功');
});

test('runHttpChat：重试额度耗尽后如实报最后一次错误', async () => {
    const res = await runHttpChat({
        channel: 'annotate', config: { baseUrl: 'https://x/v1', model: 'm1' }, budget: { maxTokens: 8, timeoutMs: 1000, retries: 1 },
        prompt: 'P',
        fetchImpl: async () => mockRes(503, 'down'),
        sleep: async () => {},
        rand: () => 0,
    });
    assert.equal(res.ok, false);
    assert.equal(res.attempts, 2, 'retries=1 → 共两次');
    assert.equal(res.error.code, 'SERVER_ERROR');
});

test('runHttpChat：调用前已取消不发起请求', async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    const res = await runHttpChat({
        channel: 'annotate', config: { baseUrl: 'https://x/v1', model: 'm1' }, budget: BUDGET,
        prompt: 'P', signal: controller.signal,
        fetchImpl: async () => { calls += 1; return mockRes(200, okPayload()); },
        sleep: async () => {},
    });
    assert.equal(res.ok, false);
    assert.equal(res.error.code, 'ABORTED');
    assert.equal(calls, 0, '已取消的调用不烧请求');
});

// ── engine.js 集成：第三传输的优先级与可用性 ────────────────────────────────

function plainCtx() {
    // 无 llm / 无 subagents 的裸 ctx（MCP 独立模式的形状；readService 对 undefined 直接落空）
    return { logger: { warn() {}, info() {} } };
}

test('engine：无宿主服务 + engine.http → run 走 HTTP 传输，isAvailable=true', async () => {
    let calls = 0;
    const engine = createEngine({
        ctx: plainCtx(),
        config: { engine: { http: { baseUrl: 'https://x/v1', apiKey: '', model: 'm1' } } },
        fetchImpl: async () => { calls += 1; return mockRes(200, okPayload('码头 斗笠 夜会')); },
        sleep: async () => {},
    });
    assert.equal(engine.isAvailable(), true, 'BYO HTTP 算可用（annotate/expand/批量因此在 MCP 点亮）');
    const r = await engine.run('annotate', { system: 'S', prompt: 'P' });
    assert.equal(r.ok, true);
    assert.equal(r.text, '码头 斗笠 夜会');
    assert.equal(r.attempts, 1);
    assert.equal(calls, 1);
    assert.equal(r.route.provider, 'byo-http');
});

test('engine：优先级——宿主 llm 在场时 HTTP 永不接管', async () => {
    let httpCalls = 0;
    let llmCalls = 0;
    const engine = createEngine({
        // llm 直连路径需要默认路由（routeFor 的 default 来源）——替身镜像真机 ctx 形状
        ctx: { ...plainCtx(), agentDefaultModel: { provider: 'test-provider', model: 'test-model' }, llm: { stream() { llmCalls += 1; return (async function* () { yield { type: 'text-delta', index: 0, text: '宿主' }; })(); } } },
        config: { engine: { http: { baseUrl: 'https://x/v1', model: 'm1' } } },
        fetchImpl: async () => { httpCalls += 1; return mockRes(200, okPayload()); },
        sleep: async () => {},
    });
    const r = await engine.run('annotate', { system: 'S', prompt: 'P' });
    assert.equal(r.ok, true);
    assert.equal(llmCalls, 1, 'llm 直连优先');
    assert.equal(httpCalls, 0, 'HTTP 传输只兜底，不抢宿主通道');
    assert.notEqual(r.route.provider, 'byo-http');
});

test('engine：http 配了一半（缺 model）→ 装配期 fail-fast', () => {
    assert.throws(() => createEngine({
        ctx: plainCtx(),
        config: { engine: { http: { baseUrl: 'https://x/v1', model: '' } } },
    }), /baseUrl 与 model 同时配置/);
});

test('engine：未配置 http 且无宿主服务 → isAvailable=false，run 返回 ENGINE_UNAVAILABLE 且文案指引 BYO', async () => {
    const engine = createEngine({ ctx: plainCtx(), config: {} });
    assert.equal(engine.isAvailable(), false);
    const r = await engine.run('annotate', { system: 'S', prompt: 'P' });
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'ENGINE_UNAVAILABLE');
    assert.match(r.error.message, /NOVEL_FORGE_API_BASE/, '文案要指路 BYO 配置面（可发现性）');
});

test('runEmbeddings：config.dims>0 预先校验维度——响应维度不符判失败且不重试', async () => {
    let calls = 0;
    const r = await core.runEmbeddings({
        config: { baseUrl: 'https://x/v1', model: 'e1', dims: 4 },
        inputs: ['甲', '乙'],
        fetchImpl: async () => {
            calls += 1;
            return mockRes(200, {
                data: [{ index: 0, embedding: [1, 0] }, { index: 1, embedding: [0, 1] }],
            });
        },
        sleep: async () => {},
    });
    assert.equal(r.ok, false);
    assert.equal(r.failed, 2);
    assert.equal(calls, 1, 'DIM_MISMATCH 不重试');
    assert.equal(r.errors[0].error.code, 'DIM_MISMATCH');
});

// ── runEmbeddings：attempts 计数（M1 修复后的契约）────────────────────────────

test('runEmbeddings：attempts = 实际发出的 HTTP 请求次数（含重试，成功与失败路径）', async () => {
    // 成功路径：1 条 input，1 个批，无重试 → attempts=1
    const r1 = await core.runEmbeddings({
        config: { baseUrl: 'https://x/v1', model: 'e1' },
        inputs: ['甲'],
        fetchImpl: async () => mockRes(200, { data: [{ index: 0, embedding: [1, 0] }] }),
        sleep: async () => {},
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.attempts, 1, '成功路径 attempts=1（一个批一次请求）');

    // 429 可重试：retries=1 → 第一次 429，第二次成功 → attempts=2
    let calls429 = 0;
    const r2 = await core.runEmbeddings({
        config: { baseUrl: 'https://x/v1', model: 'e1' },
        inputs: ['甲'],
        retries: 1,
        fetchImpl: async () => {
            calls429 += 1;
            return calls429 === 1
                ? mockRes(429, { error: 'rate limited' })
                : mockRes(200, { data: [{ index: 0, embedding: [1, 0] }] });
        },
        sleep: async () => {},
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.attempts, 2, '429 重试后成功：attempts=2');
    assert.equal(calls429, 2);

    // 400 不可重试：attempts=1（直接失败）
    const r3 = await core.runEmbeddings({
        config: { baseUrl: 'https://x/v1', model: 'e1' },
        inputs: ['甲'],
        fetchImpl: async () => mockRes(400, { error: 'bad request' }),
        sleep: async () => {},
    });
    assert.equal(r3.ok, false);
    assert.equal(r3.attempts, 1, '400 不重试：attempts=1');
});

test('runEmbeddings：多批全失败时 attempts 累加（每批各自 retries 次）', async () => {
    // 3 条 input，batchSize=1 → 3 个批，每批 1 次 500（可重试，retries=1 → 每批 2 次请求）
    let total = 0;
    const r = await core.runEmbeddings({
        config: { baseUrl: 'https://x/v1', model: 'e1' },
        inputs: ['a', 'b', 'c'],
        batchSize: 1,
        retries: 1,
        fetchImpl: async () => {
            total += 1;
            return mockRes(500, { error: 'server error' });
        },
        sleep: async () => {},
    });
    assert.equal(r.ok, false);
    assert.equal(r.failed, 3);
    assert.equal(r.attempts, 6, '3 批 × 2 次/批 = 6 次请求');
    assert.equal(total, 6);
});

test('非 2xx 错误体读取有界：content-length 超限时不读响应体，detail 为空', async () => {
    const header = (limit) => ({ get: (name) => (String(name).toLowerCase() === 'content-length' ? String(limit) : null) });
    let chatReads = 0;
    const chatRes = {
        ok: false, status: 500, headers: header(core.MAX_CHAT_RESPONSE_BYTES + 1),
        text: async () => { chatReads += 1; return 'x'.repeat(1000); },
        body: { getReader() { chatReads += 1; return { read: async () => ({ done: true }), cancel: async () => {} }; } },
    };
    const r = await runHttpChat({
        channel: 'annotate', config: { baseUrl: 'https://x/v1', model: 'm1' }, budget: BUDGET,
        prompt: 'P', retries: 0, fetchImpl: async () => chatRes, sleep: async () => {},
    });
    assert.equal(r.ok, false);
    assert.equal(r.error.detail, '');
    assert.equal(chatReads, 0, '超限错误体未读取');
    let embedReads = 0;
    const embRes = {
        ok: false, status: 500, headers: header(core.MAX_EMBEDDING_RESPONSE_BYTES + 1),
        text: async () => { embedReads += 1; return 'x'; },
    };
    const r2 = await core.runEmbeddings({
        config: { baseUrl: 'https://x/v1', model: 'e1' }, inputs: ['a'], retries: 0,
        fetchImpl: async () => embRes, sleep: async () => {},
    });
    assert.equal(r2.ok, false);
    assert.equal(r2.errors[0].error.detail, '');
    assert.equal(embedReads, 0, '嵌入错误体同样有界');
});

// ── 坏 baseUrl 的两条防线：传输层不抛（契约） + 装配期 fail-fast ──────────────

test('runHttpChat：坏 baseUrl 返回结构化 BAD_BASE_URL——兑现「@returns 不抛」契约', async () => {
    let called = false;
    const res = await runHttpChat({
        channel: 'annotate', config: { baseUrl: 'api.example.com/v1', model: 'm1' }, budget: BUDGET,
        prompt: 'P',
        fetchImpl: async () => { called = true; return mockRes(200, okPayload()); },
        sleep: async () => {},
    });
    assert.equal(res.ok, false, '坏地址要走结构化失败，不许裸异常炸穿调用方');
    assert.equal(res.error.code, 'BAD_BASE_URL');
    assert.equal(res.attempts, 0);
    assert.equal(called, false, '坏地址不该发出请求');
    assert.match(res.error.message, /http/, '错误信息要指明协议要求');
    assert.match(res.error.advice, /baseUrl/, 'advice 要指路修哪里');
});

test('apply：engine.http.baseUrl 协议坏 → 装配期 fail-fast（不等第一次旁路工序才炸）', async () => {
    const { apply } = await import('../lib/index.js');
    const ctx = {
        emit() {},
        logger: { info() {}, warn() {} },
        tools: { register() {} },
        systemPrompt: { section() {} },
        inject: (_d, fn) => fn(ctx),
        effect: (fn) => fn(),
        webServer: { register: () => () => {} },
    };
    // 与 search.embedding 同一条纪律：半配/坏协议在 apply 期就拒，坏地址 boot 期可见
    assert.throws(() => apply(ctx, {
        minChapterChars: 300, maxChapterChars: 5000, contextBudgetChars: 4000,
        scanTopK: 8, repetitionWindow: 10, skipPresetDeploy: true,
        engine: { http: { baseUrl: 'ftp://x/v1', model: 'm1' } },
    }), /http/, '坏协议要在装配期被拒');
    // 合法协议放行（对照组：上面的 throws 不是因为 apply 本身必炸）
    apply(ctx, {
        minChapterChars: 300, maxChapterChars: 5000, contextBudgetChars: 4000,
        scanTopK: 8, repetitionWindow: 10, skipPresetDeploy: true,
        engine: { http: { baseUrl: 'https://x/v1', model: 'm1' } },
    });
});

test('runEmbeddings：坏 baseUrl 返回结构化 BAD_BASE_URL——兑现「@returns 不抛」契约', async () => {
    let called = false;
    let threw = null;
    let res;
    try {
        res = await core.runEmbeddings({
            config: { baseUrl: 'api.example.com/v1', model: 'e1' },
            inputs: ['甲', '乙'],
            fetchImpl: async () => { called = true; return mockRes(200, { data: [] }); },
            sleep: async () => {},
        });
    } catch (error) { threw = error; }
    assert.equal(threw, null, '坏地址不许裸抛');
    assert.equal(res.ok, false);
    assert.equal(res.failed, 2);
    assert.equal(res.vectors.length, 2);
    assert.equal(res.errors[0].error.code, 'BAD_BASE_URL');
    assert.equal(called, false);
});

test('runEmbeddings：空串输入保留占位，不把后面文本的向量前移（静默错配回归）', async () => {
    const seen = [];
    const r = await core.runEmbeddings({
        config: { baseUrl: 'https://x/v1', model: 'e1' },
        inputs: ['', '乙'],
        fetchImpl: async (_url, init) => {
            seen.push(JSON.parse(init.body).input);
            return mockRes(200, { data: [{ index: 0, embedding: [0.5, 0.5] }] });
        },
        sleep: async () => {},
    });
    assert.deepEqual(seen, [['乙']], '空串不送端点');
    assert.equal(r.vectors.length, 2, '结果与输入等长');
    assert.equal(r.vectors[0], null, '空串位置是 null，不是别的文本的向量');
    assert.deepEqual(r.vectors[1], [0.5, 0.5], '「乙」的向量落在下标 1');
    assert.equal(r.failed, 1);
});
