// lib/server-api.js — 服务端 REST API（对齐大胖鱼的 /api/novel-writer 模式）。
//
// 浏览器通过 fetch() 调用这些端点，实现抽屉 UI 的写操作（写章/润色/世界书 CRUD）。
// 安全：fence header 校验（防止跨域调用）。
// 门禁：未启用时返回 503。
//
// 结构（按域拆分后）：本文件是**薄派发层** —— 建共享依赖（http 基元 + 多工作区扫描 +
// 库），把请求按路径段顺序交给 lib/server-routes/* 的域处理器，谁先认领谁处理，全不认
// 则 404。四个纯函数（parseProjcacheRoots / parseProjcacheSessionFile / unescapeTildeHex /
// decodeSessionDirRoots）落在 lib/server-workspace.js，这里原样 re-export，导出面不变。

import { auditLine, assertBookName, updateJson, isVersionConflict } from './fsio.js';
import { cloneProject } from './clone.js';
import * as store from './store.js';
import * as versioning from './versioning.js';
import * as exportLib from './export.js';
import * as bookConsole from './book-console.js';
import * as proposals from './proposals.js';
import * as continuity from './continuity.js';
import { diagnoseIntro } from './diagnose.js';
import { loadContinuityInputs } from './continuity-io.js';
import { healthIssues } from './health.js';
import { readIndexedChapters } from './index-store.js';
import { buildDashboard } from './dashboard.js';
import { runRevisionTask, polishIssues } from './engine-tasks.js';
import { probeServices } from './engine.js';
import { hasInvocationNonce, runIdempotent, validInvocationNonce } from './request-idempotency.js';
import { sectionOf, parseBanRules } from './gate-metrics.js';
import { runDraftBatch } from './batch-draft.js';
import { PREFIX, writeJson, readJsonBody, trusted, fail, failError, parsePath, parseQuery, safeDecode, validBookId, validSessionId } from './server-http.js';
import { createWorkspaceIndex } from './server-workspace.js';
import { handle as handleProjects } from './server-routes/projects.js';
import { handle as handleChapters } from './server-routes/chapters.js';
import { handle as handleProposals } from './server-routes/proposals.js';
import { handle as handleWorldbook } from './server-routes/worldbook.js';
import { handle as handleQuality } from './server-routes/quality.js';
import { handle as handleMaintenance } from './server-routes/maintenance.js';
import { handle as handleInsights } from './server-routes/insights.js';
import { checkForUpdate } from './update-check-io.js';
import { handle as handleSession, probeSessionCapabilities } from './server-routes/session.js';
// 宿主配置写回：profile patch 在 ~/.dsh 下、不在工作区内——这是「工作区内读写一律走
// ctx.fs」不变量的**明确例外**（ctx.fs 有 sandbox 边界，够不到宿主配置）。
import * as nodeFs from 'node:fs';
import { writeHostConfig as writeHostConfigImpl } from './host-config.js';

// 纯函数落在 server-workspace.js；此处 re-export 保持 server-api.js 的对外导出面不变。
export { parseProjcacheRoots, parseProjcacheSessionFile, unescapeTildeHex, decodeSessionDirRoots } from './server-workspace.js';

/** 域处理器：按顺序认领请求（各域路径段互斥，顺序不影响行为）。 */
const ROUTE_HANDLERS = [handleProjects, handleChapters, handleProposals, handleWorldbook, handleQuality, handleMaintenance, handleInsights, handleSession];

/**
 * 宿主准入闸：把「这条 HTTP 请求是不是宿主已认证的浏览器」交给宿主判定。
 *
 * 为什么必须有这一层：插件自有防线（Host/Origin 白名单 + fence header）挡的是**跨站**
 * 攻击面；fence 头写在面板 JS 里、不是秘密，任何本机进程都能照样发请求——而本 REST 面
 * 能写书稿、能改宿主配置。宿主自带浏览器登录（launch token → 会话 cookie）与 Host fence，
 * 正是为这条边界准备的：
 *   · `connection.requestRejection({ headers })` —— 0.2.2 及更早（返回 401/403/undefined）；
 *   · `connection.admit(request)` —— 0.2.3 起（返回 { peer } 或 { rejection }）；
 *   · 两者都缺席（更老的宿主，或宿主没提供 connection 服务）→ 503 fail-closed，
 *     宁可不服务，也不把写书接口裸奔给本机任意进程。
 *
 * 服务必须经 `ctx.inject(['connection'], …)` 取得：cordis 只把**声明过**的服务物化到
 * ctx 上，从插件主 ctx 直接读会抛「cannot get property … without inject」。
 *
 * 取不到 connection（未注入/注入回调未执行）一律 503：这是确定性失败，不是静默放行。
 * @param {object} ctx - 插件上下文
 * @param {object} [logger] - 宿主 logger（仅告警用）
 * @returns {(req: object) => number|undefined} 拒绝状态码；undefined = 放行
 */
export function createHostAdmissionGate(ctx, logger) {
    let connection = null;
    try {
        if (typeof ctx?.inject === 'function') {
            ctx.inject(['connection'], (cctx) => {
                connection = cctx?.connection ?? null;
            });
        }
    } catch (error) {
        // 声明失败（老宿主没有该服务）不抛：闸本身会 fail-closed 503，宿主日志留一行原因。
        logger?.warn?.(`[dsh-novel-forge] connection 服务声明失败，面板 REST 将返回 503：${error instanceof Error ? error.message : String(error)}`);
    }
    return (req) => {
        if (connection === null || connection === undefined) return 503;
        try {
            if (typeof connection.requestRejection === 'function') {
                const rejection = connection.requestRejection({ headers: req?.headers ?? {} });
                return typeof rejection === 'number' ? rejection : undefined;
            }
            if (typeof connection.admit === 'function') {
                const answer = connection.admit(admissionFacts(req));
                if (answer === undefined) return 403;
                return typeof answer?.rejection === 'number' ? answer.rejection : undefined;
            }
            return 503;
        } catch {
            // 宿主闸自身抛错 = 无法确认请求可信 → 拒，不猜。
            return 403;
        }
    };
}

/**
 * `connection.admit` 的请求事实（0.2.3+）。形状对齐宿主 AdmitRequest：
 * method/headers/socket/url；url 的 scheme 只看 socket 是否 TLS。
 * @param {object} req
 */
function admissionFacts(req) {
    const headers = req?.headers ?? {};
    const secure = Boolean(req?.socket?.encrypted);
    const host = String(headers.host ?? '');
    return {
        method: String(req?.method ?? 'GET'),
        headers,
        socket: req?.socket,
        url: new URL(String(req?.url ?? '/'), `${secure ? 'https' : 'http'}://${host || 'localhost'}`),
    };
}

/**
 * 注册 REST API 路由。
 * @param {object} ctx - cordis 上下文（需注入 webServer + fs）
 * @param {object} config - 插件配置
 */
export function registerServerApi(ctx, config, deps = {}) {
    /** D1 旁路引擎（由 lib/index.js 注入）。缺省为 null → 端点返回可读的不可用错误。 */
    const engine = deps.engine ?? null;
    /** 会话轮换能力探测：只认 lib/index.js 那两条 fiber 交付的 holder（逐请求重读，
     *  服务晚加载也拾得到）。deps.sessionProbe 供测试桩注入。
     *  holder 空 = 宿主没给控制器 → rotate 端点 501，面板退回「复制交接摘要」。 */
    const sessionProbe = deps.sessionProbe ?? (() => probeSessionCapabilities(deps.sessionServices));
    /** Host/Origin 白名单 = 回环四项 + config.allowedHosts（issue #7）。
     *  非法形状（通配符/端口/路径/空白）已被 apply() 的 validatePanelSecurityConfig
     *  fail-fast 拦下——这里只做小写归一兜底（MCP/测试通道可能绕过 apply）。
     *  通配符不兜底保留：加 `*` 等于整体拆掉 DNS rebinding 防线，而 fence header
     *  挡不住 rebinding（攻击页与 127.0.0.1 同源、可自由带 fence），宁可缺省收紧。 */
    const extraHosts = Array.isArray(config?.allowedHosts)
        ? config.allowedHosts.map((h) => String(h).trim().toLowerCase()).filter(Boolean)
        : [];
    const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1', ...extraHosts]);
    /** 宿主准入闸（见 createHostAdmissionGate）：fail-closed，缺服务返回 503。 */
    const admission = createHostAdmissionGate(ctx, ctx?.logger);
    ctx.inject(['webServer'], (wctx) => {
        // 多工作区扫描（会话工作区根推导 + 锻炉书扫描 + 定位书）——实现见 server-workspace.js
        const workspace = createWorkspaceIndex({ ctx, config, deps });

        // 域处理器共享的依赖集合（http 基元 + 扫描索引 + 各库）。
        const api = {
            config, engine, sessionProbe,
            /** 服务面自诊断（issue #10）：闭包捕获外层插件 ctx，只读探测不落任何值。 */
            probeEngineServices: () => ({ ...probeServices(ctx), engine: engine === null ? null : { available: engine.isAvailable(), reason: engine.unavailableReason() } }),
            // http 基元与路径工具
            writeJson, readJsonBody, trusted, fail, failError, parseQuery, safeDecode, validBookId, validSessionId,
            /**
             * 「这次请求替哪个会话做事」的唯一取法：POST body 的 session 优先，
             * 退回 URL 的 ?session=，都没有 = '' （按根排序回退，旧行为）。
             * 收口成一份是因为各域以前各读各的：GET 只读 query、POST 只读 body，
       * 面板漏带一处，那一域就悄悄落到**另一会话的同名拷贝**上（多根同名书）。
             */
            requestSession: (req, body = undefined) => {
                const fromBody = typeof body?.session === 'string' ? body.session.trim() : '';
                if (fromBody !== '') return fromBody;
                try { return parseQuery(req?.url ?? '').get('session') ?? ''; } catch { return ''; }
            },
            // 多工作区扫描
            ...workspace,
            // 数据/业务库
            store, versioning, proposals, continuity, exportLib, bookConsole,
            diagnoseIntro, loadContinuityInputs, healthIssues, readIndexedChapters, buildDashboard,
            effectiveCharConfig: store.effectiveCharConfig, charConfigSourceLabel: store.charConfigSourceLabel,
            runRevisionTask, polishIssues, sectionOf, parseBanRules, runDraftBatch, cloneProject,
            runIdempotent, validInvocationNonce, hasInvocationNonce,
            updateJson, auditLine, assertBookName, isVersionConflict,
            /** 宿主配置写回（/host-config）：原生 fs + dsh 提供的 profileContext.patchPath。
             *  profileContext 由宿主在 boot 时 provide，缺席时端点返回明确错误，不硬编码 ~/.dsh。 */
            writeHostConfig: (values) => {
                const profile = typeof ctx.get === 'function' ? ctx.get('profileContext') : null;
                return writeHostConfigImpl({
                    patchPath: profile?.patchPath,
                    currentConfig: config ?? {},
                    values,
                    fs: nodeFs,
                });
            },
            /** 宿主旋钮是否可写回（/panel-config 下发 hostConfigWritable）：
             *  profileContext.patchPath 是宿主 provide 的字符串才可写；MCP 独立模式缺席 → false，
             *  设置页据此隐藏保存按钮（不显示可改的旋钮、点了才 400 的静默陷阱）。 */
            /** 更新检测（GET /update-check）：只读一次 npm registry；测试可经 deps.checkUpdateFetch 注入假 fetch。 */
            checkUpdate: (current) => checkForUpdate(current, deps.checkUpdateFetch ? { fetchImpl: deps.checkUpdateFetch } : {}),
            hostConfigWritable: (() => {
                const profile = typeof ctx.get === 'function' ? ctx.get('profileContext') : null;
                return typeof profile?.patchPath === 'string' && profile.patchPath !== '';
            })(),
        };

        wctx.effect(() => wctx.webServer.register({
            kind: 'prefix',
            path: PREFIX,
            handler: async (req, res, peer) => {
                // ① DNS rebinding 防线（外部审计 ；issue #7 增加显式
                //    放宽通道）：fence header 不是秘密（写死在面板 JS），只挡普通跨域；
                //    rebinding 下攻击页与 127.0.0.1「同源」，可自由带 fence。Host 由
                //    浏览器按真实目标填写、页面无法伪造，是最硬的一道。白名单 = 回环
                //    四项 + allowedHosts 配置（合法暴露到域名/反向代理的逃生门）。
                //    小写归一（Host 是 case-insensitive 头：浏览器恒小写，本地工具可能大写）。
                const hostname = String(req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
                if (!allowedHosts.has(hostname)) {
                    fail(res, 403, 'FORBIDDEN_HOST', `只允许本机访问（Host「${hostname}」不在本机白名单${extraHosts.length ? '；经自有域名访问可在插件配置 allowedHosts 增加主机名' : ''}）`);
                    return;
                }
                // Origin 存在时（跨域 fetch/POST 总是带）也必须在本机白名单内；畸形 Origin 直接拒。
                const origin = req.headers.origin;
                if (origin !== undefined) {
                    try {
                        const oh = new URL(String(origin)).hostname;
                        if (!allowedHosts.has(oh)) {
                            fail(res, 403, 'FORBIDDEN_ORIGIN', 'Origin 非本机，已拒绝');
                            return;
                        }
                    } catch {
                        fail(res, 403, 'FORBIDDEN_ORIGIN', 'Origin 畸形，已拒绝');
                        return;
                    }
                }
                // ② fence header 中央收口（2026-10-28）：此前 trusted(req) 在 6 个路由文件里
                //    手抄了 30+ 遍——新增端点漏写一行就是静默开放的写端点，且没有任何测试
                //    会拦（正是「靠自觉」的反面）。面板 apiFetch 对**所有方法**恒带此头
                //    （src/client/api.js:67），这里全方法统一拦截，路由内不再各自检查。
                if (!trusted(req)) {
                    fail(res, 403, 'FORBIDDEN', 'missing fence header');
                    return;
                }
                // ③ 宿主准入闸（v1.14.1）：本机进程照样能带 fence 头——能写书稿/改宿主配置的端点
                //    必须由宿主判定「这是不是它认证过的浏览器会话」。
                //    0.3.0-rc.1 起 webServer 路由 handler 的第三个参数 `peer` 就是宿主 authorize
                //    的产物（Host/Origin 检查 + 凭证认证都在宿主侧做完，issue #12）：有 peer 即为
                //    已认证，不再二次 admit()——桌面 dsh-app 通道下插件重建的请求事实与宿主所见
                //    不一致，重复准入会误报 FORBIDDEN_BY_HOST。老宿主（0.2.x）不传 peer，退回准入门。
                if (peer === undefined) {
                    const rejection = admission(req);
                    if (rejection !== undefined) {
                        if (rejection === 503) {
                            fail(res, 503, 'ADMISSION_UNAVAILABLE', '宿主未提供 connection 准入服务，面板 REST 已关闭（需 dsh ≥ 0.2.2）');
                        } else {
                            fail(res, rejection, rejection === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN_BY_HOST', rejection === 401
                                ? '缺少宿主浏览器会话（请从 dsh web 打印的带 token 地址打开面板）'
                                : '宿主准入拒绝了该请求（Host 不在宿主 trustedHosts 或不满足其凭证要求）');
                        }
                        return;
                    }
                }
                const segments = parsePath(req.url);
                for (const handle of ROUTE_HANDLERS) {
                    if (await handle(req, res, segments, api)) return;
                }
                // 404
                fail(res, 404, 'NOT_FOUND', 'unknown resource');
            },
        }), 'dsh-novel-forge: server-api');
    });
}
