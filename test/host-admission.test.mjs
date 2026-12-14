// test/host-admission.test.mjs — 宿主准入闸（v1.14.1）行为测试。
//
// 背景：插件自有防线（Host/Origin 白名单 + fence header）挡的是跨站攻击面；fence 头写在
// 面板 JS 里、不是秘密——任何本机进程都能照样发请求，而本 REST 面能写书稿、能改宿主配置。
// 因此写端点必须由宿主判定「这是不是它认证过的浏览器会话」：
//   · 0.2.2-：connection.requestRejection({ headers }) → 401/403/undefined
//   · 0.2.3+：connection.admit(request) → { peer } | { rejection }
//   · 0.3.0-rc.1+：webServer 路由 handler 第三参 peer 就是宿主 authorize 的产物（issue #12）——
//     有 peer 即已认证，插件不再二次 admit（桌面 dsh-app 通道下重建事实会误判 403）；
//     无 peer（老宿主）才退回准入门。
//   · 服务缺席 → 503 fail-closed（不裸奔）
// 本文件钉住四条路径，并锁死「自家 Host 检查先于宿主闸」（FORBIDDEN_HOST 文案不变）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { registerServerApi } from '../lib/server-api.js';
import { createNodeFsBackend } from '../lib/mcp-standalone.js';

const PREFIX = '/api/novel-forge';
const FENCE = 'x-dsh-novel-forge';

/** 最小 res 替身：只覆盖 fail()/writeJson() 用到的两个方法。 */
function makeRes() {
    return {
        statusCode: 0,
        headers: {},
        body: '',
        ended: false,
        writeHead(status, headers) {
            if (this.ended) throw new Error('ERR_HTTP_HEADERS_SENT');
            this.statusCode = status;
            Object.assign(this.headers, headers ?? {});
            return this;
        },
        end(data) {
            if (this.ended) throw new Error('ERR_STREAM_ALREADY_FINISHED');
            this.ended = true;
            this.body = data === undefined ? '' : String(data);
        },
        get json() { return JSON.parse(this.body); },
    };
}

function makeReq({ method = 'GET', url, headers = {} } = {}) {
    const req = new EventEmitter();
    Object.assign(req, {
        method,
        url,
        headers: { host: 'localhost:3080', [FENCE]: '1', ...headers },
        socket: {},
        destroyed: false,
        destroy() { this.destroyed = true; },
    });
    return req;
}

/**
 * 装一条 REST 路由，返回 handler。
 * @param {object|undefined|null} connection - 宿主 connection 服务假体；undefined = 宿主不提供
 * @param {string} injectMode - 'pass' 注入 connection；'skip' 注射器只回传 ctx（模拟缺服务）
 */
async function mount(root, connection, injectMode = 'pass') {
    const registrations = [];
    const ctx = {
        fs: createNodeFsBackend(root),
        get: () => undefined,
        emit() {},
        logger: { info() {}, warn() {} },
        inject: (_deps, fn) => {
            if (injectMode === 'skip') fn(ctx);
            else fn(connection === undefined ? ctx : { ...ctx, connection });
        },
        effect: (fn) => { const cleanup = fn(); return typeof cleanup === 'function' ? cleanup : () => {}; },
        webServer: { register: (def) => { registrations.push(def); return () => {}; } },
    };
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-adm-home-'));
    registerServerApi(ctx, { workspaceRoot: root, scanTopK: 8 }, { homedir: home });
    assert.equal(registrations.length, 1);
    return { handler: registrations[0].handler, home };
}

async function drive(handler, opts = {}) {
    const req = makeReq(opts);
    const res = makeRes();
    await handler(req, res, opts.peer);
    assert.equal(res.ended, true, 'handler 必须写响应');
    return res;
}

test('A1 requestRejection 返回 401 → REST 401 UNAUTHORIZED，路由不派发', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-adm-'));
    try {
        const { handler } = await mount(root, { requestRejection: () => 401 });
        const res = await drive(handler, { url: `${PREFIX}/projects` });
        assert.equal(res.statusCode, 401);
        assert.equal(res.json?.error?.code, 'UNAUTHORIZED');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('A2 requestRejection 放行 → 正常派发（200，宿主会话成立）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-adm-'));
    try {
        const { handler } = await mount(root, { requestRejection: () => undefined });
        const res = await drive(handler, { url: `${PREFIX}/projects` });
        assert.equal(res.statusCode, 200);
        assert.equal(res.json?.ok, true);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('A3 0.2.3+ admit-only：{ rejection: 403 } → 403；{ peer } → 放行', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-adm-'));
    try {
        const deny = await mount(root, { admit: () => ({ rejection: 403 }) });
        const rejected = await drive(deny.handler, { url: `${PREFIX}/projects` });
        assert.equal(rejected.statusCode, 403);
        assert.equal(rejected.json?.error?.code, 'FORBIDDEN_BY_HOST');
        const deny2 = await mount(root, { admit: () => undefined });
        const ambiguous = await drive(deny2.handler, { url: `${PREFIX}/projects` });
        assert.equal(ambiguous.statusCode, 403, 'admit 返回 undefined = 无法确认，按拒绝处理');
        const allow = await mount(root, { admit: () => ({ peer: {} }) });
        const passed = await drive(allow.handler, { url: `${PREFIX}/projects` });
        assert.equal(passed.statusCode, 200);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('A4 宿主不提供 connection（老宿主）→ 503 ADMISSION_UNAVAILABLE，fail-closed', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-adm-'));
    try {
        const { handler } = await mount(root, undefined, 'skip');
        const res = await drive(handler, { url: `${PREFIX}/projects` });
        assert.equal(res.statusCode, 503);
        assert.equal(res.json?.error?.code, 'ADMISSION_UNAVAILABLE');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('A5 自家 Host 检查先于宿主闸：白名单外 Host + 会话缺失 → 仍是 FORBIDDEN_HOST 403', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-adm-'));
    try {
        const { handler } = await mount(root, { requestRejection: () => 401 });
        const res = await drive(handler, { url: `${PREFIX}/projects`, headers: { host: 'evil.probe.example' } });
        assert.equal(res.statusCode, 403);
        assert.equal(res.json?.error?.code, 'FORBIDDEN_HOST');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('A6 宿主闸自身抛错 → 403（不猜、不静默放行）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-adm-'));
    try {
        const { handler } = await mount(root, { requestRejection: () => { throw new Error('boom'); } });
        const res = await drive(handler, { url: `${PREFIX}/projects` });
        assert.equal(res.statusCode, 403);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('A7 rc.1 路由已传 peer（宿主 authorize 产物）→ 跳过插件二次 admit，直接派发', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-adm-'));
    try {
        // admit 一旦被调用就炸：证明有 peer 时不走旧闸。
        const { handler } = await mount(root, { admit: () => { throw new Error('admit must not be called when peer is present'); } });
        const res = await drive(handler, { url: `${PREFIX}/projects`, peer: { id: 'host-admitted' } });
        assert.equal(res.statusCode, 200);
        assert.equal(res.json?.ok, true);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('A8 有 peer 也过不了自家 Host 检查：白名单外 Host → FORBIDDEN_HOST', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-adm-'));
    try {
        const { handler } = await mount(root, { admit: () => ({ peer: {} }) });
        const res = await drive(handler, { url: `${PREFIX}/projects`, peer: {}, headers: { host: 'evil.probe.example' } });
        assert.equal(res.statusCode, 403);
        assert.equal(res.json?.error?.code, 'FORBIDDEN_HOST');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('A9 有 peer 也过不了 fence header：缺 x-dsh-novel-forge → FORBIDDEN', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-adm-'));
    try {
        const { handler } = await mount(root, { admit: () => ({ peer: {} }) });
        const res = await drive(handler, { url: `${PREFIX}/projects`, peer: {}, headers: { [FENCE]: undefined } });
        assert.equal(res.statusCode, 403);
        assert.equal(res.json?.error?.code, 'FORBIDDEN');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
