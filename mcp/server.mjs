#!/usr/bin/env node
// mcp/server.mjs — dsh-novel-forge 的 MCP 双通道入口（stdio，JSON-RPC 2.0）。
// 零依赖：宿主 peer 包（@deepseek-ai/dsh-tools / schemastery）缺席也能启动——
// 输出校验退化为不校验、Config 走构造壳，工具本体照常（依赖口径见
// lib/tools/define-tool.js 与 lib/mcp-standalone.js 的注释，两处都必须是动态导入）。
//
// 同一套 novel_* 工具（门禁/账本/审计/基线全在工具层），暴露给任意 MCP 客户端：
//   Claude Desktop / Cursor 配置示例：
//   {
//     "mcpServers": {
//       "novel-forge": {
//         "command": "node",
//         "args": ["/path/to/dsh-novel-forge/mcp/server.mjs"],
//         "env": { "NOVEL_FORGE_ROOT": "/你的小说工作区" }
//       }
//     }
//   }
// 工作区根 = NOVEL_FORGE_ROOT 环境变量，缺省为进程 cwd。一本小说 = 工作区里的一个目录。
// 只读授权粒度（借鉴催更姬「按资料类型开只读/读写」思路）：NOVEL_FORGE_READONLY=1 时
// 全部 novel_* 工具照旧注册，但 fs 后端套只读守卫——**写库动作（写正文/改账本/删文件/
// 导出二进制）一律 fail-loud（FS_READONLY）**，查询/读取类工具照常。外部客户端最常的
// 姿势是「查一下这本书」，把整本写口全权交给任意客户端没必要；要写入就改开读写授权。
import { buildStandaloneTools, toInputSchema } from '../lib/mcp-standalone.js';
import { httpConfigFromEnv, embedHttpFromEnv } from '../lib/engine-http.js';
import {
    parseBookScope, parseMaxResultChars, parsePermissionSpec, summarizeAuditEntry, truncateResultText,
} from '../lib/mcp-policy.js';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { version } = require('../package.json');

const root = process.env.NOVEL_FORGE_ROOT ?? process.cwd();
const readOnly = process.env.NOVEL_FORGE_READONLY === '1';
// 模块级三级权限（NOVEL_FORGE_MODULES，如 chapters=ro,settings=ro,ledger=rw）+ 作品白名单
// （NOVEL_FORGE_BOOKS）+ 读返回预算（NOVEL_FORGE_MAX_RESULT_CHARS）+ 调用审计日志
// （NOVEL_FORGE_AUDIT_LOG）——策略判定在 lib/mcp-policy.js（纯函数），这里只读环境变量
// 并 fail-fast：配错就拒绝启动，别带病跑成「悄悄全放行」。
const permissionSpec = parsePermissionSpec(process.env.NOVEL_FORGE_MODULES ?? '');
if (!permissionSpec.ok) {
    process.stderr.write(`[dsh-novel-forge-mcp] 启动失败：${permissionSpec.error}\n`);
    process.exit(1);
}
const bookScope = parseBookScope(process.env.NOVEL_FORGE_BOOKS ?? '');
if (!bookScope.ok) {
    process.stderr.write(`[dsh-novel-forge-mcp] 启动失败：${bookScope.error}\n`);
    process.exit(1);
}
const maxResult = parseMaxResultChars(process.env.NOVEL_FORGE_MAX_RESULT_CHARS ?? '');
if (!maxResult.ok) {
    process.stderr.write(`[dsh-novel-forge-mcp] 启动失败：${maxResult.error}\n`);
    process.exit(1);
}
const auditLog = (process.env.NOVEL_FORGE_AUDIT_LOG ?? '').trim();

/** 调用审计（JSONL）：只记动作/对象/结果/耗时/返回字符数，不记正文（summarizeAuditEntry 白名单）。 */
function writeAudit(entry) {
    if (auditLog === '') return;
    try {
        fs.mkdirSync(path.dirname(auditLog), { recursive: true });
        fs.appendFileSync(auditLog, `${JSON.stringify(entry)}\n`);
    } catch (error) {
        process.stderr.write(`[dsh-novel-forge-mcp] 审计日志写入失败（不影响调用）：${error.message}\n`);
    }
}
// 人工闸（缺省关，行为不变）：宿主内这两道闸走 cordis.patch.yml 旋钮，MCP 通道靠环境
// 变量。开 requireHumanApprove 后细纲批准在本通道**没有入口**（没有面板）——等价于
// 「模型只读规划、人工在宿主侧批准」；INSTALL-MCP.md 写清了这个取舍。
const requireHumanApprove = process.env.NOVEL_FORGE_REQUIRE_HUMAN_APPROVE === '1';
const requireHumanProject = process.env.NOVEL_FORGE_REQUIRE_HUMAN_PROJECT === '1';
// 战略蓝图门禁（缺省 off）：NOVEL_FORGE_STRATEGY_GATE=block/warn 时 MCP 通道执行战略层。
const strategyGate = ['block', 'warn', 'off'].includes(process.env.NOVEL_FORGE_STRATEGY_GATE)
    ? process.env.NOVEL_FORGE_STRATEGY_GATE : 'off';
// BYO 直连 HTTP（第三传输）：配了 NOVEL_FORGE_API_BASE/KEY/MODEL 后，润色/打标/扩写/
// 批量起草等旁路引擎工序在本通道点亮（此前 MCP 模式引擎恒不可用）。三缺二 fail-fast：
// 配了一半宁可拒绝启动，也不要让「引擎为什么不可用」变成一轮排障。
const engineHttp = httpConfigFromEnv(process.env);
if (engineHttp.error !== null) {
    process.stderr.write(`[dsh-novel-forge-mcp] 启动失败：${engineHttp.error}\n`);
    process.exit(1);
}
// 检索向量层（embedding）：独立旋钮（NOVEL_FORGE_EMBED_BASE/KEY/MODEL）——嵌入是检索
// 基建，不占 engine 通道；没配 = 词法档照常，配了一半同样 fail-fast 拒绝启动。
const embedHttp = embedHttpFromEnv(process.env);
if (embedHttp.error !== null) {
    process.stderr.write(`[dsh-novel-forge-mcp] 启动失败：${embedHttp.error}\n`);
    process.exit(1);
}
const { tools, call } = await buildStandaloneTools(root, {
    readOnly,
    readOnlyReason: readOnly ? 'NOVEL_FORGE_READONLY=1（MCP 通道以只读装配）' : '',
    requireHumanApprove,
    requireHumanProject,
    strategyGate,
    permissions: permissionSpec.permissions,
    books: bookScope.books,
    ...(engineHttp.config !== null ? { engineHttp: engineHttp.config } : {}),
    ...(embedHttp.config !== null ? { embedHttp: embedHttp.config } : {}),
});

const toolDefs = tools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: toInputSchema(t.parameters),
}));

function reply(id, result) {
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}

function replyError(id, code, message) {
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`);
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let idx = buffer.indexOf('\n');
    while (idx !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line !== '') handleMessage(line);
        idx = buffer.indexOf('\n');
    }
});
process.stdin.on('end', () => process.exit(0));

function handleMessage(line) {
    let msg;
    try {
        msg = JSON.parse(line);
    } catch {
        return; // 非 JSON 行静默丢弃（MCP stdio 为 newline-delimited JSON）
    }
    const { id, method, params } = msg;
    const isNotification = id === undefined || id === null;

    try {
        switch (method) {
            case 'initialize':
                reply(id, {
                    protocolVersion: params?.protocolVersion ?? '2024-11-05',
                    capabilities: { tools: {} },
                    serverInfo: { name: 'dsh-novel-forge', version },
                });
                return;
            case 'notifications/initialized':
            case 'initialized':
                return; // 通知不回包
            case 'ping':
                reply(id, {});
                return;
            case 'tools/list':
                reply(id, { tools: toolDefs });
                return;
            case 'tools/call': {
                const name = params?.name;
                const args = params?.arguments ?? {};
                const startedAt = Date.now();
                call(name, args)
                    .then((result) => {
                        const fullText = JSON.stringify(result, null, 2);
                        const shown = truncateResultText(fullText, maxResult.maxResultChars);
                        writeAudit(summarizeAuditEntry({
                            tool: name, args, ok: true, ms: Date.now() - startedAt,
                            resultChars: shown.originalChars,
                        }));
                        reply(id, {
                            content: [{ type: 'text', text: shown.text }],
                        });
                    })
                    .catch((error) => {
                        const denied = error?.code === 'CAPABILITY_DENIED' || error?.code === 'BOOK_SCOPE_DENIED';
                        writeAudit(summarizeAuditEntry({
                            tool: name, args, ok: false, ms: Date.now() - startedAt,
                            resultChars: 0, error: String(error?.message ?? error), denied,
                        }));
                        reply(id, {
                            content: [{ type: 'text', text: `${error.message}` }],
                            isError: true,
                        });
                    });
                return;
            }
            default:
                if (!isNotification) replyError(id, -32601, `method not found: ${method}`);
        }
    } catch (error) {
        if (!isNotification) replyError(id, -32603, error.message);
    }
}

const gateNote = [
    readOnly ? 'mode=readonly（写库动作将 fail-loud 拒绝）' : '',
    Object.keys(permissionSpec.permissions).length > 0
        ? `modules=${Object.entries(permissionSpec.permissions).map(([k, v]) => `${k}:${v}`).join(',')}`
        : '',
    Array.isArray(bookScope.books) ? `books=${bookScope.books.join(',')}` : '',
    maxResult.maxResultChars !== null ? `maxResultChars=${maxResult.maxResultChars}` : '',
    auditLog !== '' ? 'audit=on' : '',
    requireHumanApprove ? 'requireHumanApprove=1（细纲批准模型面拒绝）' : '',
    requireHumanProject ? 'requireHumanProject=1（阶段/承诺书/伏笔豁免的松动半模型面拒绝）' : '',
    engineHttp.config !== null ? `engine=byo-http（model=${engineHttp.config.model}）` : 'engine=off（未配置 NOVEL_FORGE_API_BASE，旁路引擎不可用）',
    embedHttp.config !== null ? `embed=on（model=${embedHttp.config.model}）` : 'embed=off（未配置 NOVEL_FORGE_EMBED_BASE，检索走词法档）',
].filter(Boolean).join('；');
process.stderr.write(`[dsh-novel-forge-mcp] ready: ${tools.length} tools, workspace=${root}${gateNote ? `，${gateNote}` : ''}\n`);
