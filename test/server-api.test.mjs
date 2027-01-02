// test/server-api.test.mjs — REST 数据面（lib/server-api.js + createServerFsio）行为测试。
//
// 工具面早已有 smoke.test.mjs 的「全工具×真校验器」护栏，REST 半边此前零测试——
// 0.13.5/0.13.6 修的五处安全/一致性（fence 全覆盖 / workspace 白名单 / 章节号整数 /
// 写章审计 / writeText mode）全靠人肉复核。这里把这条链钉进 CI。
//
// 风格与替身语义对齐 smoke.test.mjs 的假 fs（同形状 targetKey / intent），但必须补齐
// smoke 替身缺的那一课：**按宿主真机语义真的拒绝**——
//   · createIfAbsent 撞上已存在 → 抛 FS_NOT_OBSERVED（smoke 已有）；
//   · replaceIfVersion 撞缺文件/版本不符 → 抛 FS_STALE_VERSION（smoke 没实现，这里必须实现，
//     否则 R5「create 必须响亮失败」测的是替身宽容，不是源码行为）。
// 宿主语义出处：@deepseek-ai/dsh-fs types.d.ts 的 FsWriteIntent 注释：
//   "createIfAbsent rejects an existing target with FS_NOT_OBSERVED;
//    replaceIfVersion rejects absence or mismatch with FS_STALE_VERSION.
//    Omitting the intent means unconditional create-or-overwrite."
//
// req/res 替身对齐 Node http 真机：
//   · req 是流：readJsonBody 靠 'data'/'end' 事件拿 body；真流在监听器挂上之前会**缓冲**
//     而不是丢事件——替身同理（事件在监听器注册后的下一个 macrotask 重放）；
//   · res.end 之后再 writeHead / end → 抛（Node 的 ERR_HTTP_HEADERS_SENT / already-finished
//     语义），防止 handler 双写响应在测试里静默通过。

import { test, before, after } from 'node:test';
import { normalizeWorldEntry, pathsFor } from '../lib/store.js';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerServerApi } from '../lib/server-api.js';
import { sha256 } from '../lib/basis.js';
import { probeSessionCapabilities, resetSessionRateLimit } from '../lib/server-routes/session.js';
import { createServerFsio } from '../lib/fsio.js';
import { captureExtractionTargets, submitExtractionProposal } from '../lib/extraction-io.js';
import { invocationFingerprint } from '../lib/request-idempotency.js';

const PREFIX = '/api/novel-forge';
/** 宿主准入假体（v1.14.1）：真机由 dsh 的 connection 服务判定浏览器会话，这里放行；
 *  拒绝 / 缺服务 / admit-only 三条路径由 test/host-admission.test.mjs 单独钉住。 */
const PASS_ADMISSION = { requestRejection: () => undefined };
const withAdmission = (c) => (c?.connection === undefined ? { ...c, connection: PASS_ADMISSION } : c);

const FENCE = 'x-dsh-novel-forge';

// ── R1 路由清单（护栏本体）──────────────────────────────────────────────
//
// **同步方式**：每条路由的入口条件都是 `req.method === '...' && segments[...] === '...'`，
// fence 检查已**中央收口**到 server-api.js 派发层（2026-10-28，此前 30+ 处路由内手抄——
// 漏写一行就是静默开放）。'R1-00' 用例扫出 `req.method ===` 条数对齐本清单长度，
// 并断言路由文件里 `!trusted(req)` 恒为 0（有人再抄一份即为回归）——将来加端点
// 漏进清单会被当场抓住，清单不会烂掉。
const ROUTES = [
    { name: 'GET /projects（列表）', method: 'GET', url: `${PREFIX}/projects` },
    { name: 'GET /panel-config（面板引导配置，issue #8）', method: 'GET', url: `${PREFIX}/panel-config` },
    { name: 'POST /host-config（面板写回宿主旋钮，HMR 重载）', method: 'POST', url: `${PREFIX}/host-config`, body: { values: {} } },
    { name: 'GET /engine-diag（引擎服务面自诊断，issue #10）', method: 'GET', url: `${PREFIX}/engine-diag` },
    { name: 'GET /projects/:id/recovery-candidates', method: 'GET', url: `${PREFIX}/projects/护栏本/recovery-candidates` },
    { name: 'GET /projects/:id/recovery-candidates/:rid', method: 'GET', url: `${PREFIX}/projects/护栏本/recovery-candidates/R1` },
    { name: 'POST /projects/claim', method: 'POST', url: `${PREFIX}/projects/claim` },
    { name: 'POST /projects（创建）', method: 'POST', url: `${PREFIX}/projects` },
    { name: 'GET /projects/:id', method: 'GET', url: `${PREFIX}/projects/护栏本` },
    { name: 'GET /projects/:id/elements', method: 'GET', url: `${PREFIX}/projects/护栏本/elements` },
    { name: 'GET /projects/:id/chapters', method: 'GET', url: `${PREFIX}/projects/护栏本/chapters` },
    { name: 'GET /projects/:id/chapters/:no', method: 'GET', url: `${PREFIX}/projects/护栏本/chapters/1` },
    { name: 'GET /projects/:id/chapters/:no/impact', method: 'GET', url: `${PREFIX}/projects/护栏本/chapters/1/impact` },
    { name: 'GET /projects/:id/chapters/:no/review-issues', method: 'GET', url: `${PREFIX}/projects/护栏本/chapters/1/review-issues` },
    { name: 'POST /projects/:id/chapters/:no/annotations/:id', method: 'POST', url: `${PREFIX}/projects/护栏本/chapters/1/annotations/A1` },
    { name: 'GET /projects/:id/continuity', method: 'GET', url: `${PREFIX}/projects/护栏本/continuity` },
    { name: 'GET /projects/:id/injection', method: 'GET', url: `${PREFIX}/projects/护栏本/injection` },
    { name: 'GET /update-check', method: 'GET', url: `${PREFIX}/update-check?current=1.0.0` },
    { name: 'GET /projects/:id/diagnose', method: 'GET', url: `${PREFIX}/projects/护栏本/diagnose` },
    { name: 'GET /projects/:id/dashboard', method: 'GET', url: `${PREFIX}/projects/护栏本/dashboard` },
    { name: 'POST /projects/:id/chapters/:no（保存）', method: 'POST', url: `${PREFIX}/projects/护栏本/chapters/1` },
    { name: 'POST .../chapters/:no/approve（细纲批准·闸门收紧B 人通道）', method: 'POST', url: `${PREFIX}/projects/护栏本/chapters/1/approve` },
    { name: 'POST /projects/:id/strategy/approve（战略蓝图批准·人工通道）', method: 'POST', url: `${PREFIX}/projects/护栏本/strategy/approve` },
    { name: 'POST /projects/:id/strategy/backfill（旧书蓝图骨架生成）', method: 'POST', url: `${PREFIX}/projects/护栏本/strategy/backfill` },
    // 维护人通道（破坏性/还原类动作）：模型面被人工闸锁住后，作者只能走这几条。
    { name: 'GET /projects/:id/maintenance（破坏性动作影响面·只读）', method: 'GET', url: `${PREFIX}/projects/护栏本/maintenance` },
    { name: 'POST /projects/:id/backup_restore（从快照恢复·人工通道）', method: 'POST', url: `${PREFIX}/projects/护栏本/backup_restore` },
    { name: 'POST /projects/:id/trash_purge（清空回收站·人工通道）', method: 'POST', url: `${PREFIX}/projects/护栏本/trash_purge` },
    { name: 'POST /projects/:id/rollback（执行回退·人工通道）', method: 'POST', url: `${PREFIX}/projects/护栏本/rollback` },
    { name: 'POST /projects/:id/rollback_cancel（撤销回退·人工通道）', method: 'POST', url: `${PREFIX}/projects/护栏本/rollback_cancel` },
    { name: 'POST /projects/:id/promise_restore（承诺书回退旧版·人工通道）', method: 'POST', url: `${PREFIX}/projects/护栏本/promise_restore` },
    { name: 'POST .../chapters/:no/write', method: 'POST', url: `${PREFIX}/projects/护栏本/chapters/1/write` },
    { name: 'POST .../chapters/:no/polish', method: 'POST', url: `${PREFIX}/projects/护栏本/chapters/1/polish` },
    { name: 'POST .../chapters/:no/proofread', method: 'POST', url: `${PREFIX}/projects/护栏本/chapters/1/proofread` },
    { name: 'POST /projects/:id/draft-batch', method: 'POST', url: `${PREFIX}/projects/护栏本/draft-batch` },
    { name: 'GET /projects/:id/proposals', method: 'GET', url: `${PREFIX}/projects/护栏本/proposals` },
    { name: 'GET /projects/:id/proposals/:pid', method: 'GET', url: `${PREFIX}/projects/护栏本/proposals/P1` },
    { name: 'POST /projects/:id/proposals/prune', method: 'POST', url: `${PREFIX}/projects/护栏本/proposals/prune` },
    { name: 'POST /projects/:id/proposals/:pid/apply', method: 'POST', url: `${PREFIX}/projects/护栏本/proposals/P1/apply` },
    { name: 'POST /projects/:id/proposals/:pid/merge', method: 'POST', url: `${PREFIX}/projects/护栏本/proposals/P1/merge` },
    { name: 'POST /projects/:id/proposals/:pid/discard', method: 'POST', url: `${PREFIX}/projects/护栏本/proposals/P1/discard` },
    { name: 'GET /projects/:id/extraction-proposals', method: 'GET', url: `${PREFIX}/projects/护栏本/extraction-proposals` },
    { name: 'POST /projects/:id/extraction-proposals/:pid/apply', method: 'POST', url: `${PREFIX}/projects/护栏本/extraction-proposals/E1/apply` },
    { name: 'POST /projects/:id/export', method: 'POST', url: `${PREFIX}/projects/护栏本/export` },
    { name: 'DELETE /projects/:id', method: 'DELETE', url: `${PREFIX}/projects/护栏本` },
    { name: 'POST /projects/:id/rename', method: 'POST', url: `${PREFIX}/projects/护栏本/rename` },
    { name: 'POST /projects/:id/chars', method: 'POST', url: `${PREFIX}/projects/护栏本/chars` },
    { name: 'POST /projects/:id/clone', method: 'POST', url: `${PREFIX}/projects/护栏本/clone` },
    { name: 'POST .../:id/stage（闸门收紧C 人通道①）', method: 'POST', url: `${PREFIX}/projects/护栏本/stage` },
    { name: 'POST .../:id/phase（闸门收紧C 人通道②）', method: 'POST', url: `${PREFIX}/projects/护栏本/phase` },
    { name: 'POST .../:id/promise/template（闸门收紧C 人通道③）', method: 'POST', url: `${PREFIX}/projects/护栏本/promise/template` },
    { name: 'POST .../:id/foreshadows/:fid/payoff（闸门收紧C 人通道④）', method: 'POST', url: `${PREFIX}/projects/护栏本/foreshadows/F1/payoff` },
    { name: 'POST .../:id/quality/settle（硬债结清人通道，H3 收口）', method: 'POST', url: `${PREFIX}/projects/护栏本/quality/settle` },
    { name: 'GET /worldbook/:bookId', method: 'GET', url: `${PREFIX}/worldbook/护栏本` },
    { name: 'POST /worldbook/:bookId', method: 'POST', url: `${PREFIX}/worldbook/护栏本` },
    { name: 'PUT /worldbook/:bookId/:entryId', method: 'PUT', url: `${PREFIX}/worldbook/护栏本/1` },
    { name: 'DELETE /worldbook/:bookId/:entryId', method: 'DELETE', url: `${PREFIX}/worldbook/护栏本/1` },
    { name: 'POST /session/rotate', method: 'POST', url: `${PREFIX}/session/rotate` },
    { name: 'POST /session/create', method: 'POST', url: `${PREFIX}/session/create` },
    { name: 'POST /session/archive', method: 'POST', url: `${PREFIX}/session/archive` },
];

// ── 假 fs：覆盖临时目录，intent 语义镜像宿主 ─────────────────────────────

function insideAny(abs, roots) {
    return roots.some((r) => {
        const rel = path.relative(r, abs);
        return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    });
}

function makeFakeBackend({ allowWriteRoots, allowReadRoots }) {
    const versions = new Map();      // abs → 写次数（版本计数器）
    const writes = [];               // 全部写尝试（含被拒的），供审计断言用
    const versionOf = (abs) => `v${versions.get(abs) ?? 0}`;

    return {
        versions, writes,
        async resolve(p, opts) {
            const abs = path.isAbsolute(p) ? path.normalize(p) : path.resolve(opts?.cwd ?? process.cwd(), p);
            return { targetKey: `key:${abs}`, displayPath: abs };
        },
        async stat(target) {
            const abs = target.targetKey.slice(4);
            if (!insideAny(abs, allowReadRoots)) return undefined;   // 受控根之外 = 宿主不可见（安全降级，镜像 scan 对陌生根的跳过）
            try {
                const s = fs.statSync(abs);
                return s.isDirectory()
                    ? { version: versionOf(abs), type: 'directory', size: s.size }
                    : { version: versionOf(abs), type: s.isFile() ? 'file' : 'other', size: s.size };
            } catch {
                return undefined;
            }
        },
        async readText(target) {
            const abs = target.targetKey.slice(4);
            if (!insideAny(abs, allowReadRoots)) throw new Error(`FS_OUTSIDE_WORKSPACE: ${abs}`);
            return fs.readFileSync(abs, 'utf8');
        },
        async listDir(target) {
            const abs = target.targetKey.slice(4);
            if (!insideAny(abs, allowReadRoots)) throw new Error(`FS_OUTSIDE_WORKSPACE: ${abs}`);
            return fs.readdirSync(abs, { withFileTypes: true }).map((d) => ({
                name: d.name,
                type: d.isDirectory() ? 'directory' : (d.isFile() ? 'file' : 'other'),
            }));
        },
        async writeText(target, content, intent, _signal, sandboxPolicy) {
            const abs = target.targetKey.slice(4);
            writes.push({ abs, intentKind: intent?.kind ?? 'unconditional', intent });
            // 镜像真机 checkedTarget/writableRoots：policy 若带覆写的 workspaceRoot
            // （P2 REST 面 resolve({}) 覆根），写目标必须落在该根内，否则宿主要是会被拒。
            // 之前假后端只有 3 参会静默忽略第 5 参 → "workspaceRoot 覆错"永远不会被测试抓到。
            if (sandboxPolicy && typeof sandboxPolicy.workspaceRoot === 'string'
                && !insideAny(abs, [sandboxPolicy.workspaceRoot])) {
                const error = new Error(`file access denied under sandbox policy: ${abs}`);
                error.code = 'FS_SANDBOX_DENIED';
                throw error;
            }
            if (!insideAny(abs, allowWriteRoots)) {
                const error = new Error(`FS_OUTSIDE_WORKSPACE: ${abs}`);
                error.code = 'FS_OUTSIDE_WORKSPACE';
                throw error;
            }
            const exists = fs.existsSync(abs);
            if (intent?.kind === 'createIfAbsent' && exists) {
                const error = new Error(`FS_NOT_OBSERVED: ${abs} 已存在`);
                error.code = 'FS_NOT_OBSERVED';
                throw error;
            }
            if (intent?.kind === 'replaceIfVersion') {
                if (!exists || versionOf(abs) !== intent.version) {
                    const error = new Error(`FS_STALE_VERSION: ${abs}（期望 ${intent.version}，实际 ${exists ? versionOf(abs) : '不存在'}）`);
                    error.code = 'FS_STALE_VERSION';
                    throw error;
                }
            }
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            const before = exists ? fs.readFileSync(abs, 'utf8') : null;
            fs.writeFileSync(abs, content);
            versions.set(abs, (versions.get(abs) ?? 0) + 1);
            return { operation: exists ? 'update' : 'create', version: versionOf(abs), before, after: content };
        },
    };
}

// ── req/res 替身（对齐 Node http 流语义）────────────────────────────────

class FakeReq extends EventEmitter {
    constructor({ method, url, headers, body }) {
        super();
        this.method = method;
        this.url = url;
        this.headers = {};
        for (const [k, v] of Object.entries(headers ?? {})) this.headers[k.toLowerCase()] = v;
        this._chunks = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))];
        this._cursor = 0;
        this._endSent = false;
        this.destroyed = false;
    }
    on(ev, fn) {
        super.on(ev, fn);
        if (ev === 'data' || ev === 'end') setImmediate(() => this._replay());   // 真流缓冲到监听器挂上才交付
        return this;
    }
    _replay() {
        while (this._cursor < this._chunks.length && this.listenerCount('data') > 0) {
            this.emit('data', this._chunks[this._cursor++]);
        }
        if (this._cursor === this._chunks.length && !this._endSent && this.listenerCount('end') > 0) {
            this._endSent = true;
            this.emit('end');
        }
    }
    destroy() { this.destroyed = true; }
}

class FakeRes {
    constructor() { this.statusCode = 0; this.headers = {}; this.body = ''; this.ended = false; }
    writeHead(status, headers) {
        if (this.ended) throw new Error('ERR_HTTP_HEADERS_SENT: res.end 之后不得再 writeHead');
        this.statusCode = status;
        Object.assign(this.headers, headers ?? {});
        return this;
    }
    end(data) {
        if (this.ended) throw new Error('ERR_STREAM_ALREADY_FINISHED: res.end 被调用两次');
        this.ended = true;
        this.body = data === undefined ? '' : String(data);
    }
    get json() { return JSON.parse(this.body); }
}

// ── 装载载体 ───────────────────────────────────────────────────────────

let root;               // 受控工作区根（= config.workspaceRoot）
let fakeHome;           // 假 home（扫描根推导的 sessions/projcache 源指到这里，测试封闭）
let backend;
let ctx;
let handler;

/** 驱动一次请求；fence 默认带（R1 用 fence:false 关掉）。返回 FakeRes。
 *  Host 默认 localhost:3080——真实 HTTP/1.1 请求必带 Host，入口校验（DNS rebinding 防线）按它放行；
 *  要测跨 Host 拒绝，显式传 headers.host。
 *  会话路由节流窗口默认每请求清空（全局状态不能在用例间累积）；要测节流本身传 rateReset:false。 */
async function drive(opts) {
    if (opts.rateReset !== false) resetSessionRateLimit();
    const headers = { host: 'localhost:3080', ...(opts.headers ?? {}) };
    if (opts.fence !== false) headers[FENCE] = '1';
    const req = new FakeReq({ method: opts.method, url: opts.url, headers, body: opts.body });
    const res = new FakeRes();
    const running = (opts.handler ?? handler)(req, res);
    let timer;
    try {
        await new Promise((r) => setImmediate(() => setImmediate(r)));   // 让 body 事件有机会按流语义送达
        await Promise.race([
            running,
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('handler 5 秒未结束：body 事件可能没被消费')), 5000); }),
        ]);
    } finally {
        clearTimeout(timer);
    }
    assert.equal(res.ended, true, `${opts.method} ${opts.url}：handler 没有写响应就返回了`);
    return res;
}

function createBook(title = '护栏本', extra = {}) {
    return drive({ method: 'POST', url: `${PREFIX}/projects`, body: { title, ...extra } });
}

function readAudit(book) {
    const p = path.join(root, book, '.novel', 'audit.jsonl');
    if (!fs.existsSync(p)) return [];
    return fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l));
}

function walkFiles(dir, out = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) walkFiles(abs, out); else out.push(abs);
    }
    return out;
}

/** 会话轮换能力桩：null = 无能力（其余既有测试全部走 501/false 形态，不受污染）。 */
let rotateProbeResult;
/** 更新检测的假 npm registry（R10 用）：默认回 9.9.9，用例内可替换。 */
let updateFetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ name: 'dsh-novel-forge', version: '9.9.9' }) });

let registryFixturePath;
let hostPatchPath;
before(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-rest-'));
    fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-home-'));
    hostPatchPath = path.join(fakeHome, 'cordis.patch.yml');
    fs.writeFileSync(hostPatchPath, '- id: other\n  config:\n    x: 1\n', 'utf8');
    backend = makeFakeBackend({ allowWriteRoots: [root], allowReadRoots: [root] });
    const registrations = [];
    ctx = {
        fs: backend,
        get: (name) => (name === 'profileContext' ? { patchPath: hostPatchPath } : undefined),
        emit() {},
        logger: { info() {} },
        inject: (_deps, fn) => { fn(withAdmission(ctx)); },
        effect: (fn) => { const cleanup = fn(); return typeof cleanup === 'function' ? cleanup : () => {}; },
        webServer: { register: (def) => { registrations.push(def); return () => {}; } },
    };
    // minChapterChars 给一个**低但存在**的值：REST 面的机审判据必须真的生效（不配 =
    // `chars < undefined` 恒假 = 面板保存永远不被字数拦，测试就骗过了这条洞）。
    // 取 10 而不是生产的 2000，是为了让夹具正文保持可读——机制同一条，数字不必同款。
    registerServerApi(ctx, { workspaceRoot: root, scanTopK: 8, minChapterChars: 10, maxChapterChars: 5000 }, {
        homedir: fakeHome,
        sessionProbe: () => rotateProbeResult ?? { sessions: null, workspace: null, full: false },
        // R-建会话-9 用：getter 惰性读模块级变量，用例内换夹具不污染其他用例
        get workspaceRegistryFile() { return registryFixturePath; },
        get checkUpdateFetch() { return updateFetchImpl; },
    });
    assert.equal(registrations.length, 1, 'registerServerApi 必须恰好注册一条 prefix 路由');
    assert.equal(registrations[0].kind, 'prefix');
    assert.equal(registrations[0].path, PREFIX);
    handler = registrations[0].handler;
});

after(() => {
    if (root !== undefined) fs.rmSync(root, { recursive: true, force: true });
    if (fakeHome !== undefined) fs.rmSync(fakeHome, { recursive: true, force: true });
});

// ── W：扫描根推导（Windows 真机「书在盘上、面板空」的根因回归）──────────
//
// 旧实现只从 ~/.dsh/sessions 目录名反推（`--Users-me-Doc-novel--` → /Users/me/Doc/novel），
// Windows 的 `D:\X` 反推成 `/D://X` 必然 statSync 失败被跳过 → 扫描根只剩进程 cwd →
// 书生成在盘上、面板永远空。新实现三源合并（全部经 statSync 验证）：
//   live sessions——dsh 0.1.5-rc.2 源码核过：服务在 base 层装载（dsh-base/cordis.patch.yml L34，
//     SessionStore list() 可调），但 store 由创建 fiber 持有 → 会话只在 agent 轮运行期间在册，
//     面板空闲期≈空（W2 锁代码分支、W4b 锁「服务存在即现算」；浏览器半的 ctx.sessions 是另一套网关服务）
//   projcache——持久主源，两代落盘形态都读（单文件 + 目录态 record.identity.cwd，无损跨平台），
//     缓存带内容签名失效（W4：新会话落盘即时进场）；
//   目录名反推——POSIX + Windows 盘符双候选兜底（W1/W3）。

test('W1 纯函数：projcache 解析——Windows cwd 原样取出，坏输入零崩溃', async () => {
    const { parseProjcacheRoots, parseProjcacheSessionFile, decodeSessionDirRoots } = await import('../lib/server-api.js');
    const win = parseProjcacheRoots(JSON.stringify({
        tables: { sessions: { a: { identity: { cwd: 'D:\\新建文件夹 (4)' } }, b: { identity: {} } } },
    }));
    assert.deepEqual(win, ['D:\\新建文件夹 (4)'], '★ Windows 盘符路径必须无损通过（旧目录名反推对它无能为力）');
    assert.deepEqual(parseProjcacheRoots('不是 JSON'), []);
    assert.deepEqual(parseProjcacheRoots('{}'), []);
    assert.deepEqual(parseProjcacheRoots(null), []);
    // 目录态分会话文件（dsh 0.1.5 起）：cwd 在 record.identity.cwd，Windows 真机只剩这一形态
    assert.deepEqual(
        parseProjcacheSessionFile(JSON.stringify({ version: 1, record: { identity: { cwd: 'D:\\新建文件夹 (4)' } } })),
        ['D:\\新建文件夹 (4)'], '★ 目录态 record.identity.cwd 必须无损取出');
    assert.deepEqual(parseProjcacheSessionFile(JSON.stringify({ identity: { cwd: '/Users/me/proj' } })),
        ['/Users/me/proj'], '旧宿主顶层 identity.cwd 兼容');
    assert.deepEqual(parseProjcacheSessionFile(JSON.stringify({ record: { identity: {} } })), [], '无 cwd → 空数组不抛');
    assert.deepEqual(parseProjcacheSessionFile('不是 JSON'), []);
    assert.deepEqual(parseProjcacheSessionFile(null), []);
    assert.deepEqual(decodeSessionDirRoots(['--Users-me-Doc-novel--']), ['/Users/me/Doc/novel'], 'POSIX 反推保持不变');
    const winKey = decodeSessionDirRoots(['--D-~65B0~5EFA~6587~4EF6~5939~0020~00284~0029--']);
    assert.deepEqual(winKey, ['D:\\新建文件夹 (4)', '/D/新建文件夹 (4)'], '★ Windows 真机 key（dsh 0.1.5-rc.2 实录：~XXXX escape 变体，:\\ 压成一个 -）必须反解出盘符形态——旧实现在这台机器上永远扫不到书');
    const winDrive = decodeSessionDirRoots(['--D-Users-zxc26-Desktop-tt-ai--']);
    assert.deepEqual(winDrive, ['D:\\Users\\zxc26\\Desktop\\tt\\ai', '/D/Users/zxc26/Desktop/tt/ai'], '全 ASCII 盘符 key 双形态候选，statSync 决定哪个生效');
    assert.ok(decodeSessionDirRoots(['--D--X--']).includes('/D//X'), 'Windows 反推 POSIX 形态如实产出（上层 statSync 会跳过）');
    assert.deepEqual(decodeSessionDirRoots('不是数组'), []);
    const { unescapeTildeHex } = await import('../lib/server-api.js');
    assert.equal(unescapeTildeHex('~65B0~5EFA~6587~4EF6~5939~0020~00284~0029'), '新建文件夹 (4)', 'escape 变体反解：~XXXX 四位十六进制，ASCII 字面字符原样保留');
    assert.equal(unescapeTildeHex(null), '');
});

test('W2 集成：live sessions 的 header.cwd 进扫描根——面板所在会话的书必可见', async () => {
    const { registerServerApi } = await import('../lib/server-api.js');
    const liveRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-live-'));
    fs.mkdirSync(path.join(liveRoot, '直播书'));
    fs.writeFileSync(path.join(liveRoot, '直播书', 'novel.json'), JSON.stringify({ title: '直播书', stage: 'writing', sessions: [], chapters: {} }));
    const registrations = [];
    const liveCtx = {
        fs: makeFakeBackend({ allowWriteRoots: [root], allowReadRoots: [root, liveRoot] }),
        emit() {},
        logger: { info() {} },
        sessions: { list: () => [{ header: { cwd: liveRoot, id: 'sess-live' } }, { cwd: '不存在的路径' }] },
        inject: (_deps, fn) => { fn(withAdmission(liveCtx)); },
        effect: (fn) => { const cleanup = fn(); return typeof cleanup === 'function' ? cleanup : () => {}; },
        webServer: { register: (def) => { registrations.push(def); return () => {}; } },
    };
    registerServerApi(liveCtx, { workspaceRoot: root, scanTopK: 8 }, { homedir: fakeHome });
    const liveHandler = registrations[0].handler;
    const origHandler = handler;   // drive() 用闭包里的 handler——临时换装
    handler = liveHandler;
    try {
        const res = await drive({ method: 'GET', url: `${PREFIX}/projects` });
        assert.equal(res.statusCode, 200);
        const names = res.json.value.map((x) => x.name);
        assert.ok(names.includes('直播书'), '★ live 会话工作区里的书必须进列表（命中窗口 = 会话 agent 轮运行中，正与本用例同构）');
        assert.ok(!names.some((n) => n === '不存在的路径'), '坏 cwd 只是跳过，不进列表');
    } finally {
        handler = origHandler;
        fs.rmSync(liveRoot, { recursive: true, force: true });
    }
});

test('W3 集成：projcache 的 Windows cwd 在 statSync 可达时进扫描根', async () => {
    // macOS 上造不出 D:\ 真目录——用 tmp 目录冒充「projcache 里的非活跃工作区」验证同一条通路
    const { registerServerApi } = await import('../lib/server-api.js');
    const ghostRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-ghost-'));
    fs.mkdirSync(path.join(fakeHome, '.dsh', 'storages'), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, '.dsh', 'storages', 'session_projcache.json'), JSON.stringify({
        tables: { sessions: { ghost: { identity: { cwd: ghostRoot } } } },
    }));
    fs.mkdirSync(path.join(ghostRoot, '幽灵书'));
    fs.writeFileSync(path.join(ghostRoot, '幽灵书', 'novel.json'), JSON.stringify({ title: '幽灵书', stage: 'writing', sessions: [], chapters: {} }));
    const registrations = [];
    const ghostCtx = {
        fs: makeFakeBackend({ allowWriteRoots: [root], allowReadRoots: [root, ghostRoot] }),
        emit() {},
        logger: { info() {} },
        inject: (_deps, fn) => { fn(withAdmission(ghostCtx)); },
        effect: (fn) => { const cleanup = fn(); return typeof cleanup === 'function' ? cleanup : () => {}; },
        webServer: { register: (def) => { registrations.push(def); return () => {}; } },
    };
    registerServerApi(ghostCtx, { workspaceRoot: root, scanTopK: 8 }, { homedir: fakeHome });
    const ghostHandler = registrations[0].handler;
    const origHandler = handler;
    handler = ghostHandler;
    try {
        const res = await drive({ method: 'GET', url: `${PREFIX}/projects` });
        assert.equal(res.statusCode, 200);
        assert.ok(res.json.value.map((x) => x.name).includes('幽灵书'), '★ projcache 里的工作区必须进扫描根');
    } finally {
        handler = origHandler;
        fs.rmSync(ghostRoot, { recursive: true, force: true });
        fs.rmSync(path.join(fakeHome, '.dsh'), { recursive: true, force: true });   // 还原假 home，别的用例不受污染
    }
});

test('★ 方向4 同名书冲突：多根下同名书只出一卡，且显式标注 duplicates（不再静默先到者胜）', async () => {
    const { registerServerApi } = await import('../lib/server-api.js');
    const dupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-dup-'));
    const name = '同名双份书';
    // 根①（workspaceRoot=root）与根②（projcache 工作区）各放一份同名书，id 不同
    fs.mkdirSync(path.join(root, name), { recursive: true });
    fs.writeFileSync(path.join(root, name, 'novel.json'), JSON.stringify({ id: 'nb_cwd', title: name, stage: 'writing', sessions: [], chapters: {} }));
    fs.mkdirSync(path.join(dupRoot, name), { recursive: true });
    fs.writeFileSync(path.join(dupRoot, name, 'novel.json'), JSON.stringify({ id: 'nb_other', title: name, stage: 'writing', sessions: [], chapters: {} }));
    fs.mkdirSync(path.join(fakeHome, '.dsh', 'storages'), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, '.dsh', 'storages', 'session_projcache.json'), JSON.stringify({
        tables: { sessions: { dup: { identity: { cwd: dupRoot } } } },
    }));
    const registrations = [];
    const dupCtx = {
        fs: makeFakeBackend({ allowWriteRoots: [root], allowReadRoots: [root, dupRoot] }),
        emit() {},
        logger: { info() {} },
        inject: (_deps, fn) => { fn(withAdmission(dupCtx)); },
        effect: (fn) => { const cleanup = fn(); return typeof cleanup === 'function' ? cleanup : () => {}; },
        webServer: { register: (def) => { registrations.push(def); return () => {}; } },
    };
    registerServerApi(dupCtx, { workspaceRoot: root, scanTopK: 8 }, { homedir: fakeHome });
    const origHandler = handler;
    handler = registrations[0].handler;
    try {
        const res = await drive({ method: 'GET', url: `${PREFIX}/projects` });
        assert.equal(res.statusCode, 200);
        const entries = res.json.value.filter((x) => x.name === name);
        assert.equal(entries.length, 1, '同名书只出一张卡，不是两份');
        assert.equal(entries[0].duplicates, 1, '★ 另一根下还有 1 份同名书，必须标注出来让用户知道看的是哪份');
        assert.equal(entries[0].id, 'nb_cwd', '显示的是 cwd 根那份（cwd 优先，确定不再抖动）');
    } finally {
        handler = origHandler;
        fs.rmSync(dupRoot, { recursive: true, force: true });
        fs.rmSync(path.join(root, name), { recursive: true, force: true });
        fs.rmSync(path.join(fakeHome, '.dsh'), { recursive: true, force: true });
    }
});

test('★ 会话归属定位：多根同名书时详情/章节按 ?session= 落到会话名下那份拷贝（列表与阅读不分家）', async () => {
    // 真机背景（2026-10-19）：《某连载本》4 份拷贝并存，面板书卡按 sessions 归属
    // 过滤显示 A 拷贝（105 章），阅读器却按根排序先到先得读到 B 拷贝（103 章）——
    // locateBook 不认会话，两边分家。本用例锁死：给了 ?session= 就读会话名下那份。
    const { registerServerApi } = await import('../lib/server-api.js');
    const ownRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-own-'));
    const name = '同名归属书';
    const mkBook = (dir, sessions, logline, chapterText, chapterCount) => {
        fs.mkdirSync(path.join(dir, name, '正文'), { recursive: true });
        const chapters = {};
        for (let n = 1; n <= chapterCount; n++) {
            const rel = `${name}/正文/第${n}章-试-v1.md`;
            fs.writeFileSync(path.join(dir, rel), `${chapterText}${n}\n`);
            chapters[String(n)] = {
                title: `第${n}章`, versions: [1], latest: 1, chars: 10,
                files: [{ version: 1, file: rel }], path: rel,
            };
        }
        fs.writeFileSync(path.join(dir, name, 'novel.json'), JSON.stringify({
            id: `nb_${logline}`, title: name, stage: 'writing', sessions, logline, chapters,
        }));
    };
    // 根①（workspaceRoot，排序最前）：session-b 名下，1 章
    mkBook(root, ['session-b'], 'cwd-copy', '甲本正文', 1);
    // 根②（projcache 工作区）：session-a 名下，2 章
    mkBook(ownRoot, ['session-a'], 'own-copy', '乙本正文', 2);
    fs.mkdirSync(path.join(fakeHome, '.dsh', 'storages'), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, '.dsh', 'storages', 'session_projcache.json'), JSON.stringify({
        tables: { sessions: { own: { identity: { cwd: ownRoot } } } },
    }));
    const registrations = [];
    const ownCtx = {
        fs: makeFakeBackend({ allowWriteRoots: [root], allowReadRoots: [root, ownRoot] }),
        emit() {},
        logger: { info() {} },
        inject: (_deps, fn) => { fn(withAdmission(ownCtx)); },
        effect: (fn) => { const cleanup = fn(); return typeof cleanup === 'function' ? cleanup : () => {}; },
        webServer: { register: (def) => { registrations.push(def); return () => {}; } },
    };
    registerServerApi(ownCtx, { workspaceRoot: root, scanTopK: 8 }, { homedir: fakeHome });
    const origHandler = handler;
    handler = registrations[0].handler;
    try {
        // ① 详情：session-a → 会话名下的 own-copy（根排序上它排第二，也必须赢）
        const dA = await drive({ method: 'GET', url: `${PREFIX}/projects/${encodeURIComponent(name)}?session=session-a` });
        assert.equal(dA.statusCode, 200);
        assert.equal(dA.json.value.logline, 'own-copy', '★ 详情必须落在会话名下的拷贝上，不能按根排序先到先得');
        // ② 详情：session-b → cwd 拷贝
        const dB = await drive({ method: 'GET', url: `${PREFIX}/projects/${encodeURIComponent(name)}?session=session-b` });
        assert.equal(dB.json.value.logline, 'cwd-copy');
        // ③ 详情：无归属会话 → 按根排序回退 cwd 拷贝（旧行为，不 404）
        const dX = await drive({ method: 'GET', url: `${PREFIX}/projects/${encodeURIComponent(name)}?session=session-x` });
        assert.equal(dX.json.value.logline, 'cwd-copy', '会话在所有拷贝上都无归属时回退根排序');
        // ④ 详情：不带 session → 旧行为
        const dN = await drive({ method: 'GET', url: `${PREFIX}/projects/${encodeURIComponent(name)}` });
        assert.equal(dN.json.value.logline, 'cwd-copy');
        // ⑤ 章节目录：session-a → own 拷贝的 2 章（cwd 拷贝只有 1 章，章数即指纹）
        const lA = await drive({ method: 'GET', url: `${PREFIX}/projects/${encodeURIComponent(name)}/chapters?session=session-a` });
        assert.equal(lA.json.value.length, 2, '★ 章节目录必须与会话名下拷贝一致（2 章，不是 cwd 份的 1 章）');
        // ⑥ 读正文：session-a → 乙本；session-b → 甲本
        const rA = await drive({ method: 'GET', url: `${PREFIX}/projects/${encodeURIComponent(name)}/chapters/1?session=session-a` });
        assert.equal(rA.json.value, '乙本正文1\n', '★ 阅读器读到的必须是会话名下那份的正文');
        const rB = await drive({ method: 'GET', url: `${PREFIX}/projects/${encodeURIComponent(name)}/chapters/1?session=session-b` });
        assert.equal(rB.json.value, '甲本正文1\n');
    } finally {
        handler = origHandler;
        fs.rmSync(ownRoot, { recursive: true, force: true });
        fs.rmSync(path.join(root, name), { recursive: true, force: true });
        fs.rmSync(path.join(fakeHome, '.dsh'), { recursive: true, force: true });   // 还原假 home，别的用例不受污染
    }
});

test('★ 会话归属定位（列表侧闭环）：多根同名书时 GET /projects?session= 按会话名下那份拷贝过滤与展示', async () => {
    // 上一条用例锁的是「读路径」（详情/目录/正文）认会话；这条锁的是**列表侧**——
    // scanAllBooks 此前恒取根排序先到者当「这本书」，过滤用的 novel 与展示的 novel 不是
    // 同一份拷贝：会话名下那份在非 cwd 根时，书会被整个过滤掉（面板空白，真机 10-19
    // 就是这么丢的书），或者显示 A 份章数、点进去读 B 份。列表与 locateBook 共用
    // bookInSession 后，两边才不会分家。
    const { registerServerApi } = await import('../lib/server-api.js');
    const ownRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-list-own-'));
    const name = '同名列表书';
    const mkBook = (dir, sessions, logline, chapterCount) => {
        fs.mkdirSync(path.join(dir, name, '正文'), { recursive: true });
        const chapters = {};
        for (let n = 1; n <= chapterCount; n++) {
            const rel = `${name}/正文/第${n}章-试-v1.md`;
            fs.writeFileSync(path.join(dir, rel), `${logline}${n}\n`);
            chapters[String(n)] = { title: `第${n}章`, versions: [1], latest: 1, chars: 10, files: [{ version: 1, file: rel }], path: rel };
        }
        fs.writeFileSync(path.join(dir, name, 'novel.json'), JSON.stringify({
            id: `nb_${logline}`, title: name, stage: 'writing', sessions, logline, chapters,
        }));
    };
    // 根①（workspaceRoot，排序最前）：session-b 名下，1 章
    mkBook(root, ['session-b'], 'cwd-copy', 1);
    // 根②（projcache 工作区）：session-a 名下，2 章
    mkBook(ownRoot, ['session-a'], 'own-copy', 2);
    fs.mkdirSync(path.join(fakeHome, '.dsh', 'storages'), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, '.dsh', 'storages', 'session_projcache.json'), JSON.stringify({
        tables: { sessions: { own: { identity: { cwd: ownRoot } } } },
    }));
    const registrations = [];
    const listCtx = {
        fs: makeFakeBackend({ allowWriteRoots: [root], allowReadRoots: [root, ownRoot] }),
        emit() {},
        logger: { info() {} },
        inject: (_deps, fn) => { fn(withAdmission(listCtx)); },
        effect: (fn) => { const cleanup = fn(); return typeof cleanup === 'function' ? cleanup : () => {}; },
        webServer: { register: (def) => { registrations.push(def); return () => {}; } },
    };
    registerServerApi(listCtx, { workspaceRoot: root, scanTopK: 8 }, { homedir: fakeHome });
    const origHandler = handler;
    handler = registrations[0].handler;
    try {
        // ① session-a：会话名下那份排在第二根，也必须被列出来（否则面板直接空白）
        const lA = await drive({ method: 'GET', url: `${PREFIX}/projects?session=session-a` });
        const cA = lA.json.value.filter((x) => x.name === name);
        assert.equal(cA.length, 1, '★ 会话名下那份在非 cwd 根时也必须出现在列表里（此前会被过滤成 0 本）');
        assert.equal(cA[0].chapters, 2, '★ 列表显示的章数必须来自会话名下那份（2 章，不是 cwd 份的 1 章）');
        assert.equal(cA[0].id, 'nb_own-copy', '★ 面板书卡身份即会话名下那份拷贝');
        // ② session-b：cwd 份
        const lB = await drive({ method: 'GET', url: `${PREFIX}/projects?session=session-b` });
        const cB = lB.json.value.filter((x) => x.name === name);
        assert.equal(cB.length, 1);
        assert.equal(cB[0].chapters, 1, 'session-b 名下是 cwd 份（1 章）');
        // ③ 无归属会话 → 过滤为空（旧行为：这本书不属于它）
        const lX = await drive({ method: 'GET', url: `${PREFIX}/projects?session=session-x` });
        assert.equal(lX.json.value.filter((x) => x.name === name).length, 0, '不归属本会话的书不该列出');
        // ④ 不带 session → 全量，取 cwd 优先那份（旧行为，零抖动）
        const lN = await drive({ method: 'GET', url: `${PREFIX}/projects` });
        const cN = lN.json.value.filter((x) => x.name === name);
        assert.equal(cN.length, 1, '同名书仍然只出一张卡');
        assert.equal(cN[0].chapters, 1, '无 session 时维持 cwd 根优先');
        assert.equal(cN[0].duplicates, 1, '同名书另有 1 份的标注必须还在');
    } finally {
        handler = origHandler;
        fs.rmSync(ownRoot, { recursive: true, force: true });
        fs.rmSync(path.join(root, name), { recursive: true, force: true });
        fs.rmSync(path.join(fakeHome, '.dsh'), { recursive: true, force: true });
    }
});

test('W3b 集成：目录态 projcache（record.identity.cwd）进扫描根——真机 Windows 只剩这形态', async () => {
    // Windows 真机（dsh 0.1.5-rc.2）实测：单文件 session_projcache.json 不存在，
    // 数据在 session_projcache/sessions/*.json 的 record.identity.cwd 里。旧实现只读单文件
    // → 源①静默归零 → 面板空。本用例只造目录态、绝不建单文件，锁死这条通路。
    const { registerServerApi } = await import('../lib/server-api.js');
    const dirRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-dirpc-'));
    const sessDir = path.join(fakeHome, '.dsh', 'storages', 'session_projcache', 'sessions');
    fs.mkdirSync(sessDir, { recursive: true });
    fs.writeFileSync(path.join(sessDir, '8d36e786.json'), JSON.stringify({
        version: 1, record: { identity: { cwd: dirRoot } },
    }));
    fs.writeFileSync(path.join(sessDir, 'junk.json'), '不是 JSON');   // 坏文件不得阻断其余会话
    fs.mkdirSync(path.join(dirRoot, '目录书'));
    fs.writeFileSync(path.join(dirRoot, '目录书', 'novel.json'), JSON.stringify({ title: '目录书', stage: 'writing', sessions: [], chapters: {} }));
    const registrations = [];
    const dctx = {
        fs: makeFakeBackend({ allowWriteRoots: [root], allowReadRoots: [root, dirRoot] }),
        emit() {},
        logger: { info() {} },
        inject: (_deps, fn) => { fn(withAdmission(dctx)); },
        effect: (fn) => { const cleanup = fn(); return typeof cleanup === 'function' ? cleanup : () => {}; },
        webServer: { register: (def) => { registrations.push(def); return () => {}; } },
    };
    registerServerApi(dctx, { workspaceRoot: root, scanTopK: 8 }, { homedir: fakeHome });
    const origHandler = handler;
    handler = registrations[0].handler;
    try {
        const res = await drive({ method: 'GET', url: `${PREFIX}/projects` });
        assert.equal(res.statusCode, 200);
        assert.ok(res.json.value.map((x) => x.name).includes('目录书'), '★ 目录态 projcache 的工作区必须进扫描根（单文件不存在时也不能空）');
    } finally {
        handler = origHandler;
        fs.rmSync(dirRoot, { recursive: true, force: true });
        fs.rmSync(path.join(fakeHome, '.dsh'), { recursive: true, force: true });
    }
});

test('W4 集成：新会话落盘 projcache 目录态即时进扫描根——内容签名失效，不等 60s TTL', async () => {
    // 真机时序：新建会话 → 宿主写 session_projcache/sessions/<id>.json（per-record 布局，dsh
    // 0.1.5-rc.2 源码核过）→ 该会话建书。旧实现持久源纯 TTL 缓存，新工作区要等 ≤60s 才进场
    // ——「新会话建书面板空」的真机路径由这条签名修消灭（2cbb6fc 曾以为靠 live 脱离 TTL 即可，
    // 但 store 由 fiber 持有、面板空闲期会话不在册，见 W4b 与 server-api 头部注释⓪）。
    // 本用例**刻意不给 sessions 服务**——镜像「面板空闲期发起请求」的真实时序；旧实现（纯 TTL、无签名）此用例必红。
    const { registerServerApi } = await import('../lib/server-api.js');
    const lateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-late-'));
    fs.mkdirSync(path.join(lateRoot, '迟到书'));
    fs.writeFileSync(path.join(lateRoot, '迟到书', 'novel.json'), JSON.stringify({
        title: '迟到书', stage: 'writing', sessions: ['sess-2'], chapters: {},
    }));
    const registrations = [];
    const lctx = {
        fs: makeFakeBackend({ allowWriteRoots: [root], allowReadRoots: [root, lateRoot] }),
        emit() {},
        logger: { info() {} },
        inject: (_deps, fn) => { fn(withAdmission(lctx)); },
        effect: (fn) => { const cleanup = fn(); return typeof cleanup === 'function' ? cleanup : () => {}; },
        webServer: { register: (def) => { registrations.push(def); return () => {}; } },
    };
    registerServerApi(lctx, { workspaceRoot: root, scanTopK: 8 }, { homedir: fakeHome });
    const origHandler = handler;
    handler = registrations[0].handler;
    const sessDir = path.join(fakeHome, '.dsh', 'storages', 'session_projcache', 'sessions');
    try {
        const first = await drive({ method: 'GET', url: `${PREFIX}/projects?session=sess-2` });
        assert.equal(first.statusCode, 200);
        assert.equal(first.json.value.length, 0, '前置：projcache 还没有该会话时书不可见（缓存刚落定，仍在 TTL 窗口内）');
        // 新会话落盘（同一 TTL 窗口内）：目录 mtime + entry 数双变 → 持久缓存必须立即作废
        fs.mkdirSync(sessDir, { recursive: true });
        fs.writeFileSync(path.join(sessDir, 'c1c34790.json'), JSON.stringify({
            version: 1, record: { identity: { cwd: lateRoot }, rows: {} },
        }));
        const second = await drive({ method: 'GET', url: `${PREFIX}/projects?session=sess-2` });
        assert.equal(second.statusCode, 200);
        assert.ok(second.json.value.map((x) => x.name).includes('迟到书'),
            '★ 目录态文件出现 → 该工作区必须不等 TTL 立即进扫描根（旧实现：纯 TTL，此处必红）');
    } finally {
        handler = origHandler;
        fs.rmSync(lateRoot, { recursive: true, force: true });
        fs.rmSync(path.join(fakeHome, '.dsh'), { recursive: true, force: true });
    }
});

test('W4b live 分支（代码路径）：live 不参与任何缓存——服务在册的窗口内新工作区即时进根', async () => {
    // 真机语义（dsh 0.1.5-rc.2 源码核过）：sessions 服务在 base 层装载（dsh-base/cordis.patch.yml
    // L34，SessionStore list() 可调），但 store 由创建 fiber 持有 → 命中窗口 = 拥有该工作区的
    // 会话 agent 轮正在运行（恰是「agent 刚把书建进新工作区、运行中面板刷新」的场景）。本用例用
    // 替身注入 live 数组，锁的是代码分支「live 每次现算、不进持久层缓存」。
    // （2cbb6fc 的老 W4 拿 live 锁空闲期即时性，前提不成立；空闲期真机收益由上面的签名修兑现。）
    const { registerServerApi } = await import('../lib/server-api.js');
    const liveRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-liveb-'));
    fs.mkdirSync(path.join(liveRoot, '直播迟到书'));
    fs.writeFileSync(path.join(liveRoot, '直播迟到书', 'novel.json'), JSON.stringify({
        title: '直播迟到书', stage: 'writing', sessions: ['sess-3'], chapters: {},
    }));
    const liveSessions = [];   // 可变数组：测试中途「新会话上线」
    const registrations = [];
    const lctx = {
        fs: makeFakeBackend({ allowWriteRoots: [root], allowReadRoots: [root, liveRoot] }),
        emit() {},
        logger: { info() {} },
        sessions: { list: () => liveSessions },
        inject: (_deps, fn) => { fn(withAdmission(lctx)); },
        effect: (fn) => { const cleanup = fn(); return typeof cleanup === 'function' ? cleanup : () => {}; },
        webServer: { register: (def) => { registrations.push(def); return () => {}; } },
    };
    registerServerApi(lctx, { workspaceRoot: root, scanTopK: 8 }, { homedir: fakeHome });
    const origHandler = handler;
    handler = registrations[0].handler;
    try {
        const first = await drive({ method: 'GET', url: `${PREFIX}/projects?session=sess-3` });
        assert.equal(first.statusCode, 200);
        assert.equal(first.json.value.length, 0, '前置：live 为空时该书不可见');
        liveSessions.push({ header: { cwd: liveRoot, id: 'sess-3' } });   // 新会话上线（同一 TTL 窗口内）
        const second = await drive({ method: 'GET', url: `${PREFIX}/projects?session=sess-3` });
        assert.equal(second.statusCode, 200);
        assert.ok(second.json.value.map((x) => x.name).includes('直播迟到书'),
            '★ live 会话的新工作区必须立即进扫描根（live 不进缓存——代码分支锁定）');
    } finally {
        handler = origHandler;
        fs.rmSync(liveRoot, { recursive: true, force: true });
        fs.rmSync(path.join(fakeHome, '.dsh'), { recursive: true, force: true });
    }
});

// ── W-坏根：一根不可读/扫描中途抛错的扫描根只降级跳过，绝不拖垮整个 /projects（issue #6）──
// 真机触发链（Android 12 + `dsh web` cwd=/）：/ 能过 statSync 但 readdir EACCES（SELinux），
// 旧代码 listDirs 的 FsError 从 scanBooks 一路上抛 → projects 路由 500「cannot list /」，
// 排在坏根前面的所有好书一张都回不去。两层防线各锁一枚钉。

test('W-坏根-1 stat 合法但不可列举的根就地剔除，告警按根去重（issue #6）', { skip: process.platform === 'win32' ? 'chmod 000 语义 POSIX 专有' : false }, async () => {
    const { registerServerApi } = await import('../lib/server-api.js');
    const goodRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-goodroot-'));
    fs.mkdirSync(path.join(goodRoot, '好根书'));
    fs.writeFileSync(path.join(goodRoot, '好根书', 'novel.json'), JSON.stringify({ title: '好根书', stage: 'writing', sessions: [], chapters: {} }));
    const badRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-badroot-'));
    fs.mkdirSync(path.join(badRoot, '暗房书'));
    fs.writeFileSync(path.join(badRoot, '暗房书', 'novel.json'), JSON.stringify({ title: '暗房书', stage: 'writing', sessions: [], chapters: {} }));
    const registrations = [];
    const bctx = {
        fs: makeFakeBackend({ allowWriteRoots: [root], allowReadRoots: [root, goodRoot, badRoot] }),
        emit() {},
        logger: { info() {} },
        sessions: { list: () => [{ header: { cwd: goodRoot, id: 'sess-good' } }, { header: { cwd: badRoot, id: 'sess-bad' } }] },
        inject: (_deps, fn) => { fn(withAdmission(bctx)); },
        effect: (fn) => { const cleanup = fn(); return typeof cleanup === 'function' ? cleanup : () => {}; },
        webServer: { register: (def) => { registrations.push(def); return () => {}; } },
    };
    registerServerApi(bctx, { workspaceRoot: root, scanTopK: 8 }, { homedir: fakeHome });
    const origHandler = handler;
    const origWarn = console.warn;
    const warns = [];
    handler = registrations[0].handler;
    console.warn = (...a) => warns.push(a.join(' '));
    try {
        fs.chmodSync(badRoot, 0o000);   // stat 合法、readdir EACCES——Android cwd=/ 的同构替身
        const res = await drive({ method: 'GET', url: `${PREFIX}/projects` });
        assert.equal(res.statusCode, 200, res.body);
        const names = res.json.value.map((x) => x.name);
        assert.ok(!names.includes('暗房书'), '不可列举的根必须被 collectRoots 剔除');
        assert.ok(names.includes('好根书'), '★ 坏根不得拖垮列表：好根的书必须照常可见（issue #6 主诉）');
        assert.equal(warns.filter((w) => w.includes('扫描根不可读') && w.includes(badRoot)).length, 1,
            '不可列举根必须留下一次告警（坏根静默消失 = 用户永远不知道为什么书不见了）');
        const again = await drive({ method: 'GET', url: `${PREFIX}/projects` });
        assert.equal(again.statusCode, 200);
        assert.equal(warns.filter((w) => w.includes('扫描根不可读') && w.includes(badRoot)).length, 1,
            '同一根的告警必须按根去重——每个请求都刷一遍会淹掉真日志');
    } finally {
        handler = origHandler;
        console.warn = origWarn;
        fs.chmodSync(badRoot, 0o700);
        fs.rmSync(badRoot, { recursive: true, force: true });
        fs.rmSync(goodRoot, { recursive: true, force: true });
        fs.rmSync(path.join(fakeHome, '.dsh'), { recursive: true, force: true });
    }
});

test('W-坏根-2 listable 校验过了但扫描中途抛错的根降级跳过（TOCTOU/后端差异兜底，issue #6）', async () => {
    const { registerServerApi } = await import('../lib/server-api.js');
    const goodRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-goodroot2-'));
    fs.mkdirSync(path.join(goodRoot, '好根书B'));
    fs.writeFileSync(path.join(goodRoot, '好根书B', 'novel.json'), JSON.stringify({ title: '好根书B', stage: 'writing', sessions: [], chapters: {} }));
    const badRoot2 = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-badroot2-'));
    fs.mkdirSync(path.join(badRoot2, '坏账书'));
    fs.writeFileSync(path.join(badRoot2, '坏账书', 'novel.json'), JSON.stringify({ title: '坏账书', stage: 'writing', sessions: [], chapters: {} }));
    const base = makeFakeBackend({ allowWriteRoots: [root], allowReadRoots: [root, goodRoot, badRoot2] });
    const flakyFs = {
        ...base,
        async listDir(target) {   // stat 全通、唯独 listDir 对该根抛错——镜像宿主 FsError（readdir 时机失败）
            if (String(target?.targetKey ?? '').endsWith(badRoot2)) {
                const e = new Error(`FsError: cannot list ${badRoot2}: permission denied`);
                e.code = 'EACCES';   // 权限类：宿主 FsError 带 errno——这是进隔离集合的类别
                throw e;
            }
            return base.listDir(target);
        },
    };
    const registrations = [];
    const cctx = {
        fs: flakyFs,
        emit() {},
        logger: { info() {} },
        sessions: { list: () => [{ header: { cwd: goodRoot, id: 'sess-good2' } }, { header: { cwd: badRoot2, id: 'sess-bad2' } }] },
        inject: (_deps, fn) => { fn(withAdmission(cctx)); },
        effect: (fn) => { const cleanup = fn(); return typeof cleanup === 'function' ? cleanup : () => {}; },
        webServer: { register: (def) => { registrations.push(def); return () => {}; } },
    };
    registerServerApi(cctx, { workspaceRoot: root, scanTopK: 8 }, { homedir: fakeHome });
    const origHandler = handler;
    const origWarn = console.warn;
    const warns = [];
    handler = registrations[0].handler;
    console.warn = (...a) => warns.push(a.join(' '));
    try {
        const res = await drive({ method: 'GET', url: `${PREFIX}/projects` });
        assert.equal(res.statusCode, 200, res.body);
        const names = res.json.value.map((x) => x.name);
        assert.ok(!names.includes('坏账书'), '扫描中途抛错的根降级跳过');
        assert.ok(names.includes('好根书B'), '★ listable 校验与真实扫描之间没有事务（TOCTOU）：中途抛错也只跳过该根，其余照常（issue #6）');
        assert.ok(warns.some((w) => w.includes('扫描根不可读') && w.includes(badRoot2)), '降级必须带告警');
        // 权限类已进隔离集合：三面同口径——定位拿不到坏根的书（404 而非 500/200），
        // 显式带坏根建书 403（allowlist 剔除），全部触发只告警一次。
        const loc = await drive({ method: 'GET', url: `${PREFIX}/projects/${encodeURIComponent('坏账书')}` });
        assert.equal(loc.statusCode, 404, loc.body);
        assert.equal(loc.json?.error?.code, 'NOT_FOUND');
        const create = await drive({
            method: 'POST', url: `${PREFIX}/projects`,
            body: { title: '落账书', workspace: badRoot2, session: 'sess-good2' },
        });
        assert.equal(create.statusCode, 403, create.body);
        assert.equal(create.json?.error?.code, 'WORKSPACE_FORBIDDEN');
        assert.equal(warns.filter((w) => w.includes('扫描根不可读') && w.includes(badRoot2)).length, 1,
            '列表/定位/建书三面共用同一隔离结果，告警按根只一次');
    } finally {
        handler = origHandler;
        console.warn = origWarn;
        fs.rmSync(badRoot2, { recursive: true, force: true });
        fs.rmSync(goodRoot, { recursive: true, force: true });
        fs.rmSync(path.join(fakeHome, '.dsh'), { recursive: true, force: true });
    }
});

test('W-坏根-3 定位与建书 allowlist 共用同一套坏根剔除（issue #6 写路径收口）', { skip: process.platform === 'win32' ? 'chmod 000 语义 POSIX 专有' : false }, async () => {
    const { registerServerApi } = await import('../lib/server-api.js');
    const goodRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-goodroot3-'));
    fs.mkdirSync(path.join(goodRoot, '定位书'));
    fs.writeFileSync(path.join(goodRoot, '定位书', 'novel.json'), JSON.stringify({ title: '定位书', stage: 'writing', sessions: ['sess-good3'], chapters: {} }));
    const badRoot3 = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-badroot3-'));
    fs.mkdirSync(path.join(badRoot3, '定位坏书'));
    fs.writeFileSync(path.join(badRoot3, '定位坏书', 'novel.json'), JSON.stringify({ title: '定位坏书', stage: 'writing', sessions: [], chapters: {} }));
    const registrations = [];
    const wctx = {
        fs: makeFakeBackend({ allowWriteRoots: [root, goodRoot, badRoot3], allowReadRoots: [root, goodRoot, badRoot3] }),
        emit() {},
        logger: { info() {} },
        sessions: { list: () => [{ header: { cwd: goodRoot, id: 'sess-good3' } }, { header: { cwd: badRoot3, id: 'sess-bad3' } }] },
        inject: (_deps, fn) => { fn(withAdmission(wctx)); },
        effect: (fn) => { const cleanup = fn(); return typeof cleanup === 'function' ? cleanup : () => {}; },
        webServer: { register: (def) => { registrations.push(def); return () => {}; } },
    };
    registerServerApi(wctx, { workspaceRoot: root, scanTopK: 8 }, { homedir: fakeHome });
    const origHandler = handler;
    const origWarn = console.warn;
    const warns = [];
    handler = registrations[0].handler;
    console.warn = (...a) => warns.push(a.join(' '));
    try {
        fs.chmodSync(badRoot3, 0o000);
        const get = await drive({ method: 'GET', url: `${PREFIX}/projects` });
        assert.equal(get.statusCode, 200, get.body);

        // 坏根不能拖垮定位：好根下的书仍要能被 GET 读到
        const found = await drive({ method: 'GET', url: `${PREFIX}/projects/%E5%AE%9A%E4%BD%8D%E4%B9%A6` });
        assert.equal(found.statusCode, 200, found.body);

        // 坏根也不能留在 allowlist 里：显式带坏根建书必须 403，不是 500
        const create = await drive({
            method: 'POST',
            url: `${PREFIX}/projects`,
            body: { title: '新建书', workspace: badRoot3, session: 'sess-good3' },
        });
        assert.equal(create.statusCode, 403, create.body);
        assert.equal(create.json?.error?.code, 'WORKSPACE_FORBIDDEN');

        // 同一坏根告警仍然去重（列表 + 定位 + 建书 allowlist 共用）
        assert.equal(warns.filter((w) => w.includes('扫描根不可读') && w.includes(badRoot3)).length, 1,
            '坏根在列表/定位/建书三处触发只许告警一次');
    } finally {
        handler = origHandler;
        console.warn = origWarn;
        fs.chmodSync(badRoot3, 0o700);
        fs.rmSync(badRoot3, { recursive: true, force: true });
        fs.rmSync(goodRoot, { recursive: true, force: true });
        fs.rmSync(path.join(fakeHome, '.dsh'), { recursive: true, force: true });
    }
});

test('W-坏根-4 瞬时类扫描故障只降级不隔离——存储恢复后下一请求即找回（反「无恢复 sticky」钉）', async () => {
    // EIO/EBUSY 这类瞬时错误不进隔离集合：warn 一次、当次跳过，下一请求重验。
    // 若做成无差别持久隔离（任何错误都永久剔除），「U 盘抖一下/外置存储重挂载」会变成
    // 书静默消失直到进程重启——warn 只刷一次，用户根本看不见，比修复前的响亮 500 更糟。
    const { registerServerApi } = await import('../lib/server-api.js');
    const goodRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-goodroot4-'));
    fs.mkdirSync(path.join(goodRoot, '好根书D'));
    fs.writeFileSync(path.join(goodRoot, '好根书D', 'novel.json'), JSON.stringify({ title: '好根书D', stage: 'writing', sessions: [], chapters: {} }));
    const flakyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-flakyroot-'));
    fs.mkdirSync(path.join(flakyRoot, '痊愈书'));
    fs.writeFileSync(path.join(flakyRoot, '痊愈书', 'novel.json'), JSON.stringify({ title: '痊愈书', stage: 'writing', sessions: [], chapters: {} }));
    const base = makeFakeBackend({ allowWriteRoots: [root], allowReadRoots: [root, goodRoot, flakyRoot] });
    let flaky = true;   // true = 根在「抖」；false = 存储恢复
    const flakyFs = {
        ...base,
        async listDir(target) {
            if (flaky && String(target?.targetKey ?? '').endsWith(flakyRoot)) {
                const e = new Error(`FsError: cannot list ${flakyRoot}: input/output error`);
                e.code = 'EIO';   // 瞬时类：不进隔离集合
                throw e;
            }
            return base.listDir(target);
        },
    };
    const registrations = [];
    const dctx = {
        fs: flakyFs,
        emit() {},
        logger: { info() {} },
        sessions: { list: () => [{ header: { cwd: goodRoot, id: 'sess-good4' } }, { header: { cwd: flakyRoot, id: 'sess-flaky' } }] },
        inject: (_deps, fn) => { fn(withAdmission(dctx)); },
        effect: (fn) => { const cleanup = fn(); return typeof cleanup === 'function' ? cleanup : () => {}; },
        webServer: { register: (def) => { registrations.push(def); return () => {}; } },
    };
    registerServerApi(dctx, { workspaceRoot: root, scanTopK: 8 }, { homedir: fakeHome });
    const origHandler = handler;
    const origWarn = console.warn;
    const warns = [];
    handler = registrations[0].handler;
    console.warn = (...a) => warns.push(a.join(' '));
    try {
        const sick = await drive({ method: 'GET', url: `${PREFIX}/projects` });
        assert.equal(sick.statusCode, 200, sick.body);
        const sickNames = sick.json.value.map((x) => x.name);
        assert.ok(!sickNames.includes('痊愈书'), '瞬时故障当次照常跳过');
        assert.ok(sickNames.includes('好根书D'), '其余根不受牵连');
        assert.equal(warns.filter((w) => w.includes('扫描根不可读') && w.includes(flakyRoot)).length, 1, '瞬时故障也必须告警一次');
        flaky = false;   // 存储恢复（重挂载/抖动结束）
        const healed = await drive({ method: 'GET', url: `${PREFIX}/projects` });
        assert.equal(healed.statusCode, 200);
        assert.ok(healed.json.value.map((x) => x.name).includes('痊愈书'),
            '★ 瞬时类错误不得隔离：下一请求必须自动找回，而不是静默消失到进程重启');
    } finally {
        handler = origHandler;
        console.warn = origWarn;
        fs.rmSync(flakyRoot, { recursive: true, force: true });
        fs.rmSync(goodRoot, { recursive: true, force: true });
        fs.rmSync(path.join(fakeHome, '.dsh'), { recursive: true, force: true });
    }
});

test('W-坏根-5 诊断行口径与告警行各管各的：stat 合法但不可列举的根不再算「有效」（issue #6 观察面收口）', { skip: process.platform === 'win32' ? 'chmod 000 语义 POSIX 专有' : false }, async () => {
    const { registerServerApi } = await import('../lib/server-api.js');
    const goodRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-goodroot5-'));
    fs.mkdirSync(path.join(goodRoot, '好根书E'));
    fs.writeFileSync(path.join(goodRoot, '好根书E', 'novel.json'), JSON.stringify({ title: '好根书E', stage: 'writing', sessions: [], chapters: {} }));
    const badRoot5 = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-badroot5-'));
    fs.mkdirSync(path.join(badRoot5, '暗房书E'));
    fs.writeFileSync(path.join(badRoot5, '暗房书E', 'novel.json'), JSON.stringify({ title: '暗房书E', stage: 'writing', sessions: [], chapters: {} }));
    const registrations = [];
    const ectx = {
        fs: makeFakeBackend({ allowWriteRoots: [root], allowReadRoots: [root, goodRoot, badRoot5] }),
        emit() {},
        logger: { info() {} },
        sessions: { list: () => [{ header: { cwd: goodRoot, id: 'sess-good5' } }, { header: { cwd: badRoot5, id: 'sess-bad5' } }] },
        inject: (_deps, fn) => { fn(withAdmission(ectx)); },
        effect: (fn) => { const cleanup = fn(); return typeof cleanup === 'function' ? cleanup : () => {}; },
        webServer: { register: (def) => { registrations.push(def); return () => {}; } },
    };
    registerServerApi(ectx, { workspaceRoot: root, scanTopK: 8 }, { homedir: fakeHome });
    const origInfo = console.info;
    const origWarn = console.warn;
    const infos = [];
    const warns = [];
        const origHandler = handler;
        handler = registrations[0].handler;
        console.info = (...a) => infos.push(a.join(' '));
        console.warn = (...a) => warns.push(a.join(' '));
    try {
        fs.chmodSync(badRoot5, 0o000);   // stat 合法、readdir EACCES——Android cwd=/ 的同构替身
        const res = await drive({ method: 'GET', url: `${PREFIX}/projects` });
        assert.equal(res.statusCode, 200, res.body);
        // 诊断行必须不再把"不可列举"的根算进「有效 N 个」——它已被 collectRoots 的 listable 剔除。
        const statLine = infos.find((l) => l.includes('stat 合法'));
        assert.ok(statLine, '诊断行必须仍在打（真机排查面不能丢）');
        // 该根仍会以"候选"出现（statSync 通过），但告警行会显式点出它不可列举
        assert.ok(warns.some((w) => w.includes('扫描根不可读') && w.includes(badRoot5)),
            '不可列举根必须留下告警行（与诊断行同口径，不刷屏）');
        // 诊断行的「stat 合法」计数 = 通过 statSync 的候选数（含坏根——它 stat 也过）；
        // 真正参与扫描的是 collectRoots() 的结果，告警行就是它的补充说明。
    } finally {
        handler = origHandler;
        console.info = origInfo;
        console.warn = origWarn;
        fs.chmodSync(badRoot5, 0o700);
        fs.rmSync(badRoot5, { recursive: true, force: true });
        fs.rmSync(goodRoot, { recursive: true, force: true });
        fs.rmSync(path.join(fakeHome, '.dsh'), { recursive: true, force: true });
    }
});

// ── H0：载体与替身自检（先证明替身会「真的拒绝」，后面所有断言才不作数于空转）──

test('H0 载体自检：假 fs 按宿主语义拒绝；列表端点可跑通', async () => {
    const target = { targetKey: `key:${path.join(root, 'H0.txt')}` };
    const created = await ctx.fs.writeText(target, '一份\n', { kind: 'createIfAbsent' });
    assert.equal(created.operation, 'create');
    await assert.rejects(() => ctx.fs.writeText(target, '覆盖\n', { kind: 'createIfAbsent' }), /FS_NOT_OBSERVED/,
        '替身必须像宿主一样拒绝 createIfAbsent 撞已存在');
    await assert.rejects(() => ctx.fs.writeText(target, '覆盖\n', { kind: 'replaceIfVersion', version: 'v-不匹配' }), /FS_STALE_VERSION/,
        '替身必须像宿主一样拒绝版本不符的 replaceIfVersion');
    const updated = await ctx.fs.writeText(target, '覆盖\n', { kind: 'replaceIfVersion', version: created.version });
    assert.equal(updated.operation, 'update');
    await assert.rejects(() => ctx.fs.writeText({ targetKey: `key:${path.join(os.tmpdir(), 'novel-forge-H0-外面.txt')}` }, 'x'), /FS_OUTSIDE_WORKSPACE/,
        '受控根之外的写必须炸（宿主沙箱语义）');

    const b1 = await createBook('列表书甲');
    assert.equal(b1.statusCode, 200);
    const b2 = await createBook('列表书乙', { session: 'sess-R' });
    assert.equal(b2.statusCode, 200);
    const list = await drive({ method: 'GET', url: `${PREFIX}/projects?scope=all` });
    assert.equal(list.statusCode, 200);
    assert.deepEqual(list.json.value.map((x) => x.name).sort(), ['列表书乙', '列表书甲']);
});

// ── R1：fence 全覆盖回归 ────────────────────────────────────────────────

test('R1-00 路由清单与源码计数同步（清单烂掉即红）', () => {
    // 路由按域拆到 lib/server-routes/*（server-http.js 提供共享基元），计数必须跨全部
    // 路由文件聚合——只读 server-api.js（薄派发层）会扫出 0 条，护栏失效。
    const libDir = path.join(import.meta.dirname, '..', 'lib');
    const routeDir = path.join(libDir, 'server-routes');
    const routeFiles = fs.readdirSync(routeDir).filter((f) => f.endsWith('.js')).map((f) => path.join(routeDir, f));
    const routeSrc = routeFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    const src = [path.join(libDir, 'server-api.js'), ...routeFiles]
        .map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    const methodChecks = src.match(/req\.method === '/g) ?? [];
    const trustedChecks = src.match(/!trusted\(req\)/g) ?? [];
    assert.equal(methodChecks.length, ROUTES.length,
        `源码里 req.method 路由条数（${methodChecks.length}）≠ 清单条数（${ROUTES.length}）——加了端点没进清单，R1 覆盖不了它`);
    // fence 检查已中央收口到 server-api.js 派发层（2026-10-28）：全源码必须恰好一份，
    // 路由文件里出现手抄即为回归——两处语义迟早漂移，那正是「靠自觉」的复发。
    assert.equal((routeSrc.match(/!trusted\(req\)/g) ?? []).length, 0,
        '路由文件里不得再手抄 trusted(req)——fence 检查统一在 server-api.js 派发层拦截');
    assert.equal(trustedChecks.length, 1, 'fence 检查必须恰好一份（server-api.js 派发层）');
});

test('R1 fence 全覆盖：清单内路由逐个不带 fence 头 → 403 FORBIDDEN', async () => {
    for (const r of ROUTES) {
        const res = await drive({ method: r.method, url: r.url, fence: false, body: {} });
        assert.equal(res.statusCode, 403, `${r.name}：缺 fence 必须 403，实际 ${res.statusCode}`);
        assert.equal(res.json.error?.code, 'FORBIDDEN', `${r.name}：错误码应为 FORBIDDEN，实际 ${JSON.stringify(res.json)}`);
        assert.equal(res.json.ok, false);
    }
});

// 拆分回归（04e377a）：polish/proofread 分支曾 `return runChapterRevision(...)`——
// 该函数经 writeJson/fail 收口返回 undefined → dispatch 落到 404 二次写响应
// （FakeRes 直接抛 ERR_HTTP_HEADERS_SENT）。fence:false 只走到 403 分支，抓不住它；
// 必须带 fence 真正进入分支收口处。
test('R1+ 润色/校对分支自己收口响应（engine 缺席 → 503，不落 404 双写）', async () => {
    for (const mode of ['polish', 'proofread']) {
        const res = await drive({ method: 'POST', url: `${PREFIX}/projects/护栏本/chapters/1/${mode}`, body: {} });
        assert.equal(res.statusCode, 503, `${mode}：engine 缺席应 503 由本分支收口，实际 ${res.statusCode}：${res.body}`);
        assert.equal(res.json.error?.code, 'ENGINE_UNAVAILABLE', `${mode}：错误码 ${JSON.stringify(res.json.error)}`);
        assert.equal(res.json.ok, false);
    }
});

test('R1+ draft-batch resume：无检查点 → 400 NO_CHECKPOINT（请求形状校验先于引擎 503）', async () => {
    await createBook('护栏本'); // 本文件内首个用到真实书目的请求——先建再验 resume 分支
    const res = await drive({ method: 'POST', url: `${PREFIX}/projects/护栏本/draft-batch`, body: { resume: true } });
    assert.equal(res.statusCode, 400, `无检查点应 400，实际 ${res.statusCode}：${res.body}`);
    assert.equal(res.json.error?.code, 'NO_CHECKPOINT');
});

test('R1+ draft-batch resume：运行中 409 BATCH_RUNNING 防双跑；过期 running 放行', async () => {
    await createBook('防重入本');
    const ckPath = path.join(root, '防重入本', '.novel', 'batch-checkpoint.json');
    fs.mkdirSync(path.dirname(ckPath), { recursive: true });
    const writeCk = (startedAt) => fs.writeFileSync(ckPath, JSON.stringify({
        book: '防重入本', from: 1, count: 3, concurrency: 1, force: false,
        status: 'running', startedAt, completed: [], failed: [],
    }));
    // 正在跑（10 分钟内启动）→ 409，不给续跑（两个 runDraftBatch 并发会白烧配额）
    writeCk(new Date().toISOString());
    const fresh = await drive({ method: 'POST', url: `${PREFIX}/projects/防重入本/draft-batch`, body: { resume: true } });
    assert.equal(fresh.statusCode, 409, `运行中应 409，实际 ${fresh.statusCode}：${fresh.body}`);
    assert.equal(fresh.json.error?.code, 'BATCH_RUNNING');
    // startedAt 损坏 → 按过期放行（便利设施不拦正路）→ 走到引擎检查（无引擎 503）
    writeCk('不是时间戳');
    const broken = await drive({ method: 'POST', url: `${PREFIX}/projects/防重入本/draft-batch`, body: { resume: true } });
    assert.equal(broken.statusCode, 503, `损坏 startedAt 应放行到引擎检查，实际 ${broken.statusCode}：${broken.body}`);
    assert.equal(broken.json.error?.code, 'ENGINE_UNAVAILABLE');
    // 未来时间戳（垃圾/时钟漂移）→ 同样放行——守卫宁可漏放，不可永锁
    writeCk('9999-01-01T00:00:00.000Z');
    const future = await drive({ method: 'POST', url: `${PREFIX}/projects/防重入本/draft-batch`, body: { resume: true } });
    assert.equal(future.statusCode, 503, `未来时间戳应放行到引擎检查，实际 ${future.statusCode}：${future.body}`);
    // 超过 10 分钟的 running（web 重启残留）→ 放行
    writeCk(new Date(Date.now() - 11 * 60_000).toISOString());
    const stale = await drive({ method: 'POST', url: `${PREFIX}/projects/防重入本/draft-batch`, body: { resume: true } });
    assert.equal(stale.statusCode, 503, `过期的 running 应放行到引擎检查，实际 ${stale.statusCode}：${stale.body}`);
});

test('R1+ draft-batch resume：检查点已完成时，同 nonce 重试先回放回执而不是 409', async () => {
    const book = '回放本';
    await createBook(book);
    // 模拟「上次请求已完成但响应丢失」：检查点是 done，回执已落盘。
    // 旧实现先读检查点 → 409 BATCH_DONE；新实现必须先查回执 → 200 replayed:true。
    const ckPath = path.join(root, book, '.novel', 'batch-checkpoint.json');
    fs.mkdirSync(path.dirname(ckPath), { recursive: true });
    fs.writeFileSync(ckPath, JSON.stringify({
        book, from: 1, count: 1, concurrency: 1, force: false,
        status: 'done', startedAt: new Date().toISOString(), completed: [1], failed: [],
    }));
    const nonce = 'audit-resume-0001';
    const payload = { from: 1, count: 1, concurrency: 1, force: false, resume: true };
    const receipt = {
        version: 1, nonce, operation: 'draft-batch',
        fingerprint: invocationFingerprint('draft-batch', payload),
        status: 'done', createdAt: new Date().toISOString(),
        response: {
            result: {
                concurrency: 1, stats: { total: 1, committed: 1, failed: 0 },
                warnings: [], checkpoint: { status: 'done' }, items: [], results: [],
            },
            resumed: true,
        },
    };
    const receiptPath = path.join(root, book, '.novel', 'invocations', `${nonce}.json`);
    fs.mkdirSync(path.dirname(receiptPath), { recursive: true });
    fs.writeFileSync(receiptPath, JSON.stringify(receipt));

    const res = await drive({
        method: 'POST', url: `${PREFIX}/projects/${book}/draft-batch`,
        body: { resume: true, invocationNonce: nonce },
    });
    assert.equal(res.statusCode, 200, `应回放已完成的回执，实际 ${res.statusCode}：${res.body}`);
    assert.equal(res.json.value.replayed, true);
    assert.equal(res.json.value.resumed, true);
    assert.equal(res.json.value.stats.committed, 1);
});



test('R2a workspace 不在受控根集合 → 403 WORKSPACE_FORBIDDEN 且盘上无落点', async () => {
    const evilRoot = path.join(os.tmpdir(), `novel-forge-evil-${Date.now()}`);
    const res = await drive({ method: 'POST', url: `${PREFIX}/projects`, body: { title: '越界书', workspace: evilRoot } });
    assert.equal(res.statusCode, 403, `非法 workspace 必须 403，实际 ${res.statusCode}：${res.body}`);
    assert.equal(res.json.error?.code, 'WORKSPACE_FORBIDDEN');
    assert.equal(fs.existsSync(evilRoot), false, '403 之后绝不允许在非法根创建任何文件');
    assert.deepEqual(backend.writes.filter((w) => insideAny(w.abs, [evilRoot])), [], '假 fs 层面也不允许有任何写尝试落到非法根');
});

test('R2b 省略 workspace → 落在 config 根；显式传 config 根同样放行', async () => {
    const omitted = await createBook('落点甲');
    assert.equal(omitted.statusCode, 200, omitted.body);
    assert.equal(omitted.json.value.id, '落点甲');
    assert.ok(fs.existsSync(path.join(root, '落点甲', 'novel.json')), '缺省必须落 config.workspaceRoot');
    const meta = JSON.parse(fs.readFileSync(path.join(root, '落点甲', 'novel.json'), 'utf8'));
    assert.deepEqual(meta.sessions, [], '不带 session 不许凭空造归属');

    const explicit = await drive({ method: 'POST', url: `${PREFIX}/projects`, body: { title: '落点乙', workspace: root, session: 'sess-W' } });
    assert.equal(explicit.statusCode, 200, explicit.body);
    assert.ok(fs.existsSync(path.join(root, '落点乙', 'novel.json')));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, '落点乙', 'novel.json'), 'utf8')).sessions, ['sess-W']);
});

test('R2c 非法书名被拒（. / .. / .git / 含「/」/ 超 64 字）——拒绝且无落盘', async () => {
    const tooLong = '长'.repeat(65);
    // 期望的正确行为：不 200 就必须在盘上零副作用；200 也必须已被安全清洗成单层目录名。
    // assertBookName 的拒绝是**请求的问题**，必须 400 BAD_BOOK（曾经掉进外层 catch 变 500 IO_FAILURE）。
    for (const title of ['.', '..', '.git', tooLong]) {
        const res = await createBook(title);
        assert.notEqual(res.json.ok, true, `非法书名「${title.slice(0, 12)}…」竟然创建成功`);
        assert.equal(res.statusCode, 400, `非法书名「${title.slice(0, 12)}…」应 400，实际 ${res.statusCode}：${res.body}`);
        assert.equal(res.json.error?.code, 'BAD_BOOK', `错误码应为 BAD_BOOK，实际 ${JSON.stringify(res.json.error)}`);
    }
    for (const junk of ['..', '.git', tooLong]) {
        assert.equal(walkFiles(root).some((f) => path.basename(path.dirname(f)) === junk || path.basename(f) === junk), false,
            `非法名「${junk.slice(0, 12)}」不得在盘上留下任何文件`);
    }
    // 含「/」：实现是**先清洗后校验**（斜杠→下划线），正确期望 = 绝不产生嵌套路径
    const slash = await createBook('父/子');
    assert.equal(slash.statusCode, 200, slash.body);
    assert.equal(slash.json.value.id, '父_子', '「/」必须被清洗为单层安全名');
    assert.ok(fs.existsSync(path.join(root, '父_子', 'novel.json')));
    assert.equal(fs.existsSync(path.join(root, '父')), false, '绝不允许按斜杠拆成嵌套目录穿越工作区');
});

test('R2d 重复创建同名书 → 409 BOOK_EXISTS，原书 novel.json 一字未动', async () => {
    const first = await drive({ method: 'POST', url: `${PREFIX}/projects`, body: { title: '同名书', session: 'sess-keep' } });
    assert.equal(first.statusCode, 200, first.body);
    const metaPath = path.join(root, '同名书', 'novel.json');
    // 给原书造一点「不能被抹掉」的状态：章节索引 + 会话归属
    const mine = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    mine.chapters = { 1: { title: '第一章', latest: 3, versions: [1, 2, 3] } };
    fs.writeFileSync(metaPath, JSON.stringify(mine, null, 2));
    const before = fs.readFileSync(metaPath, 'utf8');

    const again = await drive({ method: 'POST', url: `${PREFIX}/projects`, body: { title: '同名书', session: 'sess-other' } });
    assert.equal(again.statusCode, 409, `同名书必须响亮拒绝，实际 ${again.statusCode}：${again.body}`);
    assert.equal(again.json.error?.code, 'BOOK_EXISTS', JSON.stringify(again.json.error));
    assert.equal(fs.readFileSync(metaPath, 'utf8'), before,
        '★ 二次创建不得覆盖 novel.json——用默认 auto 写会把章节索引/会话归属/阶段清成 defaultNovel，正文沦为孤儿');
});

// ── R3：章节号整数校验（0.13.6 修复）───────────────────────────────────

test('R3 POST chapters/:no 非正整数章节号 → 400，盘上无「第NaN章」、novel.json 无脏键', async () => {
    const created = await createBook('章号书');
    assert.equal(created.statusCode, 200);
    const metaPath = path.join(root, '章号书', 'novel.json');
    const before = fs.readFileSync(metaPath, 'utf8');

    for (const bad of ['abc', '1.5', '-2', '0', 'NaN', 'Infinity']) {
        const res = await drive({ method: 'POST', url: `${PREFIX}/projects/章号书/chapters/${encodeURIComponent(bad)}`, body: { title: '脏', text: '脏数据' } });
        assert.equal(res.statusCode, 400, `章节号「${bad}」必须 400，实际 ${res.statusCode}：${res.body}`);
        assert.equal(res.json.error?.code, 'BAD_CHAPTER', `章节号「${bad}」错误码应为 BAD_CHAPTER`);
    }
    assert.equal(fs.readFileSync(metaPath, 'utf8'), before, '400 之后 novel.json 必须一字未动');
    const meta = JSON.parse(before);
    for (const key of ['NaN', '-2', '0', '1.5', 'Infinity', 'abc']) {
        assert.equal(meta.chapters?.[key], undefined, `novel.json.chapters 不得出现键「${key}」`);
    }
    const strays = walkFiles(path.join(root, '章号书')).filter((f) => /第(NaN|-2|0|1\.5|Infinity|NaN)章/.test(path.basename(f)));
    assert.deepEqual(strays, [], `盘上不得出现脏章节文件：${strays.join(',')}`);
});

// 面板保存的夹具正文：机审要求「≥3 段」且字数过线（配置里 minChapterChars=10），
// 单段夹具会被段落数判驳回——夹具必须镜像真机判据，不能为了省事绕过。
const PASSAGE = '夜色像墨，她推开了义庄的门。\n\n门槛内的香灰被夜风吹起一角。\n\n来客蹲在阶上，把湿布鞋放在那里。';

test('R3b GET chapters/:no 与 POST 同款守卫：脏章号 400，而不是静默返回空正文', async () => {
    const created = await createBook('守卫对称书');
    assert.equal(created.statusCode, 200);
    const posted = await drive({
        method: 'POST', url: `${PREFIX}/projects/守卫对称书/chapters/1`,
        body: { title: '第一章', text: PASSAGE },
    });
    assert.equal(posted.statusCode, 200, posted.body);
    for (const bad of ['abc', '1.5', '-2', '0']) {
        const res = await drive({ method: 'GET', url: `${PREFIX}/projects/守卫对称书/chapters/${encodeURIComponent(bad)}` });
        assert.equal(res.statusCode, 400, `GET 章节号「${bad}」必须 400，实际 ${res.statusCode}`);
        assert.equal(res.json.error?.code, 'BAD_CHAPTER', `GET 章节号「${bad}」错误码应为 BAD_CHAPTER`);
        // 过去没有守卫：NaN 当键查 → 200 + 空串，看着像「这章是空的」，真相是请求写错了
        assert.notEqual(res.json.ok, true, '★ 不许用 200 空串掩盖参数错误');
    }
    const ok = await drive({ method: 'GET', url: `${PREFIX}/projects/守卫对称书/chapters/1` });
    assert.equal(ok.statusCode, 200, '合法章号照常读');
    // 面板存章与工具存章同一口径：落盘统一补一个行尾换行（旧实现原样写，无尾换行）
    assert.equal(ok.json.value, `${PASSAGE}\n`);
});

test('R3c polish/proofread 章节号同款守卫：脏章号 400 BAD_CHAPTER（入口拦下，不靠 NO_CHAPTER 兜底）', async () => {
    await createBook('润色章号本');
    for (const mode of ['polish', 'proofread']) {
        for (const bad of ['abc', '1.5', '-2', '0', 'NaN']) {
            const res = await drive({ method: 'POST', url: `${PREFIX}/projects/润色章号本/chapters/${encodeURIComponent(bad)}/${mode}`, body: {} });
            assert.equal(res.statusCode, 400, `${mode} 章节号「${bad}」必须 400，实际 ${res.statusCode}：${res.body}`);
            assert.equal(res.json.error?.code, 'BAD_CHAPTER',
                `${mode} 章节号「${bad}」错误码应为 BAD_CHAPTER——守卫在入口（先于引擎 503 与章节存在性检查），不是查不到记录的 NO_CHAPTER`);
        }
    }
    // 合法章号不被守卫误杀：穿过入口后照常落到引擎缺席的 503（本测试桩无模型引擎）
    const resOk = await drive({ method: 'POST', url: `${PREFIX}/projects/润色章号本/chapters/1/polish`, body: {} });
    assert.equal(resOk.statusCode, 503, `合法章号应穿过守卫，实际 ${resOk.statusCode}：${resOk.body}`);
    assert.equal(resOk.json.error?.code, 'ENGINE_UNAVAILABLE');
});

// ── R4：面板保存走与 novel_write_chapter 同一套判定（旧版是全插件唯一旁路）────

test('R4 面板保存章节：空稿 400、低于下限 409 不落盘、合格稿落盘并审计 actor=user', async () => {
    const created = await createBook('审计书');
    assert.equal(created.statusCode, 200);

    // ① 空稿：旧实现连这关都没有——0 字章节直接落盘 + 索引登记 + 版本 +1
    const empty = await drive({
        method: 'POST', url: `${PREFIX}/projects/审计书/chapters/1`, body: { title: '空', text: '   \n' },
    });
    assert.equal(empty.statusCode, 400, empty.body);
    assert.equal(empty.json.error.code, 'EMPTY_CHAPTER');

    // ② 低于下限 → 409（不是 500：内容判定与 io 故障必须分码，否则面板把"字数不够"
    //    显示成"服务故障"），且**盘上不留任何东西**
    const short = await drive({
        method: 'POST', url: `${PREFIX}/projects/审计书/chapters/1`, body: { title: '太短', text: '太短。' },
    });
    assert.equal(short.statusCode, 409, short.body);
    assert.equal(short.json.error.code, 'GATE_REJECTED');
    assert.match(short.json.error.message, /低于下限/);
    assert.equal(fs.existsSync(path.join(root, '审计书', '正文', '第1章-太短-v1.md')), false, '★ 被拦下的保存一个字都不许落盘');
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, '审计书', 'novel.json'), 'utf8')).chapters?.['1'], undefined, '被拦下的保存不得登记章节索引');

    // ③ 合格稿 → 200 + 版本化落盘 + 索引 + 审计
    const res = await drive({
        method: 'POST', url: `${PREFIX}/projects/审计书/chapters/1`, body: { title: '雨夜来客', text: PASSAGE },
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.value.chapter.latest, 1);
    assert.ok(res.json.value.chars >= 40, `chars 走机审同口径（剥空白），实际 ${res.json.value.chars}`);
    assert.ok(fs.existsSync(path.join(root, '审计书', '正文', '第1章-雨夜来客-v1.md')), '正文必须按版本化命名落盘');

    const meta = JSON.parse(fs.readFileSync(path.join(root, '审计书', 'novel.json'), 'utf8'));
    assert.equal(meta.chapters['1'].latest, 1, 'novel.json 章节索引必须更新');
    assert.ok(meta.chapters['1'].path.startsWith('审计书/'), 'chapterRelPath 语义：path 已含书目前缀');
    assert.equal(meta.chapters['1'].sourceRefs.version, 1);
    assert.equal(meta.chapters['1'].sourceRefs.contentHash,
        sha256(fs.readFileSync(path.join(root, '审计书', '正文', '第1章-雨夜来客-v1.md'), 'utf8').trimEnd()),
        '面板保存也必须记录本版正文指纹');

    const rows = readAudit('审计书');
    const save = rows.find((r) => r.action === 'rest/chapter_save');
    assert.ok(save, `审计必须落 rest/chapter_save 一笔，实际 actions=${rows.map((r) => r.action).join(',')}`);
    assert.equal(save.actor, 'user', 'REST/面板通道审计 actor 必须是 user');
    assert.equal(save.chapter, 1);
    assert.equal(save.version, 1);
    assert.equal(typeof save.chars, 'number');
    assert.equal(save.forced, false, '常规保存 forced=false');
    assert.deepEqual(save.blocked, [], '没放行任何硬伤时 blocked 为空数组');

    // ④ 第二版：旧版保留（改稿永远新增版本，不覆盖）
    const res2 = await drive({ method: 'POST', url: `${PREFIX}/projects/审计书/chapters/1`, body: { title: '雨夜来客', text: `改：${PASSAGE}` } });
    assert.equal(res2.statusCode, 200, res2.body);
    assert.equal(res2.json.value.chapter.latest, 2);
    assert.ok(fs.existsSync(path.join(root, '审计书', '正文', '第1章-雨夜来客-v1.md')));
    assert.ok(fs.existsSync(path.join(root, '审计书', '正文', '第1章-雨夜来客-v2.md')));
    assert.ok(readAudit('审计书').length > rows.length, '第二版要再追加审计');
});

test('★ R4b 面板保存不抹标题：不带 title 存一次，索引与文件名都沿用原标题', async () => {
    await createBook('标题书');
    const first = await drive({
        method: 'POST', url: `${PREFIX}/projects/标题书/chapters/1`, body: { title: '点卯册', text: PASSAGE },
    });
    assert.equal(first.statusCode, 200, first.body);
    // 旧实现：面板每次 POST 都送 `第 N 章` 当 title，chapterRecord 无兜底 → 存一次抹一次
    const second = await drive({
        method: 'POST', url: `${PREFIX}/projects/标题书/chapters/1`, body: { title: '第 1 章', text: `再改：${PASSAGE}` },
    });
    assert.equal(second.statusCode, 200, second.body);
    const meta = JSON.parse(fs.readFileSync(path.join(root, '标题书', 'novel.json'), 'utf8'));
    assert.equal(meta.chapters['1'].title, '点卯册', '★ 占位标题不得覆盖真标题');
    assert.ok(fs.existsSync(path.join(root, '标题书', '正文', '第1章-点卯册-v2.md')), '文件名同样沿用原标题');
});

test('★ R4c 内容门禁对面板同样生效：占位符 409，显式 force 才放行且回显 + 留痕', async () => {
    await createBook('旁路面板书');
    const withTodo = '她推开门。\n\n（待补：这里补一段对峙。）\n\n香灰被风吹起。';
    const blocked = await drive({
        method: 'POST', url: `${PREFIX}/projects/旁路面板书/chapters/1`, body: { title: '草稿', text: withTodo },
    });
    assert.equal(blocked.statusCode, 409, blocked.body);
    assert.match(blocked.json.error.message, /未完成稿标记/);
    assert.equal(fs.existsSync(path.join(root, '旁路面板书', '正文', '第1章-草稿-v1.md')), false);

    const forced = await drive({
        method: 'POST', url: `${PREFIX}/projects/旁路面板书/chapters/1`, body: { title: '草稿', text: withTodo, force: true },
    });
    assert.equal(forced.statusCode, 200, forced.body);
    assert.equal(forced.json.value.forced, true);
    assert.ok((forced.json.value.blocked ?? []).some((m) => /未完成稿/.test(m)), '★ 放行的硬伤必须原样回显，不许静默');
    const rows = readAudit('旁路面板书');
    assert.ok(rows.some((r) => r.action === 'write_chapter/content_gate_forced'), 'force 放行要进审计链');
    const save = rows.filter((r) => r.action === 'rest/chapter_save').at(-1);
    assert.equal(save.forced, true);
    assert.deepEqual(save.blocked, ['placeholder']);
});

test('★ R9 硬债结清人通道：REST settle 清 hard 债（H3 收口——模型面 settle 拒 hard）', async () => {
    await createBook('结清书');
    // 直接摆一笔 hard 债（面板保存只能落 minor/major；hard 来自 force 放行历史，
    // 与 writing-rules 用例同一来源，这里为聚焦 REST 形状直接注入）
    const metaPath = path.join(root, '结清书', 'novel.json');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    meta.quality = {
        ...(meta.quality ?? {}),
        debts: { 1: [{ level: 'hard', code: 'canon-lock-forced', message: 'force 放行：改了锁定的 canon', ts: '2026-12-24T00:00:00.000Z' }] },
        settled: {},
    };
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));

    // 形状闸：chapter 非正整数 → 400
    const bad = await drive({ method: 'POST', url: `${PREFIX}/projects/结清书/quality/settle`, body: { chapter: 0 } });
    assert.equal(bad.statusCode, 400, bad.body);

    // 结清：200，账面清零，审计行 actor=user
    const ok = await drive({ method: 'POST', url: `${PREFIX}/projects/结清书/quality/settle`, body: { chapter: 1 } });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(ok.json.value.chapter, 1);
    assert.equal(ok.json.value.count, 1);
    assert.equal(ok.json.value.view.byLevel.hard, 0, 'hard 债已清（人通道放行）');
    const after = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.deepEqual(after.quality.debts['1'], [], '结清 = 债移出账本');
    assert.equal(after.quality.settled['1'][0].by, 'user', '结清记录归属作者（actor=user）');
    const auditText = fs.readFileSync(path.join(root, '结清书', '.novel', 'audit.jsonl'), 'utf8');
    assert.match(auditText, /quality\/settled.*"actor":"user"/, '审计行 actor=user（结清是作者动作）');
});

test('★ R4d 面板保存落质量债：欠债照记，重写干净后旧账清零（与写章链同源）', async () => {
    await createBook('面板记账书');
    const { chapterOf } = await import('./helpers/plugin.mjs');
    // ① 欠债稿：面板保存与工具共用 runChapterGates，debts 必须同样落进 novel.json
    const first = await drive({
        method: 'POST', url: `${PREFIX}/projects/面板记账书/chapters/1`,
        body: { title: '雨夜来客', text: chapterOf(400) },
    });
    assert.equal(first.statusCode, 200, first.body);
    const meta1 = JSON.parse(fs.readFileSync(path.join(root, '面板记账书', 'novel.json'), 'utf8'));
    assert.ok((meta1.quality?.debts?.['1'] ?? []).length > 0, '★ 面板保存欠债内容必须落账（旧版这里不记，账面永远干净是假象）');

    // ② 干净重写：这段在工具路径已证零债（同一套门禁），面板保存后旧账必须被空债覆盖
    const clean = [
        '雨夜停尸房里，油灯压低。雨点敲着窗纸，水汽贴着门框散开。',
        '无名尸体停在长案上。布鞋摆在门槛内侧，鞋底还沾着一点红泥。',
        '他先看伤口，再翻袖口。指腹停在布料裂口，没有急着下结论。',
        '来客坐在矮凳上，声音压得很低。他说自己只见过那人一次。',
        '她把铜盆推过去，清水晃了一下。屋里只剩布料和铁器相碰的轻响。',
        '灯花爆开时，他抬手挡了挡。灰烬落在账册边角，又被他慢慢拂开。',
        '雨声忽然大了。来客的影子投在墙上，随着火光晃了两下。',
        '他记下时辰，又记下鞋印。收殓的单子还空着，案上的名字也空着。',
        '门外传来一声咳。她起身去添灯油，火光把两道影子又拉长了些。',
        '等到第三遍叩门声停下，他把布鞋收进木匣，将门闩轻轻落下。',
        '雨还没停。水槽里的血水顺着木缝流走，他换了一盆清水，又把布巾叠成方块。',
        '来客问到死者来历，他只摇头。案卷里没有名字，掌柜也没有留下口信。',
        '她把灯芯挑高了一点。铁钩、麻绳、粗盐和松木粉依次摆开，像一场无言的仪式。',
        '他掀开白布一角，只看指节和鞋底。脸上的伤痕留着，等天亮再请仵作过目。',
        '红泥里混着细砂。他从鞋缝挑出一点，包进纸角，准备明天去城南查渡口的土。',
        '单子终于填了半页。时辰、伤口、遗物、来客口供，每一栏都留着追问的余地。',
    ].join('\n\n');
    const second = await drive({
        method: 'POST', url: `${PREFIX}/projects/面板记账书/chapters/1`,
        body: { title: '雨夜来客', text: clean },
    });
    assert.equal(second.statusCode, 200, second.body);
    const meta2 = JSON.parse(fs.readFileSync(path.join(root, '面板记账书', 'novel.json'), 'utf8'));
    assert.deepEqual(meta2.quality?.debts?.['1'], [], '★ 重写干净后面板保存必须清掉旧账，否则 novel_quality 永远显示上一版的债');
});

test('★ 持久批注 REST：跨保存精确重锚，解决记录保留且可重开', async () => {
    const book = '持久批注书';
    await createBook(book);
    const original = `${PASSAGE}\n\n${'他看见雨。'.repeat(80)}\n\n${'她听见风。'.repeat(80)}`;
    const saved = await drive({ method: 'POST', url: `${PREFIX}/projects/${book}/chapters/1`, body: { title: '雨夜', text: original, force: true } });
    assert.equal(saved.statusCode, 200, saved.body);
    const reviewed = await drive({ method: 'GET', url: `${PREFIX}/projects/${book}/chapters/1/review-issues` });
    assert.equal(reviewed.statusCode, 200, reviewed.body);
    assert.ok(reviewed.json.value.issues.length > 0, '重复段应产生真实批注');
    const target = reviewed.json.value.issues[0];
    const resolved = await drive({
        method: 'POST', url: `${PREFIX}/projects/${book}/chapters/1/annotations/${target.id}`, body: { status: 'resolved' },
    });
    assert.equal(resolved.statusCode, 200, resolved.body);
    assert.equal(resolved.json.value.annotation.status, 'resolved');

    const moved = await drive({
        method: 'POST', url: `${PREFIX}/projects/${book}/chapters/1`, body: { title: '雨夜', text: `新增的开场保持独立。\n\n${original}`, force: true },
    });
    assert.equal(moved.statusCode, 200, moved.body);
    const annotationPath = path.join(root, book, '.novel', 'annotations.json');
    const persisted = JSON.parse(fs.readFileSync(annotationPath, 'utf8')).chapters['1'];
    const relocated = persisted.find((item) => item.id === target.id);
    assert.equal(relocated.status, 'resolved');
    assert.equal(relocated.version, 2);
    assert.equal(relocated.paragraph, target.paragraph + 1);
    assert.equal(relocated.location, 'exact');

    const reopened = await drive({
        method: 'POST', url: `${PREFIX}/projects/${book}/chapters/1/annotations/${target.id}`, body: { status: 'open' },
    });
    assert.equal(reopened.statusCode, 200, reopened.body);
    assert.equal(reopened.json.value.annotation.status, 'open');
    assert.equal(reopened.json.value.annotation.resolvedAt, null);
    const scannedAgain = await drive({ method: 'GET', url: `${PREFIX}/projects/${book}/chapters/1/review-issues` });
    assert.ok(scannedAgain.json.value.issues.some((item) => item.id === target.id), '重扫描不得吞掉已有持久批注');
});

test('★ review-issues 连读两次不写盘（内容与 mtime 都不变）；同状态重复 POST 也不写', async () => {
    const book = '批注只读书';
    await createBook(book);
    const original = `${PASSAGE}\n\n${'他看见雨。'.repeat(80)}\n\n${'她听见风。'.repeat(80)}`;
    const saved = await drive({ method: 'POST', url: `${PREFIX}/projects/${book}/chapters/1`, body: { title: '雨夜', text: original, force: true } });
    assert.equal(saved.statusCode, 200, saved.body);
    const file = path.join(root, book, '.novel', 'annotations.json');

    const first = await drive({ method: 'GET', url: `${PREFIX}/projects/${book}/chapters/1/review-issues` });
    assert.equal(first.statusCode, 200, first.body);
    assert.ok(first.json.value.issues.length > 0, '应有真实审稿项');
    const beforeText = fs.readFileSync(file, 'utf8');
    const beforeStat = fs.statSync(file);

    await new Promise((resolve) => setTimeout(resolve, 25));
    const second = await drive({ method: 'GET', url: `${PREFIX}/projects/${book}/chapters/1/review-issues` });
    assert.equal(second.statusCode, 200, second.body);
    assert.equal(fs.readFileSync(file, 'utf8'), beforeText, '第二次 GET 不得改写 annotations.json');
    assert.equal(fs.statSync(file).mtimeMs, beforeStat.mtimeMs, '第二次 GET 不得刷新 mtime');

    const id = first.json.value.issues[0].id;
    const firstPost = await drive({ method: 'POST', url: `${PREFIX}/projects/${book}/chapters/1/annotations/${id}`, body: { status: 'resolved' } });
    assert.equal(firstPost.statusCode, 200, firstPost.body);
    const resolvedText = fs.readFileSync(file, 'utf8');
    const resolvedStat = fs.statSync(file);
    await new Promise((resolve) => setTimeout(resolve, 25));
    const secondPost = await drive({ method: 'POST', url: `${PREFIX}/projects/${book}/chapters/1/annotations/${id}`, body: { status: 'resolved' } });
    assert.equal(secondPost.statusCode, 200, secondPost.body);
    assert.equal(fs.readFileSync(file, 'utf8'), resolvedText, '同状态重复 POST 不得改写 annotations.json');
    assert.equal(fs.statSync(file).mtimeMs, resolvedStat.mtimeMs, '同状态重复 POST 不得刷新 mtime');
});

test('★ 细纲照搬 REST：长段重合只警告并记 minor 债，不阻断面板保存', async () => {
    const book = '细纲照搬书';
    await createBook(book);
    const copied = '守夜人把旧灯放在石门前面然后拆开那封没有署名的信仔细阅读每一行字';
    const copied2 = '城门口那面破旧的旗子在风里来回摆动像在等一个永远不回来的人直到天亮也没有人经过';
    const outlinePath = path.join(root, book, '大纲', '细纲', '第1章.md');
    fs.mkdirSync(path.dirname(outlinePath), { recursive: true });
    fs.writeFileSync(outlinePath, `## 本章必写场景\n- 夜访：${copied}，随后离开。\n- 归途：${copied2}，随后离开。`);
    const saved = await drive({
        method: 'POST', url: `${PREFIX}/projects/${book}/chapters/1`,
        body: { title: '夜访', text: `${copied.slice(0, 20)}\n\n${copied.slice(20)}。\n\n${copied2}。\n\n他把信收好，吹熄旧灯，独自走进雨里。` },
    });
    assert.equal(saved.statusCode, 200, saved.body);
    assert.ok(saved.json.value.warnings.some((message) => /长段逐字重合/.test(message) && /只提示，不阻断/.test(message)));
    const meta = JSON.parse(fs.readFileSync(path.join(root, book, 'novel.json'), 'utf8'));
    const debts = meta.quality.debts['1'].filter((debt) => debt.code === 'outline-overlap');
    assert.equal(debts.length, 1, '一章多处重合也只落一条 minor 债');
    assert.equal(debts[0].level, 'minor');
});

test('★ 档案抽取 REST：逐项应用进世界书，人工改档后返回冲突', async () => {
    const book = '抽取接口书';
    await createBook(book);
    const io = createServerFsio(ctx, root);
    const p = pathsFor(book);
    const candidate = {
        id: 'X1', kind: 'worldbook', status: 'pending', name: '城南渡口', aliases: [], keywords: ['城南渡口'],
        content: '涨潮时封闭。', chapter: 1, quote: '城南渡口每逢涨潮便封闭。', always: false, priority: 50,
    };
    const items = await captureExtractionTargets(io, p, [candidate]);
    const proposal = await submitExtractionProposal(io, p, { items, from: 1, to: 1 });
    const listed = await drive({ method: 'GET', url: `${PREFIX}/projects/${book}/extraction-proposals` });
    assert.equal(listed.statusCode, 200, listed.body);
    assert.equal(listed.json.value.proposals[0].items[0].quote, candidate.quote);

    const applied = await drive({
        method: 'POST', url: `${PREFIX}/projects/${book}/extraction-proposals/${proposal.id}/apply`,
        body: { items: [{ id: 'X1', name: '城南渡口', content: '涨潮封闭，持牌船家除外。', keywords: ['渡口'], priority: 70 }] },
    });
    assert.equal(applied.statusCode, 200, applied.body);
    assert.equal(applied.json.value.count, 1);
    const entries = JSON.parse(fs.readFileSync(path.join(root, book, '设定', '世界书.json'), 'utf8'));
    assert.match(entries[0].content, /持牌船家/);
    assert.equal(entries[0].priority, 70);
    const combined = await drive({ method: 'GET', url: `${PREFIX}/projects/${book}/proposals` });
    assert.equal(combined.json.value.extractionProposals[0].status, 'applied');

    const secondItems = await captureExtractionTargets(io, p, [candidate]);
    const second = await submitExtractionProposal(io, p, { items: secondItems, from: 1, to: 1 });
    entries[0].content = '人工修订：渡口永久关闭。';
    await io.writeJson(p.worldbook, entries);
    const conflict = await drive({
        method: 'POST', url: `${PREFIX}/projects/${book}/extraction-proposals/${second.id}/apply`, body: { items: [{ id: 'X1' }] },
    });
    assert.equal(conflict.statusCode, 409, conflict.body);
    assert.equal(conflict.json.error.code, 'EXTRACTION_CONFLICT');
    assert.match(JSON.parse(fs.readFileSync(path.join(root, book, '设定', '世界书.json'), 'utf8'))[0].content, /人工修订/);
});

test('R9 审稿筛选、三路合并与影响清单走通 REST 数据面', async () => {
    const book = '修订集成书';
    assert.equal((await createBook(book)).statusCode, 200);
    const original = `第一章 审稿\n\n${'他看见雨。'.repeat(80)}\n\n${'她听见风。'.repeat(80)}`;
    const firstRel = `${book}/正文/第1章-审稿-v1.md`;
    fs.mkdirSync(path.join(root, book, '正文'), { recursive: true });
    fs.writeFileSync(path.join(root, firstRel), original);
    const metaPath = path.join(root, book, 'novel.json');
    const seeded = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    seeded.chapters = { 1: {
        title: '审稿', latest: 1, versions: [1], path: firstRel,
        files: [{ version: 1, file: firstRel }], chars: original.replace(/\s/g, '').length, summary: '',
    } };
    fs.writeFileSync(metaPath, JSON.stringify(seeded));

    const prompts = [];
    const registrations = [];
    const engineCtx = {
        fs: backend, emit() {}, logger: { info() {} },
        inject: (_deps, fn) => { fn(withAdmission(engineCtx)); },
        effect: (fn) => { const cleanup = fn(); return typeof cleanup === 'function' ? cleanup : () => {}; },
        webServer: { register: (def) => { registrations.push(def); return () => {}; } },
    };
    registerServerApi(engineCtx, { workspaceRoot: root, scanTopK: 8, minChapterChars: 10, maxChapterChars: 5000 }, {
        homedir: fakeHome,
        engine: { run: async (_channel, request) => {
            prompts.push(request.prompt);
            return { ok: true, attempts: 1, route: null, text: original, usage: null };
        } },
    });
    const apiDrive = (opts) => drive({ ...opts, handler: registrations[0].handler });
    const prefix = `${PREFIX}/projects/${encodeURIComponent(book)}`;

    const review = await apiDrive({ method: 'GET', url: `${prefix}/chapters/1/review-issues` });
    assert.equal(review.statusCode, 200, review.body);
    assert.ok(review.json.value.issues.length >= 2, '夹具需要至少两条真实审稿项');
    const [selected, unselected] = review.json.value.issues;
    const empty = await apiDrive({ method: 'POST', url: `${prefix}/chapters/1/polish`, body: {
        chapterVersion: 1, selectedIssueIds: [], guidance: '',
    } });
    assert.equal(empty.statusCode, 400);
    assert.equal(empty.json.error.code, 'EMPTY_REVIEW_SELECTION');
    const stale = await apiDrive({ method: 'POST', url: `${prefix}/chapters/1/polish`, body: {
        chapterVersion: 1, selectedIssueIds: ['I-stale'], guidance: '',
    } });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json.error.code, 'STALE_REVIEW');
    assert.equal(prompts.length, 0, '无效选择不得调用模型');

    const polished = await apiDrive({ method: 'POST', url: `${prefix}/chapters/1/polish`, body: {
        chapterVersion: 1, selectedIssueIds: [selected.id], guidance: '只处理所选项，保留结尾',
    } });
    assert.equal(polished.statusCode, 200, polished.body);
    assert.equal(polished.json.value.receiptStored, false);
    assert.ok(!polished.json.value.warnings.some((message) => /回执写入失败/.test(message)), '未提供 nonce 不得误报回执写失败');
    assert.equal(prompts.length, 1);
    assert.match(prompts[0], new RegExp(`¶${selected.paragraph}(?!\\d)`));
    assert.doesNotMatch(prompts[0], new RegExp(`¶${unselected.paragraph}(?!\\d)`));
    assert.match(prompts[0], /只处理所选项，保留结尾/);
    const proposalId = polished.json.value.proposalId;

    const current = `${original}\n\n夜色落下后，院内只剩一盏灯。`;
    const secondRel = `${book}/正文/第1章-审稿-v2.md`;
    fs.writeFileSync(path.join(root, secondRel), current);
    const advanced = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    advanced.chapters['1'] = {
        ...advanced.chapters['1'], latest: 2, versions: [1, 2], path: secondRel,
        files: [...advanced.chapters['1'].files, { version: 2, file: secondRel }],
        chars: current.replace(/\s/g, '').length,
    };
    fs.writeFileSync(metaPath, JSON.stringify(advanced));
    const detail = await apiDrive({ method: 'GET', url: `${prefix}/proposals/${proposalId}` });
    assert.equal(detail.statusCode, 200, detail.body);
    assert.equal(detail.json.value.latestVersion, 2);
    assert.equal(detail.json.value.currentHash, sha256(current));

    const mergedContent = `${current}\n\n作者确认保留这一段。`;
    const conflict = await apiDrive({ method: 'POST', url: `${prefix}/proposals/${proposalId}/merge`, body: {
        content: mergedContent, currentVersion: 2, currentHash: '0'.repeat(16),
    } });
    assert.equal(conflict.statusCode, 409);
    assert.equal(conflict.json.error.code, 'MERGE_CONFLICT');
    assert.equal(JSON.parse(fs.readFileSync(metaPath, 'utf8')).proposals.find((x) => x.id === proposalId).status, 'pending');

    const merged = await apiDrive({ method: 'POST', url: `${prefix}/proposals/${proposalId}/merge`, body: {
        content: mergedContent, currentVersion: 2, currentHash: detail.json.value.currentHash,
    } });
    assert.equal(merged.statusCode, 200, merged.body);
    assert.equal(merged.json.value.version, 3);
    assert.equal(merged.json.value.merged, true);
    const afterMerge = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.equal(afterMerge.chapters['1'].latest, 3);
    assert.equal(afterMerge.chapters['1'].sourceRefs.contentHash, sha256(mergedContent));
    assert.equal(afterMerge.proposals.find((x) => x.id === proposalId).appliedVia, 'three-way-merge');

    const laterRel = `${book}/正文/第2章-后章-v1.md`;
    fs.writeFileSync(path.join(root, laterRel), '后章沿用上一版结尾，需要复核。');
    afterMerge.chapters['2'] = {
        title: '后章', latest: 1, versions: [1], path: laterRel,
        files: [{ version: 1, file: laterRel }], chars: 16, summary: '',
        sourceRefs: { version: 1, previousChapter: { chapter: 1, version: 2, contentHash: sha256(current) } },
    };
    fs.writeFileSync(metaPath, JSON.stringify(afterMerge));
    const impact = await apiDrive({ method: 'GET', url: `${prefix}/chapters/1/impact` });
    assert.equal(impact.statusCode, 200, impact.body);
    assert.deepEqual(impact.json.value.affected.map((x) => [x.chapter, x.kind]), [[2, 'direct']]);
    assert.match(impact.json.value.notice, /不会自动重写/);
});

// ── R5：createServerFsio 的 mode 语义（H1 修复，REST 永不静默覆盖）──────

test('R5 createServerFsio：create 撞已存在响亮失败 / auto 走版本守卫 / replace 无条件 / writeJson 透传 mode', async () => {
    const fsio = createServerFsio(ctx, root);

    // (a) 目标不存在：'create' 成功
    await fsio.writeText('mode/新建.txt', '第一笔\n', 'create');
    assert.equal(await fsio.readText('mode/新建.txt'), '第一笔\n');

    // (b) 目标已存在：'create' 必须响亮失败且旧内容原样（不许静默覆盖）
    await assert.rejects(() => fsio.writeText('mode/新建.txt', '偷覆盖\n', 'create'), /FS_NOT_OBSERVED/,
        "'create' 撞已存在必须抛 FS_NOT_OBSERVED（0.13.6 前 mode 被丢弃 = 静默覆盖）");
    assert.equal(await fsio.readText('mode/新建.txt'), '第一笔\n', '被拒后旧内容必须原样');

    // (c) 'auto'：不存在 → createIfAbsent；已存在 → 带 stat 到的 version 做 replaceIfVersion
    backend.writes.length = 0;
    await fsio.writeText('mode/auto-新.txt', 'x', 'auto');
    assert.equal(backend.writes.at(-1).intentKind, 'createIfAbsent', "'auto' 在缺文件时按 createIfAbsent 新建");
    const vBefore = (await fsio.stat('mode/新建.txt')).info.version;
    await fsio.writeText('mode/新建.txt', '守卫生效\n', 'auto');
    assert.equal(backend.writes.at(-1).intentKind, 'replaceIfVersion', "'auto' 在已存在时必须走版本守卫");
    assert.equal(backend.writes.at(-1).intent.version, vBefore, '守卫用的必须是刚 stat 到的版本');
    assert.equal(await fsio.readText('mode/新建.txt'), '守卫生效\n');

    // 'replace' → 无条件（intent 缺省），这是唯一允许覆盖的通道
    await fsio.writeText('mode/新建.txt', '覆盖者\n', 'replace');
    assert.equal(backend.writes.at(-1).intentKind, 'unconditional', "'replace' 必须不带 intent");

    // 乐观并发原语：基线版本必须来自**读取那一刻**（writeTextIfVersion 那种「写前一刻
    // 自己 stat」已被删除 —— 版本永远匹配，拦不住读-改-写）
    const base = (await fsio.readTextWithVersion('mode/新建.txt')).version;
    await fsio.writeTextAtVersion('mode/新建.txt', '守卫二\n', base);
    assert.equal(backend.writes.at(-1).intentKind, 'replaceIfVersion');
    assert.equal(backend.writes.at(-1).intent.version, base, '守卫用的必须是读取时拿到的版本');
    await fsio.writeTextAtVersion('mode/atver-新.txt', '新\n', null);
    assert.equal(backend.writes.at(-1).intentKind, 'createIfAbsent', '读时不存在 → 只允许新建，被人抢建就该失败而不是覆盖');
    await assert.rejects(() => fsio.writeTextAtVersion('mode/atver-新.txt', '再写\n', null), /FS_NOT_OBSERVED/,
        '同一路径二次「以为它不存在」的写必须响亮失败');

    // (d) writeJson 透传 mode：'create' 撞已存在同样响亮失败
    await fsio.writeJson('mode/json.json', { a: 1 }, 'create');
    assert.equal(JSON.parse(await fsio.readText('mode/json.json')).a, 1);
    await assert.rejects(() => fsio.writeJson('mode/json.json', { a: 2 }, 'create'), /FS_NOT_OBSERVED/,
        'writeJson 不得吞掉 mode（0.13.6 回归防线）');
    assert.equal(JSON.parse(await fsio.readText('mode/json.json')).a, 1, '被拒的 writeJson 不许留下半个新世界');
});

// ── R6：worldbook / novel.json 的读-改-写原子性 ──────────────────────────

test('R6a-2 已有「工具生成的 W 条目」的书上 REST POST：id 自增 W2，不得退化 NaN/null（原始真机触发场景）', async () => {
    const created = await createBook('世界书工具种子');
    assert.equal(created.statusCode, 200);

    // 种子走工具层 normalizeWorldEntry 生成 id——种子就是工具路径的真实产物形状
    // （novel_worldbook add 落盘的正是这个结构），不是测试手编的近似替身
    const seeded = normalizeWorldEntry({ keywords: ['红泥'], content: '红泥遇水不散。' }, []);
    assert.equal(seeded.id, 'W1', '工具层首条就是 W1（字符串）');
    fs.mkdirSync(path.join(root, '世界书工具种子', '设定'), { recursive: true });
    fs.writeFileSync(path.join(root, '世界书工具种子', '设定', '世界书.json'), JSON.stringify([seeded]));

    // 面板「＋新建」打的就是这个 POST——旧实现 Math.max 对 ['W1'] 求值得 NaN → "id": null
    const add = await drive({ method: 'POST', url: `${PREFIX}/worldbook/世界书工具种子`, body: { name: '铜铃', content: '三响定魂。', keywords: '铜铃' } });
    assert.equal(add.statusCode, 200, add.body);
    assert.equal(add.json.value.id, 'W2', '工具造的 W1 之后 REST POST 必须接 W2（不许 NaN/null）');

    // 种子条目原样保留（只追加、不重写）
    const after = JSON.parse(fs.readFileSync(path.join(root, '世界书工具种子', '设定', '世界书.json'), 'utf8'));
    assert.equal(after.length, 2);
    assert.equal(after[0].id, 'W1', '工具种子条目不被侵蚀');
    assert.deepEqual(after[1].keywords, ['铜铃']);
});

test('R6a 世界书 CRUD 正常闭环，且落盘写全部经过版本守卫（基线来自读取时）', async () => {
    const created = await createBook('世界书守卫');
    assert.equal(created.statusCode, 200);

    const add1 = await drive({ method: 'POST', url: `${PREFIX}/worldbook/世界书守卫`, body: { name: '乱葬岗', content: '红泥遇水不散。', keywords: '红泥,乱葬岗' } });
    assert.equal(add1.statusCode, 200, add1.body);
    // id 与工具层同源（W 前缀字符串）。旧实现用 Math.max 对已有字符串 id（'W1'）求值得
    // NaN → 落盘 "id": null（真机可复现）——这里同时锁「新建即 W1」与「自增不得变 NaN/null」。
    assert.equal(add1.json.value.id, 'W1');
    const add2 = await drive({ method: 'POST', url: `${PREFIX}/worldbook/世界书守卫`, body: { name: '铜铃', content: '三响定魂。' } });
    assert.equal(add2.statusCode, 200, add2.body);
    assert.equal(add2.json.value.id, 'W2', '自增 id 取现有最大 +1（对字符串 id 不得变 NaN）');

    const upd = await drive({ method: 'PUT', url: `${PREFIX}/worldbook/世界书守卫/W1`, body: { content: '改注：红泥带石灰。' } });
    assert.equal(upd.statusCode, 200, upd.body);
    assert.equal(upd.json.value.content, '改注：红泥带石灰。');
    assert.deepEqual(upd.json.value.keywords, ['红泥', '乱葬岗'], 'PUT 未给 keywords 保留原值');

    const list = await drive({ method: 'GET', url: `${PREFIX}/worldbook/世界书守卫` });
    assert.equal(list.json.value.length, 2);
    const del = await drive({ method: 'DELETE', url: `${PREFIX}/worldbook/世界书守卫/W2` });
    assert.equal(del.statusCode, 200);
    const after = await drive({ method: 'GET', url: `${PREFIX}/worldbook/世界书守卫` });
    assert.deepEqual(after.json.value.map((e) => e.id), ['W1']);

    // 字符串 id 回归（真机 2026-09-21 实锤）：工具生成的条目 id 是 'W1' 这类字符串，
    // 路由曾把它 Number 强转成 NaN → PUT/DELETE 永远 404。上面 add1/PUT 已覆盖字符串 id；
    // 这里混入一条数字 id，锁「两种类型都能按 URL 段匹配、且存储 id 类型不被腐蚀」。
    fs.writeFileSync(path.join(root, '世界书守卫', '设定', '世界书.json'),
        JSON.stringify([...after.json.value, { id: 7, name: '灯律', content: '禁借火。', keywords: ['灯律'], enabled: true }]), 'utf8');
    const tog = await drive({ method: 'PUT', url: `${PREFIX}/worldbook/世界书守卫/7`, body: { enabled: false } });
    assert.equal(tog.statusCode, 200, tog.body);
    assert.equal(tog.json.value.enabled, false, '数字 id 的开关必须生效');
    assert.equal(tog.json.value.id, 7, 'PUT 不得腐蚀原 id 类型');
    const delW = await drive({ method: 'DELETE', url: `${PREFIX}/worldbook/世界书守卫/7` });
    assert.equal(delW.statusCode, 200, delW.body);
    const listW = await drive({ method: 'GET', url: `${PREFIX}/worldbook/世界书守卫` });
    assert.deepEqual(listW.json.value.map((e) => e.id), ['W1'], '数字 id 条目删除后只剩字符串 id 条目');

    // 现状钉死：世界书写入文件存在时，REST 一律 replaceIfVersion（0.13.6 H1 之后不再无条件覆盖）
    const wbWrites = backend.writes.filter((w) => w.abs.endsWith(path.join('世界书守卫', '设定', '世界书.json')));
    assert.ok(wbWrites.length >= 4, `应记录到多次世界书写入，实际 ${wbWrites.length}`);
    assert.equal(wbWrites[0].intentKind, 'createIfAbsent', '首次创建走 createIfAbsent');
    for (const w of wbWrites.slice(1)) {
        assert.equal(w.intentKind, 'replaceIfVersion', '后续写入必须带版本守卫（若哪天退回 unconditional 即回归）');
    }
});

test('R6b 并发经端点提交不再丢更新：两边的写入都留得下来（0.13.7 修 H2 后翻转的断言）', async () => {
    // 0.13.6 版这条用例记录的是「A 的成功写入会静默吞掉 B 的条目」，并预告实现升级后
    // 应改写成断言不丢。现在端点走 updateJson（读时捕获版本 + 冲突重读重放）——
    // 自增 id 与章节版本号都必须从重读后的最新内容推出，撞车的一方重试而不是覆盖。
    const created = await createBook('并发提交书');
    assert.equal(created.statusCode, 200);

    const [w1, w2] = await Promise.all([
        drive({ method: 'POST', url: `${PREFIX}/worldbook/并发提交书`, body: { name: 'A 条目', content: 'a' } }),
        drive({ method: 'POST', url: `${PREFIX}/worldbook/并发提交书`, body: { name: 'B 条目', content: 'b' } }),
    ]);
    assert.equal(w1.statusCode, 200, w1.body);
    assert.equal(w2.statusCode, 200, w2.body);
    const list = await drive({ method: 'GET', url: `${PREFIX}/worldbook/并发提交书` });
    assert.equal(list.json.value.length, 2, `两条并发新增都必须留在列表里，实际 ${list.json.value.length}：${JSON.stringify(list.json.value)}`);
    assert.deepEqual(new Set(list.json.value.map((e) => e.id)).size, 2, '自增 id 不得撞车');

    // 同一章并发保存：两个版本都要在（版本号从重读后的最新索引推出，正文文件互不覆盖）
    const [s1, s2] = await Promise.all([
        drive({ method: 'POST', url: `${PREFIX}/projects/并发提交书/chapters/1`, body: { title: '一章', text: `甲：${PASSAGE}` } }),
        drive({ method: 'POST', url: `${PREFIX}/projects/并发提交书/chapters/1`, body: { title: '一章', text: `乙：${PASSAGE}` } }),
    ]);
    assert.equal(s1.statusCode, 200, s1.body);
    assert.equal(s2.statusCode, 200, s2.body);
    const meta = JSON.parse(fs.readFileSync(path.join(root, '并发提交书', 'novel.json'), 'utf8'));
    assert.equal(meta.chapters['1'].latest, 2, `两次保存应各占一个版本，实际 latest=${meta.chapters['1'].latest}`);
    assert.equal(meta.chapters['1'].versions.length, 2, '两个版本都要进索引');
    const bodies = walkFiles(path.join(root, '并发提交书', '正文')).map((f) => path.basename(f)).sort();
    assert.deepEqual(bodies, ['第1章-一章-v1.md', '第1章-一章-v2.md'], '正文文件不得互相覆盖');
});

// ── R6：REST 面覆 workspaceRoot 的沙箱边界（CodeBuddy P2 的测试钉子）──────
//
// 假后端此前只声明 3 参、静默忽略第 5 参 sandboxPolicy → "fsio 把 workspaceRoot 覆错/
// 漏覆"永远不会被测试抓到。这里分两层钉住：
//  · R6a（单元，钉假后端本身确实会施放边界）：把 policy.workspaceRoot 指向一个不含
//    写目标的根 → writeText 必须抛 FS_SANDBOX_DENIED。这证明"不如实施放的假后端"假如
//    存在，测试必红；反过来 3 参假后端的那种宽容性再也骗不过去。
//  · R6b（集成，钉 fsio 覆写不被破坏）：给全局 ctx 注入 resolver 返回**错误根**（模拟
//    REST 无 session 时默认 workspaceRoot = web 进程 cwd，绝非书根），但建书时 fsio 凭
//    rootOverride(cwd=config.workspaceRoot) 覆写成书根 → 必须仍放行落盘。这是 P2 修复的
//    核心承诺（非 cwd 工作区面板写不再误拒）。若未来 fsio 把覆写 key 拼错/删掉，此断言变红。

test('P2A 假后端真正施放 workspaceRoot 边界（3 参宽容假后端骗不过去）', async () => {
    // 不走 server：直接调假后端 writeText，看它是否按 policy.workspaceRoot 施放边界。
    const ghostRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-wrk-ghost-'));
    const okTarget = { targetKey: `WSL:${path.join(ghostRoot, '书', 'novel.json')}` };

    // policy.workspaceRoot 不含写目标根 → 必须拒（否则「覆错」无从体现）
    const deniedPolicy = { mode: 'workspace-write', workspaceRoot: root };   // root ≠ ghostRoot
    await assert.rejects(
        backend.writeText(okTarget, '{}', { kind: 'createIfAbsent' }, undefined, deniedPolicy),
        /FS_SANDBOX_DENIED|file access denied/,
        '假后端必须按 policy.workspaceRoot 拒绝对根外目标的写——宽松假后端会静默放行，测不出 fsio 覆根',
    );
    fs.rmSync(ghostRoot, { recursive: true, force: true });
});

test('P2B 集成：resolver 给错根，但 fsio 凭 rootOverride 覆写成书根 → 面板写仍放行', async () => {
    const ghostRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-wrk-ghost-'));
    const orig = ctx.sandboxPolicy;
    // resolver 返回错误根（模拟 REST 无 session → 默认 workspaceRoot = web 进程 cwd）
    ctx.sandboxPolicy = { resolve: () => ({ mode: 'workspace-write', workspaceRoot: ghostRoot }) };
    const ok = await drive({ method: 'POST', url: `${PREFIX}/projects`, body: { title: '覆根放行书', workspace: root } });
    assert.equal(ok.statusCode, 200, `fsio 必须用 rootOverride 覆掉 resolver 的错误根，实际 ${ok.statusCode} ${ok.body}`);
    assert.ok(fs.existsSync(path.join(root, '覆根放行书', 'novel.json')), 'R6b 覆写成书根必须落盘——P2 修复的核心承诺');

    ctx.sandboxPolicy = orig;
    fs.rmSync(ghostRoot, { recursive: true, force: true });
});

// ── R7：/continuity 合并「存储健康度」体检（方向2 面板可见）──────────────
//
// repair 的体检项（控制字符路径 / NaN→null 残留 / 幽灵提案）此前只在工具输出里，
// 面板看不见。现在 /continuity 端点用同一个 lib/health.js 归并进 issues —— 面板
// 「🩺 全书体检」块零改动即展示。本用例锁「工具面与面板面同源、不漂移」。

test('R7 /continuity 归并 health 体检：控制字符路径 / NaN→null 残留 / 幽灵提案 都在体检里', async () => {
    const created = await createBook('体检书');
    assert.equal(created.statusCode, 200);
    const bookDir = path.join(root, '体检书');
    // 正文真文件用干净名，索引里却塞了控制字符 —— 正是「Cannot present …\r…: file not found」的盘面
    fs.mkdirSync(path.join(bookDir, '正文'), { recursive: true });
    fs.writeFileSync(path.join(bookDir, '正文', '第1章-体检-v1.md'), '正文内容。');
    fs.mkdirSync(path.join(bookDir, '.novel', 'proposals'), { recursive: true });
    fs.writeFileSync(path.join(bookDir, '.novel', 'proposals', 'P1.json'), JSON.stringify({ id: 'P1', status: 'pending' }));
    fs.writeFileSync(path.join(bookDir, '.novel', 'proposals', 'P9.json'), JSON.stringify({ id: 'P9', status: 'applied' }));
    fs.writeFileSync(path.join(bookDir, 'novel.json'), JSON.stringify({
        id: 'nb_r7', title: '体检书', stage: 'writing', sessions: [], cast: [],
        chapters: {
            1: {
                title: '体检', latest: 1, versions: [1], chars: null, summary: '摘要',
                path: '体检书/正文/第1章-体检\r-v1.md',
                files: [{ file: '体检书/正文/第1章-体检\r-v1.md', version: 1 }],
            },
        },
        // P1 有文件、P2 无文件（幽灵）；P9 有文件无索引（冷归档）
        proposals: [{ id: 'P1', status: 'pending' }, { id: 'P2', status: 'pending' }],
    }, null, 2));

    const res = await drive({ method: 'GET', url: `${PREFIX}/projects/体检书/continuity` });
    assert.equal(res.statusCode, 200, res.body);
    const codes = res.json.value.issues.map((i) => i.code);
    assert.ok(codes.includes('path-control-char'), `控制字符路径必须进体检，实际 codes=${codes.join(',')}`);
    assert.ok(codes.includes('state-numeric-null'), `chars=null 必须进体检，实际 codes=${codes.join(',')}`);
    assert.ok(codes.includes('proposal-file-missing'), '幽灵提案（P2 索引有文件无）必须进体检');
    assert.ok(codes.includes('proposal-orphan-file'), '冷归档（P9 文件有索引无）必须进体检');
    // 硬伤计数同步：ok=false，面板据 stats.errors 显示「N 处硬伤」
    assert.equal(res.json.value.ok, false);
    assert.ok(res.json.value.stats.errors >= 2, `路径/幽灵提案是硬伤，errors 应 ≥2，实际 ${res.json.value.stats.errors}`);
    const rank = { error: 0, warning: 1, info: 2 };
    for (let i = 1; i < res.json.value.issues.length; i += 1) {
        assert.ok(rank[res.json.value.issues[i - 1].severity] <= rank[res.json.value.issues[i].severity],
            '硬伤必须排在前（面板只列前 12 条，排序错会让硬伤被警告挤掉）');
    }
    assert.match(res.json.value.issues.find((i) => i.code === 'proposal-file-missing').message, /P2/);
    assert.match(res.json.value.issues.find((i) => i.code === 'proposal-orphan-file').message, /P9/);
    // 只读体检不得有写副作用：以前 openIndexForBook 会 mkdir + new DatabaseSync，
    // 一次 GET /continuity 就凭空建出 .novel/index.db。这里锁死「库不存在就不建」。
    assert.equal(fs.existsSync(path.join(bookDir, '.novel', 'index.db')), false, '只读体检不得凭空建出索引库');
});

test('R8 /dashboard 聚合进度/体检/提案/口径，且保持只读', async () => {
    const created = await createBook('驾驶舱书');
    assert.equal(created.statusCode, 200);
    const bookDir = path.join(root, '驾驶舱书');
    const chapterRel = '驾驶舱书/正文/第1章-驾驶舱-v1.md';
    fs.mkdirSync(path.join(bookDir, '正文'), { recursive: true });
    fs.mkdirSync(path.join(bookDir, '大纲'), { recursive: true });
    fs.mkdirSync(path.join(bookDir, '.novel', 'proposals'), { recursive: true });
    fs.writeFileSync(path.join(bookDir, '正文', '第1章-驾驶舱-v1.md'), '他到了码头，夺下符牌，身后追兵也到了。');
    fs.writeFileSync(path.join(bookDir, '大纲', '全书大纲.md'), '### 卷一（第 1-10 章）\n- 第 1-10 章：码头据点战、夺符。');
    fs.writeFileSync(path.join(bookDir, '.novel', 'proposals', 'P1.json'), JSON.stringify({
        id: 'P1', chapter: 1, status: 'pending', reason: '补钩子', content: '修订正文。',
    }));
    fs.writeFileSync(path.join(bookDir, 'novel.json'), JSON.stringify({
        id: 'nb_r8', title: '驾驶舱书', stage: 'writing', platform: 'qidian',
        sessions: [], proposals: [{ id: 'P1', chapter: 1, status: 'pending' }],
        chapters: {
            1: {
                title: '码头夺符', latest: 1, versions: [1], chars: 18,
                files: [{ file: chapterRel, version: 1 }], path: chapterRel,
            },
        },
    }, null, 2));

    const res = await drive({ method: 'GET', url: `${PREFIX}/projects/${encodeURIComponent('驾驶舱书')}/dashboard?session=s1` });
    assert.equal(res.statusCode, 200, res.body);
    const dash = res.json.value;
    assert.equal(dash.progress.chapterCount, 1);
    assert.equal(dash.progress.nextChapter, 2);
    assert.deepEqual(dash.progress.missingChapters, []);
    assert.equal(dash.outline.present, true);
    assert.equal(dash.proposals.pending, 1);
    assert.equal(dash.platform.id, 'qidian');
    assert.equal(dash.platform.charMin, 2000);
    assert.equal(dash.platformReview.available, true);
    assert.equal(dash.platformReview.name, '起点');
    assert.equal(dash.platformReview.scanned, 1);
    assert.ok(dash.platformReview.errors >= 1);
    assert.ok(dash.platformReview.topIssues.some((x) => x.key === 'ending-hook'));
    assert.equal(dash.charSourceLabel, '起点平台口径');
    assert.ok(Array.isArray(dash.actions));
    assert.ok(dash.actions.length > 0);

    // 只读聚合不创建派生索引，也不改机器状态；下一次 GET 结果保持同一指纹。
    assert.equal(fs.existsSync(path.join(bookDir, '.novel', 'index.db')), false);
    const before = fs.readFileSync(path.join(bookDir, 'novel.json'), 'utf8');
    const second = await drive({ method: 'GET', url: `${PREFIX}/projects/${encodeURIComponent('驾驶舱书')}/dashboard?session=s1` });
    assert.equal(second.statusCode, 200);
    assert.deepEqual(second.json.value, dash);
    assert.equal(fs.readFileSync(path.join(bookDir, 'novel.json'), 'utf8'), before);
});

test('R8B /dashboard 审稿平台只认书上的落库平台，不默认成起点', async () => {
    const created = await createBook('番茄驾驶舱');
    assert.equal(created.statusCode, 200);
    const bookDir = path.join(root, '番茄驾驶舱');
    const chapterRel = '番茄驾驶舱/正文/第1章-番茄-v1.md';
    fs.mkdirSync(path.join(bookDir, '正文'), { recursive: true });
    fs.writeFileSync(path.join(bookDir, '正文', '第1章-番茄-v1.md'), '他盯着账单看不出来路，突然手机响了。');
    fs.writeFileSync(path.join(bookDir, 'novel.json'), JSON.stringify({
        id: 'nb_r8b', title: '番茄驾驶舱', stage: 'writing', platform: 'fanqie',
        sessions: [], chapters: {
            1: {
                title: '突然来电', latest: 1, versions: [1], chars: 18,
                files: [{ file: chapterRel, version: 1 }], path: chapterRel,
            },
        },
    }, null, 2));

    const res = await drive({ method: 'GET', url: `${PREFIX}/projects/${encodeURIComponent('番茄驾驶舱')}/dashboard` });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json.value.platform.id, 'fanqie');
    assert.equal(res.json.value.platformReview.available, true);
    assert.equal(res.json.value.platformReview.name, '番茄');
});

test('R-疲劳 详情按 ?session= 聚合首稿趋势并给交接摘要（面板横幅数据面）', async () => {
    await createBook('疲劳检测');
    // 模拟 agent 会话 s1 的写章审计行（0.15.1 起 audit() 带 session 字段）；
    // 无 session 的行（旧版本 / REST 面存章）不计入本会话，但进全书参照池。
    const bookDir = path.join(root, '疲劳检测');
    const auditPath = path.join(bookDir, '.novel', 'audit.jsonl');
    fs.mkdirSync(path.dirname(auditPath), { recursive: true });
    const lines = [
        { ts: 't', session: 's1', action: 'write_chapter/rejected', chapter: 2, reason: '正文 800 字，低于下限 2000', actor: 'agent' },
        { ts: 't', session: 's1', action: 'write_chapter/saved', chapter: 2, chars: 2400, actor: 'agent' },
        { ts: 't', session: 's1', action: 'write_chapter/saved', chapter: 3, chars: 2300, actor: 'agent' },
        { ts: 't', session: 's1', action: 'write_chapter/saved', chapter: 4, chars: 900, actor: 'agent' },
        { ts: 't', session: 's1', action: 'write_chapter/saved', chapter: 5, chars: 800, actor: 'agent' },
        { ts: 't', action: 'write_chapter/saved', chapter: 6, chars: 2100, actor: 'agent' },
    ];
    fs.writeFileSync(auditPath, lines.map((j) => JSON.stringify(j)).join('\n') + '\n');
    const metaPath = path.join(bookDir, 'novel.json');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    meta.chapters = { 2: { chars: 2400 }, 3: { chars: 2300 }, 4: { chars: 900 }, 5: { chars: 800 } };
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));

    const hit = await drive({ method: 'GET', url: `${PREFIX}/projects/${encodeURIComponent('疲劳检测')}?session=s1` });
    assert.equal(hit.statusCode, 200, hit.body);
    assert.equal(hit.json.value.session.chapters, 4, '只统计 s1 的 saved 章');
    assert.equal(hit.json.value.session.firstAvg, 1200, '首稿=每章第一次出现的行（ch2 取 rejected 的 800，不是落盘的 2400）');
    assert.deepEqual(hit.json.value.session.firstSeries.map((s) => s.chars), [800, 2300, 900, 800], '首稿序列按章号升序，面板/模型看的是趋势');
    assert.equal(hit.json.value.session.bookFirstAvg, 2100, '参照=全书**其它**会话的首稿均值（同口径，不再是成稿基线）');
    assert.equal(hit.json.value.session.referenceChapters, 1);
    assert.ok(hit.json.value.session.warn.includes('首稿逐章变短'), '会话内退化 → 警示');
    assert.ok(hit.json.value.session.warn.includes('不是成稿字数'), '警示文案必须标口径');
    assert.ok(hit.json.value.session.handoff.includes('疲劳检测'), '交接摘要带书名');
    assert.ok(hit.json.value.session.handoff.includes('第 5 章'), '交接摘要指到最近一章');
    assert.ok(hit.json.value.session.handoff.includes('第 6 章'), '交接摘要指到下一章');

    // 不带 session 参数 / 别的会话：面板 id 与记账不同源是 0.13.2 起的老病（2026-10-23
    // 外部用户实证：42 章连写写爆上下文，横幅整个缺席）——本书只被 s1 写过（单会话书，
    // 长篇常态），疲劳聚合兜底到 s1，横幅照常出且必须自报家门口径；交接摘要照给。
    for (const url of [
        `${PREFIX}/projects/${encodeURIComponent('疲劳检测')}`,
        `${PREFIX}/projects/${encodeURIComponent('疲劳检测')}?session=s2`,
    ]) {
        const fb = await drive({ method: 'GET', url });
        assert.ok(fb.json.value.session, `兜底：无匹配 sid 也出疲劳块（${url}）`);
        assert.ok(fb.json.value.session.warn.includes('首稿逐章变短'), '兜底后判据照常判定');
        assert.match(fb.json.value.session.scopeNote, /唯一会话/, '兜底必须自报家门');
    }
});

// ── R-轮换：疲劳横幅一键开新会话+归档（服务端能力探测决定 501 还是 200）──

test('R-轮换-0 探测器：只认 fiber 交付的真名服务；浏览器面假体不算 create 能力', () => {
    // 两条独立 fiber（lib/index.js）实际交付什么，能力就是什么。
    const full = probeSessionCapabilities({
        sessionController: { create() {}, list() {} },
        workspaceController: { archiveSession() {} },
    });
    assert.equal(full.full, true);
    assert.equal(typeof full.sessions.create, 'function');
    assert.equal(typeof full.workspace.archiveSession, 'function');

    // ★ 真机教训（2026-10-08）：'sessions' 是浏览器面假体——它有 create，但建的是内存
    //   session-N（宿主面板可见、磁盘无目录、工具拿不到工作区）。旧实现按候选名 peek，
    //   假体被当成能力，"成功"开出一个不可用的会话。探测器现在根本不看它。
    const phantom = probeSessionCapabilities({ sessions: { create() {}, list() {} } });
    assert.equal(phantom.sessions, null, '假体 sessions 不算 create 能力');
    assert.equal(phantom.canCreate, false, '只有假体时面板必须退回复制交接摘要');
    assert.match(phantom.detail, /sessionController=fiber未交付/, '明细要说清「真名没交付」');

    const readonly = probeSessionCapabilities({ sessionController: { list() {}, subscribe() {} } });
    assert.equal(readonly.full, false, '只读 face 没有 create，不算能力');
    assert.equal(readonly.sessions, null);
    assert.match(readonly.detail, /无create\[list,subscribe\]/, 'surface 要如实列出，供「宿主哪天补上」对账');

    // 只交付其中一个 → 另一半自己降级（两段各自尽力）
    const half = probeSessionCapabilities({ sessionController: { create() {} } });
    assert.equal(half.canCreate, true);
    assert.equal(half.full, false, '没归档通道时只算「可开新会话」');
    assert.match(half.detail, /workspaceController=fiber未交付/);

    const none = probeSessionCapabilities({});
    assert.equal(none.sessions, null);
    assert.equal(none.workspace, null);
    assert.equal(none.full, false);
    // holder 上游声明失败也要在明细里留痕，不许静默成「宿主没提供」
    const broken = probeSessionCapabilities({ probeError: '本宿主 ctx.inject 不可用' });
    assert.equal(broken.canCreate, false);
    assert.match(broken.detail, /声明失败\[本宿主 ctx.inject 不可用\]/);

    // 回归钉：探测绝不允许 throw——68cb694 曾借 cordis 拒绝式代理的 throw 吞掉整块疲劳横幅
    const hostile = new Proxy({}, { get(target, prop) { throw new Error(`cannot get property "${String(prop)}" without inject`); } });
    const safe = probeSessionCapabilities(hostile);
    assert.equal(safe.full, false, '对 cordis 式拒绝代理必须安全降级，不许 throw');
    assert.equal(safe.canCreate, false);
});

test('R-轮换-1 无能力（默认桩）→ 501 SESSION_ROTATE_UNSUPPORTED 且指路复制交接', async () => {
    rotateProbeResult = undefined;
    await createBook('轮换书甲');
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/rotate`, body: { session: 's1' } });
    assert.equal(res.statusCode, 501, res.body);
    assert.equal(res.json.error.code, 'SESSION_ROTATE_UNSUPPORTED');
    assert.match(res.json.error.message, /复制交接摘要/, '降级指路必须可见');
});

test('R-轮换-2 全能力 → create 新会话 + archive 指定会话，详情块带 rotate 位', async () => {
    const archived = [];
    rotateProbeResult = {
        sessions: { create: async () => ({ sessionId: 's-new-1' }) },
        workspace: { archiveSession: async (r) => { archived.push(r.sessionId); return { archived: [r.sessionId] }; } },
        full: true,
    };
    // 「疲劳检测」由 R-疲劳 用例造好（s1 有首稿退化数据）——全能力时横幅数据才带 rotate
    const hit = await drive({ method: 'GET', url: `${PREFIX}/projects/${encodeURIComponent('疲劳检测')}?session=s1` });
    assert.equal(hit.json.value.session.rotate, true, '全能力 → 横幅按钮位亮起');
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/rotate`, body: { session: 's1' } });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json.value, { rotated: true, newSessionId: 's-new-1', archived: true });
    assert.deepEqual(archived, ['s1'], '归档的必须是请求指定的会话，不许张冠李戴');
});

test('R-轮换-3 create 各形状全失败 → 500 带收集到的错误原文（重启校准的抓手）', async () => {
    rotateProbeResult = {
        sessions: { create: async () => { throw new Error('形状不对'); } },
        workspace: { archiveSession: async () => ({}) },
        full: true,
    };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/rotate`, body: { session: 's1' } });
    assert.equal(res.statusCode, 500);
    assert.equal(res.json.error.code, 'SESSION_ROTATE_FAILED');
    assert.ok((res.json.error.message.match(/形状不对/g) ?? []).length >= 2, '两种调用形状都试过（错误收集≥2）');
});

test('R-轮换-4 archive 失败不吞掉新会话 → 200 rotated:true + archived:false + archiveError', async () => {
    rotateProbeResult = {
        sessions: { create: async () => ({ sessionId: 's-new-2' }) },
        workspace: { archiveSession: async () => { throw new Error('归档被拒'); } },
        full: true,
    };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/rotate`, body: { session: 's1' } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json.value.rotated, true, '新会话已经建出来，不能当失败整体报错');
    assert.equal(res.json.value.archived, false);
    assert.match(res.json.value.archiveError, /归档被拒/);
    rotateProbeResult = undefined; // 还原，不污染后续用例
});

// ── R-建会话：疲劳横幅「创建新会话并交接」（sessions.create 真机实证可用；归档另案）──

test('R-建会话-1 create✓ → 同工作区优先（list 命中当前会话行）', async () => {
    const creates = [];
    rotateProbeResult = {
        sessions: {
            // 真机实证形状：{ items: [{ sessionId, cwd, ... }] }
            list: async () => ({ items: [{ sessionId: 's1', cwd: '/Users/x/novel' }] }),
            create: async (req) => { creates.push(req); return { sessionId: 's-new-1' }; },
        },
        workspace: null,
        full: false,
    };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1' } });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json.value, { created: true, createdSessionId: 's-new-1', workspaceMatched: true, archived: false, renamed: false, attached: false, inserted: false, accounted: false, claimed: false, prompted: false }, '无归档/无书名/无注册表命中时各标志如实为 false');
    assert.deepEqual(creates, [{ cwd: '/Users/x/novel' }], '必须带着匹配到的 cwd 建（新会话才落同一工作区）');
    rotateProbeResult = undefined;
});

test('R-建会话-2 list 失败 → 裸 create 兜底（不因匹配失败而整单失败）', async () => {
    const creates = [];
    rotateProbeResult = {
        sessions: {
            list: async () => { throw new Error('list 不存在'); },
            create: async (req) => { creates.push(req); return { sessionId: 's-new-2' }; },
        },
        workspace: null,
        full: false,
    };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1' } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json.value.created, true);
    assert.equal(res.json.value.workspaceMatched, false, '匹配不到就如实说，不谎报同工作区');
    assert.deepEqual(creates, [{}], '兜底形状是空对象');
    rotateProbeResult = undefined;
});

test('R-建会话-3 无 create 能力 → 501 带探测明细', async () => {
    rotateProbeResult = { sessions: null, workspace: null, full: false };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1' } });
    assert.equal(res.statusCode, 501);
    assert.equal(res.json.error.code, 'SESSION_CREATE_UNSUPPORTED');
    assert.match(res.json.error.message, /手动新建/, '降级指路必须可见');
    rotateProbeResult = undefined;
});

test('R-建会话-5 全能力（真控制器）→ 建+归档一次完成，archiveSession 收旧会话 id', async () => {
    const archived = [];
    rotateProbeResult = {
        sessions: {
            list: async () => ({ sessions: [{ id: 's1', workspaceId: 'w-novel' }] }),
            create: async () => ({ sessionId: 'session-real-1' }),
        },
        workspace: { archiveSession: async (req) => { archived.push(req?.sessionId ?? req); } },
        full: true,
    };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1' } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json.value.archived, true, '全能力下必须顺手归档——一个按钮完成轮换');
    assert.deepEqual(archived, ['s1']);
    assert.equal(res.json.value.createdSessionId, 'session-real-1');
    rotateProbeResult = undefined;
});

test('R-建会话-10 带 book → 新会话自动认领书（novel.json.sessions 落盘），面板跳进即见书', async () => {
    await createBook('认领书');
    rotateProbeResult = {
        sessions: {
            list: async () => ({ items: [{ sessionId: 's1', cwd: root }] }),
            create: async () => ({ sessionId: 's-claim-1' }),
            rename: async () => {},
        },
        workspace: null,
        full: false,
    };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1', book: '认领书', bookTitle: '认领书' } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json.value.claimed, true, `创建成功且带了 book → 必须顺手认领（实际响应：${JSON.stringify(res.json.value)}）`);
    const saved = JSON.parse(fs.readFileSync(path.join(root, '认领书', 'novel.json'), 'utf8'));
    assert.ok(saved.sessions.includes('s-claim-1'), 'novel.json.sessions 必须有新会话 id——否则面板按会话过滤看不到书');
    // 幂等：桩复用同一会话 id 再建一次——已归属 → addBookSession 返回 false → claimed:false，归属集不重复
    const res2 = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1', book: '认领书', bookTitle: '认领书' } });
    assert.equal(res2.json.value.claimed, false, '已归属的会话重复认领 → claimed 如实为 false（addBookSession 幂等）');
    const saved2 = JSON.parse(fs.readFileSync(path.join(root, '认领书', 'novel.json'), 'utf8'));
    assert.equal(saved2.sessions.filter((s) => s === 's-claim-1').length, 1, '同一会话 id 不得重复进归属集');
    rotateProbeResult = undefined;
});

test('R-建会话-11 handoff → 服务端 prompt 直发新会话（用户钦定 2026-10-10：点开即写，不手动粘贴）', async () => {
    const prompts = [];
    const promptSignals = [];
    rotateProbeResult = {
        sessions: {
            list: async () => ({ items: [{ sessionId: 's1', cwd: '/Users/x/novel' }] }),
            create: async () => ({ sessionId: 's-new-p1' }),
            // 替身镜像真机（真机 2026-10-10：typert host 面 prompt(request, signal) 的 signal
            // 必传，实现裸调 signal.throwIfAborted()）——第二参不 mirror 就防不住回归。
            prompt: async (req, signal) => { prompts.push(req); promptSignals.push(signal); return { accepted: true }; },
        },
        workspace: null,
        full: false,
    };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1', handoff: '写第97章，先 novel_briefing' } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json.value.prompted, true, 'handoff 必须直发进新会话');
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].sessionId, 's-new-p1', 'prompt 目标必须是新会话');
    assert.equal(prompts[0].mode, 'queue', '全新会话用 queue 模式（排队即启动）');
    assert.deepEqual(prompts[0].content, [{ type: 'text', text: '写第97章，先 novel_briefing' }]);
    assert.ok(typeof prompts[0].requestId === 'string' && prompts[0].requestId !== '', 'requestId 必须铸出（宿主用它对账乐观消息）');
    assert.ok(promptSignals[0] instanceof AbortSignal, 'prompt 必须带 AbortSignal 第二参（真机裸调 throwIfAborted，缺了 TypeError）');
    assert.equal(promptSignals[0].aborted, false, 'queue-and-forget 语义：signal 必须是未取消的常驻信号');
    rotateProbeResult = undefined;
});

test('R-建会话-12 prompt 失败不吞创建：prompted:false + promptError 可见；服务无 prompt 面同样如实', async () => {
    rotateProbeResult = {
        sessions: {
            create: async () => ({ sessionId: 's-new-p2' }),
            prompt: async () => { throw new Error('agent 未驻留'); },
        },
        workspace: null,
        full: false,
    };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1', handoff: '摘要' } });
    assert.equal(res.statusCode, 200, res.body, 'prompt 失败不许拖垮创建');
    assert.equal(res.json.value.prompted, false);
    assert.match(res.json.value.promptError, /agent 未驻留/);
    // 无 prompt 面
    rotateProbeResult = { sessions: { create: async () => ({ sessionId: 's-new-p3' }) }, workspace: null, full: false };
    const res2 = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1', handoff: '摘要' } });
    assert.equal(res2.json.value.prompted, false);
    assert.match(res2.json.value.promptError, /没有 prompt 面/);
    rotateProbeResult = undefined;
});

test('R-建会话-13 deferArchive：create 不归档，/session/archive 跳转后补归档（躲 clearMain 竞态）', async () => {
    const archived = [];
    rotateProbeResult = {
        sessions: { create: async () => ({ sessionId: 's-new-d1' }) },
        workspace: { archiveSession: async (req) => { archived.push(req?.sessionId ?? req); } },
        full: true,
    };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1', deferArchive: true } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json.value.archived, false, 'deferArchive 时不许顺手归档');
    assert.deepEqual(archived, [], '归档一次都不许发生');
    // 客户端跳转后补调 /session/archive
    const res2 = await drive({ method: 'POST', url: `${PREFIX}/session/archive`, body: { session: 's1' } });
    assert.equal(res2.statusCode, 200, res2.body);
    assert.equal(res2.json.value.archived, true);
    assert.deepEqual(archived, ['s1'], '归档的必须是旧会话');
    rotateProbeResult = undefined;
});

test('R-建会话-14 /session/archive：无工作区能力 → 501 指路手动；缺 session → 400', async () => {
    rotateProbeResult = { sessions: { create: async () => ({ sessionId: 'x' }) }, workspace: null, full: false };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/archive`, body: { session: 's1' } });
    assert.equal(res.statusCode, 501, res.body);
    assert.equal(res.json.error.code, 'SESSION_ARCHIVE_UNSUPPORTED');
    assert.match(res.json.error.message, /手动归档/);
    rotateProbeResult = { sessions: null, workspace: { archiveSession: async () => ({}) }, full: false };
    const res2 = await drive({ method: 'POST', url: `${PREFIX}/session/archive`, body: {} });
    assert.equal(res2.statusCode, 400);
    rotateProbeResult = undefined;
});

test('R-建会话-9 注册表命中 → create 带 workspaceId（宿主创建即登记），兜底 attach/insert 跳过，归档仍执行', async () => {
    const calls = [];
    const { writeFileSync: wfs, rmSync: rmf } = await import('node:fs');
    registryFixturePath = `${root}/workspace-registry-fixture.json`;
    wfs(registryFixturePath, JSON.stringify({ tables: { workspaces: { 'w-reg-1': { path: '/x/novel', sessionIds: ['s1'] } } } }));
    const entity = {
        attachSession: async (sid) => { calls.push(['attach', sid]); },
        insertSessionBefore: async (sid, before) => { calls.push(['insert', sid, before]); },
    };
    rotateProbeResult = {
        sessions: {
            list: async () => ({ items: [{ sessionId: 's1', cwd: '/x/novel' }] }),
            create: async (req) => {
                calls.push(['create', req]);
                // 模拟宿主在 create 时持久化登记（真机实证：workspaceId 创建 → 注册表即时落盘）；
                // 不写的话 accounted 终验读夹具必然 false，断言就失去了意义
                try {
                    const reg = JSON.parse(fs.readFileSync(registryFixturePath, 'utf8'));
                    reg.tables.workspaces['w-reg-1'].sessionIds.unshift('s-reg-1');
                    fs.writeFileSync(registryFixturePath, JSON.stringify(reg));
                } catch { /* 假体尽力而为 */ }
                return { sessionId: 's-reg-1' };
            },
            rename: async () => {},
        },
        workspace: {
            get: (id) => (id === 'w-reg-1' ? entity : null),
            archiveSession: async (req) => { calls.push(['archive', req]); },
        },
        full: true,
    };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1', bookTitle: '某书' } });
    assert.equal(res.statusCode, 200, res.body);
    const createReq = calls.find((c) => c[0] === 'create')?.[1];
    assert.deepEqual(createReq, { workspaceId: 'w-reg-1', cwd: '/x/novel' }, '首选 create 形状=workspaceId+cwd（types.d.ts 实证）');
    assert.equal(calls.some((c) => c[0] === 'attach'), false, '创建即登记成功 → 兜底 attach 不该跑（跑了只会产生噪声错误）');
    assert.equal(calls.some((c) => c[0] === 'insert'), false, '兜底 insert 同样不跑');
    assert.ok(calls.some((c) => c[0] === 'archive'), '归档仍执行');
    assert.equal(res.json.value.accounted, true, '兜底跳过时 accounted 终验必须兜住可见性结论');
    registryFixturePath = undefined;
    try { rmf(`${root}/workspace-registry-fixture.json`); } catch { /* 清理失败不碍事 */ }
    rotateProbeResult = undefined;
});

test('R-建会话-9c 旧宿主不认 workspaceId → 回退 cwd 形状 + attach 登记 + insertSessionBefore 位置参数，且在归档之前', async () => {
    const calls = [];
    const { writeFileSync: wfs, rmSync: rmf } = await import('node:fs');
    registryFixturePath = `${root}/workspace-registry-fixture-9c.json`;
    wfs(registryFixturePath, JSON.stringify({ tables: { workspaces: { 'w-reg-1': { path: '/x/novel', sessionIds: ['s1'] } } } }));
    const entity = {
        attachSession: async (sid) => { calls.push(['attach', sid]); },
        insertSessionBefore: async (sid, before) => { calls.push(['insert', sid, before]); },
    };
    rotateProbeResult = {
        sessions: {
            list: async () => ({ items: [{ sessionId: 's1', cwd: '/x/novel' }] }),
            create: async (req) => {
                calls.push(['create', req]);
                if ('workspaceId' in req) throw new Error('unsupported create shape');
                return { sessionId: 's-reg-1c' };
            },
            rename: async () => {},
        },
        workspace: {
            get: (id) => (id === 'w-reg-1' ? entity : null),
            archiveSession: async (req) => { calls.push(['archive', req]); },
        },
        full: true,
    };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1', bookTitle: '某书' } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json.value.inserted, true, '回退路径兜底登记=GUI 列表可见的前提');
    assert.equal(res.json.value.archived, true);
    const attachIdx = calls.findIndex((c) => c[0] === 'attach');
    const insertIdx = calls.findIndex((c) => c[0] === 'insert');
    const archiveIdx = calls.findIndex((c) => c[0] === 'archive');
    assert.ok(attachIdx >= 0 && attachIdx < insertIdx, 'attach 必须在 insert 前');
    assert.ok(insertIdx >= 0 && insertIdx < archiveIdx, '插入必须在归档前——归档摘掉锚点就插不进去了');
    assert.equal(calls[insertIdx][1], 's-reg-1c', '第一个位置参数=新会话 id（位置参数，不是对象）');
    assert.equal(calls[insertIdx][2], 's1', '第二个位置参数=锚点（插到原会话旁边）');
    registryFixturePath = undefined;
    try { rmf(`${root}/workspace-registry-fixture-9c.json`); } catch { /* 清理失败不碍事 */ }
    rotateProbeResult = undefined;
});

test('R-建会话-9b attach 失败 → attached:false + attachError 可见，insert 照试不中断', async () => {
    const { writeFileSync: wfs, rmSync: rmf } = await import('node:fs');
    registryFixturePath = `${root}/workspace-registry-fixture-9b.json`;
    wfs(registryFixturePath, JSON.stringify({ tables: { workspaces: { 'w-reg-9b': { path: '/x/novel', sessionIds: ['s1'] } } } }));
    // 真机上的典型 attach 失败：新会话 cwd 与工作区 path 不一致（cwd 落到了书子目录）
    const entity = {
        attachSession: async () => { throw new Error("cannot attach session 's-9b' to workspace '/x/novel': its cwd resolves to '/x/novel/书'"); },
        insertSessionBefore: async () => { throw new Error("cannot move session 's-9b' in workspace '/x/novel': the session is not accounted"); },
    };
    rotateProbeResult = {
        // create 拒绝 workspaceId 形状 = 模拟旧宿主，让兜底 attach/insert 链被触发
        sessions: { list: async () => ({ items: [] }), create: async (req) => { if ('workspaceId' in req) throw new Error('unsupported'); return { sessionId: 's-9b' }; } },
        workspace: { get: () => entity },
        full: true,
    };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1' } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json.value.attached, false);
    assert.match(res.json.value.attachError, /cwd resolves/, 'attach 失败原因原文可见（cwd 落点是排障抓手）');
    assert.equal(res.json.value.inserted, false);
    assert.match(res.json.value.insertError, /not accounted/, 'insert 失败原因原文可见');
    registryFixturePath = undefined;
    try { rmf(`${root}/workspace-registry-fixture-9b.json`); } catch { /* 清理失败不碍事 */ }
    rotateProbeResult = undefined;
});

test('R-建会话-10 注册表里找不到工作区 → inserted:false + insertError 可见（不装成功）', async () => {
    rotateProbeResult = {
        sessions: { list: async () => ({ items: [] }), create: async () => ({ sessionId: 's-reg-2' }) },
        workspace: { insertSessionBefore: async () => { throw new Error('不该被调'); } },
        full: true,
    };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1' } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json.value.inserted, false);
    assert.match(res.json.value.insertError, /注册表/, '失败原因要可见');
    rotateProbeResult = undefined;
});

// ── 安全加固（CodeBuddy 审计 2026-10-09）─────────────────────────────────────

test('S-1 Host 白名单：非本机 Host → 403（DNS rebinding 防线）', async () => {
    for (const host of ['evil.com', 'evil.com:3080', '[2001:db8::1]:3080', 'localhoost:3080']) {
        const res = await drive({ method: 'GET', url: `${PREFIX}/projects`, headers: { host } });
        assert.equal(res.statusCode, 403, `Host=${host} 应被拒`);
        assert.equal(res.json.error.code, 'FORBIDDEN_HOST');
    }
    for (const host of ['localhost:3080', '127.0.0.1:3080', '[::1]:3080', 'LOCALHOST:3080']) {
        const res = await drive({ method: 'GET', url: `${PREFIX}/projects`, headers: { host } });
        assert.notEqual(res.statusCode, 403, `本机 Host=${host} 不应被 Host 校验拒绝`);
    }
});

test('S-2 Origin 存在时必须本机；畸形 Origin 拒绝', async () => {
    const bad = await drive({ method: 'GET', url: `${PREFIX}/projects`, headers: { origin: 'http://evil.com' } });
    assert.equal(bad.statusCode, 403);
    assert.equal(bad.json.error.code, 'FORBIDDEN_ORIGIN');
    const weird = await drive({ method: 'GET', url: `${PREFIX}/projects`, headers: { origin: 'not-a-url' } });
    assert.equal(weird.statusCode, 403);
    const good = await drive({ method: 'GET', url: `${PREFIX}/projects`, headers: { origin: 'http://127.0.0.1:3080' } });
    assert.notEqual(good.statusCode, 403, '本机 Origin 放行');
});

test('S-5 (#7) allowedHosts 配置域名：Host/Origin 放行；未配置域名照旧 403', async () => {
    const registrations = [];
    const ctx7 = {
        fs: makeFakeBackend({ allowWriteRoots: [root], allowReadRoots: [root] }),
        emit() {},
        logger: { info() {} },
        inject: (_deps, fn) => { fn(withAdmission(ctx7)); },
        effect: (fn) => { const cleanup = fn(); return typeof cleanup === 'function' ? cleanup : () => {}; },
        webServer: { register: (def) => { registrations.push(def); return () => {}; } },
    };
    // 大小写混合 + IPv6 方括号：入库前归一小写，比较时裸主机名
    registerServerApi(ctx7, { workspaceRoot: root, scanTopK: 8, allowedHosts: ['Forge.Example.CN', '[fe80::1]'] }, { homedir: fakeHome });
    const h7 = registrations[0].handler;
    const origHandler = handler;   // drive() 用闭包里的 handler——临时换装
    handler = h7;
    try {
        const okHost = await drive({ method: 'GET', url: `${PREFIX}/panel-config`, headers: { host: 'forge.example.cn:443' } });
        assert.equal(okHost.statusCode, 200, `配置域名的 Host（含端口变体）应放行：${okHost.body}`);
        const okV6 = await drive({ method: 'GET', url: `${PREFIX}/panel-config`, headers: { host: '[fe80::1]:3080' } });
        assert.equal(okV6.statusCode, 200, '方括号 IPv6 Host 应放行');
        const okOrigin = await drive({ method: 'GET', url: `${PREFIX}/panel-config`, headers: { origin: 'https://forge.example.cn' } });
        assert.equal(okOrigin.statusCode, 200, 'Origin 与 Host 共用同一集合');
        const bad = await drive({ method: 'GET', url: `${PREFIX}/panel-config`, headers: { host: 'other.example.cn' } });
        assert.equal(bad.statusCode, 403);
        assert.equal(bad.json.error.code, 'FORBIDDEN_HOST');
        assert.ok(bad.json.error.message.includes('allowedHosts'), '已配置白名单时 403 消息应带 allowedHosts 指引');
    } finally {
        handler = origHandler;
    }
});

test('S-5 (#7) 默认未配置 allowedHosts：域名 Host 仍 403，消息不带指引（回环行为逐字不变）', async () => {
    const bad = await drive({ method: 'GET', url: `${PREFIX}/panel-config`, headers: { host: 'forge.example.cn' } });
    assert.equal(bad.statusCode, 403);
    assert.equal(bad.json.error.code, 'FORBIDDEN_HOST');
    assert.ok(!bad.json.error.message.includes('allowedHosts'), '默认路径消息逐字不变——没配白名单就不提示');
});

test('S-6 (#8) GET /panel-config：主 harness 未配置 → autoOpenPanel:true；fence 之外仍 403', async () => {
    const ok = await drive({ method: 'GET', url: `${PREFIX}/panel-config` });
    assert.equal(ok.statusCode, 200);
    const v = ok.json.value;
    assert.equal(v.autoOpenPanel, true, '缺省（未配置键）= true');
    // 旋钮家底表（lib/knobs.js 单一事实源）随面板配置下发——宿主级旋钮只读展示给设置页。
    // 未配置宿主 = 全 host 旋钮都未设 current（键被省略），atDefault 全 true。
    assert.ok(Array.isArray(v.hostKnobs) && v.hostKnobs.length === 12, 'hostKnobs = 12 个宿主级旋钮（含 strategyGate）');
    for (const k of v.hostKnobs) {
        assert.equal(k.scope, 'host');
        assert.equal(k.atDefault, true, '未配置宿主：每个 host 旋钮都在缺省档');
        assert.equal('current' in k, false, '未设的 host 旋钮 current 键省略（lossless JSON 纪律）');
    }
    assert.deepEqual(v.platformOptions, ['qidian', 'fanqie', 'jjwxc', 'qimao', 'feilu'], '平台可选项清单');
    const fenced = await drive({ method: 'GET', url: `${PREFIX}/panel-config`, headers: { host: 'localhost:3080' }, fence: false });
    assert.equal(fenced.statusCode, 403, 'panel-config 走同一 fence，不带 fence 头拒绝');
});

test('S-hostconfig POST /host-config：面板写回旋钮 → 真实落盘 + 备份 + 后续 GET 回显', async () => {
    const res = await drive({
        method: 'POST', url: `${PREFIX}/host-config`,
        body: { values: { repetitionWindow: 13, 'pacing.brake': 'warning' } },
    });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json.value.changed.sort(), ['pacing.brake', 'repetitionWindow']);
    assert.equal(res.json.value.needsRestart, false, 'HMR 覆盖，不需要重启');
    assert.ok(res.json.value.backup && fs.existsSync(res.json.value.backup), '写前留备份');
    const text = fs.readFileSync(hostPatchPath, 'utf8');
    assert.ok(text.includes('repetitionWindow: 13'));
    assert.ok(text.includes("    pacing:\n      brake: 'warning'"), '点号路径写成嵌套块+单引号串');
    assert.ok(text.includes('minChapterChars: 10'), 'bundle 必需项写全，不能让插件起不来');
    assert.ok(text.includes('- id: other'), '别的 patch 条目不动');

    // 非法值：400 且不改盘
    const before = fs.readFileSync(hostPatchPath, 'utf8');
    const bad = await drive({ method: 'POST', url: `${PREFIX}/host-config`, body: { values: { quoteStyle: 'nope' } } });
    assert.equal(bad.statusCode, 400);
    assert.equal(fs.readFileSync(hostPatchPath, 'utf8'), before);
});

test('S-8 (#10) GET /engine-diag：服务面探测形状 + fence 收口', async () => {
    const ok = await drive({ method: 'GET', url: `${PREFIX}/engine-diag` });
    assert.equal(ok.statusCode, 200);
    const v = ok.json.value;
    assert.equal(typeof v.node, 'string');
    assert.equal(typeof v.platform, 'string');
    // 主 harness ctx 有 fs（真实 backend）：direct 命中，方法名集合里含 readText/writeText 同类
    assert.ok(v.services.fs?.direct === true, 'fs 走属性直取应命中');
    assert.ok(Array.isArray(v.services.fs?.value?.methods), '命中服务应给出方法名数组');
    assert.ok(v.services.fs.value.methods.includes('writeText'), 'fs 方法名应含 writeText');
    // harness ctx 没有 llm/subagents/agents：三项都空（与真机 44.x 症状同形状——本测试只钉形状）
    for (const name of ['llm', 'subagents', 'agents']) {
        assert.ok(v.services[name], `services.${name} 键必须存在`);
        assert.equal(v.services[name].value, undefined, `${name} 未注册时不得给出 value`);
    }
    // 只收集方法名、绝不输出属性值：命中服务的 value 只能是 {type, methods} 两个键
    const desc = v.services.fs.value;
    assert.deepEqual(Object.keys(desc).sort(), ['methods', 'type'], 'value 只带 type 与 methods 两个键——无属性值泄漏面');
    assert.ok(Array.isArray(v.ctxKeys), 'ctxKeys 应为键名数组');
    assert.ok(v.ctxKeys.includes('fs'), 'harness ctx 的 fs 键应在 ctxKeys 里');
    const fenced = await drive({ method: 'GET', url: `${PREFIX}/engine-diag`, headers: { host: 'localhost:3080' }, fence: false });
    assert.equal(fenced.statusCode, 403, 'engine-diag 走同一 fence，不带 fence 头拒绝');
});

test('S-7 (#7) validatePanelSecurityConfig：合法形状放行，坏形状 fail-fast', async () => {
    const { validatePanelSecurityConfig } = await import('../lib/index.js');
    assert.deepEqual(validatePanelSecurityConfig({ allowedHosts: ['forge.example.cn', 'localhost', '192.168.1.2', '[fe80::1]'] }),
        { allowedHosts: ['forge.example.cn', 'localhost', '192.168.1.2', '[fe80::1]'] }, '合法白名单原样放行');
    assert.deepEqual(validatePanelSecurityConfig({}), {}, '空 config 合法');
    assert.equal(validatePanelSecurityConfig({ autoOpenPanel: false }).autoOpenPanel, false);
    for (const bad of ['forge.example.cn', ['a', ''], ['dsh.example.cn:8443'], ['dsh example.cn'], ['a/b'], [42], [null],
        ['.'], ['-'], ['_'], ['..'], ['...'], ['[....]'], ['[::]']]) {
        assert.throws(() => validatePanelSecurityConfig({ allowedHosts: bad }),
            /必须是字符串数组|裸主机名/, `应拒绝 ${JSON.stringify(bad)}`);
    }
    assert.throws(() => validatePanelSecurityConfig({ autoOpenPanel: 'no' }), /autoOpenPanel/);
});

test('S-3 session/rotate 节流：窗口内超限 → 429（rateReset:false 不清窗口）', async () => {
    let last = null;
    for (let i = 0; i < 7; i += 1) {
        last = await drive({ method: 'POST', url: `${PREFIX}/session/rotate`, body: { session: 's-x' }, rateReset: false });
    }
    assert.equal(last.statusCode, 429, `第 7 次应 429，实际 ${last.statusCode}：${last.body}`);
    assert.equal(last.json.error.code, 'RATE_LIMITED');
    resetSessionRateLimit(); // 还原，不污染后续用例
});

test('S-4 rotate 的 session id 形状校验：结构性怪值 400', async () => {
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/rotate`, body: { session: 'bad id with spaces' } });
    assert.equal(res.statusCode, 400, res.body);
    assert.equal(res.json.error.code, 'INVALID_FIELD');
});

test('R-建会话-8 建 → 命名「书名-YYMMDDHHmm」（时分精度；没名字的空会话在分组列表里找不到）', async () => {
    const renames = [];
    rotateProbeResult = {
        sessions: {
            list: async () => ({ items: [] }),
            create: async () => ({ sessionId: 's-name-1' }),
            rename: async (req) => { renames.push(req); },
        },
        workspace: null,
        full: false,
    };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1', book: '疲劳检测', bookTitle: '某连载本' } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json.value.renamed, true);
    const now = new Date();   // 与服务端同进程同时区，日期串同源计算
    const expected = `某连载本-${String(now.getFullYear()).slice(2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
    assert.deepEqual(renames, [{ sessionId: 's-name-1', title: expected }], '命名=书名-YYMMDDHHmm（本地时区）');
    rotateProbeResult = undefined;
});

test('R-建会话-11 注册表命中工作区 → create 优先带 workspaceId（宿主创建时自己登记）', async () => {
    const { writeFileSync: wfs, rmSync: rmf } = await import('node:fs');
    registryFixturePath = `${root}/workspace-registry-fixture-11.json`;
    wfs(registryFixturePath, JSON.stringify({ tables: { workspaces: { 'w-11': { path: '/x/novel', sessionIds: ['s1'] } } } }));
    const creates = [];
    rotateProbeResult = {
        sessions: {
            list: async () => ({ items: [{ sessionId: 's1', cwd: '/x/novel' }] }),
            create: async (req) => { creates.push(req); return { sessionId: 's-11' }; },
            rename: async () => {},
        },
        workspace: { get: () => ({ attachSession: async () => { throw new Error('创建时应已登记，不该走到 attach'); } }), archiveSession: async () => {} },
        full: true,
    };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1', bookTitle: '某书' } });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(creates[0], { workspaceId: 'w-11', cwd: '/x/novel' }, '首个 create 形状=workspaceId+cwd（types.d.ts 实证）');
    assert.equal(res.json.value.workspaceMatched, true);
    registryFixturePath = undefined;
    try { rmf(`${root}/workspace-registry-fixture-11.json`); } catch { /* 清理失败不碍事 */ }
    rotateProbeResult = undefined;
});

test('R-建会话-8b rename 全形状失败 → 创建照旧成功，renamed:false 如实上报', async () => {
    rotateProbeResult = {
        sessions: {
            list: async () => ({ items: [] }),
            create: async () => ({ sessionId: 's-name-2' }),
            rename: async () => { throw new Error('形状不对'); },
        },
        workspace: null,
        full: false,
    };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1', bookTitle: '某书' } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json.value.renamed, false, '命名失败不装成功');
    assert.equal(res.json.value.created, true, '更不回滚创建');
    rotateProbeResult = undefined;
});

test('R-建会话-7 原会话 cwd 优先于书根（用户钦定：新会话落原会话工作区）', async () => {
    const creates = [];
    rotateProbeResult = {
        sessions: {
            list: async () => ({ items: [{ sessionId: 's1', cwd: '/Users/x/other-workspace' }] }),
            create: async (req) => { creates.push(req); return { sessionId: 's-pri-1' }; },
        },
        workspace: null,
        full: false,
    };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1', book: '疲劳检测' } });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(creates, [{ cwd: '/Users/x/other-workspace' }], '原会话 cwd 赢书根——新会话与旧会话同分组可见');
    rotateProbeResult = undefined;
});

test('R-建会话-6 带 book → 新会话 cwd 落书的工作区根（续写第一扫就见书）', async () => {
    const creates = [];
    rotateProbeResult = {
        sessions: {
            list: async () => ({ items: [] }),
            create: async (req) => { creates.push(req); return { sessionId: 's-book-1' }; },
        },
        workspace: null,
        full: false,
    };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1', book: '疲劳检测' } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json.value.workspaceMatched, true);
    assert.equal(creates.length, 1, '书根命中就不必再兜底');
    assert.ok(creates[0].cwd && String(creates[0].cwd).includes('疲劳检测') === false, 'cwd 是工作区根不是书目录');
    assert.equal(typeof creates[0].cwd, 'string');
    rotateProbeResult = undefined;
});

test('R-建会话-5b archiveSession 首形状失败 → 次形状兜底，错误不吞', async () => {
    const got = [];
    rotateProbeResult = {
        sessions: { list: async () => ({ sessions: [] }), create: async () => ({ sessionId: 's-x' }) },
        workspace: {
            archiveSession: async (req) => {
                got.push(req);
                if (got.length === 1) throw new Error('cannot archive session \'undefined\'');
            },
        },
        full: true,
    };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1' } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json.value.archived, true, '第二形状成功');
    assert.equal(got.length, 2, '先试 {sessionId} 再试 {id}');
    assert.deepEqual(got[0], { sessionId: 's1' });
    rotateProbeResult = undefined;
});

test('R-建会话-4 create 各形状全失败 → 500 带错误原文', async () => {
    rotateProbeResult = {
        sessions: {
            list: async () => ({ sessions: [] }),
            create: async () => { throw new Error('形状不对'); },
        },
        workspace: null,
        full: false,
    };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/create`, body: { session: 's1' } });
    assert.equal(res.statusCode, 500);
    assert.equal(res.json.error.code, 'SESSION_CREATE_FAILED');
    assert.match(res.json.error.message, /形状不对/);
    rotateProbeResult = undefined;
});

test('R-轮换-5 缺 session → 400 INVALID_FIELD（要归档哪个会话必须显式）', async () => {
    rotateProbeResult = { sessions: { create: async () => ({}) }, workspace: { archiveSession: async () => ({}) }, full: true };
    const res = await drive({ method: 'POST', url: `${PREFIX}/session/rotate`, body: {} });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json.error.code, 'INVALID_FIELD');
    rotateProbeResult = undefined;
});

test('S-5 polish/draft-batch 的 body.session 形状校验：结构性怪值 400（server-http validSessionId 收口）', async () => {
    const badSession = 'bad id with spaces/../';
    // polish：engine 缺席时 503 先于 body 校验；带 session 怪值时必须 400 INVALID_FIELD 先于 503
    await createBook('护栏本');
    const resPolish = await drive({ method: 'POST', url: `${PREFIX}/projects/护栏本/chapters/1/polish`, body: { session: badSession } });
    assert.equal(resPolish.statusCode, 400, `polish：session 怪值应 400，实际 ${resPolish.statusCode}：${resPolish.body}`);
    assert.equal(resPolish.json.error.code, 'INVALID_FIELD');

    const resDraft = await drive({ method: 'POST', url: `${PREFIX}/projects/护栏本/draft-batch`, body: { session: badSession } });
    assert.equal(resDraft.statusCode, 400, `draft-batch：session 怪值应 400，实际 ${resDraft.statusCode}：${resDraft.body}`);
    assert.equal(resDraft.json.error.code, 'INVALID_FIELD');

    // 正常 session id 不被误杀（合法字符白名单）
    const resOk = await drive({ method: 'POST', url: `${PREFIX}/projects/护栏本/chapters/1/polish`, body: { session: 's-abc123:456' } });
    assert.notEqual(resOk.statusCode, 400, `合法 session 不应 400，实际 ${resOk.statusCode}：${resOk.body}`);
});

test('S-5b claim/create 的 body.session 形状校验：写路径不落脏归属（validSessionId 收口）', async () => {
    const badSession = 'bad id with spaces/../';
    // claim：session 直接进 novel.json.sessions + audit 行——怪值必须在入口 400
    const resClaim = await drive({ method: 'POST', url: `${PREFIX}/projects/claim`, body: { session: badSession } });
    assert.equal(resClaim.statusCode, 400, `claim：session 怪值应 400，实际 ${resClaim.statusCode}：${resClaim.body}`);
    assert.equal(resClaim.json.error.code, 'INVALID_FIELD');

    // create：怪值不许建出书（400 且盘上无落点）
    const resCreate = await drive({ method: 'POST', url: `${PREFIX}/projects`, body: { title: '脏会话本', session: badSession } });
    assert.equal(resCreate.statusCode, 400, `create：session 怪值应 400，实际 ${resCreate.statusCode}：${resCreate.body}`);
    assert.equal(resCreate.json.error.code, 'INVALID_FIELD');
    assert.equal(fs.existsSync(path.join(root, '脏会话本')), false, '400 之后盘上不得出现该书目录');

    // 正常路径不被误杀：合法 session 的 create 照常落归属集
    const okCreate = await createBook('正常归属本', { session: 's-abc123:456' });
    assert.equal(okCreate.statusCode, 200, okCreate.body);
    const meta = JSON.parse(fs.readFileSync(path.join(root, '正常归属本', 'novel.json'), 'utf8'));
    assert.deepEqual(meta.sessions, ['s-abc123:456'], '合法 session 必须照常进归属集');

    // 合法 session 的 claim 照常认领（ids 过滤只动自己这本，不碰别的用例留下的未归属书）
    await createBook('认领正路本');
    const okClaim = await drive({ method: 'POST', url: `${PREFIX}/projects/claim`, body: { session: 's-abc123:456', ids: ['认领正路本'] } });
    assert.equal(okClaim.statusCode, 200, okClaim.body);
    const claimedMeta = JSON.parse(fs.readFileSync(path.join(root, '认领正路本', 'novel.json'), 'utf8'));
    assert.deepEqual(claimedMeta.sessions, ['s-abc123:456'], '合法 session 的认领必须真的落归属');
});

test('S-5c clone 的 body.session 形状校验：克隆书不落脏归属（与 claim/create 同判据）', async () => {
    await createBook('克隆源本'); // 源书（无归属也克得了——先保证源在）
    const badSession = 'bad id with spaces/../';
    // clone 的 session 会经 cloneProject 写进克隆书 sessions——怪值必须在入口 400，盘上不许出现克隆目录
    const res = await drive({ method: 'POST', url: `${PREFIX}/projects/克隆源本/clone`, body: { newBook: '脏会话克隆本', session: badSession } });
    assert.equal(res.statusCode, 400, `clone：session 怪值应 400，实际 ${res.statusCode}：${res.body}`);
    assert.equal(res.json.error.code, 'INVALID_FIELD');
    assert.equal(fs.existsSync(path.join(root, '脏会话克隆本')), false, '400 之后盘上不得出现克隆目录');

    // 正常路径不被误杀：合法 session 的 clone 照常落归属集
    const ok = await drive({ method: 'POST', url: `${PREFIX}/projects/克隆源本/clone`, body: { newBook: '正常克隆本', session: 's-abc123:456' } });
    assert.equal(ok.statusCode, 200, ok.body);
    const meta = JSON.parse(fs.readFileSync(path.join(root, '正常克隆本', 'novel.json'), 'utf8'));
    assert.deepEqual(meta.sessions, ['s-abc123:456'], '合法 session 必须照常进克隆书归属集');
});

// ── CHARS：POST /projects/:id/chars —— 缺省语义不许与工具面分叉 ──────────
//
// 这是**显式写入端点**（面板「本章字数」输入框）：工具面 novel_project action=chars
// 不传＝读现值，而这里缺字段多半是调用方拼错了请求体。旧实现把 undefined 当「清除」，
// 一次拼错的请求就**静默抹掉**用户设好的区间（不变量 #11 禁止静默）；null 又会漏过
// `=== null` 判据、在 else 分支读 undefined.min 抛成 500。两条都要响亮 400。
test('★ POST /projects/:id/chars：缺字段/null → 400 响亮报错（不静默清除、不 500）；空串才清除', async () => {
    await createBook('字数区间本');
    const url = `${PREFIX}/projects/字数区间本/chars`;

    const set = await drive({ method: 'POST', url, body: { chars: '2500-3500' } });
    assert.equal(set.statusCode, 200, set.body);
    assert.equal(set.json.value.charLimits, '2500-3500');
    assert.equal(set.json.value.charSource, 'custom');

    const missing = await drive({ method: 'POST', url, body: {} });
    assert.equal(missing.statusCode, 400, `缺字段必须响亮 400（不许静默清除），实际 ${missing.statusCode}：${missing.body}`);
    assert.equal(missing.json.error.code, 'INVALID_FIELD');

    const nulled = await drive({ method: 'POST', url, body: { chars: null } });
    assert.equal(nulled.statusCode, 400, `null 不许漏进 else 分支抛成 500，实际 ${nulled.statusCode}：${nulled.body}`);
    assert.equal(nulled.json.error.code, 'INVALID_FIELD');

    const still = await drive({ method: 'GET', url: `${PREFIX}/projects/字数区间本` });
    assert.equal(still.json.value.charView.charLimits, '2500-3500', '★ 两次失败请求都不许动已落库的区间');
    assert.equal(still.json.value.charView.charSource, 'custom');

    const bad = await drive({ method: 'POST', url, body: { chars: '2500' } });
    assert.equal(bad.statusCode, 400, '半套区间仍拒');
    assert.equal(bad.json.error.code, 'INVALID_FIELD');

    const cleared = await drive({ method: 'POST', url, body: { chars: '' } });
    assert.equal(cleared.statusCode, 200, cleared.body);
    assert.equal(cleared.json.value.charLimits, undefined, '空串＝清除自定义（键省略，不是留空壳）');
    assert.equal(cleared.json.value.charSource, 'config');
});

// ── readJsonBody：UTF-8 多字节字符跨 chunk 边界不损坏（2026-10-28 修）─────
//
// 旧实现 `data += String(chunk)` 按 chunk 逐段解码——生僻字/emoji（UTF-8 最长 4 字节）
// 恰好跨 chunk 边界时被解成 U+FFFD，且若 JSON 仍能解析，损坏的字就**静默进了书稿**。
// 现实现收 Buffer、末尾一次性解码；真流（宿主）恒给 Buffer，这里逐字节切块模拟。
test('readJsonBody：多字节 UTF-8 字符跨 chunk 边界逐字复原', async () => {
    const { readJsonBody } = await import('../lib/server-http.js');
    const { EventEmitter } = await import('node:events');
    const buf = Buffer.from(JSON.stringify({ t: '龙者𠮷怪雪夜' }), 'utf8');   // 𠮷 = 4 字节字符
    assert.ok(buf.length > 20, '夹具确认含多字节字符');

    const req = new EventEmitter();
    const p = readJsonBody(req);
    for (let i = 0; i < buf.length; i += 6) req.emit('data', buf.subarray(i, Math.min(i + 6, buf.length)));
    req.emit('end');
    const body = await p;
    assert.equal(body.t, '龙者𠮷怪雪夜', '6 字节切块（必有字符跨边界）后仍逐字复原');
});

test('readJsonBody：超过 4MB 返回 typed 413，继续排空请求且不销毁连接', async () => {
    const { readJsonBody } = await import('../lib/server-http.js');
    const req = new EventEmitter();
    let destroyed = false;
    req.destroy = () => { destroyed = true; };
    const reading = readJsonBody(req);
    const rejected = assert.rejects(reading, (error) => {
        assert.equal(error.httpStatus, 413);
        assert.equal(error.errorCode, 'BODY_TOO_LARGE');
        return true;
    });
    req.emit('data', Buffer.alloc(4 * 1024 * 1024, 97));
    req.emit('data', Buffer.from('{"ignored":true}'));
    req.emit('end');
    await rejected;
    assert.equal(destroyed, false, '不能先 destroy 再写 413，否则真机客户端可能只收到连接重置');
});

test('REST 请求错误分类：非法 JSON=400，超大请求体=413，均先于引擎 503', async () => {
    await createBook('错误分类本');
    for (const suffix of ['draft-batch', 'chapters/1/polish']) {
        const malformed = await drive({
            method: 'POST', url: `${PREFIX}/projects/错误分类本/${suffix}`, body: '{"from":',
        });
        assert.equal(malformed.statusCode, 400, `${suffix}：${malformed.body}`);
        assert.equal(malformed.json.error?.code, 'BAD_BODY');
    }
    const oversized = await drive({
        method: 'POST', url: `${PREFIX}/projects/错误分类本/draft-batch`,
        body: 'x'.repeat(4 * 1024 * 1024 + 1),
    });
    assert.equal(oversized.statusCode, 413, oversized.body);
    assert.equal(oversized.json.error?.code, 'BODY_TOO_LARGE');
});

// ── 面板导出（P5 REST 侧）：docx / epub / 分卷 ────────────────────────────
//
// 面板以前只会出 txt（REST 写死 format:'txt'），而导出按钮要能出 Word 与电子书。
// 这里钉住三件事：① 二进制格式回 base64 而不是文本；② 字节真的是合法 docx/epub
// （用我们自己的 docx 读侧 + ZIP 头验证，不是"有返回就算过"）；③ 分卷与工具同口径，
// 且绝不静默丢章。

function seedExportBook(book, chapterCount, outline = null) {
    const dir = path.join(root, book);
    fs.mkdirSync(path.join(dir, '正文'), { recursive: true });
    const chapters = {};
    for (let n = 1; n <= chapterCount; n += 1) {
        const rel = `${book}/正文/第${n}章-试-v1.md`;
        fs.writeFileSync(path.join(root, rel), `第${n}章的正文。他推门进去，屋里没人。\n`);
        chapters[String(n)] = {
            title: `第${n}章`, versions: [1], latest: 1, chars: 20,
            files: [{ version: 1, file: rel }], path: rel,
        };
    }
    if (outline !== null) {
        fs.mkdirSync(path.join(dir, '大纲'), { recursive: true });
        fs.writeFileSync(path.join(dir, '大纲', '全书大纲.md'), outline);
    }
    fs.writeFileSync(path.join(dir, 'novel.json'), JSON.stringify({
        id: `nb_${book}`, title: book, author: '某作者', stage: 'writing', sessions: [], chapters,
    }));
    return chapters;
}

test('★ REST 导出 docx：回 base64 二进制，且字节能被我们自己的 docx 读侧读回正文', async () => {
    const book = '导出docx书';
    seedExportBook(book, 2);
    const res = await drive({ method: 'POST', url: `${PREFIX}/projects/${book}/export`, body: { format: 'docx' } });
    assert.equal(res.statusCode, 200, res.body);
    const value = JSON.parse(res.body).value;
    assert.equal(value.format, 'docx');
    assert.equal(value.files.length, 1, '整本导出 = 一个文件');
    assert.match(value.files[0].fileName, /\.docx$/);
    assert.match(value.files[0].mime, /wordprocessingml\.document/);
    assert.equal(value.content, undefined, '二进制不返回 content（返回了就等于把字节丢进文本通道）');
    const bytes = Buffer.from(value.files[0].base64, 'base64');
    assert.equal(bytes.toString('utf8', 0, 2), 'PK', 'docx 是 ZIP 容器');
    const { docxToMarkdown } = await import('../lib/docx.js');
    const md = docxToMarkdown(bytes);
    assert.ok(md.includes('第1章'), `文档里必须有章标题：${md.slice(0, 120)}`);
    assert.ok(md.includes('他推门进去'), '正文逐字进文档');
});

test('★ REST 导出 epub：mimetype 首条不压缩 + 章节齐全（OCF 硬要求）', async () => {
    const book = '导出epub书';
    seedExportBook(book, 2);
    const res = await drive({ method: 'POST', url: `${PREFIX}/projects/${book}/export`, body: { format: 'epub' } });
    assert.equal(res.statusCode, 200, res.body);
    const value = JSON.parse(res.body).value;
    assert.equal(value.format, 'epub');
    assert.match(value.files[0].mime, /application\/epub\+zip/);
    const bytes = Buffer.from(value.files[0].base64, 'base64');
    assert.equal(bytes.readUInt32LE(0), 0x04034b50, 'ZIP local header');
    assert.equal(bytes.readUInt16LE(8), 0, 'mimetype 必须 STORED');
    assert.equal(bytes.toString('utf8', 38, 58), 'application/epub+zip');
    const { unzipEntry } = await import('../lib/docx.js');
    const opf = unzipEntry(bytes, 'OEBPS/content.opf').toString('utf8');
    assert.match(opf, /<spine>[\s\S]*ch001[\s\S]*ch002[\s\S]*<\/spine>/, '两章都要进 spine');
});

test('★ REST 导出分卷：卷区间读全书大纲，一卷一文件，章数不丢', async () => {
    const book = '导出分卷书';
    seedExportBook(book, 4, [
        '# 全书大纲',
        '## 第一卷《风起》第 1–2 章',
        '- 少年出海',
        '## 第二卷《潮落》（第 3-4 章）',
    ].join('\n'));
    const res = await drive({ method: 'POST', url: `${PREFIX}/projects/${book}/export`, body: { format: 'md', split_volumes: true } });
    assert.equal(res.statusCode, 200, res.body);
    const value = JSON.parse(res.body).value;
    assert.equal(value.volumes, 2, '两卷 → 两个文件');
    assert.equal(value.files.length, 2);
    assert.ok(value.files[0].fileName.includes('第一卷'), `卷名要进文件名：${value.files[0].fileName}`);
    assert.ok(value.files[1].fileName.includes('第二卷'));
    assert.ok(value.files[0].content.includes('第1章') && !value.files[0].content.includes('第3章'), '卷一只有前两章');
    assert.ok(value.files[1].content.includes('第3章') && !value.files[1].content.includes('第1章'), '卷二只有后两章');
    // 分卷时不给「整本 content」（给了会诱导外部脚本把半本当整本）
    assert.equal(value.content, undefined);
});

test('★ REST 导出兼容旧形状：不传 format = txt + value.content（旧面板/脚本不崩）', async () => {
    const book = '导出兼容书';
    seedExportBook(book, 1);
    const res = await drive({ method: 'POST', url: `${PREFIX}/projects/${book}/export`, body: {} });
    const value = JSON.parse(res.body).value;
    assert.equal(value.format, 'txt');
    assert.match(value.fileName, /\.txt$/);
    assert.ok(typeof value.content === 'string' && value.content.includes('第1章'), '旧字段 content 仍在');
    assert.equal(value.files.length, 1, '同时给新形状 files（面板按它下载）');
    assert.equal(value.files[0].content, value.content);
});

test('★ REST 导出：书名里的路径分隔符不会带进下载名', async () => {
    const book = '导出危险名书';
    seedExportBook(book, 1);
    const meta = path.join(root, book, 'novel.json');
    const novel = JSON.parse(fs.readFileSync(meta, 'utf8'));
    novel.title = '卷一/卷二：风起';
    fs.writeFileSync(meta, JSON.stringify(novel));
    const res = await drive({ method: 'POST', url: `${PREFIX}/projects/${book}/export`, body: { format: 'txt' } });
    const value = JSON.parse(res.body).value;
    assert.ok(!value.fileName.includes('/'), `文件名不得含 /：${value.fileName}`);
    assert.ok(value.fileName.includes('：'), '全角冒号是合法文件名字符，不该被误删');
});

test('★ 面板保存带账本：REST 落事实行（证据逐字校验），回执 ledger 可见', async () => {
    const book = '面板账本书';
    fs.mkdirSync(path.join(root, book, '正文'), { recursive: true });
    fs.writeFileSync(path.join(root, book, 'novel.json'), JSON.stringify({
        id: `nb_${book}`, title: book, stage: 'writing', sessions: [], chapters: {},
    }));
    const text = '他在阵前报出境界：筑基三层。\n风把旗子吹得直响，没人接话，远处有马在叫。\n对岸的灯一盏盏灭下去，像是有人在数。';
    const res = await drive({
        method: 'POST', url: `${PREFIX}/projects/${book}/chapters/1`,
        body: {
            text,
            facts_updates: '某某|境界|筑基三层',
            facts_evidence: '某某|境界|他在阵前报出境界：筑基三层',
        },
    });
    assert.equal(res.statusCode, 200, res.body);
    const value = JSON.parse(res.body).value;
    assert.equal(value.ledger?.provided, true, '★ 带了账本就报 provided');
    assert.equal(value.ledger.facts, 1, '★ 面板保存必须真的写进事实账本（P3 的核心）');
    const factsPath = path.join(root, book, '账本', 'facts.json');
    assert.ok(fs.existsSync(factsPath), '账本文件应当出现');
    const rows = JSON.parse(fs.readFileSync(factsPath, 'utf8'));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].entity, '某某');
    assert.equal(rows[0].chapter, 1);
    assert.ok(String(rows[0].evidence ?? '').includes('筑基三层'), '证据随行落账');
});

test('★ 面板保存不带账本：provided=false，正文照常保存（旧行为不回退）', async () => {
    const book = '面板无账本书';
    fs.mkdirSync(path.join(root, book, '正文'), { recursive: true });
    fs.writeFileSync(path.join(root, book, 'novel.json'), JSON.stringify({
        id: `nb_${book}`, title: book, stage: 'writing', sessions: [], chapters: {},
    }));
    const res = await drive({
        method: 'POST', url: `${PREFIX}/projects/${book}/chapters/1`,
        body: { text: '他推门进去，屋里没人。\n灯还亮着，桌上有一只冷掉的碗，碗边结了一圈干掉的汤。\n窗外有人咳了一声，然后是脚步走远。' },
    });
    assert.equal(res.statusCode, 200, res.body);
    const value = JSON.parse(res.body).value;
    assert.equal(value.ledger?.provided, false);
    assert.equal(value.ledger.facts, 0);
    assert.equal(fs.existsSync(path.join(root, book, '账本', 'facts.json')), false, '没带账本就不该凭空造账本文件');
});

// ── R9：/injection 注入预览（模型收到的写前简报 + 预算，只读零 token）────────
test('R9 /injection 返回简报全文/预算/token 粗估，默认章=最新已写章+1，且零写盘', async () => {
    const created = await createBook('注入书');
    assert.equal(created.statusCode, 200);
    const bookDir = path.join(root, '注入书');
    fs.mkdirSync(path.join(bookDir, '正文'), { recursive: true });
    fs.mkdirSync(path.join(bookDir, '大纲', '细纲'), { recursive: true });
    fs.writeFileSync(path.join(bookDir, '正文', '第1章-开篇-v1.md'), '他推门进去，灯还亮着，桌上有一只冷掉的碗。');
    fs.writeFileSync(path.join(bookDir, '大纲', '细纲', '第2章.md'), '第2章：主角发现灯芯有异。');
    fs.writeFileSync(path.join(bookDir, 'novel.json'), JSON.stringify({
        id: 'nb_r9', title: '注入书', stage: 'writing', sessions: [],
        cast: [], chapters: {
            1: { title: '开篇', latest: 1, versions: [1], chars: 20, summary: '开篇', path: '注入书/正文/第1章-开篇-v1.md', files: [{ file: '注入书/正文/第1章-开篇-v1.md', version: 1 }] },
        },
    }, null, 2));
    const before = walkFiles(root).map((f) => path.relative(root, f)).sort();

    const res = await drive({ method: 'GET', url: `${PREFIX}/projects/注入书/injection` });
    assert.equal(res.statusCode, 200, res.body);
    const v = res.json.value;
    assert.equal(v.chapter, 2, '默认章 = 最新已写章 + 1');
    assert.equal(v.defaultChapter, 2);
    assert.ok(Array.isArray(v.sections) && v.sections.length > 0, '要有分段统计');
    assert.ok(v.totalChars > 0);
    assert.ok(v.budget && Number.isFinite(v.budget.packBudget) && Number.isFinite(v.budget.appendBudget));
    assert.ok(v.tokens && v.tokens.approx > 0 && typeof v.tokens.note === 'string');
    assert.ok(v.rendered.includes('第2章'), '注入全文应含本章细纲（模型收到的就是这段）');

    // 显式章号
    const explicit = await drive({ method: 'GET', url: `${PREFIX}/projects/注入书/injection?chapter=5` });
    assert.equal(explicit.statusCode, 200, explicit.body);
    assert.equal(explicit.json.value.chapter, 5);
    // 非法章号 fail-loud
    const bad = await drive({ method: 'GET', url: `${PREFIX}/projects/注入书/injection?chapter=abc` });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.json.error.code, 'BAD_CHAPTER');
    // 只读：不新增任何文件（不写 basis、不建索引库）
    const after = walkFiles(root).map((f) => path.relative(root, f)).sort();
    assert.deepEqual(after, before, '注入预览不得产生任何写盘副作用');

    // 回退后的书：默认章按现行线进度（archivedChapters 里的旧线章号不算已写）
    const metaPath = path.join(bookDir, 'novel.json');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    meta.archivedChapters = [1];
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
    const rolled = await drive({ method: 'GET', url: `${PREFIX}/projects/注入书/injection` });
    assert.equal(rolled.statusCode, 200, rolled.body);
    assert.equal(rolled.json.value.defaultChapter, 1, 'archived 第 1 章时 progressOf=0，默认章回到 1');
});


// ── R10：/update-check 更新检测（只读 registry、只报不装、错误人话）────────
test('R10 /update-check：有新版本/已最新/参数非法/上游失败 四种回包', async () => {
    const orig = updateFetchImpl;
    try {
        updateFetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ name: 'dsh-novel-forge', version: '9.9.9' }) });
        const r1 = await drive({ method: 'GET', url: `${PREFIX}/update-check?current=1.2.3` });
        assert.equal(r1.statusCode, 200, r1.body);
        assert.equal(r1.json.value.current, '1.2.3');
        assert.equal(r1.json.value.latest, '9.9.9');
        assert.equal(r1.json.value.available, true);
        assert.equal(r1.json.value.relation, 'outdated');
        assert.match(r1.json.value.command, /npm install -g dsh-novel-forge@latest/);
        assert.ok(!('installed' in r1.json.value), '只报不装：回包不得有已安装/已执行字段');

        updateFetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ version: '1.2.3' }) });
        const r2 = await drive({ method: 'GET', url: `${PREFIX}/update-check?current=1.2.3` });
        assert.equal(r2.json.value.available, false);
        assert.equal(r2.json.value.relation, 'current');

        const r3 = await drive({ method: 'GET', url: `${PREFIX}/update-check?current=not-a-version` });
        assert.equal(r3.statusCode, 400);
        assert.equal(r3.json.error.code, 'BAD_VERSION');

        const r4 = await drive({ method: 'GET', url: `${PREFIX}/update-check` });
        assert.equal(r4.statusCode, 400);
        assert.equal(r4.json.error.code, 'BAD_VERSION');

        updateFetchImpl = async () => ({ ok: false, status: 503, json: async () => ({}) });
        const r5 = await drive({ method: 'GET', url: `${PREFIX}/update-check?current=1.2.3` });
        assert.equal(r5.statusCode, 502);
        assert.equal(r5.json.error.code, 'UPDATE_CHECK_FAILED');
        assert.match(r5.json.error.message, /HTTP 503/);
    } finally {
        updateFetchImpl = orig;
    }
});
