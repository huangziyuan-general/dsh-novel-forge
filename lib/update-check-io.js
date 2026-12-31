// lib/update-check-io.js — 更新检测的传输层（唯一会出网的地方）。
//
// 纯逻辑在 lib/update-check.js；这里只负责「发一次 GET、读 JSON、把网络错误翻成人话」。
// 纪律：
//   · 永远不抛裸网络栈错误——调用方拿到的 message 要能直接显示在设置页；
//   · fetch 可注入（测试绝不真连网）；
//   · 超时短（默认 6 秒）：设置页点一下按钮等不了 30 秒；
//   · 只读，不落盘、不装包。
import { UPDATE_REGISTRY_URL, parseRegistryPayload, buildUpdateStatus, parseSemver } from './update-check.js';

export const UPDATE_CHECK_TIMEOUT_MS = 6000;

/**
 * 检测最新版本。
 * @param {string} current 当前版本（x.y.z）
 * @param {{ fetchImpl?: Function, url?: string, timeoutMs?: number, now?: () => number }} opts
 * @returns {Promise<object>} buildUpdateStatus 结果 + { checkedAt, source }
 */
export async function checkForUpdate(current, opts = {}) {
    if (parseSemver(current) === null) {
        throw new Error(`当前版本号不合法：${JSON.stringify(current)}（应为 x.y.z）`);
    }
    const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    if (typeof fetchImpl !== 'function') {
        throw new Error('当前运行环境没有 fetch，无法检测更新');
    }
    const url = typeof opts.url === 'string' && opts.url !== '' ? opts.url : UPDATE_REGISTRY_URL;
    const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : UPDATE_CHECK_TIMEOUT_MS;
    const now = typeof opts.now === 'function' ? opts.now : Date.now;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    const timeoutLabel = timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)} 秒` : `${timeoutMs} 毫秒`;
    const timeoutError = () => new Error(`检测更新失败：请求 npm registry 超时（${timeoutLabel}），请检查网络或代理后重试`);
    const isAborted = (error) => error?.name === 'AbortError' || controller?.signal?.aborted === true;
    let response;
    let json;
    try {
        try {
            response = await fetchImpl(url, {
                method: 'GET',
                headers: { accept: 'application/json' },
                ...(controller ? { signal: controller.signal } : {}),
            });
        } catch (error) {
            if (isAborted(error)) throw timeoutError();
            throw new Error(`检测更新失败：无法连接 npm registry（${String(error?.message ?? error)}），请检查网络或代理后重试`);
        }
        if (!response || response.ok === false) {
            const status = response?.status;
            throw new Error(`检测更新失败：npm registry 返回 ${status === undefined ? '异常响应' : `HTTP ${status}`}`);
        }
        try {
            json = typeof response.json === 'function' ? await response.json() : null;
        } catch (error) {
            if (isAborted(error)) throw timeoutError();
            throw new Error(`检测更新失败：npm registry 响应不是合法 JSON（${String(error?.message ?? error)}）`);
        }
    } finally {
        if (timer) clearTimeout(timer);
    }
    const payload = parseRegistryPayload(json);
    if (!payload.ok) throw new Error(`检测更新失败：${payload.error}`);
    return {
        ...buildUpdateStatus(current, payload.version),
        checkedAt: new Date(now()).toISOString(),
        source: url,
    };
}
