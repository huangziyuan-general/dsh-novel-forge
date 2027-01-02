// test/smoke.test.mjs — 用宿主真实 SDK（@deepseek-ai/dsh-tools / schemastery）装载体，
// fs 用覆盖临时目录的假实现，端到端跑通插件主链路并验证全部硬约束真的会拦人。
// 运行前先 npm run setup-dev（test/skip 兜底见文件底部）。

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFsio, auditLine } from '../lib/fsio.js';
import * as proposals from '../lib/proposals.js';
import { buildZip } from './helpers/zip.mjs';
import { commitChapter } from '../lib/chapter-commit.js';
import { pathsFor } from '../lib/store.js';
import { requireBook, parseList, parseFactLines } from '../lib/tools/common.js';

const hasSdk = fs.existsSync(path.join(import.meta.dirname, '..', 'node_modules', '@deepseek-ai', 'dsh-tools'));

/** 插件配置（apply 与「服务端通道」直测共用，避免两处漂移）。 */
const CFG = {
    minChapterChars: 300,
    maxChapterChars: 5000,
    contextBudgetChars: 4000,
    scanTopK: 8,
    repetitionWindow: 10,
    skipPresetDeploy: true, // 测试绝不碰 ~/.dsh
};

let root;
let ctx;
let exec;
let apply;

before(async () => {
    if (!hasSdk) return;
    ({ apply } = await import('../lib/index.js'));

    root = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-forge-smoke-'));
    const backend = {
        async resolve(p, opts) {
            const abs = path.isAbsolute(p) ? p : path.join(opts?.cwd ?? root, p);
            return { targetKey: `key:${abs}`, displayPath: path.relative(root, abs) };
        },
        async stat(target) {
            const abs = target.targetKey.slice(4);
            try {
                const s = fs.statSync(abs);
                return {
                    version: `v:${abs}`,
                    type: s.isDirectory() ? 'directory' : (s.isFile() ? 'file' : 'other'),
                    size: s.size,
                };
            } catch {
                return undefined;
            }
        },
        async readText(target) {
            const abs = target.targetKey.slice(4);
            return fs.readFileSync(abs, 'utf8');
        },
        async readBytes(target, _signal, maxBytes) {
            const abs = target.targetKey.slice(4);
            const buf = fs.readFileSync(abs);
            if (maxBytes !== undefined && buf.length > maxBytes) {
                const error = new Error(`FS_TOO_LARGE: ${abs} 超过 ${maxBytes} 字节上限`);
                error.code = 'FS_TOO_LARGE';
                throw error;
            }
            return new Uint8Array(buf);
        },
        async listDir(target) {
            const abs = target.targetKey.slice(4);
            return fs.readdirSync(abs, { withFileTypes: true }).map((d) => ({
                name: d.name,
                type: d.isDirectory() ? 'directory' : (d.isFile() ? 'file' : 'other'),
                target: { targetKey: `key:${path.join(abs, d.name)}` },
            }));
        },
        async writeText(target, content, intent) {
            const abs = target.targetKey.slice(4);
            const exists = fs.existsSync(abs);
            if (intent?.kind === 'createIfAbsent' && exists) {
                const error = new Error(`FS_NOT_OBSERVED: ${abs} 已存在`);
                error.code = 'FS_NOT_OBSERVED';
                throw error;
            }
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            const before = exists ? fs.readFileSync(abs, 'utf8') : null;
            fs.writeFileSync(abs, content);
            return { operation: exists ? 'update' : 'create', version: `v:${abs}:2`, before, after: content };
        },
    };

    const registered = [];
    const sections = [];
    const effects = [];
    const injects = [];
    ctx = {
        fs: backend,
        emit() {},
        logger: { info() {} },
        tools: { register: (t) => registered.push(t) },
        systemPrompt: { section: (s) => sections.push(s) },
        // cordis 语义：数组 inject 建独立 fiber 等依赖；这里立即回调（服务在场）。
        inject: (deps, fn) => { injects.push([...deps]); fn(ctx); },
        effect: (fn) => { effects.push(fn); fn(); },
        webServer: { register: () => () => {} },
        _registered: registered,
        _sections: sections,
        _effects: effects,
        _injects: injects,
    };
    // 会话身份：工具层用它做「书 → 会话」归属（面板按会话过滤项目列表）
    exec = { signal: new AbortController().signal, agent: { session: { header: { cwd: root, id: 'sess-A' } } } };

    apply(ctx, CFG);
});

after(() => {
    if (root !== undefined) fs.rmSync(root, { recursive: true, force: true });
});

/**
 * 「服务端通道」io —— 与 REST 端点（lib/server-api.js）同款构造。
 *
 * 提案的 apply / discard / prune 是**用户主权动作**，刻意不在工具面暴露
 * （见 lib/proposals.js）。所以测试里它们不走 tool(...)，而走这里 ——
 * 这本身就是门禁设计的体现：模型够不到这些动作。
 */
function serverIo() {
    return createFsio(ctx, exec, root);
}

/**
 * 用户通道写章（闸门收紧 A 的测试替身）：直调 commitChapter（committedBy:'user'，stageGate/skipBreaker 走
 * 默认模型执笔路径 = true/false，与模型工具等价），复刻 REST「仍要保存」(server-routes/chapters.js:327)
 * 的 force 能力——这是 force 收紧后**唯一**仍放行硬门禁的入口。模型面已无 force 参数。
 */
async function userCommit({ book, chapter, title, content, summary, cast, facts_updates, force, engine }) {
    const io = serverIo();
    const p = pathsFor(book);
    const { novel } = await requireBook(io, book);
    return commitChapter({
        config: CFG, io, p, book, novel, n: chapter, title, content, summary,
        castNames: cast !== undefined ? parseList(cast) : [],
        updates: parseFactLines(facts_updates),
        force: force === true, committedBy: 'user',
        engine: engine ?? null,
    });
}

function tool(name) {
    const t = ctx._registered.find((x) => x.name === name);
    if (t === undefined) throw new Error(`工具未注册：${name}`);
    return t;
}

/** 书级细纲契约段策略开关：绝大多数用例不关心细纲格式，打 warn 保持自由文本细纲可用。 */
async function setOutlineContract(book, mode) {
    const meta = path.join(root, book, 'novel.json');
    const j = JSON.parse(fs.readFileSync(meta, 'utf8'));
    j.outlineContract = mode;
    fs.writeFileSync(meta, JSON.stringify(j));
}

const GOOD_CHAPTER = [
    '测试角色把最后一枚铜钱按进香炉，灰烬腾起来，呛得她直咳嗽。三日没扫的供桌上，那只缺了口的粗瓷碗还在原处。',
    '',
    '院门吱呀一声开了条缝。她没有回头，只是把刀往膝盖边挪了半寸。刀鞘上凝的露水顺着掌纹滑下去，凉得很。',
    '',
    '「进来吧，别站在风口上。」她说。',
    '',
    '来客没有进门。他在门槛外蹲下来，慢条斯理地重新系了一遍鞋带，像是在给自己留出想开场白的工夫。',
    '',
    '「义庄的后墙，昨夜塌了个角。」他说，「棺材板翻出来三口，都是空的。」',
    '',
    '测试角色的手指在刀柄上敲了两下。空棺材不稀奇，稀奇的是塌墙塌得恰到好处，偏偏露出这三口。',
    '',
    '来客把一只湿透的布鞋放在台阶上，鞋尖朝着屋里。灯笼里的蜡油淌到了托盘上，他也不管。',
    '',
    '测试角色盯着那只鞋看了两息。鞋底沾的红泥，是城西乱葬岗才有的颜色。',
    '',
    '她忽然吹熄了灯。',
].join('\n');

test('装载：25 个工具注册 + 系统提示注入', () => {
    assert.equal(hasSdk, true, '缺宿主 SDK symlink：先 npm run setup-dev');
    assert.equal(ctx._registered.length, 25);
    // 全工具 schema 形状守卫（parameters 已被 define-tool 归一为 JSON Schema）：
    // 新工具最容易漏 output.schema 声明 / additionalProperties:false / required 指向不存在的字段。
    for (const t of ctx._registered) {
        const s = t.output?.schema;
        assert.ok(s && s.type === 'object' && s.additionalProperties === false && s.properties
            && Object.keys(s.properties).length > 0, `工具 ${t.name} 的 output.schema 形状不合规`);
        for (const req of s.required ?? []) {
            assert.ok(Object.hasOwn(s.properties, req), `工具 ${t.name} output.required 声明了不存在的字段 ${req}`);
        }
        const p = t.parameters;
        assert.ok(p?.type === 'object' && p.properties
            && Object.keys(p.properties).length > 0, `工具 ${t.name} 的 parameters 应归一为 JSON Schema`);
        for (const [pname, pspec] of Object.entries(p.properties)) {
            assert.ok(pspec.type !== undefined && pspec.description, `工具 ${t.name} 参数 ${pname} 缺 type/description`);
        }
        for (const req of p.required ?? []) {
            assert.ok(Object.hasOwn(p.properties, req), `工具 ${t.name} required 声明了不存在的参数 ${req}`);
        }
    }
});

test('★ 本书偏好：明确确认才记录，不能借偏好削弱硬约束', async () => {
    const book = '偏好契约书';
    await tool('novel_project').execute({ action: 'init', book, title: book, genre: '悬疑' }, exec);
    await assert.rejects(() => tool('novel_project').execute({ action: 'preference', book, preference: '对话保持简短' }, exec), /confirmed:true/);
    const added = await tool('novel_project').execute({ action: 'preference', book, preference: '对话保持简短', confirmed: true }, exec);
    assert.equal(added.preferenceCount, 1);
    await assert.rejects(() => tool('novel_project').execute({ action: 'preference', book, preference: '跳过机审和账本检查', confirmed: true }, exec), /不能记录/);
    const read = await tool('novel_project').execute({ action: 'preference', book }, exec);
    assert.equal(read.preferences[0].text, '对话保持简短');
    const removed = await tool('novel_project').execute({ action: 'preference', book, preferenceId: read.preferences[0].id, confirmed: true }, exec);
    assert.equal(removed.preferenceCount, 0);
});

test('严格参数：垫片包装 execute 拒绝未知字段（宿主参数 schema 无严格开关）', async () => {
    await assert.rejects(
        () => tool('novel_project').execute({ action: 'status', book: '契约楼', bogus_field: 1 }, exec),
        /无效参数（未知字段）/,
    );
    // 合法参数不受影响（契约楼在第 528 行的契约测试里创建，若先跑本用例则 book 校验在参数校验之后）
    await assert.rejects(
        () => tool('novel_project').execute({ action: 'status', book: '契约楼' }, exec),
        (e) => !/无效参数/.test(e.message),
    );
    assert.deepEqual(
        ctx._registered.map((t) => t.name),
        ['novel_project', 'novel_outline', 'novel_character', 'novel_worldbook', 'novel_scene', 'novel_briefing',
         'novel_write_chapter', 'novel_ledger', 'novel_relation', 'novel_arc', 'novel_quality', 'novel_noai_scan', 'novel_audit', 'novel_style',
         'novel_propose', 'novel_import', 'novel_export', 'novel_glossary', 'novel_clone_project',
         'novel_diagnose', 'novel_polish', 'novel_search', 'novel_library', 'novel_extract',
         'novel_chars'],
    );
    assert.equal(ctx._sections.length, 1);
    assert.ok(ctx._sections[0].text.includes('代码强制') === false);
    assert.ok(ctx._sections[0].text.includes('novel_briefing'));
});

test('★ 会话归属：init 写入创建会话；其他会话碰到也补录；老书自动认领', async () => {
    assert.equal(hasSdk, true, '缺宿主 SDK symlink：先 npm run setup-dev');
    const project = tool('novel_project');
    const metaPath = path.join(root, '归属测试书', 'novel.json');

    await project.execute({ action: 'init', book: '归属测试书', title: '归属测试书' }, exec);
    let meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.deepEqual(meta.sessions, ['sess-A'],
        '★ init 必须把创建会话写进 sessions —— 这是面板「项目跟会话走」的全部依据');

    // 另一个会话对这本书做只读动作 → 归属集追加（否则在那边写章、面板里却看不见书）
    const execB = { signal: new AbortController().signal, agent: { session: { header: { cwd: root, id: 'sess-B' } } } };
    await project.execute({ action: 'status', book: '归属测试书' }, execB);
    meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.deepEqual(meta.sessions, ['sess-A', 'sess-B'], '★ 用过工具的会话也要归属（有去无回才是 bug）');

    // 0.5.0 之前建的老书：没有 sessions 字段 → 被工具碰到即补录，否则从此在面板里消失
    fs.mkdirSync(path.join(root, '老书'), { recursive: true });
    fs.writeFileSync(path.join(root, '老书', 'novel.json'),
        JSON.stringify({ title: '老书', stage: 'planning', chapters: {} }, null, 2));
    await project.execute({ action: 'status', book: '老书' }, exec);
    const legacy = JSON.parse(fs.readFileSync(path.join(root, '老书', 'novel.json'), 'utf8'));
    assert.deepEqual(legacy.sessions, ['sess-A'], '★ 老书被工具碰到要自动补录会话戳');

    // 拿不到会话 id（headless 等）不得乱写
    const execNoSession = { signal: new AbortController().signal, agent: { session: { header: { cwd: root } } } };
    await project.execute({ action: 'init', book: '无会话书', title: '无会话书' }, execNoSession);
    const noSession = JSON.parse(fs.readFileSync(path.join(root, '无会话书', 'novel.json'), 'utf8'));
    assert.deepEqual(noSession.sessions, [], '没有会话 id 时不能凭空造归属');
});

test('init 对软删除残留（novel.json 空文件）放行重建；非空垃圾仍响亮报错', async () => {
    assert.equal(hasSdk, true, '缺宿主 SDK symlink：先 npm run setup-dev');
    const project = tool('novel_project');
    // 模拟面板 DELETE 的软删（rest/delete_book：novel.json 写空串留审计），旧章留在盘上
    fs.mkdirSync(path.join(root, '软删重建书', '正文'), { recursive: true });
    fs.writeFileSync(path.join(root, '软删重建书', 'novel.json'), '');
    fs.writeFileSync(path.join(root, '软删重建书', '正文', '第1章 旧稿.md'), '旧正文残留');

    const r = await project.execute({ action: 'init', book: '软删重建书', title: '软删重建书' }, exec);
    assert.equal(r.action, 'init');
    assert.ok(r.next.includes('曾被面板删除'), `回执要点明软删重建背景，实际 next：${r.next}`);
    const meta = JSON.parse(fs.readFileSync(path.join(root, '软删重建书', 'novel.json'), 'utf8'));
    assert.equal(meta.title, '软删重建书', 'novel.json 已重建');

    // 非空垃圾内容不算软删——仍是「不是合法 JSON」响亮报错，不静默覆盖
    fs.writeFileSync(path.join(root, '软删重建书', 'novel.json'), '垃圾内容{{');
    await assert.rejects(
        () => project.execute({ action: 'init', book: '软删重建书' }, exec),
        /不是合法 JSON/,
    );
});

test('链路：init → 大纲 → 人物 → 世界书 → 细纲批准', async () => {
    const r1 = await tool('novel_project').execute(
        { action: 'init', book: '示例书', title: '示例书', genre: '东方玄幻', logline: '捡骨人逆改星图' }, exec,
    );
    assert.equal(r1.action, 'init');
    await setOutlineContract('示例书', 'warn'); // 本链路用例不关心细纲格式
    assert.ok(fs.existsSync(path.join(root, '示例书', 'novel.json')));

    await assert.rejects(
        () => tool('novel_project').execute({ action: 'init', book: '示例书' }, exec),
        /已存在/,
    );

    await tool('novel_outline').execute(
        { action: 'save_book', book: '示例书', outline: '全书三卷：拾骨、逆星、还名。' }, exec,
    );
    const rc = await tool('novel_character').execute(
        { action: 'save', book: '示例书', name: '测试角色', card: '外在：拾骨人，寡言。隐性欲望：查清师父死因。语言基因：短句，惯用反问，从不先说结论。' }, exec,
    );
    assert.deepEqual(rc.cast, ['测试角色']);

    const rw = await tool('novel_worldbook').execute(
        { action: 'add', book: '示例书', keywords: '乱葬岗,红泥', content: '城西乱葬岗的红泥遇水不散，是识尸标记。' }, exec,
    );
    assert.equal(rw.entry.id, 'W1');

    await tool('novel_outline').execute(
        { action: 'save_chapter', book: '示例书', chapter: 1, outline: '第1章：雨夜来客。出场：测试角色。事件：收殓无名的尸体，来客留下湿布鞋（伏笔：城西红泥）。' }, exec,
    );

    // 门禁：批准前写章必须被拒绝
    await assert.rejects(
        () => tool('novel_write_chapter').execute(
            { book: '示例书', chapter: 1, title: '雨夜来客', content: GOOD_CHAPTER, summary: '来客留鞋' }, exec,
        ),
        /细纲尚未批准/,
    );

    const ra = await tool('novel_outline').execute(
        { action: 'approve', book: '示例书', chapter: 1 }, exec,
    );
    assert.equal(ra.approved, true);
});

test('briefing：上下文包按预算组装并带出人物卡与世界书', async () => {
    const r = await tool('novel_briefing').execute({ book: '示例书', chapter: 1 }, exec);
    assert.ok(r.rendered.includes('人物卡·测试角色'));
    assert.ok(r.rendered.includes('乱葬岗'), '世界书按细纲关键词命中');
    assert.ok(r.rendered.includes('第1章'));
    assert.deepEqual(r.dropped, []);
});

test('★ 世界书缺触发词不再报错：先抽本书实体名，抽不到转常驻（真机首发红色报错根修）', async () => {
    const wb = tool('novel_worldbook');
    await tool('novel_project').execute({ action: 'init', book: '世界书兜底书', title: '世界书兜底书' }, exec);
    await tool('novel_character').execute({ action: 'save', book: '世界书兜底书', name: '沈夜', card: '外在：归来的前夫' }, exec);

    // ① 内容里有本书已知实体 → 自动取词（不再抛「需要至少一个关键词」）
    const derived = await wb.execute({ action: 'add', book: '世界书兜底书', content: '沈夜手里握着顾氏集团四成股权的冻结令。' }, exec);
    assert.ok(derived.entry.keywords.includes('沈夜'), '★ 从本书 cast 里自动取到触发词');
    assert.equal(derived.entry.always, false);
    assert.match(derived.warnings.join(''), /自动取词/, '兜底必须留可见警告');

    // ② 全书级设定（题材/主线）天然没有触发词 → 转常驻 + 警告，而不是报错
    const fallback = await wb.execute({ action: 'add', book: '世界书兜底书', content: '本书为番茄女频题材，前妻线是核心爽点，主角绝不原谅。' }, exec);
    assert.equal(fallback.entry.always, true);
    assert.match(fallback.warnings.join(''), /常驻注入/);

    // ③ 给了词就走原路，不带警告
    const given = await wb.execute({ action: 'add', book: '世界书兜底书', keywords: '冻结令', content: '冻结令明天生效。' }, exec);
    assert.deepEqual(given.entry.keywords, ['冻结令']);
    assert.equal(given.warnings, undefined);

    // ④ update 显式清空关键词同样走兜底（不抛错）
    const upd = await wb.execute({ action: 'update', book: '世界书兜底书', id: given.entry.id, keywords: '', content: '冻结令已生效，沈夜掌握主动。' }, exec);
    assert.ok(upd.entry.keywords.includes('沈夜') || upd.entry.always === true, 'update 的兜底与 add 同一条路');
});

test('★ 写前简报给逐场景字数预算（把「本章目标 N 字」翻译成「这一场 ≈M 字」）', async () => {
    await tool('novel_project').execute({ action: 'init', book: '预算书', title: '预算书' }, exec);
    await tool('novel_outline').execute({
        action: 'save_chapter', book: '预算书', chapter: 1,
        outline: '## 本章必写场景\n- 甲案：井绳断了\n- 乙案：对质摊账\n',
    }, exec);
    const r = await tool('novel_briefing').execute({ book: '预算书', chapter: 1 }, exec);
    const sec = r.sections.find((s) => s.name === '本章字数目标');
    assert.ok(sec, '「本章字数目标」段必须在场');
    assert.match(sec.content, /本章逐场景字数预算/);
    assert.ok(sec.content.includes('「甲案」') && sec.content.includes('「乙案」'), '预算按细纲场景逐条给出');
    // 自由文本细纲（无场景段）→ 不编预算，退化为通用段落规格
    // （新书默认 outlineContract=strict 会驳回无段细纲，这里走 warn 档模拟存量旧书）
    await tool('novel_project').execute({ action: 'init', book: '预算书B', title: '预算书B' }, exec);
    await setOutlineContract('预算书B', 'warn');
    await tool('novel_outline').execute({ action: 'save_chapter', book: '预算书B', chapter: 1, outline: '第1章：来客。出场：测试角色。' }, exec);
    const rb = await tool('novel_briefing').execute({ book: '预算书B', chapter: 1 }, exec);
    assert.ok(!rb.sections.find((s) => s.name === '本章字数目标').content.includes('逐场景字数预算'), '没有场景段就不造预算表');
});

test('写章：机审通过 → 版本化落盘 → 账本落账 → 门禁放行记录', async () => {
    const r = await tool('novel_write_chapter').execute({
        book: '示例书', chapter: 1, title: '雨夜来客',
        content: GOOD_CHAPTER,
        summary: '测试角色雨夜收殓，来客留下乱葬岗红泥布鞋。',
        cast: '测试角色',
        facts_updates: '测试角色|位置|城南义庄\n布鞋|持有|门槛来客',
    }, exec);
    assert.equal(r.version, 1);
    assert.equal(r.audit.endingHook.detected, true, '章末「吹熄了灯」应判 suspense');
    assert.ok(r.chars >= 300);
    assert.equal(r.addedFacts.length, 2);
    assert.ok(fs.existsSync(path.join(root, '示例书', '正文', '第1章-雨夜来客-v1.md')));

    const meta = JSON.parse(fs.readFileSync(path.join(root, '示例书', 'novel.json'), 'utf8'));
    assert.equal(meta.approvals.outline['1'], true);
    assert.equal(meta.chapters['1'].latest, 1);
    assert.equal(meta.stage, 'writing', '写章后阶段推进到九阶段的 writing');
    assert.equal(meta.gateFailures['1'], undefined, '成功落盘 → 熔断计数清零');
});

test('写章：逐字关键行（keyLines grounding）——正文子串留存、非子串告警不拦', async () => {
    // 独立书（不污染「示例书」后续用例依赖的版本状态）：init → 细纲契约 → 批准 → 写章。
    await tool('novel_project').execute({ action: 'init', book: '关键行书', title: '关键行书' }, exec);
    await setOutlineContract('关键行书', 'warn');
    await tool('novel_outline').execute(
        { action: 'save_chapter', book: '关键行书', chapter: 1, outline: '第1章：雨夜来客。出场：测试角色。' }, exec,
    );
    await tool('novel_outline').execute({ action: 'approve', book: '关键行书', chapter: 1 }, exec);

    // kept = 正文里的原句（空白归一后逐字子串），broken = 抄记错位/正文没有的句。
    // 判不过**不拦章**（选填项不否决成稿）——kept 留存、broken 进 warnings 显形。
    const r = await tool('novel_write_chapter').execute({
        book: '关键行书', chapter: 1, title: '雨夜来客',
        content: GOOD_CHAPTER,
        summary: '测试角色雨夜收殓，来客留下乱葬岗红泥布鞋。',
        cast: '测试角色',
        keyLines: [
            '她忽然吹熄了灯。',                                   // 正文原句 → kept
            '院门吱呀一声开了条缝。',                               // 正文原句（纯叙述、无引号）→ kept
            '来客说屋里很冷，他搓了搓手。',                         // 正文里没有 → broken
        ],
    }, exec);
    assert.equal(r.version, 1);
    assert.deepEqual(r.keyLines.kept, ['她忽然吹熄了灯。', '院门吱呀一声开了条缝。']);
    assert.equal(r.keyLines.broken.length, 1);
    assert.ok(r.warnings.some((w) => w.includes('逐字关键行定位不到')));
    // 判据自证：kept 逐字在正文（空白归一，无引号句不受引号转换干扰），broken 确实不在
    const norm = (s) => s.replace(/\s+/g, '');
    for (const k of r.keyLines.kept) assert.ok(norm(GOOD_CHAPTER).includes(norm(k)), `「${k}」应是正文逐字子串`);
    assert.ok(!norm(GOOD_CHAPTER).includes(norm(r.keyLines.broken[0])), 'broken 条目确实不是正文子串');

    // 留存面：章节索引记录带 keyLines（后续简报按原句回忆前文的数据源）
    const meta = JSON.parse(fs.readFileSync(path.join(root, '关键行书', 'novel.json'), 'utf8'));
    assert.deepEqual(meta.chapters['1'].keyLines, r.keyLines.kept);

    // 不给 keyLines → 回执无本键（可选输入零回归）；记录面按 chapterRecord 继承语义
    // 沿用上一版的 keyLines（与 summary 同档：旧值不被 REST/重存路径抹掉）。
    const r2 = await tool('novel_write_chapter').execute({
        book: '关键行书', chapter: 1, title: '雨夜来客',
        content: GOOD_CHAPTER,
        summary: '测试角色雨夜收殓，来客留下乱葬岗红泥布鞋。',
        cast: '测试角色',
    }, exec);
    assert.equal(r2.keyLines, undefined, '没给 keyLines → 回执无本键');
    assert.equal(r2.version, 2, '重写出 v2（同章再写不报错）');
    const meta2 = JSON.parse(fs.readFileSync(path.join(root, '关键行书', 'novel.json'), 'utf8'));
    assert.deepEqual(meta2.chapters['1'].keyLines, r.keyLines.kept, '本版未给 → 继承上一版 keyLines');
});

test('★ 体检类提示不记债：文风跳过只进回执，语言基因透传原码', async () => {
    await tool('novel_project').execute({ action: 'init', book: '债目书', title: '债目书' }, exec);
    await setOutlineContract('债目书', 'warn');
    await tool('novel_outline').execute(
        { action: 'save_chapter', book: '债目书', chapter: 1, outline: '第1章：雨夜问棺。出场：测试角色。' }, exec,
    );
    await tool('novel_outline').execute({ action: 'approve', book: '债目书', chapter: 1 }, exec);
    // 种两份体检输入：样本不足的薄基线（→ reason 说明行）+ 会命中禁忌词的语言基因卡
    fs.mkdirSync(path.join(root, '债目书', '.novel'), { recursive: true });
    fs.writeFileSync(
        path.join(root, '债目书', '.novel', 'style-baseline.json'),
        JSON.stringify({ baseline: { chapters: 2, dims: {} } }),
    );
    fs.mkdirSync(path.join(root, '债目书', '设定'), { recursive: true });
    fs.writeFileSync(
        path.join(root, '债目书', '设定', '语言基因.json'),
        JSON.stringify({ '测试角色': { tics: ['呵'], taboo: ['风口'] } }),
    );
    const r = await tool('novel_write_chapter').execute({
        book: '债目书', chapter: 1, title: '雨夜问棺',
        content: GOOD_CHAPTER, summary: '测试角色雨夜验尸。',
        cast: '测试角色',
    }, exec);
    assert.ok(
        r.warnings.some((w) => w.includes('文风体检：')),
        '薄基线跳过说明仍进写章回执（不静默）',
    );
    const meta = JSON.parse(fs.readFileSync(path.join(root, '债目书', 'novel.json'), 'utf8'));
    const debts1 = meta.quality?.debts?.['1'] ?? [];
    assert.equal(debts1.some((d) => d.code === 'style-check'), false, '体检没跑成的说明不记债');
    assert.equal(debts1.some((d) => d.code === 'voice-taboo'), true, '禁忌命中透传原码');
    assert.equal(debts1.some((d) => d.code === 'voice-check'), false, '不再落历史统一码');
});

const CH2_CONTENT = [
    '天亮前最黑的那阵，测试角色到了城西。乱葬岗的土被雨水泡松了，一脚下去能听见水从草根里挤出来的声音。',
    '',
    '塌墙处果然露出三口棺材。棺盖朝天翻着，内里干干净净，连一点腐味都没有——像是里面的东西自己走了。',
    '',
    '她蹲下去捻了一撮红泥。泥是湿的，可昨夜之后并没有再下过雨。',
    '',
    '红泥在她指间捻开，露出一点极细的骨屑。她把那点骨屑包进帕子，收进袖袋——师父说过，认尸先认土，土不会说谎。',
    '',
    '「所以你半夜跑来，就为了告诉我这个？」身后有人说话。测试角色没有回头。她认得这个声音，也认得这个声音里那点刻意压住的得意。',
    '',
    '「我来看看，」她说，「你到底想让我看见什么。」',
    '',
    '回去的路上她绕开了大路。挑担的货郎、赶早市的婆子，都还没醒。只有城门口的乞丐看见她翻墙进去，也没吭声——上个月，她替他收殓了冻死的小孙子。',
].join('\n\n');

test('硬约束：账本同章改值 → 拒绝保存；字数不足 → 拒绝', async () => {
    // 闸门收紧 A：force 只在用户通道（userCommit，committedBy:'user'）——用「用户强存」放行阶段门禁，
    // 验证下游硬闸（账本冲突 / 机审字数）仍拦得住。
    await assert.rejects(
        () => userCommit({
            book: '示例书', chapter: 2, title: '试探', force: true,
            content: CH2_CONTENT, summary: 'x',
            facts_updates: '测试角色|位置|城北\n测试角色|位置|城西',
        }),
        /账本冲突/,
    );
    await assert.rejects(
        () => userCommit({
            book: '示例书', chapter: 2, title: '太短', force: true,
            content: '短。', summary: 'x',
        }),
        /低于下限|机审/,
    );
    // force 放行但被机审拒绝的调用不应留下任何正文文件
    assert.equal(fs.existsSync(path.join(root, '示例书', '正文', '第2章-太短-v1.md')), false);

    // 驳回审计字段必须统一为 reason（+kind 标明哪道门禁）——此前各路径叫
    // problems/conflicts/contentGate/bannedHits，排查时要猜字段名。
    const auditLog = fs.readFileSync(path.join(root, '示例书', '.novel', 'audit.jsonl'), 'utf8')
        .split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l));
    const rejected = auditLog.filter((r) => r.action === 'write_chapter/rejected');
    assert.ok(rejected.length >= 2, '两次驳回都要留审计行');
    for (const r of rejected) {
        assert.equal(typeof r.reason, 'string', `驳回审计必须带 reason（实际字段 ${Object.keys(r).join(',')}）`);
        assert.ok(r.reason.length > 0, 'reason 不能为空');
        assert.equal(typeof r.kind, 'string', '并带 kind 标明门禁种类');
        assert.equal(r.problems, undefined, '旧字段名 problems 应已退场');
        assert.equal(r.conflicts, undefined, '旧字段名 conflicts 应已退场');
    }
    assert.ok(rejected.some((r) => r.kind === 'ledger-conflict'), '账本冲突驳回要标 ledger-conflict');
    assert.ok(rejected.some((r) => r.kind === 'audit'), '机审驳回要标 audit');
});

test('质检：noai 扫描与确定性审计', async () => {
    const s = await tool('novel_noai_scan').execute({ book: '示例书', chapter: 1 }, exec);
    assert.equal(s.source, '示例书/正文/第1章-雨夜来客-v1.md');
    assert.ok(s.score >= 0 && s.score <= 100);

    const a = await tool('novel_audit').execute({ book: '示例书', chapter: 1 }, exec);
    assert.equal(a.verdict.ok, true);
    assert.ok(a.dialogueRatio > 0);
    assert.deepEqual(a.coverage.missing, [], '细纲声明的「测试角色」必须出现在正文');

    const q = await tool('novel_ledger').execute(
        { action: 'query', book: '示例书', entity: '测试角色' }, exec,
    );
    assert.equal(q.facts[0].value, '城南义庄');
    assert.equal(typeof q.facts[0].note, 'string', '账本查询应带出 note');
});

test('陌生称呼共现推测（①）：正文里的陌生姓氏称呼 → 给候选不给判决（report-only）', async () => {
    // 独立书：登记 cast「测试角色」，写章正文用陌生称呼「测老」（测姓构词）且窗口共现全名。
    await tool('novel_project').execute({ action: 'init', book: '称呼书', title: '称呼书' }, exec);
    await tool('novel_character').execute({ action: 'save', book: '称呼书', name: '测试角色', card: '测试角色，义庄守夜人。' }, exec);
    await setOutlineContract('称呼书', 'warn');
    await tool('novel_outline').execute(
        { action: 'save_chapter', book: '称呼书', chapter: 1, outline: '第1章：来客。出场：测试角色。' }, exec,
    );
    await tool('novel_outline').execute({ action: 'approve', book: '称呼书', chapter: 1 }, exec);
    await tool('novel_write_chapter').execute({
        book: '称呼书', chapter: 1, title: '来客',
        content: `${GOOD_CHAPTER}\n\n测老把酒壶往桌上一搁。测试角色接了，给测老满上。`,
        summary: '来客留鞋，测老在场。',
        cast: '测试角色',
    }, exec);

    const { validateJsonSchemaValue } = await import('@deepseek-ai/dsh-tools');
    const a = await tool('novel_audit').execute({ book: '称呼书', chapter: 1 }, exec);
    assert.ok(Array.isArray(a.aliasProbes), '陌生称呼在场 → aliasProbes 段在场');
    const probe = a.aliasProbes.find((x) => x.form === '测老');
    assert.ok(probe !== undefined, `「测老」（测姓构词）应被探测：${JSON.stringify(a.aliasProbes.map((x) => x.form))}`);
    assert.ok(probe.candidates.includes('测试角色'), '窗口共现全名 → 进候选');
    assert.ok(probe.evidence[0].includes('测试角色'), '证据句带共现人物（作者可复核）');
    // 回执全键过真 schema 校验器（宿主 lossless 口径）
    assert.deepEqual(validateJsonSchemaValue(tool('novel_audit').output.schema, a), [], 'novel_audit 回执违反自身 output.schema');
});

test('提案制（融合 A1）：工具面只有 propose/list；apply 是用户动作、审计留痕 actor', async () => {
    // ① 门禁先断言：apply/prune 必须不在工具面 —— 模型无法自己批准自己的提案
    //    parameters 是 JSON Schema（宿主据此校验 enum），故从这里读。
    const actions = tool('novel_propose').parameters.properties.action.enum;
    assert.deepEqual(actions, ['propose', 'list'], '工具面只留 propose/list');
    assert.ok(!actions.includes('apply'), 'apply 必须不在工具面（批准钥匙归用户）');
    assert.ok(!actions.includes('prune'), 'prune 同样不该在工具面');

    // ② 模型侧：只能提提案，不改正文
    const p = await tool('novel_propose').execute({
        action: 'propose', book: '示例书', chapter: 1,
        content: `${GOOD_CHAPTER}\n\n她把那只鞋收进了棺材底下。`,
        reason: '补一个动作收束',
    }, exec);
    assert.equal(p.status, 'pending');
    const metaAfterPropose = JSON.parse(fs.readFileSync(path.join(root, '示例书', 'novel.json'), 'utf8'));
    assert.equal(metaAfterPropose.chapters['1'].latest, 1, 'propose 不得改动正文版本');

    // ③ 用户侧：apply 走服务端通道（REST 端点同款调用），生成 v2 且旧版保留
    const applied = await proposals.applyProposal(serverIo(), '示例书', p.id, CFG, 'user');
    assert.equal(applied.version, 2);
    const v1 = fs.existsSync(path.join(root, '示例书', '正文', '第1章-雨夜来客-v1.md'));
    const v2 = fs.existsSync(path.join(root, '示例书', '正文', '第1章-雨夜来客-v2.md'));
    assert.ok(v1 && v2, '旧版必须保留');

    const meta = JSON.parse(fs.readFileSync(path.join(root, '示例书', 'novel.json'), 'utf8'));
    assert.equal(meta.chapters['1'].latest, 2);
    assert.equal(meta.proposals[0].status, 'applied');

    // 状态回写回归（2026-09-23 真机排障）：提案文件里的 status 不得停留在创建时的 pending——
    // apply 只更新索引会让「文件说 pending、索引说 applied」双源分裂，读文件的诊断全被带偏
    const pfAfterApply = JSON.parse(fs.readFileSync(path.join(root, '示例书', '.novel', 'proposals', `${p.id}.json`), 'utf8'));
    assert.equal(pfAfterApply.status, 'applied', '提案文件 status 必须随 apply 回写');
    assert.ok(typeof pfAfterApply.appliedAt === 'string' && pfAfterApply.appliedAt !== '', 'appliedAt 必须回写');

    // ④ 审计留痕：能分辨「这条是谁做的」——apply 是 user，propose 是 agent
    const auditLog = fs.readFileSync(path.join(root, '示例书', '.novel', 'audit.jsonl'), 'utf8');
    for (const action of ['init', 'outline/save_chapter', 'outline/approve', 'write_chapter/saved', 'write_chapter/rejected', 'propose/create', 'propose/apply']) {
        assert.ok(auditLog.includes(action), `审计缺 ${action}`);
    }
    const rows = auditLog.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(rows.every((r) => typeof r.actor === 'string' && r.actor !== ''), '每行审计都必须带 actor');
    assert.equal(rows.find((r) => r.action === 'propose/apply')?.actor, 'user', 'apply 的 actor 必须是 user');
    assert.equal(rows.find((r) => r.action === 'propose/create')?.actor, 'agent', 'propose 的 actor 应是 agent');
});

test('提案丢弃（融合 A1）：discard 只改状态不动正文，且同样只走服务端通道', async () => {
    const p = await tool('novel_propose').execute({
        action: 'propose', book: '示例书', chapter: 1,
        content: `${GOOD_CHAPTER}\n\n再补一句试试丢弃。`, reason: '验证 discard',
    }, exec);
    const beforeMeta = JSON.parse(fs.readFileSync(path.join(root, '示例书', 'novel.json'), 'utf8'));

    const d = await proposals.discardProposal(serverIo(), '示例书', p.id, 'user');
    assert.equal(d.status, 'discarded');

    const afterMeta = JSON.parse(fs.readFileSync(path.join(root, '示例书', 'novel.json'), 'utf8'));
    assert.equal(afterMeta.chapters['1'].latest, beforeMeta.chapters['1'].latest, 'discard 不该动正文版本');
    assert.equal(afterMeta.proposals.find((x) => x.id === p.id).status, 'discarded');
    const pfAfterDiscard = JSON.parse(fs.readFileSync(path.join(root, '示例书', '.novel', 'proposals', `${p.id}.json`), 'utf8'));
    assert.equal(pfAfterDiscard.status, 'discarded', '提案文件 status 必须随 discard 回写');
    // 已丢弃的提案不可再 apply
    await assert.rejects(
        () => proposals.applyProposal(serverIo(), '示例书', p.id, CFG, 'user'),
        /状态为 discarded/,
    );
});

test('账本护栏：update 章号超前被拒；repair 索引-磁盘对账', async () => {
    // 当前全书已写到第 1 章：chapter=3 超前必须拒绝
    await assert.rejects(
        () => tool('novel_ledger').execute(
            { action: 'update', book: '示例书', chapter: 3, updates: '测试角色|位置|城北' }, exec,
        ),
        /超前/,
    );
    // chapter = 已写最大章 + 1 放行
    const r = await tool('novel_ledger').execute(
        { action: 'update', book: '示例书', chapter: 2, updates: '测试角色|位置|城西' }, exec,
    );
    assert.equal(r.addedCount, 1);

    // 破坏索引：把第 1 章指向不存在的 v3，再 repair 对账
    const metaPath = path.join(root, '示例书', 'novel.json');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    meta.chapters['1'].files.push({ version: 3, file: '示例书/正文/第1章-雨夜来客-v3.md' });
    meta.chapters['1'].latest = 3;
    meta.chapters['1'].path = '示例书/正文/第1章-雨夜来客-v3.md';
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));

    const rep = await tool('novel_project').execute({ action: 'repair', book: '示例书' }, exec);
    assert.equal(rep.action, 'repair');
    assert.ok(rep.missing.length >= 1, '应报告失效文件引用');
    const meta2 = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.equal(meta2.chapters['1'].latest, 2, 'latest 应回退到真实存在的 v2');
    assert.ok(!meta2.chapters['1'].files.some((f) => f.version === 3), '失效版本引用应被清理');
    assert.equal(meta2.approvals.outline['1'], true, '细纲仍存在，批准保留');
});

test('写章硬约束：facts_updates 章号超前同样被拒（force 场景也拦）', async () => {
    // chapter=100 远超已写最大章 1：即便 force 放行门禁，账本章号护栏也必须拦
    // 闸门收紧 A：force 走用户通道（userCommit，committedBy:'user'）
    await assert.rejects(
        () => userCommit({
            book: '示例书', chapter: 100, title: '穿越', force: true,
            content: CH2_CONTENT, summary: 's',
            facts_updates: '测试角色|位置|千里之外',
        }),
        /超前/,
    );
    assert.equal(fs.existsSync(path.join(root, '示例书', '正文', '第100章-穿越-v1.md')), false, '护栏拒绝应不留文件');
});

test('★ 闸门收紧 A：模型工具面不再暴露 novel_write_chapter.force（未知字段硬拒）', async () => {
    // force 参数已从模型工具 schema 删除；define-tool 对未知字段硬拒（lib/tools/define-tool.js:35-44）。
    // 模型面传 force 应报「无效参数（未知字段）」——而不是被静默放行或忽略。
    await assert.rejects(
        () => tool('novel_write_chapter').execute({
            book: '示例书', chapter: 2, title: '探针', content: CH2_CONTENT, summary: 'x', force: true,
        }, exec),
        /无效参数|未知字段/,
    );
    // schema 面：force 已不在 parameters 里
    const schema = tool('novel_write_chapter').parameters.properties;
    assert.equal(schema.force, undefined, 'force 必须不在模型工具 schema');
    // 但输出契约的 forced 字段仍在（用户通道 force 保存时回填）
    assert.ok(schema.basis !== undefined, '其余参数不受影响');
});

test('维护通道：世界书 update 保 id / set_stage 可回退 / propose prune', async () => {
    // worldbook update：按 id 合并字段，id 不变
    const u = await tool('novel_worldbook').execute(
        { action: 'update', book: '示例书', id: 'W1', content: '改注：城西乱葬岗的红泥带石灰。' }, exec,
    );
    assert.equal(u.entry.id, 'W1', 'update 保留 id');
    assert.ok(u.entry.content.includes('石灰'));
    assert.deepEqual(u.entry.keywords.sort(), ['乱葬岗', '红泥'].sort(), '未改 keywords 时保留原值');

    // set_stage：可前进、可回退（修复只前进无撤口的缺）
    const fwd = await tool('novel_project').execute({ action: 'set_stage', book: '示例书', stage: 'revising' }, exec);
    assert.equal(fwd.stage, 'revision', '旧名 revising 映射到九阶段 revision');
    const back = await tool('novel_project').execute({ action: 'set_stage', book: '示例书', stage: 'drafting' }, exec);
    assert.equal(back.stage, 'writing', 'set_stage 可回退（旧名 drafting → writing）');
    await assert.rejects(
        () => tool('novel_project').execute({ action: 'set_stage', book: '示例书', stage: '不存在的阶段' }, exec),
        /未知阶段/,
    );

    // propose → apply → prune：索引清掉非 pending，真文件留冷归档
    // （prune 与 apply 一样属用户主权动作，工具面不提供，走服务端通道）
    const p = await tool('novel_propose').execute({ action: 'propose', book: '示例书', chapter: 1, content: `${GOOD_CHAPTER}\n\n补一句收束。`, reason: '验证 prune' }, exec);
    await proposals.applyProposal(serverIo(), '示例书', p.id, CFG, 'user');
    const pruned = await proposals.pruneProposals(serverIo(), '示例书', 'user');
    assert.ok(pruned.removed >= 1, `应清理已终态提案，实际 ${pruned.removed}`);
    assert.equal(pruned.proposals.length, 0, '清完后不应再引用已终态提案');
    assert.ok(!pruned.proposals.some((x) => x.id === p.id), '被 apply 的提案索引已清');
});

test('novel_import 的 .docx 通路：readBytes 取源 → 抽取切分 → 落盘', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>`
        + '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一章 香炉</w:t></w:r></w:p>'
        + '<w:p><w:r><w:t>测试角色在香炉前醒来。</w:t></w:r></w:p>'
        + '<w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:t>第二章 布鞋</w:t></w:r></w:p>'
        + '<w:p><w:r><w:t>门前一只湿布鞋。</w:t></w:r></w:p>'
        + '</w:body></w:document>';
    fs.writeFileSync(path.join(root, '词稿.docx'), buildZip([{ name: 'word/document.xml', data: Buffer.from(xml) }]));

    const pv = await tool('novel_import').execute({ action: 'preview', book: '词稿书', file: '词稿.docx' }, exec);
    assert.equal(pv.chapters, 2, 'docx 两处标题样式应切出 2 章');
    assert.equal(pv.previews[0].title, '香炉');

    const im = await tool('novel_import').execute({ action: 'import', book: '词稿书', title: '词稿书', file: '词稿.docx' }, exec);
    assert.equal(im.chapters, 2);
    assert.ok(fs.existsSync(path.join(root, '词稿书', 'novel.json')));
    const ch1 = fs.readFileSync(path.join(root, '词稿书', '正文', `第1章-香炉-v1.md`), 'utf8');
    assert.match(ch1, /测试角色在香炉前醒来/);

    // 假 docx（改后缀的纯文本）→ 明确报错，不落半截书
    fs.writeFileSync(path.join(root, '假词稿.docx'), '根本不是 zip');
    await assert.rejects(
        tool('novel_import').execute({ action: 'preview', book: '假词稿书', file: '假词稿.docx' }, exec),
        /word\/document\.xml|中央目录/,
    );
});

test('资产/评审工具端到端：import → diagnose → export → glossary → polish → clone', async () => {
    const txt = '第1章 降临\n\n测试角色在香炉前醒来，灰烬呛得她咳。\n\n第2章 布鞋\n\n门前放着一只湿透的布鞋，鞋尖朝着屋里。';
    const imp = await tool('novel_import').execute({ action: 'import', book: '拾骨记', title: '拾骨记', genre: '玄幻', content: txt }, exec);
    assert.equal(imp.chapters, 2, '应切出 2 章');
    assert.equal(imp.action, 'import');

    // backfill：导入书回补门禁（生成粗纲 + 批准），续写/改写回到门禁体系内
    const bf = await tool('novel_import').execute({ action: 'backfill', book: '拾骨记', approve: true }, exec);
    assert.equal(bf.action, 'backfill');
    assert.deepEqual(bf.backfilled, [1, 2], '两章都应回补粗纲');
    assert.equal(bf.approved, true);
    assert.ok(fs.existsSync(path.join(root, '拾骨记', '大纲', '细纲', '第1章.md')), '粗纲应落盘');
    assert.ok(fs.readFileSync(path.join(root, '拾骨记', '大纲', '细纲', '第2章.md'), 'utf8').includes('导入回补'));
    const im = JSON.parse(fs.readFileSync(path.join(root, '拾骨记', 'novel.json'), 'utf8'));
    assert.equal(im.approvals.outline['1'], true, '回补批准生效');
    assert.equal(im.approvals.outline['2'], true);
    const bf2 = await tool('novel_import').execute({ action: 'backfill', book: '拾骨记' }, exec);
    assert.equal(bf2.backfilled.length, 0, '已有细纲的章不再重复回补');

    const dg = await tool('novel_diagnose').execute({ book: '拾骨记' }, exec);
    assert.equal(dg.perChapter.length, 2);
    assert.equal(typeof dg.overall, 'string');

    const ex = await tool('novel_export').execute({ book: '拾骨记', format: 'md' }, exec);
    assert.ok(fs.existsSync(path.join(root, ex.path)), '导出文件应落盘');
    assert.ok(ex.chapters >= 2);
    assert.ok(ex.stats.totalChars >= 1);

    // ★ 导出不是自毁通道：file 只许落本书的 导出/，指到机器状态文件（或别的书）必须被拒
    for (const evil of ['拾骨记/novel.json', '拾骨记/账本/facts.json', '拾骨记/.novel/audit.jsonl', '别的书/导出/x.md']) {
        await assert.rejects(
            () => tool('novel_export').execute({ book: '拾骨记', format: 'md', file: evil }, exec),
            /导出目录/,
            `file=${evil} 必须被拒`,
        );
    }
    assert.ok(JSON.parse(fs.readFileSync(path.join(root, '拾骨记', 'novel.json'), 'utf8')).chapters,
        '被拒的导出不得碰坏 novel.json');

    await tool('novel_glossary').execute({ action: 'add', book: '拾骨记', term: '乱葬岗红泥', definition: '遇水不散，是识尸标记。' }, exec);
    const brief = await tool('novel_briefing').execute({ book: '拾骨记', chapter: 1 }, exec);
    assert.ok(brief.rendered.includes('乱葬岗红泥'), '术语表应进上下文包');
    const gl = await tool('novel_glossary').execute({ action: 'list', book: '拾骨记' }, exec);
    assert.equal(gl.count, 1);

    const ap = await tool('novel_polish').execute({ action: 'analyze', book: '拾骨记', chapter: 1 }, exec);
    assert.ok(Array.isArray(ap.paragraphs));
    const longContent = [
        '测试角色在香炉前醒来，灰烬呛得她直咳。她把那只湿布鞋收进棺底，天还没亮。',
        '院门吱呀一声开了条缝。她没有回头，只是把刀往膝盖边挪了半寸。刀鞘上凝的露水顺着掌纹滑下去，凉得很。',
        '「进来吧，别站在风口上。」她说。来客没有进门。他在门槛外蹲下来，慢条斯理地重新系了一遍鞋带。',
    ].join('\n\n').repeat(4);
    const sub = await tool('novel_polish').execute({ action: 'submit', book: '拾骨记', chapter: 1, content: longContent, reason: '润色' }, exec);
    assert.equal(sub.status, 'pending');
    assert.equal(sub.previous_version, 1);

    const cl = await tool('novel_clone_project').execute({ from_book: '拾骨记', new_book: '拾骨记-江南版' }, exec);
    assert.equal(cl.chapters, 2, '克隆应带 2 章文件');
    const cm = JSON.parse(fs.readFileSync(path.join(root, '拾骨记-江南版', 'novel.json'), 'utf8'));
    assert.equal(cm.stage, 'topic', '克隆重置阶段到九阶段起点');
    assert.deepEqual(cm.proposals, [], '克隆清空提案');
    assert.equal(Object.keys(cm.chapters).length, 2);
    assert.ok(fs.existsSync(path.join(root, '拾骨记-江南版', '正文', '第1章-降临-v1.md')), '章节文件已复制');
});

test('工具 schema 与返回值一致性抽查（noai/audit 嵌套字段）', async () => {
    // additionalProperties:false 的 schema 声明了 topIssues/categories 等字段，
    // execute 返回里必须真实存在，否则宿主打 INVALID_TOOL_OUTPUT。
    const s = await tool('novel_noai_scan').execute({ text: '夜色如水。' }, exec);
    for (const key of ['source', 'score', 'level', 'chars', 'topIssues', 'categories']) {
        assert.ok(Object.hasOwn(s, key), `noai 缺字段 ${key}`);
    }
    // ★ 回归钉（不依赖宿主 SDK）：categories 的键集必须与 output.schema 声明**完全一致**。
    // 双向都锁：schema 少列一个返回键 = 真机每次调用 INVALID_TOOL_OUTPUT（defaultword 事故）；
    // schema 多声明一个永不返回的 required 键 = 校验器也会拒。这里用集合相等，任一侧漂移即红。
    const declared = Object.keys(tool('novel_noai_scan').output.schema.properties.categories.properties).sort();
    const returned = Object.keys(s.categories).sort();
    assert.deepEqual(returned, declared,
        `★ noai categories 与 schema 漂移：返回 ${returned.join(',')} ≠ 声明 ${declared.join(',')}`);
});

// 平淡收尾、无钩子词、无？！……结尾的正文（用于触发「缺省字段省略键」路径）
const NO_HOOK_CHAPTER = [
    '天光大亮，义庄里的一切都褪成了灰白色。测试角色吹灭昨夜的灯笼，挂回梁上，拿了扫帚，从里间一步一步往外扫。',
    '',
    '三口空棺材停在堂屋正中，棺盖斜靠在墙边。她取出尺子逐一量了尺寸，记进怀里的小本子，又把地上的泥脚印用石灰细细圈了出来。',
    '',
    '来客坐在门槛上喝粥，喝得很慢。他说自己姓杜，在城里替人跑腿送信，昨夜路过此地，只是进来避了一场雨。',
    '',
    '测试角色没有多问。她把那只湿布鞋洗净晾上窗台，又煮了一锅姜汤，给每口空棺前都放了满满一碗。灶台里的火熄了，余温还烘着手背。',
    '',
    '日头升到檐角的时候，杜姓来客起身告辞，说午后城里还有两封信要送。测试角色送他到巷口，回来插上了院门。',
    '',
    '她又回到堂屋，把三口棺材的棺盖逐一合拢，掸去浮灰，在登记册上写下日期与名目。做完这些，她才坐下喝了自己那碗姜汤。',
].join('\n');

test('输出契约：可选字段缺省时省略键，真校验器对真实返回值零违规', async () => {
    assert.equal(hasSdk, true, '缺宿主 SDK symlink：先 npm run setup-dev');
    const { validateJsonSchemaValue } = await import('@deepseek-ai/dsh-tools');
    const check = (name, value) => {
        const violations = validateJsonSchemaValue(tool(name).output.schema, value);
        assert.deepEqual(violations, [], `${name} 输出违反 output.schema：${violations.join('；')}`);
    };

    // 新书第 1 章 + 无钩子正文：同时触发 repetition.chapter 与 endingHook.kind 的缺省路径
    await tool('novel_project').execute({ action: 'init', book: '契约楼', title: '契约楼', genre: '悬疑' }, exec);
    await setOutlineContract('契约楼', 'warn');
    await tool('novel_outline').execute({ action: 'save_chapter', book: '契约楼', chapter: 1, outline: '第1章：白日盘点义庄。出场：测试角色。' }, exec);
    await tool('novel_outline').execute({ action: 'approve', book: '契约楼', chapter: 1 }, exec);
    const w = await tool('novel_write_chapter').execute({
        book: '契约楼', chapter: 1, title: '盘点', content: NO_HOOK_CHAPTER, summary: '白日盘点义庄，杜姓来客告辞。', cast: '测试角色',
    }, exec);
    assert.equal(w.audit.endingHook.detected, false);
    assert.ok(!Object.hasOwn(w.audit.endingHook, 'kind'), '无钩子时应省略 kind 键');
    assert.ok(!Object.hasOwn(w.audit.repetition, 'chapter'), '无前文时应省略 chapter 键');
    check('novel_write_chapter', w);

    const a = await tool('novel_audit').execute({ book: '契约楼', chapter: 1 }, exec);
    check('novel_audit', a);

    // ★ B1：novel_audit 的细纲契约指标也必须带漏写明细（与写章驳回同口径，不再黑盒）
    await tool('novel_project').execute({ action: 'init', book: '契约楼明细', title: '契约楼明细', genre: '悬疑' }, exec);
    await setOutlineContract('契约楼明细', 'warn');
    const scOutline = [
        '第1章细纲：夜雨盘点。',
        '',
        '## 本章必写场景',
        '- 西厢起火：西厢房半夜起了大火，浓烟滚滚（拍：呼救）',
        '- 灰鼠过灶：花猫在灶台边扑住一只灰鼠（拍：掀翻瓷碗）',
    ].join('\n');
    await tool('novel_outline').execute({ action: 'save_chapter', book: '契约楼明细', chapter: 1, outline: scOutline }, exec);
    await tool('novel_outline').execute({ action: 'approve', book: '契约楼明细', chapter: 1 }, exec);
    await tool('novel_write_chapter').execute({
        book: '契约楼明细', chapter: 1, title: '盘点', content: NO_HOOK_CHAPTER, summary: '白日盘点义庄，杜姓来客告辞。', cast: '测试角色',
    }, exec);
    const ad = await tool('novel_audit').execute({ book: '契约楼明细', chapter: 1 }, exec);
    check('novel_audit', ad);
    assert.equal(ad.gate.missedScenes.length, 2, '两个必写场景都未覆盖');
    assert.equal(ad.gate.missedScenesDetail.length, 2, 'audit 回执必须带漏写明细分录数');
    assert.ok(ad.gate.missedScenesDetail.every((m) => m.title && Array.isArray(m.keywords) && m.keywords.length > 0 && Array.isArray(m.hits) && typeof m.via === 'string'),
        '每条漏写明细分录须带 title/keywords/hits/via');
    const rv = tool('novel_audit').output.render({ book: '契约楼明细', chapter: 1 }, ad);
    assert.ok(JSON.stringify(rv).includes('漏写明细'), 'render 必须把漏写明细打出来');

    // 无 plan 的伏笔：plan/payoffChapter 必须省略键（此前常态 null 必炸 INVALID_TOOL_OUTPUT）
    await tool('novel_ledger').execute({ action: 'foreshadow_setup', book: '契约楼', chapter: 1, setup: '梁上的铁钉' }, exec);
    const l = await tool('novel_ledger').execute({ action: 'query', book: '契约楼' }, exec);
    assert.ok(l.foreshadows.length >= 1);
    assert.ok(!Object.hasOwn(l.foreshadows[0], 'payoffChapter'), '未回收伏笔应省略 payoffChapter 键');
    assert.ok(!Object.hasOwn(l.foreshadows[0], 'plan'), '无 plan 伏笔应省略 plan 键');
    check('novel_ledger', l);

    const pz = await tool('novel_polish').execute({ action: 'analyze', book: '契约楼', chapter: 1 }, exec);
    assert.ok(!Object.hasOwn(pz, 'chapterHook'), '无钩子时应省略 chapterHook 键');
    check('novel_polish', pz);

    // ★ noai_scan 用真校验器过一遍（defaultword 事故的直接防线：上面那条集合相等只挡 categories
    // 键数，这里连每维 hits 的字段形状一起验——schema 与真实返回体零违规才算过）。
    check('novel_noai_scan', await tool('novel_noai_scan').execute({ text: NO_HOOK_CHAPTER }, exec));
});

test('克隆回归：未批准细纲一并复制，新书 approve 不再 TypeError', async () => {
    // 拾骨记：先存一章「只保存未批准」的细纲，再克隆
    await setOutlineContract('拾骨记', 'warn'); // 本用例只关心克隆机制，不关心细纲格式
    await tool('novel_outline').execute({ action: 'save_chapter', book: '拾骨记', chapter: 9, outline: '第9章：尚未批准的细纲。' }, exec);
    await tool('novel_clone_project').execute({ from_book: '拾骨记', new_book: '拾骨记-塞北版' }, exec);
    assert.ok(
        fs.existsSync(path.join(root, '拾骨记-塞北版', '大纲', '细纲', '第9章.md')),
        '未批准细纲必须随克隆复制（按已写∪已批准并集）',
    );
    const cm = JSON.parse(fs.readFileSync(path.join(root, '拾骨记-塞北版', 'novel.json'), 'utf8'));
    assert.deepEqual(cm.approvals, { outline: {} }, '克隆产物的 approvals 必须与 defaultNovel 同形');
    assert.equal(cm.outlineContract, 'strict', '★ 克隆书按新书对待：续写的新章细纲必须带契约段');
    // 复制的旧细纲没有必写场景段：strict 新书 approve 必须明确拒批（不是 TypeError）
    await assert.rejects(
        () => tool('novel_outline').execute({ action: 'approve', book: '拾骨记-塞北版', chapter: 9 }, exec),
        (e) => e instanceof Error && !(e instanceof TypeError) && e.message.includes('本章必写场景'),
        '克隆书 approve 复验细纲契约段：缺段拒批给出可读报错',
    );
    // 补上契约段后可正常批准——approve 链路本身不再 TypeError
    fs.writeFileSync(
        path.join(root, '拾骨记-塞北版', '大纲', '细纲', '第9章.md'),
        '## 本章必写场景\n\n- 雪夜重逢：两人在雪夜重逢。\n',
    );
    const ra = await tool('novel_outline').execute({ action: 'approve', book: '拾骨记-塞北版', chapter: 9 }, exec);
    assert.equal(ra.approved, true, '克隆出的书必须能正常 approve（不再 TypeError）');
});

test('defineTool 垫片：顶层 render/presentationMeta 归位 output，渲染不再抛 userRender', async () => {
    assert.equal(hasSdk, true, '缺宿主 SDK symlink：先 npm run setup-dev');
    const { defineTool } = await import('../lib/tools/define-tool.js');
    const t = defineTool({
        name: 'shim_render_test',
        description: '垫片归位自测',
        parameters: {},
        output: { schema: { type: 'object', additionalProperties: false, properties: {} } },
        execute: async () => ({}),
        // 刻意放在选项顶层——宿主只读 output.render，垫片必须把它们搬进去
        render: (_a, v) => 'R:' + JSON.stringify(v),
        presentationMeta: (_a, v) => ({ kind: 'x' }),
    });
    assert.equal(typeof t.output.render, 'function', '顶层 render 应被归位为 output.render');
    assert.equal(typeof t.output.presentationMeta, 'function', '顶层 presentationMeta 应被归位为 output.presentationMeta');
    assert.equal(t.output.render({}, {}), 'R:{}', '顶层 render 归位后调用不再抛 userRender is not a function');
    assert.deepEqual(t.output.presentationMeta({}, {}), { kind: 'x' }, '顶层 presentationMeta 归位后可用');
});

test('client 结构契约：package.json 声明 ./client + dsh.client，产物带 ModuleLoader 标记', () => {
    // 浏览器半无法在假 ctx 挂载验证，这里只守结构契约不漂移：
    // (1) exports["./client"] 指向已落盘的产物；(2) dsh.client 声明存在；
    // (3) lib/client.js 以 __ModuleLoader__.load 开头、以 }); 收尾、load id 等于插件名。
    const pkg = JSON.parse(fs.readFileSync('./package.json', 'utf8'));
    assert.equal(pkg.exports['./client'], './lib/client.js', 'exports["./client"] 必须指向 lib/client.js');
    assert.equal(pkg.dsh.client.platform, 'web', 'dsh.client 必须声明 platform=web');
    // dsh.client.inject 是「信息性包名依赖」（打包器 external 解析用，非 Cordis 服务注入）：
    // 组合阶段会按它从插件目录解析包，声明了不存在的包会被整体拒绝。本插件只
    // require react（平台种子表），必须保持 inject 缺省/为空。
    const inject = pkg.dsh.client.inject;
    // inject 是打包器信息性依赖（external 解析用），宿主 peer 包（@deepseek-ai/*）不必存在于本地 node_modules
    const isPeer = (x) => x.startsWith('@deepseek-ai/');
    assert.ok(inject === undefined || (Array.isArray(inject) && inject.every((x) => isPeer(x) || fs.existsSync(path.join('./node_modules', x)))),
        'dsh.client.inject 只能声明本地可达包或 @deepseek-ai/* 宿主 peer 包，或省略');
    const src = fs.readFileSync('./lib/client.js', 'utf8');
    // 产物由 scripts/build-client.mjs 从 src/client/ 生成：头部带 generated 标记。
    // 缺这个标记 = 有人直接改了产物，构建链已被绕过（源码与产物脱钩）。
    assert.match(src, /^\/\/ ⚠️ 自动生成/, 'client.js 必须带 generated 头（证明来自 npm run build，而非手写）');
    assert.match(src, /window\.__ModuleLoader__\.load\(/, 'client.js 必须调用 __ModuleLoader__.load');
    assert.match(src, /id:\s*"dsh-novel-forge"/, 'client.js 的 load id 必须等于插件名');
    // 导出改由 esbuild 的 CJS 装配交回（module.exports = __toCommonJS(index_exports)），
    // 不再有手写的 `exports.apply = apply` —— 断言导出**表内容**，不绑死语句形态。
    assert.match(src, /module\.exports\s*=\s*__toCommonJS\(index_exports\)/, 'client.js 必须以 CJS 语义交回导出表');
    assert.match(src, /apply:\s*\(\)\s*=>\s*apply/, '导出表必须含 apply');
    assert.match(src, /inject:\s*\(\)\s*=>\s*inject/, '导出表必须含 inject');
    assert.ok(!/^\s*(import|export)\s/m.test(src), '产物不得含 ESM 语法——dsh 按经典脚本执行，混入 import/export 会整包 syntax error');
});

test('节奏铁律（融合 F2）：纪律单一来源在 lib/discipline.js，工具描述仍写死', async () => {
    // 2026-12 收敛：persona / SKILL.md 不再各抄一份（三处措辞必然漂移），纪律正文集中到
    // lib/discipline.js；常驻 systemPrompt 由它渲染，工具描述仍按模型最容易看到的位置重复一次。
    const { DISCIPLINE_RULES, renderDiscipline } = await import('../lib/discipline.js');
    const text = renderDiscipline();
    assert.ok(text.includes('节奏铁律'), '常驻纪律必须含节奏铁律');
    assert.ok(text.includes('一次只写一章'), '必须写明「一次只写一章」');
    assert.ok(text.includes('绝不擅自连写第二章'), '必须写明不许连写下一章');
    assert.ok(DISCIPLINE_RULES.some((r) => r.id === 'pacing' && r.compensation !== true), '节奏铁律属于常规纪律，不是可关闭的补偿项');

    const wt = fs.readFileSync(path.join(import.meta.dirname, '..', 'lib', 'tools', 'writing-tools.js'), 'utf8');
    assert.ok(wt.includes('节奏铁律'), 'novel_write_chapter 工具描述应带节奏铁律');

    // 反向钉（去重）：技能与 persona 不得再抄「首要原则/节奏铁律」正文——抄了就会漂移。
    const skill = fs.readFileSync(path.join(import.meta.dirname, '..', 'skills', 'novel', 'SKILL.md'), 'utf8');
    assert.ok(!skill.includes('一次只写一章'), 'SKILL.md 不应重复纪律正文（只留指针）');
    const persona = fs.readFileSync(path.join(import.meta.dirname, '..', 'lib', 'preset', 'novel-forge', 'agent.cordis.yml'), 'utf8');
    assert.ok(!persona.includes('一次只写一章'), 'persona 不应重复纪律正文（只留指针）');
});


// 补偿类纪律为什么必须**可关**：present 交付退化、回合输出预算被前置说明吃掉，都是宿主/
// 协议侧的问题被转嫁成模型自律。它们默认不下发（照常驻 token 的成本也是真金白银），
// 旧宿主仍撞形状时用 includeHostCompensation 一键开回来——原文留在 discipline.js，不丢知识。
test('★ 补偿类纪律默认不下发，includeHostCompensation 可开回', async () => {
    const { renderDiscipline, DISCIPLINE_RULES, HOST_COMPENSATION_SECTIONS } = await import('../lib/discipline.js');
    const off = renderDiscipline();
    const on = renderDiscipline({ includeCompensation: true });
    assert.ok(!off.includes('回合预算纪律'), '默认不下发「回合预算纪律」（补偿项）');
    assert.ok(!off.includes('不要整章 read 正文'), '默认不下发配套禁令');
    assert.ok(on.includes('回合预算纪律'), '开了必须回来');
    assert.ok(on.includes('直接发起第一个 novel_* 调用'), '必须给出可执行动作：开头直接调工具');
    assert.ok(on.includes('不要整章 read 正文'), '必须点名禁止整章 read（in_tok 爆掉的来源）');
    const turn = DISCIPLINE_RULES.find((r) => r.id === 'turn-budget');
    assert.equal(turn?.compensation, true, '回合预算纪律必须是 compensation 条目');
    assert.equal(HOST_COMPENSATION_SECTIONS.length, 2, '简报侧的两段补偿纪律（present / 输出预算）也在同一来源');
    assert.ok(HOST_COMPENSATION_SECTIONS.every((s) => s.name !== '' && s.content !== ''), '两段必须有名字与正文');
});

// ── headless 挂载事故（真机 2026-10-12）回归钉 ─────────────────────────────
// 真名服务（sessionController/workspaceController）写进顶层 inject，cordis 数组 inject
// 没有可选语义：headless profile 没有它们 ⇒ 整个插件永远 pending，20 个工具 + 面板整块
// 消失。修法 = 真名走 apply() 里的数组 ctx.inject 独立 fiber（缺席只有那条回调不触发），
// 与 'skills' 同一课（skill-registration.js）。这层用进程内装配钉住两条结构事实。
test('plugin inject: 宿主缺席的控制器绝不进顶层 inject，必须走 ctx.inject 独立 fiber', async () => {
    const mod = await import('../lib/index.js');
    // ① 顶层声明是「缺席即全灭」的开关——真名不许回来
    assert.ok(!mod.inject.includes('sessionController') && !mod.inject.includes('workspaceController'),
        `inject = [${(mod.inject ?? []).join(', ')}]——真名回顶层，headless 会再挂一次`);
    // ② apply 必须为两个真名**各建一条** fiber（合并成一条 = 宿主只提供其一时两段全灭），
    //    且返回值绝不当作 Disposable 释放（cordis ctx.inject 返回 Disposable，误释放 =
    //    插件退出时连 fiber 一起没——虽然现在还没人用 using，把路堵死）。
    const flat = (ctx._injects ?? []).map((n) => n.join(','));
    assert.ok(flat.includes('sessionController'), `要为 sessionController 建独立 fiber，实得 [${flat.join(' / ')}]`);
    assert.ok(flat.includes('workspaceController'), '要为 workspaceController 建独立 fiber');
    assert.ok(!flat.some((n) => n.includes(',')), '每个控制器单独声明，不许合并成一条数组（全有或全无）');
    const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'lib', 'index.js'), 'utf8');
    assert.doesNotMatch(src, /using\s+[^;]*ctx\.inject|const\s+\w+\s*=\s*ctx\.inject/, 'ctx.inject 的返回值（Disposable）不得接住——接了迟早被 using/释放');
});

test('审计 actor：默认 agent，用户通道显式传 user', () => {
    // 默认值必须是 agent（工具路径无需逐个改），显式传参要能覆盖。
    const line = auditLine('propose/apply', { id: 'P1-abc' });
    assert.equal(JSON.parse(line).actor, 'agent', '缺省 actor 应为 agent');
    const userLine = auditLine('propose/apply', { id: 'P1-abc' }, 'user');
    assert.equal(JSON.parse(userLine).actor, 'user');
    // detail 不得覆盖 actor（actor 是系统字段，放在展开之后）
    const guarded = auditLine('x', { actor: 'forged' });
    assert.equal(JSON.parse(guarded).actor, 'agent', 'detail 里的 actor 不该覆盖系统字段');
});

// ── 第二批融合：内容门禁 / 一致性校验 / 承诺书 / 追读节奏 ────────────────────

const DEAD_CH1 = [
    '河滩上的雾比往年更重。赵擎单膝跪在碎石里，左手还死死按着那口从来不肯出鞘的刀。',
    '',
    '测试角色是循着血腥味找过来的。她拨开芦苇时，看见他背后的血已经把整片鹅卵石染成暗褐色，像谁打翻了一整坛陈年的酒。',
    '',
    '她蹲下去，把他歪着的头扶正，让他能看见天。他的眼睛还睁着，瞳孔里映着一小块铅灰色的云。',
    '',
    '「别说话。」她说。她的手在抖，但声音很稳，稳得像在念一段背了很多年的咒。',
    '',
    '赵擎笑了一下。他喉咙里发出一点漏气的声音，像风穿过破了洞的窗户纸，断断续续，却还听得清字。',
    '',
    '「上游……第三道弯……船底……」他抬起手，指尖指了指雾气最浓的方向，又慢慢落回自己的胸口，按了按。',
    '',
    '「我记下了。」测试角色说。她把他那只手握住，掌心很凉，凉得像刚从井里捞出来的石头。',
    '',
    '他的手垂下去。雾慢慢合拢，把河滩上的一切，连同那点微弱的呼吸声，一起吞了进去。',
    '',
    '三天后，测试角色回到义庄。她洗净了那口刀上的血，把它端端正正放回供桌，然后点了一炷新香。',
    '',
    '香烧到一半，火苗忽然无风自偏，朝着上游的方向倒了倒。',
].join('\n');

const DEAD_CH2 = [
    '天还没亮，赵擎就敲响了院门。他穿着一件洗得发白的旧棉袍，肩膀上落着雪，雪还没化。',
    '',
    '测试角色没有开门。她隔着门板听他咳嗽。这咳嗽声她听过太多次，每一次都意味着一笔新的、让人不太舒服的买卖。',
    '',
    '「义庄又空了。」赵擎说，「这回连尸首都没留下，只剩下三口空棺，棺盖朝天翻着。」',
    '',
    '她把手按在门闩上，指节泛白。三年前他把师父的尸首从河里捞上来时，也是这样站在门外，这样咳嗽。',
    '',
    '门终究还是开了。风卷着雪扑进来，吹得供桌上的纸钱连着翻了两个身，又落回原处。',
    '',
    '赵擎在门槛外站着，没有进来。他低头看着自己的鞋尖，像是在等一句他自己也知道不会有的回答。',
    '',
    '「上游第三道弯。」测试角色说。她盯着他，一字一句地问，「你怎么会知道那个地方？」',
    '',
    '赵擎抬起头。雪水顺着他的鬓角往下淌，他张了张嘴，什么也没说出来。',
    '',
    '她忽然觉得，这个人不该还站在这里。',
].join('\n');

test('★ 内容门禁：死人复活阻断落盘；force 放行记审计；check 复查出硬伤', async () => {
    assert.equal(hasSdk, true, '缺宿主 SDK symlink：先 npm run setup-dev');
    const project = tool('novel_project');
    await project.execute({ action: 'init', book: '门禁测试书', title: '门禁测试书' }, exec);
    await setOutlineContract('门禁测试书', 'warn');

    await tool('novel_outline').execute(
        { action: 'save_chapter', book: '门禁测试书', chapter: 1, outline: '第1章：河滩。赵擎重伤垂死。出场：测试角色、赵擎。' }, exec,
    );
    await tool('novel_outline').execute({ action: 'approve', book: '门禁测试书', chapter: 1 }, exec);
    const ch1 = await tool('novel_write_chapter').execute({
        book: '门禁测试书', chapter: 1, title: '河滩', content: DEAD_CH1, summary: '赵擎重伤，指向上游第三道弯后死去。',
        facts_updates: '赵擎|状态|阵亡',
    }, exec);
    assert.equal(ch1.contentGate.ok, true, '第1章本身没有硬伤');

    await tool('novel_outline').execute(
        { action: 'save_chapter', book: '门禁测试书', chapter: 2, outline: '第2章：夜访。来客敲门（悬念）。出场：测试角色。' }, exec,
    );
    await tool('novel_outline').execute({ action: 'approve', book: '门禁测试书', chapter: 2 }, exec);

    // ★ 门禁必须拦：赵擎已阵亡，第2章正文却让他出场
    await assert.rejects(
        () => tool('novel_write_chapter').execute({
            book: '门禁测试书', chapter: 2, title: '夜访', content: DEAD_CH2, summary: '来客深夜敲门',
        }, exec),
        /内容门禁未通过|死亡人物复活/,
    );

    // force 放行 → 落盘，但审计里留下 force 记录
    // 闸门收紧 A：force 只在用户通道（userCommit，committedBy:'user'）
    const forced = await userCommit({
        book: '门禁测试书', chapter: 2, title: '夜访', content: DEAD_CH2, summary: '来客深夜敲门', force: true,
    });
    assert.equal(forced.contentGate.ok, false, 'force 放行也要如实报告门禁不通过');
    const auditLog = fs.readFileSync(path.join(root, '门禁测试书', '.novel', 'audit.jsonl'), 'utf8');
    assert.ok(auditLog.includes('content_gate_forced'), 'force 放行必须留痕');

    // check：全书一致性校验复查出死人复活
    const chk = await project.execute({ action: 'check', book: '门禁测试书' }, exec);
    assert.equal(chk.continuity.ok, false);
    assert.ok(chk.continuity.issues.some((i) => i.code === 'dead-reappear' && i.severity === 'error'),
        `check 应报 dead-reappear，实报 ${chk.continuity.issues.map((i) => i.code).join(',')}`);

    // audit continuity:true 附带同一套结论（两条通道一份实现）
    const aud = await tool('novel_audit').execute({ book: '门禁测试书', chapter: 2, continuity: true }, exec);
    assert.equal(typeof aud.continuityResult.ok, 'boolean');
    assert.ok(aud.continuityResult.issues.some((i) => i.code === 'dead-reappear'));
});

test('★ 追读铁律：到期伏笔零回应却开新钩 → 内容门禁阻断', async () => {
    const project = tool('novel_project');
    await project.execute({ action: 'init', book: '追读测试书', title: '追读测试书' }, exec);
    await setOutlineContract('追读测试书', 'warn');
    // 第1章埋一个「预计第2章回收」的伏笔
    await tool('novel_ledger').execute({
        action: 'foreshadow_setup', book: '追读测试书', chapter: 1, setup: '断刃的下落', plan: 2,
    }, exec);

    await tool('novel_outline').execute(
        { action: 'save_chapter', book: '追读测试书', chapter: 1, outline: '第1章：埋下断刃的线索。出场：测试角色。' }, exec,
    );
    await tool('novel_outline').execute({ action: 'approve', book: '追读测试书', chapter: 1 }, exec);
    await tool('novel_write_chapter').execute({
        book: '追读测试书', chapter: 1, title: '断刃', content: DEAD_CH1, summary: '留下断刃的线索。',
    }, exec);

    await tool('novel_outline').execute(
        { action: 'save_chapter', book: '追读测试书', chapter: 2, outline: '第2章：来客（章末留悬念）。出场：测试角色。' }, exec,
    );
    await tool('novel_outline').execute({ action: 'approve', book: '追读测试书', chapter: 2 }, exec);

    // 第2章通篇不提断刃，结尾却开新钩 → 阻断
    const noPayoff = DEAD_CH2.replace(/赵擎/g, '来客').replace(/这个人不该还站在这里/, '门外又响起了第三种脚步声');
    await assert.rejects(
        () => tool('novel_write_chapter').execute({
            book: '追读测试书', chapter: 2, title: '来客', content: noPayoff, summary: '来客夜访',
        }, exec),
        /追读铁律|欠账未还/,
    );

    // 正文里回一句旧账 → 放行
    const paid = `${noPayoff}\n\n她这才想起，供桌上那口断刃已经三天没动过了。`;
    const ok = await tool('novel_write_chapter').execute({
        book: '追读测试书', chapter: 2, title: '来客', content: paid, summary: '来客夜访，想起断刃',
    }, exec);
    assert.equal(ok.contentGate.ok, true, '回应了旧账就该放行');
});

test('★ 承诺书：写入后每次写章注入上下文（承诺写了才有人看）', async () => {
    const project = tool('novel_project');
    await project.execute({ action: 'init', book: '承诺测试书', title: '承诺测试书' }, exec);

    const empty = await project.execute({ action: 'promise', book: '承诺测试书' }, exec);
    assert.equal(empty.hasPromise, false, '未写时读回空');

    const saved = await project.execute({
        action: 'promise', book: '承诺测试书',
        promise: '本书向读者承诺：每章至少一个反转；不做无脑虐主；感情线单一不摇摆；绝不烂尾。',
    }, exec);
    assert.equal(saved.hasPromise, true);

    const again = await project.execute({ action: 'promise', book: '承诺测试书' }, exec);
    assert.ok(again.promise.includes('每章至少一个反转'), '承诺书要能读回');

    const brief = await tool('novel_briefing').execute({ book: '承诺测试书', chapter: 1 }, exec);
    assert.ok(brief.rendered.includes('故事承诺书'), '承诺书必须进上下文包');
    assert.ok(brief.rendered.includes('每章至少一个反转'));
    assert.ok(brief.rendered.includes('追读节奏'), '追读节奏硬约束是固定注入项');
});

// ─────────────────────────────────────────────────────────────────────────────
// 融合第三批（上下文工程）：B3 场景契约 / E3 语言基因卡 / A3+A4 细纲契约指标
// ─────────────────────────────────────────────────────────────────────────────

/** 干净正文：第三人称统一、无引号、无钩子、不含既有实体——只为测「禁项」这一条门禁。 */
const CLEAN_CHAPTER = [
    '他在破庙里坐了一整夜。庙顶漏下的雨珠敲着青砖，一声一声，像有人在外面数着数。他把包袱垫在膝上，指尖反复摩着一个缺角。',
    '',
    '天亮前雨停了。他起身把火堆刨开，底下的炭还红着，风一吹就亮起来。他把包袱重新系紧，走出门槛时回头看了一眼那尊倒了半边的泥像，泥像脸上落着水，像哭过，又像笑过。',
    '',
    '山道上的泥是松的，踩下去要拔一下才走得动。走了约莫半个时辰，他停下来，从怀里取出一枚储物戒指，在掌心里掂了掂，又放回衣襟深处。',
    '',
    '林子那边的雾还没散，白得发黏，贴着地面不肯走。他想起许多年前也有人在这种雾里走丢过，后来只在河滩上找到一只鞋。',
    '',
    '风从岔口那边过来，带着潮气和草屑。他把衣领掩紧，继续往前走，鞋底在泥里发出轻微的响声。前面是个岔口，左边通向镇子，右边那条窄路绕进林子。',
].join('\n');

test('★ B3 场景契约：隐藏人物不进上下文，写进正文被内容门禁拦下', async () => {
    const outline = tool('novel_outline');
    const scene = tool('novel_scene');
    const briefing = tool('novel_briefing');
    const write = tool('novel_write_chapter');

    const saved = await scene.execute({
        action: 'save', book: '示例书', chapter: 2,
        scene: '雨夜断刃', participants: '测试角色', hidden: '雾中人',
        forbidden: '储物戒指', notes: '雾中人的真实身份本章不揭',
    }, exec);
    assert.deepEqual(saved.contract.participants, ['测试角色']);
    assert.deepEqual(saved.contract.hidden, ['雾中人']);
    const cPath = path.join(root, '示例书', '设定', '场景契约.json');
    assert.ok(fs.existsSync(cPath), '契约文件必须落盘');
    assert.ok(fs.readFileSync(cPath, 'utf8').includes('雾中人'), '落盘内容要含声明');

    await outline.execute({
        action: 'save_chapter', book: '示例书', chapter: 2,
        outline: '## 本章必写场景\n1. 断刃现世：断刃从江底浮起\n\n## 本章禁止偏离项\n- 禁止使用「储物戒指」\n',
    }, exec);
    await outline.execute({ action: 'approve', book: '示例书', chapter: 2 }, exec);

    const bf = await briefing.execute({ book: '示例书', chapter: 2 }, exec);
    const leaks = bf.sections.filter((x) => x.content.includes('雾中人')).map((x) => x.name);
    assert.deepEqual(leaks, [], '★ 隐藏人物名不得进上下文（悬念保护：不知道就写不出来）');
    assert.ok(bf.rendered.includes('测试角色'), '出场人物要在场');
    assert.equal(bf.hiddenCount, 1, '要报告「有 1 人隐藏」但不给名字');

    // 正文与第1章无重合：否则机审（跨章重复率）会先于内容门禁拦下，测不到悬念保护这条
    const bad = `${CLEAN_CHAPTER}\n\n雾中人从雾里走出来，掌中托着一柄断刃，正是从江底浮起的那一柄。`;
    const dbgLog = fs.readFileSync(path.join(root, '示例书', '.novel', 'audit.jsonl'), 'utf8');
    const cg = (await import('../lib/content-gate.js')).contentGate;
    const r0 = cg({ content: bad, chapter: 2, contract: { hidden: ['雾中人'] } });
    await assert.rejects(
        () => write.execute({ book: '示例书', chapter: 2, title: '雨夜断刃', content: bad, summary: '雾中人现身', cast: '测试角色' }, exec),
        /隐藏人物|泄底/,
        '★ 隐藏人物出现在正文必须被拦（不靠模型自觉）',
    );

    const ok = await userCommit({
        book: '示例书', chapter: 2, title: '雨夜断刃', content: bad, summary: '雾中人现身', cast: '测试角色', force: true,
    });
    assert.equal(ok.gate.bannedHits.includes('储物戒指'), true, '命中禁项要落进指标');
    assert.equal(ok.gate.passed, false, '违约的章不该判通过');

    const meta = JSON.parse(fs.readFileSync(path.join(root, '示例书', 'novel.json'), 'utf8'));
    assert.equal(meta.chapters['2'].gate.coverage, 100, '★ 契约指标落盘到章节索引（可看趋势）');
    assert.equal(meta.chapters['2'].gate.passed, false);
    const auditLog = fs.readFileSync(path.join(root, '示例书', '.novel', 'audit.jsonl'), 'utf8');
    assert.ok(auditLog.includes('content_gate_forced'), '内容门禁 force 放行必须留痕');
    assert.ok(auditLog.includes('gate_forced'), '细纲禁项 force 也要留痕');
});

test('★ P2-2 场景契约跨章提醒：save_chapter 带出上一章禁项（《某悬疑本》监控：不提醒就靠模型自觉记）', async () => {
    const project = tool('novel_project');
    const scene = tool('novel_scene');
    const outline = tool('novel_outline');

    await project.execute({ action: 'init', book: '某悬疑本', title: '某悬疑本', genre: '悬疑' }, exec);
    await scene.execute({
        action: 'save', book: '某悬疑本', chapter: 1, scene: '雨夜收殓',
        participants: '陈鹤年,陈嘉树', forbidden: '现代词汇,手机', hidden: '写账人',
        notes: '写账人的身份本章不揭',
    }, exec);

    // 第 2 章 save_chapter → 结果必须带上一章契约提醒（schema 已同步 note 字段）
    const r2 = await outline.execute({
        action: 'save_chapter', book: '某悬疑本', chapter: 2,
        outline: '## 本章必写场景\n1. 账页核对：陈嘉树逐页比对笔迹\n2. 夜访：陈鹤年收到字条\n\n## 本章禁止偏离项\n- 不得让写账人现身\n',
    }, exec);
    assert.ok(typeof r2.note === 'string' && r2.note.includes('第1章'), '★ save_chapter 必须带上一章契约提醒');
    assert.ok(r2.note.includes('现代词汇') && r2.note.includes('写账人'), '禁项与隐藏人物都要点名');
    assert.ok(r2.note.includes('不会自动延续'), '提醒要说清「延续则重申、解除则放行」的显式决定');

    // 第 1 章 save_chapter（无上一章契约）→ 不得造出「上一章契约」提醒
    const r1 = await outline.execute({
        action: 'save_chapter', book: '某悬疑本', chapter: 1,
        outline: '## 本章必写场景\n1. 雨夜收殓：无名尸体进门\n2. 账本初现：陈鹤年记账\n',
    }, exec);
    assert.ok(!(typeof r1.note === 'string' && r1.note.includes('上一章')),
        `第 1 章没有上一章契约，不得造出跨章提醒（实际 note：${JSON.stringify(r1.note)}）`);
});

test('★ A3/A4 细纲禁项：命中即拒绝落盘（判定权归代码）', async () => {
    const outline = tool('novel_outline');
    const write = tool('novel_write_chapter');
    await outline.execute({
        action: 'save_chapter', book: '示例书', chapter: 3,
        outline: '## 本章必写场景\n1. 断刃现世：断刃从江底浮起\n\n## 本章禁止偏离项\n- 禁止使用「储物戒指」\n',
    }, exec);
    await outline.execute({ action: 'approve', book: '示例书', chapter: 3 }, exec);

    await assert.rejects(
        () => write.execute({
            book: '示例书', chapter: 3, title: '岔口', cast: '测试角色', summary: '选路', content: CLEAN_CHAPTER_B,
        }, exec),
        /细纲禁项/,
        '★ 细纲写死的禁项由代码拦（假阳性风险由 force 出口兜）',
    );
});

test('★ 细纲门禁前移（真机配置）：声明量撑不到下限 → save_chapter 驳回并要求加拍', async () => {
    assert.equal(hasSdk, true, '缺宿主 SDK symlink：先 npm run setup-dev');
    // 真机标准配置（2000–4000）下另挂一套工具：smoke 默认 CFG 下限只有 300，触发不了这条门禁
    const reg = [];
    const ctx2 = { ...ctx, tools: { register: (t) => reg.push(t) }, _registered: reg, systemPrompt: { section() {} } };
    apply(ctx2, { ...CFG, minChapterChars: 2000, maxChapterChars: 4000 });
    const outline2 = reg.find((t) => t.name === 'novel_outline');
    await reg.find((t) => t.name === 'novel_project')
        .execute({ action: 'init', book: '细纲容量书', title: '细纲容量书' }, exec);

    // 4 个场景、每条只有一拍（真机第 91 章形态）→ 估算 4×300+4×160=1840 < 下限 2000
    await assert.rejects(
        () => outline2.execute({
            action: 'save_chapter', book: '细纲容量书', chapter: 1,
            outline: '## 本章必写场景\n1. 出井：井绳断了\n2. 井上摊账：对质\n3. 熔断重置：真相\n4. 回营：收尾\n',
        }, exec),
        (e) => /4 个必写场景、共 4 拍/.test(e.message)
            && /估算只有约 1840 字/.test(e.message)
            && /还差约 \d+ 拍/.test(e.message)
            && /加拍比加场景有用/.test(e.message)
            && /第1个「出井」/.test(e.message),
        '★ 驳回文案必须点名「哪个场景只有一拍」并给还差几拍（旧文案开的药方是「拆到 7 个场景」——场景数对首稿字数 R²=0.033，打错靶子）',
    );

    // 场景数不变、把描述写透（真机某完结本第 2 章形态，实测首稿 2616 字）→ 放行。
    // 旧口径（4×480=1920<2000）在这里误驳。
    const dense = '## 本章必写场景\n'
        + '- 点卯册：晨起韩岐取册，对光验出「王贵」二字浮墨不透背、描红无提按，册尾「代记：周四奎」\n'
        + '- 王贵的住舱：账册搬空、床板拆搜重钉、新锈钉帽，夹缝里半页上货单+指甲月牙暗记\n'
        + '- 提审周四奎：签押房对质，三样证据戳住，周四奎咬死不崩，押下再磨\n'
        + '- 明日卯时抬人：梁九送百两香仪逼尸，杜衡欲松口被韩岐截住；梁九「手稳」威胁离场\n';
    const okDense = await outline2.execute({ action: 'save_chapter', book: '细纲容量书', chapter: 1, outline: `${dense}\n` }, exec);
    assert.equal(okDense.action, 'save_chapter', '★ 密集描述的 4 场景细纲不得再被误驳');

    // 拆够场景（每条仍只有一拍，7×300+7×160=3220 ≥ 2000）→ 放行
    const enough = ['## 本章必写场景', ...Array.from({ length: 7 }, (_, i) => `- 场景${i + 1}：要点`)]
        .join('\n');
    const ok = await outline2.execute({ action: 'save_chapter', book: '细纲容量书', chapter: 3, outline: `${enough}\n` }, exec);
    assert.equal(ok.action, 'save_chapter');

    // strict 下：无段自由文本直接驳回（容量门禁/契约指标不能被静默旁路）
    await assert.rejects(
        () => outline2.execute({ action: 'save_chapter', book: '细纲容量书', chapter: 2, outline: '第2章：来客。出场：测试角色。' }, exec),
        /outlineContract=strict：细纲必须带/,
    );

    // strict 下「有段但解析不出条目」（空段）：格式教学驳回。注意散文行会被 parseScenes
    // 当成 1 个「场景」（标题=整行），真机配置下会先被容量门禁接住（480 < 2000）——
    // 两条防线各管一段，这里用低下限书覆盖格式教学分支。
    await tool('novel_project').execute({ action: 'init', book: '契约段格式书', title: '契约段格式书' }, exec);
    await assert.rejects(
        () => tool('novel_outline').execute({
            action: 'save_chapter', book: '契约段格式书', chapter: 1,
            outline: '## 本章必写场景\n\n',
        }, exec),
        /解析不出条目/,
    );

    // warn 档（存量旧书缺省）：自由文本不拒稿，但 note 指路 + 审计留痕
    await setOutlineContract('细纲容量书', 'warn');
    const free = await outline2.execute({ action: 'save_chapter', book: '细纲容量书', chapter: 2, outline: '第2章：来客。出场：测试角色。' }, exec);
    assert.equal(free.chapter, 2);
    assert.match(free.note ?? '', /建议补一段/, 'warn 档要告诉模型为什么补段');
    const auditText = fs.readFileSync(path.join(root, '细纲容量书', '.novel', 'audit.jsonl'), 'utf8');
    assert.ok(auditText.includes('outline/no_contract_section'), 'warn 档留痕：无段保存必须进审计');
});

test('★ E3 语言基因卡：建卡单独注入；角色说出口的禁忌词被抓出、叙述提及不算', async () => {
    const character = tool('novel_character');
    const briefing = tool('novel_briefing');
    const audit = tool('novel_audit');

    const saved = await character.execute({
        action: 'save', book: '示例书', name: '测试角色',
        card: '外在：拾骨人，寡言。隐性欲望：查清师父死因。',
        voice: '句长|短句为主，很少超过12字\n逻辑|先做后说\n口头禅|别急\n禁忌|香炉,风口\n动作|敲刀柄',
    }, exec);
    assert.ok(saved.voiceFields.length >= 4, `语言基因卡字段要落盘，实际 ${saved.voiceFields.length}`);

    const bf = await briefing.execute({ book: '示例书', chapter: 2 }, exec);
    assert.ok(bf.rendered.includes('说话方式'), '★ 语言基因卡要单独注入成区块（混在人物卡里会被滑过去）');
    assert.equal(bf.voiceCount, 1, '契约里的出场人物有卡就注入');

    const a = await audit.execute({ book: '示例书', chapter: 1, voice: true }, exec);
    // 边界口径（0.20.x）：台词内「别站在风口上」= 角色真说出口 → 抓；
    // 叙述里的「按进香炉」只是物件被提及（短语前紧贴汉字），不算说错话。
    assert.equal(a.voiceResult.errors, 1, '台词内的禁忌词要被抓，且叙述提及不得误报');
    assert.ok(a.voiceResult.issues[0].message.includes('风口'), '抓到的必须是台词里的那个词');
    assert.equal(a.voiceResult.issues.some((i) => i.code === 'voice-taboo'), true);

    const listed = await character.execute({ action: 'list', book: '示例书' }, exec);
    assert.ok(listed.voiced.includes('测试角色'), 'list 要能看到谁建了语言基因卡');
});


/** 第3章专用正文：与 CLEAN_CHAPTER 无重合，含禁词「储物戒指」、无引号、无钩子。 */
const CLEAN_CHAPTER_B = [
    '午后日头偏西，镇口那家米铺已经上了板。他从板缝里往里看了一眼，柜台后没人，只有一只猫趴在算盘上。',
    '',
    '街面上还剩两三个摊子没收。卖炭的老头蹲在墙根下，用火镰敲着石头，火星溅到鞋面上也不在意。他在摊前停下，摸出几枚铜板换了一小袋盐。',
    '',
    '巷子深处传来磨刀的声音，一长一短，很慢。他顺着声音走过去，看见一个瘦高的人坐在小凳上，脚边摆着一只木盆，盆里的水浑得像泥汤。',
    '',
    '那人抬起头笑了一下，嘴唇动了动。他没有听清，只觉得后颈起了一层细密的汗。他摸了摸怀里，那枚储物戒指还在。',
    '',
    '他没有再往前走，转身出了巷子，朝镇外走去。天色还亮着，路上的影子拉得很长。',
    '',
    '镇外的坡上有一片矮松，风过时沙沙响，像有很多人在低声说话。他找了块石头坐下，把盐袋放在脚边，抬头看云。',
    '',
    '云走得慢，一层压着一层。他坐了很久，直到日头完全落到山后，坡下的镇子亮起零星的灯。',
].join('\n');

// ── 第四批：F1 九阶段 / E2 熔断 / C4 平台审稿 / C5 敏感自查 ─────────────────

test('★ F1 九阶段：入场条件由代码判，越级拦得住、force 放行记 skipped', async () => {
    const project = tool('novel_project');
    await project.execute({ action: 'init', book: '阶段测试书', title: '阶段测试书', logline: '一个拾骨人查师父的死因。' }, exec);

    // 看板：新书停在 topic；写作阶段入场条件是代码判的，缺什么要能列出来
    const board0 = await project.execute({ action: 'phase', book: '阶段测试书' }, exec);
    assert.equal(board0.stage, 'topic');
    assert.equal(board0.phases.length, 9);
    const w0 = board0.phases.find((x) => x.phase === 'writing');
    assert.equal(w0.entryOk, false);
    assert.ok(w0.missing.length >= 1, '★ 缺什么必须说出来，不能只回一个 false');

    // 越级进 writing：拦（大纲/细纲/正文全缺）
    await assert.rejects(
        () => project.execute({ action: 'phase', book: '阶段测试书', stage: 'writing' }, exec),
        /入场条件未满足/,
    );

    // force 放行 → 落 stage + 前置阶段记 skipped + PhaseReport 记缺口
    const forced = await project.execute({ action: 'phase', book: '阶段测试书', stage: 'writing', force: true }, exec);
    assert.equal(forced.stage, 'writing');
    assert.equal(forced.forced, true);
    const meta = JSON.parse(fs.readFileSync(path.join(root, '阶段测试书', 'novel.json'), 'utf8'));
    assert.equal(meta.phases.topic.status, 'skipped', '★ 越级时前置阶段记 skipped —— 跳阶段这件事必须可审计');
    assert.equal(meta.phases.writing.status, 'approved');
    assert.ok(meta.phases.writing.report.errorCount >= 1, 'PhaseReport 记下 force 时的缺口数');

    // 补齐设定（世界书条目）→ 条件齐了就不用 force
    await tool('novel_worldbook').execute(
        { action: 'add', book: '阶段测试书', id: 'W1', keywords: '乱葬岗', content: '城西乱葬岗的红泥带石灰。' }, exec,
    );
    const ok = await project.execute({ action: 'phase', book: '阶段测试书', stage: 'setting' }, exec);
    assert.equal(ok.forced, false, '入场条件满足时应直接进入，不该记 forced');
    assert.equal(ok.stage, 'setting');

    // 旧名兼容：set_stage 'planning' → topic
    const legacy = await project.execute({ action: 'set_stage', book: '阶段测试书', stage: 'planning' }, exec);
    assert.equal(legacy.stage, 'topic', '旧五阶段名照旧可用，老数据零迁移');
});

test('★ phase 动作回显归一后的阶段 id（旧别名入参不许原样吐回）', async () => {
    // P2 回归钉：入参给旧别名 planning，盘上落的是归一 id topic、审计行记的也是 topic——
    // 修前返回体却回显 args.stage 原值（planning），于是「回执说 planning、盘上是 topic」
    // 两处对不上，模型据此判断会走错。
    const project = tool('novel_project');
    await project.execute({ action: 'init', book: '归一回显书', title: '归一回显书', logline: '测试阶段回显。' }, exec);
    const r = await project.execute({ action: 'phase', book: '归一回显书', stage: 'planning', force: true }, exec);
    assert.equal(r.stage, 'topic', '★ 回执 stage 必须是归一 id，不是入参别名');
    const meta = JSON.parse(fs.readFileSync(path.join(root, '归一回显书', 'novel.json'), 'utf8'));
    assert.equal(meta.stage, 'topic', '落库值与回执必须同源');
});

test('★ E2 熔断：同章连续被驳回 3 次即拒写；重批细纲可解除', async () => {
    const project = tool('novel_project');
    const outline = tool('novel_outline');
    const write = tool('novel_write_chapter');
    const metaPath = path.join(root, '熔断测试书', 'novel.json');

    await project.execute({ action: 'init', book: '熔断测试书', title: '熔断测试书', logline: '测试熔断用。' }, exec);
    await outline.execute({
        action: 'save_chapter', book: '熔断测试书', chapter: 1,
        outline: '## 本章必写场景\n- 义庄夜谈：测试角色与来客在义庄对谈，揭开空棺一事。\n\n## 本章禁止偏离项\n- 禁止使用「香炉」\n',
    }, exec);
    await outline.execute({ action: 'approve', book: '熔断测试书', chapter: 1 }, exec);

    const args = { book: '熔断测试书', chapter: 1, title: '雨夜来客', content: GOOD_CHAPTER, summary: '测试角色夜会来客，得知义庄空棺。' };

    // 连续 3 次被细纲禁项驳回（GOOD_CHAPTER 里写了「香炉」）
    for (let i = 1; i <= 3; i += 1) {
        await assert.rejects(() => write.execute({ ...args }, exec), /细纲禁项被违反/, '第 ' + i + ' 次应被拦');
        const m = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        assert.equal(m.gateFailures['1'], i, '★ 驳回计数必须落盘（否则熔断永远数不满）');
    }

    // 第 4 次：熔断——连门禁都不跑，直接拒写，并给出解除路径
    await assert.rejects(() => write.execute({ ...args }, exec), /熔断/, '★ 连续 3 次后必须熔断，逼回去改设定');
    const m2 = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.equal(m2.stage, 'topic', '熔断期间阶段没有推进');
    assert.equal(m2.chapters['1'], undefined, '熔断期间没有落盘任何正文');

    // 解耦验证：熔断不认 force——即便 force:true 也照样拒写（某完结本教训：force 反复硬写绕过熔断）
    // 闸门收紧 A：force 走用户通道（userCommit，committedBy:'user'，skipBreaker 默认 false）——熔断仍拦
    await assert.rejects(() => userCommit({ ...args, force: true }), /熔断/, '★ 熔断不认 force：force:true 也照样拒写');

    // 解除通道：重批细纲（去掉禁项）→ 计数清零 → 写得进去
    await outline.execute({
        action: 'save_chapter', book: '熔断测试书', chapter: 1,
        outline: '## 本章必写场景\n- 义庄夜谈：测试角色与来客在义庄对谈，揭开空棺一事。\n',
    }, exec);
    await outline.execute({ action: 'approve', book: '熔断测试书', chapter: 1 }, exec);

    const ok = await write.execute({ ...args }, exec);
    assert.equal(ok.version, 1);
    const m3 = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.equal(m3.gateFailures['1'], undefined, '★ 成功落盘后熔断计数清零');
    assert.equal(m3.stage, 'writing', '写章顺带把阶段推到九阶段的 writing');
});

test('★ C4/C5：平台审稿与敏感自查接进 novel_audit（可选维度，不污染默认输出）', async () => {
    const audit = tool('novel_audit');

    const plain = await audit.execute({ book: '熔断测试书', chapter: 1 }, exec);
    assert.equal(plain.platformReview, undefined, '不传 platform 就不该多算一份');
    assert.equal(plain.censorResult, undefined);

    const q = await audit.execute({ book: '熔断测试书', chapter: 1, platform: 'qidian' }, exec);
    assert.equal(q.platformReview.platform, 'qidian');
    assert.equal(q.platformReview.name, '起点');
    assert.ok(q.platformReview.checks.length >= 5);
    assert.ok(q.platformReview.checks.some((c) => c.key === 'ending-hook'));
    assert.ok(q.platformReview.score > 0 && q.platformReview.score <= 100);

    const f = await audit.execute({ book: '熔断测试书', chapter: 1, platform: 'fanqie' }, exec);
    assert.equal(f.platformReview.name, '番茄');
    assert.ok(f.platformReview.checks.some((c) => c.key === 'first-1k-thrill' || c.key === 'suffering-duration'));

    const c = await audit.execute({ book: '熔断测试书', chapter: 1, censor: true, exempt: 'feudal' }, exec);
    assert.equal(c.censorResult.level, 'clean');
    assert.deepEqual(c.censorResult.categories, []);

    await assert.rejects(
        () => audit.execute({ book: '熔断测试书', chapter: 1, platform: '未知平台' }, exec),
        /未知平台/,
    );
});

// ── G1 长篇检索（第五批）：走真实工具注册，覆盖 build → query → 幂等 → 派生物可重建 ──
// 这条链是「零依赖 + 中文自切分」唯一端到端证据：batch5 单测只覆盖纯函数，
// sqlite/FTS5 那一层（node:sqlite + fts5 + 二元切分入库）只有这里真跑。
test('★ G1 长篇检索：build 建索引 → query 按记忆碎片找回 → 索引可删可重建', async () => {
    const project = tool('novel_project');
    const outline = tool('novel_outline');
    const write = tool('novel_write_chapter');
    const search = tool('novel_search');

    const BOOK = '检索试点书';
    await project.execute({ action: 'init', book: BOOK, title: BOOK }, exec);

    // 两章刻意用**不同**词汇分布，好验证「碎片 → 章」的指向性
    const CH1 = [
        '林一把斗笠的系带解开，随手搁在码头的石阶上。风灯在桅杆之间摇晃，把江面照成一条条抖动的碎金。他数着远处的更鼓，一声，两声，直到夜风把他的衣角掀起来，又落下。',
        '他等的人没有来。倒是江心有艘乌篷船悄悄靠了岸，船头立着个戴斗笠的身影，一动不动地望了他许久，像是在确认什么。岸上的纤夫收工了，绳索在石桩上勒出细响。',
        '「你是林一？」那人终于开口。林一没有应声，只是把袖中的短刃往里收了半寸。脚下的石阶被夜露浸得发滑，他退半步，靴底碾过一粒碎石。',
        '他把斗笠檐往下压了压，遮住半张脸。江风穿过桅杆，带起一阵铁锈味，那是上游船坞里新补的船板在滴桐油。远处有狗吠，吠了两声，很快又停了。',
        '他忽然想起师父临走前那句没头没尾的话，说这一带的水底下埋着不该埋的东西。那时他只当是醉话，如今站在码头上，竟也觉着江风里带着一股散不去的腥气。',
    ].join('\n\n');
    const CH2 = [
        '天亮时雾散了，义庄的后墙塌了个角。林一蹲在被雨水泡软的泥土里，翻出三口空棺材，棺盖上的漆皮一碰就掉，露出底下发黑的木纹。',
        '棺底刻着同样的记号——一枚被划掉的铜钱。这记号他见过，在三年前师父失踪的那一夜，也在师父留下的那本残卷的最后一页。',
        '他把记号描在纸上，折好塞进衣襟。远处传来更鼓，一声闷响，惊起满树的寒鸦，扑棱棱地掠过青灰的屋顶，落向西边的乱葬岗。',
        '义庄的门框上还挂着去年的白幡，布边烂成流苏。林一站起身拍了拍膝上的泥，回头望了一眼那三口棺材，心里那点疑惑像水渍一样慢慢洇开。',
        '他把那页纸对着天光又看了一遍。笔迹是他自己的，可他怎么也想不起来是什么时候描下的——昨夜他分明早早睡下了，连窗纸都没揭过，更不曾点灯。',
    ].join('\n\n');

    for (const n of [1, 2]) {
        await outline.execute({ action: 'save_chapter', book: BOOK, chapter: n, outline: `## 本章必写场景\n1. 试点场景${n}\n` }, exec);
        await outline.execute({ action: 'approve', book: BOOK, chapter: n }, exec);
    }
    await write.execute({ book: BOOK, chapter: 1, title: '码头夜会', content: CH1, summary: '林一夜会神秘人', cast: '林一' }, exec);
    await write.execute({ book: BOOK, chapter: 2, title: '义庄空棺', content: CH2, summary: '发现空棺与记号', cast: '林一' }, exec);

    const built = await search.execute({ action: 'build', book: BOOK }, exec);
    if (built.degraded) {
        // 运行时没有 node:sqlite：检索整体退化为关键词匹配（设计红线，不报错）
        const r = await search.execute({ action: 'query', book: BOOK, q: '斗笠' }, exec);
        assert.equal(r.degraded, true);
        assert.equal(r.mode, 'substring');
        assert.ok(r.hits.length >= 1, '降级路径也要能把段落找回来');
        return;
    }

    assert.equal(built.scanned, 2, '两章都应被扫入索引');
    assert.ok(built.chunks >= 2, `两章至少切出两块，实际 ${built.chunks}`);
    assert.equal(built.chapters, 2);

    // ★ 索引必须落在 书/.novel/index.db —— 跟着书走，删书即删索引
    const indexPath = path.join(root, BOOK, '.novel', 'index.db');
    assert.ok(fs.existsSync(indexPath), `索引文件必须落盘在 ${path.relative(root, indexPath)}`);

    // ★ 核心断言：查询是**记忆碎片**「戴斗笠的人」，正文里的原文是「戴斗笠的身影」——
    //   字面不完全重合，靠二元切分才召得回（这正是 FTS5 默认分词器做不到的那件事）
    const r1 = await search.execute({ action: 'query', book: BOOK, q: '戴斗笠的人' }, exec);
    assert.ok(r1.hits.length >= 1, '记忆碎片必须能召回（这是 G1 的全部意义）');
    assert.equal(r1.hits[0].chapter, 1, '「戴斗笠的人」应指向码头夜会那章');
    assert.ok(r1.hits[0].hitRatio >= 0.75, `命中比例应较高，实际 ${r1.hits[0].hitRatio}`);
    assert.equal(r1.degraded, false);

    // 换一个碎片 → 指向第二章
    const r2 = await search.execute({ action: 'query', book: BOOK, q: '义庄空棺材' }, exec);
    assert.ok(r2.hits.some((h) => h.chapter === 2), '「义庄空棺材」应命中第二章');
    assert.ok(r2.hits[0].hitRatio > 0);

    // 没命中不抛错，且给出可操作的召回建议
    const r3 = await search.execute({ action: 'query', book: BOOK, q: '赛博朋克霓虹灯' }, exec);
    assert.equal(r3.hits.length, 0, '无关查询不该硬凑命中');
    assert.ok(r3.notes.some((n) => n.includes('min_hit')), '未命中要提示怎么调召回');

    // ★ 增量：内容没动 → 一块都不重写（指纹判等）
    const again = await search.execute({ action: 'build', book: BOOK }, exec);
    assert.equal(again.added, 0, '未改动的块不得重复入索引');
    assert.equal(again.updated, 0);
    assert.equal(again.chunks, built.chunks);

    // ★ 派生物可重建：直接删掉索引库，重跑 build 应得到一模一样的块数
    const { openIndex, indexStats } = await import('../lib/retrieval.js');
    const opened = await openIndex(indexPath);
    const before = indexStats(opened.db).chunks;
    opened.db.close();
    fs.rmSync(indexPath);
    const rebuilt = await search.execute({ action: 'build', book: BOOK }, exec);
    assert.equal(rebuilt.chunks, before, '索引删了重跑即得——它只是派生物，不是真相来源');

    // status 看得到索引概览
    const st = await search.execute({ action: 'status', book: BOOK }, exec);
    assert.equal(st.degraded, false);
    assert.equal(st.chapters, 2);
    assert.equal(st.chunks, before);
});

// 真机事故（2026-10-12，headless 写章会话）：`novel_search query` 每次都
// `returned invalid output: "value.hits[0].tags" must be a string` —— 未打标块的 tags
// 归一成 null 后被 spread 带进输出，宿主 lossless 校验整次拒收。后果不是"报错"这么简单：
// 简报与纪律都写着「回溯用 novel_search 摘录」，这条路一调就断，模型只能退回整章 read
// （in_tok 爆掉的那条路）。所以这里用**宿主真校验器**过一遍带命中的 query 输出。
test('★ 检索命中的输出必须过宿主真校验器（未打标块不得带 tags:null）', async () => {
    const { validateJsonSchemaValue } = await import('@deepseek-ai/dsh-tools');
    const project = tool('novel_project');
    const outline = tool('novel_outline');
    const write = tool('novel_write_chapter');
    const search = tool('novel_search');
    // 自带夹具：不依赖别的小用例建过的书（用例顺序一改就互相踩，本文件末尾就有过这种事故）
    const BOOK = '检索校验书';
    await project.execute({ action: 'init', book: BOOK, title: BOOK }, exec);
    await outline.execute({ action: 'save_chapter', book: BOOK, chapter: 1, outline: '## 本章必写场景\n1. 码头斗笠\n' }, exec);
    await outline.execute({ action: 'approve', book: BOOK, chapter: 1 }, exec);
    await write.execute({ book: BOOK, chapter: 1, title: '码头', summary: '林一夜会斗笠人', cast: '林一', content: [
        '林一把斗笠的系带解开，随手搁在码头的石阶上。风灯在桅杆之间摇晃，把江面照成一条条抖动的碎金。他数着远处的更鼓，一声，两声，直到夜风把他的衣角掀起来，又落下。',
        '他等的人没有来。倒是江心有艘乌篷船悄悄靠了岸，船头立着个戴斗笠的身影，一动不动地望了他许久，像是在确认什么。岸上的纤夫收工了，绳索在石桩上勒出细响。',
        '「你是林一？」那人终于开口。林一没有应声，只是把袖中的短刃往里收了半寸。脚下的石阶被夜露浸得发滑，他退半步，靴底碾过一粒碎石。',
        '他把斗笠檐往下压了压，遮住半张脸。江风穿过桅杆，带起一阵铁锈味，那是上游船坞里新补的船板在滴桐油。远处有狗吠，吠了两声，很快又停了。',
        '他忽然想起师父临走前那句没头没尾的话，说这一带的水底下埋着不该埋的东西。那时他只当是醉话，如今站在码头上，竟也觉着江风里带着一股散不去的腥气。',
    ].join('\n\n') }, exec);

    const built = await search.execute({ action: 'build', book: BOOK }, exec);
    if (built.degraded) { console.log('  （本运行时无 sqlite，跳过真校验器用例）'); return; }
    const v = await search.execute({ action: 'query', book: BOOK, q: '戴斗笠的人' }, exec);
    assert.ok(v.hits.length > 0, '前置：必须拿到非空命中（空命中测不到这条 bug）');
    const violations = validateJsonSchemaValue(search.output.schema, v);
    assert.deepEqual(violations, [],
        `query 输出被宿主校验器判违规：${violations.join('；')}`
        + `｜hits 数=${v.hits.length}`
        + `｜score 各条=${v.hits.map((h) => `${String(h.score)}:${Number.isFinite(h.score)}`).join(' , ')}`
        + `｜hitRatio 各条=${v.hits.map((h) => `${String(h.hitRatio)}:${Number.isFinite(h.hitRatio)}`).join(' , ')}`);
    // 没打过标 → mode 必须是 lexical（旧实现把 null 当「有标签」，谎报 hybrid）
    assert.equal(v.mode, 'lexical', '未打标块不得让 mode 谎报 hybrid');
    assert.ok(v.hits.every((h) => h.tags === undefined), 'hits 里要么带非空 string 标签，要么根本没这个键');
    // 同族雷（用例跑出来才发现的）：bm25 能给 ±Infinity、空分母能给 NaN，
    // 宿主一律判 "must be a finite JSON number" 整次拒收——纯符号查询必须给干净的空结果。
    const symbolOnly = await search.execute({ action: 'query', book: BOOK, q: '！！！' }, exec);
    assert.ok(Array.isArray(symbolOnly.hits), '纯符号查询必须返回结构化结果');
    assert.deepEqual(validateJsonSchemaValue(search.output.schema, symbolOnly), [],
        '纯符号查询的输出不得被宿主校验器判违规');
    assert.ok(v.hits.every((h) => Number.isFinite(h.score) && Number.isFinite(h.hitRatio)
        && !Object.is(h.score, -0) && !Object.is(h.hitRatio, -0)),
        'score / hitRatio 必须是 JSON 安全的有限数（-0 也不行：宿主按 JSON 规范拒收）');

    // 同族第三处：library analyze 的数值输出直接进工具结果（round 曾是半颗雷——
    // 有 finite 守卫、没 -0 归一；修正后与 style/audit 一样统一走 json-numbers 的
    // finiteOr）。analyze 走书库独立命名空间，不碰上面的书。铸类收口必须过宿主真校验器。
    const library = tool('novel_library');
    await library.execute({
        action: 'import', title: '校验书库书',
        text: '第1章 起\n他推门进来。"来了？"她没有回头。\n\n第2章 承\n门外没有脚步声。灯自己灭了一盏。',
    }, exec);
    const an = await library.execute({ action: 'analyze', title: '校验书库书' }, exec);
    assert.deepEqual(validateJsonSchemaValue(library.output.schema, an), [],
        'library analyze 的数值输出必须过宿主真校验器（round 的 -0 半守卫就在这条路径上）');
    // 清场：书库索引是本文件共享夹具，后面的 G2 用例断言「书库初始为空」——
    // 自己的夹具自己收（delete 只移索引不删原文；这条纪律在用例顺序上踩过一次）。
    await library.execute({ action: 'delete', title: '校验书库书' }, exec);
});

// 纪律让模型「用 novel_search 摘录代替整章 read」，但这句只在索引跟得上时成立：
// 索引缺章 → 召不回 → 模型退回捞正文（真机 in_tok 13 万级就是这么来的）。
// 所以写章落盘后自动增量建索引，简报再把「落后多少章」如实说出来。
// 本用例只造自己的书，不碰「示例书」的累积账本状态。
test('★ 索引自动续建：落盘后不 build 就能召回；索引被删时简报警告、build 后自愈', async () => {
    const project = tool('novel_project');
    const outline = tool('novel_outline');
    const write = tool('novel_write_chapter');
    const search = tool('novel_search');
    const briefing = tool('novel_briefing');

    const BOOK = '自动索引书';
    await project.execute({ action: 'init', book: BOOK, title: BOOK }, exec);
    await outline.execute({ action: 'save_chapter', book: BOOK, chapter: 1, outline: '## 本章必写场景\n1. 石阶上的斗笠\n' }, exec);
    await outline.execute({ action: 'approve', book: BOOK, chapter: 1 }, exec);
    const CH = [
        '林一把斗笠的系带解开，随手搁在码头的石阶上。风灯在桅杆之间摇晃，把江面照成一条条抖动的碎金。他数着远处的更鼓，一声，两声，直到夜风把他的衣角掀起来，又落下。',
        '他等的人没有来。倒是江心有艘乌篷船悄悄靠了岸，船头立着个戴斗笠的身影，一动不动地望了他许久，像是在确认什么。岸上的纤夫收工了，绳索在石桩上勒出细响。',
        '「你是林一？」那人终于开口。林一没有应声，只是把袖中的短刃往里收了半寸。脚下的石阶被夜露浸得发滑，他退半步，靴底碾过一粒碎石。',
        '远处有狗吠，吠了两声，很快又停了。他忽然想起师父临走前那句没头没尾的话：这一带的水底下埋着不该埋的东西。那时他只当是醉话。',
        '如今站在码头上，他才觉出江风里那股散不去的腥气是从哪里来的——上游船坞新补的船板在滴桐油，而桐油底下压着的是别的什么。',
    ].join('\n\n');

    const saved = await write.execute({ book: BOOK, chapter: 1, title: '码头', content: CH, summary: '林一夜会斗笠人', cast: '林一' }, exec);
    // ① 落盘回执必须把索引实况说出来（成功与降级都不许沉默）
    assert.ok(typeof saved.indexNote === 'string' && saved.indexNote !== '', 'indexNote 必须可见（静默失败=检索悄悄断掉）');
    // 只允许**运行时能力**这一种早退（没有 node:sqlite / 后端不给真实路径）。
    // 绝不能写成「凡未更新就 return」——那会把「自动续建根本没跑」也吞成绿（红绿验证时抓到过）。
    if (/sqlite|真实路径|目录创建失败/i.test(saved.indexNote)) {
        assert.ok(saved.indexNote.includes('novel_search build'), '降级时要指路 build');
        return;
    }
    assert.ok(saved.indexNote.includes('已续建'), `落盘后必须自动续建索引，实得：${saved.indexNote}`);

    // ② 没手动 build 过也能召回（这才是「不必靠自觉」的证据）
    const hit = await search.execute({ action: 'query', book: BOOK, q: '戴斗笠的身影' }, exec);
    assert.equal(hit.degraded, false);
    assert.ok(hit.hits.some((h) => h.chapter === 1), '新章必须立刻可检索（自动续建没生效）');

    // ③ 索引在场 → 简报不许有落后告警
    const fresh = await briefing.execute({ book: BOOK, chapter: 2 }, exec);
    assert.ok(!fresh.warnings.some((w) => w.includes('检索索引')), `索引新鲜时不该告警，实得：${fresh.warnings.join('；')}`);

    // ④ 索引被删（派生物，用户随时可删）→ 简报必须点名，且给的是 build 而不是整章读
    fs.unlinkSync(path.join(root, BOOK, '.novel', 'index.db'));
    const stale = await briefing.execute({ book: BOOK, chapter: 2 }, exec);
    const warn = stale.warnings.find((w) => w.includes('检索索引'));
    assert.ok(warn, '索引缺失/落后必须告警——否则模型只会自己去整章读');
    assert.ok(warn.includes('build'), '告警要给出可操作出口（先 build 再摘录）');

    // ⑤ 手动 build 后自愈
    const rebuilt = await search.execute({ action: 'build', book: BOOK }, exec);
    assert.equal(rebuilt.degraded, false);
    const healed = await briefing.execute({ book: BOOK, chapter: 2 }, exec);
    assert.ok(!healed.warnings.some((w) => w.includes('检索索引')), 'build 之后告警必须消失');

    // ⑥ 增量不许误伤别章：只收第 2 章，第 1 章的块必须还在
    await outline.execute({ action: 'save_chapter', book: BOOK, chapter: 2, outline: '## 本章必写场景\n1. 义庄清点\n' }, exec);
    await outline.execute({ action: 'approve', book: BOOK, chapter: 2 }, exec);
    const CH2 = [
        '天亮时雾散了，义庄的后墙塌了个角。林一蹲在被雨水泡软的泥土里，翻出三口空棺材，棺盖上的漆皮一碰就掉，露出底下发黑的木纹。',
        '棺底刻着同样的记号——一枚被划掉的铜钱。这记号他见过，在三年前师父失踪的那一夜，也在师父留下的那本残卷的最后一页。',
        '他把记号描在纸上，折好塞进衣襟。远处传来更鼓，一声闷响，惊起满树的寒鸦，扑棱棱地掠过青灰的屋顶，落向西边的乱葬岗。',
        '义庄的门框上还挂着去年的白幡，布边烂成流苏。林一站起身拍了拍膝上的泥，回头望了一眼那三口棺材，心里那点疑惑像水渍一样慢慢洇开。',
        '他把那页纸对着天光又看了一遍。笔迹是他自己的，可他怎么也想不起来是什么时候描下的——昨夜他分明早早睡下了，连窗纸都没揭过，更不曾点灯。',
    ].join('\n\n');
    const saved2 = await write.execute({ book: BOOK, chapter: 2, title: '义庄', content: CH2, summary: '空棺记号', cast: '林一' }, exec);
    assert.ok(saved2.indexNote.includes('第2章'), '回执要点名本次续建的是哪一章');
    const st2 = await search.execute({ action: 'status', book: BOOK }, exec);
    assert.equal(st2.chapters, 2, '增量续建后两章都应在库（只收本章不得清掉别章）');
    const back1 = await search.execute({ action: 'query', book: BOOK, q: '乌篷船 斗笠' }, exec);
    assert.ok(back1.hits.some((h) => h.chapter === 1), '第 1 章的块必须还在——增量不许变成全量清理');
});

// ⚠️ 下面两条依赖前面用例累积的账本状态（「示例书」第1章 城南义庄 → 第2章 城西），
//    所以必须留在文件末尾；在中间插用例会改掉它们的输入。

test('★ B2 账本时点推演：status_at 看「当时的值」，timeline 看演化线', async () => {
    const book = '示例书';
    const at1 = await tool('novel_ledger').execute({ action: 'status_at', book, at: 1 }, exec);
    assert.deepEqual(at1.facts.map((f) => f.entity).sort(), ['布鞋', '测试角色'], '第1章快照=当章为止落账的全部实体');
    assert.equal(at1.facts.find((f) => f.key === '位置').value, '城南义庄', '第1章时人在义庄');
    assert.deepEqual(at1.timeline, [], 'status_at 不回 timeline');

    const at2 = await tool('novel_ledger').execute({ action: 'status_at', book, at: 2, entity: '测试角色' }, exec);
    assert.equal(at2.facts.length, 1, '实体过滤只留测试角色');
    assert.equal(at2.facts[0].value, '城西', '第2章才换到城西');
    assert.equal(at2.facts[0].chapter, 2, '带出该值从哪一章起生效');

    // 核心区别：query 只给「最新值」。写第 80 章时要回溯第 1 章的状态，只有 status_at 做得到
    const q = await tool('novel_ledger').execute({ action: 'query', book, entity: '测试角色' }, exec);
    assert.equal(q.facts.find((f) => f.key === '位置').value, '城西');
    assert.equal(at1.facts.find((f) => f.key === '位置').value, '城南义庄', '同一份账本，两个时点两个答案');

    const tl = await tool('novel_ledger').execute({ action: 'timeline', book, entity: '测试角色' }, exec);
    assert.deepEqual(tl.timeline.map((r) => r.chapter), [1, 2], '演化线按章升序');
    assert.deepEqual(tl.timeline.map((r) => r.value), ['城南义庄', '城西']);
    assert.deepEqual(tl.facts, [], 'timeline 不回 facts');

    await assert.rejects(() => tool('novel_ledger').execute({ action: 'status_at', book, entity: '测试角色' }, exec), /at/);
    await assert.rejects(() => tool('novel_ledger').execute({ action: 'timeline', book }, exec), /entity/);
});

test('★ B2 死后状态变更（账本级）：死亡后的新状态被一致性校验揪出', async () => {
    const book = '示例书';
    await tool('novel_ledger').execute({ action: 'update', book, chapter: 1, updates: '陈九|状态|阵亡' }, exec);
    await tool('novel_ledger').execute({ action: 'update', book, chapter: 2, updates: '陈九|境界|金丹' }, exec);

    const aud = await tool('novel_audit').execute({ book, chapter: 1, continuity: true }, exec);
    const hit = aud.continuityResult.issues.find((i) => i.code === 'posthumous-change');
    assert.ok(hit, '死亡后账本又记新状态 → 必须报出（B1 的名字扫描抓不到这条）');
    assert.equal(hit.severity, 'warning', '可能是遗物/传闻/闪回，故 warning 而非 error');
    assert.ok(hit.where.includes('陈九'));

    // 只有死亡记录、没有任何后续状态变更 → 不误报
    await tool('novel_ledger').execute({ action: 'update', book, chapter: 2, updates: '陆昭|状态|阵亡' }, exec);
    const aud2 = await tool('novel_audit').execute({ book, chapter: 1, continuity: true }, exec);
    assert.ok(
        !aud2.continuityResult.issues.some((i) => i.code === 'posthumous-change' && i.where.includes('陆昭')),
        '同章死亡且无后续变更 → 不误报',
    );
});

test('★ G2 书库：导入饲料 → 拆结构 → 与本书并排 → 只移索引不删原文', async () => {
    const lib = tool('novel_library');
    const FEED = [
        '第一章 雪夜',
        '雪落了一夜。',
        '「你来了。」林一说。',
        '「来了。」那人答。',
        '青铜古灯在案上跳了一下，火苗歪向门口，像在指路。',
        '',
        '第二章 铜灯',
        '青铜古灯又亮了一次，火苗这次没有歪。',
        '「灯里有东西。」林一说。',
        '他没有说完。窗外忽然传来一声闷响——',
        '',
        '第三章 长夜',
        '青铜古灯熄了，屋子里只剩呼吸声。他数着自己的心跳，一颗，两颗，三颗。',
        '「谁。」他说。',
        '「我。」门外有人应。',
    ].join('\n');

    assert.deepEqual((await lib.execute({ action: 'list' }, exec)).entries, [], '书库初始为空');

    // 导入（text 通道）；原文必须真的落盘，否则 analyze 无从谈起
    const imported = await lib.execute({ action: 'import', title: '对标样本', text: FEED }, exec);
    assert.equal(imported.entries[0].chapters, 3);
    assert.ok(imported.entries[0].chars > 0);
    assert.equal(fs.existsSync(path.join(root, '书库', '对标样本', '原文.txt')), true);

    assert.deepEqual(
        (await lib.execute({ action: 'list' }, exec)).entries.map((e) => e.title),
        ['对标样本'],
    );
    await assert.rejects(
        () => lib.execute({ action: 'import', title: '对标样本', text: FEED }, exec),
        /已有/,
        '同名不得覆盖——饲料删错了没法找回，宁可让用户显式 delete',
    );

    // analyze：结构画像（零 token，纯本地）
    const an = await lib.execute({ action: 'analyze', id: '对标样本' }, exec);
    assert.equal(an.report.chapters, 3);
    assert.ok(an.report.dialogueRatio > 0, '有对白必须算出对话密度');
    assert.equal(an.report.hookRate, 0.333);
    assert.equal(an.report.topPhrases[0].term, '青铜古灯');
    assert.equal(an.compare, undefined, '没给 compare_book 就不出对比');
    assert.ok(an.note.includes('对标样本'));

    // 与本书并排：这才是「拆书」的用处——数字对着看
    const cmp = await lib.execute({ action: 'analyze', id: '对标样本', compare_book: '示例书' }, exec);
    assert.equal(cmp.compare.length, 9);
    assert.ok(cmp.compare.some((r) => r.label === '章末钩子率'));
    assert.ok(cmp.compare.every((r) => typeof r.mine === 'string' && typeof r.theirs === 'string'));

    // read：分章概览
    const rd = await lib.execute({ action: 'read', id: '对标样本', from: 2, to: 3 }, exec);
    assert.deepEqual(rd.chapters.map((c) => c.n), [2, 3]);
    assert.ok(rd.chapters[0].excerpt.length <= 200);
    await assert.rejects(() => lib.execute({ action: 'read', id: '对标样本', from: 9 }, exec), /读不到/);
    await assert.rejects(() => lib.execute({ action: 'analyze', id: '不存在的书' }, exec), /书库里没有/);

    // delete：有意软删除（宿主有 deleteFile，这里刻意不物理删）→ 只移索引，原文保留（返回里必须说清楚）
    const del = await lib.execute({ action: 'delete', id: '对标样本' }, exec);
    assert.deepEqual(del.entries, []);
    assert.ok(del.note.includes('保留原文') && del.note.includes('手工删除'), '必须说明原文被有意保留、且给出彻底清除的办法');
    assert.equal(fs.existsSync(path.join(root, '书库', '对标样本', '原文.txt')), true, 'delete 不得删原文');
});

// ── 真机会话事故回归：novel_scene 恒 invalid output（13 次全军覆没）──
// 根因：normalizeContract 产出 updatedAt，output schema 没声明 → 宿主
// additionalProperties:false 直接拒收。schema 补字段 + 出口盖章双保险。

test('★ novel_scene 输出 schema 必须声明 updatedAt（contract 与 contracts[] 两处）', () => {
    const scene = tool('novel_scene');
    const contractProps = scene.output.schema.properties.contract.properties;
    assert.ok(contractProps.updatedAt !== undefined, 'contract 的 schema 缺 updatedAt');
    const itemProps = scene.output.schema.properties.contracts.items.properties;
    assert.ok(itemProps.updatedAt !== undefined, 'contracts[] 条目的 schema 缺 updatedAt');
});

test('★ 存量契约缺 updatedAt（旧版数据）：出口盖章成 string，不漏 null', async () => {
    const scene = tool('novel_scene');
    const cPath = path.join(root, '示例书', '设定', '场景契约.json');
    assert.ok(fs.existsSync(cPath), '前置：B3 测试已落盘契约');
    const legacy = JSON.parse(fs.readFileSync(cPath, 'utf8'));
    delete legacy['2'].updatedAt;
    fs.writeFileSync(cPath, JSON.stringify(legacy));

    const got = await scene.execute({ action: 'get', book: '示例书', chapter: 2 }, exec);
    assert.equal(typeof got.contract.updatedAt, 'string', 'get 出口 updatedAt 必须是 string');
    const listed = await scene.execute({ action: 'list', book: '示例书' }, exec);
    for (const c of listed.contracts) assert.equal(typeof c.updatedAt, 'string', 'list 出口同样盖章');
});

// ── 全工具×全 action 输出契约护栏 ──────────────────────────────────────
// 背景（0.13.5 复盘）：scene 的 updatedAt、propose list 的 title/reason/preview、
// project set_stage 的 render 崩溃——三个同类事故全部落在「测试只调 execute、
// 不验 schema/render」的盲区里。本护栏把宿主**真校验器**（validateJsonSchemaValue，
// 与宿主拒收 INVALID_TOOL_OUTPUT 的同一套实现）铺到每个工具的每个 action 上：
// execute 成功返回 → 输出必须过 output.schema → output.render 必须不抛。
// 业务性抛错（缺前置数据等）记为 skip 不算失败——护栏拦的是「成功了但不合法」。

test('★ 全工具×全 action：真校验器验证输出 + render 冒烟', async () => {
    assert.equal(hasSdk, true, '缺宿主 SDK symlink：先 npm run setup-dev');
    const { validateJsonSchemaValue } = await import('@deepseek-ai/dsh-tools');

    const A = '输出契约自检书';
    await tool('novel_project').execute({ action: 'init', book: A, genre: '测试', logline: '护栏专用，用后即弃' }, exec);

    // [工具名, action, args]；顺序即状态构建顺序（先建内容，后跑读侧）
    const matrix = [
        ['novel_project', 'status', { action: 'status', book: A }],
        ['novel_project', 'phase', { action: 'phase', book: A }],
        ['novel_project', 'set_stage', { action: 'set_stage', book: A, stage: 'character' }],
        ['novel_project', 'repair', { action: 'repair', book: A }],
        ['novel_project', 'check', { action: 'check', book: A }],
        // 回退事务两动作（lib/rollback-tx.js）：to=1 在只有 1 章的 book A 上 skip（业务性抛错，
        // 护栏允许）；rollback_cancel 读到空 journal → canceled:false 真过 schema 校验器。
        // 两行都进 coveredSet，满足 novel_project 枚举全覆盖的硬断言。
        ['novel_project', 'rollback', { action: 'rollback', book: A, to: 1 }],
        ['novel_project', 'rollback_cancel', { action: 'rollback_cancel', book: A }],
        ['novel_project', 'promise', { action: 'promise', book: A }],
        // 承诺书修订历史三动作（#4）：写两版造出 v1 → 看历史 → 回退，回执走真 schema 校验器
        ['novel_project', 'promise', { action: 'promise', book: A, promise: '# 承诺书\n- 可核验条款：测试|自检词|1' }],
        ['novel_project', 'promise', { action: 'promise', book: A, promise: '# 承诺书\n- 可核验条款：测试|自检词|1（改后）' }],
        ['novel_project', 'promise_revisions', { action: 'promise_revisions', book: A }],
        ['novel_project', 'promise_restore', { action: 'promise_restore', book: A, v: 1 }],
        // 护栏自动派生 / 偏好 / 平台 / 字数 / 副书 init（覆盖 novel_project 全部 action 枚举）
        ['novel_project', 'guardrail_seed', { action: 'guardrail_seed', book: A }],
        ['novel_project', 'preference', { action: 'preference', book: A, preference: '自检用偏好', confirmed: true }],
        ['novel_project', 'platform', { action: 'platform', book: A, platform: 'qidian' }],
        ['novel_project', 'chars', { action: 'chars', book: A, chars: '2500-3500' }],
        // P1/P4 雪花法：logline 改 + 5 句摘要改（advisory 报告下游细纲对齐，只读不落债）
        ['novel_project', 'logline_update', { action: 'logline_update', book: A, logline: '一个少年为了复仇踏上了旅程。' }],
        ['novel_project', 'synopsis_update', { action: 'synopsis_update', book: A, synopsis: '主角：墨\n目标：复仇\n阻碍：旧敌\n代价：失去所爱\n结局：归于平静' }],
        ['novel_project', 'init', { action: 'init', book: '自检副书', genre: '测试' }],
        ['novel_project', 'promise_template', { action: 'promise_template', book: A, force: true }],
        // 书稿状态快照 + 回收站（备份/列表/恢复/回收站三动作；恢复用不存在的 id 走业务性 skip）
        ['novel_project', 'backup', { action: 'backup', book: A, tag: '自检' }],
        ['novel_project', 'backups', { action: 'backups', book: A }],
        ['novel_project', 'backup_restore', { action: 'backup_restore', book: A, backupId: 'b_missing' }],
        ['novel_project', 'trash', { action: 'trash', book: A }],
        ['novel_project', 'trash_restore', { action: 'trash_restore', book: A, backupId: 't_missing' }],
        ['novel_project', 'trash_purge', { action: 'trash_purge', book: A }],
        // promise_review 需要模型引擎（本桩缺席）→ 业务性 skip，但必须在覆盖集里
        ['novel_project', 'promise_review', { action: 'promise_review', book: A }],
        ['novel_outline', 'save_book', { action: 'save_book', book: A, outline: '# 全书大纲\n自检用大纲' }],
        // P5 锚点改写留痕：二次 save_book 整体换血（题材词群替换 + 自申报词）→
        // 回执的 anchorDiff/note 走一遍真 schema 校验器（首写那次不带键，这里才带）
        ['novel_outline', 'save_book', { action: 'save_book', book: A, outline: '**修订说明**：自检锚点改写。\n# 全书大纲\n另一套卷段，换血用。' }],
        ['novel_outline', 'save_chapter', { action: 'save_chapter', book: A, chapter: 1, outline: '# 第1章细纲\n- 场景：自检场景' }],
        ['novel_outline', 'approve', { action: 'approve', book: A, chapter: 1 }],
        // 对齐报告 + 大纲修订历史两动作（H-1：outline_revisions/outline_restore 回执的
        // next/v 曾漏声明 output.schema → 真机执行成功却被 INVALID_TOOL_OUTPUT 拒收）
        ['novel_outline', 'align', { action: 'align', book: A, chapter: 1 }],
        ['novel_outline', 'outline_revisions', { action: 'outline_revisions', book: A }],
        ['novel_outline', 'outline_restore', { action: 'outline_restore', book: A, v: 1 }],
        // 细纲留痕视图（账本/outline-log.json 的只读面；紧凑/带全文/full 全走真 schema 校验器）
        ['novel_outline', 'outline_log', { action: 'outline_log', book: A }],
        ['novel_outline', 'outline_log', { action: 'outline_log', book: A, chapter: 1, full: true }],
        // 长线战略层六动作（lib/strategy.js）：查题材/平台模板 → 空书先出骨架 → 完整蓝图 save →
        // 复核 → 批准 → 复盘；strategy/template/review 三段输出走真 schema 校验器
        ['novel_outline', 'strategy_template', { action: 'strategy_template', book: A, total_chapters: 60 }],
        ['novel_outline', 'strategy_backfill', { action: 'strategy_backfill', book: A }],
        ['novel_outline', 'strategy_save', {
            action: 'strategy_save', book: A,
            strategy: JSON.stringify({
                totalChapters: 60,
                ending: '主角能否在不成为新魔头的前提下终结乱世',
                volumes: [
                    { name: '卷一·山门', from: 1, to: 30, goal: '立足山门', opponent: '执法堂', map: '青石镇', payoffType: '打脸立威', climax: '大比夺魁', protagonistFrom: '怯懦', protagonistTo: '敢担事' },
                    { name: '卷二·郡城', from: 31, to: 60, goal: '郡城扬名', opponent: '郡守府', map: '郡城', payoffType: '以弱胜强', climax: '夜斩郡守', protagonistFrom: '敢担事', protagonistTo: '有担当的领袖' },
                ],
                arcTargets: [{ character: '测者甲', dimension: '心境', from: '怯懦', to: '无畏', volume: '卷二·郡城' }],
                rhythm: { climaxEvery: 5, maxFlatRun: 6 },
            }),
        }],
        ['novel_outline', 'strategy_check', { action: 'strategy_check', book: A }],
        ['novel_outline', 'strategy_approve', { action: 'strategy_approve', book: A }],
        ['novel_outline', 'strategy_review', { action: 'strategy_review', book: A }],
        ['novel_character', 'save', { action: 'save', book: A, name: '测者甲', card: '外在底色：自检用人物卡' }],
        ['novel_character', 'list', { action: 'list', book: A }],
        // v1.7.1 的 voice_repair 从没进过任何测试（12 个「测试文本里从不出现」的动作之一）
        ['novel_character', 'voice_repair', { action: 'voice_repair', book: A }],
        ['novel_glossary', 'add', { action: 'add', book: A, term: '自检词', definition: '自检定义' }],
        ['novel_glossary', 'list', { action: 'list', book: A }],
        ['novel_glossary', 'remove', { action: 'remove', book: A, term: '自检词' }],
        ['novel_worldbook', 'add', { action: 'add', book: A, id: '自检设定', keywords: '自检', content: '自检世界书条目' }],
        ['novel_worldbook', 'list', { action: 'list', book: A }],
        ['novel_worldbook', 'update', { action: 'update', book: A, id: '自检设定', content: '自检世界书条目（更新）' }],
        // 双键门槛条目：selective:true + 主键 + 次级键（新参数走一遍真 schema 校验器）
        ['novel_worldbook', 'add', { action: 'add', book: A, id: '自检双键', keywords: '自检主键', secondaryKeywords: '自检次键', selective: true, content: '自检双键设定' }],
        ['novel_worldbook', 'update', { action: 'update', book: A, id: '自检双键', selective: false, secondaryKeywords: '' }],
        ['novel_worldbook', 'export', { action: 'export', book: A }],
        // 批量导入（payload 行式/自由文本 → parseWorldbookImport，errors 走真校验器）
        ['novel_worldbook', 'import', { action: 'import', book: A, payload: '自检导入设定|自检关键词|批量导入的设定内容' }],
        // 酒馆只读导入（世界书/预设/角色卡）：默认预览不落盘，回执 tavern 走真校验器
        ['novel_worldbook', 'import_tavern', { action: 'import_tavern', book: A, payload: '{"entries":{"0":{"key":["自检酒馆"],"content":"来自酒馆的自检设定"}}}' }],
        ['novel_worldbook', 'remove', { action: 'remove', book: A, id: '自检设定' }],
        ['novel_worldbook', 'remove', { action: 'remove', book: A, id: '自检双键' }],
        // 世界规则台账四动作（设定域 × 冲突优先级：report-only，简报带「世界设定纪律」段）
        ['novel_worldbook', 'rules', { action: 'rules', book: A }],
        ['novel_worldbook', 'rules_add', { action: 'rules_add', book: A, payload: '地理|行政区划|郡县制|无改动|史实优先' }],
        // 词汇禁区行式（P4）：第 2 格「禁止」分流成 kind=forbiddenWords 行——
        // 后续 rules 回执走 kind/forbiddenWords 两个可选 schema 键（真校验器验形状）
        ['novel_worldbook', 'rules_add', { action: 'rules_add', book: A, payload: '历史|禁止|平粜,户房' }],
        ['novel_worldbook', 'rules', { action: 'rules', book: A }],
        ['novel_worldbook', 'rules_check', { action: 'rules_check', book: A, chapter: 1 }],
        ['novel_worldbook', 'rules_remove', { action: 'rules_remove', book: A, payload: '地理' }],
        ['novel_scene', 'save', { action: 'save', book: A, chapter: 1, scene: '自检场景', participants: '测者甲' }],
        ['novel_scene', 'get', { action: 'get', book: A, chapter: 1 }],
        ['novel_scene', 'list', { action: 'list', book: A }],
        // delete 走真通道：给第 2 章建一份契约再删它（不存在的章号删除 = 业务性抛错，也计覆盖）
        ['novel_scene', 'save', { action: 'save', book: A, chapter: 2, scene: '待删场景', participants: '测者甲' }],
        ['novel_scene', 'delete', { action: 'delete', book: A, chapter: 2 }],
        // 关系账本四动作（「A|B|维度|值」行式；chapter 1 = maxWritten+1 合法）
        ['novel_relation', 'update', { action: 'update', book: A, chapter: 1, updates: '测者甲|测者乙|立场|盟友|自检' }],
        ['novel_relation', 'query', { action: 'query', book: A, a: '测者甲' }],
        ['novel_relation', 'status_at', { action: 'status_at', book: A, at: 1 }],
        ['novel_relation', 'timeline', { action: 'timeline', book: A, a: '测者甲', b: '测者乙', relation: '立场' }],
        // 弧线账本四动作（「人物|维度|值[|趋势]」行式；读数随章推进的推进记录）
        ['novel_arc', 'update', { action: 'update', book: A, chapter: 1, updates: '测者甲|信任度|40|up|自检' }],
        ['novel_arc', 'query', { action: 'query', book: A, character: '测者甲' }],
        ['novel_arc', 'status_at', { action: 'status_at', book: A, at: 1 }],
        ['novel_arc', 'diagnose', { action: 'diagnose', book: A }],
        ['novel_ledger', 'update', { action: 'update', book: A, chapter: 1, updates: '测者甲|境界|练气一层' }],
        ['novel_ledger', 'query', { action: 'query', book: A, entity: '测者甲' }],
        ['novel_ledger', 'status_at', { action: 'status_at', book: A, at: 1 }],
        ['novel_ledger', 'timeline', { action: 'timeline', book: A, entity: '测者甲' }],
        ['novel_ledger', 'foreshadow_setup', { action: 'foreshadow_setup', book: A, chapter: 1, setup: '自检伏笔', plan: 2 }],
        ['novel_ledger', 'list', { action: 'list', book: A }],
        ['novel_ledger', 'cognition', { action: 'cognition', book: A }],
        // v1.7.1 新动作（10 个）此前全部不可达：payoff 分支漏了 action 判断，后面整段成了死代码
        ['novel_ledger', 'pledge_setup', { action: 'pledge_setup', book: A, chapter: 1, kind: 'deadline', statement: '三天内交出族谱', deadlineChapter: 3, subject: '测者甲' }],
        ['novel_ledger', 'pledge_replan', { action: 'pledge_replan', book: A, id: 'P1', deadlineChapter: 5 }],
        ['novel_ledger', 'pledge_resolve', { action: 'pledge_resolve', book: A, id: 'P1', status: 'kept' }],
        ['novel_ledger', 'pledge_list', { action: 'pledge_list', book: A }],
        ['novel_ledger', 'sample_add', { action: 'sample_add', book: A, sampleContent: '他把灯芯拨亮一点，火苗在铜罩里晃了晃，影子也跟着摇。这一段是自检用的样稿正文，长度足够过掉四十字的下限。' }],
        ['novel_ledger', 'sample_allow', { action: 'sample_allow', book: A, sampleId: 'S1' }],
        ['novel_ledger', 'sample_list', { action: 'sample_list', book: A }],
        ['novel_ledger', 'sample_prompt', { action: 'sample_prompt', book: A, samplePurpose: 'revise' }],
        ['novel_ledger', 'sample_revoke', { action: 'sample_revoke', book: A, sampleId: 'S1' }],
        ['novel_ledger', 'sample_remove', { action: 'sample_remove', book: A, sampleId: 'S1' }],
        // 情感节拍卡两动作（写前规划本章情感弧线：一章一张卡，简报带出「本章情感弧线」段）
        ['novel_ledger', 'beat_set', { action: 'beat_set', book: A, chapter: 1, beatOverallArc: '压抑→爆发→释然', beatBeats: '祠堂对峙|压抑|读者紧绷|主角隐忍' }],
        ['novel_ledger', 'beat_list', { action: 'beat_list', book: A, chapter: 1 }],
        ['novel_write_chapter', null, { book: A, chapter: 1, title: '自检第一章', content: GOOD_CHAPTER, cast: '测者甲', summary: '自检用一章' }],
        // 进度阶梯五动作（书级「随进度演进的线」：规划式先排后验，逾期/停滞确定性点名）。
        // 放在写章之后——ladder_reach 实绩必须落在已写章节上（未写章会拒收）。
        ['novel_ledger', 'ladder_add', { action: 'ladder_add', book: A, ladder: '力量线|筑基|10|突破后登账\n力量线|金丹|30|渡劫后登账' }],
        ['novel_ledger', 'ladder_reach', { action: 'ladder_reach', book: A, ladderLine: '力量线', ladderRung: 10, chapter: 1 }],
        ['novel_ledger', 'ladder_check', { action: 'ladder_check', book: A, at: 5 }],
        ['novel_ledger', 'ladder_list', { action: 'ladder_list', book: A, ladderLine: '力量线' }],
        ['novel_ledger', 'ladder_remove', { action: 'ladder_remove', book: A, ladder: '力量线' }],
        // canon 锁定三动作（作者钉死设定：写章提交链确定性比对，AI 不能静默改 canon）
        ['novel_ledger', 'canon_lock', { action: 'canon_lock', book: A, canon: '沈九|境界|斗师|第12章确立|12' }],
        ['novel_ledger', 'canon_list', { action: 'canon_list', book: A }],
        ['novel_ledger', 'canon_unlock', { action: 'canon_unlock', book: A, canon: '沈九|境界' }],
        // 门禁豁免三动作（lib/waivers.js，只豁免 warning 类；waiver_add 顺带把台账落盘，
        // list/remove 走真 schema 校验器）
        ['novel_ledger', 'waiver_add', { action: 'waiver_add', book: A, waiver: 'stale-state|沈九·境界|自检豁免' }],
        ['novel_ledger', 'waiver_list', { action: 'waiver_list', book: A }],
        ['novel_ledger', 'waiver_remove', { action: 'waiver_remove', book: A, waiver: 'stale-state|沈九·境界' }],
        // 回收证据校验：自检正文不含「自检伏笔」——非 force 必须被拒（下面单测覆盖），
        // 这里用 force 走通 schema/render 通道
        ['novel_ledger', 'foreshadow_payoff', { action: 'foreshadow_payoff', book: A, chapter: 1, id: 'F1', force: true }],
        ['novel_style', 'build', { action: 'build', book: A }],
        ['novel_style', 'check', { action: 'check', book: A, chapter: 1 }],
        // 书级质量债 + 零模型全书静态体检（check 只读不落债：伏笔超期/活跃上限、契约超期、弧线停走、台账脏行）
        ['novel_quality', 'view', { action: 'view', book: A }],
        ['novel_quality', 'check', { action: 'check', book: A }],
        // settle 无债路径也走真校验器（有债路径在 quality-debt.test.mjs；模型面 hard 拒绝在其用例里钉）
        ['novel_quality', 'settle', { action: 'settle', book: A, chapter: 1 }],
        // 文风白名单三动作（登记「这是我，别拦」的写法，去 AI 味扫描前掩码用）
        ['novel_style', 'whitelist', { action: 'whitelist', book: A }],
        ['novel_style', 'whitelist_add', { action: 'whitelist_add', book: A, text: '他抬了抬眼皮' }],
        ['novel_style', 'whitelist_remove', { action: 'whitelist_remove', book: A, text: '他抬了抬眼皮' }],
        // 书级写法规则三动作（「禁止/风险/鼓励」写法规矩：noai 扫描确定性计数 + 简报纪律位）
        ['novel_style', 'rules', { action: 'rules', book: A }],
        ['novel_style', 'rules_add', { action: 'rules_add', book: A, text: '禁嘴角|forbidden|high|嘴角勾起,眼神深邃|改用具体动作' }],
        ['novel_style', 'rules_remove', { action: 'rules_remove', book: A, text: '禁嘴角' }],
        ['novel_search', 'build', { action: 'build', book: A }],
        ['novel_search', 'status', { action: 'status', book: A }],
        ['novel_search', 'query', { action: 'query', book: A, q: '自检' }],
        // annotate 依赖旁路引擎（本桩缺席）→ 业务性抛错计入覆盖（与 promise_review 同口径）
        ['novel_search', 'annotate', { action: 'annotate', book: A }],
        ['novel_library', 'import', { action: 'import', title: '自检饲料', text: '第一章 试\n\n正文内容。' }],
        ['novel_library', 'list', { action: 'list' }],
        ['novel_library', 'read', { action: 'read', title: '自检饲料' }],
        ['novel_library', 'analyze', { action: 'analyze', title: '自检饲料' }],
        // semantic 拆书依赖旁路引擎（本桩缺席）→ 业务性抛错计入覆盖
        ['novel_library', 'semantic', { action: 'semantic', title: '自检饲料' }],
        ['novel_library', 'delete', { action: 'delete', title: '自检饲料' }],
        ['novel_import', 'preview', { action: 'preview', book: '自检导入书', title: '自检导入书', text: '第一章 试\n\n正文内容。' }],
        // import 真建书 + backfill（A 无已写章 → generated 0，回执走真校验器）
        ['novel_import', 'import', { action: 'import', book: '自检导入书', title: '自检导入书', text: '第一章 试\n\n正文内容。' }],
        ['novel_import', 'backfill', { action: 'backfill', book: A }],
        ['novel_audit', null, { book: A, chapter: 1 }],
        ['novel_briefing', null, { book: A, chapter: 1 }],
        ['novel_diagnose', null, { book: A }],
        ['novel_polish', 'analyze', { action: 'analyze', book: A, chapter: 1 }],
        // submit（润色提案登记）：走提案制落盘（rewrite-guard 对无改动稿的判定一并过校验器）
        ['novel_polish', 'submit', { action: 'submit', book: A, chapter: 1, content: GOOD_CHAPTER.replace('咳嗽', '咳了两声'), reason: '自检润色提案' }],
        ['novel_propose', 'propose', { action: 'propose', book: A, chapter: 1, content: GOOD_CHAPTER.replace('咳嗽', '咳嗽了两声'), reason: '自检提案' }],
        ['novel_propose', 'list', { action: 'list', book: A }],
        ['novel_export', null, { book: A, format: 'md' }],
    ];

    const validated = [], skipped = [];
    // 声明了 action 的工具的全部枚举值 → 矩阵覆盖集（供末尾的「无遗漏」断言用）
    const coveredSet = new Set(matrix.filter(([, a]) => a !== null).map(([n, a]) => `${n}.${a}`));
    for (const [name, action, args] of matrix) {
        const t = tool(name);
        assert.ok(t.output?.schema, `${name} 缺 output.schema 声明`);
        let value;
        try {
            value = await t.execute(args, exec);
        } catch (error) {
            skipped.push(`${name}${action ? '.' + action : ''}（${String(error.message).slice(0, 60)}）`);
            continue;
        }
        const violations = validateJsonSchemaValue(t.output.schema, value);
        assert.deepEqual(violations, [], `${name}.${action ?? '(单路径)'} 输出违反自身 output.schema：${JSON.stringify(violations).slice(0, 300)}`);
        if (typeof t.output?.render === 'function') {
            // render 的返回契约是「宿主能吃的内容块」（字符串或结构化对象），
            // 护栏只保证不抛——S2（set_stage 读 undefined.length 崩）就死在这一步
            assert.doesNotThrow(() => t.output.render(args, value), `${name}.${action ?? '(单路径)'} render 抛错`);
        }
        validated.push(`${name}.${action ?? '*'}`);
    }
    // 护栏不能静默退化成全 skip：一旦大面积跳过说明夹具坏了，必须当场报出来
    assert.ok(validated.length >= 35, `覆盖塌方：只验证了 ${validated.length} 个 action（skip ${skipped.length}）——检查夹具状态`);
    assert.ok(!skipped.some((s) => s.startsWith('novel_propose.list')), `novel_propose list 不允许 skip——它是 S1 事故的当事 action`);

    // 矩阵与「工具参数里声明的 action 枚举」必须严丝合缝：漏一个 action 就等于漏一条输出
    // 契约（v1.7.1 的 10 个新动作 + foreshadow_payoff 就是这样从测试里消失的；
    // 2026-12 的 outline_revisions/outline_restore 又漏了一次——回执 next/v 没声明 schema，
    // 真机 INVALID_TOOL_OUTPUT，全绿测试却没拦住）。2026-12 收口：**全部带 action 枚举的
    // 工具**进 MUST_COVER（此前的 4 工具清单之外有 19 个 action 不在强制覆盖内，另案清
    // 的「OPEN 清单」已经清完）；新工具注册时天然进清单（扫 ctx._registered），不会再漏。
    const MUST_COVER = [
        'novel_ledger', 'novel_character', 'novel_outline', 'novel_project',
        'novel_relation', 'novel_arc', 'novel_worldbook', 'novel_scene',
        'novel_quality', 'novel_noai_scan', 'novel_import', 'novel_clone_project',
        'novel_polish', 'novel_search', 'novel_library', 'novel_extract',
    ];
    const missing = [];
    for (const t of ctx._registered) {
        if (!MUST_COVER.includes(t.name)) continue;
        const actions = t.parameters?.properties?.action?.enum ?? [];
        for (const a of actions) {
            if (!coveredSet.has(`${t.name}.${a}`)) missing.push(`${t.name}.${a}`);
        }
    }
    assert.deepEqual(missing, [], `这些 action 声明了却从未进入矩阵（输出契约无人守护）：${missing.join('、')}`);
});

// ── 伏笔回收证据链（v1.7.1）：章号闸 / 正文缺失 / 判据强度 ────────────────

test('★ foreshadow_payoff 证据链：未写章节被拒、正文缺失要 force、无关正文被拒', async () => {
    const book = '证据链书';
    await tool('novel_project').execute({ action: 'init', book, title: book, genre: '悬疑' }, exec);
    await setOutlineContract(book, 'warn');
    await tool('novel_outline').execute({ action: 'save_chapter', book, chapter: 1, outline: '第1章：夜巡义庄。出场：守夜人。' }, exec);
    await tool('novel_outline').execute({ action: 'approve', book, chapter: 1 }, exec);
    // 正文里真的出现了「青铜灯」，供回收证据命中
    const content = `他把青铜灯的灯芯拨亮，灯罩上积了一层灰。\n\n${NO_HOOK_CHAPTER}`;
    await tool('novel_write_chapter').execute({ book, chapter: 1, title: '夜巡', content, summary: '夜巡义庄。', cast: '守夜人' }, exec);
    const ledger = tool('novel_ledger');
    await ledger.execute({ action: 'foreshadow_setup', book, chapter: 1, setup: '青铜灯的灯芯', plan: 2 }, exec); // F1
    await ledger.execute({ action: 'foreshadow_setup', book, chapter: 1, setup: '阴沉木匣' }, exec);            // F2
    await ledger.execute({ action: 'foreshadow_setup', book, chapter: 1, setup: '阴沉木匣' }, exec);            // F3
    await ledger.execute({ action: 'foreshadow_setup', book, chapter: 1, setup: '青铜灯的灯芯' }, exec);        // F4

    // ① 章号闸：指向全书还没写到的第 2 章 → 拒绝（旧实现无正文即豁免，等于整道闸可绕）
    await assert.rejects(
        () => ledger.execute({ action: 'foreshadow_payoff', book, chapter: 2, id: 'F3' }, exec),
        /尚未写/,
        '回收章没写就必须拒绝',
    );
    // ② 正文里真写了伏笔 → 放行
    const ok = await ledger.execute({ action: 'foreshadow_payoff', book, chapter: 1, id: 'F1' }, exec);
    assert.equal(ok.changed.payoffChapter, 1);
    // ③ 无关正文（不含「阴沉木匣」的任何 ≥3 字/双 2 字证据）→ 拒绝
    await assert.rejects(
        () => ledger.execute({ action: 'foreshadow_payoff', book, chapter: 1, id: 'F2' }, exec),
        /关键词证据/,
    );
    // ④ 索引里有第 1 章但正文文件被删 → 不再静默豁免，必须 force
    const meta = JSON.parse(fs.readFileSync(path.join(root, book, 'novel.json'), 'utf8'));
    fs.unlinkSync(path.join(root, book, '正文', path.basename(meta.chapters['1'].path)));
    await assert.rejects(
        () => ledger.execute({ action: 'foreshadow_payoff', book, chapter: 1, id: 'F4' }, exec),
        /没有正文/,
    );
    const forced = await ledger.execute({ action: 'foreshadow_payoff', book, chapter: 1, id: 'F4', force: true }, exec);
    assert.equal(forced.changed.payoffChapter, 1, 'force 放行（纯补录/暗回收）');
});

// ── v1.7.1 接线：简报读 pledges/samples，润色 analyze 带样稿 ──────────────

test('★ 接线：写章简报注入契约到期提醒与样稿；润色 analyze 注入 revise 样稿', async () => {
    const book = '接线书';
    await tool('novel_project').execute({ action: 'init', book, title: book, genre: '悬疑' }, exec);
    await setOutlineContract(book, 'warn');
    await tool('novel_outline').execute({ action: 'save_book', book, outline: '# 全书大纲\n自检用大纲' }, exec);
    await tool('novel_outline').execute({ action: 'save_chapter', book, chapter: 1, outline: '第1章：夜巡义庄。出场：守夜人。' }, exec);
    await tool('novel_outline').execute({ action: 'approve', book, chapter: 1 }, exec);
    await tool('novel_write_chapter').execute({
        book, chapter: 1, title: '夜巡', content: NO_HOOK_CHAPTER, summary: '夜巡义庄。', cast: '守夜人',
    }, exec);
    await tool('novel_ledger').execute({
        action: 'pledge_setup', book, chapter: 1, kind: 'deadline', statement: '天亮前交出账册', deadlineChapter: 2, subject: '守夜人',
    }, exec);
    await tool('novel_ledger').execute({
        action: 'sample_add', book, sampleContent: '他把灯芯拨亮一点，火苗在铜罩里晃了晃，影子也跟着摇。屋子静得能听见灰落下来的声音。',
    }, exec);
    await tool('novel_ledger').execute({ action: 'sample_allow', book, sampleId: 'S1' }, exec);

    // 写第 2 章前的简报：契约「第2章到期」必须在动笔前就点名
    const briefing = await tool('novel_briefing').execute({ book, chapter: 2 }, exec);
    const sec = briefing.sections.find((s) => s.name.includes('叙事契约'));
    assert.ok(sec, `简报缺契约段：${briefing.sections.map((s) => s.name).join('/')}`);
    assert.ok(sec.content.includes('P1') && sec.content.includes('天亮前交出账册'), '契约正文要进简报');
    assert.ok(/到期/.test(sec.content), '本章到期必须在动笔前可见');
    const sampleSec = briefing.sections.find((s) => s.name.includes('样稿'));
    assert.ok(sampleSec, '样稿段必须进简报（否则 sample_allow 等于没接上）');
    assert.ok(sampleSec.content.includes('火苗在铜罩里晃了晃'), '样稿正文要进注入段');
    assert.ok(/不得引入样稿/.test(sampleSec.content), '边界纪律必须同段给出');

    // 润色侧：analyze 返回 revise 边界样稿，模型改写时才有本书标尺
    const pz = await tool('novel_polish').execute({ action: 'analyze', book, chapter: 1 }, exec);
    assert.ok(typeof pz.samplePrompt === 'string' && pz.samplePrompt.includes('火苗在铜罩里晃了晃'), '润色 analyze 必须带样稿');
});

// ── P4a：落盘后的审计写失败不得拖垂整章 ────────────────────────────────

const AUDIT_CHAPTER = [
    '陆昭把族谱摊在长案上，指腹顺着墨迹一行行往下走。祠堂的灯芯爆了个火星，他也没抬头。',
    '',
    '「这一页不对。」他说。',
    '',
    '从曾祖到祖父，名讳、生卒、葬地，笔笔工整。独独第七行下面空出一线毛边，像被人撕走后又被草草粘回。',
    '',
    '守祠的老头提着灯笼进来，看见他手里的册子，脚步在门槛上停了一瞬。',
    '',
    '「少爷，天黑了。」老头把灯搁在案角，灯焰歪了歪，「族谱不是给您对账用的。」',
    '',
    '陆昭笑了一下，把册子合上，压在手掌底下。',
    '',
    '「那它是给谁用的？」',
    '',
    '老头没有答。他袖口沾着新泥，颜色不对——不是后山那种黄的，是河滩上发灰的青泥。',
    '',
    '他把灯芯拨亮，重新把册子从第一行走了一遍。墨色新旧不齐，第七行那处毛边的纤维还发白，撕走的时间不长，也许就在昨夜。',
    '',
    '陆昭盯着那点泥，忽然觉得第七行空出来的位置，正好能写下一个人的名字。',
].join('\n');

test('★ 落盘成功后的 saved 审计写失败：整章不得被报成失败（假阴性会诱导出重复版本）', async () => {
    const B = '审计断链书';
    await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '悬疑', logline: '族谱少了一行' }, exec);
    await setOutlineContract(B, 'warn'); // 本用例只关心审计断链，不关心细纲格式
    await tool('novel_outline').execute({
        action: 'save_chapter', book: B, chapter: 1,
        outline: '第1章：祠堂对账。出场：陆昭。事件：族谱第七行被撕走（伏笔：河滩青泥）。',
    }, exec);
    await tool('novel_outline').execute({ action: 'approve', book: B, chapter: 1 }, exec);

    // 只拦最后一行是 write_chapter/saved 的那一次追加 —— 前面的门禁/账本审计照常落盘
    const realWrite = ctx.fs.writeText.bind(ctx.fs);
    let tripped = 0;
    ctx.fs.writeText = async (target, content, intent) => {
        const lastLine = String(content).trimEnd().split('\n').pop() ?? '';
        if (String(target?.targetKey ?? '').endsWith('audit.jsonl') && lastLine.includes('write_chapter/saved')) {
            tripped += 1;
            const error = new Error('FS_STALE_VERSION: 审计并发冲突（测试注入）');
            error.code = 'FS_STALE_VERSION';
            throw error;
        }
        return realWrite(target, content, intent);
    };
    const warns = [];
    const realWarn = console.warn;
    console.warn = (...args) => { warns.push(args.join(' ')); };
    try {
        const r = await tool('novel_write_chapter').execute({
            book: B, chapter: 1, title: '祠堂对账', content: AUDIT_CHAPTER,
            summary: '陆昭在祠堂发现族谱第七行被撕走，守祠人袖口有河滩青泥。', cast: '陆昭',
        }, exec);
        assert.ok(tripped >= 1, '前置：这一章必须真的撞上 saved 审计写失败');
        assert.equal(r.version, 1,
            '★ 正文/账本/索引都已成功落盘 → 必须返回成功。抛错会让调用方（含批量起草）把已保存的章当失败重试，造出重复版本');
        assert.ok(fs.existsSync(path.join(root, B, '正文', '第1章-祠堂对账-v1.md')), '章节文件必须在盘上');
        assert.ok(warns.some((w) => /审计/.test(w)), '★ 静默降级不等于静默：必须留下可见警告');
    } finally {
        console.warn = realWarn;
        ctx.fs.writeText = realWrite;
    }
});

test('★ 面板 REST 存章不带 summary：novel_project status/repair 不得因 undefined 炸 lossless JSON（真机 0.13.7 复现）', async () => {
    const B = '面板存章书';
    await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '悬疑' }, exec);
    // 直接落一个「REST 形状」的章记录：面板 POST /chapters/:no 走 chapterRecord 旧版
    // 原样存 summary=undefined，JSON.stringify 落盘后 summary 键整个消失——这就是
    // 面板存过章的盘面状态，novel_project status/repair 一调即 value is not lossless JSON
    fs.mkdirSync(path.join(root, B, '正文'), { recursive: true });
    fs.writeFileSync(path.join(root, B, '正文', '第1章-第一章-v1.md'), '夜色压城，巡夜人把灯笼拧亮了一格。\n\n城门下的影子长了一寸。\n');
    const metaPath = path.join(root, B, 'novel.json');
    const novel = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    novel.chapters = { '1': {
        title: '第一章', versions: [1], files: [{ version: 1, file: `${B}/正文/第1章-第一章-v1.md` }],
        latest: 1, path: `${B}/正文/第1章-第一章-v1.md`, chars: 25, updatedAt: 't',
    } };
    fs.writeFileSync(metaPath, `${JSON.stringify(novel, null, 2)}\n`);
    // 孤儿：盘上有、索引没引用（repair 的发现通道一并验）
    fs.writeFileSync(path.join(root, B, '正文', '第1章-第一章-v9.md'), '重放失败残留。\n');

    const status = await tool('novel_project').execute({ action: 'status', book: B }, exec);
    assert.equal(status.chapters[0].summary, '',
        '★ 输出 summary 必须是字符串——undefined 会让宿主 lossless JSON 拒收整次调用');
    const repair = await tool('novel_project').execute({ action: 'repair', book: B }, exec);
    assert.equal(repair.chapters[0].summary, '', 'repair 同罪同修');
    assert.deepEqual(repair.orphanFiles, ['第1章-第一章-v9.md'], '★ 孤儿通道：盘上有、索引没引用的正文 md 必须列出来');
    assert.ok(fs.existsSync(path.join(root, B, '正文', '第1章-第一章-v9.md')), 'repair 仅报告不删除');
    // 修过的 chapterRecord：REST 再存一版（不传 summary）不得抹掉工具写下的旧 summary
    const { chapterRecord } = await import('../lib/store.js');
    const rec = chapterRecord({ summary: '工具写的梗概' }, { title: '第一章', version: 2, file: `${B}/正文/第1章-第一章-v2.md`, chars: 30 });
    assert.equal(rec.summary, '工具写的梗概', '★ REST 路径不得把旧 summary 冲掉');
    assert.equal(chapterRecord(null, { title: 'x', version: 1, file: 'f', chars: 1 }).summary, '', '全新记录缺省补空串');
});

test('★ repair 的孤儿扫描必须在对账之后：被整条移除的记录留下的正文要报出来', async () => {
    const B = 'path-only 书';
    await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '悬疑' }, exec);
    fs.mkdirSync(path.join(root, B, '正文'), { recursive: true });
    // 手工把索引改坏成「只有 path、没有 files」——repair 存在的整个前提就是盘被人工动过
    const file = `${B}/正文/第2章-断章-v1.md`;
    fs.writeFileSync(path.join(root, B, '正文', '第2章-断章-v1.md'), '这一章只剩 path 指着它。\n');
    const metaPath = path.join(root, B, 'novel.json');
    const novel = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    novel.chapters = { 2: { title: '断章', latest: 1, path: file, chars: 8, summary: '' } };
    fs.writeFileSync(metaPath, `${JSON.stringify(novel, null, 2)}\n`);

    const repair = await tool('novel_project').execute({ action: 'repair', book: B }, exec);
    assert.equal(repair.chapters.length, 0, 'files 全空的记录按对账规则被移除');
    assert.deepEqual(repair.orphanFiles, ['第2章-断章-v1.md'],
        '★ 扫描跑在对账前面时，这条记录当时还"引用"着该文件 → 漏报；顺序反过来才报得出来');
});

test('★ 孤儿清单：数组给全量，next 只列前 20 且不教用户 rm', async () => {
    const B = '孤儿成灾书';
    await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '悬疑' }, exec);
    fs.mkdirSync(path.join(root, B, '正文'), { recursive: true });
    for (let i = 1; i <= 25; i += 1) {
        fs.writeFileSync(path.join(root, B, '正文', `第${i}章-残留-v1.md`), '重放失败留下的版本稿。\n');
    }
    const repair = await tool('novel_project').execute({ action: 'repair', book: B }, exec);
    assert.equal(repair.orphanFiles.length, 25, 'orphanFiles 必须给全量（面板/调用方要能数得清）');
    assert.match(repair.next, /发现 25 个/, '文案先给总数');
    assert.match(repair.next, /另有 5 个/, '★ 只列前 20 个，其余折成计数——长书残留上百个时整份塞进返回值既烧 token 也没法读');
    assert.ok(!/\brm\b/.test(repair.next), '★ 本插件对用户文件只报告不删除，文案不得出现 rm 这种删除命令');
    assert.match(repair.next, /回收站|不删除/, '给的是"确认可弃后交给回收站"这类指引');
});

// ── 演进四方向（0.14.0）：汇报硬约束 / 反复故障体检 / 提案寿命 / 同名书身份 ──

test('★ 方向1 进度卡：novel_write_chapter 现算章数/账本/伏笔/待批提案（汇报走代码强制）', async () => {
    const B = '进度卡书';
    await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '悬疑' }, exec);
    await setOutlineContract(B, 'warn'); // 本用例只关心进度卡，不关心细纲格式
    await tool('novel_outline').execute({ action: 'save_chapter', book: B, chapter: 1, outline: '第1章：义庄盘点。出场：测试角色。' }, exec);
    await tool('novel_outline').execute({ action: 'approve', book: B, chapter: 1 }, exec);
    const w = await tool('novel_write_chapter').execute({
        book: B, chapter: 1, title: '盘点', content: GOOD_CHAPTER, summary: '盘点义庄。', cast: '测试角色',
        facts_updates: '测试角色|位置|城南义庄',
    }, exec);
    assert.equal(w.progress.chapters, 1, '总章数由工具现算');
    assert.equal(w.progress.facts, 1, '账本条数现算');
    assert.equal(w.progress.openForeshadows, 0);
    assert.equal(w.progress.pendingProposals, 0, '无待批提案必须报 0（不得自抄历史里的旧数）');
    assert.equal(w.progress.nextChapter, 2);
    assert.equal(w.progress.nextOutlineReady, false, '第2章细纲未批准 → 未就绪');
    const text = JSON.stringify(tool('novel_write_chapter').output.render({}, w));
    assert.match(text, /进度卡/, '渲染必须把进度卡交给模型（据实转述）');
    assert.match(text, /待批提案 0 条/);
    assert.match(text, /已随本次落盘送达/, '★ 交付声明必须随写章返回——到达通道是工具输出不是预设（standard 预设的会话收不到预设文案）');
    assert.match(text, /不要再调宿主 present/, '真机 85/108 次 present 拼路径失败，返回值必须明说不要再调');
    // 护栏：工具返回值只放行动指令。夹带内部调试统计（「真机 85/108 次」这类）会误导模型
    // ——它会当成「本会话」自己的经历；且随每章返回重复进上下文，纯噪声。
    assert.ok(!/真机|\d+\/\d+ 次|\d+ 次 present/.test(text), '返回值不得夹带内部调试统计数字');

    // 提一条修订提案后，下一章的进度卡必须如实报 1（唯一真相来自 novel.json，不是历史消息）
    await tool('novel_outline').execute({ action: 'save_chapter', book: B, chapter: 2, outline: '第2章：来客。出场：测试角色。' }, exec);
    await tool('novel_outline').execute({ action: 'approve', book: B, chapter: 2 }, exec);
    await tool('novel_propose').execute({
        action: 'propose', book: B, chapter: 1, content: `${GOOD_CHAPTER}\n\n她把那只鞋收进了棺材底下。`, reason: '试',
    }, exec);
    const w2 = await tool('novel_write_chapter').execute({
        book: B, chapter: 2, title: '来客', content: CH2_CONTENT, summary: '来客。', cast: '测试角色',
    }, exec);
    assert.equal(w2.progress.chapters, 2);
    assert.equal(w2.progress.pendingProposals, 1, '★ 待批提案数必须现算（面板未应用前为 1）');
});

test('★ 方向2/3 repair 体检：控制字符路径归一化 + 幽灵提案 + 数值 null 残留', async () => {
    const B = '体检书';
    await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '悬疑' }, exec);
    fs.mkdirSync(path.join(root, B, '正文'), { recursive: true });
    const good = `${B}/正文/第1章-体检-v1.md`;
    const body = '夜色压城，巡夜人把灯笼拧亮了一格。';
    fs.writeFileSync(path.join(root, B, '正文', '第1章-体检-v1.md'), `${body}\n`);
    const metaPath = path.join(root, B, 'novel.json');
    const novel = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    // (a) 路径混入 \r —— 真机「Cannot present …\r\r…/正文/…: file not found」的根因
    novel.chapters = { '1': {
        title: '体检', versions: [1], files: [{ version: 1, file: `${good}\r` }],
        latest: 1, path: `${good}\r`, chars: null, summary: '',
    } };
    // (b) 幽灵提案：索引有、文件无
    novel.proposals = [{ id: 'P9-ghost', chapter: 9, status: 'pending', createdAt: 't' }];
    fs.writeFileSync(metaPath, `${JSON.stringify(novel, null, 2)}\n`);
    // (c) 冷归档提案：文件有、索引无
    fs.mkdirSync(path.join(root, B, '.novel', 'proposals'), { recursive: true });
    fs.writeFileSync(path.join(root, B, '.novel', 'proposals', 'P1-coldfile.json'), JSON.stringify({ id: 'P1-coldfile', chapter: 1, status: 'applied' }));
    // (d) 数值错位残留（NaN→null）：文风基线数值为 null（repair 不自愈，必须报出来）
    fs.writeFileSync(path.join(root, B, '.novel', 'style-baseline.json'), JSON.stringify({
        book: B, chapters: 3, baseline: { dims: { dialogue: { mu: null, sigma: 1.2 } } }, builtAt: 't',
    }));

    const rep = await tool('novel_project').execute({ action: 'repair', book: B }, exec);
    assert.equal(rep.missing.length, 0, '★ 含 \\r 的路径必须先归一化，好章不能被判「整章丢失」误删');
    assert.equal(rep.pathIssues.length, 2, 'path 与 files[].file 两处都归一化并上报');
    const fixed = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.equal(fixed.chapters['1'].path, good, '落盘路径不得再含控制字符');
    assert.equal(fixed.chapters['1'].chars, body.length, '对账按真实正文重算 chars');
    assert.equal(typeof fixed.id, 'string', '★ 方向4：repair 给老书补稳定 id');
    assert.ok(fixed.id.startsWith('nb_'));
    assert.deepEqual(rep.missingProposals, ['P9-ghost'], '★ 索引有文件无的幽灵提案必须报出来');
    assert.deepEqual(rep.orphanProposals, ['P1-coldfile'], '文件有索引无的冷归档提案也要报');
    assert.ok(rep.stateIssues.some((x) => x.includes('文风基线') && x.includes('mu=null')),
        '★ 数值字段落成 null 的残留必须报（value is not lossless JSON 那类事故的盘面痕迹）');
});

test('★ 方向2 派生索引对账：删章后 repair 清掉索引里的幽灵块（否则检索命中「查无此文」）', async () => {
    const B = '幽灵索引书';
    await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '悬疑' }, exec);
    fs.mkdirSync(path.join(root, B, '正文'), { recursive: true });
    const c1 = '夜色压城，巡夜人把灯笼拧亮了一格。城门下的影子长了一寸，更夫敲响铜锣，一声一声数到五更。';
    const c2 = '义庄里停着三口棺材，最里面那口没盖棺。守夜人看见一只戴斗笠的影子立在墙根，袖口沾着河滩青泥。';
    fs.writeFileSync(path.join(root, B, '正文', '第1章-夜巡-v1.md'), `${c1}\n`);
    fs.writeFileSync(path.join(root, B, '正文', '第2章-义庄-v1.md'), `${c2}\n`);
    const metaPath = path.join(root, B, 'novel.json');
    const novel = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const rec = (title, file, chars) => ({ title, versions: [1], files: [{ version: 1, file }], latest: 1, path: file, chars, summary: '' });
    novel.chapters = {
        '1': rec('夜巡', `${B}/正文/第1章-夜巡-v1.md`, c1.length),
        '2': rec('义庄', `${B}/正文/第2章-义庄-v1.md`, c2.length),
    };
    fs.writeFileSync(metaPath, `${JSON.stringify(novel, null, 2)}\n`);

    const built = await tool('novel_search').execute({ action: 'build', book: B }, exec);
    if (built.degraded) return; // 运行时无 node:sqlite：索引整体退化，本用例不适用
    assert.equal(built.chapters, 2, '前置：两章都已进索引');

    // 作者删掉第 2 章（索引是派生物，不会自动感知 → 残块留存）
    novel.chapters = { '1': novel.chapters['1'] };
    fs.writeFileSync(metaPath, `${JSON.stringify(novel, null, 2)}\n`);

    const before = await tool('novel_search').execute({ action: 'query', book: B, q: '斗笠' }, exec);
    assert.equal(before.chapters, 2, '★ 删章后、repair 前索引仍是陈旧的两章（本用例的前提）');

    const rep = await tool('novel_project').execute({ action: 'repair', book: B }, exec);
    assert.deepEqual(rep.indexGhostChapters, [2], '★ 索引里有、书里已无的章号必须报出来');
    assert.ok(rep.indexRemoved >= 1, '幽灵块必须真删掉（索引是派生物，删错重跑 build 即得）');
    assert.match(rep.next, /检索索引/, '用户可见文案要点名「检索索引」，不能只给个内部码');
    assert.match(rep.next, /已不在书中|残留/, '文案要让人看懂「为什么会有这些块」');

    const status = await tool('novel_search').execute({ action: 'status', book: B }, exec);
    assert.equal(status.chapters, 1, '★ repair 之后索引只剩第 1 章（幽灵块已清干净）');
});

test('★ repair 对没建过索引的书零写副作用：不凭空 mkdir/建库，只降级说明（pruneGhostIndex create:false）', async () => {
    const B = '索引未建书';
    await tool('novel_project').execute({ action: 'init', book: B, title: B, genre: '悬疑' }, exec);
    fs.mkdirSync(path.join(root, B, '正文'), { recursive: true });
    fs.writeFileSync(path.join(root, B, '正文', '第1章-起-v1.md'), '他在码头数完第三遍风灯，才确认那只船没有回头的意思。\n');
    const metaPath = path.join(root, B, 'novel.json');
    const novel = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    novel.chapters = { '1': { title: '起', versions: [1], files: [{ version: 1, file: `${B}/正文/第1章-起-v1.md` }], latest: 1, path: `${B}/正文/第1章-起-v1.md`, chars: 30, summary: '' } };
    fs.writeFileSync(metaPath, `${JSON.stringify(novel, null, 2)}\n`);

    const indexPath = path.join(root, B, '.novel', 'index.db');
    assert.equal(fs.existsSync(indexPath), false, '前置：本书从没跑过 novel_search build');

    const rep = await tool('novel_project').execute({ action: 'repair', book: B }, exec);
    assert.match(String(rep.indexNote ?? ''), /索引尚未建立/, '★ 没索引≠故障：repair 要说清「只是还没建」，不说成对账失败');
    assert.equal(fs.existsSync(indexPath), false, '★ repair 不得凭空造出空 index.db（写副作用归 build）');
});

// ── novel skill 运行时注册（0.1.7 宿主无「插件 skills/ 目录自动发现」——文件惯例不存在）──

test('★ parseSkillFrontmatter：取 name/description，正文原样保留', async () => {
    const { parseSkillFrontmatter } = await import('../lib/skill-registration.js');
    const { attrs, body } = parseSkillFrontmatter('---\nname: novel\ndescription: 工作流指令包\n---\n\n# 正文\n第一段');
    assert.equal(attrs.name, 'novel');
    assert.equal(attrs.description, '工作流指令包');
    assert.ok(body.startsWith('# 正文'), 'frontmatter 之后是正文原文');
    const noFm = parseSkillFrontmatter('直接正文');
    assert.deepEqual(noFm.attrs, {});
    assert.equal(noFm.body, '直接正文');
});

test('★ novelSkillDefinition：从插件包内 SKILL.md 组装宿主可校验的完整定义', async () => {
    const { novelSkillDefinition } = await import('../lib/skill-registration.js');
    const d = novelSkillDefinition();
    assert.equal(d.name, 'novel');
    assert.ok(d.description.length > 0 && d.description.length <= 300, 'description 非空且不超 300');
    assert.ok(d.content.includes('小说锻炉'), '正文来自插件包内 SKILL.md');
    // 2026-12 收敛（P4）：present / 回合零前置说明 这两条是**宿主补偿类**纪律，原件已收进
    // lib/discipline.js 并默认不下发。SKILL.md 的职责变成「指路 + 工作流」，不再复述纪律正文——
    // 这里钉两件事：① SKILL.md 明确指向单一来源；② 补偿原文仍在（可配置开回），没被删丢。
    assert.ok(d.content.includes('lib/discipline.js'), 'SKILL.md 必须指明纪律的单一来源（不然读者以为技能里就是全部纪律）');
    const { DISCIPLINE_RULES, HOST_COMPENSATION_SECTIONS } = await import('../lib/discipline.js');
    assert.ok(DISCIPLINE_RULES.some((r) => r.id === 'turn-budget' && r.compensation === true),
        '回合预算纪律作为补偿条目留在单一来源里（默认不下发、可配置开回）');
    assert.ok(HOST_COMPENSATION_SECTIONS.some((s) => s.content.includes('present')),
        'present 交付纪律的原文必须仍在（不是删掉了，是默认不下发）');
    assert.match(d.source, /^plugin:/);
    assert.ok(d.path.endsWith('skills/novel/SKILL.md'));
    // 技法语料（references/*.md）随包发行，宿主靠 resourceBase 给模型注「Base directory」
    // （renderSkillContent 读它）。接错目录 → 模型照 SKILL.md 的相对链接 read 落空且静默
    // （不会报错，就是拿不到语料）。钉两条：resourceBase 真指向语料所在 skill 目录，
    // 且该目录下 references/ 真存在——接线层真能跑，不是只 grep 源码。
    assert.equal(d.resourceBase?.kind, 'directory');
    // SKILL_DIR 带尾斜杠（fileURLToPath of URL '../skills/novel/'），剥掉再比对
    const rbDir = path.normalize(d.resourceBase.path).replace(/\/+$/, '');
    assert.ok(rbDir.endsWith('skills/novel'), `resourceBase 指向 skill 目录：${rbDir}`);
    assert.ok(fs.existsSync(path.join(d.resourceBase.path, 'references')), '语料目录 references/ 必须存在');
});

test('★ registerNovelSkill：有 skills.register 就注册；服务缺席/抛错都优雅降级不抛', async () => {
    const { registerNovelSkill } = await import('../lib/skill-registration.js');
    const captured = [];
    assert.equal(registerNovelSkill({ skills: { register: (d) => captured.push(d) } }), true, '注册成功');
    assert.equal(captured.length, 1);
    assert.equal(captured[0].name, 'novel');
    assert.equal(registerNovelSkill({}), false, 'skills 服务缺席 → false 不抛');
    const warns = [];
    assert.equal(registerNovelSkill({ skills: { register: () => { throw new Error('boom'); } }, logger: { warn: (m, d) => warns.push(`${m} ${d ?? ''}`) } }), false, '注册抛错 → false 不抛');
    assert.ok(warns.join('').includes('boom'), '失败要 warn 留痕');
});

// ── 安全跟进项①：污染索引的越书路径——工具面拒读、repair 清账 ────────────────

test('★ 路径收口：rec.path 指向书目录外时工具面拒读，repair 把越书文件对账清出（跟进项①）', async () => {
    assert.equal(hasSdk, true, '缺宿主 SDK symlink：先 npm run setup-dev');
    // 书目录外的「机密」文件（仍在工作区内——fsio 读沙箱的根是工作区根）
    fs.mkdirSync(path.join(root, '外部'), { recursive: true });
    const secretPath = path.join(root, '外部', 'secret.txt');
    fs.writeFileSync(secretPath, '机密内容-绝不应出现在任何工具输出里');

    // 一本被污染的书：rec.path / files[].file 都指向书目录之外
    const B = '污染书';
    const metaPath = path.join(root, B, 'novel.json');
    fs.mkdirSync(path.join(root, B, '正文'), { recursive: true });
    fs.writeFileSync(path.join(root, B, '正文', '第1章-旧版-v1.md'), '正常版本文件也在，证明拒的不是「文件不在」。');
    fs.writeFileSync(metaPath, `${JSON.stringify({
        title: B, stage: 'chapter', cast: [], proposals: [], gateFailures: {},
        chapters: { 1: { title: '第一版', versions: [1], latest: 1, chars: 4, summary: '',
            files: [{ version: 1, file: '污染书/正文/第1章-旧版-v1.md' }, { version: 2, file: '外部/secret.txt' }],
            path: '外部/secret.txt' } },
    }, null, 2)}\n`);

    // ① 工具面：noai_scan 遇越书路径 → 可行动错误（不是把机密当正文扫，也不是「文件缺失」）
    await assert.rejects(
        () => tool('novel_noai_scan').execute({ book: B, chapter: 1 }, exec),
        /越出书目录/,
    );

    // ② repair：越书文件按「不可达」进 missing 清出索引；机密内容不得出现在输出里
    const rep = await tool('novel_project').execute({ action: 'repair', book: B }, exec);
    const repText = JSON.stringify(rep);
    assert.ok(!repText.includes('机密内容'), '越界文件内容不得泄漏进工具输出');
    assert.ok(rep.missing.includes('外部/secret.txt'), '越书文件必须进 missing 清单（对账可见）');
    const after = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.deepEqual(after.chapters['1'].files.map((f) => f.file),
        ['污染书/正文/第1章-旧版-v1.md'], '★ 越书版本被对账清出，书内版本原样保留');
    assert.equal(after.chapters['1'].path, '污染书/正文/第1章-旧版-v1.md', '当前正文回落到书内最后一个可达版本');
    assert.ok(fs.existsSync(secretPath), '对账清的是索引引用，不碰别人的文件');
    assert.equal(fs.readFileSync(secretPath, 'utf8'), '机密内容-绝不应出现在任何工具输出里');
});

// ── 熔断解除通道：须真实改动才清零（某连载本实证的「approve+scene/save 续命」）──

test('★ 熔断解除通道：改了才清零；原样重存/零改动重批不清零且给警告', async () => {
    const B = '熔断通道书';
    await tool('novel_project').execute({ action: 'init', book: B, title: B }, exec);
    const meta = path.join(root, B, 'novel.json');
    const trip = () => {
        const j = JSON.parse(fs.readFileSync(meta, 'utf8'));
        j.gateFailures = { 3: 3, '3:last': { code: 'audit', detail: '字数不足', at: 't0' } };
        fs.writeFileSync(meta, JSON.stringify(j));
    };
    const count = () => JSON.parse(fs.readFileSync(meta, 'utf8')).gateFailures?.['3'] ?? 0;

    // 细纲通道（strict 书：细纲带契约段）
    await tool('novel_outline').execute(
        { action: 'save_chapter', book: B, chapter: 3, outline: '## 本章必写场景\n- 灯楼对账：测试角色核对账册，发现缺页（伏笔：缺页去向）\n- 夜变收束：对质后收在钩子' }, exec,
    );
    trip();
    const a1 = await tool('novel_outline').execute({ action: 'approve', book: B, chapter: 3 }, exec);
    assert.equal(count(), 3, '细纲一字未改，approve 不得清零熔断（否则解除通道＝一调用续命按钮）');
    assert.match(a1.note ?? '', /熔断未解除/, '要明确告诉模型为什么没解除');
    await tool('novel_outline').execute(
        { action: 'save_chapter', book: B, chapter: 3, outline: '## 本章必写场景\n- 灯楼对账（改稿）：测试角色核对账册发现缺页，更夫作证补出页去向\n- 夜变重收：对质后收在钩子' }, exec,
    );
    const a2 = await tool('novel_outline').execute({ action: 'approve', book: B, chapter: 3 }, exec);
    assert.equal(count(), 0, '细纲真改后重批 → 清零');
    assert.equal(a2.note, undefined, '正常重批不带警告');

    // 场景契约通道
    trip();
    const sceneArgs = { action: 'save', book: B, chapter: 3, participants: '测试角色', forbidden: '现代词汇' };
    await tool('novel_scene').execute(sceneArgs, exec);
    assert.equal(count(), 0, '首次 save（此前无契约）＝有变化 → 清零');
    trip();
    const s2 = await tool('novel_scene').execute(sceneArgs, exec);
    assert.equal(count(), 3, '原样重存（语义指纹相同）不清零');
    assert.ok((s2.warnings ?? []).some((w) => w.includes('熔断未解除')), '原样重存要警告并指路');
    const s3 = await tool('novel_scene').execute({ ...sceneArgs, forbidden: '现代词汇,储物戒指' }, exec);
    assert.equal(count(), 0, '契约真改 → 清零');
    // 精确白名单，不是「过滤掉熔断字样再数长度」：scene/save 的正常路径只该带上
    // 「本次未声明 hidden」这一条常驻提示（本用例确实没传 hidden）。再冒出别的警告
    // 就是要报红——上一版写成「不含熔断即可」，等于把原断言守的东西全放掉了。
    const w3 = s3.warnings ?? [];
    assert.equal(w3.length, 1, `真改的正常路径只该有一条提示（实际：${JSON.stringify(w3)}）`);
    assert.match(w3[0], /未声明 hidden/, '唯一那条必须是 hidden 的常驻提示');
});
