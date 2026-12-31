// lib/engine-http.js — BYO 直连 HTTP 传输（第三传输，OpenAI 兼容 /chat/completions）。
//
// 定位：宿主 llm / subagents 都不可用时（MCP 独立模式：Claude Desktop / Cursor）
// 引擎的模型来源。宿主通道不受影响——有 llm 服务时永远优先走宿主路由（零配置不变）。
//
// 为什么收在这里：engine.js 是宿主装配层（cordis 服务解析），本文件是「裸 HTTP 到
// OpenAI 兼容端点」的传输实现。**纯函数在 engine-http-core.js**（请求体/响应解析/
// 状态码映射/env 解析），传输（runHttpChat / runEmbeddings，fetch 可注入）留在本文件——
// 与 engine-core/engine.js 的拆分同款：纯函数可在纯 node 下单测，IO 只发生在传输函数里。
//
// 本文件 re-export engine-http-core.js 的全部纯函数：**现有 import 一行不用改**
// （`from './engine-http.js'` 照旧拿得到所有名字），调用方零改动。
//
// 非流式（stream:false）：旁路工序的输出量级是标签/扩写词/整章，一次响应即可；
// onDelta 无流式增量：HTTP 非流式路径在完整文本返回后补发一次 {type:'text-delta',text}（结果一次性返回）。
//
// 环境变量（MCP 通道；server.mjs 读入、经 buildStandaloneTools 传给 apply）：
//   NOVEL_FORGE_API_BASE  如 https://api.deepseek.com/v1 或 http://localhost:11434/v1
//                         （含版本段，不带 /chat/completions 尾）
//   NOVEL_FORGE_API_KEY  可选——本地 ollama 等无需凭证的端点可不配
//   NOVEL_FORGE_MODEL    如 deepseek-chat（通道级 provider/model 覆写在 HTTP 模式
//                        不生效——provider 概念不属于这条传输，model 单一来源）

import { deadline, retryDelayMs, RETRYABLE_FAILURE_CODES, describeEngineError } from './engine-core.js';

// 纯函数区在 engine-http-core.js（零 IO，可单测）；这里原样转出去，调用方零改动。
// ⚠️ `export *` 只**转出**，不会把名字引进本模块作用域——传输函数要直接调用它们，
// 所以下面必须**显式 import**（漏了就是运行时 ReferenceError）。
import {
    chatEndpoint, buildChatBody, parseChatResponse, mapHttpStatus,
    embeddingsEndpoint, buildEmbeddingsBody, parseEmbeddingsResponse,
} from './engine-http-core.js';

export * from './engine-http-core.js';

// ── 传输层（IO 在这里：fetch 可注入，重试循环与 engine.run 同语义）────────────

/**
 * 响应体大小上限：端点被攻陷/配置错误时，超大响应不许整包进内存再 JSON.parse。
 * content-length 先判，流式读取累计超限即取消；无流的替身退化为 text() 后判长。
 * 超限抛带 code='RESPONSE_TOO_LARGE' 的错误，调用方归一为不可重试判定。
 */
export const MAX_CHAT_RESPONSE_BYTES = 8 * 1024 * 1024;
export const MAX_EMBEDDING_RESPONSE_BYTES = 32 * 1024 * 1024;
export async function readCappedText(res, maxBytes) {
    const declared = Number(res?.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
        const error = new Error(`响应体 ${declared} 字节超出上限 ${maxBytes}——端点返回异常，已拒绝读取`);
        error.code = 'RESPONSE_TOO_LARGE';
        throw error;
    }
    const reader = res?.body?.getReader?.();
    if (!reader) {
        const text = await res.text();
        if (new TextEncoder().encode(text).length > maxBytes) {
            const error = new Error(`响应体超出上限 ${maxBytes} 字节——端点返回异常，已拒绝解析`);
            error.code = 'RESPONSE_TOO_LARGE';
            throw error;
        }
        return text;
    }
    const chunks = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value?.byteLength ?? 0;
        if (total > maxBytes) {
            try { await reader.cancel(); } catch { /* 已超限，取消失败不掩盖主错误 */ }
            const error = new Error(`响应体超出上限 ${maxBytes} 字节——端点返回异常，已中断读取`);
            error.code = 'RESPONSE_TOO_LARGE';
            throw error;
        }
        chunks.push(value);
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength; }
    return new TextDecoder().decode(merged);
}

/** 非 2xx 错误体的有界读取：同样走上限，超限/读失败只返回空串（错误摘要不因响应体巨大而吃内存）。 */
async function readErrorDetail(res, maxBytes) {
    try {
        return (await readCappedText(res, maxBytes)).slice(0, 200);
    } catch {
        return '';
    }
}

function verdictOf(error) {
    if (error?.code === 'RESPONSE_TOO_LARGE') {
        return {
            code: 'RESPONSE_TOO_LARGE', retryable: false,
            message: String(error.message ?? error),
            advice: '检查 engine.http.baseUrl 是否指对了端点；正常模型响应远小于上限',
        };
    }
    const causeCode = error?.cause?.code !== undefined ? String(error.cause.code) : '';
    return describeEngineError(causeCode !== '' ? { code: causeCode, message: error.message } : error);
}

/**
 * 跑一次 BYO HTTP 调用。重试/超时/取消语义与 engine.run 的 llm 直连路径对齐：
 * 瞬时码（RETRYABLE_FAILURE_CODES + ENGINE_TIMEOUT）退避重试；截断/取消/凭证类不重试。
 * onDelta（可选）：HTTP 非流式路径下在完整文本返回后补发一次（与 StreamCollector
 * 的逐字增量相比是已知退化；调用方若挂了逐字 UI 也不会崩——缺省 null 则静默忽略）。
 * @returns 不抛——{ok, text, finishKind, usage, attempts, route, error?}
 */
export async function runHttpChat({
    channel, config, budget,
    system, prompt, maxTokens, timeoutMs, retries, signal,
    fetchImpl = globalThis.fetch, sleep = null, rand = Math.random, onDelta = null,
} = {}) {
    const wait = sleep ?? ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));
    // chatEndpoint 对坏 baseUrl 会抛——而本函数承诺「不抛」（见上）。装配期已 fail-fast
    // （apply / MCP env 启动校验），这里是兜底：漏网的坏地址也变成结构化失败，不让它以
    // 裸异常炸穿调用方（engine.run 的各调用点并非都包了 try）。
    let endpoint;
    try {
        endpoint = chatEndpoint(config?.baseUrl);
    } catch (error) {
        return {
            ok: false, attempts: 0,
            route: { provider: 'byo-http', model: String(config?.model ?? ''), source: 'byo-http' },
            error: {
                code: 'BAD_BASE_URL',
                message: String(error?.message ?? error),
                advice: '修 engine.http.baseUrl（须以 http:// 或 https:// 开头，含版本段，不带 /chat/completions 尾）',
            },
        };
    }
    // 模型单一来源：HTTP 传输不做通道级 provider/model 覆写（provider 概念不属于这条线）
    const model = String(config?.model ?? '');
    const tokenCap = Number.isInteger(maxTokens) && maxTokens > 0 ? maxTokens : budget.maxTokens;
    const limitMs = Number.isInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : budget.timeoutMs;
    const maxRetries = Number.isInteger(retries) && retries >= 0 ? retries : budget.retries;
    const route = { provider: 'byo-http', model, source: 'byo-http' };
    const body = JSON.stringify(buildChatBody({ model, system, prompt, maxTokens: tokenCap }));

    for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
        if (signal?.aborted === true) {
            return { ok: false, attempts: attempt, route, error: { code: 'ABORTED', message: '调用前已被取消', advice: '重新发起即可' } };
        }
        const call = deadline(signal, limitMs, 'ENGINE_TIMEOUT');
        let verdict = null;
        let text = null;
        let finishKind = null;
        let usage = null;
        try {
            const res = await fetchImpl(endpoint, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    ...(config?.apiKey !== undefined && config?.apiKey !== '' ? { authorization: `Bearer ${config.apiKey}` } : {}),
                },
                body,
                signal: call.signal,
            });
            if (!res.ok) {
                const detail = await readErrorDetail(res, MAX_CHAT_RESPONSE_BYTES);
                const mapped = mapHttpStatus(res.status);
                verdict = { ...mapped, detail };
            } else {
                const payload = JSON.parse(await readCappedText(res, MAX_CHAT_RESPONSE_BYTES));
                const parsed = parseChatResponse(payload);
                if (!parsed.ok) verdict = parsed;
                else { text = parsed.text; finishKind = parsed.finishKind; usage = parsed.usage; }
            }
        } catch (error) {
            if (signal?.aborted === true) {
                return { ok: false, attempts: attempt, route, error: { code: 'ABORTED', message: '用户取消了本次调用', advice: '重新发起即可' } };
            }
            // fetch 的网络错误把真实码藏在 cause（ECONNREFUSED/ENOTFOUND…）——提上来才进对的重试分类
            verdict = verdictOf(error);
        } finally {
            call.dispose();
        }

        if (verdict === null) {
            // onDelta 在 HTTP 非流式路径下补发一次（调用方可选；与 llm 直连的逐字
            // 增量相比是已知退化——结果一次性返回，文档已写清）。块形状须与 llm 直连
            // 路径一致（{type:'text-delta',text}：逐字 UI/恢复记录器都认这个契约），
            // 回调自身抛错不吃掉已成功返回的模型结果（本函数承诺不抛）。
            if (typeof onDelta === 'function') {
                try {
                    await onDelta({ type: 'text-delta', text }, { attempt, text });
                } catch (error) {
                    console.warn('[novel-forge] onDelta 回调失败（不影响本次调用）:', error?.message ?? error);
                }
            }
            return { ok: true, text, finishKind, usage, attempts: attempt, route };
        }
        // 上游取消不重试；超时单独放行（与 engine.run 同款：ENGINE_TIMEOUT 视为瞬时）
        if (signal?.aborted === true) {
            return { ok: false, attempts: attempt, route, error: { code: 'ABORTED', message: '用户取消了本次调用', advice: '重新发起即可' } };
        }
        // 上游取消不重试；可重试判定三路并集：HTTP/解析层自带的 retryable 标记、
        // 错误码集合（describeEngineError 映射的网络码不带标记）、超时（与 engine.run 同款）
        const retryable = verdict.retryable === true
            || RETRYABLE_FAILURE_CODES.has(verdict.code)
            || verdict.code === 'ENGINE_TIMEOUT';
        if (!retryable || attempt > maxRetries) {
            return { ok: false, attempts: attempt, route, error: verdict };
        }
        await wait(retryDelayMs(attempt, { rand }));
    }
    return { ok: false, attempts: maxRetries + 1, route, error: { code: 'ENGINE_FAILURE', message: '未预期的失败', advice: '' } };
}

/**
 * 批量嵌入（检索向量层）。与 runHttpChat 同款重试语义；**批级失败只跳过不抛**——
 * 索引是派生物，嵌入失败绝不阻断 build，失败的块下次 build 按指纹重试。
 * 批内维度以首个成功批为准：后续批次维度漂移判 DIM_MISMATCH（不重试——重试只会再漂）。
 *
 * @returns 不抛——{ok, vectors: (number[]|null)[], dims, failed, errors, attempts, route}
 *   vectors[i] === null 表示该输入嵌入失败（调用方跳过并留痕）；ok = failed === 0。
 *   attempts = 实际发出的 HTTP 请求次数（含重试），调用方可据此判断限流压力。
 */
export async function runEmbeddings({
    config, inputs, batchSize = 16, timeoutMs = 60000, retries = 2, signal,
    fetchImpl = globalThis.fetch, sleep = null, rand = Math.random,
} = {}) {
    const wait = sleep ?? ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));
    const model = String(config?.model ?? '');
    const route = { provider: 'byo-http', model, source: 'byo-http:embeddings' };
    const rawInputs = (Array.isArray(inputs) ? inputs : []).map((t) => String(t ?? ''));
    if (rawInputs.length === 0) {
        return { ok: true, vectors: [], dims: 0, failed: 0, errors: [], attempts: 0, route };
    }
    // 坏 baseUrl 不裸抛（与 runHttpChat 同款「@returns 不抛」契约）：结构化失败
    let endpoint;
    try {
        endpoint = embeddingsEndpoint(config?.baseUrl);
    } catch (error) {
        return {
            ok: false, vectors: rawInputs.map(() => null), dims: 0, failed: rawInputs.length, attempts: 0, route,
            errors: [{
                start: 0, count: rawInputs.length,
                error: {
                    code: 'BAD_BASE_URL',
                    message: String(error?.message ?? error),
                    advice: '修 search.embedding.baseUrl（须以 http:// 或 https:// 开头，含版本段，不带 /embeddings 尾）',
                    retryable: false,
                },
            }],
        };
    }
    // 保位过滤：空串条目不送端点（buildEmbeddingsBody 拒绝空串），但它在结果里保留 null 占位——
    // 直接 filter 会把后面文本的向量挪到前面（静默把向量挂到别的文本上）。
    const positions = [];
    const list = [];
    for (let i = 0; i < rawInputs.length; i += 1) {
        if (rawInputs[i] !== '') { positions.push(i); list.push(rawInputs[i]); }
    }
    if (list.length === 0) {
        return {
            ok: false, vectors: rawInputs.map(() => null), dims: 0, failed: rawInputs.length, attempts: 0, route,
            errors: [{
                start: 0, count: rawInputs.length,
                error: { code: 'INVALID_REQUEST', message: '嵌入输入全是空串', advice: '跳过空文本再嵌入', retryable: false },
            }],
        };
    }
    const maxRetries = Number.isInteger(retries) && retries >= 0 ? retries : 2;
    const limitMs = Number.isInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : 60000;
    const size = Number.isInteger(batchSize) && batchSize >= 1 ? batchSize : 16;
    const vectors = new Array(rawInputs.length).fill(null);
    const errors = [];
    // search.embedding.dims>0 = 预先校验维度（=0 以响应为准）：首维不符由
    // parseEmbeddingsResponse 报 DIM_MISMATCH 且不重试，别把错维向量写进缓存后每次重嵌。
    let dims = Number.isInteger(config?.dims) && config.dims > 0 ? config.dims : 0;
    // attempts 在外层闭包里累加（runBatch 每次 fetch 前自增）；
    // 失败路径把当时快照带在 verdict 里透传，成功路径靠闭包变量透传。
    let attempts = 0;

    /**
     * 一个批次的重试循环；成功返回向量数组，失败返回错误判定（对齐 runHttpChat 的分类）。
     * 成功时 got 透传 parseEmbeddingsResponse 结果（不含 attempts——调用方读外层闭包）；
     * 失败时 verdict 带 attempts 快照。
     */
    const runBatch = async (batch) => {
        const body = JSON.stringify(buildEmbeddingsBody({ model, input: batch }));
        for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
            if (signal?.aborted === true) {
                return { code: 'ABORTED', message: '调用前已被取消', advice: '重新发起即可', attempts };
            }
            attempts += 1;
            const call = deadline(signal, limitMs, 'ENGINE_TIMEOUT');
            let verdict = null;
            let got = null;
            try {
                const res = await fetchImpl(endpoint, {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/json',
                        ...(config?.apiKey !== undefined && config?.apiKey !== '' ? { authorization: `Bearer ${config.apiKey}` } : {}),
                    },
                    body,
                    signal: call.signal,
                });
                if (!res.ok) {
                    const detail = await readErrorDetail(res, MAX_EMBEDDING_RESPONSE_BYTES);
                    verdict = { ...mapHttpStatus(res.status), detail };
                } else {
                    const parsed = parseEmbeddingsResponse(JSON.parse(await readCappedText(res, MAX_EMBEDDING_RESPONSE_BYTES)), { expectedCount: batch.length, expectedDims: dims });
                    if (!parsed.ok) verdict = parsed;
                    else got = parsed;
                }
            } catch (error) {
                if (signal?.aborted === true) {
                    return { code: 'ABORTED', message: '用户取消了本次调用', advice: '重新发起即可' };
                }
                verdict = verdictOf(error);
            } finally {
                call.dispose();
            }
            if (got !== null) return got;
            if (signal?.aborted === true) {
                return { code: 'ABORTED', message: '用户取消了本次调用', advice: '重新发起即可', attempts };
            }
            const retryable = verdict.retryable === true
                || RETRYABLE_FAILURE_CODES.has(verdict.code)
                || verdict.code === 'ENGINE_TIMEOUT';
            if (!retryable || attempt > maxRetries) return { ...verdict, attempts };
            await wait(retryDelayMs(attempt, { rand }));
        }
        return { code: 'ENGINE_FAILURE', message: '未预期的失败', advice: '', attempts };
    };

    for (let start = 0; start < list.length; start += size) {
        const batch = list.slice(start, start + size);
        const r = await runBatch(batch);
        if (Array.isArray(r?.vectors)) {
            for (let i = 0; i < r.vectors.length; i += 1) vectors[positions[start + i]] = r.vectors[i];
            if (dims === 0) dims = r.dims;
        } else {
            errors.push({ start: positions[start], count: batch.length, error: r });
        }
    }
    const failed = vectors.filter((v) => v === null).length;
    return { ok: failed === 0, vectors, dims, failed, errors, attempts, route };
}
