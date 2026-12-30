// lib/engine-http-core.js — BYO 直连 HTTP 的**纯函数区**（零 IO，可单测）。
//
// 为什么要拆：engine.js 是宿主装配层，engine-http.js 是传输层；纯逻辑与传输混在
// 一个文件时，纯函数没法在纯 node 下直测（要先 mock fetch），改一处传输代码
// 就可能碰坏请求体形状。本文件收全部纯函数（端点规范化 / 请求体 / 响应解析 /
// 状态码映射 / env 解析），**不 import 任何 IO**——node --test 直接测。
//
// 传输层在 lib/engine-http.js，它 re-export 本文件的全部纯函数：
// **现有 import 一行不用改**（`from './engine-http.js'` 照旧拿得到所有名字）。
//
// 纪律（同 engine-core.js）：纯函数区不许出现 fetch / fs / 计时器。

/**
 * 规范化端点：baseUrl（含版本段）→ /chat/completions 完整 URL。
 * 尾斜杠容忍；协议必须是 http(s)——防 file:/data: 等怪协议被 fetch 当本地资源。
 */
export function chatEndpoint(baseUrl) {
    const raw = String(baseUrl ?? '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//.test(raw)) {
        throw new Error(`engine.http.baseUrl 必须以 http:// 或 https:// 开头（当前 ${JSON.stringify(String(baseUrl ?? ''))}）`);
    }
    return `${raw}/chat/completions`;
}

/** 请求体（OpenAI 兼容形状）。maxTokens ≤ 0 = 不传，provider 用自己的默认上限。 */
export function buildChatBody({ model, system, prompt, maxTokens }) {
    return {
        model: String(model ?? ''),
        stream: false,
        messages: [
            ...(system !== undefined && system !== null && String(system) !== ''
                ? [{ role: 'system', content: String(system) }] : []),
            { role: 'user', content: String(prompt ?? '') },
        ],
        ...(Number.isInteger(maxTokens) && maxTokens > 0 ? { max_tokens: maxTokens } : {}),
    };
}

/**
 * OpenAI 响应 → 引擎 run 的返回形状（不抛）。
 * content 兼容 string 与 content parts 数组（{type:'text',text}）；reasoning_content
 * （推理模型附带的思考链）不算正文——与 StreamCollector「推理块不计入 text」同口径。
 * @returns {ok:true, text, finishKind, usage} | {ok:false, code, message, advice, retryable}
 */
export function parseChatResponse(payload) {
    if (payload === null || typeof payload !== 'object' || !Array.isArray(payload.choices)) {
        return { ok: false, code: 'PROVIDER_ERROR', retryable: false,
            message: '响应不是 OpenAI 兼容形状（缺 choices 数组）',
            advice: '确认 baseUrl 指向 OpenAI 兼容端点（…/v1），而不是模型厂商的其它 API 形状' };
    }
    const choice = payload.choices[0] ?? null;
    if (choice === null || typeof choice !== 'object') {
        return { ok: false, code: 'EMPTY_RESPONSE', retryable: true,
            message: '响应 choices 为空', advice: '重发一次；若稳定复现，查端点文档' };
    }
    // 结束原因缺省按 stop 处理（对齐 StreamCollector 的兜底口径）
    const finish = String(choice.finish_reason ?? 'stop');
    if (finish === 'length') {
        return { ok: false, code: 'TRUNCATED', retryable: false,
            message: '模型输出达到 max_tokens 被截断——重试只会再截断一次',
            advice: '调高该通道的 maxTokens 或把任务拆小（分批润色/分段起草）' };
    }
    if (finish === 'tool_calls') {
        return { ok: false, code: 'TOOL_CALLS', retryable: false,
            message: '模型在纯文本工序里请求调用工具（跑偏了）',
            advice: '重发一次；若稳定复现，说明提示词里混进了工具调用指令' };
    }
    if (finish === 'content_filter') {
        return { ok: false, code: 'CONTENT_FILTERED', retryable: false,
            message: '输出被 provider 的内容策略拦截', advice: '换个说法重发，或换 provider' };
    }
    const raw = choice.message?.content;
    const text = typeof raw === 'string' ? raw
        : Array.isArray(raw) ? raw.map((b) => (typeof b === 'string' ? b : b?.type === 'text' ? String(b.text ?? '') : '')).join('')
            : '';
    if (text.trim() === '') {
        return { ok: false, code: 'EMPTY_RESPONSE', retryable: true,
            message: '模型返回了空内容', advice: '重发一次；若稳定复现，缩短提示词或换模型' };
    }
    // usage 原样透传（plain JSON 数值——lossless 安全）
    const usage = (payload.usage !== null && typeof payload.usage === 'object' && !Array.isArray(payload.usage))
        ? payload.usage : null;
    return { ok: true, text, finishKind: finish === 'stop' ? 'stop' : finish, usage };
}

/** HTTP 状态码 → 错误判定（可重试性对齐 RETRYABLE_FAILURE_CODES 的口径）。 */
export function mapHttpStatus(status) {
    if (status === 429) return { code: 'RATE_LIMIT', retryable: true, message: '触发限流', advice: '稍后重试；并发起草请降到 1–2' };
    if (status === 401 || status === 403) return { code: 'AUTH', retryable: false, message: '凭证无效', advice: '检查 NOVEL_FORGE_API_KEY / engine.http.apiKey——被端点拒绝了' };
    if (status === 404) return { code: 'NO_ADAPTER', retryable: false, message: '端点不存在', advice: '确认 baseUrl 含版本段（如 …/v1）——完整 URL 应是 …/v1/chat/completions' };
    if (status === 400 || status === 422) return { code: 'INVALID_REQUEST', retryable: false, message: '请求被端点拒绝（400/422）', advice: '检查 model 名与参数形状是否符合该端点' };
    if (status >= 500) return { code: 'SERVER_ERROR', retryable: true, message: `端点服务错误（${status}）`, advice: '可重试的瞬时故障' };
    return { code: 'PROVIDER_ERROR', retryable: false, message: `端点返回 ${status}`, advice: '这类错误重试无意义，先查端点状态' };
}

/**
 * 环境变量 → HTTP 配置（纯函数，env 可注入）。三缺二报错（fail-fast），全缺 = 不启用。
 * @returns {{ config: {baseUrl, apiKey, model} | null, error: string | null }}
 */
export function httpConfigFromEnv(env = {}) {
    const baseUrl = String(env.NOVEL_FORGE_API_BASE ?? '').trim();
    const apiKey = String(env.NOVEL_FORGE_API_KEY ?? '').trim();
    const model = String(env.NOVEL_FORGE_MODEL ?? '').trim();
    if (baseUrl === '' && model === '' && apiKey === '') return { config: null, error: null };
    const missing = [baseUrl === '' ? 'NOVEL_FORGE_API_BASE' : '', model === '' ? 'NOVEL_FORGE_MODEL' : ''].filter(Boolean);
    if (missing.length > 0) {
        return { config: null, error: `BYO 引擎需要 ${missing.join(' 与 ')}（与已设置的变量配套；NOVEL_FORGE_API_KEY 可选）` };
    }
    try {
        chatEndpoint(baseUrl); // 协议校验提前到启动期（fail-fast），别等第一次调用才炸
    } catch (error) {
        return { config: null, error: String(error.message ?? error) };
    }
    return { config: { baseUrl, apiKey, model }, error: null };
}

// ── Embeddings 通道（检索向量层；纯函数部分）────────────────────────────────
//
// 为什么收在这里：/v1/embeddings 与 /v1/chat/completions 是同一 provider 的兄弟端点——
// 错误形状、凭证头、重试语义全部同构，收在一起才不会抄出第二套「状态码映射/重试循环」。
// 唯一消费者是检索向量层（index.db 的 vec 表，fp 缓存回填）。
//
// 不占 engine 七通道：embedding 是检索基建，不是创作工序（没有 channel 预算/路由概念）。
// 配置挂在 search.embedding（宿主旋钮）；MCP 通道走独立环境变量
// NOVEL_FORGE_EMBED_BASE / NOVEL_FORGE_EMBED_KEY / NOVEL_FORGE_EMBED_MODEL
// （embedHttpFromEnv 读入，server.mjs fail-fast 后经 opts.embedHttp 转发）。

/** 规范化嵌入端点：baseUrl（含版本段）→ /embeddings 完整 URL。协议校验与 chat 同口径。 */
export function embeddingsEndpoint(baseUrl) {
    const raw = String(baseUrl ?? '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//.test(raw)) {
        throw new Error(`search.embedding.baseUrl 必须以 http:// 或 https:// 开头（当前 ${JSON.stringify(String(baseUrl ?? ''))}）`);
    }
    return `${raw}/embeddings`;
}

/** 嵌入请求体（OpenAI 兼容形状）：{model, input: string[]}。空输入/空串条目直接拒绝。 */
export function buildEmbeddingsBody({ model, input }) {
    const inputs = (Array.isArray(input) ? input : []).map((t) => String(t ?? ''));
    if (inputs.length === 0 || inputs.some((t) => t === '')) {
        throw new Error('嵌入请求的 input 必须是非空字符串数组');
    }
    return { model: String(model ?? ''), input: inputs };
}

/**
 * OpenAI /embeddings 响应 → 向量数组（不抛）。
 * 按 data[].index 排序对齐请求顺序；向量长度必须全批一致（与 expectedDims 比对，
 * 传入则不一致即错——不同批次维度漂移说明换了模型，绝不能混进同一张 vec 表）。
 * @returns {ok:true, vectors: number[][], dims} | {ok:false, code, message, advice, retryable}
 */
export function parseEmbeddingsResponse(payload, { expectedCount, expectedDims = 0 } = {}) {
    if (payload === null || typeof payload !== 'object' || !Array.isArray(payload.data)) {
        return { ok: false, code: 'PROVIDER_ERROR', retryable: false,
            message: '嵌入响应不是 OpenAI 兼容形状（缺 data 数组）',
            advice: '确认 baseUrl 指向 OpenAI 兼容端点（…/v1）的 /embeddings' };
    }
    if (payload.data.length !== expectedCount) {
        return { ok: false, code: 'INVALID_RESPONSE', retryable: false,
            message: `嵌入响应条数与请求不符（请求 ${expectedCount}，返回 ${payload.data.length}）`,
            advice: '重发一次；若稳定复现，查端点文档对 batch 输入的支持' };
    }
    const sorted = [...payload.data].sort((a, b) => Number(a?.index ?? 0) - Number(b?.index ?? 0));
    const vectors = [];
    let dims = 0;
    for (const item of sorted) {
        const emb = item?.embedding;
        if (!Array.isArray(emb) || emb.length === 0 || !emb.every((x) => Number.isFinite(x))) {
            return { ok: false, code: 'INVALID_RESPONSE', retryable: false,
                message: '嵌入响应里有缺失或非有限数值的向量',
                advice: '重发一次；若稳定复现，换端点或换模型' };
        }
        if (dims === 0) dims = emb.length;
        if (emb.length !== dims || (expectedDims > 0 && emb.length !== expectedDims)) {
            return { ok: false, code: 'DIM_MISMATCH', retryable: false,
                message: `嵌入维度不一致（批内出现 ${emb.length}，期望 ${dims > 0 ? dims : expectedDims}）`,
                advice: '向量必须同维度才可比——确认 model 与 dims 配置指向同一个嵌入模型' };
        }
        vectors.push(emb);
    }
    return { ok: true, vectors, dims };
}

/**
 * 环境变量 → 嵌入配置（纯函数，env 可注入）。三缺二报错（fail-fast），全缺 = 不启用。
 * 与 httpConfigFromEnv 同款纪律：配了一半宁可拒绝启动。
 */
export function embedHttpFromEnv(env = {}) {
    const baseUrl = String(env.NOVEL_FORGE_EMBED_BASE ?? '').trim();
    const apiKey = String(env.NOVEL_FORGE_EMBED_KEY ?? '').trim();
    const model = String(env.NOVEL_FORGE_EMBED_MODEL ?? '').trim();
    if (baseUrl === '' && model === '' && apiKey === '') return { config: null, error: null };
    const missing = [baseUrl === '' ? 'NOVEL_FORGE_EMBED_BASE' : '', model === '' ? 'NOVEL_FORGE_EMBED_MODEL' : ''].filter(Boolean);
    if (missing.length > 0) {
        return { config: null, error: `检索向量层需要 ${missing.join(' 与 ')}（与已设置的变量配套；NOVEL_FORGE_EMBED_KEY 可选）` };
    }
    try {
        embeddingsEndpoint(baseUrl);
    } catch (error) {
        return { config: null, error: String(error.message ?? error) };
    }
    return { config: { baseUrl, apiKey, model, dims: 0 }, error: null };
}

/**
 * 插件配置 → 嵌入客户端配置（纯函数）。enabled 关 / 半配 → null（现状不阻断，词法档照常）。
 * dims ≤ 0 = 不预先校验维度（以响应为准；vec 表按 dim 列判定陈旧）。
 */
export function embedConfigFromSearch(config) {
    const e = config?.search?.embedding;
    if (e?.enabled !== true) return null;
    const baseUrl = String(e.baseUrl ?? '').trim();
    const model = String(e.model ?? '').trim();
    if (baseUrl === '' || model === '') return null;
    return {
        baseUrl,
        apiKey: String(e.apiKey ?? ''),
        model,
        dims: Number.isInteger(e.dims) && e.dims > 0 ? e.dims : 0,
    };
}
