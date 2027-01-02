// test/mcp.test.mjs — MCP 双通道验证。
// ① buildStandaloneTools：node:fs 后端语义（containment/版本守卫）+ 25 工具可执行；
// ② 真起一个 stdio server 子进程，走 JSON-RPC：initialize → tools/list → tools/call。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const hasSdk = fs.existsSync(path.join(import.meta.dirname, '..', 'node_modules', '@deepseek-ai', 'dsh-tools'));

let root;
let standalone;
let buildStandaloneTools;
let createNodeFsBackend;
let withReadOnlyGuard;

before(async () => {
    if (!hasSdk) return;
    ({ buildStandaloneTools, createNodeFsBackend, withReadOnlyGuard } = await import('../lib/mcp-standalone.js'));
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-mcp-'));
    standalone = await buildStandaloneTools(root);
});

after(() => {
    if (root !== undefined) fs.rmSync(root, { recursive: true, force: true });
});

test('standalone: 25 个工具全部装配', (t) => {
    if (!hasSdk) return t.skip('缺 @deepseek-ai/dsh-tools SDK——MCP 通道本次未验证（skip 显形，不假绿）');
    assert.equal(standalone.tools.length, 25);
    assert.ok(standalone.tools.some((t) => t.name === 'novel_style'));
    assert.ok(standalone.tools.some((t) => t.name === 'novel_search'));
    assert.ok(standalone.tools.some((t) => t.name === 'novel_library'));
    assert.ok(standalone.tools.some((t) => t.name === 'novel_relation'), 'MCP: novel_relation 缺席（主线1 工具未随 apply 注册）');
    assert.ok(standalone.tools.some((t) => t.name === 'novel_arc'), 'MCP: novel_arc 缺席（主线1 工具未随 apply 注册）');
    assert.ok(standalone.tools.some((t) => t.name === 'novel_quality'));
    assert.ok(standalone.tools.some((t) => t.name === 'novel_extract'));
});

test('standalone: 后端 containment——越界 resolve 拒绝', (t) => {
    if (!hasSdk) return t.skip('缺 @deepseek-ai/dsh-tools SDK——MCP 通道本次未验证（skip 显形，不假绿）');
    const backend = createNodeFsBackend(root);
    assert.rejects(
        () => backend.resolve(path.join(root, '..', 'outside.txt'), { cwd: root }),
        (e) => e.code === 'FS_SANDBOX_DENIED',
    );
});

test('standalone: 符号链接逃逸被拒（realpath containment）', async (t) => {
    if (!hasSdk) return t.skip('缺 @deepseek-ai/dsh-tools SDK——MCP 通道本次未验证（skip 显形，不假绿）');
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-link-'));
    const outside = path.join(os.tmpdir(), `novel-forge-outside-${Date.now()}.txt`);
    fs.writeFileSync(outside, 'secret');
    const link = path.join(ws, 'leak.txt');
    let symlinkOk = true;
    try { fs.symlinkSync(outside, link); } catch { symlinkOk = false; } // 无软链权限的环境跳过
    try {
        if (symlinkOk) {
            const backend = createNodeFsBackend(ws);
            const target = { targetKey: link, displayPath: 'leak.txt' };
            await assert.rejects(() => backend.writeText(target, 'x', undefined), (e) => e.code === 'FS_SANDBOX_DENIED');
            await assert.rejects(() => backend.readText(target), (e) => e.code === 'FS_SANDBOX_DENIED');
            await assert.rejects(() => backend.resolve(link, { cwd: ws }), (e) => e.code === 'FS_SANDBOX_DENIED');
        }
    } finally {
        fs.rmSync(ws, { recursive: true, force: true });
        fs.rmSync(outside, { force: true });
    }
});

test('standalone: 只读守卫——写方法 fail-loud（FS_READONLY），读方法透传，工具全注册', async (t) => {
    if (!hasSdk) return t.skip('缺 @deepseek-ai/dsh-tools SDK——MCP 通道本次未验证（skip 显形，不假绿）');
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-ro-'));
    try {
        const backend = createNodeFsBackend(ws);
        const ro = withReadOnlyGuard(backend, { reason: 'test' });
        // 先建一份文件（走未加守卫的 backend），再验只读面能读
        const target = await backend.resolve('正文.md', { cwd: ws });
        await backend.writeText(target, '正文内容\n', 'create');
        // 写方法全拒：writeText / appendLine / deleteFile 都抛 FS_READONLY
        await assert.rejects(() => ro.writeText(target, 'x', undefined), (e) => e.code === 'FS_READONLY');
        await assert.rejects(() => ro.appendLine(target, 'x'), (e) => e.code === 'FS_READONLY');
        await assert.rejects(() => ro.deleteFile(target, undefined), (e) => e.code === 'FS_READONLY');
        // 二进制写能力缺席（缺席 = 导出二进制格式走「宿主没有 writeFile」降级路径）
        assert.equal(ro.writeFile, undefined);
        // 读方法原样透传
        assert.equal(await ro.readText(target), '正文内容\n');
        const stat = await ro.stat(target);
        assert.equal(stat.type, 'file');
        // 只读模式下工具照旧全注册（不手抄只读工具白名单——白名单必增必漂移）
        const tools = await buildStandaloneTools(ws, { readOnly: true, readOnlyReason: 'test' });
        assert.ok(Array.isArray(tools.tools) && tools.tools.length > 0, '只读模式下工具照旧全注册');

        // 只读通道的只读体检（project check --fullscan）不能再被旁证审计写盘拖垮：
        // 所有检查都靠读，审计写不进去时跳过即可，不能报 FS_READONLY 拒掉整个 check。
        const rw = await buildStandaloneTools(ws);
        await rw.call('novel_project', { action: 'init', book: '只读体检书', title: '只读体检书', genre: '测试', logline: '自验只读体检' });
        const auditPath = path.join(ws, '只读体检书', '.novel', 'audit.jsonl');
        const auditBefore = fs.existsSync(auditPath) ? fs.readFileSync(auditPath, 'utf8') : null;
        const roTools = await buildStandaloneTools(ws, { readOnly: true, readOnlyReason: 'test' });
        const check = await roTools.call('novel_project', { action: 'check', book: '只读体检书', fullscan: true });
        assert.equal(check.action, 'check', '只读通道 fullscan 应正常返回');
        assert.ok(check.fullscan !== null && typeof check.fullscan === 'object', 'fullscan 结果必须存在');
        const auditAfter = fs.existsSync(auditPath) ? fs.readFileSync(auditPath, 'utf8') : null;
        assert.equal(auditAfter, auditBefore, '只读通道 fullscan 不得新增或改写审计文件');
    } finally {
        fs.rmSync(ws, { recursive: true, force: true });
    }
});

test('standalone: 输出经 validateJsonSchemaValue 校验，违规抛 INVALID_TOOL_OUTPUT', async (t) => {
    if (!hasSdk) return t.skip('缺 @deepseek-ai/dsh-tools SDK——MCP 通道本次未验证（skip 显形，不假绿）');
    // 未登记工具名会被 fail-closed 拒在 execute 之前（CAPABILITY_DENIED），到不了输出
    // 校验这一层——用已登记模块工具的位置放替身，返回类型违规，专测校验器这一环。
    const i = standalone.tools.findIndex((x) => x.name === 'novel_style');
    assert.notEqual(i, -1, 'novel_style 必须是已装配工具');
    const real = standalone.tools[i];
    const bad = {
        name: real.name,
        description: '契约探针（测试专用）',
        parameters: {},
        output: { schema: { type: 'object', additionalProperties: false, properties: {
            s: { type: 'string', required: true },
        } } },
        execute: async () => ({ s: 123 }), // 类型违规
    };
    standalone.tools[i] = bad;
    try {
        await assert.rejects(
            () => standalone.call(real.name, {}),
            (e) => e.message.includes('INVALID_TOOL_OUTPUT'),
        );
    } finally {
        standalone.tools[i] = real;
    }
    // 正常工具不受校验影响：真实返回应通过校验（违规时上一行约定已在 init 内抛出）
    const ok = await standalone.call('novel_project', { action: 'init', book: '契约编', title: '契约编', genre: '测试', logline: '自验' });
    assert.equal(ok.action, 'init');
});

test('standalone: 后端版本守卫——replaceIfVersion 冲突抛 FS_VERSION_CONFLICT', async (t) => {
    if (!hasSdk) return t.skip('缺 @deepseek-ai/dsh-tools SDK——MCP 通道本次未验证（skip 显形，不假绿）');
    const backend = createNodeFsBackend(root);
    const target = await backend.resolve('guard.txt', { cwd: root });
    await backend.writeText(target, 'first', undefined);
    const v1 = (await backend.stat(target)).version;
    await backend.writeText(target, 'second', { kind: 'replaceIfVersion', version: v1 });
    const v2 = (await backend.stat(target)).version;
    await assert.rejects(
        () => backend.writeText(target, 'third', { kind: 'replaceIfVersion', version: v1 }),
        (e) => e.code === 'FS_VERSION_CONFLICT',
    );
    assert.notEqual(v1, v2);
});

test('standalone: 后端 deleteFile——真删 + 版本守卫（不符/已不存在一律 FS_STALE_VERSION）', async (t) => {
    if (!hasSdk) return t.skip('缺 @deepseek-ai/dsh-tools SDK——MCP 通道本次未验证（skip 显形，不假绿）');
    const backend = createNodeFsBackend(root);
    const abs = path.join(root, 'delete-me.txt');
    fs.writeFileSync(abs, 'gone');
    const target = await backend.resolve('delete-me.txt', { cwd: root });
    const version = (await backend.stat(target)).version;
    await assert.rejects(
        () => backend.deleteFile(target, { version: 'stale-version' }),
        (e) => e.code === 'FS_STALE_VERSION',
    );
    assert.equal(fs.existsSync(abs), true, '版本不符不得删除');
    const out = await backend.deleteFile(target, { version });
    assert.equal(out.before, 'gone');
    assert.equal(fs.existsSync(abs), false, '版本相符才真删');
    await assert.rejects(() => backend.deleteFile(target, { version }), (e) => e.code === 'FS_STALE_VERSION');
});

test('standalone: novel_project init 在纯 node:fs 通道可用', async (t) => {
    if (!hasSdk) return t.skip('缺 @deepseek-ai/dsh-tools SDK——MCP 通道本次未验证（skip 显形，不假绿）');
    const r = await standalone.call('novel_project', { action: 'init', book: '甲编', title: '甲编', genre: '科幻', logline: '测试' });
    assert.equal(r.action, 'init');
    assert.ok(fs.existsSync(path.join(root, '甲编', 'novel.json')));
});

test('standalone: 后端 readBytes——字节通路可用，超限 FS_TOO_LARGE 拒绝（宿主契约）', async (t) => {
    if (!hasSdk) return t.skip('缺 @deepseek-ai/dsh-tools SDK——MCP 通道本次未验证（skip 显形，不假绿）');
    const backend = createNodeFsBackend(root);
    const target = await backend.resolve('bytes.bin', { cwd: root });
    const raw = Buffer.from([0x50, 0x4b, 0x00, 0xff, 0xfe, 0x03]);
    fs.writeFileSync(path.join(root, 'bytes.bin'), raw); // 直写二进制（writeText 是 utf8 通道会解坏）
    const bytes = await backend.readBytes(target, undefined, 64 * 1024 * 1024);
    assert.ok(Buffer.isBuffer(bytes), 'readBytes 返回 Buffer/字节');
    assert.deepEqual([...bytes], [...raw], '字节逐个一致（utf8 通道会解坏二进制）');
    await assert.rejects(
        () => backend.readBytes(target, undefined, 3),
        (e) => e.code === 'FS_TOO_LARGE',
        '超过 maxBytes 必须 FS_TOO_LARGE 拒绝，不是截断',
    );
});

test('standalone: novel_import 的 .docx 通路在 MCP 通道可用（readBytes 补齐前的 TypeError 回归）', async (t) => {
    if (!hasSdk) return t.skip('缺 @deepseek-ai/dsh-tools SDK——MCP 通道本次未验证（skip 显形，不假绿）');
    const { buildZip } = await import('./helpers/zip.mjs');
    const xml = `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>`
        + '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一章 铁轨</w:t></w:r></w:p>'
        + '<w:p><w:r><w:t>列车停在荒原。信号灯灭了。</w:t></w:r></w:p>'
        + '</w:body></w:document>';
    fs.writeFileSync(path.join(root, '原稿.docx'), buildZip([{ name: 'word/document.xml', data: Buffer.from(xml) }]));
    const r = await standalone.call('novel_import', { action: 'preview', book: '轨行', file: '原稿.docx' });
    assert.ok(r.chapters >= 1, 'docx 经 MCP 通道能切出章节（readBytes 缺失时这里是 TypeError）');
    assert.match(r.previews[0].title, /铁轨|第一章/);
});

test('standalone: inputSchema 直通不再二次包裹（外部缺陷回归）', async (t) => {
    if (!hasSdk) return t.skip('缺 @deepseek-ai/dsh-tools SDK——MCP 通道本次未验证（skip 显形，不假绿）');
    const { toInputSchema } = await import('../lib/mcp-standalone.js');
    for (const t of standalone.tools) {
        const schema = toInputSchema(t.parameters);
        assert.equal(schema.type, 'object', t.name);
        assert.ok(schema.properties && typeof schema.properties === 'object', t.name);
        // 二次包裹的特征残骸：properties 里出现 type/properties/required 这三个「假参数」。
        assert.ok(!('type' in schema.properties), `${t.name}: inputSchema 被二次包裹（properties 出现 type）`);
        assert.ok(!('required' in schema.properties), `${t.name}: inputSchema 被二次包裹（properties 出现 required）`);
    }
    const outline = toInputSchema(standalone.tools.find((t) => t.name === 'novel_outline').parameters);
    assert.ok(outline.properties.book, 'novel_outline 未暴露 book 参数');
    assert.ok(outline.properties.action, 'novel_outline 未暴露 action 参数');
    assert.ok(outline.required.includes('book') && outline.required.includes('action'), 'novel_outline 必填项缺失');
});

test('standalone: lib/index.js 构造壳支持面 = z 调用全集（宿主外模块求值不崩的静态守卫）', (t) => {
    // 这条不受 hasSdk 门控：壳只在 @deepseek-ai/schemastery 缺席时生效（宿主内是死代码），
    // 任何测试环境都走不到——所以只能对源码做静态对账。v1.6.0 加 allowedHosts 用
    // z.array 漏补壳，npx 直跑 1.7.1 实崩 `z.array is not a function`，此测试防再犯。
    const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'lib', 'index.js'), 'utf8');
    // 剥注释再提取，防注释里的示例调用（z.xxx(）混进支持面。
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const used = [...code.matchAll(/\bz\.([a-zA-Z_]+)\(/g)].map((m) => m[1]);
    const usedSet = [...new Set(used)].sort();
    const shell = src.match(/z = \{([\s\S]*?)\};/);
    assert.ok(shell, '未找到 z 构造壳字面量');
    const provided = [...shell[1].matchAll(/([a-zA-Z_]+): \(\) => node\(\)/g)].map((m) => m[1]).sort();
    assert.deepEqual(
        usedSet,
        provided,
        `构造壳支持面漂移：源码用到 ${JSON.stringify(usedSet)}，壳只提供 ${JSON.stringify(provided)}——给 Config 新增字段用了新 API 时必须同步补壳`,
    );
    assert.ok(provided.length > 0, '壳为空');
});

test('standalone: toInputSchema 兼容旧「参数名 → spec」形状（宿主包缺席时垫片直通的形状）', async (t) => {
    if (!hasSdk) return t.skip('缺 @deepseek-ai/dsh-tools SDK——MCP 通道本次未验证（skip 显形，不假绿）');
    const { toInputSchema } = await import('../lib/mcp-standalone.js');
    const schema = toInputSchema({
        book: { type: 'string', description: '书目录名', required: true },
        chapter: { type: 'number', description: '章号', enum: undefined },
    });
    assert.deepEqual(schema, {
        type: 'object',
        properties: {
            book: { type: 'string', description: '书目录名' },
            chapter: { type: 'number', description: '章号' },
        },
        required: ['book'],
    });
});

test('stdio server: initialize → tools/list → tools/call 全链', async (t) => {
    if (!hasSdk) return t.skip('缺 @deepseek-ai/dsh-tools SDK——MCP 通道本次未验证（skip 显形，不假绿）');
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-mcp-ws-'));
    const child = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'mcp', 'server.mjs')], {
        env: { ...process.env, NOVEL_FORGE_ROOT: ws },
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
        assert.equal(listed.result.tools.length, 25);
        assert.ok(listed.result.tools.every((t) => t.inputSchema.type === 'object'));
        // inputSchema 必须暴露真实参数（二次包裹回归：全部工具的 properties 都曾是空壳）。
        const outlineTool = listed.result.tools.find((t) => t.name === 'novel_outline');
        assert.ok(outlineTool.inputSchema.properties.book, 'stdio tools/list: novel_outline 未暴露 book（inputSchema 被二次包裹？）');
        assert.ok(outlineTool.inputSchema.required.includes('book'), 'stdio tools/list: novel_outline 必填项缺失');

        const called = await rpc('tools/call', {
            name: 'novel_project',
            arguments: { action: 'init', book: '乙编', title: '乙编', genre: '仙侠', logline: 'mcp 通道' },
        });
        assert.equal(called.result.isError, undefined);
        const payload = JSON.parse(called.result.content[0].text);
        assert.equal(payload.action, 'init');
        assert.ok(fs.existsSync(path.join(ws, '乙编', 'novel.json')));
    } finally {
        child.kill();
        fs.rmSync(ws, { recursive: true, force: true });
    }
});
