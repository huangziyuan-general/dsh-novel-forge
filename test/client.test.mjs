// test/client.test.mjs — 浏览器 client-half 的**行为**测试（不是字符串断言）。
//
// 为什么这么写：0.4.0 用 `code.includes('mountSidebarEntry')` 守着入口，
// 于是「插一次就被 React 冲掉、之后永不自愈」这个真 bug 一路 77/77 全绿、
// 真机锻炉整个消失。现在真跑 apply()，断言**实际注册了什么、实际打了哪些请求**。
//
// 0.5.0 换了入口路线（左侧栏 DOM 注入 → 右侧栏 tab 三步契约）+ 会话语义
// （项目跟会话走），本文件围绕这两件事重建：
//   ① 三步契约：sidebarRightTabs.register / slots.register(pane.tab) / openTab
//   ② 显示时机：**本会话有项目才自动开 tab**，不重复打扰，会话切换重新判断
//   ③ 会话过滤：面板的请求必须带 session；创建/认领必须写会话戳
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createDom, loadClient, makeCtx } from './helpers/dom.mjs';
import { readKnobs } from '../lib/knobs.js';

const BUNDLE = new URL('../lib/client.js', import.meta.url);
const TAB_ID = 'dsh-novel-forge';
const TAB_KIND = 'novel-forge';

/** 装一次 client bundle + 一个 ctx，并跑 apply()。 */
function boot(ctxOpts = {}, clientOpts = {}) {
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, clientOpts);
    const harness = makeCtx(ctxOpts);
    mod.exports.apply(harness.ctx);
    return { dom, mod, ...harness };
}

/** 造一个 fetch：按调用序号返回不同 value，并记录请求。opts.panelConfig 定制 /panel-config 回包，opts.panelConfigReject=true 拒绝它。 */
function scriptedFetch(sequence, opts = {}) {
    const requests = [];
    let i = 0;
    const fetch = (url, init) => {
        // /panel-config（issue #8 自动打开闸）在记录前直给——它不属于任何测试
        // 的「业务请求序列」，记录进去会把按序号排的槽位顶掉一格。
        if (/\/panel-config(\?|$)/.test(String(url))) {
            if (opts.panelConfigReject) return Promise.reject(new Error('panel-config down'));
            return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: opts.panelConfig ?? { autoOpenPanel: true } }) });
        }
        requests.push({ url: String(url), init });
        // openProject 现在并行拉驾驶舱。这些序列原本只按保存/提案等目标请求排列，
        // 让 dashboard 消耗槽位会把错误响应挪给别的端点，所以这里按 URL 直给最小回包。
        if (/\/dashboard(\?|$)/.test(String(url))) {
            return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: {
                readiness: 'ok', progress: { chapterCount: 1, maxChapter: 1, nextChapter: 2, missingChapters: [], totalChars: 12, avgChars: 12 },
                quality: { errors: 0, warnings: 0, issues: [] }, outline: { present: true, total: 1, active: 1, overdue: 0, upcoming: 0, missedTerms: [] },
                diagnosis: { issueCount: 0, issues: [] }, proposals: { total: 0, pending: 0, superseded: 0, missing: 0, top: [] },
                platform: { name: '', minChars: 2000, maxChars: 4000 }, actions: [], readinessLabel: '基础信号健康', charSourceLabel: '插件默认',
            } }) });
        }
        const step = sequence[Math.min(i, sequence.length - 1)];
        i += 1;
        if (step && step.reject) return Promise.reject(new Error(step.reject));
        // 失败响应（ok:false + error.code）：面板按 code 分流（409 GATE_REJECTED 给二次
        // 确认，500 只报错），所以替身必须能造出带 code 的错误——只回 ok:true 的替身
        // 会把「按 code 分流」这段逻辑永远测不到。
        if (step && step.error) {
            return Promise.resolve({
                status: step.status ?? 400,
                json: () => Promise.resolve({ ok: false, error: step.error }),
            });
        }
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: step && 'value' in step ? step.value : [] }) });
    };
    return { fetch, requests };
}

// ── 加载与模块表 ──

test('加载契约：__ModuleLoader__ id 与包名一致，导出 { inject, apply }', () => {
    const { mod } = boot();
    assert.equal(mod.id, 'dsh-novel-forge', 'load id 必须等于插件名');
    assert.equal(typeof mod.exports.apply, 'function', '必须导出 apply(ctx)');
    assert.deepEqual(Array.from(mod.exports.inject),
        ['slots', 'sidebarRightTabs', 'sidebarRight', 'sessions'],
        '右侧栏三步契约需要 slots / sidebarRightTabs / sidebarRight，会话过滤需要 sessions');
});

test('模块取用：只向宿主播种的模块表要东西（不得 require 表外模块）', () => {
    const { mod } = boot();
    const allowed = new Set(['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', 'cordis']);
    for (const spec of mod.required) {
        assert.ok(allowed.has(spec), `★ 不得不经宿主模块表直接 require("${spec}")`);
    }
});

test('★ 不再自建全屏层：apply() 不往 document.body 挂任何容器', () => {
    const { dom } = boot();
    assert.equal(dom.body.children.length, 0,
        '★ 0.5.0 起面板由右侧栏 slot 框架渲染，不应再出现自建的全屏遮罩（那是「空白页」的来源）');
});

// ── ① 声明 tab 类型 ──

test('① 声明 tab 类型：register 收到 page type（id / kind / 常量标题 / guide 入口）', () => {
    const { registered } = boot();
    assert.equal(registered.tabs.length, 1, '应当只注册一个 tab 类型');
    const def = registered.tabs[0];
    assert.equal(def.id, TAB_ID, 'definition.id 必须等于包名（它是内容 seat 的 key）');
    assert.equal(def.kind, TAB_KIND, 'kind 是 openTab 点名的判别符');
    assert.equal(def.priority, 'extension', '第三方类型默认 extension 档');
    assert.equal(def.patterns, undefined, '不给 patterns ⇒ page type（由 kind 打开，不认领地址）');
    assert.equal(typeof def.title, 'function', 'title 必须是函数（thunked copy）');
    // page type 的 title 由 pageAddress(kind) = `sidebar://<kind>` 调用；我们返回常量
    assert.match(def.title('sidebar://' + TAB_KIND), /锻炉/, 'tab chip 必须有可见文案');
    assert.ok(Array.isArray(def.guide) && def.guide.length > 0, '★ 必须有 guide 入口胶囊（自动打开失败时的保底通道）');
    assert.equal(typeof def.guide[0].title, 'function');
    assert.equal(typeof def.guide[0].description, 'function');
});

// ── ② 注册内容 seat ──

test('② 注册内容 seat：key 用 definition.id，且 inject 工厂能拿到 sessionId', () => {
    const { registered, mod } = boot();
    const seat = registered.slots.find((s) => s.spec.name === 'sidebar.right.pane.tab');
    assert.ok(seat, '必须注册 sidebar.right.pane.tab（只声明类型 = 有格子没内容）');
    assert.equal(seat.spec.key, TAB_ID, '内容 seat 的 key 用 definition 的 id（不是 kind）');
    assert.equal(typeof seat.spec.inject, 'function', '★ 必须有 inject 工厂 —— sessionId 只有它能给');
    // 注意：inject 的返回值来自 vm 沙箱（另一个 realm），断言属性而不是 deepEqual
    //（跨 realm 的 Object.prototype 不同，strict deepEqual 会误判为不相等）
    assert.equal(seat.spec.inject('session-abc').sessionId, 'session-abc',
        'inject 工厂必须把 sessionId 交给面板（「项目跟会话走」的全部依据）');
    // 0.13.2 起 component 是「注入 resolveSessionId 的包装层」（slot 标识 ≠ 真 agent
    // 会话 id 时用 sessions 服务对齐），不再是裸 ForgePanel —— 行为由下方 resolver 用例直测。
    assert.equal(typeof seat.component, 'function', '内容必须是（包装后的）面板组件');
});

// ── ③ 打开时机：有项目才显示 ──

// ── ③ 打开：锻炉是右侧栏常驻的独立 tab（autoOpenPanel 闸，issue #8）──

// 打开闸现在是 async（fetch /panel-config → microtask 链 → openForgeTab 排定时器），
// 而 flush 的 round 在首轮 splice 时队列还空就 return——先 setImmediate 让链跑完再 flush。
async function drainGate(mod) {
    await new Promise((resolve) => setImmediate(resolve));
    await mod.timers.flush(3);
}

test('★ ③ 独立 tab：锻炉常驻右侧栏——本会话没有项目也照常打开', async () => {
    const { mod, opened } = boot({ sessionId: 's1' }, { fetch: scriptedFetch([{ value: [] }]).fetch });
    await drainGate(mod);
    assert.ok(opened.includes(TAB_KIND),
        '★ 独立右侧栏 tag：无任何项目也打开（不再被「会话有项目才开」门控压掉）');
});

test('独立打开只发生一次：装配时开一次，开成即停不重复', async () => {
    const { mod, opened } = boot({ sessionId: 's1' }, { fetch: scriptedFetch([{ value: [] }]).fetch });
    await drainGate(mod);
    assert.equal(opened.length, 1, '★ 独立 tag 开成即停（关掉是用户的自由，不跟用户抢）');
});

test('★ ③ autoOpenPanel:false —— 配置关掉自动打开，tab 注册仍无条件常驻（issue #8）', async () => {
    const { mod, opened, registered } = boot({ sessionId: 's1' },
        { fetch: scriptedFetch([], { panelConfig: { autoOpenPanel: false } }).fetch });
    await drainGate(mod);
    assert.ok(!opened.includes(TAB_KIND), 'autoOpenPanel:false → 不自动打开');
    assert.equal(registered.tabs.length, 1, 'tab 注册不受配置影响——关的只是「自动打开」，不是常驻入口');
    assert.equal(mod.timers.pending(), 0, '不开就不该残留 30s 重试链（链根本不创建）');
});

test('★ ③ /panel-config 不可达 —— 按 true 兜底照常自动打开（fail-open = 旧行为）', async () => {
    const { mod, opened } = boot({ sessionId: 's1' },
        { fetch: scriptedFetch([], { panelConfigReject: true }).fetch });
    await drainGate(mod);
    assert.ok(opened.includes(TAB_KIND), 'fetch 拒绝/超时 → 兜底 true → 照常打开');
});

test('★ ③ /panel-config 响应缺 autoOpenPanel —— 视为 true 照常打开', async () => {
    const { mod, opened } = boot({ sessionId: 's1' },
        { fetch: scriptedFetch([], { panelConfig: {} }).fetch });
    await drainGate(mod);
    assert.ok(opened.includes(TAB_KIND), '缺字段 ≠ false → 打开');
});

test('★ ③ 卸载早于 /panel-config 返回 —— 不打开、不残留重试链', async () => {
    let resolvePanel;
    const fetch = (url) => {
        if (/\/panel-config(\?|$)/.test(String(url))) {
            return new Promise((resolve) => { resolvePanel = resolve; });
        }
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: [] }) });
    };
    const { mod, opened, dispose } = boot({ sessionId: 's1' }, { fetch });
    assert.equal(typeof resolvePanel, 'function', '前置：apply 已发出 /panel-config');
    dispose();                                  // 模拟插件卸载（effect cleanup）
    resolvePanel({ json: () => Promise.resolve({ ok: true, value: { autoOpenPanel: true } }) });
    await new Promise((resolve) => setImmediate(resolve));
    await mod.timers.flush(3);
    assert.equal(opened.length, 0, '卸载后 fetch 才返回 → 不得再拉起 tab');
    assert.equal(mod.timers.pending(), 0, '不得残留 30s 重试链');
});

// ── session-watch 调度层自身语义（apply 不再用它做门控，但能力仍经 __internals 直测）──

test('★ startForgeAutoOpen：本会话有项目才开，轮询到项目出现后补开', async () => {
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE);
    const { ctx, opened } = makeCtx({ sessionId: 's1' });
    const { startForgeAutoOpen } = mod.exports.__internals;
    const seq = scriptedFetch([{ value: [] }, { value: [] }, { value: [{ name: '后建的书' }] }]);
    // startForgeAutoOpen 期望 fetchProjects 解析出数组（真实 wiring 里 apiFetch 已解好）；
    // 这里把 {value} 包成数组，别把裸 {json()} 传进去。
    const fetchProjects = (id) => seq.fetch(id, {}).then((r) => r.json()).then((j) => j.value ?? []);
    startForgeAutoOpen(ctx, {
        fetchProjects, openTab: () => opened.push(TAB_KIND),
        setTimer: mod.timers.setTimer, clearTimer: mod.timers.clearTimer,
    });
    await mod.timers.flush(2);
    assert.equal(opened.length, 0, '前置：前两轮还没有项目');
    await mod.timers.flush(1);
    assert.equal(opened.length, 1, '★ 轮询到项目出现后补开（书由会话里 AI 调工具创建，客户端收不到通知）');
    assert.ok(seq.requests.length > 0, '确实走了轮询请求');
});

test('★ startForgeAutoOpen：切到有项目的会话重新判断，单会话不重复', async () => {
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE);
    const { ctx, opened } = makeCtx({ sessionId: 's1' });
    const { startForgeAutoOpen } = mod.exports.__internals;
    const seq = scriptedFetch([{ value: [{ name: '书A' }] }]);
    const fetchProjects = (id) => seq.fetch(id, {}).then((r) => r.json()).then((j) => j.value ?? []);
    startForgeAutoOpen(ctx, {
        fetchProjects, openTab: () => opened.push(TAB_KIND),
        setTimer: mod.timers.setTimer, clearTimer: mod.timers.clearTimer,
    });
    await mod.timers.flush(1);
    assert.equal(opened.length, 1, '前置：会话 s1 有项目已开');
    ctx._setSession('s2');
    await mod.timers.flush(1);
    assert.equal(opened.length, 2, '★ 换会话重新判断（每会话各开一次）');
    ctx._setSession('s1');
    await mod.timers.flush(1);
    assert.equal(opened.length, 2, '切回已开过的会话不再打扰');
});

test('③ openTab 抛错（seat 未挂载）不炸：重试链由 openForgeTab 自己兜', async () => {
    const seq = scriptedFetch([{ value: [{ name: '书' }] }]);
    const { mod, opened, ctx } = boot({ sessionId: 's1', openTabThrows: true }, { fetch: seq.fetch });
    await drainGate(mod);                     // 打开闸是 async：先把链跑完，400ms 首次定时器入队
    await mod.timers.flush(4);
    assert.equal(opened.length, 0, '前置：seat 未挂载时 openTab 抛错');

    ctx._setOpenTabThrows(false);             // seat 挂上了
    await mod.timers.flush(40);               // 走内部的 250ms 重试链
    assert.deepEqual(opened, [TAB_KIND], '★ seat 挂载后重试链必须把 tab 开出来（首次排 400ms，之后 250ms 一轮）');
});

test('★ openForgeTab 时序：抛错 → 排下一次 → 成功后不再重复', async () => {
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE);
    const { ctx, opened } = makeCtx({ openTabThrows: true });
    const { openForgeTab } = mod.exports.__internals;

    openForgeTab(ctx, { timer: mod.timers.setTimer, maxTries: 5, log: { info() {}, warn() {} } });
    await mod.timers.flush(1);
    assert.equal(opened.length, 0, '前置：首次尝试抛错');

    ctx._setOpenTabThrows(false);
    await mod.timers.flush(3);
    assert.deepEqual(opened, [TAB_KIND], '挂载后重试一次即成功');

    await mod.timers.flush(5);
    assert.equal(opened.length, 1, '★ 开成即停，绝不重复打开');
});

test('会话服务缺失时不炸（降级：不自动打开，用户仍可从 guide 进）', () => {
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, {});
    const { ctx } = makeCtx({ withoutSessions: true });
    assert.doesNotThrow(() => mod.exports.apply(ctx), '★ 拿不到 ctx.sessions 也必须能装配');
    assert.equal(mod.exports.__internals.currentSessionId(ctx), null, '读不到会话 id 时返回 null（不抛）');
});

test('currentSessionId：三种快照形态都能读出当前会话', () => {
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE);
    const { currentSessionId } = mod.exports.__internals;
    assert.equal(currentSessionId(makeCtx({ sessionId: 's1' }).ctx), 's1', 'getSnapshot 形态');
    assert.equal(currentSessionId(makeCtx({ sessionId: 's2', sessionsShape: 'fn' }).ctx), 's2', 'snapshot() 形态');
    assert.equal(currentSessionId(makeCtx({ sessionId: 's3', sessionsShape: 'bare' }).ctx), 's3', '裸对象形态');
    assert.equal(currentSessionId({}), null, '没有 sessions 服务 → null');
});

// ── 卸载 ──

test('卸载：startForgeAutoOpen stop 后停止轮询（不再发请求）', async () => {
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE);
    const { ctx } = makeCtx({ sessionId: 's1' });
    const { startForgeAutoOpen } = mod.exports.__internals;
    const seq = scriptedFetch([]);   // 一直无项目 → 持续轮询
    const stop = startForgeAutoOpen(ctx, {
        fetchProjects: seq.fetch, openTab: () => {},
        setTimer: mod.timers.setTimer, clearTimer: mod.timers.clearTimer,
    });
    await mod.timers.flush(3);
    const before = seq.requests.length;
    assert.ok(before > 0, '前置：已发生轮询请求');
    stop();
    await mod.timers.flush(4);
    assert.equal(seq.requests.length, before, '★ stop 后不得再轮询（否则每次重装都漏一条定时器）');
});

// ── 面板控制器：会话过滤（「项目跟会话走」的落点） ──

test('★ 面板列表请求带会话：GET /projects?session=<id>', async () => {
    const seq = scriptedFetch([{ value: [{ name: '书A' }] }, { value: [] }]);
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });

    await controller.refreshProjects();

    const urls = seq.requests.map((r) => r.url);
    assert.ok(urls.some((u) => u === '/api/novel-forge/projects?session=s1'),
        `★ 列表必须按会话过滤（请求：${urls.join(' , ')}）`);
    assert.ok(urls.some((u) => u === '/api/novel-forge/projects?scope=unclaimed'),
        '未归属的旧书要单独查一份（给认领入口）');
    assert.equal(controller.state.projects.length, 1, '响应要落到 state.projects');
});

test('★ 书单范围切换：toggle-scope 在带 session 与全量 URL 间翻转，无会话时不可切', async () => {
    const seq = scriptedFetch([{ value: [] }, { value: [{ id: '书B' }] }, { value: [{ id: '书B' }] }, { value: [{ id: '书B' }] }]);
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    await controller.refreshProjects();
    assert.ok(seq.requests[0].url.includes('session='), '默认本会话：带 session 参数');

    // 空回落仍生效（本会话空 → 全量补位）——现有行为不得被 scope 破坏
    await Promise.resolve(); await new Promise((r) => setTimeout(r, 0));
    assert.equal(controller.state.projects.length, 1, '空回落补进全量书');

    // 切到全部：URL 不带 session
    await controller.handleAction('toggle-scope', { dataset: {} });
    assert.equal(controller.state.sessionScope, 'all');
    // refreshProjects 还会补发 ?scope=unclaimed 探针——断言只认主列表请求
    const mainReqs = () => seq.requests.filter((r) => /\/projects(\?session=|$)/.test(r.url));
    const allReq = mainReqs().at(-1);
    assert.ok(!allReq.url.includes('session='), '全部项目：URL 不带 session');
    assert.equal(controller.state.projects.length, 1, '全部模式直接用全量结果');

    // 切回本会话：URL 恢复带 session
    await controller.handleAction('toggle-scope', { dataset: {} });
    const backReq = mainReqs().at(-1);
    assert.ok(backReq.url.includes('session='), '切回本会话：恢复带 session（实际 URL: ' + backReq.url + '，scope=' + controller.state.sessionScope + '）');

    // 无会话标识：toggle 是 no-op
    const c2 = mod.exports.__internals.createForgeController({ sessionId: null });
    await c2.handleAction('toggle-scope', { dataset: {} });
    assert.equal(c2.state.sessionScope, 'session', '无会话不翻转');
});

test('★ refreshProposalsIfIdle：详情态且空闲才重拉，其他态一律不动（焦点/可见性触发）', async () => {
    const scripted = scriptedFetch([{ value: { book: '书', action: 'list', proposals: [{ id: 'P9-y', chapter: 9, status: 'pending' }] } }]);
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: scripted.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });

    // 列表态：不拉
    controller.state.view = 'projects'; controller.state.selected = null;
    controller.refreshProposalsIfIdle();
    assert.equal(scripted.requests.length, 0, '列表态不触发提案请求');

    // 详情态：拉一次
    controller.state.view = 'detail'; controller.state.selected = '书';
    controller.refreshProposalsIfIdle();
    assert.equal(scripted.requests.length, 1, '详情态触发一次提案请求');

    // 加载中：不重复拉（loadProposals 同步置 loading）
    controller.refreshProposalsIfIdle();
    assert.equal(scripted.requests.length, 1, 'proposalsLoading 期间不双拉');

    await new Promise((r) => setTimeout(r, 0)); // fire-and-forget 取数链需要完整宏任务落地
    assert.equal(controller.state.proposals.length, 1, '重拉结果落地');
    assert.equal(controller.state.proposals[0].id, 'P9-y');
});

test('★ 提案队列加载失败必须可见：proposalsError 置位（不得伪装成「没有待批」），重试动作可恢复（2026-09-23 真机教训）', async () => {
    let proposalsOk = false;
    const fetch = (url) => {
        if (String(url).includes('/proposals')) {
            return proposalsOk
                ? Promise.resolve({ json: async () => ({ ok: true, value: { book: '书', action: 'list', proposals: [{ id: 'P1-x', chapter: 1, status: 'pending' }] } }) })
                : Promise.reject(new Error('网络断了'));
        }
        return Promise.resolve({ json: async () => ({ ok: true, value: [] }) });
    };
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });

    await controller.loadProposals('书');
    assert.equal(controller.state.proposals.length, 0, '失败时列表为空（渲染层由 proposalsError 区分）');
    assert.ok(String(controller.state.proposalsError ?? '').includes('网络断了'),
        '★ 失败必须落 proposalsError——静默空态会让用户误以为提案被吞');

    proposalsOk = true;
    controller.state.selected = '书'; // 真实面板里由 openProject 置位；直测控制器需手动对齐
    await controller.handleAction('reload-proposals', { dataset: {} });
    assert.equal(controller.state.proposalsError, null, '重试成功后错误清空');
    assert.equal(controller.state.proposals.length, 1, '重试后提案落地');
});

test('★ 创建项目带会话戳：POST /projects body 里有 session', async () => {
    const seq = scriptedFetch([{ value: [] }, { value: [] }, { value: [] }, { value: [] }]);
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    controller.state.title = '新书';

    await controller.handleAction('create', { dataset: {} });

    const post = seq.requests.find((r) => r.init && r.init.method === 'POST');
    assert.ok(post, '必须发出创建请求');
    const body = JSON.parse(post.init.body);
    assert.equal(body.session, 's1', '★ 创建时就要打会话戳，否则新书不属于任何会话、列表里看不见');
    assert.equal(body.title, '新书');
});

test('★ 书作用域请求统一带 session：apiFetch 收口，目录/正文/保存/字数/删除一路同会话', async () => {
    // 这条锁的是**收口本身**，不是某个端点：逐处补参数一定会漏（2026-10-19 的
    // 「书卡显示 A 拷贝、阅读器读到 B 拷贝」就是漏在章节目录/阅读器/保存上）。
    // 以后新加 /projects/<书>/… 端点不必再补参数，也不必再补用例——它自动在护栏内。
    const shu = encodeURIComponent('书');
    const BASE = '/api/novel-forge';
    const seen = [];
    const value = (v) => Promise.resolve({ json: () => Promise.resolve({ ok: true, value: v }) });
    const fetch = (url, init) => {
        const u = String(url);
        seen.push({ url: u, init });
        const bare = u.split('?')[0];
        if (bare === `${BASE}/projects/${shu}/chars`) {
            return value({ charMin: 2500, charMax: 3500, charSource: 'custom', charLimits: '2500-3500' });
        }
        if (/^\/api\/novel-forge\/projects\/[^/]+\/chapters\/\d+$/.test(u)) return value('夜色像墨');
        if (bare === `${BASE}/projects/${shu}/chapters`) return value([]);
        if (bare === `${BASE}/projects/${shu}/elements`) return value({});
        if (bare === `${BASE}/projects/${shu}/proposals`) return value({ proposals: [] });
        return value({ title: '书', chapters: {}, charView: { charMin: 2000, charMax: 4000, charSource: 'config' } });
    };
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });

    await controller.handleAction('open', { dataset: { id: '书' } });
    await controller.handleAction('reader', { dataset: { id: '1' } });
    controller.state.charsValue = '2500-3500';
    await controller.handleAction('save-chars', { dataset: {} });
    // 字数卡：请求形状与就地刷新（不整页重拉，免得冲掉用户的编辑现场）
    const charsPost = seen.find((r) => r.url.startsWith(`${BASE}/projects/${shu}/chars`));
    assert.equal(charsPost.init.method, 'POST');
    assert.equal(JSON.parse(charsPost.init.body).chars, '2500-3500');
    assert.equal(controller.state.detail.charView.charMin, 2500, '回包要刷进详情，卡片当场显示新区间');
    assert.equal(controller.state.charsSaving, false, '发完必复位（否则按钮永久禁用）');
    await controller.handleAction('save', { dataset: {} });
    await controller.handleAction('delete', { dataset: {} });   // 第一击只 arm
    await controller.handleAction('delete', { dataset: {} });   // 第二击才发（之后 detail 被清空）

    const bookReqs = seen.filter((r) => r.url.startsWith(`${BASE}/projects/${shu}`));
    assert.ok(bookReqs.length >= 6, `应有至少 6 条按书定位的请求（实际 ${bookReqs.length}）`);
    for (const r of bookReqs) {
        assert.ok(/[?&]session=s1(&|$)/.test(r.url), `★ 书作用域请求必须带会话：${r.url}`);
    }
    // 分类边界：/projects/claim 的段是**动作**不是书目名，session 走 body，不给 URL 加噪声
    await controller.handleAction('claim', { dataset: { id: '书' } });
    const claim = seen.find((r) => r.url.endsWith('/projects/claim'));
    assert.ok(claim, '认领请求要发出去');
    assert.ok(!claim.url.includes('session='), `claim 是动作段，不该被自动附加 session：${claim.url}`);
    assert.equal(JSON.parse(claim.init.body).session, 's1', '认领的会话走 body（服务端读 body.session）');
});

test('★ 疲劳横幅「创建新会话并交接」：单击即 POST /session/create，成功后自动复制交接摘要', async () => {
    const seq = scriptedFetch([
        // detail 同时带**内部 id**（novel.json 的 nb_…）与 **bookId**（目录名）：
        // 交接必须送目录名——服务端 locateBook/认领认的都是它，拿内部 id 等于双失效
        // （真机：新会话建好了却 claimed:false、面板 0 本书）。
        { value: { id: 'nb_internal_id', bookId: '示例书', title: '示例书', stage: 'planning', chapters: {}, session: { chapters: 9, firstAvg: 800, bookFirstAvg: 2000, referenceChapters: 12, firstSeries: [{ chapter: 7, chars: 2300 }, { chapter: 8, chars: 900 }], warn: '本会话首稿逐章变短', handoff: '交接摘要内容', canCreate: true } } },
        { value: '' }, // 第 1 章正文
        { value: [] }, { value: [] },
        { value: { created: true, createdSessionId: 's-new-1', workspaceMatched: true } },
    ]);
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    await controller.handleAction('open', { dataset: { id: '示例书' } });
    assert.equal(controller.state.detail?.session?.canCreate, true, '能力位亮起才该有按钮');

    await controller.handleAction('session-create', { dataset: {} });
    const post = seq.requests.find((r) => r.url.endsWith('/session/create'));
    assert.ok(post, '单击必须发创建请求');
    const body = JSON.parse(post.init.body);
    assert.equal(body.session, 's1', '带当前会话 id 供工作区匹配');
    assert.equal(body.book, '示例书', '★ book 必须是目录名（bookId），不能是 novel.json 的内部 id');
    assert.ok(body.book !== 'nb_internal_id', '★ 内部 id 传过去 = 书根定位与认领双双落空');
    assert.ok(controller.state.notice.includes('已创建'), '成功提示要指路：去会话列表按名字找新会话');
    assert.ok(controller.state.notice.includes('手动归档'), '归档不可自动——如实告知手动路径');
    assert.ok(controller.state.notice.includes('原会话的工作区'), '落点要如实转述（用户钦定）');
});

test('★ 会话疲劳一键轮换：第一击只 arm 不发请求，第二击才 POST /session/rotate 并带会话 id', async () => {
    // 501 降级形态由 server 侧契约覆盖（scriptedFetch 只能回 ok:true）——这里锁两段确认与请求形状
    const seq = scriptedFetch([
        { value: { title: '示例书', stage: 'planning', chapters: {}, session: { chapters: 9, firstAvg: 800, bookFirstAvg: 2000, referenceChapters: 12, firstSeries: [{ chapter: 7, chars: 2300 }, { chapter: 8, chars: 900 }], warn: '本会话首稿逐章变短', handoff: '交接摘要', rotate: true } } },
        { value: '' }, // 第 1 章正文
        { value: [] }, { value: [] }, // elements / 章节目录（openProject 并行追拉）
        { value: { rotated: true, newSessionId: 's-new-1', archived: true } }, // POST /session/rotate（尾值重复，落在队尾必被 POST 拿到）
    ]);
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    await controller.handleAction('open', { dataset: { id: '示例书' } });
    assert.equal(controller.state.detail?.session?.rotate, true, '详情块带能力位，横幅才有第二个按钮');

    await controller.handleAction('session-rotate', { dataset: {} });
    assert.equal(controller.state.rotatePending, true, '第一击 arm（归档的是当前会话，必须防手滑）');
    assert.ok(!seq.requests.some((r) => r.url.endsWith('/session/rotate')), '第一击不许发请求');

    await controller.handleAction('session-rotate', { dataset: {} });
    const post = seq.requests.find((r) => r.url.endsWith('/session/rotate'));
    assert.ok(post, '第二击必须发轮换请求');
    assert.equal(post.init.method, 'POST');
    assert.equal(JSON.parse(post.init.body).session, 's1', '要归档的就是面板所在会话');
    assert.ok(controller.state.notice.includes('已开新会话并归档旧会话'), '成功提示要指路：去会话列表打开新会话');
    assert.equal(controller.state.rotatePending, false, '发完复位');
});

test('★ 面板保存被门禁拦下：原文进 saveBlocked，第二击才带 force，且不再送占位标题', async () => {
    const seq = scriptedFetch([
        { value: { title: '示例书', stage: 'writing', chapters: { 1: { chars: 2400, title: '雨夜来客' } } } },
        { value: '夜色像墨，她推开了义庄的门。' },   // loadChapter
        { value: [] }, { value: [] }, { value: [] },   // 章节目录 / elements / 提案队列
        { status: 409, error: { code: 'GATE_REJECTED', message: '机审未通过，未保存：正文 1450 字，低于下限 2000' } },
        { value: { chapter: { latest: 2 }, chars: 2410 } },
    ]);
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    await controller.handleAction('open', { dataset: { id: '示例书' } });
    // 保存请求的 URL 现在带 ?session=（书作用域统一附加），锚点必须放到查询串之前
    const posts = () => seq.requests.filter((r) => /\/chapters\/1(\?|$)/.test(r.url) && r.init?.method === 'POST');

    await controller.handleAction('save', { dataset: {} });
    assert.equal(posts().length, 1, '第一击只发一次保存');
    const body1 = JSON.parse(posts()[0].init.body);
    assert.equal(body1.force, undefined, '★ 第一击不带 force——放行必须是显式二次确认');
    assert.ok(!('title' in body1), '★ 不再送「第 N 章」占位标题（旧实现每存一次就把真标题抹掉一次）');
    assert.match(controller.state.saveBlocked, /低于下限 2000/, '门禁原文要摆出来');
    assert.equal(controller.state.error, '', '门禁拦下不是服务故障，不该混进 error');
    assert.ok(!String(controller.state.notice).includes('已保存'), '★ 被拦下不是保存成功，不许写「已保存」提示');

    await controller.handleAction('save-force', { dataset: {} });
    assert.equal(posts().length, 2, '第二击才带 force 重发');
    assert.equal(JSON.parse(posts()[1].init.body).force, true);
    assert.equal(controller.state.saveBlocked, '', '放行成功后清掉拦停提示');
});

test('★ 认领未归属的书：POST /projects/claim 带 session 与 ids', async () => {
    const seq = scriptedFetch([{ value: [] }, { value: [] }]);
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });

    await controller.handleAction('claim', { dataset: { id: '示例书' } });

    const post = seq.requests.find((r) => r.url.endsWith('/projects/claim'));
    assert.ok(post, '必须走认领端点');
    const body = JSON.parse(post.init.body);
    assert.equal(body.session, 's1');
    assert.deepEqual(body.ids, ['示例书'], '认领单本时只带这一本');
});

test('★ 平台审稿抽样能落到动作面：打开命中章；未保存草稿先确认', async () => {
    const seq = scriptedFetch([
        { value: { title: '示例书', stage: 'writing', chapters: {} } },
        { value: '' },                       // 第 1 章正文
        { value: [] }, { value: [] }, { value: [] }, // 目录 / elements / proposals
        { value: '第三章正文' }, { value: '第四章正文' },
    ]);
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    await controller.handleAction('open', { dataset: { id: '示例书' } });
    controller.state.dashboard = {
        readiness: 'attention', progress: { chapterCount: 1, maxChapter: 1, nextChapter: 2, missingChapters: [], totalChars: 0, avgChars: 0 },
        quality: { errors: 0, warnings: 0, issues: [] }, outline: { present: true, total: 1, active: 1, overdue: 0, upcoming: 0, missedTerms: [] },
        diagnosis: { issueCount: 0, issues: [] }, proposals: { total: 0, pending: 0, superseded: 0, missing: 0, top: [] },
        platform: { id: 'qidian', charMin: 2000, charMax: 4000 }, actions: [],
        platformReview: {
            available: true, name: '起点', scanned: 1, errors: 1, warnings: 0, passed: 0, avgScore: 70,
            topIssues: [{ chapter: 3, key: 'ending-hook', label: '章末钩子', level: 'error', value: '无', target: '问句/悬念', advice: '补悬念' }],
        },
        charSourceLabel: '起点平台口径',
    };

    await controller.handleAction('review-open-chapter', { dataset: { id: '3' } });
    assert.equal(controller.state.detailTab, 'write', '打开审稿章后应回到写作台编辑区');
    assert.equal(controller.state.chapterNo, 3);
    assert.equal(controller.state.draft, '第三章正文');
    assert.ok(seq.requests.some((r) => /\/chapters\/3($|\?)/.test(r.url)), '必须真的载入命中章');

    // 未保存现场：不能因为抽样按钮就静默换章
    controller.state.draft = '还没保存的改动';
    controller.state.draftModified = true;
    controller.state.dashboard.platformReview.topIssues = [{ chapter: 4, key: 'chapter-length', label: '字数', level: 'warn', value: '1200', target: '2000+', advice: '补拍' }];
    await controller.handleAction('review-open-chapter', { dataset: { id: '4' } });
    assert.equal(controller.state.discardPending?.kind, 'chapter', '未保存改动必须先挂起确认');
    assert.equal(controller.state.discardPending?.no, 4);
    assert.ok(!seq.requests.some((r) => /\/chapters\/4($|\?)/.test(r.url)), '确认前不得换章');

    await controller.handleAction('discard-confirm', { dataset: {} });
    assert.equal(controller.state.chapterNo, 4);
    assert.equal(controller.state.draft, '第四章正文');
});

test('拿不到会话 id 时降级：请求不带 session（显示全部，不静默失败）', async () => {
    const seq = scriptedFetch([{ value: [] }, { value: [] }]);
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: null });

    await controller.refreshProjects();

    assert.ok(seq.requests.some((r) => r.url === '/api/novel-forge/projects'),
        '无会话 id 时退化成全量查询（面板顶部会提示「全部项目」）');
});

// ── 原生事件代理 ──

test('★ 事件代理：attach 后 data-action 能走通，detach 后不再响应', async () => {
    const seq = scriptedFetch([{ value: [] }, { value: [] }]);
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });

    const node = new dom.El('div');
    controller.attach(node);
    const button = new dom.El('button');
    button.dataset.action = 'refresh-projects';
    node.append(button);

    button.dispatch('click', { target: button });
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(seq.requests.length > 0, '★ 点击必须触发动作（宿主里 React 合成事件不可靠，全走原生代理）');

    const count = seq.requests.length;
    controller.detach();
    button.dispatch('click', { target: button });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(seq.requests.length, count, 'detach 之后不再响应（否则面板卸载后还留着一份监听）');
});

// ── 章节听书（0.6.0）：六个标签 + 语音连播 ──

/** 朗读对象构造器（镜像真机：Web Speech 只收 SpeechSynthesisUtterance 实例）。 */
class SpeechSynthesisUtterance {
    constructor(text = '') { this.text = String(text); this.lang = 'zh-CN'; this.rate = 1; }
}

/** 语音引擎替身：speak 只入队，onend 由测试手动触发（真机里是异步回调）。
 *  ⚠️ 按真机契约收口：只收 SpeechSynthesisUtterance 实例，普通对象直接 TypeError ——
 *  否则"真机炸"会一路绿灯（见 0.4.2/0.4.3 两次学费）。 */
function makeSynth() {
    const spoken = [];
    return {
        spoken,
        cancelCount: 0, pauseCount: 0, resumeCount: 0,
        speak(u) {
            if (!(u instanceof SpeechSynthesisUtterance)) {
                throw new TypeError("The provided value is not of type 'SpeechSynthesisUtterance'");
            }
            spoken.push(u);
        },
        cancel() { this.cancelCount += 1; },
        pause() { this.pauseCount += 1; },
        resume() { this.resumeCount += 1; },
    };
}

/** 按路径分发的假 fetch：目录 3 章、每章同一段正文、要素齐全。 */
function makeFetchRouter(requests) {
    const CHAPTERS = [
        { no: 1, title: '初入试炼地', chars: 20 },
        { no: 2, title: '夜训', chars: 20 },
        { no: 3, title: '飞刀', chars: 20 },
    ];
    const CHAPTER_TEXT = '试炼地的清晨来得比城市早。\n操场上已经站满了人。';
    const ELEMENTS = {
        meta: { title: '示例书', genre: '玄幻', logline: '在星海捡骨头的人。', stage: 'planning', createdAt: '2026-09-13T04:55:48Z', updatedAt: '2026-09-13T04:55:48Z', cast: ['测试角色'] },
        outline: { full: null, chapterOutlines: [] },
        characters: [{ name: '测试角色', text: '主角卡内容' }],
        worldbookCount: 0, glossaryCount: 0,
        facts: [{ entity: '测试角色', key: '境界', value: '拾骨锻体一炉', chapter: 1 }],
        foreshadows: [],
    };
    return (url, init) => {
        // 路径里的书名是 encodeURIComponent 过的 —— decode 后好断言
        const u = decodeURIComponent(String(url));
        requests.push({ url: u, init });
        const respond = (value) => Promise.resolve({ json: () => Promise.resolve({ ok: true, value }) });
        if (/\/elements($|\?)/.test(u)) return respond(ELEMENTS);
        if (/\/proposals\/P\d[^/]*($|\?)/.test(u)) {
            return respond({ id: 'P1-x', chapter: 1, title: '初入试炼地', reason: '补章末钩子', status: 'pending', content: '修订后的全文——结尾改成悬念对白。' });
        }
        if (/\/proposals($|\?)/.test(u)) {
            return respond({ proposals: [{ id: 'P1-x', chapter: 1, status: 'pending', createdAt: '2026-09-15T06:39:13.577Z', title: '初入试炼地', reason: '补章末钩子', preview: '把结尾改成悬念对白' }] });
        }
        if (/\/chapters\/\d+($|\?)/.test(u)) return respond(CHAPTER_TEXT);
        if (/\/chapters($|\?)/.test(u)) return respond(CHAPTERS);
        if (/\/projects\/[^/?]+($|\?)/.test(u)) return respond({ title: '示例书', stage: 'planning', chapters: {} });
        if (u.includes('scope=unclaimed')) return respond([]);
        return respond([{ name: '示例书' }]);
    };
}

/** 开一本书：语音替身挂在沙箱 globalThis 上（resolveSynth 从那里取）。 */
function bootBook({ withSynth = true } = {}) {
    const synth = withSynth ? makeSynth() : null;
    const requests = [];
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, {
        fetch: makeFetchRouter(requests),
        // 镜像真机：speechSynthesis + SpeechSynthesisUtterance 都在全局（defaultUtteranceFactory 从 globalThis 取）
        ...(withSynth ? { sandboxExtra: { speechSynthesis: synth, SpeechSynthesisUtterance } } : {}),
    });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    return { synth, requests, mod, controller };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('★ 听书目录：openProject 拉章节目录；两个标签可来回切', async () => {
    const { requests, controller } = bootBook();
    await controller.handleAction('open', { dataset: { id: '示例书' } });
    assert.ok(requests.some((r) => /\/projects\/示例书\/chapters($|\?)/.test(r.url)),
        '★ 打开书必须拉章节目录（它既是听书清单，也是连播的边界）');
    assert.equal(controller.state.chapterList.length, 3, '目录落到 state.chapterList');
    assert.equal(controller.state.detailTab, 'assets', '默认落在「资料」标签');

    await controller.handleAction('detail-tab', { dataset: { tab: 'chapters' } });
    assert.equal(controller.state.detailTab, 'chapters', '★ 能切到「章节」标签');
    await controller.handleAction('detail-tab', { dataset: { tab: 'write' } });
    assert.equal(controller.state.detailTab, 'write', '能切回「写作台」');
    for (const tab of ['assets', 'check', 'proposals', 'batch']) {
        await controller.handleAction('detail-tab', { dataset: { tab } });
        assert.equal(controller.state.detailTab, tab, `★ 能切到「${tab}」标签`);
    }
    await controller.handleAction('detail-tab', { dataset: { tab: 'bogus' } });
    assert.equal(controller.state.detailTab, 'assets', '未知 tab 回落到资料，不留空白页');
});

test('★ 未保存草稿：返回前先确认（丢弃改动才离开，取消留在原地）', async () => {
    const { controller } = bootBook();
    await controller.handleAction('open', { dataset: { id: '示例书' } });
    assert.equal(controller.state.view, 'detail');
    // 模拟用户在草稿里打字产生未保存改动（onInput field=draft 的等价结果）
    controller.state.draft = '写了一半的字'; controller.state.draftModified = true;

    // 点返回 → 不离开，挂起确认
    await controller.handleAction('back', { dataset: {} });
    assert.equal(controller.state.view, 'detail', '有改动时返回必须先确认');
    assert.equal(controller.state.discardPending?.kind, 'back', '挂起的是返回意图');

    // 取消 → 留在原地、草稿不丢
    await controller.handleAction('discard-cancel', { dataset: {} });
    assert.equal(controller.state.view, 'detail', '取消后仍在详情');
    assert.equal(controller.state.discardPending, null, '取消后提示消失');
    assert.equal(controller.state.draft, '写了一半的字', '取消后草稿不丢');

    // 再返回并确认丢弃 → 回项目列表、提示清空
    controller.state.draftModified = true;
    await controller.handleAction('back', { dataset: {} });
    await controller.handleAction('discard-confirm', { dataset: {} });
    assert.equal(controller.state.view, 'projects', '确认丢弃后返回列表');
    assert.equal(controller.state.discardPending, null, '确认后挂起清空');
});

test('★ 删除有取消出口：误触「删除」后点「取消」不删书', async () => {
    const { requests, controller } = bootBook();
    await controller.handleAction('open', { dataset: { id: '示例书' } });
    await controller.handleAction('delete', { dataset: {} });
    assert.equal(controller.state.deleteState, 'confirm', '第一次点只进确认态，不删');
    await controller.handleAction('delete-cancel', { dataset: {} });
    assert.equal(controller.state.deleteState, null, '取消后离开确认态');
    assert.ok(!requests.some((r) => r.init?.method === 'DELETE'), '取消后没发出删除请求');
});

test('★ 列表改名：确认后 POST /projects/:id/rename 带新书名；空名被拦', async () => {
    const { requests, controller } = bootBook();
    await controller.refreshProjects(); // 载入列表，让 rename 能拿当前书名做预填
    // 打开改名表单
    await controller.handleAction('rename-open', { dataset: { id: '示例书' } });
    assert.equal(controller.state.rename?.id, '示例书', '改名表单打开');
    assert.equal(controller.state.rename.value, '示例书', '预填当前书名');
    // 空名被拦，不发请求
    controller.state.rename.value = '   ';
    await controller.handleAction('rename-confirm', { dataset: {} });
    assert.equal(controller.state.error, '书名不能为空', '空书名被拦');
    assert.ok(!requests.some((r) => r.url.includes('/rename')), '空名没发 rename 请求');
    // 填名字提交
    controller.state.rename.value = '新书名';
    await controller.handleAction('rename-confirm', { dataset: {} });
    const req = requests.find((r) => r.url.includes('/rename'));
    assert.ok(req, '发出了 rename 请求');
    assert.equal(req.init.method, 'POST', 'rename 是 POST');
    assert.equal(JSON.parse(req.init.body).title, '新书名', 'body 带新书名');
    assert.equal(controller.state.rename, null, '改名后表单关闭');
});

test('★ 列表删除：两步确认走 DELETE；取消不删', async () => {
    const { requests, controller } = bootBook();
    // 第一次点只进确认，不发删除
    await controller.handleAction('list-delete', { dataset: { id: '示例书' } });
    assert.equal(controller.state.listDeleteId, '示例书', '第一次点只进确认态');
    assert.ok(!requests.some((r) => r.init?.method === 'DELETE'), '确认前没删');
    // 取消后离开确认态、仍不删
    await controller.handleAction('list-delete-cancel', { dataset: {} });
    assert.equal(controller.state.listDeleteId, null, '取消后离开确认态');
    assert.ok(!requests.some((r) => r.init?.method === 'DELETE'), '取消后没删');
    // 再来一遍并确认删除 → 发 DELETE，目标书正确
    await controller.handleAction('list-delete', { dataset: { id: '示例书' } });
    await controller.handleAction('list-delete', { dataset: { id: '示例书' } });
    const del = requests.find((r) => r.init?.method === 'DELETE');
    assert.ok(del, '确认后发出 DELETE');
    assert.ok(del.url.includes('/projects/示例书'), 'DELETE 目标书正确');
    assert.equal(controller.state.listDeleteId, null, '删完回到非确认态');
});

test('★ 基本要素：openProject 拉 /elements（档案/大纲/角色卡/设定/账本），失败置空不炸', async () => {
    const { requests, controller } = bootBook();
    await controller.handleAction('open', { dataset: { id: '示例书' } });
    assert.ok(requests.some((r) => /\/projects\/示例书\/elements($|\?)/.test(r.url)),
        '★ 打开书必须拉基本要素（体检标签里的要素总览）');
    const el = controller.state.elements;
    assert.ok(el && el.meta, '要素落到 state.elements');
    assert.equal(el.meta.title, '示例书');
    assert.equal(el.characters.length, 1, '角色卡列表落地');
    assert.equal(el.facts.length, 1, '账本事实落地（时间线数据源）');

    // elements 接口挂了也不能影响打开书 —— 置空、视图给空态
    const requests2 = [];
    const dom = createDom();
    const failElements = (url) => {
        const u = decodeURIComponent(String(url));
        requests2.push(u);
        if (/\/elements($|\?)/.test(u)) return Promise.reject(new Error('boom'));
        if (/\/chapters\/\d+($|\?)/.test(u)) return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: '' }) });
        if (/\/chapters($|\?)/.test(u)) return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: [] }) });
        if (/\/projects\/[^/?]+($|\?)/.test(u)) return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: { title: '书', chapters: {} } }) });
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: [] }) });
    };
    const mod2 = loadClient(dom, BUNDLE, { fetch: failElements });
    const c2 = mod2.exports.__internals.createForgeController({ sessionId: 's1' });
    await c2.handleAction('open', { dataset: { id: '书' } });
    assert.equal(c2.state.elements, null, '★ 要素接口失败 → 置 null（视图渲染空态），书照常打开');
    assert.equal(c2.state.detail?.title, '书', '书的主体数据不受影响');
});

test('★ 连播：从指定章开始，读完自动接下一章，目录尽头自动停', async () => {
    const { synth, requests, controller } = bootBook();
    await controller.handleAction('open', { dataset: { id: '示例书' } });

    // 指定从第 2 章开始听
    // ⚠️ 这里必须用 `id`：视图是 `Btn({ action:'play-from', id: c.no })`，
    // 而 Btn 把 id 写成 **data-id**（全项目没有任何地方写 data-no）。
    // 早先这行手写成 `{ no: '2' }` —— 测试**照着实现编了个 dataset**，
    // 于是实现读错属性名也照样全绿，而真机上整列「▶」都是死的。
    // 教训同 AGENTS.md「替身必须镜像宿主真机，不是镜像自己的实现」：这里的"真机"是**视图渲染出来的属性**。
    await controller.handleAction('play-from', { dataset: { id: '2' } });
    assert.equal(controller.state.playback.currentNo, 2, '★ 「从哪章听」由用户指定');
    assert.equal(controller.state.playback.status, 'playing');
    assert.equal(synth.spoken.length, 1, '第 2 章正文已入朗读队列');
    assert.ok(synth.spoken[0].text.includes('试炼地的清晨'), '读的是取回来的章节文本');

    // 读完第 2 章（触发末块 onend）→ 自动取并读第 3 章
    synth.spoken[synth.spoken.length - 1].onend();
    await tick();
    assert.ok(requests.some((r) => /\/chapters\/3($|\?)/.test(r.url)), '★ 读完一章自动去取下一章（连播的核心）');
    assert.equal(synth.spoken.length, 2, '第 3 章继续朗读');
    assert.equal(controller.state.playback.currentNo, 3);

    // 第 3 章是目录尽头 → 读完收工，不空转
    synth.spoken[synth.spoken.length - 1].onend();
    await tick();
    assert.equal(controller.state.playback.status, 'idle', '★ 目录尽头自动停');
    assert.equal(controller.state.playback.currentNo, null);
});

test('★ 播放钮的章号只认 data-id（视图怎么渲染，控制器就怎么读）', async () => {
    const { synth, controller } = bootBook();
    await controller.handleAction('open', { dataset: { id: '示例书' } });

    // 视图真渲染出来的属性是 data-id（Btn 把 id 写成 data-id）
    await controller.handleAction('play-from', { dataset: { id: '3' } });
    assert.equal(controller.state.playback.currentNo, 3, '★ 章号必须来自 data-id —— 它才是视图真正写出来的属性');
    assert.ok(synth.spoken.length >= 1, '指定章号后应当真的开始朗读');

    // 反向锁定：data-no 是全项目的"幽灵属性"，谁都不写它。
    // 读它 → Number(undefined) = NaN → 播放器转一圈回 idle → 界面毫无反应。
    controller.state.playback = { status: 'idle', currentNo: null };
    controller.state.error = '';
    await controller.handleAction('play-from', { dataset: { no: '2' } });
    assert.equal(controller.state.playback.status, 'idle', '读 data-no 必然拿不到章号（这就是当年的故障）');
    assert.match(controller.state.error, /章号/, '★ 拿不到章号必须给可读报错，不许静默什么都不做');
});

test('★ 静默失败防线：任何 handler 都不该"点了跟没点一样"', async () => {
    const { controller } = bootBook();
    await controller.handleAction('open', { dataset: { id: '示例书' } });

    // 空 dataset / 脏 dataset 一律要留下痕迹（error 或 notice），否则用户只会看到"按钮坏了"
    for (const [action, dataset] of [
        ['play-from', {}],
        ['play-from', { id: 'NaN' }],
        ['play-from', { id: '0' }],
        ['play-from', { id: '-3' }],
    ]) {
        controller.state.error = ''; controller.state.notice = '';
        await controller.handleAction(action, { dataset });
        assert.ok(
            controller.state.error || controller.state.notice,
            `★ ${action} 收到 ${JSON.stringify(dataset)} 时必须给出反馈（不能静默）`,
        );
    }
});

test('★ stop 即停：必须 cancel 语音引擎，迟到的 onend 不复活播放', async () => {
    const { synth, controller } = bootBook();
    await controller.handleAction('open', { dataset: { id: '示例书' } });
    await controller.handleAction('play-from', { dataset: { id: '1' } });
    assert.equal(controller.state.playback.status, 'playing', '前置：已在播放');

    const spokenCount = synth.spoken.length;
    await controller.handleAction('playback-stop', { dataset: {} });
    assert.equal(controller.state.playback.status, 'idle');
    assert.ok(synth.cancelCount >= 1, '★ stop 必须 cancel 引擎 —— 不 cancel 声音停不下来');

    // 真实浏览器 cancel 之后仍可能补发 onend —— 必须被代际计数作废
    synth.spoken[spokenCount - 1]?.onend?.();
    await tick();
    assert.equal(synth.spoken.length, spokenCount, '★ 迟到的 onend 不得触发下一块（防「停了又活过来」）');
    assert.equal(controller.state.playback.status, 'idle');
});

test('暂停 / 继续：状态机 playing ↔ paused', async () => {
    const { synth, controller } = bootBook();
    await controller.handleAction('open', { dataset: { id: '示例书' } });
    await controller.handleAction('play-from', { dataset: { id: '1' } });

    await controller.handleAction('playback-pause', { dataset: {} });
    assert.equal(controller.state.playback.status, 'paused');
    assert.ok(synth.pauseCount >= 1, '暂停要透传给语音引擎');

    await controller.handleAction('playback-resume', { dataset: {} });
    assert.equal(controller.state.playback.status, 'playing');
    assert.ok(synth.resumeCount >= 1, '继续要透传给语音引擎');
});

test('★ 无语音引擎：给可读报错而不是静默炸掉', async () => {
    const { controller } = bootBook({ withSynth: false });
    await controller.handleAction('open', { dataset: { id: '示例书' } });
    controller.state.error = '';
    await controller.handleAction('play-from', { dataset: { id: '1' } });
    assert.match(controller.state.error, /语音|speechSynthesis/, '★ 报错要说人话（用户能看懂为什么没声音）');
    assert.notEqual(controller.state.playback.status, 'playing', '没引擎就不能进入播放态');
});

test('★ 真机契约：speak 只收 SpeechSynthesisUtterance 实例，普通对象被引擎拒也不卡死', async () => {
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE);
    const strictSynth = makeSynth();   // 严格替身：普通对象必抛 TypeError（镜像真机）
    const player = mod.exports.__internals.createTtsPlayer({
        synth: strictSynth,
        loadChapter: async () => '第一段。\n第二段。',
        hasChapter: () => false,
        nextChapterAfter: () => null,
        makeUtterance: (t) => ({ text: t, lang: 'zh-CN', rate: 1 }),  // 故意给普通对象
        onChange() {},
        chunkLimit: 40,
    });
    await player.playFrom(1);   // 普通对象 → speak 抛 TypeError → speakNext 的 try/catch 吞掉并自动收工
    await tick();
    assert.equal(player.status, 'idle', '★ 普通对象被引擎拒绝后不能卡死在 playing（正常收工）');
});

test('★ 连播按目录跳缺口：章号不连续时从上一章跳到下一存在的章', async () => {
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { sandboxExtra: { SpeechSynthesisUtterance } });  // 让默认工厂产真实例
    const synth = makeSynth();
    const nos = [1, 3, 5];   // 只有 1、3、5 —— 老逻辑 currentNo+1 会在缺口 2 处早停
    const player = mod.exports.__internals.createTtsPlayer({
        synth,
        loadChapter: (no) => Promise.resolve(`第 ${no} 章正文。`),
        hasChapter: (no) => nos.includes(no),
        nextChapterAfter: (no) => nos.find((n) => n > no) ?? null,
        onChange() {},
        chunkLimit: 60,
    });
    await player.playFrom(1);
    await tick();
    assert.equal(player.currentNo, 1, '从第 1 章起播');
    synth.spoken[synth.spoken.length - 1].onend();
    await tick();
    assert.equal(player.currentNo, 3, '★ 章号有缺口也跳到下一存在的章（3），不在 2 早停');
    synth.spoken[synth.spoken.length - 1].onend();
    await tick();
    assert.equal(player.currentNo, 5, '★ 继续跳到 5');
    synth.spoken[synth.spoken.length - 1].onend();
    await tick();
    assert.equal(player.status, 'idle', '★ 目录尽头正常收工');
});

test('chunkText：>limit 的段落按句末标点断开、多句合并到 limit 内；空行/纯空白被滤掉', () => {
    const { chunkText } = loadClient(createDom(), BUNDLE).exports.__internals;
    // 短句合并：贴 limit 切成几块，小块不放超
    const text = '甲句。乙句。丙句。丁句。';
    const chunks = chunkText(text, 6);
    assert.ok(chunks.length >= 2, '短句应合并成几块');
    for (const c of chunks) assert.ok(c.length <= 7, `小块 ${JSON.stringify(c)} 不应超 7`);
    assert.equal(chunks.join(''), text, '合并后内容不丢字不漏字');
    // 空行 / 纯空白 paragraph 要过滤，不留空块
    assert.equal(chunkText('\n\n   \n第一句。\n\n').length, 1, '空白段落不产生空块');
    // 单个无标点的超长句：limit 拦不住就得整句成块，但不能丢
    const long = '没有标点会被整句保留的那么长一句话这样的话不能硬切断'.repeat(2);
    const c2 = chunkText(long, 10);
    assert.equal(c2.join(''), long.replace(/\n/g, '').trim(), '超长单句成块后内容一致');
});

// ── apiFetch 的健壮性（0.6.2：不许出现「永远加载中」） ──

test('★ 请求卡死：超时后必须变成可读错误，而不是永远 pending', async () => {
    const dom = createDom();
    // 真 setTimeout/clearTimeout/AbortController：让 30ms 超时真实走一遍；
    // fetch 永不 resolve，只能靠 signal 中止 —— 服务端不回包的镜像。
    const mod = loadClient(dom, BUNDLE, {
        fetch: (url, init) => new Promise((resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
                const e = new Error('The operation was aborted.');
                e.name = 'AbortError';
                reject(e);
            });
        }),
        sandboxExtra: { AbortController, setTimeout, clearTimeout },
    });
    await assert.rejects(
        mod.exports.__internals.apiFetch('/projects', { timeoutMs: 30 }),
        /超时/,
        '★ 卡死的请求超时后必须给「超时」错误，不许永远 pending',
    );
});

test('★ 响应不是 JSON（401 文本 / 代理 HTML）：报错要指向「硬刷新」而不是 SyntaxError 天书', async () => {
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, {
        fetch: () => Promise.resolve({
            status: 401,
            json: () => Promise.reject(new SyntaxError('Unexpected token \'d\'... is not valid JSON')),
        }),
    });
    await assert.rejects(
        mod.exports.__internals.apiFetch('/projects'),
        /响应不是 JSON/,
        '★ 非 JSON 响应要给出可读错误（指引硬刷新）',
    );
});

test('★ ok:false 照旧抛服务端 message（原有契约不回归）', async () => {
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, {
        fetch: () => Promise.resolve({
            status: 500,
            json: () => Promise.resolve({ ok: false, error: { code: 'IO_FAILURE', message: '磁盘炸了' } }),
        }),
    });
    await assert.rejects(mod.exports.__internals.apiFetch('/projects'), /磁盘炸了/);
});

// ── 结构契约 ──

test('结构契约：经典脚本 bundle、版本一致、产物由源码构建而来', () => {
    const code = fs.readFileSync(BUNDLE, 'utf8');
    assert.ok(code.includes('window.__ModuleLoader__.load'), '必须是 __ModuleLoader__ bundle');
    assert.ok(!/^\s*(import|export)\s/m.test(code), '★ 不能含 ESM 语法——dsh 按经典脚本执行，混入 import/export 会整包 syntax error');
    assert.match(code, /^\/\/ ⚠️ 自动生成/, '★ 产物必须带 generated 头——缺它说明有人直接改了产物，构建链被绕过');

    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    assert.equal(pkg.exports['./client'], './lib/client.js');
    assert.equal(pkg.dsh.client.platform, 'web');
    const v = code.match(/PLUGIN_VERSION\s*=\s*"([^"]+)"/);
    assert.ok(v, 'client.js 必须有 PLUGIN_VERSION 常量');
    assert.equal(v[1], pkg.version, '★ PLUGIN_VERSION 必须与 package.json 版本一致（防版本漂移）');

    const srcVersion = fs.readFileSync(new URL('../src/client/index.js', import.meta.url), 'utf8')
        .match(/PLUGIN_VERSION\s*=\s*['"]([^'"]+)['"]/);
    assert.ok(srcVersion, 'src/client/index.js 必须有 PLUGIN_VERSION 字面量');
    assert.equal(srcVersion[1], pkg.version, '★ 源码版本必须与 package.json 一致');
});

test('构建链：四视图是独立源码且被打进产物', () => {
    const code = fs.readFileSync(BUNDLE, 'utf8');
    const viewsDir = new URL('../src/client/views/', import.meta.url);
    const views = [
        ['project-list.js', 'ProjectListView'],
        ['project-detail.js', 'ProjectDetailView'],
        ['chapters.js', 'ChapterListView'],
        ['overview.js', 'ProjectOverviewView'],
        ['lorebook.js', 'LorebookView'],
        ['settings.js', 'SettingsView'],
    ];
    for (const [file, symbol] of views) {
        const src = fs.readFileSync(new URL(file, viewsDir), 'utf8');
        assert.match(src, new RegExp(`export function ${symbol}`), `${file} 必须导出 ${symbol}`);
        assert.ok(code.includes(symbol), `产物必须含 ${symbol}（视图确实被打包进来了）`);
    }
});

test('★ 入口路线唯一：左侧栏 DOM 注入的痕迹必须退场（不许两条路线并存）', () => {
    const code = fs.readFileSync(BUNDLE, 'utf8');
    for (const gone of ['data-dsh-novel-forge-entry', 'newSession', 'sidebarCol', 'MutationObserver']) {
        assert.ok(!code.includes(gone),
            `★ 产物里还有「${gone}」——左侧栏路线（DOM 注入 + 自愈观察者）必须删干净，否则两条入口同时存在`);
    }
    assert.ok(code.includes('sidebarRightTabs'), '必须走官方右侧栏契约');
});

// ── 交互态样式表（0.13.1）──────────────────────────────────────────────────
// 为什么这组必须有：内联样式**压不过** `:hover` / `:active`，所以「按钮有没有按下反馈」
// 完全取决于生成出来的这张表。表里缺一条 = 那个变体静默没有反馈（不报错、不警告），
// 表现就是用户说的「点了没反应」。

const BTN_VARIANTS = ['primary', 'secondary', 'ghost', 'accent', 'danger'];

test('★ 交互态样式表：每个按钮变体都齐备 rest / hover / active 三态', () => {
    const { mod } = boot();
    const { buildCss, PANEL_ATTR } = mod.exports.__internals;
    const css = buildCss();
    for (const variant of BTN_VARIANTS) {
        const sel = `[${PANEL_ATTR}] [data-nf-btn][data-variant="${variant}"]`;
        assert.ok(css.includes(`${sel}{`), `${variant} 缺常态规则`);
        assert.ok(css.includes(`${sel}:hover:not(:disabled)`), `${variant} 缺 hover 规则`);
        assert.ok(css.includes(`${sel}:active:not(:disabled)`),
            `${variant} 缺 active 规则 —— 这就是「按钮按下去没反应」`);
    }
    // 按下必须真的"看得出"：位移 + 内阴影，而不只是换个底色
    assert.ok(/translateY\(1px\)/.test(css), 'active 态要有下沉位移');
    assert.ok(/inset 0 1px 3px/.test(css), 'active 态要有内阴影');
});

test('★ 交互态样式表：可点区域 / 分段控件 / 聚焦态都有规则', () => {
    const { mod } = boot();
    const { buildCss, PANEL_ATTR } = mod.exports.__internals;
    const css = buildCss();
    for (const need of [
        '[data-nf-tap]:hover', '[data-nf-tap]:active',
        '[data-nf-seg]:hover:not([data-active="1"])', '[data-nf-seg][data-active="1"]',
        'input:focus', 'summary:hover',
        // 焦点环必须覆盖**所有**裸 <button>（分段 tab / 书卡标题 / 头部 ⚙ 都不是 data-nf-btn）
        'button:focus-visible',
        // 移动端与系统动效偏好
        'touch-action:manipulation', 'prefers-reduced-motion',
        // 卡片/行的底色是内联的（card() 给的）—— 内联优先级更高，
        // hover/active 不写 `!important` 就永远压不过去，等于白写
        '!important',
    ]) {
        assert.ok(css.includes(need), `样式表缺 ${need}`);
    }
    // 每条规则都必须以面板根限定（深色补丁允许前置 :where(...)），不许外溢到宿主界面
    const bad = css.split('\n')
        .filter((l) => l.includes('{') && !l.trimStart().startsWith('/*'))
        .filter((l) => !l.includes(`[${PANEL_ATTR}]`));
    assert.deepEqual(bad, [], '有规则没有以面板根限定：\n' + bad.join('\n'));
});

test('★ 深色补丁必须用 :where() 降权重（否则会压掉按下态）', () => {
    const { mod } = boot();
    const css = mod.exports.__internals.buildCss();
    const dark = css.split('\n').filter((l) => l.includes('data-ds-dark-theme'));
    assert.ok(dark.length > 0, '深色补丁一条都没有？');
    for (const line of dark) {
        // `body[data-ds-dark-theme] [y]` 的权重 (0,2,1) 高于 `[y]:active` (0,2,0)
        // → 会把 :active 的内阴影吃掉，深色下按下又变得没反馈
        assert.ok(line.startsWith(':where(body[data-ds-dark-theme])'),
            '深色补丁必须写成 :where(body[...]) 保持权重为 0：' + line);
    }
});

test('★ 样式表注入是 DOM 单例：反复装配只留一份，内容过期就就地更新', () => {
    const { dom, mod } = boot();
    const { ensureStyles, STYLE_ID } = mod.exports.__internals;
    const first = ensureStyles(dom.document);
    assert.ok(first, '应注入成功');
    assert.equal(first.parentElement, dom.document.head, '<style> 应注入到 head');
    // 宿主会反复装配插件（切会话 / 重挂载）→ 第二次必须"收养"，不能再插一份
    ensureStyles(dom.document);
    ensureStyles(dom.document);
    assert.equal(dom.document.querySelectorAll(`#${STYLE_ID}`).length, 1,
        '样式表必须只有一份（每次装配插一份的话，宿主里会越积越多）');
    // 内容过期（换版本 / 热更）→ 就地刷新，不新增节点
    first.textContent = 'stale';
    ensureStyles(dom.document);
    assert.equal(dom.document.querySelectorAll(`#${STYLE_ID}`).length, 1);
    assert.ok(first.textContent.includes('data-nf-btn'), '过期内容应被就地刷新');
    // 没有 document 的环境（headless / 非浏览器）不能抛
    assert.equal(ensureStyles(null), null);
    assert.equal(ensureStyles({}), null);
});

test('★ 阅读器：📖 取正文展开；✕ 收起；章号只认 data-id（同播放钮的教训）', async () => {
    const { requests, controller } = bootBook();
    await controller.handleAction('open', { dataset: { id: '示例书' } });

    // 点第 2 章的 📖 → 取正文、落 reader（标题取自目录）
    await controller.handleAction('read-chapter', { dataset: { id: '2' } });
    assert.ok(requests.some((r) => /\/chapters\/2($|\?)/.test(r.url)), '★ 阅读必须真的去取该章正文');
    assert.equal(controller.state.reader?.no, 2);
    assert.equal(controller.state.reader?.loading, false, '取完后退出加载态');
    assert.ok(controller.state.reader?.text.includes('试炼地的清晨'), '正文落进 reader');
    assert.equal(controller.state.reader?.title, '夜训', '标题取自章节目录');

    // ✕ 收起
    await controller.handleAction('close-reader', { dataset: {} });
    assert.equal(controller.state.reader, null, '✕ 必须清掉阅读器');

    // 反向锁定：章号缺失必须报错（不许静默）——与播放钮同一契约
    controller.state.error = '';
    await controller.handleAction('read-chapter', { dataset: {} });
    assert.match(controller.state.error, /章号/, '★ 拿不到章号必须给可读报错');
    assert.equal(controller.state.reader, null, '失败时不留半开的阅读器');
});

test('★ 阅读器位置：点哪章的 📖，阅读卡就插在哪章行下面（不置顶）', () => {
    const { mod } = boot();
    const { ChapterListView } = mod.exports.__internals;
    const mkState = (readerNo) => ({
        chapterList: [
            { no: 1, title: '一章', chars: 20, version: 1 },
            { no: 2, title: '二章', chars: 20, version: 1 },
            { no: 3, title: '三章', chars: 20, version: 1 },
        ],
        chapterListLoading: false,
        playback: { status: 'idle', currentNo: null },
        reader: readerNo == null ? null : { no: readerNo, title: '样章', text: '正文', loading: false },
        chapterNo: 1, selected: '书A', batchBusy: false, writing: false, revising: null,
    });
    // 行元素以章号为 key（视图 key: c.no），阅读卡 wrapper 的 key 是 'reader'
    const rowEls = (tree) => collect(tree, (el) => typeof el.key === 'number' && el.key >= 1 && el.key <= 3);
    const readerEls = (tree) => collect(tree, (el) => el.key === 'reader');
    const order = (tree, el) => collect(tree, () => true).indexOf(el);

    // 点第 2 章：阅读卡必须在「第 2 竧行之后、第 3 竧行之前」，且只有一张
    const open2 = ChapterListView({ state: mkState(2) });
    const r2 = readerEls(open2);
    assert.equal(r2.length, 1, '阅读卡只有一张');
    const rows2 = rowEls(open2);
    assert.deepEqual(rows2.map((el) => el.key), [1, 2, 3], '前置：三行目录都在');
    assert.ok(order(open2, r2[0]) > order(open2, rows2[1]), '★ 阅读卡必须在第 2 竧行之后');
    assert.ok(order(open2, r2[0]) < order(open2, rows2[2]), '★ 阅读卡必须在第 3 竧行之前');

    // 换开第 1 章：阅读卡跟着挪到第 1 章行后面——不是永远置顶
    const open1 = ChapterListView({ state: mkState(1) });
    const r1 = readerEls(open1);
    const rows1 = rowEls(open1);
    assert.equal(r1.length, 1);
    assert.ok(order(open1, r1[0]) > order(open1, rows1[0]), '★ 点第 1 章：阅读卡在第 1 竧行之后');
    assert.ok(order(open1, r1[0]) < order(open1, rows1[1]), '★ 且在第 2 竧行之前（不是列表顶上）');

    // 收起：没有 reader 时一张都不该有
    const closed = ChapterListView({ state: mkState(null) });
    assert.equal(readerEls(closed).length, 0, '✕ 收起后不残留阅读卡');
});

// ── 陈旧响应守卫（请求序号）：快速切换时慢响应不得覆盖新状态 ──

/**
 * 可控时序的 fetch：命中 auto 规则的请求立即回；其余挂起，测试用 respond() 手动放行。
 * 断言「陈旧响应被丢弃」必须能控制谁先回——scriptedFetch 的立即兑现做不到这一点。
 * 注意：假 fetch 必须真的会 resolve/reject，否则 apiFetch 的 12s 超时定时器
 * 清不掉，node --test 会等事件池等到天荒地老（这里的挂死就是这么来的）。
 */
/**
 * 归属会话参数与「哪个端点在响应」无关：匹配前先剥掉它。
 * 面板的 apiFetch 会给书作用域路径（/projects/:id/…、/worldbook/:book）统一附加
 * ?session=（服务端靠它在多根同名书里定位用户看到的那份拷贝）——真实 URL 仍留在
 * requests 里供断言，只是这里的路由匹配不该关心它。
 */
function stripSession(u) {
    return String(u).replace(/([?&])session=[^&]*/g, '$1').replace(/[?&]+$/, '').replace(/&&/g, '&');
}

function gatedFetch(auto = []) {
    const requests = [];
    const pending = [];
    const fetch = (url, init) => {
        const u = String(url);
        requests.push({ url: u, init });
        const key = stripSession(u);
        const rules = key.includes('/dashboard') ? [{ value: { readiness: 'ok', progress: { chapterCount: 0, maxChapter: 0, nextChapter: 1, missingChapters: [], totalChars: 0, avgChars: 0 }, quality: { errors: 0, warnings: 0, issues: [] }, outline: { present: false, total: 0, active: 0, overdue: 0, upcoming: 0, missedTerms: [] }, diagnosis: { issueCount: 0, issues: [] }, proposals: { total: 0, pending: 0, superseded: 0, missing: 0, top: [] }, platform: { name: '', minChars: 2000, maxChars: 4000 }, actions: [], readinessLabel: '基础信号健康', charSourceLabel: '插件默认' } }, ...auto] : auto;
        const rule = rules.find((r) => (typeof r.match === 'string' ? key.includes(r.match) : r.match.test(key)));
        if (rule) return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: rule.value }) });
        let resolve, reject;
        const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
        const entry = { url: u, done: false,
            resolve: (v) => { if (!entry.done) { entry.done = true; resolve({ json: () => Promise.resolve({ ok: true, value: v }) }); } },
            reject: (e) => { if (!entry.done) { entry.done = true; reject(e); } } };
        pending.push(entry);
        return promise;
    };
    // 精确匹配优先，子串兜底——用完整 URL 调用就不会错杀相邻端点
    const respond = (match, value) => {
        const want = stripSession(match);
        let entry = pending.find((p) => !p.done && stripSession(p.url) === want);
        if (!entry) entry = pending.find((p) => !p.done && stripSession(p.url).includes(want));
        assert.ok(entry, `gatedFetch.respond: 没有匹配 ${match} 的挂起请求（在等：${pending.filter((p) => !p.done).map((p) => p.url).join(' , ') || '（无）'}）`);
        entry.resolve(value);
    };
    // 多轮排水：respond 之后「promise → apiFetch 续体 → Promise.all → openProject 续体 →
    // 尾部三连 fetch 发出」要跨好几轮微任务+宏任务；只等一针 setImmediate 会时好时坏。
    const settle = async () => {
        for (let i = 0; i < 6; i += 1) await new Promise((r) => setImmediate(r));
    };
    return { fetch, requests, pending, respond, settle };
}

test('★ 陈旧响应守卫：快速连开两本书，慢到的旧书响应不得覆盖新状态', async () => {
    const dfr = gatedFetch();
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: dfr.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });

    // 连开两本：甲先点、乙后点；乙的响应先回，甲的慢响应最后才落地
    const p1 = controller.handleAction('open', { dataset: { id: '甲' } });
    const p2 = controller.handleAction('open', { dataset: { id: '乙' } });

    // 乙全链路放行。⚠️ URL 段是 percent-encoded（视图 encodeURIComponent，0.6.3 的老教训），
    // match 必须用编码后的书名；openProject 的 detail 请求带 ?session=（0.15.1 疲劳横幅），
    // respond 的子串兜底能命中；章请求不带 session。
    const yi = encodeURIComponent('乙');
    dfr.respond(`/api/novel-forge/projects/${yi}/chapters/1`, '乙的第一章');
    dfr.respond(`/api/novel-forge/projects/${yi}`, { title: '乙书' });
    await dfr.settle(); // 第一波响应落地后，openProject 才会发目录/要素/提案三连
    dfr.respond(`/api/novel-forge/projects/${yi}/chapters`, []);
    dfr.respond(`/api/novel-forge/projects/${yi}/elements`, {});
    dfr.respond(`/api/novel-forge/projects/${yi}/proposals`, { proposals: [] });
    await p2;
    assert.equal(controller.state.selected, '乙');
    assert.equal(controller.state.detail?.title, '乙书');
    assert.equal(controller.state.draft, '乙的第一章');

    // 甲的响应现在才到——必须整体被丢弃（detail 与 draft 都不许串台）
    const jia = encodeURIComponent('甲');
    dfr.respond(`/api/novel-forge/projects/${jia}/chapters/1`, '甲的第一章');
    dfr.respond(`/api/novel-forge/projects/${jia}`, { title: '甲书' });
    await p1;

    assert.equal(controller.state.selected, '乙', 'selected 不被慢响应拉回');
    assert.equal(controller.state.detail?.title, '乙书', '★ 甲的 detail 不得覆盖乙的');
    assert.equal(controller.state.draft, '乙的第一章', '★ 甲的章正文不得覆盖乙的——否则接着点保存就会写错书');
    assert.equal(controller.state.error, '', '丢弃是静默的：不该给用户报错');
});

test('★ 陈旧响应守卫：快速连点两章，后点的章必须赢（draft 与 chapterNo 永远同章）', async () => {
    // detail / 目录 / 要素 / 提案走 auto 立即回；只有章正文挂起，手动控序。
    // 用锚定结尾的正则：/chapters$ 只命中目录、不误伤 /chapters/N 的正文请求。
    const shu = encodeURIComponent('书');
    const dfr = gatedFetch([
        { match: new RegExp(`/projects/${shu}(\\?.*)?$`), value: { title: '书' } },
        { match: /\/chapters$/, value: [] },
        { match: /\/elements$/, value: {} },
        { match: /\/proposals$/, value: { proposals: [] } },
    ]);
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: dfr.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });

    const p = controller.handleAction('open', { dataset: { id: '书' } });
    dfr.respond(`/api/novel-forge/projects/${shu}/chapters/1`, '第一章正文');
    await p;
    assert.equal(controller.state.draft, '第一章正文');

    // 章号输入框连切两章：先点第 3 章、再点第 2 章；第 3 章响应先回、第 2 章后回。
    // 走真事件代理（input 事件 + data-field），不是直呼内部函数——契约是视图派发的那条路。
    const root = new dom.El('div');
    controller.attach(root);
    const input = new dom.El('input');
    input.dataset.field = 'chapterNo';
    root.append(input);

    input.value = '3';
    input.dispatch('input');
    input.value = '2';
    input.dispatch('input');
    await dfr.settle();

    dfr.respond(`/api/novel-forge/projects/${shu}/chapters/3`, '第三章正文'); // 慢到的旧请求
    await dfr.settle();
    assert.equal(controller.state.draft, '第一章正文', '第 3 章响应到达时 chapterNo 已是 2：不得覆盖');
    assert.equal(controller.state.chapterNo, 2);

    dfr.respond(`/api/novel-forge/projects/${shu}/chapters/2`, '第二章正文'); // 后点的章后回
    await dfr.settle();
    assert.equal(controller.state.draft, '第二章正文', '★ 后点的章必须赢——draft 与 chapterNo 同章，保存才不会写错章');
    assert.equal(controller.state.chapterNo, 2);
    assert.equal(controller.state.error, '');
});

test('★ genreLabel：常见英文题材映射中文，映射表外原样透传，空值返回空串', async () => {
    const { genreLabel } = await import('../src/client/genre.js');
    assert.equal(genreLabel('fantasy'), '奇幻', '面板早期默认值 fantasy 必须显示成中文');
    assert.equal(genreLabel('Sci-Fi'), '科幻', '忽略大小写与连字符');
    assert.equal(genreLabel('Science Fiction'), '科幻', '全称也能命中');
    assert.equal(genreLabel('都市异能·现代修真'), '都市异能·现代修真', '已是中文的原样透传');
    assert.equal(genreLabel('赛博武侠'), '赛博武侠', '表外自造词不动');
    assert.equal(genreLabel('  fantasy  '), '奇幻', '先 trim 再查表');
    assert.equal(genreLabel(''), '', '空题材不出 chip');
    assert.equal(genreLabel(null), '', 'null 安全');
});

test('★ 列表克隆：确认后 POST /projects/:id/clone 带新书目录名；空名被拦；缺 data-id 报错', async () => {
    const { requests, controller } = bootBook();
    await controller.refreshProjects();
    // 打开克隆表单（互斥：开克隆要关掉改名/删除确认）
    await controller.handleAction('clone-open', { dataset: { id: '示例书' } });
    assert.equal(controller.state.clone?.id, '示例书', '克隆表单打开');
    assert.equal(controller.state.clone.value, '', '新书目录名预填为空（让用户自己起名）');
    // 反向锁定：按钮缺 data-id 必须报错，不许静默（同 play-from / read-chapter 契约）
    await controller.handleAction('clone-open', { dataset: {} });
    assert.match(controller.state.error, /data-id/, '缺书名参数必须给可读报错');
    // 空目录名被拦，不发请求
    await controller.handleAction('clone-confirm', { dataset: {} });
    assert.equal(controller.state.error, '新书目名不能为空', '空目录名被拦');
    assert.ok(!requests.some((r) => r.url.includes('/clone')), '空名没发 clone 请求');
    // 填目录名提交 → POST /projects/:id/clone，body 带新书名与会话
    controller.state.clone.value = '示例书-模板';
    await controller.handleAction('clone-confirm', { dataset: {} });
    const req = requests.find((r) => r.url.includes('/clone'));
    assert.ok(req, '发出了 clone 请求');
    assert.equal(req.init.method, 'POST', 'clone 是 POST');
    const body = JSON.parse(req.init.body);
    assert.equal(body.newBook, '示例书-模板', 'body 带新书目录名');
    assert.ok(body.session, 'body 带会话戳（新书归属本会话）');
    assert.equal(controller.state.clone, null, '克隆后表单关闭');
});

// ── 0.13.2 UI 审查修复：删除确认 / 异步反馈可见性 / 列表筛选 / 非受控输入 ──

/** 深度收集元素树里命中谓词的节点（children 挂 props.children，数组/单节点都打散）。 */
function collect(el, pred, out = []) {
    if (!el || typeof el !== 'object') return out;
    if (pred(el)) out.push(el);
    const kids = el.props?.children;
    if (Array.isArray(kids)) for (const k of kids) collect(k, pred, out);
    else if (kids !== undefined && kids !== null) collect(kids, pred, out);
    return out;
}

test('★ 批量逐章留痕：真实渲染失败原因、阶段、路由、次数、耗时与 tokens', () => {
    const { BatchRecordsView } = boot().mod.exports.__internals;
    const tree = BatchRecordsView({ checkpoint: {
        status: 'partial',
        records: [
            { chapter: 2, status: 'failed', stage: 'generate', code: 'ENGINE_TIMEOUT', reason: '模型调用超时',
                attempts: 2, durationMs: 1250, route: { provider: 'fixture-provider', model: 'fixture-model' },
                usage: { inputTokens: 300, outputTokens: 50 } },
            { chapter: 1, status: 'completed', stage: 'commit', title: '第一章', chars: 2345, version: 3,
                attempts: 1, durationMs: 500, usage: { inputTokens: 100, outputTokens: 40 } },
        ],
    } });
    const textOf = (node) => {
        if (node === null || node === undefined || typeof node === 'boolean') return '';
        if (typeof node === 'string' || typeof node === 'number') return String(node);
        if (Array.isArray(node)) return node.map(textOf).join('');
        return textOf(node.props?.children);
    };
    const text = textOf(tree);
    assert.ok(text.indexOf('第 1 章') < text.indexOf('第 2 章'), '记录按章号排序，不按异步完成顺序');
    assert.match(text, /第一章 2345 字 v3/);
    assert.match(text, /模型调用超时/);
    assert.match(text, /生成阶段/);
    assert.match(text, /fixture-provider\/fixture-model/);
    assert.match(text, /调用 2 次/);
    assert.match(text, /模型 1\.3s/);
    assert.match(text, /350 tokens/);
    assert.match(text, /已写入断点，重开面板仍可看/);
});

test('★ 批量控制器采用服务端最新 checkpoint，旧断点记录被替换而不是滞留', async () => {
    const checkpoint = {
        status: 'partial', from: 2, count: 1, completed: [], failed: [2],
        records: [{ chapter: 2, status: 'failed', stage: 'generate', reason: '新失败原因', attempts: 2 }],
    };
    const seq = scriptedFetch([
        { value: { resumed: false, stats: { committed: 0, failed: 1 }, checkpoint, results: [] } },
        { value: [] },
        { value: { proposals: [] } },
    ]);
    const mod = loadClient(createDom(), BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    controller.state.selected = '书A';
    controller.state.detail = {
        title: '书A',
        batchCheckpoint: { status: 'running', records: [{ chapter: 2, reason: '旧失败原因' }] },
    };
    controller.state.batchFrom = 2;
    controller.state.batchCount = 1;
    await controller.handleAction('draft-batch', { dataset: {} });
    assert.equal(controller.state.error, '');
    assert.deepEqual(controller.state.batchResult.checkpoint, checkpoint);
    assert.deepEqual(controller.state.detail.batchCheckpoint, checkpoint);
    assert.notEqual(controller.state.detail.batchCheckpoint.records[0].reason, '旧失败原因');
    const batchRequest = seq.requests.find((r) => r.url.includes('/draft-batch'));
    assert.ok(JSON.parse(batchRequest.init.body).invocationNonce, '批量请求带幂等键');
});

test('★ 幂等键：网络结果不明时重试复用同一 nonce', async () => {
    const seq = scriptedFetch([
        { reject: 'socket lost' },
        { value: { resumed: false, replayed: true, stats: { committed: 1, failed: 0 }, checkpoint: { records: [] }, results: [] } },
        { value: [] },
        { value: { proposals: [] } },
    ]);
    const mod = loadClient(createDom(), BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    controller.state.selected = '书A';
    controller.state.detail = { title: '书A', batchCheckpoint: { records: [] } };
    await controller.handleAction('draft-batch', { dataset: {} });
    assert.match(controller.state.error, /网络错误/);
    await controller.handleAction('draft-batch', { dataset: {} });
    const calls = seq.requests.filter((r) => r.url.includes('/draft-batch'));
    assert.equal(calls.length, 2);
    const first = JSON.parse(calls[0].init.body).invocationNonce;
    const second = JSON.parse(calls[1].init.body).invocationNonce;
    assert.equal(second, first);
    assert.match(controller.state.notice, /未重复生成或落章/);
});

test('★ 失败恢复：真实动作取候选进编辑器，不直接写正文；未保存草稿不被覆盖', async () => {
    const seq = scriptedFetch([
        { value: { id: 'RDEMO', chapter: 3, chars: 12, partialText: '恢复出来的半截正文', stale: false } },
        { value: '' },
    ]);
    const mod = loadClient(createDom(), BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    controller.state.selected = '书A';
    controller.state.draftModified = true;
    controller.state.draft = '不能丢的手改稿';
    await controller.handleAction('recovery-load', { dataset: { id: 'RDEMO' } });
    assert.equal(seq.requests.length, 0);
    assert.match(controller.state.error, /未保存/);

    controller.state.draftModified = false;
    controller.state.error = '';
    await controller.handleAction('recovery-load', { dataset: { id: 'RDEMO' } });
    assert.equal(controller.state.chapterNo, 3);
    assert.equal(controller.state.draft, '恢复出来的半截正文');
    assert.equal(controller.state.draftModified, true);
    assert.match(controller.state.notice, /尚未写入正文/);
    assert.equal(seq.requests.some((r) => r.init.method === 'POST'), false);
});

test('★ 审稿项筛选：真实复选框驱动选择，未选项与指导按契约进入请求体', async () => {
    const seq = scriptedFetch([
        { value: { chapter: 1, version: 4, issues: [
            { id: 'I1', paragraph: 1, issues: ['第一段问题'] },
            { id: 'I2', paragraph: 2, issues: ['第二段问题'] },
        ] } },
        { value: { proposalId: 'P2', chars: 100, deltaChars: 2, warnings: ['幂等回执未落盘'] } },
        { value: { proposals: [] } },
    ]);
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    Object.assign(controller.state, {
        selected: '书A', chapterNo: 1, chapterList: [{ no: 1, title: '一', chars: 100 }],
        detail: { chapters: { 1: {} } }, draftModified: false, detailTab: 'write',
    });
    await controller.handleAction('review-options', { dataset: {} });
    assert.deepEqual(controller.state.reviewSelectedIssueIds, ['I1', 'I2']);

    const view = mod.exports.__internals.ProjectDetailView({ state: controller.state });
    const first = collect(view, (e) => e.props?.['data-field'] === 'review-issue' && e.props?.['data-id'] === 'I1')[0];
    const guidance = collect(view, (e) => e.props?.['data-field'] === 'review-guidance')[0];
    assert.ok(first && guidance, '真实视图必须渲染审稿复选框与指导输入');
    const root = new dom.El('div'); controller.attach(root);
    const checkbox = new dom.El('input');
    checkbox.dataset.field = first.props['data-field']; checkbox.dataset.id = first.props['data-id']; checkbox.checked = false;
    root.append(checkbox); checkbox.dispatch('change');
    const input = new dom.El('textarea'); input.dataset.field = guidance.props['data-field']; input.value = '只收第二段，别动结尾';
    root.append(input); input.dispatch('input');
    assert.deepEqual([...controller.state.reviewSelectedIssueIds], ['I2']);

    await controller.handleAction('polish', { dataset: {} });
    const request = seq.requests.find((r) => r.url.includes('/polish'));
    const body = JSON.parse(request.init.body);
    assert.deepEqual(body.selectedIssueIds, ['I2']);
    assert.equal(body.chapterVersion, 4);
    assert.equal(body.guidance, '只收第二段，别动结尾');
    assert.ok(!body.selectedIssueIds.includes('I1'), '未选意见不得发往服务端');
    assert.match(controller.state.notice, /幂等回执未落盘/, '成功响应里的警示必须在面板可见');
});

test('★ 持久批注：真实解决/重开按钮提交 data-id 与 data-choice', async () => {
    const seq = scriptedFetch([
        { value: { annotation: { id: 'A1', status: 'resolved', resolvedAt: 'now' } } },
        { value: { annotation: { id: 'A1', status: 'open', resolvedAt: null } } },
    ]);
    const mod = loadClient(createDom(), BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    Object.assign(controller.state, {
        selected: '书A', chapterNo: 2, chapterList: [{ no: 2, title: '二', chars: 100 }],
        detail: { chapters: { 2: {} } }, reviewVisible: true, reviewIssues: [
            { id: 'A1', status: 'open', paragraph: 3, quote: '需要处理的段落', issues: ['段落需要复核'] },
        ], reviewSelectedIssueIds: ['A1'], detailTab: 'write',
    });
    const firstView = mod.exports.__internals.ProjectDetailView({ state: controller.state });
    const resolve = collect(firstView, (element) => element.props?.['data-action'] === 'annotation-status'
        && element.props?.['data-id'] === 'A1' && element.props?.['data-choice'] === 'resolved')[0];
    assert.ok(resolve, '真实审稿视图必须渲染带持久 id 的解决按钮');
    await controller.handleAction(resolve.props['data-action'], { dataset: {
        id: resolve.props['data-id'], choice: resolve.props['data-choice'],
    } });
    assert.equal(controller.state.reviewIssues[0].status, 'resolved');
    assert.deepEqual(controller.state.reviewSelectedIssueIds, []);
    assert.equal(JSON.parse(seq.requests[0].init.body).status, 'resolved');

    const secondView = mod.exports.__internals.ProjectDetailView({ state: controller.state });
    const reopen = collect(secondView, (element) => element.props?.['data-action'] === 'annotation-status'
        && element.props?.['data-id'] === 'A1' && element.props?.['data-choice'] === 'open')[0];
    assert.ok(reopen, '已解决批注必须能按同一 id 重开');
    await controller.handleAction(reopen.props['data-action'], { dataset: {
        id: reopen.props['data-id'], choice: reopen.props['data-choice'],
    } });
    assert.equal(controller.state.reviewIssues[0].status, 'open');
    assert.equal(JSON.parse(seq.requests[1].init.body).status, 'open');
});

test('★ 档案抽取：真实编辑与取消勾选后只提交所选项', async () => {
    const pending = { id: 'E1', status: 'pending', from: 1, to: 1, items: [
        { id: 'X1', kind: 'character', status: 'pending', name: '林砚', content: '旧钥匙随身。', aliases: ['阿砚'], chapter: 1, quote: '林砚带着旧钥匙。' },
        { id: 'X2', kind: 'worldbook', status: 'pending', name: '城南渡口', content: '涨潮封闭。', aliases: [], keywords: ['城南渡口'], chapter: 1, quote: '城南渡口涨潮封闭。' },
    ] };
    const seq = scriptedFetch([
        { value: { proposals: [], extractionProposals: [pending] } },
        { value: { count: 1 } },
        { value: { proposals: [], extractionProposals: [{ ...pending, status: 'partial', items: [
            { ...pending.items[0], status: 'applied' }, pending.items[1],
        ] }] } },
        { value: { characters: [], worldbook: [] } },
    ]);
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    controller.state.selected = '书A';
    await controller.loadProposals('书A');
    const view = mod.exports.__internals.ExtractionProposalView({ state: controller.state });
    const name = collect(view, (element) => element.props?.['data-field'] === 'extraction-name'
        && element.props?.['data-id'] === 'X1')[0];
    const unchecked = collect(view, (element) => element.props?.['data-field'] === 'extraction-selected'
        && element.props?.['data-id'] === 'X2')[0];
    const apply = collect(view, (element) => element.props?.['data-action'] === 'extraction-apply'
        && element.props?.['data-id'] === 'E1')[0];
    assert.ok(name && unchecked && apply, '真实抽取视图必须渲染编辑、选择和应用控件');
    const root = new dom.El('div'); controller.attach(root);
    const input = new dom.El('input');
    input.dataset.field = name.props['data-field']; input.dataset.pid = name.props['data-pid']; input.dataset.id = name.props['data-id'];
    input.value = '林砚（人工订正）'; root.append(input); input.dispatch('input');
    const checkbox = new dom.El('input');
    checkbox.dataset.field = unchecked.props['data-field']; checkbox.dataset.pid = unchecked.props['data-pid']; checkbox.dataset.id = unchecked.props['data-id'];
    checkbox.checked = false; root.append(checkbox); checkbox.dispatch('change');
    await controller.handleAction(apply.props['data-action'], { dataset: { id: apply.props['data-id'] } });
    const request = seq.requests.find((entry) => entry.url.includes('/extraction-proposals/E1/apply'));
    const body = JSON.parse(request.init.body);
    assert.equal(body.items.length, 1);
    assert.equal(body.items[0].id, 'X1');
    assert.equal(body.items[0].name, '林砚（人工订正）');
    assert.ok(!body.items.some((item) => item.id === 'X2'), '取消勾选的世界书候选不得提交');
    assert.match(controller.state.notice, /未勾选项仍留/);
});

test('★ 逐段合并：真实选项按钮改选择，应用带当前版本/哈希；未保存草稿先拦住', async () => {
    const seq = scriptedFetch([
        { value: { chapter: 1, version: 3, gate: null, impact: null } },
        { value: { proposals: [] } },
        { value: [] },
        { value: '合并后正文' },
    ]);
    const mod = loadClient(createDom(), BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    Object.assign(controller.state, {
        selected: '书A', chapterNo: 1, draftModified: false,
        proposalDetail: { id: 'P1', loading: false, error: '', data: {
            id: 'P1', chapter: 1, content: '甲提案\n\n乙', baseContent: '甲\n\n乙', currentContent: '甲当前\n\n乙当前',
            latestVersion: 2, currentHash: '0123456789abcdef',
        } },
    });
    controller.state.draftModified = true;
    await controller.handleAction('proposal-merge-open', { dataset: { id: 'P1' } });
    assert.match(controller.state.error, /未保存/);
    assert.equal(seq.requests.length, 0);

    controller.state.draftModified = false; controller.state.error = '';
    await controller.handleAction('proposal-merge-open', { dataset: { id: 'P1' } });
    assert.equal(controller.state.proposalMerge.conflicts, 1);
    const conflict = controller.state.proposalMerge.rows.find((row) => row.conflict);
    assert.equal(conflict.defaultChoice, 'current');
    const view = mod.exports.__internals.ProposalMergeView({ state: controller.state, proposal: { id: 'P1' } });
    const choice = collect(view, (e) => e.props?.['data-action'] === 'proposal-merge-choice'
        && e.props?.['data-row'] === conflict.id && e.props?.['data-choice'] === 'proposal')[0];
    assert.ok(choice, '真实合并视图必须渲染冲突的提案选择');
    await controller.handleAction('proposal-merge-choice', { dataset: {
        id: choice.props['data-id'], row: choice.props['data-row'], choice: choice.props['data-choice'],
    } });
    await controller.handleAction('proposal-merge-apply', { dataset: { id: 'P1' } });
    const request = seq.requests.find((r) => r.url.includes('/merge'));
    const body = JSON.parse(request.init.body);
    assert.equal(body.currentVersion, 2);
    assert.equal(body.currentHash, '0123456789abcdef');
    assert.equal(body.content, '甲提案\n\n乙当前');
    assert.equal(controller.state.proposalMerge, null);
});

test('★ 前章影响：真实按钮取只读报告，直接与不可判定分组展示', async () => {
    const seq = scriptedFetch([{ value: {
        chapter: 1, checked: 2, notice: '只提示，不自动重写。',
        affected: [{ chapter: 2, title: '二', kind: 'direct', via: 1, reasons: ['前章已变'], outline: { exists: true } }],
        unknown: [{ chapter: 3, title: '三', reason: '没有来源记录' }],
    } }]);
    const mod = loadClient(createDom(), BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    Object.assign(controller.state, { selected: '书A', chapterNo: 1, chapterList: [{ no: 1 }], detail: { chapters: { 1: {} } }, detailTab: 'write' });
    await controller.handleAction('impact', { dataset: {} });
    assert.ok(seq.requests[0].url.includes('/chapters/1/impact'));
    assert.equal(controller.state.impact.affected[0].kind, 'direct');
    const view = mod.exports.__internals.ProjectDetailView({ state: controller.state });
    const text = JSON.stringify(view);
    assert.match(text, /直接影响/);
    assert.match(text, /无法判定/);
});

test('★ Feedback：错误是 alert、通知是 status——异步反馈读屏必须能听到', () => {
    const { mod } = boot();
    const { Feedback } = mod.exports.__internals;
    assert.equal(Feedback({ tone: 'err' }, '炸了').props.role, 'alert');
    assert.equal(Feedback({ tone: 'ok' }, '好了').props.role, 'status');
    assert.equal(Feedback({}, '默认').props.role, 'status', '缺省 polite');
});

test('★ projectMatches：书名/目录名/显示题材子串匹配，空白查询全过', () => {
    const { projectMatches } = boot().mod.exports.__internals;
    const p = { name: 'xinghai', title: '示例书', genre: 'xuanhuan' };
    assert.equal(projectMatches(p, ''), true);
    assert.equal(projectMatches(p, '   '), true, '纯空白等同未筛');
    assert.equal(projectMatches(p, '示例'), true, '书名中文子串匹配');
    assert.equal(projectMatches(p, 'XINGHAI'), true, '目录名大小写不敏感');
    assert.equal(projectMatches(p, '玄幻'), true, '按显示层映射后的中文题材匹配');
    assert.equal(projectMatches(p, '科幻'), false);
});

test('★ 列表视图：书名输入非受控（defaultValue+key）；书 >8 本才出筛选框且能筛中', () => {
    const { ProjectListView } = boot().mod.exports.__internals;
    const books = (n) => Array.from({ length: n }, (_, i) => ({
        name: `b${i}`, title: `书${i}`, genre: 'xuanhuan', stage: 'topic', chapters: i,
    }));
    const base = (over) => ({ creating: false, title: '', titleReset: 0, error: '', notice: '',
        loading: false, unclaimed: [], filter: '', projects: [], ...over });

    // 3 本：不出筛选框；书名输入必须非受控（每键全列表重渲染是白烧）
    const few = ProjectListView({ state: base({ projects: books(3) }) });
    assert.equal(collect(few, (e) => e.props?.['data-field'] === 'project-filter').length, 0, '书少不渲染筛选框');
    const titleInput = collect(few, (e) => e.props?.['data-field'] === 'title')[0];
    assert.ok(titleInput, '书名输入框在');
    assert.equal(titleInput.props.value, undefined, '★ 非受控：不挂 value');
    assert.ok(titleInput.props.defaultValue !== undefined, '非受控：有 defaultValue');
    assert.ok(String(titleInput.key ?? '').startsWith('title-'), 'key 带 titleReset：创建成功 bump 即清空（真 React 把 key 摘出 props，挂在元素上）');
    assert.equal(titleInput.props['aria-label'], '新书书名', '输入框要可读屏');

    // 10 本 + 筛选「书3」：出筛选框，只渲染命中的 1 张书卡
    const many = ProjectListView({ state: base({ projects: books(10), filter: '书3' }) });
    assert.equal(collect(many, (e) => e.props?.['data-field'] === 'project-filter').length, 1, '书多出筛选框');
    assert.equal(collect(many, (e) => e.props?.['data-action'] === 'open').length, 1, '筛选后只渲染命中的书卡');

    // 筛不中：给空态文案，不留空白
    const none = ProjectListView({ state: base({ projects: books(10), filter: '不存在的书' }) });
    assert.equal(collect(none, (e) => e.props?.['data-action'] === 'open').length, 0);
    assert.ok(JSON.stringify(none).includes('没有匹配的书'), '筛不中要给空态');
});

test('★ 列表筛选输入走事件代理进 state.filter', () => {
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: gatedFetch().fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    const root = new dom.El('div');
    controller.attach(root);
    const input = new dom.El('input');
    input.dataset.field = 'project-filter';
    root.append(input);
    input.value = '星';
    input.dispatch('input');
    assert.equal(controller.state.filter, '星');
});

test('★ 世界书删除必须两步确认：第一击只点亮确认行，确认击才发 DELETE', async () => {
    const dfr = gatedFetch([
        { match: /\/worldbook\/[^/]+$/, value: [
            { id: 3, name: '乱葬岗', keywords: ['乱葬岗'], content: 'x', priority: 50, enabled: true, always_active: false, book_id: '书' },
            { id: 9, name: '红泥', keywords: [], content: '', priority: 10, enabled: false, always_active: true, book_id: '书' },
        ] },
        { match: /\/worldbook\/[^/]+\/\d+$/, value: { deleted: true } },
    ]);
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: dfr.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    await controller.handleAction('goto-lorebook', { dataset: { id: '书' } });
    assert.equal(controller.state.view, 'lorebook');
    assert.equal(controller.state.loreEntries.length, 2);

    const dels = () => dfr.requests.filter((r) => (r.init?.method ?? '') === 'DELETE');
    await controller.handleAction('lore-delete', { dataset: { id: '3' } });
    assert.equal(dels().length, 0, '★ 第一击不许发 DELETE');
    assert.equal(controller.state.loreDeleteId, '3', '确认态点亮');

    await controller.handleAction('lore-delete-cancel', { dataset: {} });
    assert.equal(controller.state.loreDeleteId, null, '取消清掉确认态');
    await controller.handleAction('lore-delete', { dataset: { id: '3' } });
    assert.equal(dels().length, 0, '取消后再点又是第一击');

    await controller.handleAction('lore-delete', { dataset: { id: '3' } });
    assert.equal(dels().length, 1, '确认击才发 DELETE');
    assert.ok(dels()[0].url.includes('/worldbook/'), '目标是世界书端点');
    assert.equal(controller.state.loreDeleteId, null, '删除后清掉确认态');
});

test('★ 世界书「编辑/启用停用」对工具生成的字符串 id（W1）必须生效——曾 Number 强转静默失效', async () => {
    // 用视图真实渲染出的属性驱动控制器（不照实现手编 dataset）：条目 id 是字符串 'W1'
    const { LorebookView } = boot().mod.exports.__internals;
    const entries = [{ id: 'W1', name: '灯律', keywords: ['灯律'], content: '禁借火。', priority: 50, enabled: true, always_active: false, book_id: '书' }];
    const view = LorebookView({ state: { selected: '书', loreEntries: entries, loreForm: { mode: 'none' }, loreDeleteId: null, loreBusy: false } });
    const toggleBtn = collect(view, (e) => e.props?.['data-action'] === 'lore-toggle')[0];
    const editBtn = collect(view, (e) => e.props?.['data-action'] === 'lore-edit')[0];
    assert.equal(toggleBtn?.props?.['data-id'], 'W1', '视图把条目 id 原样写进 data-id');
    assert.equal(editBtn?.props?.['data-id'], 'W1');

    const dfr = gatedFetch([
        { match: /\/worldbook\/[^/]+$/, value: entries },
        { match: /\/worldbook\/[^/]+\/W1$/, value: { ...entries[0], enabled: false } },
    ]);
    const mod = loadClient(createDom(), BUNDLE, { fetch: dfr.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    await controller.handleAction('goto-lorebook', { dataset: { id: '书' } });
    assert.equal(controller.state.loreEntries.length, 1);

    // 编辑：必须打开编辑表单（曾是 Number('W1')=NaN → find 落空 → 静默无反应）
    await controller.handleAction('lore-edit', { dataset: { id: editBtn.props['data-id'] } });
    assert.equal(controller.state.loreForm?.mode, 'edit', '★ 字符串 id 条目必须能打开编辑表单');
    assert.equal(controller.state.loreForm?.id, 'W1');

    // 启用/停用：必须真的发 PUT（曾静默 return，界面毫无变化）
    await controller.handleAction('lore-toggle', { dataset: { id: toggleBtn.props['data-id'] } });
    const puts = dfr.requests.filter((r) => (r.init?.method ?? '') === 'PUT');
    assert.equal(puts.length, 1, '★ 字符串 id 条目必须真的发 PUT，不许静默 return');
    assert.ok(puts[0].url.includes('/W1'), '目标是该条目');

    // 删除（两步确认）：三步都用视图真实渲染出的 data-id，别手编
    const delBtn = collect(view, (e) => e.props?.['data-action'] === 'lore-delete')[0];
    assert.equal(delBtn?.props?.['data-id'], 'W1');
    await controller.handleAction('lore-delete', { dataset: { id: delBtn.props['data-id'] } });
    assert.equal(controller.state.loreDeleteId, 'W1', '第一步只点亮确认行，不发 DELETE');
    assert.equal(dfr.requests.filter((r) => (r.init?.method ?? '') === 'DELETE').length, 0);
    // 确认态二次渲染：确认钮仍带同一条目 id（真机属性）
    const confirmView = LorebookView({ state: { ...controller.state, loreForm: { mode: 'none' } } });
    const confirmBtn = collect(confirmView, (e) => e.props?.['data-action'] === 'lore-delete')[0];
    assert.equal(confirmBtn?.props?.['data-id'], 'W1', '确认态按钮 data-id 不漂移');
    await controller.handleAction('lore-delete', { dataset: { id: confirmBtn.props['data-id'] } });
    const dels = dfr.requests.filter((r) => (r.init?.method ?? '') === 'DELETE');
    assert.equal(dels.length, 1, '★ 二次点击必须真的发 DELETE（字符串 id 也要能删）');
    assert.ok(dels[0].url.includes('/W1'));
    assert.equal(controller.state.loreDeleteId, null, '删除后清掉确认态');
});

test('★ 提案卡富化：👁 查看拉全文展开（再点收起）；提案号缺失必须报错——提案不再只有「第 N 章」', async () => {
    const { requests, controller } = bootBook();
    await controller.handleAction('open', { dataset: { id: '示例书' } });

    // 队列富化：章标题 / 理由 / 摘要随列表落 state（视图直接可显示）
    assert.equal(controller.state.proposals?.length, 1, '提案队列落到 state');
    assert.equal(controller.state.proposals[0].title, '初入试炼地');
    assert.equal(controller.state.proposals[0].reason, '补章末钩子');
    assert.ok(controller.state.proposals[0].preview);

    // 👁 查看 → 拉全文展开
    await controller.handleAction('proposal-view', { dataset: { id: 'P1-x' } });
    assert.ok(requests.some((r) => /\/proposals\/P1-x($|\?)/.test(r.url)), '★ 查看必须真的去取该提案全文');
    assert.equal(controller.state.proposalDetail?.id, 'P1-x');
    assert.ok(controller.state.proposalDetail?.data?.content?.includes('修订后的全文'), '全文落进展开区');

    // 再点一次收起
    await controller.handleAction('proposal-view', { dataset: { id: 'P1-x' } });
    assert.equal(controller.state.proposalDetail, null, '再点收起必须清空');

    // 反向锁定：提案号缺失必须报错，不许静默（同 play-from / read-chapter 契约）
    controller.state.error = '';
    await controller.handleAction('proposal-view', { dataset: {} });
    assert.match(controller.state.error, /提案号/, '★ 拿不到提案号必须给可读报错');
});

// ── 会话过滤空 → 回落显示全部（0.13.2 真机实锤：宿主 slot inject 的会话标识
//    与工具写入 novel.json 的 session id 可能不同源——session-watch 用 sessions
//    服务的 id 能探到书，面板用 slot 的 id 过滤却是空）──

test('★ 会话过滤为空但全量有书：自动回落显示全部并标记 sessionFallback', async () => {
    const calls = [];
    const fetch = (url) => {
        calls.push(String(url));
        const isAll = !url.includes('session=') && !url.includes('scope=');
        return Promise.resolve({
            json: () => Promise.resolve({
                ok: true,
                value: isAll ? [{ name: '示例书' }] : [],
            }),
        });
    };
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 'slot-side-id' });

    await controller.refreshProjects();

    assert.ok(calls.includes('/api/novel-forge/projects?session=slot-side-id'), '先按会话过滤查一次');
    assert.ok(calls.some((u) => u === '/api/novel-forge/projects'), '★ 过滤为空要补一次全量');
    assert.equal(controller.state.projects.length, 1, '回落后的全量书目要落到 state.projects');
    assert.equal(controller.state.sessionFallback, true, '★ 标记回落，视图据此显示说明条');
});

test('★ 会话过滤非空：不回落、sessionFallback=false（不多发全量请求）', async () => {
    const calls = [];
    const fetch = (url) => {
        calls.push(String(url));
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: [{ name: '书A' }] }) });
    };
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });

    await controller.refreshProjects();

    assert.equal(controller.state.sessionFallback, false);
    assert.equal(calls.filter((u) => u === '/api/novel-forge/projects').length, 0,
        '过滤有结果就不该再打全量');
});

test('★ 会话过滤与全量都为空：sessionFallback=false，视图走「还没有项目」空态', async () => {
    const seq = scriptedFetch([{ value: [] }, { value: [] }, { value: [] }]);
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });

    await controller.refreshProjects();

    assert.equal(controller.state.projects.length, 0);
    assert.equal(controller.state.sessionFallback, false, '全量也空就不是回落场景');
});

// ── 会话 id 校正（0.13.2：slot inject 标识 ≠ 真 agent 会话 id 时，发请求前
//    用 resolveSessionId（sessions 服务同源）对齐 —— parent 锚定/过滤/创建全落真 id）──

test('★ resolveSessionId 提供真 id：列表请求按真 id 过滤，state.sessionId 被校正', async () => {
    const calls = [];
    const fetch = (url, init) => {
        calls.push({ url: String(url), body: init && init.body ? JSON.parse(init.body) : null });
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: [] }) });
    };
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch });
    const controller = mod.exports.__internals.createForgeController({
        sessionId: 'slot-side-id',
        resolveSessionId: () => 'session-real-1',
    });

    await controller.refreshProjects();
    const urls = calls.map((c) => c.url).join(' , ');
    assert.ok(calls.some((c) => c.url === '/api/novel-forge/projects?session=session-real-1'),
        '列表要按真会话 id 过滤（请求：' + urls + '）');
    assert.equal(controller.state.sessionId, 'session-real-1', 'state 里也换成真 id');
});

test('★ 润色/校对的请求体带校正后的真会话 id（服务端 agents.get 靠它锚定父 agent）', async () => {
    const calls = [];
    const fetch = (url, init) => {
        calls.push({ url: String(url), body: init && init.body ? JSON.parse(init.body) : null });
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: { proposalId: 'p1', chars: 100, deltaChars: 2 } }) });
    };
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch });
    const controller = mod.exports.__internals.createForgeController({
        sessionId: 'slot-side-id',
        resolveSessionId: () => 'session-real-2',
    });
    controller.state.selected = '某书';
    controller.state.chapterNo = 1;

    await controller.handleAction('proofread', { dataset: {} });

    const post = calls.find((c) => c.url.indexOf('/chapters/1/proofread') !== -1);
    assert.ok(post, '必须发出校对请求');
    assert.equal(post.body.session, 'session-real-2', '请求体的 session 必须是真会话 id');
});

test('★ resolver 抛错：留在 slot inject 的 id 上（不炸不丢会话）', async () => {
    const calls = [];
    const fetch = (url) => { calls.push(String(url)); return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: [{ name: '书A' }] }) }); };
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch });
    const controller = mod.exports.__internals.createForgeController({
        sessionId: 'slot-fallback',
        resolveSessionId: () => { throw new Error('sessions 面不可得'); },
    });

    await controller.refreshProjects();
    assert.equal(controller.state.sessionId, 'slot-fallback', 'resolver 抛错不得清掉会话 id');
    assert.ok(calls.some((u) => u.indexOf('session=slot-fallback') !== -1), '退回 slot inject 的 id 继续请求');
});

// ── 0.13.7 复核补账 ──
// 这一批全部来自「修复复核」：四项都曾在实现层修好、却在别处静默失效，
// 而既有测试面（只测控制器读到的参数、不测渲染结果 / 不测被丢弃的返回字段）拦不住。

/** 一本小书的完整 REST 路由；applyValue 决定「应用提案」端点返回什么。 */
function forgeRouter(requests, { applyValue, onDelete } = {}) {
    const respond = (value) => Promise.resolve({ json: () => Promise.resolve({ ok: true, value }) });
    return (url, init) => {
        const u = decodeURIComponent(String(url));
        requests.push({ url: u, init });
        if (init?.method === 'POST' && /\/proposals\/[^/?]+\/apply($|\?)/.test(u)) {
            return respond(applyValue ?? { chapter: 1, version: 2, gate: null });
        }
        if (init?.method === 'DELETE') return onDelete ?? respond({});
        if (/\/proposals($|\?)/.test(u)) return respond({ proposals: [] });
        if (/\/elements($|\?)/.test(u)) {
            return respond({
                meta: null, outline: { full: null, chapterOutlines: [] }, characters: [],
                worldbookCount: 0, glossaryCount: 0, facts: [], foreshadows: [],
            });
        }
        if (/\/chapters\/\d+($|\?)/.test(u)) return respond('第一章正文。');
        if (/\/chapters($|\?)/.test(u)) return respond([{ no: 1, title: '第一章', chars: 20, version: 1 }]);
        if (/\/projects\/[^/?]+($|\?)/.test(u)) return respond({ title: '书A', stage: 'planning', chapters: {} });
        return respond([{ name: '书A' }]);
    };
}

function bootWith(fetch) {
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    return { dom, mod, controller };
}

test('★ 应用提案：服务端 gate 的阻断/警告必须进 state 并在文案留痕（面板丢弃 = M6 只修了数据层）', async () => {
    const gate = {
        ok: false,
        blocking: ['第1章 测试角色 已死亡仍行动'],
        warnings: ['悬念保护：隐藏人物「白衣人」在正文出现'],
    };
    const requests = [];
    const { controller } = bootWith(forgeRouter(requests, { applyValue: { chapter: 1, version: 2, gate } }));
    await controller.handleAction('open', { dataset: { id: '书A' } });
    await controller.handleAction('proposal-apply', { dataset: { id: 'P1-x' } });

    assert.ok(controller.state.gateNotice, '★ gate 不许被丢弃：必须有 state 承载');
    assert.deepEqual(controller.state.gateNotice.blocking, gate.blocking, '阻断项原样呈现');
    assert.deepEqual(controller.state.gateNotice.warnings, gate.warnings, '警告项原样呈现');
    assert.equal(controller.state.gateNotice.chapter, 1, '提示要说清是哪一章');
    assert.equal(controller.state.gateNotice.version, 2, '…哪一版');
    assert.match(controller.state.notice, /门禁提示 2 条/, '★ notice 里必须留一句：视图哪天真化漏了也不至于回到静默');
});

test('★ 门禁干净（gate.ok / gate=null）：不制造噪音', async () => {
    for (const gate of [{ ok: true, blocking: [], warnings: [] }, null]) {
        const requests = [];
        const { controller } = bootWith(forgeRouter(requests, { applyValue: { chapter: 1, version: 2, gate } }));
        await controller.handleAction('open', { dataset: { id: '书A' } });
        await controller.handleAction('proposal-apply', { dataset: { id: 'P1-x' } });
        assert.equal(controller.state.gateNotice, null, `gate=${JSON.stringify(gate)} 时不该弹提示`);
        assert.doesNotMatch(controller.state.notice, /门禁提示/, '没问题就别提');
    }
});

test('★ 应用提案到别的章：编辑器自动切过去（提示与正文对齐）', async () => {
    const requests = [];
    const { controller } = bootWith(forgeRouter(requests, { applyValue: { chapter: 3, version: 2, gate: null } }));
    await controller.handleAction('open', { dataset: { id: '书A' } });
    assert.equal(controller.state.chapterNo, 1, '开书默认停在第 1 章');

    await controller.handleAction('proposal-apply', { dataset: { id: 'P3-x' } });

    assert.equal(controller.state.chapterNo, 3, '★ 应用第 3 章的提案后，编辑器必须切到第 3 章（否则提示挂在本章编辑、正文却是第 1 章）');
    assert.ok(requests.some((r) => /\/chapters\/3($|\?)/.test(r.url)), '要真的去载入第 3 章正文');
    assert.match(controller.state.notice, /已切到第 3 章/, '提示里说明已切章');
});

test('★ 应用提案到别的章而当前章有未保存改动：不静默丢弃，先挂起确认', async () => {
    const requests = [];
    const { controller } = bootWith(forgeRouter(requests, { applyValue: { chapter: 3, version: 2, gate: null } }));
    await controller.handleAction('open', { dataset: { id: '书A' } });
    controller.state.draft = '写了一半的字'; controller.state.draftModified = true;

    await controller.handleAction('proposal-apply', { dataset: { id: 'P3-x' } });

    assert.equal(controller.state.chapterNo, 1, '未确认前停在原章，草稿不丢');
    assert.equal(controller.state.discardPending?.kind, 'chapter', '挂起的是切章意图');
    assert.equal(controller.state.discardPending?.no, 3, '目标是第 3 章');
    assert.equal(controller.state.draft, '写了一半的字', '草稿仍在');

    await controller.handleAction('discard-confirm', { dataset: {} });
    assert.equal(controller.state.chapterNo, 3, '确认丢弃后才切到目标章');
});

test('★ 删除确认态不得跨书存活：A 书点过「删除」→ 开 B 书必须回到未确认', async () => {
    const requests = [];
    const { controller } = bootWith(forgeRouter(requests));
    await controller.handleAction('open', { dataset: { id: '书A' } });
    await controller.handleAction('delete', { dataset: {} });
    assert.equal(controller.state.deleteState, 'confirm', '第一步 = 进入确认态');

    await controller.handleAction('open', { dataset: { id: '书B' } });
    assert.equal(controller.state.deleteState, null, '★ openProject 必须清掉上一本书的确认态');

    const deletions = () => requests.filter((r) => r.init?.method === 'DELETE').length;
    const before = deletions();
    await controller.handleAction('delete', { dataset: {} });
    assert.equal(controller.state.deleteState, 'confirm', '在 B 书点「删除」仍然只是确认');
    assert.equal(deletions(), before, '★ 绝不能因为残留的 confirm 就直接把 B 书删了');
});

test('★ goBack 同样清 deleteState（回列表再进详情页，确认态不许复活）', async () => {
    const requests = [];
    const { controller } = bootWith(forgeRouter(requests));
    await controller.handleAction('open', { dataset: { id: '书A' } });
    await controller.handleAction('delete', { dataset: {} });
    await controller.handleAction('back', { dataset: {} });
    assert.equal(controller.state.deleteState, null, '返回时确认态必须归零');
    assert.equal(controller.state.gateNotice, null, '门禁提示也属于上一本书');
});

test('★ 列表删除在途：确认行留在原位，用独立 listDeleting 而非 listDeleteId 哨兵', async () => {
    const requests = [];
    let release;
    const pending = new Promise((resolve) => { release = resolve; });
    const { controller } = bootWith(forgeRouter(requests, {
        onDelete: pending.then(() => ({ json: () => Promise.resolve({ ok: true, value: {} }) })),
    }));

    await controller.handleAction('list-delete', { dataset: { id: '书A' } });
    assert.equal(controller.state.listDeleteId, '书A', '第一步进入待确认');

    const running = controller.handleAction('list-delete', { dataset: { id: '书A' } });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(controller.state.listDeleting, true, '在途必须打独立标记');
    assert.equal(controller.state.listDeleteId, '书A',
        '★ 不许把 listDeleteId 改成 busy 哨兵：确认行按 listDeleteId === p.name 渲染，哨兵会让整行在请求期间消失，视图里的「删除中…」分支也就成了死代码');

    release();
    await running;
    assert.equal(controller.state.listDeleting, false, '收尾必须复位');
    assert.equal(controller.state.listDeleteId, null, '删完确认行收起');
});

test('★ Btn：ariaLabel 与 kebab 的 aria-label 两种写法都必须落到 DOM 属性', () => {
    const { mod } = boot();
    const { Btn } = mod.exports.__internals;
    assert.equal(Btn({ action: 'read-chapter', id: 1, ariaLabel: '阅读第 1 章' }, '📖').props['aria-label'],
        '阅读第 1 章', 'camelCase 入参要写成 aria-label');
    assert.equal(Btn({ action: 'play-from', id: 1, 'aria-label': '从第 1 章开始听' }, '▶').props['aria-label'],
        '从第 1 章开始听',
        '★ kebab 写法同样必须生效：0.13.6 只认 camelCase，而调用点写的是 kebab → 三个图标按钮全部静默失声');
    assert.equal(Btn({ action: 'x' }, '普通按钮').props['aria-label'], undefined, '不传时不得凭空造属性');
});

test('★ 章节目录：纯图标按钮（📖 / ▶）端到端必须带 aria-label，读屏不能只听到 emoji', () => {
    const { mod } = boot();
    const { ChapterListView } = mod.exports.__internals;
    const tree = ChapterListView({
        state: {
            chapterList: [{ no: 1, title: '第一章', chars: 20, version: 2 }],
            chapterListLoading: false, playback: { status: 'idle', currentNo: null },
            reader: { no: 1, title: '第一章', text: '正文', loading: false },
            chapterNo: 1, selected: '书A', batchBusy: false, writing: false, revising: null,
        },
    });
    const textOf = (el) => {
        const c = el.props?.children;
        const v = Array.isArray(c) ? c[0] : c;
        return typeof v === 'string' ? v : '';
    };
    const iconOnly = collect(tree, (el) => el.props?.['data-action']
        && ['📖', '▶', '✕'].includes(textOf(el)));
    assert.ok(iconOnly.length >= 2, `前置：目录里应有图标按钮（实测 ${iconOnly.length} 个）`);
    for (const b of iconOnly) {
        assert.ok(b.props['aria-label'], `★ ${textOf(b)} 按钮必须有 aria-label（视图传的键名要和 Btn 收的键名对上）`);
    }
});

// ── 动作契约对账 ─────────────────────────────────────────────────────────
// 「按钮点了没反应」最隐蔽的一类病根：**视图发出的 data-action 控制器里没有对应 case**，
// 于是点下去静默 no-op（AGENTS.md 第三次学费）。老的交互用例全是手挑动作名直调
// handleAction（按实现编 dataset），只会沿着已知动作跑，拦不住这种漂移。
//
// 这里改成端到端对账：真渲染每个视图 → 收集**真机渲染出来的** data-action →
// 逐个喂给控制器，凡是落进 default 分支（state.error 以「未处理的动作」开头）即红灯。
// 反过来，控制器里多出的 case（没人发的动作）不判红——那是无害的冗余，不是故障。

test('★ 未知动作不许静默：控制器给可见报错并在控制台留痕（不变量 #11）', async () => {
    const { mod } = boot();
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    const warns = [];
    mod.sandbox.console.warn = (...args) => warns.push(args);

    await controller.handleAction('no-such-action', { dataset: {} });

    assert.match(String(controller.state.error || ''), /未处理的动作.*no-such-action/,
        '视图发了控制器不认的动作，必须变成界面上看得见的报错，不许静默无反应');
    assert.ok(warns.some((a) => String(a[0]).includes('unknown action')),
        '控制台要留痕（分诊「点了没反应」时先看这里）');
});

test('★ 动作契约对账：视图发出的每个 data-action 控制器都有分支', async () => {
    const { mod } = boot();
    const I = mod.exports.__internals;

    // kitchen-sink state：刻意把各条件分支（改名中 / 克隆中 / 删除确认 / 未保存 / 提案 / 暂停态 …）
    // 全点亮，好让视图把「平时藏在分支里的按钮」也渲染出来——分支漏了 = 对账样本漏了。
    const book = { name: '书A', title: '书A', genre: 'xuanhuan', stage: 'topic', chapters: 3, style: {} };
    const sink = {
        // 列表页
        creating: false, title: '', titleReset: 0, loading: false, filter: '',
        projects: [book], unclaimed: [book],
        rename: { id: '书A', value: '新名' }, clone: { id: '书A', value: '新书' },
        renaming: false, cloning: false, listDeleteId: '书A', listDeleting: false, busy: false,
        sessionScope: 'session', sessionFallback: false,
        // 详情 / 通用
        selected: '书A', detail: { title: '书A', stage: 'topic', chapters: { 1: {} } }, detailTab: 'write',
        chapterList: [{ no: 1, title: '第一章', chars: 20, version: 2 }], chapterListLoading: false,
        chapterNo: 1, draft: '正文', draftVersion: 0, draftModified: true,
        proposals: [{ id: 'P1', status: 'pending', chapter: 1, title: '第一章' }],
        proposalDetail: null, proposalBusy: null, proposalsLoading: false, proposalsError: null,
        continuity: null, continuityLoading: false, continuityError: null,
        diagnosis: null, diagnosisLoading: false, diagnosisError: null,
        dashboard: {
            readiness: 'attention',
            progress: { chapterCount: 3, maxChapter: 3, nextChapter: 4, missingChapters: [], totalChars: 6600, avgChars: 2200 },
            quality: { errors: 0, warnings: 0, storageIssues: 0, topIssues: [] },
            outline: { present: true, total: 2, active: 1, overdue: 0, upcoming: 1, missedTerms: [] },
            diagnosis: { overall: '良', issueCount: 0, issues: [] },
            platform: { id: 'qidian', charMin: 2000, charMax: 4000, source: 'platform' },
            proposals: { total: 0, pending: 0, superseded: 0, missing: 0, top: [] },
            actions: [{ level: 'ok', action: 'write', text: '基础信号健康——写第 4 章前仍要 novel_outline align。' }],
            platformReview: {
                available: true, platform: 'qidian', name: '起点', scanned: 3,
                errors: 1, warnings: 1, passed: 1, avgScore: 80,
                topIssues: [{ chapter: 1, key: 'ending-hook', label: '章末钩子', level: 'error', value: '无', target: '问句/悬念', advice: '补悬念' }],
            },
            charSourceLabel: '起点平台口径',
        },
        revising: null, batchBusy: false, batchResult: null,
        batchFrom: 2, batchCount: 3, batchConcurrency: 1, batchForce: false,
        discardPending: { kind: 'back' }, deleteState: 'confirm', exporting: false, gateNotice: null,
        playback: { status: 'idle', currentNo: null },
        reader: { no: 1, title: '第一章', text: '正文', loading: false },
        // 世界书
        loreEntries: [{ id: 'W1', name: '灯律', keywords: ['灯律'], content: '禁借火。', priority: 50, enabled: true, always_active: false, book_id: '书A' }],
        loreForm: { mode: 'new', id: '', name: '', content: '', keywords: '', alwaysActive: false, enabled: true, priority: '50', bookId: '' },
        loreDeleteId: 'W1', loreBusy: false,
        // 反馈
        error: '', notice: '',
    };

    // 每个视图都要真渲染（播放态/空目录各来一份，把三条播放分支都逼出来）。
    const renders = [
        ['ProjectListView', () => I.ProjectListView({ state: sink })],
        ['ProjectDetailView(写作)', () => I.ProjectDetailView({ state: { ...sink, detailTab: 'write' } })],
        ['ProjectDetailView(资料)', () => I.ProjectDetailView({ state: { ...sink, detailTab: 'assets' } })],
        ['ProjectDetailView(体检)', () => I.ProjectDetailView({ state: { ...sink, detailTab: 'check' } })],
        ['ProjectDetailView(提案)', () => I.ProjectDetailView({ state: { ...sink, detailTab: 'proposals' } })],
        ['ProjectDetailView(批量)', () => I.ProjectDetailView({ state: { ...sink, detailTab: 'batch' } })],
        ['ProjectDetailView(章节听书/播放中)', () => I.ProjectDetailView({ state: { ...sink, detailTab: 'chapters', playback: { status: 'playing', currentNo: 1 } } })],
        ['ChapterListView(暂停态)', () => I.ChapterListView({ state: { ...sink, playback: { status: 'paused', currentNo: 1 } } })],
        ['ChapterListView(空目录)', () => I.ChapterListView({ state: { ...sink, chapterList: [], reader: null } })],
        ['ProjectOverviewView', () => I.ProjectOverviewView({ state: sink })],
        ['LorebookView', () => I.LorebookView({ state: sink })],
        ['SettingsView', () => I.SettingsView({ state: sink })],
    ];

    const actions = new Set();
    for (const [name, render] of renders) {
        const tree = render();
        for (const el of collect(tree, (e) => typeof e.props?.['data-action'] === 'string')) {
            actions.add(el.props['data-action']);
        }
    }
    // 覆盖哨兵：渲染器若因 state 变形整块不出，样本会缩水成「假绿」——先卡住下限
    assert.ok(actions.size >= 40, `对账样本太少（实测 ${actions.size} 个动作），渲染分支可能没被点亮`);

    // 控制器拿真机动作名 + 空入参跑一遍：命中 case 的动作即便因缺参抛错/报错都算「有分支」；
    // 只有落进 default（写「未处理的动作」）才是我们要拦的漂移。
    const controller = I.createForgeController({ sessionId: 's1' });
    for (const action of [...actions].sort()) {
        try {
            await controller.handleAction(action, { dataset: {} });
        } catch { /* 已识别但入参不足 → 抛错也证明分支存在 */ }
        assert.ok(!String(controller.state.error || '').startsWith('未处理的动作'),
            `视图发出了 "${action}"，但控制器 handleAction 没有对应分支 —— 点下去会静默无反应`);
    }
});

test('★ 设置页真形态渲染：有 /panel-config 数据出旋钮行，没数据才降级「读不到宿主配置」', () => {
    // 签名回归钉：panel.js 渲染的是 h(SettingsView, { state: s })，视图签名解构错位时
    // panelConfig 恒 undefined → 整页只剩降级文案。sweep 只对动作名对账，抓不到
    // 「页面在但内容全错」，所以这里按真形态渲染并断言内容。
    const textOf = (node) => {
        if (node == null || typeof node === 'boolean') return '';
        if (typeof node === 'string' || typeof node === 'number') return String(node);
        if (Array.isArray(node)) return node.map(textOf).join('');
        return textOf(node.props?.children);
    };
    const mod = loadClient(createDom(), BUNDLE);
    const I = mod.exports.__internals;

    const degraded = textOf(I.SettingsView({ state: { panelConfig: null } }));
    assert.match(degraded, /读不到宿主配置/, 'panelConfig 为 null → 降级文案');
    assert.doesNotMatch(degraded, /细纲必须人工批准/, '没数据不该渲染任何旋钮行');

    const full = textOf(I.SettingsView({ state: {
        panelConfig: { autoOpenPanel: true, hostKnobs: readKnobs({}, null, { preferenceCount: 0 }) },
    } }));
    assert.doesNotMatch(full, /读不到宿主配置/, '有数据不许降级');
    assert.match(full, /细纲必须人工批准/, 'host 旋钮 label 必须渲染出来（真形态取到 panelConfig）');
    assert.match(full, /人工闸门/, '旋钮按 group 分节（gates 组标题在）');
    assert.match(full, /cordis\.patch\.yml · requireHumanApprove/, '「在哪改」路径随旋钮行渲染');
});

test('★ 详情请求带会话 + 疲劳横幅数据落 state；copy-handoff 无剪贴板给可行动错误', async () => {
    const seq = scriptedFetch([
        { value: { id: '书C', title: '书C', chapters: { 9: { chars: 2000 } }, session: { chapters: 9, firstAvg: 850, bookFirstAvg: 2100, referenceChapters: 9, firstSeries: [{ chapter: 8, chars: 850 }], warn: '本会话首稿均长 850 字——建议开新会话', handoff: '继续《书C》：已写至第 9 章。' } } },
        { value: '' },
        { value: [] }, { value: {} }, { value: [] },
    ]);
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's9' });
    controller.loadProposals = async () => {}; // 裸控制器未接线：openProject 尾部的跨域调用由测试桩顶上
    await controller.handleAction('open', { dataset: { id: '书C' } });

    const detailUrl = seq.requests.map((r) => r.url).find((u) => u.includes('/projects/%E4%B9%A6C'));
    assert.ok(detailUrl && detailUrl.includes('session=s9'), '详情请求必须带 session（疲劳横幅数据面）');
    assert.equal(controller.state.detail.session.chapters, 9, '横幅数据落到 state.detail.session');

    // 复制交接摘要：Node 测试环境没有剪贴板 → 必须给可行动错误，不是静默失败
    await controller.handleAction('copy-handoff', { dataset: {} });
    assert.ok(controller.state.error.includes('剪贴板不可用'), '无剪贴板要给可见错误');
});

test('★ 复制硬重启命令：气泡自动复位；面板卸载后复位定时器必须被清掉', async () => {
    const mod = loadClient(createDom(), BUNDLE, {
        sandboxExtra: { navigator: { clipboard: { writeText: async () => {} } } },
    });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });

    // 正例：复制成功亮气泡，1.5s 后自动复位（既有行为，防回归）
    await controller.handleAction('copy-restart-cmd', { dataset: {} });
    assert.equal(controller.state.restartCopied, true, '复制成功要亮「复制成功」气泡');
    await mod.timers.flush();
    assert.equal(controller.state.restartCopied, false, '气泡 1.5s 后自动复位');

    // 反例（评审发现 3 的修复点）：detach 是面板卸载路径，必须清掉复位定时器——
    // 卸载后回调再跑就是孤儿 state 写入 + 孤儿 notify
    await controller.handleAction('copy-restart-cmd', { dataset: {} });
    assert.equal(controller.state.restartCopied, true);
    controller.detach();
    await mod.timers.flush();
    assert.equal(controller.state.restartCopied, true, '卸载后定时器已清：不再有孤儿复位触发');
});

// ── 账本变更入口（P3 面板侧）与导出格式/分卷（P5 面板侧）─────────────────

test('★ 面板保存把账本变更随正文一起提交：填了就发、成功后清空输入区', async () => {
    const { controller, requests } = bootBook();
    await controller.handleAction('open', { dataset: { id: '示例书' } });
    controller.state.chapterNo = 1;
    controller.state.draft = '第一章正文'.repeat(20);
    // 三段与写章链 / REST 完全同形的入参（面板只是把它们一起 POST 出去）
    controller.state.ledgerFacts = '张三|境界|筑基三层';
    controller.state.ledgerEvidence = '张三|境界|他报出境界：筑基三层';
    controller.state.ledgerCognition = '读者|知道|主角已筑基';

    await controller.handleAction('save');

    const post = requests.find((r) => r.init?.method === 'POST' && /\/chapters\/1(\?|$)/.test(r.url));
    assert.ok(post, '★ 保存必须真的打到 POST /chapters/1');
    const body = JSON.parse(post.init.body);
    assert.equal(body.facts_updates, '张三|境界|筑基三层', '★ 事实变更必须随保存提交');
    assert.equal(body.facts_evidence, '张三|境界|他报出境界：筑基三层', '证据同批提交（服务端逐字校验）');
    assert.equal(body.cognition_updates, '读者|知道|主角已筑基', '认知账本同批提交');
    assert.ok(String(body.text).includes('第一章正文'), '正文仍在同一个 body 里（不拆两次请求）');
    assert.equal(controller.state.ledgerFacts, '', '成功后清空输入区，避免下一章误粘');
    assert.equal(controller.state.ledgerEvidence, '');
    assert.equal(controller.state.ledgerCognition, '');
    assert.ok(controller.state.notice.includes('已保存'), '回执照旧给');
});

test('★ 账本留空 = 一个字段都不发（沿用服务端后台抽取，旧行为不回归）', async () => {
    const { controller, requests } = bootBook();
    await controller.handleAction('open', { dataset: { id: '示例书' } });
    controller.state.chapterNo = 1;
    controller.state.draft = '第一章正文'.repeat(20);
    // 全是空白：与「没打开账本输入区」等价
    controller.state.ledgerFacts = '   ';
    controller.state.ledgerEvidence = '';
    controller.state.ledgerCognition = '\n';

    await controller.handleAction('save');

    const post = requests.find((r) => r.init?.method === 'POST' && /\/chapters\/1(\?|$)/.test(r.url));
    const body = JSON.parse(post.init.body);
    assert.ok(!('facts_updates' in body), '★ 空值不得发送 facts_updates（发了会让服务端按「显式提交 0 行」处理，不走后台抽取）');
    assert.ok(!('facts_evidence' in body));
    assert.ok(!('cognition_updates' in body));
});

test('★ 保存被门禁拦下时账本原文必须留着（清空等于把用户刚敲的一屏白丢）', async () => {
    const dom = createDom();
    const requests = [];
    const mod = loadClient(dom, BUNDLE, {
        fetch: (url, init) => {
            requests.push({ url, init });
            if (init?.method === 'POST' && /\/chapters\/1(\?|$)/.test(url)) {
                return Promise.resolve({ json: () => Promise.resolve({ ok: false, error: { code: 'GATE_FAILED', message: '字数不足：1200/2000' } }) });
            }
            if (/\/chapters\/1(\?|$)/.test(url)) return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: '正文' }) });
            if (/\/chapters(\?|$)/.test(url)) return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: [{ chapter: 1, title: '第一章' }] }) });
            return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: { title: '示例书', chapters: {} } }) });
        },
    });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    controller.loadProposals = async () => {};
    await controller.handleAction('open', { dataset: { id: '示例书' } });
    controller.state.chapterNo = 1;
    controller.state.draft = '短稿';
    controller.state.ledgerFacts = '张三|境界|筑基三层';
    await controller.handleAction('save');
    assert.equal(controller.state.ledgerFacts, '张三|境界|筑基三层', '★ 失败时账本输入必须保留（用户要照着改）');
});

test('★ 导出按所选格式与分卷走 REST，多文件逐个下载（docx/epub 用 base64）', async () => {
    const dom = createDom();
    const requests = [];
    const created = [];
    const realBlob = globalThis.Blob;
    const mod = loadClient(dom, BUNDLE, {
        fetch: (url, init) => {
            requests.push({ url, init });
            if (/\/export(\?|$)/.test(url)) {
                return Promise.resolve({
                    json: () => Promise.resolve({
                        ok: true,
                        value: {
                            format: 'docx', fileName: '示例书-第一卷.docx', volumes: 2,
                            files: [
                                { fileName: '示例书-第一卷.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', base64: 'UEsDBAo=' },
                                { fileName: '示例书-第二卷.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', base64: 'UEsDBAo=' },
                            ],
                        },
                    }),
                });
            }
            if (/\/chapters(\?|$)/.test(url)) return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: [{ chapter: 1, title: '第一章' }, { chapter: 2, title: '第二章' }] }) });
            if (/\/proposals(\?|$)/.test(url)) return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: { proposals: [] } }) });
            return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: { title: '示例书', chapters: {} } }) });
        },
        sandboxExtra: {
            Blob: realBlob,
            atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
            URL: {
                createObjectURL: (blob) => { created.push(blob); return `blob:fake-${created.length}`; },
                revokeObjectURL: () => {},
            },
        },
    });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    controller.loadProposals = async () => {};
    await controller.handleAction('open', { dataset: { id: '示例书' } });
    controller.state.exportFormat = 'docx';
    controller.state.exportSplit = true;
    await controller.handleAction('export');

    const post = requests.find((r) => /\/export(\?|$)/.test(r.url));
    assert.ok(post, '★ 导出必须打到 REST /export');
    const body = JSON.parse(post.init.body);
    assert.equal(body.format, 'docx', '★ 所选格式必须传给服务端（面板不再写死 txt）');
    assert.equal(body.split_volumes, true, '★ 分卷开关必须传');
    assert.equal(created.length, 2, '★ 分卷两个文件要逐个下载');
    assert.ok(controller.state.notice.includes('2 个文件'), `回执要点明文件数：${controller.state.notice}`);
    assert.equal(controller.state.exporting, false, '导出结束要复位');
});

test('★ 导出兼容旧响应（只有 content 没有 files）：回落单文件，不静默没反应', async () => {
    const dom = createDom();
    const created = [];
    const realBlob = globalThis.Blob;
    const mod = loadClient(dom, BUNDLE, {
        fetch: () => Promise.resolve({ json: () => Promise.resolve({ ok: true, value: { fileName: '示例书.txt', content: '正文' } }) }),
        sandboxExtra: {
            Blob: realBlob,
            URL: { createObjectURL: (blob) => { created.push(blob); return 'blob:x'; }, revokeObjectURL: () => {} },
        },
    });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    controller.state.selected = '示例书';
    await controller.handleAction('export');
    assert.equal(created.length, 1, '旧响应也要能导出');
    assert.ok(controller.state.notice.includes('示例书.txt'));
});

test('★ 服务端账本告警必须出现在回执里（只报「+0」等于让用户猜为什么没落账）', async () => {
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, {
        fetch: (url, init) => {
            if (init?.method === 'POST' && /\/chapters\/1(\?|$)/.test(url)) {
                return Promise.resolve({
                    json: () => Promise.resolve({
                        ok: true,
                        value: {
                            chapter: { latest: 2, chars: 40 }, text: 'x', chars: 40, version: 2, forced: false, impact: null,
                            ledger: { facts: 0, cognition: 0, provided: true },
                            warnings: ['账本未回写：同章改值被拒绝：「境界」在第 1 章已是「炼气九层」，本次要改成「筑基三层」'],
                        },
                    }),
                });
            }
            if (/\/chapters(\?|$)/.test(url)) return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: [{ chapter: 1, title: '第一章' }] }) });
            if (/\/proposals(\?|$)/.test(url)) return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: { proposals: [] } }) });
            if (/\/chapters\/1(\?|$)/.test(url)) return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: '正文' }) });
            return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: { title: '示例书', chapters: {} } }) });
        },
    });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    controller.loadProposals = async () => {};
    await controller.handleAction('open', { dataset: { id: '示例书' } });
    controller.state.chapterNo = 1;
    controller.state.draft = '正文正文正文正文正文正文正文正文正文正文';
    controller.state.ledgerFacts = '张三|境界|筑基三层';
    await controller.handleAction('save');
    assert.ok(controller.state.notice.includes('账本未回写'), `冲突原因必须进回执：${controller.state.notice}`);
    assert.ok(controller.state.notice.includes('炼气九层'), '要带上账本里的旧值，用户才知道跟哪一行冲突');
    assert.equal(controller.state.ledgerFacts, '张三|境界|筑基三层', '落账失败但保存成功：输入保留，方便改完再存');
});

test('★ 视图：账本输入区默认收起、展开后三段都在，导出控件是「格式 + 分卷 + 按钮」', () => {
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: () => Promise.resolve({ json: () => Promise.resolve({ ok: true, value: [] }) }) });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    Object.assign(controller.state, {
        selected: '书A', detailTab: 'write', chapterNo: 1,
        chapterList: [{ no: 1, title: '一', chars: 100 }], detail: { chapters: { 1: {} } },
        draft: '正文', draftVersion: 0, ledgerOpen: false,
    });
    const render = () => mod.exports.__internals.ProjectDetailView({ state: controller.state });

    // 收起态：只有开关，不占版面（写章界面已经很长）
    const closed = render();
    assert.ok(collect(closed, (e) => e.props?.['data-field'] === 'ledger-open').length === 1, '必须有账本开关');
    assert.equal(collect(closed, (e) => e.props?.['data-field'] === 'ledger-facts').length, 0, '收起时不渲染三个输入框');

    // 展开态：三段输入齐全（复选事件走真代理）
    const root = new dom.El('div'); controller.attach(root);
    const toggle = new dom.El('input');
    toggle.dataset.field = 'ledger-open'; toggle.checked = true;
    root.append(toggle); toggle.dispatch('change');
    assert.equal(controller.state.ledgerOpen, true, '★ 勾上开关必须真的展开（state.ledgerOpen）');
    const open = render();
    for (const field of ['ledger-facts', 'ledger-evidence', 'ledger-cognition']) {
        assert.equal(collect(open, (e) => e.props?.['data-field'] === field).length, 1, `展开后必须有 ${field}`);
    }

    // 打字走 input 代理 → 进 state（保存时据此拼 body）
    const facts = new dom.El('textarea');
    facts.dataset.field = 'ledger-facts'; facts.value = '张三|境界|筑基三层';
    root.append(facts); facts.dispatch('input');
    assert.equal(controller.state.ledgerFacts, '张三|境界|筑基三层');

    // 导出控件：格式下拉（四档）+ 分卷开关 + 导出按钮
    const select = collect(open, (e) => e.props?.['data-field'] === 'export-format')[0];
    assert.ok(select, '必须有导出格式下拉');
    // Array.from：children 是沙箱 realm 的数组，直接 .map 会产出跨 realm 数组，
    // deepStrictEqual 比较原型 → 明明内容相同也判不等（踩过一次）。
    const values = Array.from(select.props.children ?? [], (o) => o.props?.value);
    assert.deepEqual(values, ['txt', 'md', 'docx', 'epub'], '★ 四档格式都必须在（含 docx/epub）');
    assert.equal(collect(open, (e) => e.props?.['data-field'] === 'export-split').length, 1, '必须有「按卷拆分」开关');
    assert.equal(collect(open, (e) => e.props?.['data-action'] === 'export').length, 1, '导出按钮仍在');

    // 分卷开关走 change 代理
    const split = new dom.El('input');
    split.dataset.field = 'export-split'; split.checked = true;
    root.append(split); split.dispatch('change');
    assert.equal(controller.state.exportSplit, true, '★ 勾上「按卷拆分」必须进 state（导出请求据此带 split_volumes）');
});

// ── 提案卡账本入口（「应用 / 合并」两条路径共用一份草稿）────────────────────

/** 装一个已选中书的控制器，/proposals/:id/apply|merge 回包由调用方指定。 */
function bootProposal({ apply = {}, merge = {} } = {}) {
    const requests = [];
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, {
        fetch: (url, init) => {
            const u = decodeURIComponent(String(url));
            requests.push({ url: u, init });
            const respond = (value) => Promise.resolve({ json: () => Promise.resolve({ ok: true, value }) });
            if (/\/proposals\/[^/]+\/apply(\?|$)/.test(u)) return respond(apply);
            if (/\/proposals\/[^/]+\/merge(\?|$)/.test(u)) return respond(merge);
            if (/\/proposals(\?|$)/.test(u)) return respond({ proposals: [] });
            if (/\/chapters\/\d+(\?|$)/.test(u)) return respond('正文');
            if (/\/chapters(\?|$)/.test(u)) return respond([{ no: 1, title: '一', chars: 10 }]);
            return respond({ title: '示例书', chapters: {} });
        },
    });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    controller.state.selected = '示例书';
    controller.state.chapterNo = 1;
    return { controller, requests, dom, mod };
}

test('★ 提案「应用」带账本三段：随 body 提交、回执报落账条数、成功才清空输入', async () => {
    const { controller, requests } = bootProposal({
        apply: {
            book: '示例书', chapter: 1, version: 2, path: '正文/第1章.md',
            warnings: [], gate: null, impact: null,
            ledger: { facts: 2, cognition: 1, provided: true },
        },
    });
    controller.state.proposalLedger = {
        P1: { facts: '张三|境界|筑基三层', evidence: '张三|境界|他报出境界：筑基三层', cognition: '读者|知道|主角已筑基' },
        P2: { facts: '李四|境界|炼气一层' }, // 另一条提案的草稿：不许被这单带走，也不许被清掉
    };

    await controller.handleAction('proposal-apply', { dataset: { id: 'P1' } });

    const post = requests.find((r) => /\/proposals\/P1\/apply(\?|$)/.test(r.url));
    assert.ok(post, '★ 应用必须真的打到 POST /proposals/P1/apply');
    const body = JSON.parse(post.init.body);
    assert.equal(body.facts_updates, '张三|境界|筑基三层', '★ 事实变更随应用一起提交（与写章链同形）');
    assert.equal(body.facts_evidence, '张三|境界|他报出境界：筑基三层', '证据同批提交（服务端逐字校验）');
    assert.equal(body.cognition_updates, '读者|知道|主角已筑基', '认知同批提交');
    assert.ok(controller.state.notice.includes('账本 +2 条事实 / +1 条认知'), `回执要报落账条数：${controller.state.notice}`);
    assert.deepEqual(controller.state.proposalLedgerResult.P1, { facts: 2, cognition: 1, provided: true }, '回执要留档（卡片上显示「上次：事实 +N」）');
    assert.equal(controller.state.proposalLedger.P1, undefined, '★ 落账成功才清空本条提案的草稿');
    assert.equal(controller.state.proposalLedger.P2.facts, '李四|境界|炼气一层', '别的提案的草稿不许被误清（按 id 分桶）');
});

test('★ 提案账本留空 = 一个字段都不发；服务端「未带账本更新」的常规提示不许当告警显示', async () => {
    const { controller, requests } = bootProposal({
        apply: {
            chapter: 1, version: 2, warnings: ['本次应用未带账本更新（facts_updates）：若这版正文改了人物状态，账本仍停在旧世界线——用 novel_ledger update 补，或开 ledgerExtract 让后台抽取。'],
            ledger: { facts: 0, cognition: 0, provided: false }, gate: null, impact: null,
        },
    });
    controller.state.proposalLedger = { P1: { facts: '  ', evidence: '', cognition: '\n' } };

    await controller.handleAction('proposal-apply', { dataset: { id: 'P1' } });

    const post = requests.find((r) => /\/proposals\/P1\/apply(\?|$)/.test(r.url));
    assert.equal(post.init.body, undefined, '★ 三段全空时不带 body（服务端沿用后台抽取，旧行为不回归）');
    assert.ok(controller.state.notice.includes('已应用提案'), '回执照旧给');
    assert.ok(!controller.state.notice.includes('账本'), `留空时不该冒账本告警：${controller.state.notice}`);
    assert.equal(controller.state.proposalLedgerResult.P1, undefined, '没提交就不该写回执');
});

test('★ 证据不符 / 同章冲突：保留输入，并把服务端给的原因与旧值摆进回执', async () => {
    const { controller, requests } = bootProposal({
        apply: {
            chapter: 1, version: 2, gate: null, impact: null,
            warnings: ['账本未回写：同章改值被拒绝：「境界」在第 1 章已是「炼气九层」，本次要改成「筑基三层」——正文已应用，请用 novel_ledger update 手工对齐'],
            ledger: { facts: 0, cognition: 0, provided: true },
        },
    });
    const draft = { facts: '张三|境界|筑基三层', evidence: '张三|境界|他报出境界：筑基三层', cognition: '' };
    controller.state.proposalLedger = { P1: draft };

    await controller.handleAction('proposal-apply', { dataset: { id: 'P1' } });

    assert.equal(requests.find((r) => /\/proposals\/P1\/apply(\?|$)/.test(r.url))?.init.body.includes('筑基三层'), true, '输入本来就随请求提交了');
    assert.ok(controller.state.notice.includes('账本未回写'), `原因必须进回执：${controller.state.notice}`);
    assert.ok(controller.state.notice.includes('炼气九层'), '要带账本里的旧值，用户才知道跟哪一行冲突');
    assert.equal(controller.state.proposalLedger.P1, draft, '★ 未落账时输入必须原样保留（照原因改一行就能重试）');
    assert.deepEqual(controller.state.proposalLedgerResult.P1, { facts: 0, cognition: 0, provided: true }, '回执留档：事实 +0 / 认知 +0');
});

test('★ 提案「应用合并稿」同样带账本：body 里与 content/版本/哈希并存', async () => {
    const { controller, requests } = bootProposal({
        merge: {
            chapter: 1, version: 3, warnings: [], gate: null, impact: null,
            ledger: { facts: 1, cognition: 0, provided: true },
        },
    });
    controller.state.proposalMerge = {
        id: 'P1', currentVersion: 2, currentHash: 'h1', conflicts: 0,
        rows: [{ id: 'p1', status: 'changed', base: ['原稿'], proposal: ['提案稿'], current: ['当前稿'], defaultChoice: 'proposal' }],
        selections: {},
    };
    controller.state.proposalLedger = { P1: { facts: '张三|境界|筑基三层' } };

    await controller.handleAction('proposal-merge-apply', { dataset: { id: 'P1' } });

    const post = requests.find((r) => /\/proposals\/P1\/merge(\?|$)/.test(r.url));
    assert.ok(post, '★ 合并应用必须打到 /merge');
    const body = JSON.parse(post.init.body);
    assert.equal(body.content, '提案稿', '合并稿仍在');
    assert.equal(body.currentVersion, 2, '并发守卫字段不能被账本覆盖');
    assert.equal(body.currentHash, 'h1');
    assert.equal(body.facts_updates, '张三|境界|筑基三层', '★ 合并路径的账本与 apply 同形');
    assert.ok(controller.state.notice.includes('已应用逐段合并稿'), '合并回执的口径不变');
    assert.ok(controller.state.notice.includes('账本 +1 条事实 / +0 条认知'), `合并回执也要报落账条数：${controller.state.notice}`);
    assert.equal(controller.state.proposalLedger.P1, undefined, '落账成功才清空');
});

test('★ 视图：提案卡账本区默认收起、按提案 id 分桶、陈旧提案不显示（没有提交入口就别摆输入框）', () => {
    const { dom, mod } = bootProposal();
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    Object.assign(controller.state, {
        selected: '书A', detailTab: 'proposals', chapterNo: 1,
        chapterList: [{ no: 1, title: '一', chars: 100 }], detail: { chapters: { 1: {} } },
        proposals: [
            { id: 'P1', chapter: 1, status: 'pending', reason: '补章末钩子' },
            { id: 'P2', chapter: 2, status: 'pending', reason: '改对话' },
            { id: 'P3', chapter: 3, status: 'superseded', reason: '陈旧' },
        ],
    });
    const render = () => mod.exports.__internals.ProjectDetailView({ state: controller.state });

    // 收起态：每张「还能应用」的卡片都有一个开关，但不渲染输入框
    const closed = render();
    assert.equal(collect(closed, (e) => e.props?.['data-field'] === 'proposal-ledger-open').length, 2,
        '★ 待处理提案各一个开关；陈旧提案没有应用入口，不摆空输入框');
    assert.equal(collect(closed, (e) => e.props?.['data-field'] === 'proposal-ledger-facts').length, 0, '收起时不渲染三段');

    // 展开 P1：只有 P1 的输入区出现，且字段带 data-pid（事件代理据此分桶）
    controller.state.proposalLedgerOpen = { P1: true };
    controller.state.proposalLedger = { P1: { facts: '张三|境界|筑基三层' } };
    const open = render();
    const facts = collect(open, (e) => e.props?.['data-field'] === 'proposal-ledger-facts');
    assert.equal(facts.length, 1, '★ 只展开被勾开的那条提案');
    assert.equal(facts[0].props['data-pid'], 'P1', '★ 字段必须带 data-pid（否则输入粘到别的提案）');
    assert.equal(facts[0].props.defaultValue, '张三|境界|筑基三层', '回显本条提案的草稿');
    for (const field of ['proposal-ledger-evidence', 'proposal-ledger-cognition']) {
        assert.equal(collect(open, (e) => e.props?.['data-field'] === field).length, 1, `展开后必须有 ${field}`);
    }

    // 真事件代理：输入进 P2 的桶、开关切换 P1、缺 pid 报错不静默
    const root = new dom.El('div'); controller.attach(root);
    const evidence = new dom.El('textarea');
    evidence.dataset.field = 'proposal-ledger-evidence'; evidence.dataset.pid = 'P2';
    evidence.value = '李四|境界|他说自己炼气一层';
    root.append(evidence); evidence.dispatch('input');
    assert.equal(controller.state.proposalLedger.P2.evidence, '李四|境界|他说自己炼气一层', '★ 输入按 data-pid 落到对应提案');
    assert.equal(controller.state.proposalLedger.P1.evidence, undefined, '不许串到别的提案');

    const toggle = new dom.El('input');
    toggle.dataset.field = 'proposal-ledger-open'; toggle.dataset.pid = 'P1'; toggle.checked = false;
    root.append(toggle); toggle.dispatch('change');
    assert.equal(controller.state.proposalLedgerOpen.P1, false, '★ 开关按 data-pid 切换');

    const orphan = new dom.El('textarea');
    orphan.dataset.field = 'proposal-ledger-facts';
    root.append(orphan); orphan.dispatch('input');
    assert.match(controller.state.error, /data-pid/, '缺提案号必须报错（静默丢输入最难查）');
});

// ── 已核对，结清（H3 收口的作者通道）────────────────────────────────────────
// 模型工具面 novel_quality settle 遇 hard 债拒绝（lib/debt-settle.js）；面板这个按钮
// 是作者的唯一直结入口（POST /projects/:id/quality/settle，actor=user）。
test('★ settle-debt：真打 POST /quality/settle，缺 data-id 报错不静默', async () => {
    const seq = scriptedFetch([
        { value: { chapter: 5, count: 2, view: { total: 0, byLevel: { hard: 0, major: 0, minor: 0 }, chapters: [] } } },
    ]);
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: seq.fetch });
    const controller = mod.exports.__internals.createForgeController({ sessionId: 's1' });
    controller.state.selected = '硬债书';

    // 契约反面：data-id 缺失 → 显式报错（不许「点了没反应」）
    await controller.handleAction('settle-debt', { dataset: {} });
    assert.match(controller.state.error, /缺章号/, '拿不到章号必须报错（面板契约）');
    assert.equal(seq.requests.length, 0, '报错路径不得发请求');

    // 正面：按钮渲染 data-id=章号 → POST body {chapter}，成功后刷新驾驶舱
    await controller.handleAction('settle-debt', { dataset: { id: '5' } });
    const call = seq.requests.find((r) => /\/quality\/settle/.test(r.url));
    assert.ok(call, '必须真的打出结清请求');
    assert.equal(call.init.method, 'POST');
    assert.deepEqual(JSON.parse(call.init.body), { chapter: 5 });
    assert.match(controller.state.notice, /2 笔债已结清/, '回执笔数进提示');
    assert.ok(seq.requests.some((r) => /\/dashboard(\?|$)/.test(r.url)), '结清后刷新驾驶舱（债表归零可见）');

    // 失败可见：REST 400 → state.error 带服务端信息（不许静默清空）
    const seq2 = scriptedFetch([{ error: { code: 'SETTLE_REJECTED', message: '该章没有未结的债' } }]);
    const dom2 = createDom();
    const mod2 = loadClient(dom2, BUNDLE, { fetch: seq2.fetch });
    const controller2 = mod2.exports.__internals.createForgeController({ sessionId: 's1' });
    controller2.state.selected = '硬债书';
    await controller2.handleAction('settle-debt', { dataset: { id: '9' } });
    assert.match(controller2.state.error, /结清失败.*没有未结的债/, '失败态必须可见');
});

// ── 维护操作·承诺书回退（面板作者通道）────────────────────────────────────
// 曾断链：视图的「回退承诺书」按钮没有 data-id（版本号在输入框里），控制器却读
// target.dataset.id → payload.v='' → REST 400。版本号必须从输入框状态 state.maintPromiseV 取。
test('★ 维护操作：承诺书回退从输入框版本号上膛，空值报错不静默', async () => {
    const seq = scriptedFetch([
        { value: { ok: true, next: '承诺书已回退' } },
        { value: { title: '书A' } },
        { value: { backups: [], trash: [], promiseRevisions: [] } },
    ]);
    const dom = createDom();
    const mod = loadClient(dom, BUNDLE, { fetch: seq.fetch });
    const I = mod.exports.__internals;
    const controller = I.createForgeController({ sessionId: 's1' });
    const state = {
        ...controller.state,
        selected: '书A',
        detail: { title: '书A', stage: 'drafting', chapters: {}, strategyView: null },
        detailTab: 'check',
        maintenance: {
            backups: [{ id: 'bk_1', at: '2026-01-01T00:00:00Z', reason: '自动', fileCount: 2 }],
            trash: [{ id: 't_1' }], promiseRevisions: [{ v: 1 }, { v: 2 }],
            rollbackPoint: null, archivedChapters: [],
        },
        maintPromiseV: '2',
    };
    const tree = I.ProjectDetailView({ state });
    const arms = collect(tree, (e) => e.props?.['data-action'] === 'maint-arm');
    const kinds = arms.map((e) => e.props['data-kind']).sort();
    assert.deepEqual(kinds, ['promise_restore', 'purge_trash', 'restore_backup', 'rollback', 'rollback_cancel'],
        '五个维护按钮都必须带着 data-kind 渲染出来（Btn 不得吞 data-*）');
    assert.ok(arms.every((e) => typeof e.props['data-label'] === 'string' && e.props['data-label'].length > 0),
        '每个维护按钮都必须带 data-label');
    const restoreBtn = arms.find((e) => e.props['data-kind'] === 'restore_backup');
    assert.equal(restoreBtn.props['data-id'], 'bk_1', '快照恢复按钮必须带 data-id（备份 id）');
    const arm = collect(tree, (e) => e.props?.['data-action'] === 'maint-arm' && e.props?.['data-kind'] === 'promise_restore')[0];
    assert.ok(arm, '承诺书回退按钮必须渲染');
    assert.match(arm.props['data-label'] ?? '', /承诺书回退旧版/, 'data-label 必须转发到真按钮（确认文案要用）');
    assert.equal(arm.props['data-id'], undefined, '该按钮没有 data-id（版本号来自旁边的输入框）');

    controller.state.selected = '书A';
    controller.state.maintPromiseV = '2';
    await controller.handleAction('maint-arm', { dataset: { kind: 'promise_restore', label: '承诺书回退旧版' } });
    assert.equal(controller.state.maintPending?.payload?.v, '2', '版本号必须从 state.maintPromiseV 进入 payload');
    assert.equal(controller.state.error, '');
    // 第二击确认：真打 POST /projects/.../promise_restore，body 带数字 v（不是 0/NaN）
    await controller.handleAction('maint-confirm', {});
    const call = seq.requests.find((r) => /\/promise_restore(\?|$)/.test(r.url));
    assert.ok(call, '确认后必须打 promise_restore 请求');
    assert.equal(call.init.method, 'POST');
    assert.deepEqual(JSON.parse(call.init.body), { v: 2 });
    assert.match(controller.state.notice, /已回退/);

    // 反面：未填版本号 → 显式报错且不上膛（不许把 '' 送成 v=0 撞服务端 400）
    controller.state.maintPromiseV = '';
    controller.state.maintPending = null;
    controller.state.error = '';
    await controller.handleAction('maint-arm', { dataset: { kind: 'promise_restore' } });
    assert.match(controller.state.error, /版本号/, '空版本号必须报错');
    assert.equal(controller.state.maintPending, null, '报错路径不许上膛');
});
