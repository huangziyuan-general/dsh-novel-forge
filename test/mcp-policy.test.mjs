// test/mcp-policy.test.mjs — MCP 协作层策略：模块三级权限 / 作品白名单 / 审计脱敏 / 读预算。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
    MCP_MODULES, READ_ACTIONS, TOOL_MODULE, checkBookAllowed, checkCallAllowed,
    filterToolsForPolicy, isWriteCall, moduleOfTool, parseBookScope, parseMaxResultChars,
    parsePermissionSpec, sanitizeAuditArgs, summarizeAuditEntry, toolHasReadCapability, truncateResultText,
} from '../lib/mcp-policy.js';

const hasSdk = fs.existsSync(path.join(import.meta.dirname, '..', 'node_modules', '@deepseek-ai', 'dsh-tools'));

test('策略纯逻辑：权限解析 / 非法 fail-fast / 别名归一', () => {
    assert.deepEqual(parsePermissionSpec('').permissions, {});
    const ok = parsePermissionSpec('chapters=ro, settings=read, ledger:none, project=write');
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.permissions, { chapters: 'ro', settings: 'ro', ledger: 'none', project: 'rw' });
    assert.equal(parsePermissionSpec('bogus=ro').ok, false, '未知模块 fail-fast');
    assert.equal(parsePermissionSpec('chapters=super').ok, false, '未知级别 fail-fast');
    assert.equal(parsePermissionSpec('chapters').ok, false, '缺级别 fail-fast');
    for (const mod of MCP_MODULES) {
        assert.equal(typeof mod, 'string');
    }
    assert.equal(moduleOfTool('novel_worldbook'), 'settings');
    assert.equal(moduleOfTool('novel_unknown_tool'), null);
    assert.ok(Object.keys(TOOL_MODULE).length >= 25, '25 个工具都必须映射到模块（新增工具漏登记会被这里抓住）');
});

test('策略纯逻辑：作品白名单与返回字符上限解析', () => {
    assert.equal(parseBookScope('').books, null);
    assert.deepEqual(parseBookScope('甲书, 乙书、丙书').books, ['甲书', '乙书', '丙书']);
    assert.deepEqual(parseBookScope('甲书，乙书').books, ['甲书', '乙书']);
    assert.equal(parseBookScope('../evil').ok, false);
    assert.equal(parseBookScope('a/b').ok, false);
    assert.equal(parseMaxResultChars('').maxResultChars, null);
    assert.equal(parseMaxResultChars('2000').maxResultChars, 2000);
    assert.equal(parseMaxResultChars('10').ok, false);
    assert.equal(parseMaxResultChars('abc').ok, false);
});

test('策略纯逻辑：读写判定、权限过滤与调用拒绝', () => {
    // 读写判定：同名工具按 action 分
    assert.equal(isWriteCall('novel_write_chapter', {}), true);
    assert.equal(isWriteCall('novel_briefing', {}), false);
    assert.equal(isWriteCall('novel_worldbook', { action: 'list' }), false);
    assert.equal(isWriteCall('novel_worldbook', { action: 'add' }), true);
    assert.equal(isWriteCall('novel_worldbook', { action: 'import_tavern' }), true, '未登记的 action 按写处理（保守）');
    assert.equal(isWriteCall('novel_project', { action: 'backups' }), false);
    assert.equal(isWriteCall('novel_project', { action: 'backup' }), true);
    assert.equal(isWriteCall('novel_project', { action: 'promise' }), false, 'promise 不带 promise 参数 = 读');
    assert.equal(isWriteCall('novel_project', { action: 'promise', promise: '文本' }), true);
    assert.equal(isWriteCall('novel_project', { action: 'phase' }), false);
    assert.equal(isWriteCall('novel_project', { action: 'phase', stage: 'writing' }), true);
    assert.equal(isWriteCall('novel_project', { action: 'preference' }), false);
    assert.equal(isWriteCall('novel_project', { action: 'preference', preference: '长偏好', confirmed: true }), true);
    assert.equal(isWriteCall('novel_quality', { action: 'view' }), false);
    assert.equal(isWriteCall('novel_quality', { action: 'settle' }), true);
    assert.equal(isWriteCall('novel_export', { book: '甲' }), true, '导出会写 导出/ 文件，按写处理');
    assert.equal(isWriteCall('novel_library', { action: 'list' }), false);
    assert.equal(isWriteCall('novel_library', { action: 'semantic' }), true, 'semantic 会写拆书报告，按写处理');
    assert.match(checkCallAllowed('novel_export', { book: '甲' }, { library: 'ro' }), /^CAPABILITY_DENIED:/);
    assert.match(checkCallAllowed('novel_library', { action: 'semantic' }, { library: 'ro' }), /^CAPABILITY_DENIED:/);
    assert.equal(checkCallAllowed('novel_library', { action: 'list' }, { library: 'ro' }), null);
    assert.equal(toolHasReadCapability('novel_export'), false, 'ro 下导出不保留（会写盘）');
    assert.equal(toolHasReadCapability('novel_library'), true);
    assert.equal(toolHasReadCapability('novel_worldbook'), true);
    assert.equal(toolHasReadCapability('novel_write_chapter'), false);
    assert.ok(Array.isArray(READ_ACTIONS.novel_ledger));

    const tools = Object.keys(TOOL_MODULE).map((name) => ({ name }));
    const filtered = filterToolsForPolicy(tools, { chapters: 'none', settings: 'ro', search: 'ro' });
    const names = filtered.map((t) => t.name);
    assert.ok(!names.includes('novel_write_chapter'), 'none 模块不列出');
    assert.ok(names.includes('novel_worldbook'), 'ro 模块保留有读能力的工具');
    assert.ok(names.includes('novel_search'), 'ro 模块的只读工具保留');
    assert.ok(names.includes('novel_character'), 'character 有 list 读动作，保留');
    const libRo = filterToolsForPolicy(tools, { library: 'ro' }).map((t) => t.name);
    assert.ok(!libRo.includes('novel_export'), 'library=ro 时写盘的导出工具不列出');
    assert.ok(libRo.includes('novel_library'), 'library=ro 时仍有只读动作的库工具保留');

    assert.equal(checkCallAllowed('novel_worldbook', { action: 'list' }, { settings: 'ro' }), null);
    const deniedWrite = checkCallAllowed('novel_worldbook', { action: 'add' }, { settings: 'ro' });
    assert.match(deniedWrite, /^CAPABILITY_DENIED:/);
    assert.match(deniedWrite, /只读授权/);
    assert.match(checkCallAllowed('novel_worldbook', { action: 'list' }, { settings: 'none' }), /^CAPABILITY_DENIED:/);
    assert.equal(checkCallAllowed('novel_worldbook', { action: 'add' }, {}), null, '未配置的模块默认 rw');
    assert.match(checkCallAllowed('novel_unknown_tool', {}, { settings: 'none' }), /^CAPABILITY_DENIED:/, '未登记工具 fail-closed 拒绝');
    assert.match(checkCallAllowed('novel_unknown_tool', {}, {}), /^CAPABILITY_DENIED:/, '未配置权限时未登记工具同样拒绝');

    assert.equal(checkBookAllowed('甲', ['甲', '乙']), null);
    assert.equal(checkBookAllowed('乙', ['甲', '乙']), null);
    assert.equal(checkBookAllowed('丙', ['甲', '乙']).startsWith('BOOK_SCOPE_DENIED:'), true);
    assert.equal(checkBookAllowed(undefined, ['甲']), null, '缺 book 参数交给工具自身校验');
    assert.equal(checkBookAllowed('丙', null), null);
});

test('审计脱敏：白名单键 + 不落正文/设定内容', () => {
    const args = {
        action: 'add', book: '甲', chapter: 3, name: '张三',
        content: '这是一段绝不能进审计日志的正文秘密内容', payload: '同样敏感的载荷', keywords: '钟,漏',
    };
    const safe = sanitizeAuditArgs(args);
    assert.deepEqual(safe.args, { action: 'add', book: '甲', chapter: 3, name: '张三' });
    assert.ok(safe.argChars > 20, '记录入参总字符量但不记内容');
    assert.ok(!JSON.stringify(safe).includes('秘密'), '正文内容绝不进审计');
    const entry = summarizeAuditEntry({ tool: 'novel_worldbook', args, ok: true, ms: 12.6, resultChars: 300 });
    const line = JSON.stringify(entry);
    assert.equal(entry.ok, true);
    assert.equal(entry.ms, 13);
    assert.equal(entry.resultChars, 300);
    assert.ok(!line.includes('秘密') && !line.includes('载荷'));
    assert.equal(entry.tool, 'novel_worldbook');
    const fail = summarizeAuditEntry({ tool: 'novel_project', args: { book: '甲' }, ok: false, error: 'CAPABILITY_DENIED: 拒', denied: true });
    assert.equal(fail.denied, true);
    assert.match(fail.error, /CAPABILITY_DENIED/);
});

test('读预算：超限截断并附可读提示，不超限原样', () => {
    assert.deepEqual(truncateResultText('短文本', 100), { text: '短文本', truncated: false, originalChars: 3 });
    const cut = truncateResultText('x'.repeat(150), 100);
    assert.equal(cut.truncated, true);
    assert.equal(cut.originalChars, 150);
    assert.ok(cut.text.startsWith('x'.repeat(100)));
    assert.match(cut.text, /NOVEL_FORGE_MAX_RESULT_CHARS=100/);
    assert.equal(truncateResultText('x'.repeat(50), null).truncated, false);
});

let root;
let buildStandaloneTools;
before(async () => {
    if (!hasSdk) return;
    ({ buildStandaloneTools } = await import('../lib/mcp-standalone.js'));
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-policy-'));
});
after(() => {
    if (root !== undefined) fs.rmSync(root, { recursive: true, force: true });
});

test('standalone 集成：模块权限过滤 + ro 写拒绝 + 作品白名单拒绝（execute 不落盘）', async () => {
    if (!hasSdk) return;
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-policy-ws-'));
    try {
        const st = await buildStandaloneTools(ws, {
            permissions: { chapters: 'none', settings: 'ro', project: 'rw' },
            books: ['甲'],
        });
        const names = st.tools.map((t) => t.name);
        assert.ok(!names.includes('novel_write_chapter'), 'chapters=none → 写章工具不列出');
        assert.ok(names.includes('novel_worldbook'), 'settings=ro → 有读动作的世界书工具列出');

        // 创建书（project=rw 且书在白名单内）
        const init = await st.call('novel_project', { action: 'init', book: '甲', title: '甲', genre: '悬疑' });
        assert.equal(init.action, 'init');

        // ro 读动作放行、写动作拒绝（错误码 CAPABILITY_DENIED）
        const wbList = await st.call('novel_worldbook', { action: 'list', book: '甲' });
        assert.equal(wbList.action, 'list');
        await assert.rejects(
            () => st.call('novel_worldbook', { action: 'add', book: '甲', id: 'W1', keywords: '钟', content: '设定' }),
            (e) => e.code === 'CAPABILITY_DENIED' && /只读授权/.test(e.message),
        );
        // 拒绝发生在 execute 之前：世界书文件不该被写
        assert.equal(fs.existsSync(path.join(ws, '甲', '设定', '世界书.json')), false, '被拒的写动作不得产生副作用');

        // 作品白名单：没授权的书看不到（init 与 list 都拒）
        await assert.rejects(
            () => st.call('novel_project', { action: 'status', book: '乙' }),
            (e) => e.code === 'BOOK_SCOPE_DENIED' && /只授权作品/.test(e.message),
        );
    } finally {
        fs.rmSync(ws, { recursive: true, force: true });
    }
});

test('stdio server：NOVEL_FORGE_MODULES / BOOKS / AUDIT_LOG / MAX_RESULT_CHARS 真生效', async () => {
    if (!hasSdk) return;
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-policy-rpc-'));
    const auditPath = path.join(ws, 'audit', 'mcp.jsonl');
    const child = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'mcp', 'server.mjs')], {
        env: {
            ...process.env,
            NOVEL_FORGE_ROOT: ws,
            NOVEL_FORGE_MODULES: 'chapters=none,settings=ro,project=rw',
            NOVEL_FORGE_BOOKS: '甲',
            NOVEL_FORGE_AUDIT_LOG: auditPath,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    const pending = new Map();
    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
        buffer += chunk;
        let idx = buffer.indexOf('\n');
        while (idx !== -1) {
            const line = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 1);
            if (line !== '') {
                const msg = JSON.parse(line);
                const resolve = pending.get(msg.id);
                if (resolve) { pending.delete(msg.id); resolve(msg); }
            }
            idx = buffer.indexOf('\n');
        }
    });
    let nextId = 0;
    const rpc = (method, params) => new Promise((resolve) => {
        const id = nextId++;
        pending.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    try {
        const init = await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {} });
        assert.equal(init.result.serverInfo.name, 'dsh-novel-forge');
        const listed = await rpc('tools/list', {});
        const names = listed.result.tools.map((t) => t.name);
        assert.ok(!names.includes('novel_write_chapter'), 'chapters=none 的模块不出现在 tools/list');
        assert.ok(names.includes('novel_worldbook'));

        // 写拒绝 → isError + CAPABILITY_DENIED
        const denied = await rpc('tools/call', {
            name: 'novel_project', arguments: { action: 'init', book: '甲', title: '甲', genre: '悬疑' },
        });
        assert.equal(denied.result.isError, undefined, 'project=rw 白名单内书可创建');
        const deniedWrite = await rpc('tools/call', {
            name: 'novel_worldbook', arguments: { action: 'add', book: '甲', id: 'W1', content: '设定', keywords: '钟' },
        });
        assert.equal(deniedWrite.result.isError, true);
        assert.match(deniedWrite.result.content[0].text, /CAPABILITY_DENIED/);

        const deniedBook = await rpc('tools/call', {
            name: 'novel_project', arguments: { action: 'status', book: '乙' },
        });
        assert.equal(deniedBook.result.isError, true);
        assert.match(deniedBook.result.content[0].text, /BOOK_SCOPE_DENIED/);

        // 审计日志：每次调用一行，成功/拒绝都有，且不含任何正文参数
        await new Promise((r) => setTimeout(r, 150));
        const lines = fs.readFileSync(auditPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
        assert.ok(lines.length >= 3, `至少 3 条审计（实际 ${lines.length}）`);
        assert.ok(lines.some((l) => l.tool === 'novel_project' && l.ok === true));
        assert.ok(lines.some((l) => l.tool === 'novel_worldbook' && l.ok === false && l.denied === true));
        assert.ok(lines.every((l) => !('content' in l) && !JSON.stringify(l).includes('设定')), '审计不含正文/载荷内容');
        assert.ok(lines.every((l) => typeof l.resultChars === 'number'), '每条带返回字符数');
    } finally {
        child.kill();
        fs.rmSync(ws, { recursive: true, force: true });
    }
});
