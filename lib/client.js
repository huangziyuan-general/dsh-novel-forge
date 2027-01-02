// ⚠️ 自动生成，请勿直接编辑 —— 改 src/client/ 后跑 npm run build。
// 源码：src/client/index.js（+ forge-tab.js / session-watch.js / panel.js / views/*）
// 本产物是经典脚本：dsh 的 client-modules 按 CJS factory 执行它。
window.__ModuleLoader__.load({
	id: "dsh-novel-forge",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;

var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/client/index.js
var index_exports = {};
__export(index_exports, {
  PLUGIN_VERSION: () => PLUGIN_VERSION,
  __internals: () => __internals,
  apply: () => apply,
  inject: () => inject
});
module.exports = __toCommonJS(index_exports);

// src/client/forge-tab.js
var TAB_ID = "dsh-novel-forge";
var TAB_KIND = "novel-forge";
function tabDefinition() {
  return {
    id: TAB_ID,
    kind: TAB_KIND,
    priority: "extension",
    title: () => "🔨 锻炉",
    // guide 是「右侧栏常驻页」里的入口胶囊 —— 跨会话都在，
    // 自动打开失败 / 被用户关掉时，这是手动通道（保底入口）。
    guide: [{
      order: 90,
      title: () => "小说锻炉",
      description: () => "本会话的小说项目：章节 / 账本 / 世界书"
    }]
  };
}
function registerForgeTab(ctx, Panel) {
  ctx.effect(
    () => ctx.sidebarRightTabs.register(tabDefinition()),
    "dsh-novel-forge: 右侧栏 tab 类型"
  );
  ctx.effect(() => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({
    name: "sidebar.right.pane.tab",
    key: TAB_ID,
    // inject 工厂是面板 props 的唯一来源：**sessionId 只有这里能拿到**，
    // 面板靠它把项目列表按会话过滤（「项目跟会话走」）。
    inject: (sessionId) => ({ sessionId })
  }, Panel)), "dsh-novel-forge: 右侧栏 tab 内容");
}
function openForgeTab(ctx, opts = {}) {
  const timer = opts.timer ?? setTimeout;
  const log = opts.log ?? console;
  const maxTries = opts.maxTries ?? 120;
  let tries = 0;
  let opened = false;
  let disposed = false;
  const attempt = () => {
    if (disposed || opened) return true;
    try {
      ctx.sidebarRight.openTab(TAB_KIND);
      opened = true;
      log.info("[novel-forge] 已打开右侧栏 tab（锻炉）");
      return true;
    } catch (error) {
      tries += 1;
      if (tries < maxTries) {
        timer(attempt, 250);
      } else {
        log.warn("[novel-forge] 自动打开右侧栏 tab 失败，可从右侧栏 guide 页手动进入", error);
      }
      return false;
    }
  };
  timer(attempt, 400);
  return () => {
    disposed = true;
  };
}

// src/client/api.js
var API_BASE = "/api/novel-forge";
var FENCE = "x-dsh-novel-forge";
function newInvocationNonce() {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (typeof uuid === "string") return `inv_${uuid}`;
  return `inv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}
var FETCH_TIMEOUT_MS = 12e3;
var sessionProvider = () => null;
function setSessionProvider(fn) {
  sessionProvider = typeof fn === "function" ? fn : (() => null);
}
var LITERAL_ACTIONS = ["/projects/claim"];
function isBookScopedPath(path) {
  if (LITERAL_ACTIONS.some((lit) => path === lit || path.startsWith(`${lit}/`))) return false;
  return path.startsWith("/projects/") || path.startsWith("/worldbook/");
}
function withSession(path) {
  if (!isBookScopedPath(path) || /[?&]session=/.test(path)) return path;
  const sid = sessionProvider();
  if (typeof sid !== "string" || sid === "") return path;
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}session=${encodeURIComponent(sid)}`;
}
async function apiFetch(path, init) {
  const finalPath = withSession(path);
  const timeoutMs = init?.timeoutMs ?? FETCH_TIMEOUT_MS;
  const ac = typeof AbortController === "function" && timeoutMs > 0 ? new AbortController() : null;
  const timer = ac ? setTimeout(() => ac.abort(), timeoutMs) : null;
  let response;
  try {
    response = await fetch(`${API_BASE}${finalPath}`, {
      ...init,
      signal: init?.signal ?? ac?.signal,
      headers: { ...init?.headers ?? {}, [FENCE]: "1", "content-type": "application/json" }
    });
  } catch (error) {
    const aborted = error?.name === "AbortError";
    if (aborted) {
      throw new Error(ac && !init?.signal ? `请求超时：${path}（${Math.round(timeoutMs / 1e3)} 秒无响应，服务可能没起或被浏览器扩展/代理拦截）` : `请求已中止：${path}（信号取消）`);
    }
    throw new Error(`网络错误：${String(error?.message ?? error)}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`响应不是 JSON（HTTP ${response.status}）—— 页面可能过期，硬刷新（Cmd+Shift+R）后再试`);
  }
  if (!payload.ok) {
    const gateError = new Error(payload.error?.message ?? `HTTP ${response.status}`);
    gateError.code = payload.error?.code ?? "";
    gateError.status = response.status;
    throw gateError;
  }
  return payload.value;
}
var panelConfigInflight = null;
function invalidatePanelConfig() {
  panelConfigInflight = null;
}
function fetchPanelConfig() {
  if (!panelConfigInflight) {
    panelConfigInflight = apiFetch("/panel-config", { timeoutMs: 2e3 }).catch((error) => {
      panelConfigInflight = null;
      throw error;
    });
  }
  return panelConfigInflight;
}

// src/client/session-watch.js
var POLL_INTERVAL_MS = 8e3;
function currentSessionId(ctx) {
  const face = ctx?.sessions?.list;
  if (!face) return null;
  let snapshot = null;
  try {
    if (typeof face.getSnapshot === "function") snapshot = face.getSnapshot();
    else if (typeof face.snapshot === "function") snapshot = face.snapshot();
    else snapshot = face;
  } catch {
    return null;
  }
  const id = snapshot?.current;
  return typeof id === "string" && id !== "" ? id : null;
}
function onSessionChange(ctx, listener) {
  const face = ctx?.sessions?.list;
  if (!face || typeof face.subscribe !== "function") return () => {
  };
  try {
    const off = face.subscribe(() => listener(currentSessionId(ctx)));
    return typeof off === "function" ? off : () => {
    };
  } catch {
    return () => {
    };
  }
}
function startForgeAutoOpen(ctx, opts = {}) {
  const intervalMs = opts.intervalMs ?? POLL_INTERVAL_MS;
  const setTimer = opts.setTimer ?? setTimeout;
  const clearTimer = opts.clearTimer ?? clearTimeout;
  const log = opts.log ?? console;
  const fetchProjects = opts.fetchProjects ?? ((sessionId) => apiFetch(`/projects?session=${encodeURIComponent(sessionId)}`));
  const openTab = opts.openTab ?? ((c) => openForgeTab(c, { timer: setTimer, log }));
  const opened = /* @__PURE__ */ new Set();
  let stopped = false;
  let inflight = false;
  let timerId = null;
  const check = async () => {
    if (stopped || inflight) return;
    const sessionId = currentSessionId(ctx);
    if (sessionId === null || opened.has(sessionId)) return;
    inflight = true;
    try {
      const books = await fetchProjects(sessionId);
      if (!stopped && !opened.has(sessionId) && Array.isArray(books) && books.length > 0) {
        opened.add(sessionId);
        log.info(`[novel-forge] 本会话有 ${books.length} 个项目 → 打开右侧栏 tab`);
        openTab(ctx);
      }
    } catch {
    } finally {
      inflight = false;
    }
  };
  const schedule = () => {
    if (stopped) return;
    timerId = setTimer(() => {
      void check();
      schedule();
    }, intervalMs);
  };
  const off = onSessionChange(ctx, () => {
    void check();
  });
  void check();
  schedule();
  return () => {
    stopped = true;
    try {
      off();
    } catch {
    }
    if (timerId !== null) clearTimer(timerId);
  };
}

// src/client/react.js
var reactNamespace = __toESM(require("react"), 1);
function pickFunction(namespace, name) {
  if (!namespace) return void 0;
  if (typeof namespace[name] === "function") return namespace[name];
  const wrapped = namespace.default;
  if (wrapped && typeof wrapped[name] === "function") return wrapped[name];
  return void 0;
}
function pickValue(namespace, name) {
  if (!namespace) return void 0;
  if (namespace[name] !== void 0) return namespace[name];
  const wrapped = namespace.default;
  return wrapped ? wrapped[name] : void 0;
}
var createElement = pickFunction(reactNamespace, "createElement");
var h = createElement;
var Fragment = pickValue(reactNamespace, "Fragment");
var Component = pickValue(reactNamespace, "Component");
var useState = pickFunction(reactNamespace, "useState");
var useRef = pickFunction(reactNamespace, "useRef");
var useEffect = pickFunction(reactNamespace, "useEffect");
var useCallback = pickFunction(reactNamespace, "useCallback");
var useMemo = pickFunction(reactNamespace, "useMemo");

// src/client/state.js
function emptyLoreForm() {
  return {
    mode: "none",
    // 'none' | 'new' | 'edit'
    id: "",
    name: "",
    content: "",
    keywords: "",
    alwaysActive: false,
    enabled: true,
    priority: "50",
    bookId: ""
  };
}
function initialState() {
  return {
    // 会话身份（slot inject 工厂注入）—— 列表/创建/认领都按它过滤
    sessionId: null,
    // 视图路由
    view: "projects",
    // 'projects' | 'detail' | 'lorebook' | 'settings'
    selected: null,
    // 项目列表
    // sessionFallback：会话过滤为空但全量有书 → 回落显示全部（宿主 slot 会话标识
    // 与工具写入的 session id 可能不同源）。null = 未触发过回落。
    projects: [],
    sessionFallback: null,
    unclaimed: [],
    loading: true,
    error: "",
    notice: "",
    creating: false,
    busy: false,
    title: "",
    genre: "",
    // titleReset：书名输入是非受控的（defaultValue + key），创建成功清空后 bump 重置
    titleReset: 0,
    // 每章字数区间（用户 2026-10-20 要求「面板能设字数」）：
    // newChars = 建书表单里的选填值（"2500-3500"，空＝不设）；
    // charsValue = 详情卡编辑框的当前值（保存时读它）。**undefined ≠ ''**：
    // undefined = 还没从服务端详情拿到（或压根没编辑过），保存时必须按「原样」处理；
    // '' = 用户明确清空 / 点了「清除自定义」。混为一谈会把「什么都没点」当成
    // 「清除」，服务端随即删掉 charLimits——用户自定义区间被静默抹掉。
    // charsSaving = 保存在途；charsError = 服务端 400 的原文（必须可见，
    // 不许把「区间写错了」吞成「没保存」）。
    newChars: "",
    charsValue: void 0,
    charsSaving: false,
    charsError: "",
    // 列表筛选（>8 本才显示输入框）：按书名/目录名/题材做客户端子串匹配
    filter: "",
    // 列表内联改名 / 删除：rename = {id, value} | null；listDeleteId = 待确认删除的书 id | null
    // listDeleting：删除请求在途的**独立**标记。不能拿 listDeleteId 塞 'busy' 当哨兵——
    // 确认行的渲染条件是 `listDeleteId === p.name`，哨兵会让整行卸载（闪一下）且
    // 「删除中…」分支永远不可达。
    // clone = {id, value} | null：克隆为模板的输入行（value 是新书目录名）
    rename: null,
    renaming: false,
    listDeleteId: null,
    listDeleting: false,
    clone: null,
    cloning: false,
    // 项目详情
    detail: null,
    chapterNo: 1,
    writing: false,
    draft: "",
    draftVersion: 0,
    // 旁路引擎动作（0.13.0）：'polish' | 'proofread' | null。
    // 两者都是**长任务**（服务端可能重试到几分钟），所以单独一个忙标记，
    // 而不是复用 writing —— 否则「写章中」和「润色中」会互相把按钮按死。
    revising: null,
    // 可勾选审稿项：只有这个面板打开且已加载时，润色才按选择集发送。
    reviewVisible: false,
    reviewLoading: false,
    reviewIssues: [],
    reviewSelectedIssueIds: [],
    reviewChapter: null,
    reviewVersion: null,
    reviewGuidance: "",
    reviewError: "",
    // 前章影响清单：只读提示，不自动重写后章。
    impact: null,
    impactChapter: null,
    impactLoading: false,
    impactError: "",
    // 全书体检（GET /continuity，纯函数零 token）：null = 没查过
    continuity: null,
    continuityLoading: false,
    continuityError: "",
    // 创作驾驶舱（GET /dashboard，只读聚合）：打开详情自动拉，手动可刷新
    dashboard: null,
    dashboardLoading: false,
    dashboardError: "",
    // 黄金三章诊断（GET /diagnose，同为纯函数零 token）：null = 没查过
    diagnosis: null,
    diagnosisLoading: false,
    diagnosisError: "",
    // 写前注入预览（GET /injection，只读零 token）：模型收到的简报全文 + 预算报账。
    // injectionChapter 是输入框值（空串 = 用服务端默认「最新已写章+1」）。
    injection: null,
    injectionLoading: false,
    injectionError: "",
    injectionChapter: "",
    // 更新检测（GET /update-check，按需触发、只读不装）：version 是面板版本号（apply 写入）。
    version: typeof window !== "undefined" && window.__NOVEL_FORGE_VERSION__ ? String(window.__NOVEL_FORGE_VERSION__) : "",
    updateInfo: null,
    updateChecking: false,
    updateError: "",
    // 批量起草（D2）：表单值 + 忙标记 + 结果
    batchFrom: 1,
    batchCount: 3,
    batchConcurrency: 1,
    batchForce: false,
    batchBusy: false,
    batchResult: null,
    // 小说基本要素（基本信息标签：档案/大纲/角色卡/设定/账本时间线）
    elements: null,
    elementsLoading: false,
    // 详情页六个标签（2026-11-23 重排，资料置首）：
    // 'assets'（资料：档案/大纲/角色卡/设定/时间线，默认首屏）
    // | 'write'（写作）| 'check'（体检：驾驶舱/全书体检/三章诊断）
    // | 'proposals'（提案）| 'batch'（批量）| 'chapters'（章节）。
    // 原设计只有 'info'|'chapters'，9 个功能卡片全堆在 info 里，写章编辑
    // 排第 8 位——用户要滚过驾驶舱/体检/诊断才够得到正文。
    detailTab: "assets",
    chapterList: [],
    chapterListLoading: false,
    playback: { status: "idle", currentNo: null },
    // 阅读器（0.13.1）：点目录行的 📖 展开正文。{ no, title, text, loading } | null
    // 与播放互相独立——可以一边听一边看。
    reader: null,
    // 提案队列（0.7.0）：模型提的修订稿，pending 时等用户点「应用」才生成新版本。
    // 工具面没有 apply（见 lib/proposals.js）——「批准钥匙」在面板这一侧。
    proposals: [],
    proposalsLoading: false,
    extractionProposals: [],
    extractionEdits: {},
    extractionSelected: {},
    extractionBusy: null,
    proposalsError: null,
    // 提案队列加载失败——必须可见，不得伪装成「没有待批」
    sessionScope: "session",
    // 书单范围：'session'=只看本会话名下的书（默认）；'all'=全部书（多会话工作流必需）
    // 多会话各自的书写给不同会话——只认本会话时别的书完全不可见（空列表才回落全量，
    // 名下有任何一本书就不回落），用户在写作会话里永远够不到其他会话建的书。
    // 提案全文展开（👁 查看）：{ id, loading, data, error } | null
    proposalDetail: null,
    // 原稿/提案/当前稿逐段合并：{id, rows, selections, conflicts, currentVersion, currentHash}
    proposalMerge: null,
    // 正在处理的提案 id（应用/丢弃中，按钮禁用以防重复点）；null = 空闲
    proposalBusy: null,
    // 提案账本变更（可选，随「应用 / 应用合并稿」一并提交）：字段与写作台同形，
    // 按提案 id 分桶——给第 3 章提案敲的行不能粘到第 5 章。
    //   proposalLedger = {[id]: {facts, evidence, cognition}}（空 = 没填）
    //   proposalLedgerOpen = {[id]: boolean}（只控输入区展开）
    //   proposalLedgerResult = {[id]: {facts, cognition, provided}}（上次提交的回执）
    // 三段全空则不提交 → 服务端沿用后台抽取（ledgerExtract），与加这个入口前一致。
    proposalLedger: {},
    proposalLedgerOpen: {},
    proposalLedgerResult: {},
    // 应用提案时服务端跑出的内容门禁提示：{ok, blocking[], warnings[]} | null。
    // 应用是用户主权（不拦），但「这版改出了死人复活/隐藏人物泄底」必须当场看见，
    // 不能等下一次写章才在别的章节冒出来。
    gateNotice: null,
    // 世界书
    loreEntries: [],
    loreForm: emptyLoreForm(),
    loreBusy: false,
    // loreDeleteId：待确认删除的世界书条目 id（字符串，与 dataset.id 同形）| null
    loreDeleteId: null,
    // 导出 / 删除
    // 导出格式与 novel_export 工具同口径（md/txt/docx/epub）；split 按全书大纲的卷区间一卷一文件。
    // 默认 txt = 1.15.x 的既有行为（面板以前只会出 txt）。
    exporting: false,
    exportFormat: "txt",
    exportSplit: false,
    deleteState: null,
    // 账本变更（可选，随「保存」一并提交）：三段多行文本，格式与写章链 / REST 入参**完全同形**
    // （「实体|键|值[|备注][|状态]」/「实体|键|正文原句」/「谁|知道|信息」）。
    // 留空 = 不提交 → 服务端沿用后台抽取（ledgerExtract），与以前行为一致。
    // ledgerOpen 只控制输入区展开；ledgerResult 是上次保存的回执 {facts, cognition, provided}。
    ledgerFacts: "",
    ledgerEvidence: "",
    ledgerCognition: "",
    ledgerOpen: false,
    ledgerResult: null,
    // 撤销栈与基线（保存判定依据）
    undoStack: [],
    baseline: "",
    draftModified: false,
    // 未保存离开确认：null | {kind:'back'} | {kind:'chapter', no:number}
    discardPending: null,
    // 面板保存被门禁拦下时的原文（409 GATE_REJECTED）。非空 = 编辑区显示
    // 「仍要保存（跳过内容门禁·记审计）」二次确认——门禁不许静默绕过，也不许
    // 只报一句「保存失败」把人堵死。换章/换书/保存成功后复位。
    saveBlocked: "",
    // 会话疲劳横幅「复制交接摘要」的已复制反馈（换书/重新打开详情时复位）
    copiedHandoff: false,
    // 会话疲劳横幅「开新会话并归档」的两段确认（第一击 arm、第二击才发；换书复位）
    rotatePending: false,
    // 宿主级旋钮读数（GET /panel-config，设置页用）：{ autoOpenPanel, hostKnobs[], platformOptions[] }
    // null = 还没拉到 / 拉取失败——设置页显示「读不到宿主配置」，不臆造默认。
    panelConfig: null,
    // 宿主旋钮编辑草稿：{ key: value }，只在设置页用。null=没在改（视图照 panelConfig 回显）。
    // 保存成功/离开设置页时清空；写回失败保留草稿，不让人白输一遍。
    hostDraft: null,
    hostSaving: false,
    hostSavedAt: 0,
    // 最近一次保存成功时间戳：视图显示「已保存，正在重载…」
    // 硬重启命令复制反馈：true 时复制按钮上方弹「复制成功」，约 1.5s 后自动复位
    restartCopied: false,
    // 维护操作（破坏性/还原类动作的**作者通道**，GET /projects/:id/maintenance）：
    // 这族动作在模型面被人工闸锁住（lib/project-gates.js 的 assertDestructiveAllowed），
    // 这里是作者能点的唯一入口——闸门若没有配套出口，这族动作等于作废。
    //   maintenance = {backups[], trash[], promiseRevisions[], rollbackPoint, archivedChapters[]}
    //   maintPending = 待确认的破坏性动作 {kind, label, payload} | null（两段确认的第一击）
    //   maintBusy = 动作在途；maintTo / maintPromiseV = 两个输入框的值
    maintenance: null,
    maintenanceLoading: false,
    maintenanceError: "",
    maintPending: null,
    maintBusy: false,
    maintTo: "",
    maintPromiseV: ""
  };
}

// src/client/tts.js
function chunkText(text, limit = 180) {
  const paragraphs2 = String(text ?? "").split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const pieces = [];
  for (const p of paragraphs2) {
    if (p.length <= limit) {
      pieces.push(p);
      continue;
    }
    for (const s of p.split(/(?<=[。！？；!?;.])\s*/)) {
      const t = s.trim();
      if (!t) continue;
      if (t.length <= limit) {
        pieces.push(t);
        continue;
      }
      for (let i = 0; i < t.length; i += limit) pieces.push(t.slice(i, i + limit));
    }
  }
  const chunks = [];
  let buf = "";
  for (const s of pieces) {
    if (buf && buf.length + s.length > limit) {
      chunks.push(buf);
      buf = s;
    } else buf = buf ? buf + s : s;
  }
  if (buf) chunks.push(buf);
  return chunks;
}
function resolveSynth() {
  if (typeof globalThis !== "undefined" && globalThis.speechSynthesis) return globalThis.speechSynthesis;
  if (typeof window !== "undefined" && window.speechSynthesis) return window.speechSynthesis;
  return null;
}
function defaultUtteranceFactory() {
  const Ctor = typeof globalThis !== "undefined" && globalThis.SpeechSynthesisUtterance || typeof window !== "undefined" && window.SpeechSynthesisUtterance || null;
  if (typeof Ctor === "function") {
    return (text) => {
      const u = new Ctor();
      u.text = String(text);
      u.lang = "zh-CN";
      u.rate = 1;
      return u;
    };
  }
  return (text) => ({ text: String(text), lang: "zh-CN", rate: 1 });
}
function createTtsPlayer({
  synth,
  loadChapter,
  hasChapter,
  nextChapterAfter,
  makeUtterance = defaultUtteranceFactory(),
  onChange = () => {
  },
  chunkLimit = 180
}) {
  let status = "idle";
  let currentNo = null;
  let generation = 0;
  let queue = [];
  let idx = 0;
  let speaking = false;
  const getNext = nextChapterAfter ?? ((no) => hasChapter(no + 1) ? no + 1 : null);
  const emit = () => {
    try {
      onChange({ status, currentNo });
    } catch {
    }
  };
  const finish = (gen) => {
    if (gen !== generation) return;
    status = "idle";
    currentNo = null;
    queue = [];
    idx = 0;
    emit();
  };
  const speakNext = (gen) => {
    if (gen !== generation) return;
    if (status === "paused") return;
    if (idx >= queue.length) {
      const next = getNext(currentNo);
      if (next != null) {
        void startChapter(next, gen);
      } else finish(gen);
      return;
    }
    const text = queue[idx++];
    const u = makeUtterance(text);
    speaking = true;
    u.onend = () => {
      speaking = false;
      speakNext(gen);
    };
    u.onerror = () => {
      speaking = false;
      speakNext(gen);
    };
    try {
      synth.speak(u);
    } catch {
      speaking = false;
      speakNext(gen);
    }
  };
  const startChapter = async (no, gen) => {
    if (gen !== generation) return;
    currentNo = no;
    emit();
    let text = "";
    try {
      text = await loadChapter(no);
    } catch {
      text = "";
    }
    if (gen !== generation) return;
    if (!String(text ?? "").trim()) {
      const next = getNext(no);
      if (next != null) {
        await startChapter(next, gen);
      } else finish(gen);
      return;
    }
    queue = chunkText(text, chunkLimit);
    idx = 0;
    speakNext(gen);
  };
  const playFrom = (no) => {
    if (!synth) throw new Error("当前环境不支持语音朗读（缺少 speechSynthesis）");
    generation += 1;
    const gen = generation;
    try {
      synth.cancel();
    } catch {
    }
    status = "playing";
    emit();
    return startChapter(no, gen);
  };
  const pause = () => {
    if (status !== "playing") return;
    try {
      synth.pause();
    } catch {
    }
    status = "paused";
    emit();
  };
  const resume = () => {
    if (status !== "paused") return;
    try {
      synth.resume();
    } catch {
    }
    status = "playing";
    emit();
    if (!speaking) speakNext(generation);
  };
  const stop = () => {
    generation += 1;
    try {
      synth?.cancel();
    } catch {
    }
    status = "idle";
    currentNo = null;
    queue = [];
    idx = 0;
    emit();
  };
  return {
    playFrom,
    pause,
    resume,
    stop,
    get status() {
      return status;
    },
    get currentNo() {
      return currentNo;
    }
  };
}

// src/client/styles.js
var V = (name, fallback) => `var(--dsw-alias-${name}, ${fallback})`;
var mix = (name, pct) => `color-mix(in srgb, ${V(name, "currentColor")} ${pct}%, transparent)`;
var color = {
  // 文字：四级（主/次/弱/更弱）；回退用 inherit（跟着宿主主题走）
  text: V("label-primary", "inherit"),
  text2: V("label-secondary", "rgba(128,128,128,.95)"),
  text3: V("label-tertiary", "rgba(128,128,128,.82)"),
  // ⚠️ 这里曾写 `label-dimmed` —— 名字存在，但**它是"表面"色不是文字色**：
  //    浅色下 #e1e5ee、深色下 #43454a，两个主题里当文字都等于看不见。
  //    真正的"最弱文字"是 `label-caption`。
  textDim: V("label-caption", "rgba(128,128,128,.7)"),
  // 表面：卡片/面板沿用宿主 layer 层（与 dsh 其它界面一致）；
  // 「卡片里再嵌一层」（输入框、胶囊、进度槽、版本徽标）走 mix() 染色。
  // ⚠️ 这里曾用 `bg-overlay` 当内嵌底 —— 名字存在，但它是**遮罩(scrim)色**，
  //    深色下是 #61666b 的中亮灰：搜索框与所有胶囊在深色主题里糊成一片亮块，
  //    这正是「选了黑色主题配色不好看」的主因之一。
  base: V("bg-base", "rgba(128,128,128,.02)"),
  surface1: V("bg-layer-1", "rgba(128,128,128,.04)"),
  surface2: V("bg-layer-2", "rgba(128,128,128,.07)"),
  surface3: V("bg-layer-3", "rgba(128,128,128,.10)"),
  inset: mix("label-primary", 9),
  insetStrong: mix("label-primary", 15),
  hover: V("interactive-bg-hover", "rgba(128,128,128,.12)"),
  /** 按下态（给 `:active` 用）。宿主有专门 token，比"hover 再深一档"更准。 */
  pressed: V("interactive-bg-active", "rgba(128,128,128,.18)"),
  // 描边：四级。宿主值是半透明黑/白（#0000001f / #ffffff29），天然双主题
  border1: V("border-l1", "rgba(128,128,128,.12)"),
  border2: V("border-l2", "rgba(128,128,128,.18)"),
  border3: V("border-l3", "rgba(128,128,128,.26)"),
  border4: V("border-l4", "rgba(128,128,128,.34)"),
  // 语义：强调 / 成功 / 警告 / 危险
  // ⚠️ 强调色 = 品牌暖金（呼应「锻炉」意象），**自创、不跟随宿主 link 蓝**，
  // 让面板有独立产品感。金是中亮度色，单一金值无法两主题同时过 4.5:1
  //（浅色要暗金、深色要亮金）→ 前景金走主题变量：css.js 在面板根注入
  // --nf-accent（浅 #a86200 / 深 #f3a62a），这里只给带回退值的引用（回退=浅色档）；
  // 纯填充装饰另有 brand 系常量，不受主题切换影响。
  accent: "var(--nf-accent, #a86200)",
  ok: V("state-success-primary", "#2f9e44"),
  warn: V("state-warn-primary", "#e08c00"),
  danger: V("state-error-primary", "#e5484d"),
  /** 品牌金（主按钮 / 强调色条的单一事实来源，索引：`brand` 主色）。 */
  brand: "#e0890f",
  // 主金（中调，深浅主题都醒目）
  brandTop: "#f3a62a",
  // rest 渐变顶端（更亮一档）
  brandBright: "#f6b042",
  // :hover
  brandDeep: "#c9740a",
  // :active
  /** 压在品牌金上的文字（深暖黑）。白字压金在浅深两主题都 <4.5:1（金色中亮度，
   *  与主题无关）；深字压三态金底 5.1–8.8:1 全过——与品牌金配对的是深字，不是白字。 */
  onGold: "#231303",
  // 字体族（宿主变量 + 本地回退）
  mono: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
};
var tint = (c, pct) => `color-mix(in srgb, ${c} ${pct}%, transparent)`;
var ELEV1 = "var(--nf-elev-1, 0 1px 2px rgba(15,17,21,.05), 0 2px 8px rgba(15,17,21,.06))";
var ELEV2 = "var(--nf-elev-2, 0 2px 6px rgba(15,17,21,.08), 0 8px 20px rgba(15,17,21,.08))";
var space = { xs: 4, sm: 6, md: 8, lg: 12, xl: 16, xxl: 20 };
var radius = { sm: 8, md: 10, lg: 14, pill: 999 };
var font = { caption: 11, small: 12, body: 13, lead: 14, title: 15, hero: 18 };
var weight = { normal: 400, medium: 500, semibold: 600, bold: 700 };
var rootStyle = {
  boxSizing: "border-box",
  height: "100%",
  minHeight: 0,
  display: "flex",
  flexDirection: "column",
  color: color.text,
  fontSize: font.body,
  lineHeight: 1.6,
  background: "transparent"
};
var bodyStyle = {
  flex: "1 1 auto",
  minHeight: 0,
  overflowY: "auto",
  display: "flex",
  flexDirection: "column",
  gap: space.lg,
  padding: `${space.lg}px ${space.lg}px ${space.xxl}px`
};
var headerStyle = {
  display: "flex",
  alignItems: "center",
  gap: space.md,
  padding: `${space.lg}px ${space.lg}px`,
  flex: "0 0 auto",
  borderBottom: `1px solid ${color.border2}`,
  // 顶缘一道随主题变化的微光（浅色近乎不可见，深色勾出金属边）
  boxShadow: `inset 0 1px 0 ${tint("#ffffff", 7)}`,
  background: tint(color.text, 2.5)
};
var brandMarkStyle = {
  flex: "none",
  width: "32px",
  height: "32px",
  borderRadius: radius.md,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  background: `linear-gradient(145deg, ${color.brandTop}, ${color.brand} 62%, ${color.brandDeep})`,
  color: color.onGold,
  boxShadow: `${ELEV1}, inset 0 1px 0 rgba(255,255,255,.35), inset 0 0 0 1px ${tint(color.onGold, 18)}`
};
var titleStyle = {
  fontWeight: weight.bold,
  fontSize: font.lead,
  letterSpacing: "1.4px"
};
var subtitleStyle = { color: color.text3, fontSize: font.caption, marginTop: "2px", letterSpacing: ".2px" };
var badgeStyle = {
  flex: "none",
  padding: "1px 7px",
  borderRadius: radius.pill,
  background: color.inset,
  color: color.text2,
  fontSize: font.caption,
  fontFamily: color.mono,
  lineHeight: "16px"
};
var card = ({ tone = "plain", pad = space.lg } = {}) => {
  const tones = {
    plain: { border: color.border2, background: color.surface1 },
    inset: { border: color.border2, background: color.inset },
    accent: { border: tint(color.accent, 30), background: tint(color.accent, 8) },
    warn: { border: tint(color.warn, 34), background: tint(color.warn, 10) },
    danger: { border: tint(color.danger, 30), background: tint(color.danger, 8) },
    ok: { border: tint(color.ok, 30), background: tint(color.ok, 8) }
  };
  const t = tones[tone] ?? tones.plain;
  return {
    flex: "none",
    boxSizing: "border-box",
    border: `1px solid ${t.border}`,
    background: t.background,
    borderRadius: radius.lg,
    padding: `${pad}px`,
    // 顶缘一道随主题翻转的高光（浅色=白高光、深色=微弱亮边），
    // 让卡片有「玻璃厚度」而非一张色块——商业感的来源之一就是这道 1px。
    boxShadow: `${ELEV1}, inset 0 1px 0 ${tint("#ffffff", 6)}`
  };
};
var btnLayout = ({ size = "md" } = {}) => ({
  flex: "none",
  display: "inline-flex",
  alignItems: "center",
  gap: "4px",
  justifyContent: "center",
  fontFamily: "inherit",
  fontWeight: weight.medium,
  cursor: "pointer",
  borderRadius: radius.md,
  boxSizing: "border-box",
  fontSize: size === "sm" ? font.caption : font.small,
  padding: size === "sm" ? "2px 7px" : "4px 10px",
  lineHeight: size === "sm" ? "16px" : "18px",
  whiteSpace: "nowrap"
  // 底/描边/字色**故意留空**：由 css.js 按 data-variant 给（含 hover/active）。
  // 这里若写死，内联优先级会压掉所有交互态。
});
var btnSizes = { sm: btnLayout({ size: "sm" }), md: btnLayout({ size: "md" }) };
var btnSkin = {
  primary: {
    rest: {
      background: `linear-gradient(180deg, ${color.brandTop}, ${color.brand})`,
      color: color.onGold,
      borderColor: "transparent",
      boxShadow: ELEV1
    },
    hover: { background: color.brandBright, color: color.onGold, boxShadow: ELEV2 },
    active: { background: color.brandDeep, color: color.onGold }
  },
  secondary: {
    rest: { background: color.inset, color: color.text, borderColor: color.border2 },
    hover: { background: color.hover, borderColor: color.border3 },
    active: { background: color.pressed, borderColor: color.border4 }
  },
  ghost: {
    rest: { background: "transparent", color: color.text2, borderColor: "transparent" },
    hover: { background: color.hover, color: color.text },
    active: { background: color.pressed, color: color.text }
  },
  accent: {
    rest: { background: tint(color.accent, 10), color: color.accent, borderColor: tint(color.accent, 40) },
    hover: { background: tint(color.accent, 18), borderColor: tint(color.accent, 60) },
    active: { background: tint(color.accent, 26), borderColor: tint(color.accent, 70) }
  },
  danger: {
    rest: { background: tint(color.danger, 10), color: color.danger, borderColor: tint(color.danger, 40) },
    hover: { background: tint(color.danger, 18), borderColor: tint(color.danger, 60) },
    active: { background: tint(color.danger, 26), borderColor: tint(color.danger, 70) }
  }
};
var BTN_VARIANTS = ["primary", "secondary", "ghost", "accent", "danger"];
var btn = ({ variant = "secondary", size = "md" } = {}) => ({
  ...btnLayout({ size }),
  ...(btnSkin[variant] ?? btnSkin.secondary).rest
});
var chip = ({ tone = "neutral" } = {}) => {
  const tones = {
    neutral: { background: color.inset, color: color.text3 },
    accent: { background: tint(color.accent, 14), color: color.accent },
    ok: { background: tint(color.ok, 14), color: color.ok },
    warn: { background: tint(color.warn, 16), color: color.warn },
    danger: { background: tint(color.danger, 14), color: color.danger },
    ink: { background: color.text, color: color.base }
  };
  const t = tones[tone] ?? tones.neutral;
  return {
    flex: "none",
    display: "inline-flex",
    alignItems: "center",
    gap: "3px",
    padding: "0 6px",
    borderRadius: radius.pill,
    fontSize: font.caption,
    lineHeight: "16px",
    whiteSpace: "nowrap",
    ...t
  };
};
var field = ({ mono = false } = {}) => ({
  boxSizing: "border-box",
  width: "100%",
  padding: "5px 8px",
  borderRadius: radius.md,
  border: `1px solid ${color.border3}`,
  background: color.inset,
  color: color.text,
  fontFamily: mono ? color.mono : "inherit",
  fontSize: font.small,
  lineHeight: 1.6,
  outline: "none"
});
var inputStyle = field();
var manuscriptStyle = {
  ...field({ mono: false }),
  minHeight: "180px",
  resize: "vertical",
  fontSize: font.small,
  lineHeight: 1.85,
  letterSpacing: ".2px"
};
var meterTrackStyle = {
  flex: "1 1 auto",
  height: "4px",
  borderRadius: radius.pill,
  background: color.inset,
  overflow: "hidden",
  minWidth: "40px"
};
var rowStyle = { display: "flex", alignItems: "flex-start", gap: space.md, flex: "none" };
var kStyle = {
  flex: "none",
  minWidth: "58px",
  fontFamily: color.mono,
  fontSize: font.caption,
  color: color.text3,
  paddingTop: "2px"
};
var vStyle = { flex: "auto", minWidth: 0, wordBreak: "break-word", fontSize: font.small };
var hintStyle = { color: color.text3, fontSize: font.small };
var errStyle = {
  flex: "auto",
  minWidth: 0,
  color: color.danger,
  fontSize: font.small,
  wordBreak: "break-word",
  lineHeight: 1.6
};
var okStyle = { color: color.ok, fontSize: font.small };
var warnStyle = {
  flex: "auto",
  minWidth: 0,
  color: color.warn,
  fontSize: font.small,
  wordBreak: "break-word",
  lineHeight: 1.6
};
var emptyStateStyle = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: space.sm,
  padding: `${space.xl}px ${space.lg}px`,
  textAlign: "center",
  border: `1px dashed ${color.border2}`,
  borderRadius: radius.lg,
  background: color.surface1
};
var emptyIconStyle = { fontSize: "20px", lineHeight: 1, opacity: 0.85 };
var emptyTitleStyle = { fontSize: font.small, color: color.text2 };
var footerStyle = {
  margin: 0,
  color: color.textDim,
  fontSize: font.caption,
  flex: "none",
  lineHeight: 1.7
};
var statTileStyle = {
  display: "flex",
  flexDirection: "column",
  gap: "1px",
  padding: `${space.md}px ${space.md}px`,
  borderRadius: radius.lg,
  background: color.surface1,
  border: `1px solid ${color.border2}`,
  boxShadow: ELEV1,
  minWidth: "66px",
  flex: "1 1 0"
};
var statTileNum = {
  fontWeight: weight.bold,
  fontSize: font.hero,
  lineHeight: 1.1,
  fontVariantNumeric: "tabular-nums",
  letterSpacing: ".3px",
  color: color.text
};
var statTileLabel = { fontSize: font.caption, color: color.text3, lineHeight: 1.4 };
var stackStyle = (gap = space.sm) => ({ display: "flex", flexDirection: "column", gap: `${gap}px` });
var rowWrapStyle = (gap = space.sm) => ({
  display: "flex",
  alignItems: "center",
  gap: `${gap}px`,
  flexWrap: "wrap"
});
var itemCardStyle = card();
var miniBtnStyle = btn({ size: "sm" });
var dangerBtnStyle = btn({ variant: "danger" });
var primaryBtnStyle = btn({ variant: "primary" });
var accentBtnStyle = btn({ variant: "accent" });
var emptyStyle = { color: color.text3 };

// lib/phases.js
var PHASES = [
  { id: "topic", label: "立意", order: 0, entry: "一句话故事（logline）已定" },
  { id: "setting", label: "设定", order: 1, entry: "世界书有条目或已写故事承诺书" },
  { id: "character", label: "人物", order: 2, entry: "至少一张人物卡" },
  { id: "outline", label: "大纲", order: 3, entry: "全书大纲已保存" },
  { id: "volume", label: "分卷", order: 4, entry: "大纲含卷/幕/部结构" },
  { id: "chapter", label: "细纲", order: 5, entry: "至少一章细纲已批准" },
  { id: "writing", label: "正文", order: 6, entry: "至少一章正文已保存" },
  { id: "revision", label: "修订", order: 7, entry: "至少一章正文，且全书一致性无硬伤" },
  { id: "done", label: "完稿", order: 8, entry: "所有已批细纲都有正文" }
];
var PHASE_IDS = PHASES.map((p) => p.id);
var LEGACY_STAGE = {
  planning: "topic",
  outline: "outline",
  drafting: "writing",
  revising: "revision",
  done: "done"
};
var LEGACY_STAGE_LABEL = {
  planning: "规划",
  outline: "大纲",
  drafting: "正文",
  revising: "修订",
  done: "完结"
};
function canonicalPhase(stage) {
  if (typeof stage !== "string" || stage === "") return null;
  if (PHASE_IDS.includes(stage)) return stage;
  return LEGACY_STAGE[stage] ?? null;
}
function phaseIndex(stage) {
  const id = canonicalPhase(stage);
  return id === null ? -1 : PHASES.find((p) => p.id === id).order;
}
function phaseLabel(stage) {
  const id = canonicalPhase(stage);
  if (id !== null) return PHASES.find((p) => p.id === id).label;
  return LEGACY_STAGE_LABEL[stage] ?? stage ?? "—";
}

// src/client/ui.js
var TAP = { "data-nf-tap": "1" };
function Card({ tone = "plain", pad } = {}, ...children) {
  return h("div", { style: pad === void 0 ? card({ tone }) : card({ tone, pad }) }, ...children);
}
function Section({ icon = null, title, right = null } = {}, ...children) {
  return h(
    "div",
    { style: stackStyle(space.sm) },
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm } },
      h("span", {
        style: {
          flex: "none",
          width: "6px",
          height: "6px",
          borderRadius: "2px",
          background: color.accent,
          boxShadow: `0 0 0 3px ${tint(color.accent, 14)}`
        }
      }),
      icon ? h("span", { style: { display: "inline-flex", color: color.text3 } }, icon) : null,
      h("span", {
        style: {
          fontWeight: weight.semibold,
          fontSize: font.small,
          color: color.text,
          letterSpacing: ".5px",
          lineHeight: 1.4
        }
      }, title),
      right ? h("span", { style: { marginLeft: "auto", display: "flex", alignItems: "center", gap: space.xs } }, right) : null
    ),
    ...children
  );
}
function Btn(props = {}, ...label) {
  const { variant = "secondary", size = "md", action, id, disabled = false, title, block = false, row, choice } = props;
  const aria = props.ariaLabel ?? props["aria-label"];
  const style = { ...btnLayout({ size }) };
  if (block) style.width = "100%";
  return h("button", {
    "data-nf-btn": "1",
    "data-variant": variant,
    "data-size": size,
    ...action ? { "data-action": action } : {},
    ...id === void 0 || id === null ? {} : { "data-id": String(id) },
    ...row === void 0 || row === null ? {} : { "data-row": String(row) },
    ...choice === void 0 || choice === null ? {} : { "data-choice": String(choice) },
    ...props["data-kind"] === void 0 ? {} : { "data-kind": String(props["data-kind"]) },
    ...props["data-label"] === void 0 ? {} : { "data-label": String(props["data-label"]) },
    ...disabled ? { disabled: true } : {},
    ...title ? { title } : {},
    // M17 修复：aria-label 此前被参数白名单丢掉——纯图标按钮（▶⏸⏹）对读屏器不可名
    ...aria ? { "aria-label": aria } : {},
    style
  }, ...label);
}
function Chip({ tone = "neutral" } = {}, ...children) {
  return h("span", { style: chip({ tone }) }, ...children);
}
function Feedback({ tone = "ok" } = {}, ...children) {
  const isErr = tone === "err";
  return h("div", {
    role: isErr ? "alert" : "status",
    style: isErr ? errStyle : okStyle
  }, ...children);
}
function Stat({ icon = "", value, unit = "", tone = "neutral" } = {}) {
  const toneColor = tone === "warn" ? color.warn : tone === "danger" ? color.danger : tone === "ok" ? color.ok : tone === "accent" ? color.accent : color.text2;
  return h(
    "span",
    {
      style: {
        display: "inline-flex",
        alignItems: "baseline",
        gap: "2px",
        fontSize: font.caption,
        color: color.text3,
        whiteSpace: "nowrap",
        // 数字等宽：统计行里「12 章 / 34 台账 / 128 伏笔」横向对比时个位对齐，不跳宽
        fontVariantNumeric: "tabular-nums"
      }
    },
    icon ? h("span", { style: { fontSize: "10px" } }, icon) : null,
    h("span", { style: { fontWeight: weight.semibold, fontSize: font.small, color: toneColor } }, String(value)),
    unit ? h("span", null, unit) : null
  );
}
function StatTile({ value, label = "", tone = "neutral", icon = "", size = "md" } = {}) {
  const c = tone === "warn" ? color.warn : tone === "danger" ? color.danger : tone === "ok" ? color.ok : tone === "accent" ? color.accent : color.text;
  const compact = size === "sm";
  const numStyle = compact ? { ...statTileNum, fontSize: font.lead } : statTileNum;
  const boxStyle = compact ? { ...statTileStyle, padding: `${space.sm}px ${space.sm}px`, minWidth: "58px" } : statTileStyle;
  return h(
    "div",
    { style: boxStyle },
    icon ? h("div", { style: { fontSize: "11px", lineHeight: 1, marginBottom: "2px", opacity: 0.82 } }, icon) : null,
    h("div", { style: { ...numStyle, color: c } }, String(value)),
    label ? h("div", { style: statTileLabel }, label) : null
  );
}
function StageRail({ stage } = {}) {
  const idx = phaseIndex(stage);
  const current = idx >= 0 ? PHASES[idx] : null;
  return h(
    "div",
    { style: stackStyle(space.xs) },
    h(
      "div",
      {
        style: { display: "flex", gap: "2px", alignItems: "center" },
        title: current ? `当前阶段：${current.label}（${current.entry}）` : "阶段未标记"
      },
      PHASES.map((p, i) => h("span", {
        key: p.id,
        "aria-hidden": "true",
        // 纯装饰；可读名称在 title 与下方 Chip 上
        style: {
          flex: "1 1 0",
          height: "3px",
          borderRadius: radius.pill,
          // 已过段用半透 accent、当前段全亮 + 外环——3px 小条上「现在到哪了」
          // 靠色差说话，不能只靠那圈 1.5px 的环（0.13.2 审查：同色根本分不出）。
          background: i < idx ? tint(color.accent, 42) : i === idx ? color.accent : color.border2,
          opacity: i === idx ? 1 : i < idx ? 0.9 : 1,
          boxShadow: i === idx ? `0 0 0 1.5px ${tint(color.accent, 30)}` : "none"
        }
      }))
    ),
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.xs } },
      Chip({ tone: "accent" }, current ? current.label : "未标阶段"),
      current ? h(
        "span",
        { style: { ...hintStyle, fontSize: font.caption } },
        `${idx + 1}/${PHASES.length}`
      ) : null
    )
  );
}
function Empty({ icon = "·", title, hint = null, action = null } = {}) {
  return h(
    "div",
    { style: emptyStateStyle },
    h("span", { style: emptyIconStyle }, icon),
    h("div", { style: emptyTitleStyle }, title),
    hint ? h("div", { style: { ...hintStyle, fontSize: font.caption, lineHeight: 1.7 } }, hint) : null,
    action ? h("div", { style: { display: "flex", gap: space.sm, marginTop: space.xs } }, ...action) : null
  );
}
function KV({ k } = {}, ...children) {
  return h(
    "div",
    { style: { display: "flex", gap: space.md, alignItems: "flex-start" } },
    h("span", {
      style: {
        flex: "none",
        minWidth: "52px",
        fontFamily: color.mono,
        fontSize: font.caption,
        color: color.text3,
        paddingTop: "2px"
      }
    }, k),
    h("span", { style: { flex: "1 1 auto", minWidth: 0, fontSize: font.small, wordBreak: "break-word" } }, ...children)
  );
}
function Fold({ title, open = false, tone = "plain" } = {}, ...children) {
  const c = card({ tone, pad: space.md });
  return h(
    "details",
    { style: c, open },
    h("summary", {
      style: {
        cursor: "pointer",
        fontSize: font.small,
        color: color.text2,
        fontWeight: weight.medium,
        listStylePosition: "inside"
      }
    }, title),
    h("div", { style: { marginTop: space.sm } }, ...children)
  );
}
function Mono(_props = {}, ...children) {
  return h("span", { style: { fontFamily: color.mono, fontSize: font.caption, color: color.text3 } }, ...children);
}

// src/client/icons.js
var NS_ATTRS = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.7,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": "true",
  focusable: "false"
};
function Ico(name, { size = 15, style, strokeWidth } = {}) {
  const paths = PATHS[name] ?? PATHS.dot;
  return h("svg", {
    ...NS_ATTRS,
    ...strokeWidth === void 0 ? {} : { strokeWidth },
    width: size,
    height: size,
    style: { flex: "none", display: "inline-block", verticalAlign: "-0.15em", ...style }
    // path 的 key 必须带字符串前缀：面板里章节行用数字 key（c.no=1/2/3），
    // 测试与 React 都会按 key 收集元素；若这里是纯数字 0/1/2 会被误当成章节行。
  }, ...paths.map((d, i) => h("path", { key: `svg-path-${i}`, d })));
}
var PATHS = {
  // ── 标签 / 导航 ──
  book: ["M4 19.5A2.5 2.5 0 0 1 6.5 17H20", "M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"],
  pen: ["M12 20h9", "M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"],
  pulse: ["M22 12h-4l-3 9L9 3l-3 9H2"],
  checkCircle: ["M22 11.08V12a10 10 0 1 1-5.93-9.14", "m9 11 3 3L22 4"],
  bolt: ["M13 2 3 14h9l-1 8 10-12h-9l1-8z"],
  headphones: ["M3 18v-6a9 9 0 0 1 18 0v6", "M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"],
  // ── 统计 / 资料 ──
  page: ["M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z", "M14 2v6h6"],
  receipt: ["M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1Z", "M8 7h8", "M8 11h8", "M8 15h5"],
  thread: ["M12 2v4", "M12 18v4", "M5 8l3.5 2", "M15.5 14 19 16", "M19 8l-3.5 2", "M8.5 14 5 16", "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z"],
  users: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "circle@9,7,4", "M22 21v-2a4 4 0 0 0-3-3.87", "M16 3.13a4 4 0 0 1 0 7.75"],
  layers: ["m12 2 9 5-9 5-9-5 9-5z", "m3 12 9 5 9-5", "m3 17 9 5 9-5"],
  map: ["m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3V6z", "M9 3v15", "M15 6v15"],
  clock: ["circle@12,12,9", "M12 7v5l3 2"],
  globe: ["circle@12,12,9", "M3 12h18", "M12 3a15 15 0 0 1 0 18", "M12 3a15 15 0 0 0 0 18"],
  // ── 动作 ──
  refresh: ["M21 2v6h-6", "M3 12a9 9 0 0 1 15-6.7L21 8", "M3 22v-6h6", "M21 12a9 9 0 0 1-15 6.7L3 16"],
  upload: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "m17 8-5-5-5 5", "M12 3v12"],
  download: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "m7 10 5 5 5-5", "M12 15V3"],
  settings: ["circle@12,12,3", "M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 0 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 0 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 0 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 0 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"],
  trash: ["M3 6h18", "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6", "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"],
  copy: ["rect@9,9,13,13,2", "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"],
  back: ["m12 19-7-7 7-7", "M19 12H5"],
  arrowRight: ["M5 12h14", "m12 5 7 7-7 7"],
  plus: ["M12 5v14", "M5 12h14"],
  edit: ["M12 20h9", "M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"],
  sparkle: ["m12 3 1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3z", "M19 16l.7 1.8L21.5 18l-1.8.7L19 20.5l-.7-1.8L16.5 18l1.8-.2L19 16z"],
  play: ["M7 4v16l13-8L7 4z"],
  pause: ["M8 5v14", "M16 5v14"],
  stop: ["rect@6,6,12,12,1"],
  eye: ["M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z", "circle@12,12,3"],
  close: ["M18 6 6 18", "M6 6l12 12"],
  chevron: ["m6 9 6 6 6-6"],
  // ── 品牌 ──
  // 锻炉 logo：铁砧 + 上方一簇火苗。为 logo 专门画，笔画比功能图标略粗，
  // 缩到 18px 仍认得出「这是打铁的地方」。
  forge: ["M4 10h11l-1.5 3H14v3h-3v-3H8v3H5v-3h.5L4 10z", "M6 7h7", "M12.5 4.5c0 1.2-1 1.6-1 2.6 0 .6.4 1 .9 1.1-.2-1 .6-1.5.6-2.4 1 .9 1.3 1.9.9 2.9 1-.5 1.4-1.6 1.1-2.7-.4-1.5-1.9-2.2-2.5-1.5z"],
  // ── 状态 / 提示 ──
  warn: ["m10.3 3.9-8.1 14A2 2 0 0 0 3.9 21h16.2a2 2 0 0 0 1.7-3.1l-8.1-14a2 2 0 0 0-3.4 0z", "M12 9v4", "M12 17h.01"],
  shield: ["M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"],
  target: ["circle@12,12,9", "circle@12,12,5", "circle@12,12,1"],
  warning: ["M10.3 3.9 2.2 17.9A2 2 0 0 0 3.9 21h16.2a2 2 0 0 0 1.7-3.1L13.7 3.9a2 2 0 0 0-3.4 0z", "M12 9v5", "M12 17h.01"],
  dot: ["circle@12,12,2"]
};
for (const [name, list] of Object.entries(PATHS)) {
  PATHS[name] = list.map((d) => {
    if (d.startsWith("circle@")) {
      const [cx, cy, r] = d.slice(7).split(",").map(Number);
      return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0`;
    }
    if (d.startsWith("rect@")) {
      const [x, y, w, hh, rr = 2] = d.slice(5).split(",").map(Number);
      return `M${x + rr} ${y}h${w - 2 * rr}a${rr} ${rr} 0 0 1 ${rr} ${rr}v${hh - 2 * rr}a${rr} ${rr} 0 0 1 ${-rr} ${rr}h${-(w - 2 * rr)}a${rr} ${rr} 0 0 1 ${-rr} ${-rr}v${-(hh - 2 * rr)}a${rr} ${rr} 0 0 1 ${rr} ${-rr}z`;
    }
    return d;
  });
}
var ICON_NAMES = Object.keys(PATHS);

// src/client/genre.js
var MAP = {
  fantasy: "奇幻",
  xuanhuan: "玄幻",
  xianxia: "仙侠",
  xiuzhen: "修真",
  wuxia: "武侠",
  scifi: "科幻",
  sciencefiction: "科幻",
  romance: "言情",
  mystery: "悬疑",
  suspense: "悬疑",
  thriller: "惊悚",
  horror: "恐怖",
  urban: "都市",
  city: "都市",
  game: "游戏",
  esports: "电竞",
  history: "历史",
  military: "军事",
  comedy: "喜剧",
  drama: "剧情",
  sliceoflife: "日常"
};
function genreLabel(genre) {
  const raw = String(genre ?? "").trim();
  if (!raw) return "";
  const key = raw.toLowerCase().replace(/[^a-z]/g, "");
  return MAP[key] ?? raw;
}

// src/client/views/project-list.js
function projectMatches(p, query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return true;
  return [p.title, p.name, p.genre ? genreLabel(p.genre) : ""].some((v) => String(v ?? "").toLowerCase().includes(q));
}
function statsOf(p) {
  const fh = p.foreshadows ?? {};
  const stats = [];
  if (p.chapters !== null && p.chapters !== void 0) stats.push(Stat({ icon: Ico("page", { size: 12 }), value: p.chapters, unit: "章" }));
  if (p.facts) stats.push(Stat({ icon: Ico("receipt", { size: 12 }), value: p.facts, unit: "台账" }));
  if (fh.total) {
    stats.push(Stat({
      icon: Ico("thread", { size: 12 }),
      value: `${fh.open}/${fh.total}`,
      unit: "伏笔",
      tone: fh.overdue > 0 ? "warn" : "neutral"
    }));
  }
  if (p.castCount) stats.push(Stat({ icon: Ico("users", { size: 12 }), value: p.castCount, unit: "角色" }));
  return stats;
}
function ProjectListView({ state: s }) {
  const creating = s.creating;
  const filtering = s.projects.length > 8;
  const query = s.filter ?? "";
  const shown = filtering ? s.projects.filter((p) => projectMatches(p, query)) : s.projects;
  const pendingBooks = s.projects.filter((p) => (p.pendingProposals ?? 0) > 0);
  const pendingTotal = pendingBooks.reduce((sum, p) => sum + (p.pendingProposals ?? 0), 0);
  return h(
    "div",
    { style: stackStyle(space.lg) },
    // ── 全局提案待批横幅 ──
    !s.loading && pendingTotal > 0 ? Card(
      { tone: "warn", pad: space.md },
      h(
        "div",
        { style: { display: "flex", alignItems: "center", gap: space.sm } },
        Ico("receipt", { size: 16 }),
        h(
          "div",
          { style: { flex: "1 1 auto", minWidth: 0 } },
          h(
            "div",
            { style: { fontWeight: weight.semibold, fontSize: font.body } },
            `您有 ${pendingTotal} 个提案待批准${pendingBooks.length > 1 ? `（${pendingBooks.length} 本书）` : ""}`
          ),
          h(
            "div",
            { style: { ...hintStyle, fontSize: font.caption, marginTop: 2 } },
            `${pendingBooks.map((p) => p.title || p.name).join("、")} · 点进去逐条应用（应用是您本人主权动作）`
          )
        ),
        // 跳进第一本有待批的书的提案 tab（多本时停在第一本；轻，不做切换器）
        Btn({ variant: "primary", size: "sm", action: "goto-proposals", id: pendingBooks[0].name }, "去处理")
      )
    ) : null,
    // ── 创建 ──
    Card(
      { tone: "inset", pad: space.md },
      h(
        "div",
        { style: { display: "flex", gap: space.sm } },
        h("input", {
          // 非受控（defaultValue + key）：每键只进 state 不重渲染；
          // 创建成功后 panel bump titleReset，key 变化即清空输入框。
          key: `title-${s.titleReset ?? 0}`,
          "data-field": "title",
          defaultValue: s.title,
          placeholder: "新书书名…",
          "aria-label": "新书书名",
          style: { ...inputStyle, flex: "1 1 auto" }
        }),
        Btn({ variant: "primary", action: "create", disabled: creating }, creating ? "创建中…" : "创建")
      ),
      // 开书时收集每章字数（用户 2026-10-20）：选填。留空＝不设，写章按平台口径
      // 或插件默认放行；设了就以它为准，之后建的所有章的门禁都照它判。
      h(
        "div",
        { style: { display: "flex", alignItems: "center", gap: space.sm, marginTop: space.sm } },
        h("input", {
          key: `chars-${s.titleReset ?? 0}`,
          "data-field": "new-chars",
          defaultValue: s.newChars ?? "",
          placeholder: "每章字数（选填，如 2500-3500）",
          "aria-label": "新书每章字数区间",
          style: { ...inputStyle, flex: "1 1 auto", maxWidth: "220px" }
        }),
        h(
          "span",
          { style: { ...hintStyle, fontSize: font.caption } },
          "不设则按投放平台/插件默认口径"
        )
      ),
      h(
        "div",
        { style: { display: "flex", alignItems: "center", gap: space.sm, marginTop: space.sm } },
        Btn({ variant: "ghost", size: "sm", action: "refresh-projects" }, Ico("refresh", { size: 13 }), "刷新"),
        Btn({ variant: "ghost", size: "sm", action: "import-file" }, Ico("upload", { size: 13 }), "导入本地")
      )
    ),
    s.error ? Feedback({ tone: "err" }, s.error) : null,
    s.notice ? Feedback({ tone: "ok" }, s.notice) : null,
    // 会话过滤空、回落显示全部时的说明（0.13.2：宿主 slot 会话标识与书写入的 id 不同源）
    s.sessionFallback === true ? h(
      "div",
      { style: { ...hintStyle, fontSize: font.caption, marginBottom: space.sm } },
      `本会话名下暂时没有匹配到书，先显示全部 ${s.projects.length} 本 —— 书都能正常打开；新建的书会归属到本会话。`
    ) : null,
    // ── 列表 ──
    s.loading ? h("div", { style: hintStyle }, "加载中…") : s.projects.length === 0 ? Empty({
      icon: Ico("forge", { size: 26 }),
      title: "本会话还没有项目",
      hint: "输入书名创建一个；或在会话里让 AI 调 novel_project init —— 书建好后会自动出现在这里。"
    }) : h(
      "div",
      { style: stackStyle(space.md) },
      filtering ? h(
        "div",
        { style: stackStyle(space.xs) },
        h("input", {
          "data-field": "project-filter",
          value: s.filter ?? "",
          placeholder: "筛选：书名 / 题材…",
          "aria-label": "筛选书目",
          style: inputStyle
        }),
        h(
          "div",
          { style: { ...hintStyle, fontSize: font.caption } },
          `${shown.length}/${s.projects.length} 本`
        )
      ) : null,
      shown.length === 0 ? Empty({ icon: "·", title: "没有匹配的书", hint: "换个关键词，或清空筛选框。" }) : null,
      ...shown.map((p) => h(
        "div",
        {
          key: p.name,
          style: { ...card(), padding: 0, overflow: "hidden", display: "flex", flexDirection: "column" }
        },
        h(
          "div",
          { style: { display: "flex", minWidth: 0 } },
          // 书脊：3px 竖条标示卡片边界。1.10.0 从中调金改为低饱和色标
          // ——金色收敛到「主按钮 / tab 选中 / 状态徽标」，书卡不再每张都亮。
          h("div", { style: { flex: "none", width: "3px", background: tint(color.accent, 42), borderRadius: "2px" } }),
          h(
            "div",
            { style: { flex: "1 1 auto", minWidth: 0, padding: `${space.lg}px` } },
            // 标题行：整块可点（button 才能进 Tab 序 / 被读屏读到 / 回车触发）
            // `...TAP` 给它悬停/按下反馈 —— 交互态只能来自 css.js
            h(
              "button",
              {
                ...TAP,
                "data-action": "open",
                "data-id": p.name,
                style: {
                  display: "block",
                  width: "100%",
                  textAlign: "left",
                  cursor: "pointer",
                  // 热区只向上/左/右扩：底部若也负边距，会把下面的标签行
                  // 拉上来贴住按钮的 hover 高亮背景（0.13.1 用户实测重叠）。
                  padding: `${space.xs}px ${space.sm}px 0`,
                  margin: `-${space.xs}px -${space.sm}px 0`,
                  borderRadius: "8px",
                  border: "none",
                  font: "inherit",
                  color: "inherit"
                }
              },
              h(
                "div",
                { style: { display: "flex", alignItems: "center", gap: space.sm } },
                h("span", {
                  style: {
                    fontWeight: weight.semibold,
                    fontSize: font.lead,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap"
                  }
                }, p.title || p.name),
                p.style?.built ? Chip({ tone: "ok" }, "有基线") : null,
                // 提案要点进某本才看得见待批——书卡上直接给个数字徽标，
                // 不滚到顶部横幅也能一眼看出「这本有待处理」。
                (p.pendingProposals ?? 0) > 0 ? Chip({ tone: "warn" }, `待批提案 ${p.pendingProposals}`) : null,
                // 方向4：同名书在多工作区根下有多份——面板显示的是 cwd 那份，别让用户
                // 以为「只有一本」。点开/改名/删除都只作用于当前显示的这一份。
                p.duplicates > 0 ? Chip({ tone: "warn" }, `同名书另有 ${p.duplicates} 份`) : null
              )
            ),
            h(
              "div",
              { style: { display: "flex", gap: space.xs, marginTop: space.xs } },
              p.genre ? Chip({}, genreLabel(p.genre)) : null,
              p.maxChapter ? Chip({}, `写到第 ${p.maxChapter} 章`) : null
            ),
            h("div", { style: { marginTop: space.md } }, StageRail({ stage: p.stage })),
            statsOf(p).length > 0 ? h("div", { style: { display: "flex", flexWrap: "wrap", gap: `${space.xs}px ${space.lg}px`, marginTop: space.md } }, ...statsOf(p)) : null,
            h(
              "div",
              { style: { display: "flex", alignItems: "center", gap: space.xs, marginTop: space.md } },
              Btn({ variant: "ghost", size: "sm", action: "goto-lorebook", id: p.name }, Ico("book", { size: 13 }), "世界书"),
              Btn({ variant: "ghost", size: "sm", action: "rename-open", id: p.name }, Ico("edit", { size: 13 }), "改名"),
              Btn({ variant: "ghost", size: "sm", action: "clone-open", id: p.name }, Ico("copy", { size: 13 }), "克隆"),
              h("span", { style: { flex: "1 1 auto" } }),
              Btn({ variant: "danger", size: "sm", action: "list-delete", id: p.name }, Ico("trash", { size: 13 }), "删除")
            ),
            // 列表内联改名（目录名=id 不动，只改标题）
            s.rename && s.rename.id === p.name ? h(
              "div",
              { style: { display: "flex", gap: space.sm, marginTop: space.sm } },
              h("input", {
                "data-field": "rename-value",
                value: s.rename.value,
                placeholder: "新书名…",
                "aria-label": "新书名",
                style: { ...inputStyle, flex: "1 1 auto" }
              }),
              Btn(
                { variant: "primary", action: "rename-confirm", disabled: s.renaming },
                s.renaming ? "保存中…" : "确定"
              ),
              Btn({ action: "rename-cancel" }, "取消")
            ) : null,
            // 克隆为模板（老书连章节带资产复制成新书；目录名是稳定身份，必填）
            s.clone && s.clone.id === p.name ? h(
              "div",
              { style: { display: "flex", gap: space.sm, marginTop: space.sm } },
              h("input", {
                "data-field": "clone-value",
                value: s.clone.value,
                placeholder: "新书目录名（如：示例书-模板）",
                "aria-label": "新书目录名",
                style: { ...inputStyle, flex: "1 1 auto" }
              }),
              Btn(
                { variant: "primary", action: "clone-confirm", disabled: s.cloning },
                s.cloning ? "克隆中…" : "克隆"
              ),
              Btn({ action: "clone-cancel" }, "取消")
            ) : null,
            // 删除二次确认（误触可取消）
            s.listDeleteId === p.name ? h(
              "div",
              {
                style: {
                  display: "flex",
                  alignItems: "center",
                  gap: space.sm,
                  marginTop: space.sm,
                  padding: `${space.sm}px ${space.md}px`,
                  borderRadius: "8px",
                  background: tint(color.danger, 10)
                }
              },
              h("span", { style: { fontSize: font.small, color: color.danger } }, "删除这本书？"),
              h("span", { style: { flex: "1 1 auto" } }),
              Btn({
                variant: "danger",
                action: "list-delete",
                id: p.name,
                disabled: s.listDeleting
              }, s.listDeleting ? "删除中…" : "确认删除"),
              Btn({ action: "list-delete-cancel", disabled: s.listDeleting }, "取消")
            ) : null
          )
        )
      ))
    ),
    // ── 未归属的旧书（0.5.0 之前的书没有会话戳）──
    s.unclaimed && s.unclaimed.length > 0 ? Card(
      { tone: "inset", pad: space.md },
      Section(
        {
          icon: Ico("layers", { size: 13 }),
          title: `未归属的书（${s.unclaimed.length}）`,
          right: Btn({ size: "sm", action: "claim" }, "全部认领")
        },
        h(
          "div",
          { style: { ...hintStyle, fontSize: font.caption } },
          "这些书建在会话归属功能之前。认领后归本会话，之后才会出现在上面的列表里。"
        ),
        h(
          "div",
          { style: stackStyle(space.xs) },
          ...s.unclaimed.map((p) => h(
            "div",
            {
              key: p.name,
              style: { display: "flex", alignItems: "center", gap: space.sm }
            },
            h("span", {
              style: {
                flex: "1 1 auto",
                minWidth: 0,
                fontSize: font.small,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap"
              }
            }, p.title || p.name),
            Btn({ variant: "ghost", size: "sm", action: "claim", id: p.name, disabled: s.busy }, "认领")
          ))
        )
      )
    ) : null,
    h(
      "p",
      { style: footerStyle },
      "列表只显示本会话创建或参与过的项目；写作、门禁、审计都在会话里由 novel_* 工具驱动。"
    )
  );
}

// src/client/views/chapters.js
function ChapterListView({ state: s }) {
  const pb = s.playback ?? { status: "idle", currentNo: null };
  if (s.chapterListLoading) return h("div", { style: hintStyle }, "章节目录加载中…");
  if (!s.chapterList.length) {
    return Empty({
      icon: Ico("headphones", { size: 26 }),
      title: "这本书还没有章节",
      hint: "在会话里让 AI 调 novel_write_chapter 开写，写完这里就会出现目录，可以朗读与连播。",
      action: [Btn({ size: "sm", action: "back" }, "← 返回写作台")]
    });
  }
  const firstNo = s.chapterList[0].no;
  const playing = pb.status === "playing";
  const paused = pb.status === "paused";
  const startNo = pb.currentNo ?? firstNo;
  const totalChars = s.chapterList.reduce((sum, c) => sum + (c.chars ?? 0), 0);
  const controls = Card(
    { tone: playing || paused ? "accent" : "plain", pad: space.md },
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm } },
      !playing && !paused ? Btn({ variant: "primary", size: "sm", action: "play-from", id: startNo }, `▶ 从第 ${startNo} 章开始听`) : playing ? Btn({ variant: "primary", size: "sm", action: "playback-pause" }, "⏸ 暂停") : Btn({ variant: "primary", size: "sm", action: "playback-resume" }, "▶ 继续"),
      Btn({ variant: "ghost", size: "sm", action: "playback-stop", disabled: !playing && !paused }, "⏹ 停止"),
      h("span", { style: { flex: "1 1 auto" } }),
      Stat({ icon: Ico("page", { size: 12 }), value: s.chapterList.length, unit: "章" }),
      Stat({ icon: "·", value: totalChars.toLocaleString(), unit: "字" })
    ),
    h(
      "div",
      {
        role: "status",
        // 「正在读第几章」是异步变化，读屏要能听到
        style: { ...hintStyle, fontSize: font.caption, marginTop: space.sm }
      },
      playing || paused ? `正在读：第 ${pb.currentNo} 章${paused ? "（已暂停）" : ""}` : "读完一章自动接下一章；章号有缺口会跳到下一个存在的章。"
    )
  );
  const reader = s.reader ? h(
    "div",
    { key: "reader", style: { display: "contents" } },
    Card(
      { tone: "accent", pad: space.md },
      h(
        "div",
        { style: { display: "flex", alignItems: "center", gap: space.sm } },
        h("span", {
          style: { flex: "1 1 auto", minWidth: 0, fontWeight: weight.semibold, fontSize: font.small, display: "inline-flex", alignItems: "center", gap: "6px" }
        }, Ico("book", { size: 14 }), `第 ${s.reader.no} 章 · ${s.reader.title}`),
        Btn({ variant: "secondary", size: "sm", action: "play-from", id: s.reader.no, title: `从第 ${s.reader.no} 章开始听` }, "▶ 朗读本章"),
        Btn({ variant: "ghost", size: "sm", action: "close-reader", title: "收起阅读器", ariaLabel: "收起阅读器" }, "✕")
      ),
      h("div", {
        style: {
          marginTop: space.sm,
          maxHeight: "420px",
          overflowY: "auto",
          fontSize: font.small,
          lineHeight: 1.85,
          whiteSpace: "pre-wrap",
          color: color.text
        }
      }, s.reader.loading ? "正文加载中…" : s.reader.text || "（本章正文为空）")
    )
  ) : null;
  const rows = s.chapterList.flatMap((c) => {
    const isCurrent = pb.currentNo === c.no && (playing || paused);
    const row = h(
      "div",
      {
        key: c.no,
        style: {
          display: "flex",
          alignItems: "center",
          gap: space.sm,
          padding: `${space.sm}px ${space.md}px`,
          borderRadius: "8px",
          background: isCurrent ? tint(color.accent, 10) : color.surface1,
          border: `1px solid ${isCurrent ? tint(color.accent, 32) : color.border2}`,
          // 长书目（几百章）跳过视口外的行不渲染内容——窄栏里滑目录不再整页卡
          contentVisibility: "auto",
          containIntrinsicSize: "auto 44px"
        }
      },
      h("span", {
        style: {
          flex: "none",
          width: "30px",
          fontFamily: color.mono,
          fontSize: font.caption,
          color: isCurrent ? color.accent : color.textDim,
          fontWeight: isCurrent ? weight.bold : weight.normal
        }
      }, String(c.no)),
      h("span", {
        style: {
          flex: "1 1 auto",
          minWidth: 0,
          fontSize: font.small,
          fontWeight: isCurrent ? weight.semibold : weight.normal,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap"
        }
      }, c.title || `第 ${c.no} 章`),
      isCurrent && playing ? Chip({ tone: "accent" }, "♪ 播报中") : null,
      c.version > 1 ? Chip({}, `v${c.version}`) : null,
      h("span", { style: { ...hintStyle, fontSize: font.caption, whiteSpace: "nowrap" } }, `${c.chars ?? 0} 字`),
      Btn({ variant: "ghost", size: "sm", action: "read-chapter", id: c.no, title: `阅读第 ${c.no} 章`, ariaLabel: `阅读第 ${c.no} 章` }, "📖"),
      Btn({ variant: "ghost", size: "sm", action: "play-from", id: c.no, title: `从第 ${c.no} 章开始听`, ariaLabel: `从第 ${c.no} 章开始听` }, "▶")
    );
    return s.reader?.no === c.no ? [row, reader] : [row];
  });
  return h(
    "div",
    { style: stackStyle(space.md) },
    controls,
    s.error ? Feedback({ tone: "err" }, s.error) : null,
    h("div", { style: stackStyle(space.xs) }, ...rows)
  );
}

// src/client/views/overview.js
var preStyle = {
  margin: 0,
  whiteSpace: "pre-wrap",
  wordBreak: "break-word",
  fontSize: font.small,
  lineHeight: 1.8
};
function factLine(f) {
  return h(
    "div",
    {
      style: {
        display: "flex",
        alignItems: "baseline",
        gap: space.xs,
        fontSize: font.small,
        padding: "1px 0"
      }
    },
    h("span", { style: { color: color.text2, fontWeight: weight.medium } }, f.entity ?? "？"),
    h("span", { style: { color: color.textDim, fontSize: font.caption } }, f.key ?? "？"),
    h("span", { style: { color: color.textDim, fontSize: font.caption } }, "→"),
    h("span", { style: { flex: "1 1 auto", minWidth: 0, wordBreak: "break-word" } }, f.value ?? "？")
  );
}
function ProjectOverviewView({ state: s }) {
  const el = s.elements;
  if (s.elementsLoading) return h("div", { style: hintStyle }, "要素加载中…");
  if (!el) {
    return Empty({
      icon: Ico("book", { size: 22 }),
      title: "要素没读出来",
      hint: "可能这本书刚建、还没有任何沉淀文件。点上方「刷新」重试一次。"
    });
  }
  const meta = el.meta ?? {};
  const facts = Array.isArray(el.facts) ? el.facts : [];
  const foreshadows = Array.isArray(el.foreshadows) ? el.foreshadows : [];
  const relations = Array.isArray(el.relations) ? el.relations : [];
  const arcs = Array.isArray(el.arcs) ? el.arcs : [];
  const pledges = Array.isArray(el.pledges) ? el.pledges : [];
  const cognition = Array.isArray(el.cognition) ? el.cognition : [];
  const ladders = Array.isArray(el.ladders) ? el.ladders : [];
  const chars = Array.isArray(el.characters) ? el.characters : [];
  const castNames = (meta.cast ?? []).map((c) => typeof c === "string" ? c : c?.name).filter(Boolean);
  const outlineCount = el.outline?.chapterOutlines?.length ?? 0;
  const writtenMax = (s.chapterList ?? []).reduce((m, c) => Math.max(m, c.no ?? 0), 0);
  const fmtDate = (iso) => {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    return d.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });
  };
  const profile = Card(
    { tone: "plain" },
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm, flexWrap: "wrap" } },
      h("span", { style: { fontWeight: weight.semibold, fontSize: font.lead } }, meta.title || s.selected),
      meta.genre ? Chip({ tone: "neutral" }, genreLabel(meta.genre)) : null,
      meta.stage ? Chip({ tone: "accent" }, String(meta.stage)) : null
    ),
    h(
      "div",
      { style: { ...stackStyle(space.xs), marginTop: space.md } },
      KV({ k: "创建" }, fmtDate(meta.createdAt)),
      KV({ k: "更新" }, fmtDate(meta.updatedAt)),
      KV({ k: "角色" }, castNames.length ? castNames.join("、") : "—")
    ),
    meta.logline ? h("div", {
      style: {
        marginTop: space.md,
        padding: `${space.sm}px ${space.md}px`,
        borderLeft: `2px solid ${tint(color.accent, 55)}`,
        borderRadius: "0 6px 6px 0",
        background: tint(color.accent, 6),
        fontSize: font.small,
        color: color.text2,
        lineHeight: 1.7
      }
    }, meta.logline) : null
  );
  const tiles = Card(
    { tone: "inset", pad: space.md },
    h(
      "div",
      { style: { display: "flex", flexWrap: "wrap", gap: `${space.sm}px ${space.sm}px` } },
      StatTile({ icon: Ico("map", { size: 13 }), value: el.outline?.full ? "有" : "无", label: "大纲", tone: el.outline?.full ? "ok" : "warn", size: "sm" }),
      StatTile({ icon: Ico("page", { size: 13 }), value: outlineCount, label: "细纲", size: "sm" }),
      StatTile({ icon: Ico("users", { size: 13 }), value: chars.length, label: "角色卡", size: "sm" }),
      StatTile({ icon: Ico("book", { size: 13 }), value: el.worldbookCount ?? 0, label: "世界书", size: "sm" }),
      StatTile({ icon: Ico("layers", { size: 13 }), value: el.glossaryCount ?? 0, label: "术语", size: "sm" }),
      StatTile({ icon: Ico("receipt", { size: 13 }), value: facts.length, label: "台账", size: "sm" }),
      StatTile({ icon: Ico("thread", { size: 13 }), value: foreshadows.length, label: "伏笔", size: "sm" }),
      StatTile({ icon: Ico("globe", { size: 13 }), value: relations.length, label: "关系", size: "sm" }),
      StatTile({ icon: Ico("pulse", { size: 13 }), value: arcs.length, label: "弧线", size: "sm" }),
      StatTile({ icon: Ico("pen", { size: 13 }), value: pledges.length, label: "契约", size: "sm" }),
      StatTile({ icon: Ico("sparkle", { size: 13 }), value: cognition.length, label: "认知", size: "sm" }),
      StatTile({ icon: Ico("layers", { size: 13 }), value: ladders.length, label: "阶梯", size: "sm" })
    )
  );
  const outlineBlock = el.outline?.full ? Fold(
    { title: h("span", { style: { display: "inline-flex", alignItems: "center", gap: "6px" } }, Ico("book", { size: 13 }), "全书大纲"), open: false },
    h("div", { style: preStyle }, el.outline.full)
  ) : Empty({ icon: Ico("map", { size: 13 }), title: "还没有全书大纲", hint: "在会话里让 AI 调 novel_outline 生成，生成后这里会显示全文。" });
  const castBlock = chars.length > 0 ? h(
    "div",
    { style: stackStyle(space.xs) },
    ...chars.map((c) => Fold({ title: h("span", { style: { display: "inline-flex", alignItems: "center", gap: "6px" } }, Ico("users", { size: 13 }), c.name) }, h("div", { style: preStyle }, c.text || "（空卡）")))
  ) : Empty({
    icon: Ico("users", { size: 22 }),
    title: "还没有角色卡",
    hint: "在会话里让 AI 调 novel_cast 生成。" + (castNames.length ? `已登记但无卡的角色：${castNames.join("、")}` : "")
  });
  const settingHas = (el.worldbookCount ?? 0) + (el.glossaryCount ?? 0) > 0;
  const settingBlock = settingHas ? Card(
    { tone: "inset", pad: space.md },
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm, flexWrap: "wrap" } },
      h(
        "span",
        { style: { ...hintStyle, fontSize: font.small, flex: "1 1 240px", minWidth: 0 } },
        `已沉淀 ${el.worldbookCount ?? 0} 条世界书 · ${el.glossaryCount ?? 0} 条术语。设定越细，写章越不容易崩人物与地名。`
      ),
      Btn({ variant: "ghost", size: "sm", action: "goto-lorebook", id: s.selected }, Ico("book", { size: 13 }), "去世界书")
    )
  ) : Empty({ icon: Ico("globe", { size: 22 }), title: "设定还是空的", hint: "在会话里让 AI 调 novel_world 沉淀世界观；也可以在「世界书」里手动加。" });
  const byChapter = /* @__PURE__ */ new Map();
  for (const f of facts) {
    const no = f.chapter ?? 0;
    if (!byChapter.has(no)) byChapter.set(no, []);
    byChapter.get(no).push(f);
  }
  const chaptersSorted = [...byChapter.keys()].sort((a, b) => a - b);
  const timelineBlock = chaptersSorted.length > 0 ? Fold(
    { title: h("span", { style: { display: "inline-flex", alignItems: "center", gap: "6px" } }, Ico("clock", { size: 13 }), `事实时间线（${facts.length} 条 / ${chaptersSorted.length} 章）`), open: facts.length <= 24 },
    h(
      "div",
      { style: stackStyle(0) },
      ...chaptersSorted.map((no, gi) => h(
        "div",
        {
          key: no,
          style: {
            display: "flex",
            gap: space.md,
            minWidth: 0,
            // 时间线一开可能上百章的账；视口外的分组不渲染内容
            contentVisibility: "auto",
            containIntrinsicSize: "auto 96px"
          }
        },
        // 左：竖轴（圆点 + 连线；最后一节不画线）
        h(
          "div",
          {
            style: {
              flex: "none",
              width: "10px",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              paddingTop: "5px"
            }
          },
          h("span", {
            style: {
              width: "6px",
              height: "6px",
              borderRadius: "50%",
              background: no === 0 ? color.textDim : color.accent,
              flex: "none"
            }
          }),
          gi < chaptersSorted.length - 1 ? h("span", { style: { flex: "1 1 auto", width: "1px", background: color.border2, minHeight: "8px" } }) : null
        ),
        // 右：章标签 + 该章全部事实
        h(
          "div",
          { style: { flex: "1 1 auto", minWidth: 0, paddingBottom: space.md } },
          h(
            "div",
            { style: { fontSize: font.caption, color: color.text3, marginBottom: "2px" } },
            no > 0 ? `第 ${no} 章` : "未定章"
          ),
          ...(byChapter.get(no) ?? []).map((f, i) => h("div", { key: i }, factLine(f)))
        )
      ))
    )
  ) : Empty({
    icon: "⏳",
    title: "账本还是空的",
    hint: "开始写章后，novel_write_chapter 会自动把状态变化记进时间线（谁在哪章变成了什么）。"
  });
  const foreshadowBlock = foreshadows.length > 0 ? Fold(
    { title: h("span", { style: { display: "inline-flex", alignItems: "center", gap: "6px" } }, Ico("thread", { size: 13 }), `伏笔（${foreshadows.length} 个）`) },
    h(
      "div",
      { style: stackStyle(space.sm) },
      ...foreshadows.map((f, i) => {
        const paid = Number.isInteger(f.payoffChapter);
        const overdue = !paid && Number.isInteger(f.plan) && writtenMax > f.plan;
        return h(
          "div",
          {
            key: i,
            style: {
              display: "flex",
              flexDirection: "column",
              gap: "2px",
              paddingBottom: space.sm,
              borderBottom: i < foreshadows.length - 1 ? `1px solid ${color.border1}` : "none"
            }
          },
          h(
            "div",
            { style: { display: "flex", alignItems: "center", gap: space.sm, flexWrap: "wrap" } },
            Mono({}, f.id ?? "？"),
            Chip(
              { tone: paid ? "ok" : overdue ? "warn" : "neutral" },
              paid ? `已回收·第 ${f.payoffChapter} 章` : overdue ? `超期·计划第 ${f.plan} 章` : `未回收·计划第 ${f.plan ?? "？"} 章`
            ),
            h("span", { style: { ...hintStyle, fontSize: font.caption } }, `第 ${f.chapter ?? "？"} 章埋`)
          ),
          f.setup ? h("div", { style: { ...preStyle, fontSize: font.caption, color: color.text2 } }, f.setup) : null
        );
      })
    )
  ) : null;
  const ledgerSub = [];
  if (relations.length > 0) {
    ledgerSub.push(Fold(
      { title: h("span", { style: { display: "inline-flex", alignItems: "center", gap: "6px" } }, Ico("globe", { size: 13 }), `关系（${relations.length} 条）`) },
      h(
        "div",
        { style: stackStyle(space.xs) },
        ...relations.map((r, i) => h(
          "div",
          { key: i, style: { display: "flex", gap: space.sm, flexWrap: "wrap", fontSize: font.small, alignItems: "baseline" } },
          Chip({ tone: "neutral" }, `${r.a ?? "？"}${r.relation ? "·" + r.relation : ""}·${r.b ?? "？"}`),
          r.value ?? "" ? h("span", { style: { color: color.text2 } }, r.value) : null,
          h("span", { style: hintStyle }, `第 ${r.chapter ?? "？"} 章`)
        ))
      )
    ));
  }
  if (arcs.length > 0) {
    ledgerSub.push(Fold(
      { title: h("span", { style: { display: "inline-flex", alignItems: "center", gap: "6px" } }, Ico("pulse", { size: 13 }), `弧线（${arcs.length} 条）`) },
      h(
        "div",
        { style: stackStyle(space.xs) },
        ...arcs.map((a, i) => h(
          "div",
          { key: i, style: { display: "flex", gap: space.sm, flexWrap: "wrap", fontSize: font.small, alignItems: "baseline" } },
          Chip({ tone: "accent" }, a.character ?? "？"),
          h("span", { style: { color: color.text2 } }, `${a.dimension ?? ""} ${a.value ?? ""}`.trim()),
          a.trend ? h("span", { style: hintStyle }, a.trend) : null,
          h("span", { style: hintStyle }, `第 ${a.chapter ?? "？"} 章`)
        ))
      )
    ));
  }
  if (pledges.length > 0) {
    ledgerSub.push(Fold(
      { title: h("span", { style: { display: "inline-flex", alignItems: "center", gap: "6px" } }, Ico("pen", { size: 13 }), `叙事契约（${pledges.length} 条）`) },
      h(
        "div",
        { style: stackStyle(space.xs) },
        ...pledges.map((pg, i) => {
          const st = pg.status ?? "open";
          const tone = st === "kept" || st === "revealed" ? "ok" : st === "broken" ? "danger" : st === "expired" ? "warn" : "neutral";
          return h(
            "div",
            { key: i, style: { display: "flex", gap: space.sm, flexWrap: "wrap", fontSize: font.small, alignItems: "baseline" } },
            Chip({ tone }, st),
            h("span", null, pg.statement || pg.subject || pg.id || "？"),
            Number.isInteger(pg.deadlineChapter) ? h("span", { style: hintStyle }, `到期第 ${pg.deadlineChapter} 章`) : null
          );
        })
      )
    ));
  }
  if (cognition.length > 0) {
    ledgerSub.push(Fold(
      { title: h("span", { style: { display: "inline-flex", alignItems: "center", gap: "6px" } }, Ico("sparkle", { size: 13 }), `认知（${cognition.length} 条）`) },
      h(
        "div",
        { style: stackStyle(space.xs) },
        ...cognition.map((c, i) => h(
          "div",
          { key: i, style: { fontSize: font.small, color: color.text2 } },
          `${c.subject ?? "？"} ${c.verb === "doesNotKnow" ? "不知道" : "知道"}「${c.info ?? "？"}」${Number.isInteger(c.chapter) ? `（第 ${c.chapter} 章）` : ""}`
        ))
      )
    ));
  }
  const ledgerBlock = ledgerSub.length > 0 ? h("div", { style: stackStyle(space.md) }, ...ledgerSub) : null;
  const ladderBlock = ladders.length > 0 ? h(
    "div",
    { style: stackStyle(space.md) },
    ...ladders.map((l) => h(
      "div",
      { key: l.id ?? l.name, style: stackStyle(space.xs) },
      h("div", { style: { fontSize: font.small, fontWeight: weight.medium } }, l.name ?? "？"),
      ...(l.rungs ?? []).slice().sort((a, b) => (a.chapter ?? 0) - (b.chapter ?? 0)).map((r, i) => {
        const done = Number.isInteger(r.reached);
        return h(
          "div",
          { key: i, style: { display: "flex", gap: space.sm, flexWrap: "wrap", fontSize: font.small, alignItems: "baseline" } },
          Chip({ tone: done ? "ok" : "neutral" }, done ? `✓ 第 ${r.reached} 章达标` : "未达标"),
          h("span", null, r.label || `第 ${r.chapter} 章级`),
          Number.isInteger(r.chapter) ? h("span", { style: hintStyle }, `第 ${r.chapter} 章前该到`) : null,
          r.check ? h("span", { style: hintStyle }, r.check) : null
        );
      })
    ))
  ) : null;
  const inj = s.injection ?? null;
  const injDefaultNo = Number.isFinite(inj?.defaultChapter) ? inj.defaultChapter : writtenMax + 1;
  const injChapterValue = s.injectionChapter !== void 0 && s.injectionChapter !== null && String(s.injectionChapter) !== "" ? String(s.injectionChapter) : String(injDefaultNo);
  const injectionBlock = h(
    "div",
    { style: stackStyle(space.md) },
    Card(
      { tone: "plain", pad: space.md },
      h(
        "div",
        { style: { display: "flex", alignItems: "center", gap: space.sm, flexWrap: "wrap" } },
        h(
          "label",
          { style: { display: "flex", alignItems: "center", gap: space.xs, fontSize: font.small, color: color.text3 } },
          "章号",
          h("input", {
            "data-field": "injection-chapter",
            type: "number",
            min: 1,
            value: injChapterValue,
            style: { ...inputStyle, width: "72px" }
          })
        ),
        Btn(
          { variant: "primary", action: "load-injection", disabled: s.injectionLoading === true },
          s.injectionLoading ? "读取中…" : "预览注入内容"
        ),
        h(
          "span",
          { style: { ...hintStyle, fontSize: font.caption } },
          "按 novel_briefing 同一实现组装；不写盘、不调模型。留空默认最新已写章 + 1。"
        )
      ),
      s.injectionError ? h("div", { style: { marginTop: space.sm, fontSize: font.small, color: color.danger, lineHeight: 1.7 } }, `注入预览读取失败：${s.injectionError}`) : null
    ),
    inj ? (() => {
      const budget = inj.budget ?? null;
      const total = Number.isFinite(inj.totalChars) ? inj.totalChars : 0;
      const cap = budget && Number.isFinite(budget.packBudget) && Number.isFinite(budget.appendBudget) ? budget.packBudget + budget.appendBudget : null;
      const pct = cap && cap > 0 ? Math.min(100, Math.round(total / cap * 100)) : null;
      return Card(
        { tone: "plain", pad: space.md },
        h(
          "div",
          { style: stackStyle(space.sm) },
          h(
            "div",
            { style: { display: "flex", flexWrap: "wrap", gap: space.xs, alignItems: "center" } },
            Chip({ tone: "accent" }, `第 ${inj.chapter} 章`),
            Chip({ tone: "neutral" }, `合计 ${total} 字`),
            budget ? Chip({ tone: "neutral" }, `核心包 ${budget.pack}/${budget.packBudget}`) : null,
            budget ? Chip({ tone: "neutral" }, `追加段 ${budget.append}/${budget.appendBudget}`) : null,
            inj.tokens ? Chip({ tone: "neutral" }, `约 ${inj.tokens.approx} tokens`) : null
          ),
          pct !== null ? h(
            "div",
            { style: { height: "6px", borderRadius: "3px", background: tint(color.text3, 18), overflow: "hidden" } },
            h("div", { style: { width: `${pct}%`, height: "100%", background: pct >= 95 ? color.danger : color.accent } })
          ) : null,
          inj.tokens?.note ? h("div", { style: { ...hintStyle, fontSize: font.caption } }, inj.tokens.note) : null,
          (inj.dropped ?? []).length > 0 ? h(
            "div",
            { style: { fontSize: font.caption, color: color.warn, lineHeight: 1.7 } },
            `预算丢弃 ${inj.dropped.length} 块：${inj.dropped.join("、")}——这些块本次写作看不到（内容仍在源文件里）。`
          ) : h("div", { style: { fontSize: font.caption, color: color.text3 } }, "预算：所有块都进了上下文，没有丢弃。"),
          (inj.truncated ?? []).length > 0 ? h(
            "div",
            { style: { fontSize: font.caption, color: color.warn, lineHeight: 1.7 } },
            `被截断 ${inj.truncated.length} 块：${inj.truncated.map((t) => `${t.name}（${t.original}→${t.kept} 字）`).join("、")}`
          ) : null,
          (inj.conflicts ?? []).length > 0 ? h(
            "div",
            { style: { fontSize: font.caption, color: color.warn, lineHeight: 1.7 } },
            `设定冲突裁决 ${inj.conflicts.length} 处：${inj.conflicts.map((c) => `${c.loser} 与 ${c.winner}`).join("；")}`
          ) : null,
          (inj.warnings ?? []).length > 0 ? h(
            "div",
            { style: stackStyle(space.xs) },
            ...inj.warnings.map((w, i) => h("div", { key: i, style: { fontSize: font.caption, color: color.warn, lineHeight: 1.7 } }, `⚠ ${w}`))
          ) : null,
          (inj.sections ?? []).length > 0 ? Fold(
            { title: h("span", { style: { display: "inline-flex", alignItems: "center", gap: "6px" } }, Ico("layers", { size: 13 }), `分段（${inj.sections.length} 段）`) },
            h(
              "div",
              { style: stackStyle(2) },
              ...inj.sections.map((sec, i) => h(
                "div",
                {
                  key: i,
                  style: { display: "flex", justifyContent: "space-between", gap: space.sm, fontSize: font.small, color: color.text2 }
                },
                h("span", { style: { minWidth: 0, wordBreak: "break-word" } }, sec.name),
                h("span", { style: hintStyle }, `${sec.chars} 字`)
              ))
            )
          ) : null,
          h(
            "details",
            { style: { marginTop: space.xs } },
            h("summary", { style: { cursor: "pointer", fontSize: font.small, color: color.accent } }, "查看注入全文（模型实际收到的文字）"),
            h("div", {
              style: {
                ...preStyle,
                marginTop: space.sm,
                padding: space.sm,
                borderRadius: "6px",
                background: tint(color.text3, 6),
                maxHeight: "420px",
                overflow: "auto"
              }
            }, inj.rendered || "（空）")
          )
        )
      );
    })() : Empty({
      icon: Ico("layers", { size: 22 }),
      title: "还没预览过注入内容",
      hint: "点「预览注入内容」，看模型写这一章时实际收到的上下文包里有什么、用了多少预算。"
    })
  );
  return h(
    "div",
    { style: stackStyle(space.xl) },
    Section({ icon: Ico("book", { size: 13 }), title: "档案" }, profile, tiles),
    Section({ icon: Ico("map", { size: 13 }), title: "大纲" }, outlineBlock),
    Section({ icon: Ico("users", { size: 13 }), title: "角色卡" }, castBlock),
    Section({ icon: Ico("globe", { size: 13 }), title: "设定" }, settingBlock),
    Section({ icon: Ico("clock", { size: 13 }), title: "时间线 · 账本" }, timelineBlock, ledgerBlock),
    foreshadowBlock ? Section({ icon: Ico("thread", { size: 13 }), title: "伏笔" }, foreshadowBlock) : null,
    ladderBlock ? Section({ icon: Ico("layers", { size: 13 }), title: "进度阶梯" }, ladderBlock) : null,
    Section({ icon: Ico("layers", { size: 13 }), title: "AI 写前简报（注入预览）" }, injectionBlock)
  );
}

// lib/paragraph-merge.js
function paragraphs(text) {
  return String(text ?? "").replace(/\r\n?/g, "\n").split(/\n+/).map((x) => x.trim()).filter(Boolean);
}
function same(left, right) {
  return left.length === right.length && left.every((x, i) => x === right[i]);
}
function editsAgainstBase(base, variant) {
  const rows = base.length + 1;
  const cols = variant.length + 1;
  const dp = Array.from({ length: rows }, () => new Uint32Array(cols));
  for (let i2 = base.length - 1; i2 >= 0; i2 -= 1) {
    for (let j2 = variant.length - 1; j2 >= 0; j2 -= 1) {
      dp[i2][j2] = base[i2] === variant[j2] ? dp[i2 + 1][j2 + 1] + 1 : Math.max(dp[i2 + 1][j2], dp[i2][j2 + 1]);
    }
  }
  const edits = [];
  let i = 0;
  let j = 0;
  let start = 0;
  let variantStart = 0;
  const flush = (end, variantEnd) => {
    if (start === end && variantStart === variantEnd) return;
    const baseCount = end - start;
    const variantCount = variantEnd - variantStart;
    if (baseCount > 1 && baseCount === variantCount) {
      for (let offset = 0; offset < baseCount; offset += 1) {
        edits.push({ start: start + offset, end: start + offset + 1, texts: [variant[variantStart + offset]] });
      }
      return;
    }
    edits.push({ start, end, texts: variant.slice(variantStart, variantEnd) });
  };
  while (i < base.length || j < variant.length) {
    if (i < base.length && j < variant.length && base[i] === variant[j]) {
      flush(i, j);
      i += 1;
      j += 1;
      start = i;
      variantStart = j;
    } else if (j < variant.length && (i === base.length || dp[i][j + 1] >= dp[i + 1][j])) {
      j += 1;
    } else {
      i += 1;
    }
  }
  flush(i, j);
  return edits;
}
function renderVariant(base, start, end, edits) {
  const out = [];
  let cursor = start;
  for (const edit of edits) {
    out.push(...base.slice(cursor, edit.start), ...edit.texts);
    cursor = edit.end;
  }
  out.push(...base.slice(cursor, end));
  return out;
}
function connectedEditGroups(base, proposedEdits, currentEdits) {
  const all = [
    ...proposedEdits.map((edit) => ({ side: "proposal", edit })),
    ...currentEdits.map((edit) => ({ side: "current", edit }))
  ].sort((a, b) => a.edit.start - b.edit.start || a.edit.end - b.edit.end || a.side.localeCompare(b.side));
  const groups = [];
  for (const item of all) {
    const last = groups[groups.length - 1];
    const sameInsertionPoint = last && last.start === last.end && item.edit.start === last.start && item.edit.end === item.edit.start;
    if (!last || item.edit.start >= last.end && !sameInsertionPoint) {
      groups.push({ start: item.edit.start, end: item.edit.end, items: [item] });
    } else {
      last.end = Math.max(last.end, item.edit.end);
      last.items.push(item);
    }
  }
  return groups.map((group) => ({
    ...group,
    proposedEdits: group.items.filter((x) => x.side === "proposal").map((x) => x.edit),
    currentEdits: group.items.filter((x) => x.side === "current").map((x) => x.edit)
  })).filter((group) => group.start <= base.length);
}
function buildThreeWayMerge(baseText, proposalText, currentText) {
  const base = paragraphs(baseText);
  const proposal = paragraphs(proposalText);
  const current = paragraphs(currentText);
  const groups = connectedEditGroups(base, editsAgainstBase(base, proposal), editsAgainstBase(base, current));
  const rows = [];
  let cursor = 0;
  const pushRow = (start, end, group = null) => {
    const baseLines = base.slice(start, end);
    const proposedLines = group ? renderVariant(base, start, end, group.proposedEdits) : baseLines;
    const currentLines = group ? renderVariant(base, start, end, group.currentEdits) : baseLines;
    const proposalUnchanged = same(proposedLines, baseLines);
    const currentUnchanged = same(currentLines, baseLines);
    const agreement = same(proposedLines, currentLines);
    const conflict = !proposalUnchanged && !currentUnchanged && !agreement;
    const unchanged = proposalUnchanged && currentUnchanged;
    const defaultChoice = agreement || currentUnchanged ? "proposal" : "current";
    rows.push({
      id: `R${rows.length + 1}`,
      base: baseLines,
      proposal: proposedLines,
      current: currentLines,
      defaultChoice,
      conflict,
      status: unchanged ? "unchanged" : agreement ? "agreement" : conflict ? "conflict" : "single-change"
    });
  };
  for (const group of groups) {
    while (cursor < group.start) {
      pushRow(cursor, cursor + 1);
      cursor += 1;
    }
    pushRow(group.start, group.end, group);
    cursor = group.end;
  }
  while (cursor < base.length) {
    pushRow(cursor, cursor + 1);
    cursor += 1;
  }
  return { rows, conflicts: rows.filter((r) => r.conflict).length };
}
function mergedText(rows, selections = {}) {
  const out = [];
  for (const row of rows ?? []) {
    const requested = selections[row.id] ?? row.defaultChoice;
    const choice = ["base", "proposal", "current"].includes(requested) ? requested : row.defaultChoice;
    out.push(...row[choice] ?? []);
  }
  return out.join("\n\n");
}

// src/client/views/proposal-merge.js
var textStyle = {
  whiteSpace: "pre-wrap",
  maxHeight: "160px",
  overflowY: "auto",
  lineHeight: 1.7,
  fontSize: font.caption,
  color: color.text2,
  padding: space.sm,
  borderRadius: "6px",
  background: color.surface1
};
function ProposalMergeView({ state: s, proposal }) {
  const detail = s.proposalDetail;
  if (!detail?.data || detail.id !== proposal.id) return null;
  const merge = s.proposalMerge?.id === proposal.id ? s.proposalMerge : null;
  if (!merge) {
    return h(
      "div",
      { style: { marginTop: space.xs } },
      Btn({ size: "sm", variant: "secondary", action: "proposal-merge-open", id: proposal.id }, "⇄ 逐段三路合并"),
      typeof detail.data.baseContent !== "string" ? h("span", { style: { ...hintStyle, marginLeft: space.sm } }, "旧提案缺基线时不能安全合并，可丢弃后重提。") : null
    );
  }
  const changed = merge.rows.filter((row) => row.status !== "unchanged");
  return h(
    "div",
    { style: { ...stackStyle(space.sm), marginTop: space.sm } },
    h(
      "div",
      { style: { fontSize: font.small, fontWeight: 600 } },
      `逐段合并 · ${changed.length} 个差异块 · ${merge.conflicts} 个冲突`
    ),
    h(
      "div",
      { style: hintStyle },
      "共有完整段落作为锚点；冲突默认保留当前稿。每次选择都可改，点击应用前请检查预览。"
    ),
    ...changed.map((row) => {
      const selected = merge.selections[row.id] ?? row.defaultChoice;
      return h(
        "div",
        {
          key: row.id,
          style: {
            padding: space.sm,
            borderRadius: "8px",
            background: color.surface2,
            border: row.conflict ? `1px solid ${tint(color.warn, 35)}` : void 0
          }
        },
        h(
          "div",
          { style: { ...row.conflict ? warnStyle : hintStyle, marginBottom: space.xs } },
          `${row.id}${row.conflict ? " · 双方改法不同，请人工选择" : ""}`
        ),
        h(
          "div",
          { style: { display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: space.xs } },
          ...[["base", "原稿"], ["proposal", "提案"], ["current", "当前稿"]].map(([key, label]) => h(
            "div",
            { key },
            h("div", { style: { ...hintStyle, marginBottom: "2px" } }, label),
            h("div", { style: textStyle }, row[key].join("\n\n") || "（删除）")
          ))
        ),
        h(
          "div",
          { style: { display: "flex", gap: space.xs, flexWrap: "wrap", marginTop: space.xs } },
          ...[["base", "用原稿"], ["proposal", "用提案"], ["current", "用当前稿"]].map(([choice, label]) => Btn({
            key: choice,
            size: "sm",
            variant: selected === choice ? "primary" : "secondary",
            action: "proposal-merge-choice",
            id: proposal.id,
            row: row.id,
            choice
          }, selected === choice ? `✓ ${label}` : label))
        )
      );
    }),
    Fold(
      { title: "预览最终合并稿" },
      h("div", { style: { ...textStyle, maxHeight: "320px" } }, mergedText(merge.rows, merge.selections))
    ),
    h(
      "div",
      { style: { display: "flex", gap: space.xs, flexWrap: "wrap" } },
      Btn(
        { size: "sm", variant: "primary", action: "proposal-merge-apply", id: proposal.id, disabled: s.proposalBusy === proposal.id },
        s.proposalBusy === proposal.id ? "应用中…" : "应用合并稿（生成新版本）"
      ),
      Btn({ size: "sm", action: "proposal-merge-cancel", disabled: s.proposalBusy === proposal.id }, "取消合并")
    )
  );
}

// src/client/views/impact.js
function ImpactReportView({ state: s }) {
  if (s.impactLoading) return h("div", { style: hintStyle }, "正在核对后章来源…");
  if (s.impactError) return h("div", { style: errStyle }, s.impactError);
  const report = s.impact;
  if (!report || s.impactChapter !== s.chapterNo) return null;
  return h(
    "div",
    { style: { ...stackStyle(space.xs), marginTop: space.sm } },
    h(
      "div",
      { style: { fontSize: font.small, fontWeight: 600 } },
      `前章影响清单 · ${report.affected.length} 章需复核 · ${report.unknown.length} 章不可判定`
    ),
    h("div", { style: hintStyle }, report.notice),
    report.affected.length === 0 && report.unknown.length > 0 ? h(
      "div",
      { style: { ...warnStyle, fontSize: font.small } },
      "没有可确认的受影响章 ≠ 没影响：下列章节缺少来源记录，无法判定。"
    ) : null,
    ...report.affected.map((item) => h(
      "div",
      { key: item.chapter, style: warnStyle },
      h("span", null, `第 ${item.chapter} 章 · ${item.title} `),
      Chip({ tone: "warn" }, item.kind === "direct" ? "直接影响" : `经第 ${item.via} 章传递`),
      h("div", null, item.reasons.join("；")),
      h("div", null, `对应细纲：${item.outline?.exists === true ? "存在，需同步复核" : item.outline?.exists === false ? "缺失" : "状态未知"}`)
    )),
    report.unknown.length > 0 ? Fold(
      { title: `无法判定的 ${report.unknown.length} 章（不代表没有影响）` },
      ...report.unknown.map((item) => h(
        "div",
        { key: item.chapter, style: hintStyle },
        `第 ${item.chapter} 章 · ${item.title}：${item.reason}`
      ))
    ) : null
  );
}

// src/client/views/extraction-proposals.js
function editOf(state, proposalId, item) {
  return state.extractionEdits?.[proposalId]?.[item.id] ?? {
    name: item.name,
    content: item.content,
    aliases: (item.aliases ?? []).join("、"),
    keywords: (item.keywords ?? []).join("、"),
    always: item.always === true,
    priority: item.priority ?? 50
  };
}
function ExtractionProposalView({ state: s }) {
  const proposals = (s.extractionProposals ?? []).filter((proposal) => (proposal.items ?? []).some((item) => item.status === "pending"));
  if (proposals.length === 0) return null;
  return Card(
    { tone: "plain" },
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm, marginBottom: space.sm } },
      h("span", { style: { display: "inline-flex", alignItems: "center", gap: "6px", fontWeight: weight.semibold, fontSize: font.small } }, Ico("sparkle", { size: 14 }), "档案抽取提案"),
      h("span", { style: { ...hintStyle, fontSize: font.caption } }, "原文证据已核验；应用前可逐项编辑，未勾选项不会入库")
    ),
    ...proposals.map((proposal) => h(
      "div",
      { key: proposal.id, style: { marginBottom: space.md, padding: space.sm, borderRadius: "8px", background: color.surface2 } },
      h(
        "div",
        { style: { display: "flex", alignItems: "center", gap: space.xs, flexWrap: "wrap", marginBottom: space.sm } },
        Chip({ tone: "accent" }, `${proposal.id} · 第 ${proposal.from}–${proposal.to} 章`),
        h("span", { style: { flex: 1 } }),
        Btn(
          { size: "sm", variant: "primary", action: "extraction-apply", id: proposal.id, disabled: s.extractionBusy === proposal.id },
          s.extractionBusy === proposal.id ? "应用中…" : "应用所选项"
        )
      ),
      ...(proposal.items ?? []).filter((item) => item.status === "pending").map((item) => {
        const edit = editOf(s, proposal.id, item);
        const common = { "data-pid": proposal.id, "data-id": item.id };
        return h(
          "div",
          { key: item.id, style: { padding: `${space.sm}px 0`, borderTop: `1px solid ${color.border1}` } },
          h(
            "label",
            { style: { display: "flex", alignItems: "center", gap: space.xs, fontSize: font.caption, color: color.text2 } },
            h("input", { ...common, "data-field": "extraction-selected", type: "checkbox", checked: s.extractionSelected?.[`${proposal.id}:${item.id}`] === true }),
            `${item.id} · ${item.kind === "character" ? "人物" : "世界书"} · 第 ${item.chapter} 章`
          ),
          h("div", { style: { ...hintStyle, fontSize: font.caption, margin: `${space.xs}px 0`, whiteSpace: "pre-wrap" } }, `原文证据：${item.quote}`),
          h("input", { ...common, "data-field": "extraction-name", value: edit.name, "aria-label": `${item.id} 名称`, style: { ...inputStyle, marginBottom: space.xs } }),
          h("textarea", { ...common, "data-field": "extraction-content", value: edit.content, rows: 3, "aria-label": `${item.id} 档案内容`, style: { ...inputStyle, resize: "vertical" } }),
          h("input", { ...common, "data-field": "extraction-aliases", value: edit.aliases, placeholder: "别名（可选）", "aria-label": `${item.id} 别名`, style: { ...inputStyle, marginTop: space.xs } }),
          item.kind === "worldbook" ? h("input", { ...common, "data-field": "extraction-keywords", value: edit.keywords, placeholder: "触发词", "aria-label": `${item.id} 触发词`, style: { ...inputStyle, marginTop: space.xs } }) : null
        );
      })
    ))
  );
}

// src/client/views/ledger-fields.js
var HINT = "格式与写章链同形——事实「实体|键|值[|备注][|状态]」；证据「实体|键|正文原句」（必须逐字摘自本章，找不到整章拒收）；认知「谁|知道|信息」。留空 = 沿用后台自动抽取。";
function LedgerFields({ open, fields, values, result = null, pid, resetKey = 0, ariaPrefix = "账本", hint = HINT }) {
  const pidAttrs = pid === void 0 ? {} : { "data-pid": pid };
  const valueOf = (key) => values?.[key] ?? "";
  const landed = Number(result?.facts ?? 0) + Number(result?.cognition ?? 0);
  const resultLine = result && (result.provided === true || landed > 0) ? h("span", { style: { color: color.text2 } }, `上次：事实 +${result.facts ?? 0} / 认知 +${result.cognition ?? 0}`) : null;
  return h(
    "div",
    { style: { marginTop: space.sm, padding: `${space.xs}px ${space.sm}px`, borderRadius: "8px", background: color.surface2 } },
    h(
      "label",
      { style: { display: "flex", alignItems: "center", gap: space.xs, fontSize: font.caption, color: color.text2, cursor: "pointer", flexWrap: "wrap" } },
      h("input", { type: "checkbox", "data-field": fields.toggle, checked: open === true, ...pidAttrs }),
      "账本变更（可选，随提交一起走）",
      resultLine
    ),
    open ? h(
      "div",
      { style: { marginTop: space.xs } },
      h("div", { style: { ...hintStyle, fontSize: font.caption, lineHeight: 1.6, marginBottom: space.xs } }, hint),
      h("textarea", {
        key: `${pid ?? "desk"}-${resetKey}-facts`,
        "data-field": fields.facts,
        ...pidAttrs,
        defaultValue: valueOf("facts"),
        rows: 3,
        placeholder: "张三|境界|筑基三层",
        "aria-label": `${ariaPrefix}事实变更`,
        style: { ...inputStyle, marginBottom: space.xs }
      }),
      h("textarea", {
        key: `${pid ?? "desk"}-${resetKey}-evidence`,
        "data-field": fields.evidence,
        ...pidAttrs,
        defaultValue: valueOf("evidence"),
        rows: 2,
        placeholder: "张三|境界|他报出境界：筑基三层",
        "aria-label": `${ariaPrefix}证据（逐字正文原句）`,
        style: { ...inputStyle, marginBottom: space.xs }
      }),
      h("textarea", {
        key: `${pid ?? "desk"}-${resetKey}-cognition`,
        "data-field": fields.cognition,
        ...pidAttrs,
        defaultValue: valueOf("cognition"),
        rows: 2,
        placeholder: "读者|知道|主角已筑基",
        "aria-label": `${ariaPrefix}认知变更`,
        style: inputStyle
      })
    ) : null
  );
}

// src/client/views/project-detail.js
function Segmented({ tab }) {
  const item = (value, label, icon) => {
    const active = tab === value;
    return h("button", {
      "data-action": "detail-tab",
      "data-tab": value,
      // 四态（常态 / 悬停 / 按下 / 选中）全部由 css.js 的 [data-nf-seg] 规则管：
      // 「选中」是状态不是伪类，用 data-active 表达，CSS 才能一次排好优先级
      //（底色若内联，选中项一悬停就会丢掉"选中"的样子）。
      "data-nf-seg": "1",
      "data-active": active ? "1" : "0",
      style: {
        // 六个标签挤在窄侧栏：横向 padding 收到 6px，且强制不折行。
        // 折成「写 / 作」两行会让标签认不出来（实测 8px padding 必折）。
        flex: "1 1 0",
        padding: `${space.xs + 1}px ${space.sm}px`,
        whiteSpace: "nowrap",
        border: "none",
        borderRadius: "7px",
        cursor: "pointer",
        fontFamily: "inherit",
        fontSize: font.small,
        fontWeight: active ? weight.semibold : weight.normal,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: "3px"
      }
    }, Ico(icon, { size: 13 }), label);
  };
  return h(
    "div",
    {
      style: {
        display: "flex",
        gap: "2px",
        padding: "2px",
        borderRadius: "9px",
        background: color.inset
      }
    },
    item("assets", "资料", "book"),
    item("write", "写作", "pen"),
    item("check", "体检", "pulse"),
    item("proposals", "提案", "checkCircle"),
    item("batch", "批量", "bolt"),
    item("chapters", "章节", "headphones")
  );
}
function SessionFatigueBanner({ session, copied }) {
  if (!session?.warn) return null;
  const hard = session.level === "hard";
  const est = session.contextEst;
  return h(
    "div",
    {
      style: {
        border: `1px solid ${tint(hard ? color.danger : color.warn, 34)}`,
        borderRadius: "9px",
        padding: `${space.sm}px ${space.md}px`,
        background: tint(hard ? color.danger : color.warn, 10)
      }
    },
    h(
      "div",
      { style: { display: "flex", alignItems: "baseline", gap: space.sm, flexWrap: "wrap" } },
      h(
        "span",
        { style: { display: "inline-flex", alignItems: "center", gap: "4px", fontWeight: weight.semibold, color: hard ? color.danger : color.warn } },
        Ico("warn", { size: 13 }),
        hard ? "上下文体量将满" : "会话疲劳"
      ),
      h(
        "span",
        { style: hintStyle },
        `本会话已写 ${session.chapters} 章 · 首稿均长 ${session.firstAvg} 字` + ((session.rejectedFirstDrafts ?? 0) > 0 ? `（首稿＝门禁驳回前的初稿，非成稿（本会话 ${session.rejectedFirstDrafts} 章的首稿被驳回过）` : "（首稿＝该章第一次提交的稿；本会话各章均一次过，首稿即成稿") + (session.bookFirstAvg > 0 ? ` · 其它会话首稿均值 ${session.bookFirstAvg} 字` : "") + "）"
      )
    ),
    // 体量估算（保守下限）常驻可见：先有数字再谈建议——和「自批占比」同一可见性思路
    est ? h(
      "div",
      { style: { ...hintStyle, marginTop: space.xs } },
      `上下文体量预估 ${est.estTokens} tokens（${est.turns} 次写章 · 草稿 ${est.draftChars} 字，简报包等未全计） ≈ ${est.pct}% / ${est.budgetTokens} 预算`
    ) : null,
    // 会话归属兜底口径（1.0.5）：面板 id 与记账不同源时数字来自唯一会话，必须自报家门
    session.scopeNote ? h("div", { style: { ...hintStyle, marginTop: space.xs } }, `ℹ ${session.scopeNote}`) : null,
    h(
      "div",
      { style: { ...hintStyle, marginTop: space.xs } },
      hard ? "继续写大概率整轮 400（CONTEXT_WINDOW_EXCEEDED），报错发生在模型侧、工具救不回来。" : "对话历史堆积会稀释输出质量。"
    ),
    h(
      "div",
      { style: { ...hintStyle, marginTop: space.xs } },
      "书的状态全在盘上——换会话零损失。"
    ),
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm, marginTop: space.sm } },
      // 唯一按钮（用户钦定 2026-10-08）：能建就建（服务端有归档能力就建+归档一起做）；
      // 交接摘要自动进剪贴板，摘要文本同时常驻下方——剪贴板失败也有手动路。
      session.canCreate ? Btn(
        { action: "session-create", variant: "secondary", size: "sm" },
        copied ? "✓ 已创建——摘要已复制，可手动粘贴" : "创建新会话并交接"
      ) : null
    ),
    session.canCreate && session.handoff ? h("div", {
      style: {
        ...hintStyle,
        marginTop: space.sm,
        whiteSpace: "pre-wrap",
        maxHeight: "7em",
        overflowY: "auto",
        userSelect: "text"
      }
    }, session.handoff) : null
  );
}
function issueRow(issue, i, total) {
  const isErr = issue.severity === "error";
  return h(
    "div",
    {
      key: i,
      style: {
        display: "flex",
        gap: space.sm,
        alignItems: "flex-start",
        paddingTop: space.sm,
        marginTop: i === 0 ? 0 : space.sm,
        borderTop: i === 0 ? "none" : `1px solid ${color.border1}`
      }
    },
    h(
      "span",
      { style: { flex: "none", fontSize: font.small, color: isErr ? color.danger : color.warn } },
      isErr ? "✗" : "⚠"
    ),
    h(
      "div",
      { style: { flex: "1 1 auto", minWidth: 0 } },
      h("div", { style: { fontSize: font.small, lineHeight: 1.65 } }, issue.message ?? ""),
      h(
        "div",
        { style: { marginTop: "2px", display: "flex", gap: space.sm, flexWrap: "wrap" } },
        Chip({ tone: isErr ? "danger" : "warn" }, issue.where ?? ""),
        Mono({}, issue.code ?? ""),
        total > 12 && i === 11 ? Chip({}, `…另有 ${total - 12} 条`) : null
      )
    )
  );
}
function batchRow(r, i) {
  const ok = r.ok === true;
  const usage = r.usage ?? {};
  const inputTokens = Number(usage.inputTokens ?? usage.inputTokenCount ?? 0);
  const outputTokens = Number(usage.outputTokens ?? usage.outputTokenCount ?? 0);
  const totalTokens = Number(usage.totalTokens ?? usage.totalTokenCount ?? inputTokens + outputTokens);
  const metrics = [
    r.stage ? r.stage === "commit" ? "提交阶段" : "生成阶段" : "",
    r.route?.provider && r.route?.model ? `${r.route.provider}/${r.route.model}` : "",
    Number.isInteger(r.attempts) && r.attempts > 0 ? `调用 ${r.attempts} 次` : "",
    Number.isFinite(r.durationMs) ? `模型 ${(r.durationMs / 1e3).toFixed(1)}s` : "",
    Number.isFinite(totalTokens) && totalTokens > 0 ? `${totalTokens} tokens` : ""
  ].filter(Boolean).join(" · ");
  return h(
    "div",
    {
      key: i,
      style: { display: "flex", alignItems: "flex-start", gap: space.sm, fontSize: font.small, padding: "2px 0" }
    },
    h("span", { style: { flex: "none", color: ok ? color.ok : color.danger } }, ok ? "✓" : "✗"),
    h("span", { style: { flex: "none", color: color.text3, minWidth: "52px" } }, `第 ${r.chapter} 章`),
    h(
      "div",
      { style: { flex: "1 1 auto", minWidth: 0, wordBreak: "break-word", color: ok ? color.text2 : color.danger } },
      h("div", null, ok ? `${r.title ?? ""} ${r.chars ? `${r.chars} 字` : ""} v${r.version ?? 1}${r.noai?.level ? ` · 去AI味 ${r.noai.level}` : ""}` : r.reason ?? r.contentGate?.reason ?? "未通过门禁"),
      // needs-attention 等记录的 resume 指引（改细纲/场景契约后重试）——
      // 只在 checkpoint JSON 里看不见等于没写，面板就地亮出来。
      !ok && r.note ? h("div", { style: { ...hintStyle, fontSize: font.caption, marginTop: "1px" } }, r.note) : null,
      metrics ? h("div", { style: { ...hintStyle, fontSize: font.caption, marginTop: "1px" } }, metrics) : null
    )
  );
}
function BatchRecordsView({ checkpoint }) {
  const records = Array.isArray(checkpoint?.records) ? [...checkpoint.records].filter((r) => Number.isInteger(r?.chapter)).sort((a, b) => a.chapter - b.chapter) : [];
  if (records.length === 0) return null;
  return h(
    "div",
    { style: { marginTop: space.md } },
    h(
      "div",
      { style: { ...hintStyle, fontSize: font.caption, marginBottom: space.xs } },
      `逐章任务记录（已写入断点，重开面板仍可看） · 批次 ${checkpoint.status ?? "unknown"}`
    ),
    ...records.map((record) => batchRow({
      ...record,
      ok: record.status === "completed"
    }, record.chapter))
  );
}
function RecoveryCandidatesView({ candidates }) {
  const rows = Array.isArray(candidates) ? candidates : [];
  if (rows.length === 0) return null;
  return Card(
    { pad: space.md },
    h("div", {
      style: {
        fontWeight: weight.semibold,
        fontSize: font.small,
        color: color.text,
        borderLeft: `3px solid ${tint(color.accent, 45)}`,
        paddingLeft: space.sm,
        lineHeight: 1.4,
        marginBottom: space.md
      }
    }, `失败正文恢复（${rows.length}）`),
    h(
      "div",
      { style: { ...hintStyle, fontSize: font.caption, marginBottom: space.sm } },
      "候选只来自失败或被驳回的生成；载入编辑器后仍需人工检查与保存，绝不会自动成为正文。"
    ),
    ...rows.map((candidate) => h(
      "div",
      { key: candidate.id, style: { marginBottom: space.sm } },
      h(
        "div",
        { style: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: space.xs } },
        Chip({ tone: candidate.stale ? "warn" : "accent" }, `第 ${candidate.chapter} 章 · ${candidate.chars} 字`),
        h("span", { style: { ...hintStyle, fontSize: font.caption } }, `${candidate.status} · ${candidate.error?.code ?? "候选"}`),
        Btn({ size: "sm", variant: "secondary", action: "recovery-load", id: candidate.id }, "载入编辑器")
      ),
      candidate.preview ? h("div", { style: { ...hintStyle, fontSize: font.caption, marginTop: space.xs } }, candidate.preview) : null,
      candidate.stale ? h("div", { style: { ...warnStyle, fontSize: font.caption } }, "该章已有更新正文；恢复稿是旧候选，保存时会另存新版本。") : null
    ))
  );
}
function ProjectDetailView({ state: s }) {
  const chapters = s.chapterList ?? [];
  const maxWritten = chapters.reduce((m, c) => Math.max(m, c.no ?? 0), 0);
  const nextNo = maxWritten + 1;
  const pendingProposals = (s.proposals || []).filter((p) => p.status === "pending" || p.status === "superseded");
  const pendingCount = pendingProposals.filter((p) => p.status === "pending").length;
  const revising = s.revising ?? null;
  const strat = s.detail?.strategyView ?? null;
  const strategyBlock = strat === null ? null : Card(
    { tone: strat.status === "approved" ? "plain" : "warn" },
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm, flexWrap: "wrap" } },
      h("span", { style: { display: "inline-flex", color: color.accent } }, Ico("target", { size: 14 })),
      h("span", { style: { fontWeight: weight.semibold, fontSize: font.small, letterSpacing: ".5px" } }, "战略蓝图"),
      Chip(
        { tone: strat.status === "approved" ? "ok" : strat.status === "missing" ? "danger" : "warn" },
        strat.status === "approved" ? "已批准" : strat.status === "missing" ? "不存在" : "草稿未批准"
      ),
      strat.complete ? Chip({ tone: "ok" }, "完整") : Chip({ tone: "warn" }, `缺口 ${strat.problems?.length ?? 0} 处`),
      h("span", { style: { flex: "1 1 auto" } }),
      strat.status === "missing" ? Btn({ size: "sm", variant: "primary", action: "backfill-strategy" }, "生成蓝图骨架") : strat.status !== "approved" && strat.complete ? Btn({ size: "sm", variant: "primary", action: "approve-strategy" }, "批准战略蓝图") : null
    ),
    h(
      "div",
      { style: { ...hintStyle, fontSize: font.caption, marginTop: space.sm, lineHeight: 1.7 } },
      strat.status === "missing" ? "还没有战略蓝图——长线只有记账没有战略。点「生成蓝图骨架」从全书大纲卷头抽卷表骨架，或在会话里让模型 novel_outline strategy_save 立蓝图；填齐完整后在这里批准。新书默认无蓝图拒写正文（设置页「战略蓝图门禁」可改）。" : `预计 ${strat.totalChapters ?? "?"} 章 · ${strat.volumes ?? 0} 卷 · 上次复盘第 ${strat.lastReviewChapter ?? 0} 章。` + (strat.complete ? "" : `缺口：${(strat.problems ?? []).slice(0, 3).join("；")}`)
    )
  );
  const dash = s.dashboard;
  const review = dash?.platformReview;
  const readinessMeta = {
    blocked: { label: "受阻", tone: "danger", card: "danger" },
    attention: { label: "需处理", tone: "warn", card: "warn" },
    ready: { label: "可推进", tone: "ok", card: "plain" }
  }[dash?.readiness ?? "ready"];
  const dashboardBlock = Card(
    { tone: readinessMeta.card },
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm, flexWrap: "wrap" } },
      h("span", { style: { display: "inline-flex", color: color.accent } }, Ico("target", { size: 14 })),
      h("span", { style: { fontWeight: weight.semibold, fontSize: font.small, letterSpacing: ".5px" } }, "创作驾驶舱"),
      dash ? Chip({ tone: readinessMeta.tone }, readinessMeta.label) : null,
      h("span", { style: { flex: "1 1 auto" } }),
      Btn({
        size: "sm",
        variant: dash ? "ghost" : "secondary",
        action: "refresh-dashboard",
        disabled: s.dashboardLoading
      }, s.dashboardLoading ? "汇总中…" : dash ? "↻ 刷新" : "汇总")
    ),
    s.dashboardLoading && !dash ? h("div", { style: { ...hintStyle, marginTop: space.sm } }, "正在聚合进度、体检、大纲、提案与平台口径……") : s.dashboardError ? h(
      "div",
      { style: { ...errStyle, fontSize: font.small, marginTop: space.sm, lineHeight: 1.7 } },
      `⚠️ 驾驶舱加载失败：${s.dashboardError}——先点重试；它失败不影响保存和写作。`
    ) : !dash ? h(
      "div",
      { style: { ...hintStyle, fontSize: font.caption, marginTop: space.sm, lineHeight: 1.7 } },
      "把已有信号折叠成一个判断：现在该继续写、改体检、收大纲欠账，还是处理提案。"
    ) : h(
      "div",
      { style: { marginTop: space.md } },
      h(
        "div",
        { style: { display: "flex", flexWrap: "wrap", gap: space.sm, marginBottom: space.sm } },
        // 字段级可选链：驾驶舱是只读聚合，服务端偶发缺字段时不能让整页白屏。
        StatTile({ value: dash.progress?.chapterCount ?? 0, label: "已写章" }),
        StatTile({ value: dash.progress?.nextChapter ?? "?", label: "下一章", tone: "accent" }),
        StatTile({ value: dash.quality?.errors ?? 0, label: "硬伤", tone: (dash.quality?.errors ?? 0) > 0 ? "danger" : "ok" }),
        StatTile({ value: dash.quality?.warnings ?? 0, label: "警告", tone: (dash.quality?.warnings ?? 0) > 0 ? "warn" : "neutral" }),
        StatTile({ value: dash.outline?.overdue ?? 0, label: "欠账候选", tone: (dash.outline?.overdue ?? 0) > 0 ? "warn" : "neutral" }),
        StatTile({ value: dash.proposals?.pending ?? 0, label: "待批提案", tone: (dash.proposals?.pending ?? 0) > 0 ? "warn" : "neutral" })
      ),
      h(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: space.xs } },
        ...(dash.actions ?? []).map((a, i) => h(
          "div",
          {
            key: i,
            style: {
              display: "flex",
              gap: space.sm,
              alignItems: "flex-start",
              padding: `${space.xs}px 0`,
              borderTop: i === 0 ? "none" : `1px solid ${color.border1}`
            }
          },
          h("span", {
            style: {
              flex: "none",
              fontSize: font.small,
              color: a.level === "danger" ? color.danger : a.level === "warn" ? color.warn : a.level === "ok" ? color.ok : color.text3
            }
          }, a.level === "danger" ? "✗" : a.level === "warn" ? "⚠" : a.level === "ok" ? "✓" : "·"),
          h("span", { style: { flex: "1 1 auto", fontSize: font.small, lineHeight: 1.7 } }, a.text)
        ))
      ),
      // 质量债清单（novel.json.quality.debts 的面板落点）：硬债复核清单必须被作者
      // 看见——模型工具面 settle 不结 hard 债（结清权收归作者），「已核对，结清」
      // 是作者的主权动作（POST /projects/:id/quality/settle，actor='user'）。
      (dash.debts?.chapters?.length ?? 0) > 0 ? h(
        "div",
        { style: { marginTop: space.sm, paddingTop: space.sm, borderTop: `1px solid ${color.border1}` } },
        h(
          "div",
          { style: { fontWeight: weight.semibold, fontSize: font.small, marginBottom: space.xs } },
          `质量债 ${dash.debts.total} 笔（硬债 ${dash.debts.byLevel?.hard ?? 0} / 需重规划 ${dash.debts.byLevel?.major ?? 0} / 局部瑕疵 ${dash.debts.byLevel?.minor ?? 0}）`
        ),
        h(
          "div",
          { style: stackStyle(space.xs) },
          ...dash.debts.chapters.map((c) => h(
            "div",
            {
              key: c.chapter,
              style: { display: "flex", gap: space.sm, alignItems: "flex-start" }
            },
            h(
              "div",
              { style: { flex: "1 1 auto", minWidth: 0 } },
              h(
                "div",
                { style: { fontSize: font.small, fontWeight: weight.medium } },
                `第 ${c.chapter} 章 · ${c.level === "hard" ? "硬债（force 放行历史）" : c.level === "major" ? "需重规划" : "局部瑕疵"}`
              ),
              ...c.items.map((it, j) => h("div", {
                key: j,
                style: { ...hintStyle, fontSize: font.caption, lineHeight: 1.6 }
              }, `· ${it.message}`))
            ),
            Btn({
              size: "sm",
              variant: "ghost",
              action: "settle-debt",
              id: c.chapter,
              disabled: Boolean(s.settling?.[c.chapter])
            }, s.settling?.[c.chapter] ? "结清中…" : "已核对，结清")
          ))
        ),
        h(
          "div",
          { style: { ...hintStyle, fontSize: font.caption, marginTop: space.xs, lineHeight: 1.6 } },
          dash.debts.actionable
        )
      ) : null,
      h(
        "div",
        { style: { ...hintStyle, fontSize: font.caption, marginTop: space.sm } },
        `平台口径：${dash.platform?.charMin ?? "?"}–${dash.platform?.charMax ?? "?"} 字（${dash.charSourceLabel ?? "默认"}）`
      ),
      dash.ladders?.present && dash.ladders.flagged.length > 0 ? h(
        "div",
        { style: { marginTop: space.sm, paddingTop: space.sm, borderTop: `1px solid ${color.border1}` } },
        h(
          "div",
          { style: { fontWeight: weight.semibold, fontSize: font.small, marginBottom: space.xs } },
          `进度阶梯（第 ${dash.progress?.maxChapter ?? "?"} 章时点：${dash.ladders.overdue} 线逾期 · ${dash.ladders.stalled} 线停滞）`
        ),
        h(
          "div",
          { style: stackStyle(space.xs) },
          ...dash.ladders.flagged.map((f, i) => h(
            "div",
            { key: i, style: stackStyle(space.xs) },
            h("div", { style: { fontSize: font.small, fontWeight: weight.medium } }, f.name),
            ...f.issues.map((msg, j) => h("div", { key: j, style: { ...hintStyle, fontSize: font.caption, color: color.warn } }, `⚠ ${msg}`))
          ))
        )
      ) : null
    ),
    review?.available ? h(
      "div",
      { style: { marginTop: space.sm, paddingTop: space.sm, borderTop: `1px solid ${color.border1}` } },
      h(
        "div",
        { style: { display: "flex", gap: space.sm, flexWrap: "wrap", alignItems: "baseline" } },
        h("span", { style: { fontWeight: weight.semibold, fontSize: font.small } }, "平台审稿抽样"),
        h(
          "span",
          { style: { ...hintStyle, fontSize: font.caption } },
          `${review.name} · 前 3 + 最近 12 · ${review.scanned} 章 · 平均分 ${review.avgScore} · 硬伤 ${review.errors} · 警告 ${review.warnings}`
        )
      ),
      review.topIssues?.length > 0 ? h(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: space.xs, marginTop: space.sm } },
        review.topIssues.map((item, i) => h(
          "div",
          {
            key: `${item.chapter}-${item.key}-${i}`,
            style: {
              paddingLeft: space.sm,
              borderLeft: `2px solid ${item.level === "error" ? color.danger : color.warn}`,
              fontSize: font.caption,
              lineHeight: 1.7
            }
          },
          h(
            "div",
            { style: { color: item.level === "error" ? color.danger : color.warn } },
            `第 ${item.chapter} 章 · ${item.label}：${item.value}${item.target ? `（目标 ${item.target}）` : ""}`
          ),
          item.advice ? h("div", { style: { color: color.text3 } }, item.advice) : null,
          Number.isInteger(item.chapter) && item.chapter > 0 ? h(
            "div",
            { style: { marginTop: space.xs } },
            Btn({
              size: "sm",
              variant: "ghost",
              action: "review-open-chapter",
              id: item.chapter,
              title: `打开第 ${item.chapter} 章编辑`,
              ariaLabel: `打开第 ${item.chapter} 章编辑`
            }, `打开第 ${item.chapter} 章`)
          ) : null
        ))
      ) : h("div", { style: { ...hintStyle, fontSize: font.caption, marginTop: space.xs } }, "抽样没有命中平台硬伤或警告。")
    ) : null
  );
  const crumb = h(
    "div",
    { style: { display: "flex", alignItems: "center", gap: space.sm, minWidth: 0 } },
    Btn({ variant: "ghost", size: "sm", action: "back" }, "← 返回"),
    h("span", {
      style: {
        fontWeight: weight.semibold,
        fontSize: font.lead,
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap"
      }
    }, s.detail?.title || s.selected || ""),
    s.detail?.stage ? Chip({ tone: "accent" }, phaseLabel(s.detail.stage)) : null
  );
  const cont = s.continuity;
  const continuityBlock = Card(
    { tone: cont && cont.ok === false ? "danger" : "plain" },
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm } },
      h("span", { style: { display: "inline-flex", color: color.accent } }, Ico("pulse", { size: 14 })),
      h("span", { style: { fontWeight: weight.semibold, fontSize: font.small, letterSpacing: ".5px" } }, "全书体检"),
      cont ? Chip(
        { tone: cont.ok ? "ok" : "danger" },
        cont.ok ? "未发现硬伤" : `${cont.stats?.errors ?? 0} 处硬伤`
      ) : null,
      h("span", { style: { flex: "1 1 auto" } }),
      Btn({
        size: "sm",
        variant: cont ? "ghost" : "secondary",
        action: "continuity",
        disabled: s.continuityLoading
      }, s.continuityLoading ? "体检中…" : cont ? "↻ 重跑" : "开始体检")
    ),
    s.continuityLoading ? h("div", { style: { ...hintStyle, marginTop: space.sm } }, "正在核对账本、伏笔、时间线与文件……") : !cont ? h(
      "div",
      { style: { ...hintStyle, fontSize: font.caption, marginTop: space.sm, lineHeight: 1.7 } },
      "查的是「死人复活 / 账本前后矛盾 / 伏笔超期未收 / 章号断档 / 人物卡缺失」这类机器判得出来的硬伤 —— 全部是纯本地计算，不花 token。"
    ) : h(
      "div",
      { style: { marginTop: space.md } },
      h(
        "div",
        { style: { display: "flex", flexWrap: "wrap", gap: space.sm, marginBottom: cont.issues?.length ? space.sm : 0 } },
        StatTile({ value: cont.stats?.chapters ?? 0, label: "章节", tone: "accent" }),
        StatTile({ value: cont.stats?.facts ?? 0, label: "台账" }),
        StatTile({ value: cont.stats?.foreshadows ?? 0, label: "伏笔" }),
        StatTile({ value: cont.stats?.deaths ?? 0, label: "死亡实体" }),
        StatTile({ value: cont.stats?.errors ?? 0, label: "硬伤", tone: (cont.stats?.errors ?? 0) > 0 ? "danger" : "ok" }),
        StatTile({ value: cont.stats?.warnings ?? 0, label: "警告", tone: (cont.stats?.warnings ?? 0) > 0 ? "warn" : "neutral" })
      ),
      cont.issues?.length > 0 ? h(
        "div",
        null,
        ...cont.issues.slice(0, 12).map((it, i) => issueRow(it, i, cont.issues.length)),
        // 截断的其余条目可展开：只给计数不给出口，等于让人干瞪眼
        cont.issues.length > 12 ? Fold(
          { title: `展开其余 ${cont.issues.length - 12} 条` },
          ...cont.issues.slice(12).map((it, i) => issueRow(it, i + 12, cont.issues.length))
        ) : null
      ) : h(
        "div",
        { style: { ...okStyle, fontSize: font.small } },
        "账本、伏笔、时间线、文件都对得上。"
      )
    ),
    s.continuityError ? Feedback({ tone: "err" }, s.continuityError) : null
  );
  const diag = s.diagnosis;
  const diagnosisBlock = Card(
    { tone: "plain" },
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm } },
      h("span", { style: { display: "inline-flex", color: color.accent } }, Ico("pulse", { size: 14 })),
      h("span", { style: { fontWeight: weight.semibold, fontSize: font.small, letterSpacing: ".5px" } }, "黄金三章诊断"),
      h("span", { style: { flex: "1 1 auto" } }),
      Btn({
        size: "sm",
        variant: diag ? "ghost" : "secondary",
        action: "diagnose",
        disabled: s.diagnosisLoading
      }, s.diagnosisLoading ? "诊断中…" : diag ? "↻ 重跑" : "开始诊断")
    ),
    s.diagnosisLoading ? h("div", { style: { ...hintStyle, marginTop: space.sm } }, "正在按词表给前三章打分……") : !diag ? h(
      "div",
      { style: { ...hintStyle, fontSize: font.caption, marginTop: space.sm, lineHeight: 1.7 } },
      "对前三章做确定性打分：钩子强度 / 开场质量 / 冲突密度 / 信息灌输度（0-100）。纯词表算法，零 token —— 与会话里调 novel_diagnose 是同一个函数。"
    ) : h(
      "div",
      { style: { marginTop: space.md } },
      h("div", { style: { ...okStyle, fontSize: font.small, marginBottom: space.sm } }, diag.overall),
      h(
        "div",
        { style: { display: "flex", flexWrap: "wrap", gap: `${space.xs}px ${space.lg}px`, marginBottom: space.sm } },
        ...(diag.perChapter ?? []).map((c) => h(
          "div",
          {
            key: c.chapter,
            style: { fontSize: font.caption, color: color.text3, lineHeight: 1.9 }
          },
          `第 ${c.chapter} 章《${c.title}》`,
          h(
            "div",
            { style: { fontFamily: color.mono, fontSize: font.caption } },
            `钩子 ${c.hook} · 开场 ${c.opening} · 冲突 ${c.conflict} · 灌输 ${c.infodump}`
          )
        ))
      ),
      (diag.issues ?? []).length > 0 ? h(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: `${space.xs}px` } },
        ...(diag.issues ?? []).slice(0, 8).map((it, i) => h("div", {
          key: i,
          style: { ...hintStyle, fontSize: font.caption }
        }, `· ${it}`))
      ) : null
    ),
    s.diagnosisError ? Feedback({ tone: "err" }, s.diagnosisError) : null
  );
  const proposalsBlock = Card(
    { tone: pendingCount > 0 ? "warn" : "plain" },
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm } },
      h("span", { style: { display: "inline-flex", color: color.accent } }, Ico("checkCircle", { size: 14 })),
      h("span", { style: { fontWeight: weight.semibold, fontSize: font.small, letterSpacing: ".5px" } }, "待批准提案"),
      pendingCount > 0 ? Chip({ tone: "warn" }, String(pendingCount)) : null,
      h("span", { style: { flex: "1 1 auto" } }),
      // 常驻刷新：队列只在开书/应用动作时加载——写作会话新建提案后，挂着面板的
      // 用户需要明示入口（焦点自动重拉是兜底）；加载中/动作中不显示避免歧义
      !s.proposalsLoading && !s.proposalBusy ? Btn({ variant: "secondary", size: "sm", action: "reload-proposals", title: "重拉提案队列" }, "刷新") : null,
      s.proposalBusy ? h("span", { style: { ...hintStyle, fontSize: font.caption } }, "处理中…") : null
    ),
    s.proposalsLoading ? h("div", { style: { ...hintStyle, fontSize: font.caption, marginTop: space.sm } }, "加载中…") : s.proposalsError ? h(
      "div",
      { style: { display: "flex", flexDirection: "column", gap: space.xs, marginTop: space.sm } },
      h(
        "div",
        { style: { ...hintStyle, fontSize: font.caption, color: color.danger, lineHeight: 1.7 } },
        `⚠️ 提案队列加载失败：${s.proposalsError}——这**不是**「没有待批」，点重试再拉一次。`
      ),
      Btn({ variant: "secondary", action: "reload-proposals" }, "重试")
    ) : pendingProposals.length === 0 ? h(
      "div",
      { style: { ...hintStyle, fontSize: font.caption, marginTop: space.sm, lineHeight: 1.7 } },
      "没有待批的修订。模型改稿（含面板上的润色/校对）都先落到这里，由你点「应用」才生成新版本。"
    ) : h(
      "div",
      { style: stackStyle(space.xs) },
      ...pendingProposals.map((p) => {
        const busy = s.proposalBusy === p.id;
        const open = s.proposalDetail?.id === p.id;
        const stale = p.status === "superseded";
        const when = p.createdAt ? String(p.createdAt).slice(5, 16).replace("T", " ") : "";
        const what = p.missing ? "⚠️ 提案文件缺失（索引还在、文件被删）——建议直接丢弃" : stale ? "⏳ 已陈旧：它基于的正文版本已被后来的写章/润色顶掉了，应用会把正文改回旧版——丢弃后请让模型基于最新版重提" : p.reason || p.preview || "（模型未附说明——点「查看」读全文再决定）";
        const detail = s.proposalDetail;
        return h(
          "div",
          {
            key: p.id,
            style: {
              display: "flex",
              flexDirection: "column",
              gap: space.xs,
              padding: `${space.sm}px ${space.md}px`,
              borderRadius: "8px",
              background: color.surface2
            }
          },
          // 行 1：哪一章 + 章标题 + 何时提的 + 三个动作
          h(
            "div",
            { style: { display: "flex", alignItems: "center", gap: space.sm, flexWrap: "wrap" } },
            h(
              "span",
              { style: { flex: "1 1 auto", minWidth: 0, fontSize: font.small, fontWeight: weight.semibold } },
              `第 ${p.chapter} 章${p.title ? " · " + p.title : ""}`,
              h(
                "span",
                { style: { ...hintStyle, fontSize: font.caption, marginLeft: space.sm, fontWeight: weight.normal } },
                `${p.id}${when ? " · " + when : ""}`
              )
            ),
            Btn({ size: "sm", action: "proposal-view", id: p.id }, Ico("eye", { size: 13 }), open ? "收起" : "查看"),
            // 陈旧提案没有「应用」：点了只会再撞一次陈旧守卫（且把索引又写一遍）
            stale ? Chip({ tone: "warn" }, "已陈旧") : Btn(
              { size: "sm", variant: "primary", action: "proposal-apply", id: p.id, disabled: busy },
              busy ? "…" : "应用"
            ),
            Btn({ size: "sm", variant: "danger", action: "proposal-discard", id: p.id, disabled: busy }, "丢弃")
          ),
          // 行 2：提案要干嘛（一句话说明 / 摘要）
          h("div", { style: { ...hintStyle, fontSize: font.caption, lineHeight: 1.7 } }, what),
          // 账本变更（可选）：与「应用 / 应用合并稿」**同一次提交**。
          // 按提案 id 分桶——给第 3 章提案敲的行不能粘到第 5 章；留空则不提交，
          // 服务端沿用后台抽取（ledgerExtract），与加这个入口之前完全一致。
          // 只给「还能应用」的提案显示：陈旧/文件缺失的卡片没有提交入口，
          // 摆一个按不下去的输入框等于骗人。
          !stale && !p.missing ? LedgerFields({
            open: s.proposalLedgerOpen?.[p.id] === true,
            fields: {
              toggle: "proposal-ledger-open",
              facts: "proposal-ledger-facts",
              evidence: "proposal-ledger-evidence",
              cognition: "proposal-ledger-cognition"
            },
            values: s.proposalLedger?.[p.id] ?? {},
            result: s.proposalLedgerResult?.[p.id] ?? null,
            pid: p.id,
            resetKey: s.proposalLedgerEpoch?.[p.id] ?? 0,
            ariaPrefix: "提案账本"
          }) : null,
          // 行 3：展开的全文（应用前可通读修订稿）
          open && (detail.loading ? h("div", { style: { ...hintStyle, fontSize: font.caption } }, "加载全文中…") : detail.error ? h("div", { style: { ...errStyle, fontSize: font.caption } }, detail.error) : h(
            "div",
            null,
            h("div", {
              style: {
                maxHeight: "260px",
                overflowY: "auto",
                whiteSpace: "pre-wrap",
                fontSize: font.caption,
                lineHeight: 1.8,
                color: color.text2,
                padding: space.sm,
                borderRadius: "6px",
                background: color.surface1
              }
            }, detail.data?.content ?? "（提案内容为空）"),
            ProposalMergeView({ state: s, proposal: p })
          ))
        );
      })
    )
  );
  const chapterOptions = Array.from({ length: Math.max(1, (s.detail?.chapters ? Object.keys(s.detail.chapters).length : 0) + 1) }, (_, i) => i + 1);
  const editBlock = Card(
    { tone: "plain" },
    // 头部：章节切换 + 写章 + 保存（原「✍️ 本章」常驻条并入，随稿纸一起放在待批准提案下方）
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm, flexWrap: "wrap" } },
      h("span", { style: { display: "inline-flex", color: color.accent } }, Ico("pen", { size: 14 })),
      h("span", { style: { fontWeight: weight.semibold, fontSize: font.small, letterSpacing: ".5px" } }, "本章"),
      h("select", {
        "data-field": "chapterNo",
        value: String(s.chapterNo),
        "aria-label": "切换到第几章",
        style: { ...inputStyle, width: "auto", padding: "3px 6px" }
      }, chapterOptions.map((no) => h("option", { key: no, value: String(no) }, `第 ${no} 章`))),
      Btn(
        { size: "sm", variant: "ghost", action: "write", disabled: s.batchBusy },
        Ico("pen", { size: 13 }),
        s.batchBusy ? "写作中…" : "写章"
      ),
      // 闸门收紧 B 的人通道：人工批准本章细纲（REST /approve，via:'panel'）。
      // requireHumanApprove 开着时这是唯一批准入口；没开时也可用（自批占比看板会区分）。
      Btn(
        { size: "sm", variant: "ghost", action: "approve-outline" },
        Ico("checkCircle", { size: 13 }),
        "批准细纲"
      ),
      h("span", { style: { flex: "1 1 auto" } }),
      Btn({ size: "sm", variant: "primary", action: "save" }, Ico("checkCircle", { size: 13 }), "保存")
    ),
    h(
      "div",
      { style: { ...hintStyle, fontSize: font.caption, marginTop: space.xs, lineHeight: 1.6 } },
      s.chapterNo > maxWritten ? "这一章还没落盘 —— 点「写章」直接过门禁链落盘" : "写章 = 生成新版本（旧稿保留）；润色 / 校对产物是提案"
    ),
    // 保存被门禁拦下：原文必须摆出来（判定逐条可执行），并给一次显式放行。
    // 面板保存与 novel_write_chapter 共用同一套判定，这里不是新规则，是那条规则的可见面。
    s.saveBlocked ? h(
      "div",
      { style: { marginTop: space.sm } },
      Feedback({ tone: "err" }, s.saveBlocked),
      h(
        "div",
        { style: { ...rowWrapStyle(space.xs), marginTop: space.xs } },
        Btn({ size: "sm", variant: "secondary", action: "save-force" }, "仍要保存（跳过内容门禁·记审计）"),
        h(
          "span",
          { style: { ...hintStyle, fontSize: font.caption } },
          "字数不足、账本冲突这类硬判定，「仍要保存」也顶不开"
        )
      )
    ) : null,
    // 账本变更（可选）：与正文**同一次保存**提交。三段格式与写章链 / REST 入参完全同形，
    // 服务端按同一套校验（证据逐字、同章改值冲突拒绝、坏格式 400）；留空则沿用后台抽取。
    // 组件实现在 views/ledger-fields.js（提案面板共用同一份，避免两处措辞/字段名漂移）。
    LedgerFields({
      open: s.ledgerOpen === true,
      fields: { toggle: "ledger-open", facts: "ledger-facts", evidence: "ledger-evidence", cognition: "ledger-cognition" },
      values: { facts: s.ledgerFacts, evidence: s.ledgerEvidence, cognition: s.ledgerCognition },
      result: s.ledgerResult ?? null,
      resetKey: s.ledgerEpoch ?? 0
    }),
    // 润色 / 校对走真端点，产物是提案（点「应用」才生效）
    h(
      "div",
      { style: { ...rowWrapStyle(space.xs), marginTop: space.md } },
      Btn(
        { size: "sm", variant: "secondary", action: "review-options", disabled: s.chapterNo > maxWritten },
        Ico("checkCircle", { size: 13 }),
        s.reviewVisible ? "收起审稿项" : "审稿项"
      ),
      Btn(
        { size: "sm", variant: "accent", action: "polish", disabled: revising !== null || s.chapterNo > maxWritten },
        Ico("sparkle", { size: 13 }),
        revising === "polish" ? "润色中…" : "润色"
      ),
      Btn(
        { size: "sm", variant: "secondary", action: "proofread", disabled: revising !== null || s.chapterNo > maxWritten },
        Ico("eye", { size: 13 }),
        revising === "proofread" ? "校对中…" : "校对"
      ),
      h(
        "span",
        { style: { ...hintStyle, fontSize: font.caption } },
        "产物是提案（在「待批准提案」里点「应用」才生成新版本）"
      ),
      Btn(
        { size: "sm", variant: "ghost", action: "impact", disabled: s.impactLoading || s.chapterNo > maxWritten },
        s.impactLoading ? "核对中…" : "↗ 前章影响"
      )
    ),
    s.reviewVisible ? h(
      "div",
      { style: { marginTop: space.sm, padding: space.sm, borderRadius: "8px", background: color.surface2 } },
      s.reviewLoading ? h("div", { style: hintStyle }, "正在生成审稿项（零 token）…") : null,
      s.reviewError ? Feedback({ tone: "err" }, s.reviewError) : null,
      !s.reviewLoading && !s.reviewError ? h(
        "div",
        null,
        h(
          "div",
          { style: { ...rowWrapStyle(space.xs), marginBottom: space.xs } },
          h("span", { style: hintStyle }, `已选 ${s.reviewSelectedIssueIds.length}/${s.reviewIssues.length} 条；未选意见不会进入提示词`),
          Btn({ size: "sm", variant: "ghost", action: "review-select-all" }, "全选"),
          Btn({ size: "sm", variant: "ghost", action: "review-select-none" }, "全不选")
        ),
        ...s.reviewIssues.map((issue) => h(
          "div",
          {
            key: issue.id,
            style: { display: "flex", alignItems: "flex-start", gap: space.xs, marginBottom: space.xs, fontSize: font.caption, color: color.text2 }
          },
          h("input", {
            type: "checkbox",
            "data-field": "review-issue",
            "data-id": issue.id,
            checked: s.reviewSelectedIssueIds.includes(issue.id),
            disabled: issue.status === "resolved" || issue.status === "stale"
          }),
          h(
            "div",
            { style: { flex: 1 } },
            h(
              "div",
              null,
              issue.status === "resolved" ? Chip({ tone: "ok" }, "已解决") : issue.status === "stale" ? Chip({ tone: "warn" }, "锚点失效") : Chip({ tone: "accent" }, "待处理"),
              ` ¶${issue.paragraph ?? "全章"}：${(issue.issues ?? []).join("；")}`
            ),
            issue.quote ? h("div", { style: { ...hintStyle, marginTop: "2px" } }, `引文：${String(issue.quote).slice(0, 90)}${String(issue.quote).length > 90 ? "…" : ""}`) : null
          ),
          issue.status === "open" || issue.status === void 0 ? Btn({ size: "sm", variant: "ghost", action: "annotation-status", id: issue.id, choice: "resolved" }, "解决") : Btn({ size: "sm", variant: "ghost", action: "annotation-status", id: issue.id, choice: "open", disabled: issue.status === "stale" }, "重开")
        )),
        s.reviewIssues.length === 0 ? h("div", { style: hintStyle }, "没有自动病灶项；可只填作者指导进行定向润色。") : null,
        h("textarea", {
          "data-field": "review-guidance",
          defaultValue: s.reviewGuidance,
          rows: 3,
          placeholder: "作者指导（可选）：只改哪段、保留什么、不要动什么…",
          "aria-label": "润色作者指导",
          style: { ...inputStyle, marginTop: space.xs }
        })
      ) : null
    ) : null,
    ImpactReportView({ state: s }),
    s.error ? Feedback({ tone: "err" }, s.error) : null,
    s.notice ? Feedback({ tone: "ok" }, s.notice) : null,
    // 应用提案后的门禁提示：服务端已把这版正文过了一遍内容门禁（lib/proposals.js），
    // 应用是用户主权（不拦），但「改出了死人复活 / 隐藏人物泄底」必须当场看见。
    s.gateNotice ? h(
      "div",
      {
        role: "alert",
        style: { ...stackStyle(space.xs), marginTop: space.sm, gap: space.xs }
      },
      h(
        "div",
        { style: warnStyle },
        `⚠ 刚应用的第 ${s.gateNotice.chapter} 章 v${s.gateNotice.version} 有门禁提示：`
      ),
      ...(s.gateNotice.blocking ?? []).map((m, i) => h("div", { key: `gb${i}`, style: errStyle }, `✗ ${m}`)),
      ...(s.gateNotice.warnings ?? []).map((m, i) => h("div", { key: `gw${i}`, style: warnStyle }, `· ${m}`))
    ) : null,
    // 未保存离开确认：返回 / 换章前有改动时，先问一句
    s.discardPending ? h(
      "div",
      {
        style: {
          display: "flex",
          alignItems: "center",
          gap: space.sm,
          marginTop: space.md,
          padding: `${space.sm}px ${space.md}px`,
          borderRadius: "8px",
          background: tint(color.warn, 12),
          border: `1px solid ${tint(color.warn, 30)}`
        }
      },
      h("span", { style: { flex: "1 1 auto", fontSize: font.small, color: color.warn } }, "本章有未保存的改动"),
      Btn({ size: "sm", variant: "danger", action: "discard-confirm" }, "丢弃改动"),
      Btn({ size: "sm", action: "discard-cancel" }, "取消")
    ) : null,
    // 稿纸区（key 带版本号，刷新章节时强制重建以吸收新的 defaultValue）
    h("textarea", {
      "data-field": "draft",
      key: `draft-${s.draftVersion}`,
      defaultValue: s.draft,
      placeholder: "本章正文…",
      "aria-label": "本章正文",
      rows: 9,
      style: { ...manuscriptStyle, marginTop: space.md, display: "block" }
    }),
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.xs, marginTop: space.sm, flexWrap: "wrap" } },
      Btn({ size: "sm", variant: "ghost", action: "refresh" }, Ico("refresh", { size: 13 }), "刷新"),
      // 导出：格式与 novel_export 同口径（md/txt/docx/epub），可勾「按卷拆分」（卷区间读全书大纲）。
      h("select", {
        "data-field": "export-format",
        value: s.exportFormat ?? "txt",
        "aria-label": "导出格式",
        title: "导出格式",
        style: { ...inputStyle, width: "auto", padding: "3px 6px" }
      }, [["txt", "TXT"], ["md", "Markdown"], ["docx", "Word"], ["epub", "EPUB"]].map(([v, label]) => h("option", { key: v, value: v }, label))),
      Btn(
        { size: "sm", variant: "ghost", action: "export", disabled: s.exporting },
        Ico("download", { size: 13 }),
        s.exporting ? "导出中…" : "导出"
      ),
      h(
        "label",
        {
          style: { display: "inline-flex", alignItems: "center", gap: "4px", fontSize: font.caption, color: color.text2, cursor: "pointer" },
          title: "按全书大纲的卷区间一卷一个文件（与 novel_export split_volumes 同口径）"
        },
        h("input", { type: "checkbox", "data-field": "export-split", checked: s.exportSplit === true }),
        "按卷拆分"
      ),
      Btn({ size: "sm", variant: "ghost", action: "goto-lorebook", id: s.selected }, Ico("book", { size: 13 }), "世界书"),
      h("span", { style: { flex: "1 1 auto" } }),
      s.deleteState === "confirm" ? Btn({ size: "sm", action: "delete-cancel" }, "取消删除") : null,
      // 'busy'（请求在途）也必须有自己的样子：只判 'confirm' 会让按钮在 await
      // 窗口里退回「删除」，看着像确认被吞掉。控制器已忽略重复点击，这里补视觉。
      Btn(
        { size: "sm", variant: "danger", action: "delete", disabled: s.deleteState === "busy" },
        s.deleteState === "busy" ? "删除中…" : s.deleteState === "confirm" ? "确认删除这本书？" : "删除"
      )
    ),
    // 能力边界（0.13.2 起如实呈现）：写章/诊断/体检面板直做；导入与全量审计仍在会话
    h(
      "div",
      { style: { ...hintStyle, fontSize: font.caption, marginTop: space.md, lineHeight: 1.7 } },
      "写章（走门禁链落盘）、黄金三章诊断、全书体检都已在面板直做。仍需会话的：",
      h("code", {
        style: {
          fontFamily: color.mono,
          background: color.surface2,
          borderRadius: "4px",
          padding: "0 4px"
        }
      }, "novel_import"),
      "（导书）、带一致性/平台审稿/敏感自查参数的 ",
      h("code", {
        style: {
          fontFamily: color.mono,
          background: color.surface2,
          borderRadius: "4px",
          padding: "0 4px"
        }
      }, "novel_audit"),
      "（结果进审计流，面板的机审子集已在「全书体检」覆盖）。"
    )
  );
  const batch = s.batchResult;
  const batchCheckpoint = s.batchResult?.checkpoint ?? s.detail?.batchCheckpoint;
  const batchBlock = Card(
    { pad: space.md },
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm, marginBottom: space.md } },
      h("span", { style: { display: "inline-flex", color: color.accent } }, Ico("bolt", { size: 14 })),
      h("span", {
        style: {
          fontWeight: weight.semibold,
          fontSize: font.small,
          color: color.text,
          letterSpacing: ".5px",
          lineHeight: 1.4
        }
      }, `批量起草（从第 ${s.batchFrom ?? nextNo} 章起 ${s.batchCount ?? 3} 章）`)
    ),
    h(
      "div",
      { style: { ...hintStyle, fontSize: font.caption, lineHeight: 1.7, marginBottom: space.md } },
      "并发生成、串行提交：每一章照样过机审、内容门禁、账本、契约指标，",
      "单章被拦下不影响其它章。没有细纲或细纲未批准的章会直接被挡（可勾选强制）。"
    ),
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm, flexWrap: "wrap" } },
      // label 包住控件：点文字即聚焦输入框，读屏也能念出字段名
      h(
        "label",
        { style: { display: "flex", alignItems: "center", gap: space.xs, fontSize: font.small, color: color.text3 } },
        "起始章",
        h("input", {
          "data-field": "batch-from",
          type: "number",
          min: 1,
          value: String(s.batchFrom ?? nextNo),
          style: { ...inputStyle, width: "64px" }
        })
      ),
      h(
        "label",
        { style: { display: "flex", alignItems: "center", gap: space.xs, fontSize: font.small, color: color.text3 } },
        "数量",
        h("input", {
          "data-field": "batch-count",
          type: "number",
          min: 1,
          max: 20,
          value: String(s.batchCount ?? 3),
          style: { ...inputStyle, width: "64px" }
        })
      ),
      h(
        "label",
        { style: { display: "flex", alignItems: "center", gap: space.xs, fontSize: font.small, color: color.text3 } },
        "并发",
        h("select", {
          "data-field": "batch-concurrency",
          value: String(s.batchConcurrency ?? 1),
          style: { ...inputStyle, width: "auto", padding: "3px 6px" }
        }, [1, 2, 3, 4].map((n) => h("option", { key: n, value: String(n) }, String(n))))
      )
    ),
    h(
      "label",
      { style: { display: "flex", alignItems: "center", gap: space.xs, fontSize: font.caption, color: color.text3, marginTop: space.sm } },
      h("input", {
        "data-field": "batch-force",
        type: "checkbox",
        defaultChecked: s.batchForce === true
      }),
      "强制：跳过「细纲未批准 / 熔断计数」两道（内容门禁不跳）"
    ),
    h(
      "div",
      { style: { marginTop: space.md, display: "flex", gap: space.sm, flexWrap: "wrap", alignItems: "center" } },
      Btn(
        { variant: "primary", action: "draft-batch", disabled: s.batchBusy },
        s.batchBusy ? "起草中…（可能几分钟）" : "开始批量起草"
      ),
      (() => {
        const ck = s.detail?.batchCheckpoint;
        if (!ck || ck.status === "done" || s.batchBusy) return null;
        return Btn(
          { variant: "ghost", action: "draft-batch-resume" },
          `继续上次批量（第${ck.from}–${Number(ck.from) + Number(ck.count) - 1} 章，已落 ${Array.isArray(ck.completed) ? ck.completed.length : 0}）`
        );
      })()
    ),
    batch ? h(
      "div",
      { style: { marginTop: space.lg } },
      h(
        "div",
        { style: { display: "flex", flexWrap: "wrap", gap: space.sm, marginBottom: space.sm } },
        StatTile({ value: batch.stats?.committed ?? 0, label: "落盘", tone: "ok" }),
        StatTile({ value: batch.stats?.failed ?? 0, label: "被拦", tone: (batch.stats?.failed ?? 0) > 0 ? "danger" : "neutral" }),
        StatTile({ value: batch.concurrency ?? 1, label: "并发" })
      ),
      ...(batch.warnings ?? []).map((w, i) => h("div", { key: i, style: { ...hintStyle, fontSize: font.caption } }, `· ${w}`)),
      batchCheckpoint?.records?.length > 0 ? null : h("div", { style: { marginTop: space.sm } }, ...(batch.results ?? []).map(batchRow))
    ) : null,
    h(BatchRecordsView, { checkpoint: batchCheckpoint }),
    h(RecoveryCandidatesView, { candidates: s.detail?.recoveryCandidates })
  );
  const charView = s.detail?.charView ?? null;
  const customChars = charView?.charLimits ?? "";
  const charsBusy = s.charsSaving === true;
  const charLimitsBlock = Card(
    { tone: s.charsError ? "danger" : "plain" },
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm, flexWrap: "wrap" } },
      h("span", { style: { display: "inline-flex", color: color.accent } }, Ico("pen", { size: 14 })),
      h("span", { style: { fontWeight: weight.semibold, fontSize: font.small, letterSpacing: ".5px" } }, "每章字数"),
      charView ? Chip(
        { tone: charView.charSource === "custom" ? "ok" : "accent" },
        `${charView.charMin}–${charView.charMax} 字`
      ) : null,
      charView ? h(
        "span",
        { style: { ...hintStyle, fontSize: font.caption } },
        `出处：${charView.charSource === "custom" ? "本书自定义" : charView.charSource === "platform" ? "投放平台口径" : "插件默认"}`
      ) : null
    ),
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm, marginTop: space.sm } },
      h("input", {
        // key 带当前值与书名：换书/保存成功后重挂，输入框照实回显盘上的值
        key: `chars-${s.selected ?? ""}-${customChars}`,
        "data-field": "chars-value",
        defaultValue: customChars,
        placeholder: "如 2500-3500；留空＝跟随平台/默认",
        "aria-label": "本书每章字数区间",
        style: { ...inputStyle, flex: "1 1 auto", maxWidth: "220px" }
      }),
      Btn({ variant: "primary", size: "sm", action: "save-chars", disabled: charsBusy }, charsBusy ? "保存中…" : "保存"),
      customChars !== "" ? Btn({ variant: "ghost", size: "sm", action: "clear-chars", disabled: charsBusy }, "清除自定义") : null
    ),
    h(
      "div",
      { style: { ...hintStyle, fontSize: font.caption, marginTop: space.xs } },
      "设了它，写章门禁、写前简报、细纲容量、提案与润色的上下限、novel_audit 全按这个区间判——只改一处，六条链一起变。"
    ),
    s.charsError ? h("div", { style: { ...errStyle, fontSize: font.small, marginTop: space.xs } }, s.charsError) : null
  );
  const maint = s.maintenance;
  const backups = maint?.backups ?? [];
  const trashItems = maint?.trash ?? [];
  const maintPending = s.maintPending;
  const maintBusy = s.maintBusy === true;
  const pendingState = maintPending ?? null;
  const isArmed = (kind, id) => pendingState !== null && pendingState.kind === kind && (id === void 0 || String(pendingState.payload?.backupId ?? pendingState.payload?.v ?? "") === String(id));
  const maintenanceBlock = Card(
    { tone: "plain" },
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm, flexWrap: "wrap" } },
      h("span", { style: { display: "inline-flex", color: color.warn } }, Ico("warning", { size: 14 })),
      h("span", { style: { fontWeight: weight.semibold, fontSize: font.small, letterSpacing: ".5px" } }, "维护操作"),
      Chip({ tone: "neutral" }, `快照 ${backups.length}`),
      Chip({ tone: "neutral" }, `回收站 ${trashItems.length}`),
      maint?.rollbackPoint ? Chip({ tone: "warn" }, `回退点 第${maint.rollbackPoint}章`) : null,
      h("span", { style: { flex: "1 1 auto" } }),
      Btn(
        { size: "sm", variant: "ghost", action: "maintenance-load", disabled: s.maintenanceLoading === true },
        s.maintenanceLoading === true ? "读取中…" : "刷新"
      )
    ),
    h(
      "div",
      { style: { ...hintStyle, fontSize: font.caption, marginTop: space.sm, lineHeight: 1.7 } },
      "破坏性动作在模型面已上锁（人工闸默认开）——这里是作者通道。点一次上膛，再点一次才执行。回退只归档旧线章，正文版本文件与账本行全保留不删。"
    ),
    s.maintenanceError ? Feedback({ tone: "err" }, s.maintenanceError) : null,
    maintPending ? h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm, marginTop: space.sm, flexWrap: "wrap" } },
      h("span", { style: { ...warnStyle, flex: "1 1 auto", minWidth: 0 } }, `确认执行：${maintPending.label}`),
      Btn({ size: "sm", variant: "danger", action: "maint-confirm", disabled: maintBusy }, maintBusy ? "执行中…" : "确认执行"),
      Btn({ size: "sm", variant: "ghost", action: "maint-cancel" }, "取消")
    ) : null,
    // 快照恢复
    h("div", { style: { marginTop: space.md, fontSize: font.caption, color: color.text2, fontWeight: weight.semibold } }, "书稿快照"),
    backups.length === 0 ? h("div", { style: { ...hintStyle, fontSize: font.caption, marginTop: space.xs } }, "还没有快照（写章 / 提案应用 / 面板保存会自动拍一份）。") : h(
      "div",
      { style: { ...stackStyle(space.xs), marginTop: space.xs } },
      ...backups.slice(0, 5).map((b) => h(
        "div",
        { style: { display: "flex", alignItems: "center", gap: space.sm } },
        h(
          "span",
          { style: { flex: "1 1 auto", minWidth: 0, fontSize: font.caption, color: color.text3, wordBreak: "break-all" } },
          `${b.at ?? b.id} · ${b.reason ?? ""} · ${b.fileCount ?? 0} 文件`
        ),
        Btn({
          size: "sm",
          variant: isArmed("restore_backup", b.id) ? "danger" : "ghost",
          action: "maint-arm",
          "data-kind": "restore_backup",
          id: b.id,
          "data-label": `从快照 ${b.id} 恢复`,
          disabled: maintBusy
        }, isArmed("restore_backup", b.id) ? "确认恢复？" : "恢复")
      ))
    ),
    // 回退
    h("div", { style: { marginTop: space.md, fontSize: font.caption, color: color.text2, fontWeight: weight.semibold } }, "回退旧线"),
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm, marginTop: space.xs, flexWrap: "wrap" } },
      h("input", {
        ...inputStyle,
        type: "number",
        min: 1,
        "data-field": "maint-to",
        defaultValue: s.maintTo ?? "",
        placeholder: "回退到第 N 章"
      }),
      Btn({
        size: "sm",
        variant: isArmed("rollback") ? "danger" : "ghost",
        action: "maint-arm",
        "data-kind": "rollback",
        "data-label": "执行回退（归档旧线章）",
        disabled: maintBusy
      }, isArmed("rollback") ? "确认回退？" : "执行回退"),
      Btn({
        size: "sm",
        variant: isArmed("rollback_cancel") ? "danger" : "ghost",
        action: "maint-arm",
        "data-kind": "rollback_cancel",
        "data-label": "撤销最近一次回退",
        disabled: maintBusy
      }, isArmed("rollback_cancel") ? "确认撤销？" : "撤销回退")
    ),
    // 承诺书回退
    h("div", { style: { marginTop: space.md, fontSize: font.caption, color: color.text2, fontWeight: weight.semibold } }, "承诺书修订"),
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm, marginTop: space.xs, flexWrap: "wrap" } },
      h("input", {
        ...inputStyle,
        type: "number",
        min: 1,
        "data-field": "maint-promise-v",
        defaultValue: s.maintPromiseV ?? "",
        placeholder: "回退到第 v 版"
      }),
      Btn({
        size: "sm",
        variant: isArmed("promise_restore") ? "danger" : "ghost",
        action: "maint-arm",
        "data-kind": "promise_restore",
        "data-label": "承诺书回退旧版",
        disabled: maintBusy
      }, isArmed("promise_restore") ? "确认回退？" : "回退承诺书"),
      h(
        "span",
        { style: { ...hintStyle, fontSize: font.caption } },
        `共 ${(maint?.promiseRevisions ?? []).length} 个历史版本`
      )
    ),
    // 回收站
    h("div", { style: { marginTop: space.md, fontSize: font.caption, color: color.text2, fontWeight: weight.semibold } }, "回收站"),
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm, marginTop: space.xs, flexWrap: "wrap" } },
      h(
        "span",
        { style: { flex: "1 1 auto", minWidth: 0, fontSize: font.caption, color: color.text3 } },
        trashItems.length === 0 ? "回收站是空的。" : `回收站里有 ${trashItems.length} 条，清空后不可恢复。`
      ),
      Btn({
        size: "sm",
        variant: isArmed("purge_trash") ? "danger" : "ghost",
        action: "maint-arm",
        "data-kind": "purge_trash",
        "data-label": "清空回收站（不可恢复）",
        disabled: maintBusy || trashItems.length === 0
      }, isArmed("purge_trash") ? "确认清空？" : "清空回收站")
    )
  );
  let tabView;
  switch (s.detailTab) {
    case "assets":
      tabView = ProjectOverviewView({ state: s });
      break;
    case "check":
      tabView = h(
        "div",
        { style: stackStyle(space.lg) },
        strategyBlock,
        dashboardBlock,
        continuityBlock,
        diagnosisBlock,
        maintenanceBlock
      );
      break;
    case "proposals":
      tabView = h(
        "div",
        { style: stackStyle(space.lg) },
        proposalsBlock,
        ExtractionProposalView({ state: s })
      );
      break;
    case "batch":
      tabView = batchBlock;
      break;
    case "chapters":
      tabView = ChapterListView({ state: s });
      break;
    case "write":
    default:
      tabView = h("div", { style: stackStyle(space.lg) }, editBlock, charLimitsBlock);
  }
  const pinned = h("div", {
    style: {
      position: "sticky",
      top: 0,
      zIndex: 3,
      background: color.base,
      display: "flex",
      flexDirection: "column",
      gap: space.sm,
      padding: `2px 0 ${space.sm}px`
    }
  }, crumb, Segmented({ tab: s.detailTab }));
  return h(
    "div",
    { style: stackStyle(space.lg) },
    pinned,
    SessionFatigueBanner({ session: s.detail?.session, copied: s.copiedHandoff === true, rotatePending: s.rotatePending === true }),
    tabView
  );
}

// lib/store.js
var PLATFORM_PROFILES = {
  qidian: { id: "qidian", name: "起点", minChapterChars: 2e3, maxChapterChars: 4e3, landing: "" },
  fanqie: { id: "fanqie", name: "番茄", minChapterChars: 1500, maxChapterChars: 3e3, landing: "2800–2990" },
  // 晋江：订阅制按千字计费，全勤基准档 3000 字/日、月度底线「每章不少于 3000」——下限是硬的
  // （字数即收入，短章是读者实亏与高频差评源）；上限 6000，手机端长章同样掉追读，宁拆章。
  jjwxc: { id: "jjwxc", name: "晋江", minChapterChars: 3e3, maxChapterChars: 6e3, landing: "" },
  // 七猫：免费流（广告分成），完读率/阅读时长导向同番茄；日更 4000 惯例常拆两章 → 单章 2000–3500
  //（作家助手硬底线是单章 >500，但那只是能发的下限，不是能留住人的下限）。
  qimao: { id: "qimao", name: "七猫", minChapterChars: 2e3, maxChapterChars: 3500, landing: "" },
  // 飞卢：单章区间是两段式——上架前 1500–2000、上架后 2500–5050（2026-06 前后公开规则；
  // VIP 章不满 1000 字不计费、不计入全勤；日更保底 4000、全勤 6000）。单一档案装不下两段，
  // 这里取包络 1500–5050：写作门禁按包络放行，细口径由 reviewFeilu 的字数项分带给 advice
  // （两带间隙 2001–2499 单独 warn，不冒充合格）。
  feilu: { id: "feilu", name: "飞卢", minChapterChars: 1500, maxChapterChars: 5050, landing: "" }
};
var PLATFORM_IDS = Object.keys(PLATFORM_PROFILES);
function sameEntryId(a, b) {
  if (a === void 0 || a === null || b === void 0 || b === null) return false;
  return String(a) === String(b);
}

// src/client/views/lorebook.js
function LorebookView({ state: s }) {
  const editing = s.loreForm.mode !== "none";
  const on = s.loreEntries.filter((e) => e.enabled !== false).length;
  return h(
    "div",
    { style: stackStyle(space.lg) },
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm } },
      Btn({ variant: "ghost", size: "sm", action: "back-from-lore" }, "← 返回"),
      h("span", { style: { fontWeight: weight.semibold, fontSize: font.lead } }, "世界书"),
      h("span", { style: { ...hintStyle, fontSize: font.caption } }, `${on}/${s.loreEntries.length} 条启用`),
      h("span", { style: { flex: "1 1 auto" } }),
      Btn({ size: "sm", variant: "primary", action: "lore-new" }, "＋ 新建")
    ),
    s.error ? Feedback({ tone: "err" }, s.error) : null,
    s.notice ? Feedback({ tone: "ok" }, s.notice) : null,
    // 新建 / 编辑表单
    editing ? Card(
      { tone: "accent", pad: space.md },
      h(
        "div",
        { style: { fontWeight: weight.semibold, fontSize: font.small, marginBottom: space.sm } },
        s.loreForm.mode === "new" ? "新建条目" : "编辑条目"
      ),
      h(
        "div",
        { style: stackStyle(space.sm) },
        h("input", { "data-field": "lore-name", defaultValue: s.loreForm.name, placeholder: "条目名称（如：城西乱葬岗）", "aria-label": "条目名称", style: inputStyle }),
        h("input", { "data-field": "lore-keywords", defaultValue: s.loreForm.keywords, placeholder: "触发关键词，逗号分隔（如：乱葬岗,红泥）", "aria-label": "触发关键词", style: inputStyle }),
        h("textarea", {
          "data-field": "lore-content",
          defaultValue: s.loreForm.content,
          placeholder: "注入内容：这段设定会原样进上下文，写清事实而不是氛围词。",
          "aria-label": "注入内容",
          rows: 4,
          style: { ...inputStyle, lineHeight: 1.8, resize: "vertical" }
        }),
        h(
          "div",
          { style: { display: "flex", alignItems: "center", gap: space.lg, flexWrap: "wrap" } },
          h(
            "label",
            { style: { display: "flex", alignItems: "center", gap: space.xs, fontSize: font.small, color: color.text2 } },
            h("input", { "data-field": "lore-always", type: "checkbox", defaultChecked: s.loreForm.alwaysActive }),
            "常驻注入"
          ),
          h(
            "label",
            { style: { display: "flex", alignItems: "center", gap: space.xs, fontSize: font.small, color: color.text2 } },
            "优先级",
            h("input", {
              "data-field": "lore-priority",
              type: "number",
              defaultValue: s.loreForm.priority,
              style: { ...inputStyle, width: "64px" }
            })
          )
        ),
        h(
          "div",
          { style: { display: "flex", gap: space.sm } },
          Btn({ variant: "primary", action: "lore-save", disabled: s.loreBusy }, s.loreBusy ? "保存中…" : "保存"),
          Btn({ action: "lore-cancel" }, "取消")
        )
      )
    ) : null,
    // 加载失败横幅（不变量 17：失败必须可见——空列表 ≠ 没有条目）
    s.loreError ? h(
      "div",
      { style: { ...hintStyle, fontSize: font.caption, color: color.danger, marginBottom: space.sm, lineHeight: 1.7 } },
      `⚠️ ${s.loreError}——点「刷新」重试；修好前不要当成条目已清空。`
    ) : null,
    // 条目列表
    s.loreEntries.length === 0 ? Empty({
      icon: Ico("book", { size: 22 }),
      title: "还没有世界书条目",
      hint: "世界书是「按关键词自动注入」的设定库：写到的词一出现，对应设定就会进上下文，不必每次重复交代。"
    }) : h(
      "div",
      { style: stackStyle(space.sm) },
      ...s.loreEntries.map((entry) => h(
        "div",
        {
          key: entry.id,
          style: { ...card({ pad: space.md }), opacity: entry.enabled !== false ? 1 : 0.62 }
        },
        h(
          "div",
          { style: { display: "flex", alignItems: "center", gap: space.sm, flexWrap: "wrap" } },
          h("span", {
            style: {
              fontWeight: weight.semibold,
              fontSize: font.small,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              minWidth: 0
            }
          }, entry.name),
          entry.always_active ? Chip({ tone: "accent" }, "常驻") : null,
          entry.enabled === false ? Chip({ tone: "danger" }, "已停用") : null,
          h("span", { style: { flex: "1 1 auto" } }),
          Mono({}, `P${entry.priority}`)
        ),
        entry.keywords?.length ? h(
          "div",
          { style: { display: "flex", gap: space.xs, flexWrap: "wrap", marginTop: space.sm } },
          ...entry.keywords.map((k, i) => Chip({ key: i }, k))
        ) : h(
          "div",
          { style: { ...hintStyle, fontSize: font.caption, marginTop: space.xs } },
          entry.always_active ? "无关键词 —— 靠「常驻」注入" : "无关键词 —— 不会被触发，等于没注入"
        ),
        entry.content ? h("div", {
          style: {
            ...hintStyle,
            fontSize: font.caption,
            marginTop: space.sm,
            lineHeight: 1.7,
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
            overflow: "hidden"
          }
        }, entry.content) : null,
        h(
          "div",
          { style: { display: "flex", gap: space.xs, marginTop: space.sm, flexWrap: "wrap", alignItems: "center" } },
          Btn({ size: "sm", variant: "ghost", action: "lore-edit", id: entry.id }, "编辑"),
          Btn(
            { size: "sm", variant: "ghost", action: "lore-toggle", id: entry.id },
            entry.enabled === false ? "启用" : "停用"
          ),
          h("span", { style: { flex: "1 1 auto" } }),
          // 删除两步确认：第一次点只点亮确认行（控制器 lore-delete 分支），
          // 误触可取消——条目一删关键词/优先级/内容全没了，不能一键即走。
          sameEntryId(s.loreDeleteId, entry.id) ? h(
            "span",
            { style: { display: "flex", alignItems: "center", gap: space.xs } },
            Btn({ size: "sm", action: "lore-delete-cancel" }, "取消删除"),
            Btn(
              { size: "sm", variant: "danger", action: "lore-delete", id: entry.id, disabled: s.loreBusy },
              s.loreBusy ? "删除中…" : "确认删除这条设定？"
            )
          ) : Btn({ size: "sm", variant: "danger", action: "lore-delete", id: entry.id }, "删除")
        )
      ))
    ),
    h(
      "p",
      { style: { ...hintStyle, fontSize: font.caption, margin: 0, lineHeight: 1.7 } },
      "关键词命中的条目 + 常驻条目会一起进上下文；同一轮内容里优先级高的在前。"
    )
  );
}

// src/client/restart-command.js
var RESTART_COMMAND = 'pkill -f "dsh.*web" && dsh web   # 若用 --profile 启动，补上原来的 --profile 参数';

// src/client/views/settings.js
var CONTROL_WIDTH = "100px";
function KnobRow({ knob, draft }) {
  const { key, label, type, options, min, max, hint, where, current, atDefault } = knob;
  const changed = draft !== void 0;
  const shown = changed ? draft : current;
  const controlStyle = { ...inputStyle, width: type === "bool" ? "auto" : CONTROL_WIDTH };
  let control;
  if (type === "bool") {
    control = h("input", {
      type: "checkbox",
      "data-field": `host-${key}`,
      defaultChecked: shown === true,
      "aria-label": label,
      style: { ...controlStyle, width: "16px", height: "16px", cursor: "pointer", accentColor: color.accent }
    });
  } else if (type === "enum") {
    control = h("select", {
      "data-field": `host-${key}`,
      defaultValue: shown ?? "",
      "aria-label": label,
      style: controlStyle
    }, ...(options ?? []).map((o) => h("option", { key: o, value: o }, o)));
  } else if (type === "int") {
    control = h("input", {
      type: "number",
      "data-field": `host-${key}`,
      defaultValue: shown ?? "",
      min: min ?? 1,
      max: max ?? 100,
      "aria-label": label,
      style: controlStyle
    });
  } else {
    control = h("span", { style: { fontSize: font.caption, color: color.text3 } }, String(shown ?? "—"));
  }
  return h(
    "div",
    {
      style: {
        display: "flex",
        flexDirection: "column",
        gap: "3px",
        padding: `${space.sm}px 0`,
        borderTop: `1px solid ${color.border1}`
      }
    },
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm } },
      h("span", { style: { flex: "1 1 auto", minWidth: 0, fontWeight: weight.medium, fontSize: font.small, color: color.text } }, label),
      control,
      changed ? Chip({ tone: "accent" }, "待保存") : atDefault === false ? Chip({}, "改过") : null
    ),
    h("span", { style: { fontSize: font.caption, color: color.text2, lineHeight: 1.6 } }, hint),
    where ? h("span", { style: { fontSize: font.caption, color: color.textDim, fontFamily: color.mono, wordBreak: "break-all" } }, where) : null
  );
}
function KnobGroup({ icon, title, sub }, ...children) {
  return Card(
    { tone: "plain" },
    Section(
      {
        icon: icon ? Ico(icon, { size: 13 }) : null,
        title,
        right: sub ? h("span", { style: { fontSize: font.caption, color: color.text3 } }, sub) : null
      },
      h("div", { style: stackStyle(0) }, ...children)
    )
  );
}
var HOST_GROUPS = [
  { id: "gates", icon: "shield", title: "人工闸门", sub: "收紧模型的自作主张" },
  { id: "detection", icon: "target", title: "检测口径", sub: "抓得住又不误伤" },
  { id: "engines", icon: "bolt", title: "可选引擎", sub: "要额外花钱的开关" }
];
function HostKnobs({ hostKnobs, draft }) {
  if (!Array.isArray(hostKnobs) || hostKnobs.length === 0) {
    return Card(
      { tone: "plain" },
      Section(
        { icon: Ico("bolt", { size: 13 }), title: "全局开关" },
        h(
          "span",
          { style: { fontSize: font.small, color: color.text3, lineHeight: 1.7 } },
          "读不到宿主配置——服务可能没起或版本不匹配，刷新面板再试。"
        )
      )
    );
  }
  const shown = /* @__PURE__ */ new Set();
  const sections = HOST_GROUPS.map((g) => {
    const rows = hostKnobs.filter((k) => k.group === g.id);
    rows.forEach((k) => shown.add(k.key));
    return rows.length > 0 ? KnobGroup(
      { icon: g.icon, title: g.title, sub: g.sub },
      ...rows.map((k) => KnobRow({ knob: k, draft: draft?.[k.key] }))
    ) : null;
  }).filter(Boolean);
  const rest = hostKnobs.filter((k) => !shown.has(k.key));
  if (rest.length > 0) {
    sections.push(KnobGroup(
      { icon: "layers", title: "其他", sub: `${rest.length} 项` },
      ...rest.map((k) => KnobRow({ knob: k, draft: draft?.[k.key] }))
    ));
  }
  return h("div", { style: stackStyle(space.md) }, ...sections);
}
function HostSaveBar({ draftCount, saving, savedAt, error, notice, writable }) {
  if (writable === false) return null;
  const busy = saving === true;
  const recent = savedAt && Date.now() - savedAt < 12e3;
  return h(
    "div",
    { style: stackStyle(space.xs) },
    // 说明文字与按钮同一行：文字吃剩余宽度（窄了在行内折行），按钮贴右
    // flexWrap:'wrap' 是必须的：说明文字 minWidth:0 会被压成中文逐字竖排的细条
    //（flex 收缩到内容最小宽度），窄栏下这行会长成一列字。允许折行才对。
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm, flexWrap: "wrap" } },
      h(
        "span",
        { style: { flex: "1 1 auto", minWidth: 0, fontSize: font.caption, color: color.text3, lineHeight: 1.6 } },
        "保存后 dsh 自动重载插件（约 2 秒），面板会短暂刷新；会话和书稿不受影响。"
      ),
      draftCount > 0 ? Chip({ tone: "accent" }, `${draftCount} 项待保存`) : null,
      recent ? Chip({ tone: "ok" }, "正在重载…") : null,
      draftCount > 0 && !busy ? Btn({ variant: "ghost", size: "sm", action: "reset-host-config" }, "撤销") : null,
      // 没改动也保持可点：点击由控制器回「没有要保存的改动」，不把按钮做成点不动的死键
      Btn(
        { variant: "primary", size: "sm", action: "save-host-config", disabled: busy },
        busy ? "保存中…" : "保存并重载"
      )
    ),
    error ? Feedback({ tone: "err" }, error) : null,
    notice && !error ? Feedback({ tone: "ok" }, notice) : null
  );
}
function RestartCommandCard({ copied }) {
  return Card(
    { tone: "plain" },
    Section(
      { icon: Ico("bolt", { size: 13 }), title: "硬重启命令" },
      h(
        "div",
        { style: { display: "flex", alignItems: "center", gap: space.sm } },
        h("code", {
          style: {
            flex: "1 1 auto",
            minWidth: 0,
            fontFamily: color.mono,
            fontSize: font.caption,
            color: color.text2,
            background: color.inset,
            border: `1px solid ${color.border1}`,
            borderRadius: radius.sm,
            padding: `6px ${space.sm}px`,
            lineHeight: 1.5,
            wordBreak: "break-all"
          }
        }, RESTART_COMMAND),
        h(
          "span",
          { style: { position: "relative", flex: "none" } },
          Btn({ variant: "secondary", size: "sm", action: "copy-restart-cmd", title: "复制命令后到终端执行" }, "复制"),
          copied ? h("span", {
            role: "status",
            style: {
              position: "absolute",
              right: 0,
              bottom: "calc(100% + 6px)",
              padding: "3px 8px",
              borderRadius: radius.sm,
              // 主题语义色，不写死深色（浅色主题下写死的深底 + 白字是全项目唯一的孤例，
              // 且不随主题翻转）。外描边用 border2 保证与卡片有边界。
              background: color.surface3,
              color: color.text,
              border: `1px solid ${color.border2}`,
              fontSize: font.caption,
              lineHeight: 1.5,
              whiteSpace: "nowrap",
              pointerEvents: "none",
              zIndex: 2,
              boxShadow: "0 2px 8px rgba(0,0,0,.25)"
            }
          }, "复制成功") : null
        )
      )
    )
  );
}
function VersionCard({ state: s }) {
  const current = s.version || (typeof window !== "undefined" ? window.__NOVEL_FORGE_VERSION__ : "") || "";
  const info = s.updateInfo ?? null;
  const busy = s.updateChecking === true;
  return Card(
    { tone: "plain" },
    Section(
      {
        icon: Ico("bolt", { size: 13 }),
        title: "版本与更新",
        right: h(
          "span",
          { style: { display: "flex", alignItems: "center", gap: space.xs } },
          Chip({}, "v" + (current || "?")),
          Btn(
            { variant: "secondary", size: "sm", action: "check-update", disabled: busy },
            busy ? "检测中…" : "检测更新"
          )
        )
      },
      h(
        "span",
        { style: { fontSize: font.caption, color: color.text3, lineHeight: 1.7 } },
        "检测只读 npm registry 的最新版本号，不自动安装；升级命令自己在终端执行。"
      ),
      s.updateError ? h("div", { style: { marginTop: space.sm } }, Feedback({ tone: "err" }, s.updateError)) : null,
      info ? h(
        "div",
        { style: { marginTop: space.sm, display: "flex", flexDirection: "column", gap: space.xs } },
        h(
          "div",
          { style: { display: "flex", alignItems: "center", gap: space.xs, flexWrap: "wrap" } },
          Chip(
            { tone: info.available ? "warn" : info.relation === "current" ? "ok" : "neutral" },
            info.available ? `有新版本 v${info.latest}` : info.relation === "current" ? "已是最新" : `registry v${info.latest}`
          ),
          h("span", { style: { fontSize: font.caption, color: color.text2, lineHeight: 1.7 } }, info.message || "")
        ),
        info.available ? h(
          "div",
          { style: { display: "flex", alignItems: "center", gap: space.xs, flexWrap: "wrap" } },
          h("span", { style: { fontSize: font.caption, color: color.text3 } }, "升级命令："),
          Mono({}, info.command || "npm install -g dsh-novel-forge@latest")
        ) : null,
        info.checkedAt ? h("span", { style: { fontSize: font.caption, color: color.textDim } }, `检测时间 ${info.checkedAt}`) : null
      ) : null
    )
  );
}
function BookSettingHint() {
  return h(
    "div",
    {
      style: {
        display: "flex",
        gap: space.sm,
        alignItems: "flex-start",
        fontSize: font.caption,
        color: color.text3,
        lineHeight: 1.7,
        padding: `0 ${space.xs}px`
      }
    },
    Ico("book", { size: 12 }),
    h(
      "span",
      null,
      "每章字数、投放平台、本书偏好属于单本书：打开书 → 详情页改，或在会话里让模型改。"
    )
  );
}
function CapabilityFold() {
  const cap = (can, text) => h(
    "div",
    { style: { display: "flex", gap: space.sm, alignItems: "flex-start", fontSize: font.small } },
    h("span", { style: { flex: "none", color: can ? color.ok : color.textDim, width: "12px" } }, can ? "✓" : "·"),
    h("span", { style: { flex: "1 1 auto", minWidth: 0, color: can ? color.text2 : color.text3, lineHeight: 1.6 } }, text)
  );
  return Fold(
    { title: "面板能做什么 / 必须回会话里做什么" },
    Section(
      { icon: Ico("layers", { size: 13 }), title: "装配了什么" },
      h(
        "div",
        { style: stackStyle(space.xs) },
        cap(true, "全部 novel_* 工具；宿主工具面 + MCP 双通道"),
        cap(true, "硬约束（账本 / 门禁 / 机审 / 提案制）——判定权在代码"),
        cap(true, "润色 / 校对 / 打标 / 起草旁路引擎 + 本地检索（sqlite FTS5）")
      )
    ),
    h(
      "div",
      { style: { marginTop: space.md } },
      Section(
        { icon: Ico("target", { size: 13 }), title: "这个面板能直接做" },
        h(
          "div",
          { style: stackStyle(space.xs) },
          cap(true, "读章 / 改稿 / 存稿 / 导出 / 删除 / 改名 / 认领旧书 / 克隆模板"),
          cap(true, "一键润色校对（产物是提案，点「应用」才生效）"),
          cap(true, "批量起草（并发生成、串行提交，每章照过门禁）"),
          cap(true, "全书体检（死人复活 / 账本矛盾 / 伏笔超期 / 章号断档，零 token）"),
          cap(true, "世界书、朗读连播、批准或丢弃模型提案")
        )
      ),
      h(
        "div",
        { style: { marginTop: space.md } },
        Section(
          { icon: Ico("book", { size: 13 }), title: "只能回会话里做" },
          h(
            "div",
            { style: stackStyle(space.xs) },
            cap(false, "生成大纲 / 角色卡 / 细纲 / 设定（novel_outline / cast / world）"),
            cap(false, "去AI味评级 / 平台审稿 / 润色分析"),
            cap(false, "导入既有文稿（novel_import）；书库对比（novel_library）")
          )
        )
      )
    )
  );
}
function SettingsView({ state: s }) {
  const pc = s.panelConfig ?? null;
  const draft = s.hostDraft ?? {};
  const draftCount = Object.keys(draft).length;
  return h(
    "div",
    { style: stackStyle(space.lg) },
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: space.sm } },
      Btn({ variant: "ghost", size: "sm", action: "back-from-settings" }, "← 返回"),
      h("span", { style: { display: "inline-flex", alignItems: "center", gap: "6px", fontWeight: weight.semibold, fontSize: font.lead } }, Ico("settings", { size: 16 }), "设置"),
      h("span", { style: { flex: "1 1 auto" } }),
      Chip({}, "v" + (window.__NOVEL_FORGE_VERSION__ || "?"))
    ),
    h(
      "p",
      { style: { margin: 0, fontSize: font.small, color: color.text2, lineHeight: 1.7 } },
      "全局开关对每本书都生效：改完点保存，dsh 会自动重载插件，不用重启。"
    ),
    HostKnobs({ hostKnobs: pc?.hostKnobs, draft }),
    HostSaveBar({
      draftCount,
      saving: s.hostSaving,
      savedAt: s.hostSavedAt,
      error: s.error,
      notice: s.notice,
      writable: pc === null ? true : pc.hostConfigWritable !== false
    }),
    RestartCommandCard({ copied: s.restartCopied === true }),
    VersionCard({ state: s }),
    BookSettingHint(),
    CapabilityFold(),
    h(
      "p",
      { style: footerStyle },
      "凡需模型参与的动作，都会在审计里留 actor 记录。"
    )
  );
}

// src/client/css.js
var PANEL_ATTR = "data-dsh-novel-forge-panel";
var STYLE_ID = "dsh-novel-forge-css";
var ROOT = `[${PANEL_ATTR}]`;
var DARK = ":where(body[data-ds-dark-theme])";
function decl(style) {
  return Object.entries(style).filter(([, v]) => v !== void 0 && v !== null && v !== "").map(([k, v]) => `${k.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase())}:${v}`).join(";");
}
var rule = (sel, style) => `${sel}{${decl(style)}}`;
function buttonRules() {
  const out = [];
  for (const variant of BTN_VARIANTS) {
    const skin = btnSkin[variant];
    if (!skin) continue;
    const sel = `${ROOT} [data-nf-btn][data-variant="${variant}"]`;
    out.push(rule(sel, skin.rest));
    out.push(rule(`${sel}:hover:not(:disabled)`, skin.hover));
    out.push(rule(`${sel}:active:not(:disabled)`, {
      ...skin.active,
      // "按下"的物理感：下沉 1px + 内阴影。**不改几何尺寸**，所以按钮不会跳。
      transform: "translateY(1px)",
      boxShadow: "inset 0 1px 3px rgba(0,0,0,.16)"
    }));
  }
  return out;
}
function buildCss() {
  return [
    `/* dsh-novel-forge 面板交互态（由 src/client/css.js 生成，勿手改）*/`,
    // ── 面板级主题变量（浅/深两套；styles.js 只给带浅色回退值的 var() 引用）──
    // 变量注在**面板根**上——不能注 :root/body：样式表每条规则必须锁在面板根内
    //（「面板根限定」护栏会拦）。深色与浅色同特异性（DARK 是 :where() 权重 0），
    // 靠后声明压过浅色；面板内所有 var() 引用照常继承，回退值兜 headless/未注入场景。
    // --nf-accent：前景金（文字/chip/焦点环/品牌块）。金是中亮度色，单一金值无法
    // 两主题同时过 4.5:1（浅色要暗金、深色要亮金）→ 分两档：
    // 浅 #a86200（白底 ≈4.7:1）/ 深 #f3a62a（暗底 ≈8.6:1）。
    rule(`${ROOT}`, {
      "--nf-elev-1": "0 1px 2px rgba(15,17,21,.05), 0 2px 8px rgba(15,17,21,.06)",
      "--nf-elev-2": "0 2px 6px rgba(15,17,21,.08), 0 8px 20px rgba(15,17,21,.08)",
      "--nf-accent": "#a86200"
    }),
    rule(`${DARK} ${ROOT}`, {
      "--nf-elev-1": "0 1px 2px rgba(0,0,0,.35), 0 2px 10px rgba(0,0,0,.28)",
      "--nf-elev-2": "0 2px 8px rgba(0,0,0,.40), 0 10px 24px rgba(0,0,0,.32)",
      "--nf-accent": "#f3a62a"
    }),
    // ── 按钮基座：三态的前提是"外观由 CSS 说了算" ──
    rule(`${ROOT} [data-nf-btn]`, {
      borderWidth: "1px",
      borderStyle: "solid",
      borderColor: "transparent",
      background: "transparent",
      color: color.text,
      transition: "background-color .13s ease, border-color .13s ease, color .13s ease, box-shadow .13s ease, transform .06s ease",
      WebkitTapHighlightColor: "transparent",
      touchAction: "manipulation"
      // 消除移动端双击缩放延迟
    }),
    // 焦点环给**所有**可点元素，不只 [data-nf-btn]：分段控件（详情页 tab）、
    // 书卡标题按钮（TAP）、头部 ⚙ 都是裸 <button>——没有这条，键盘用户
    // 在面板最高频的入口上是「聚焦了但看不见」。
    rule(`${ROOT} button:focus-visible, ${ROOT} summary:focus-visible`, {
      outline: `2px solid ${color.accent}`,
      outlineOffset: "1px"
    }),
    rule(`${ROOT} [data-nf-btn]:disabled`, { opacity: ".45", cursor: "default" }),
    ...buttonRules(),
    // ── 可点区域（卡片 / 目录行 / 分段控件 / 标题块）──
    // 这些元素的**底色来自内联 card()**，内联优先级更高 → hover/active 必须 `!important`
    // 才压得过。只压这两个伪类，常态外观一概不动。
    rule(`${ROOT} [data-nf-tap]`, {
      transition: "background-color .13s ease, border-color .13s ease, box-shadow .13s ease, transform .06s ease",
      touchAction: "manipulation"
    }),
    rule(`${ROOT} [data-nf-tap]:hover`, {
      background: `${color.hover} !important`,
      borderColor: `${color.border3} !important`,
      boxShadow: "var(--nf-elev-2) !important",
      transform: "translateY(-1px)"
    }),
    rule(`${ROOT} [data-nf-tap]:active`, {
      background: `${color.pressed} !important`,
      boxShadow: "var(--nf-elev-1) !important",
      transform: "translateY(1px)"
    }),
    // ── 分段控件（📋 基本信息 / 🎧 章节听书）──
    // 「选中」是**状态**不是伪类，所以用 `data-active` 表达，让 CSS 一次管好
    // rest / hover / active / selected 四态。四态都写在样式表里才不会互相打架
    //（之前底色与字色内联，选中项一悬停就会丢掉"选中"的样子）。
    rule(`${ROOT} [data-nf-seg]`, {
      position: "relative",
      overflow: "hidden",
      background: "transparent",
      color: color.text3,
      boxShadow: "none",
      touchAction: "manipulation"
    }),
    rule(`${ROOT} [data-nf-seg]:hover:not([data-active="1"])`, { background: color.hover }),
    rule(`${ROOT} [data-nf-seg]:active:not([data-active="1"])`, {
      background: color.pressed,
      transform: "translateY(1px)"
    }),
    rule(`${ROOT} [data-nf-seg][data-active="1"]`, {
      background: color.surface3,
      color: color.text,
      boxShadow: `inset 0 0 0 1px ${color.border2}`,
      fontWeight: "600"
    }),
    // 选中项底部一道品牌金细线：让「现在在哪一栏」一眼可见，
    // 又不用给整个 tab 上金色（收敛强调色的关键手法）。
    rule(`${ROOT} [data-nf-seg][data-active="1"]::after`, {
      content: '""',
      position: "absolute",
      left: "30%",
      right: "30%",
      bottom: "2px",
      height: "2px",
      borderRadius: "2px",
      background: color.accent
    }),
    // ── 输入：聚焦要看得见（宿主右侧栏里全是输入框，没焦点环很难用）──
    rule(`${ROOT} input:focus, ${ROOT} textarea:focus, ${ROOT} select:focus`, {
      borderColor: `${color.accent} !important`,
      boxShadow: `0 0 0 2px ${tint(color.accent, 22)} !important`,
      outline: "none"
    }),
    rule(`${ROOT} input, ${ROOT} textarea, ${ROOT} select`, {
      transition: "border-color .13s ease, box-shadow .13s ease"
    }),
    rule(`${ROOT} ::placeholder`, { color: color.textDim }),
    // ── 折叠标题（原生 <details>，不吃事件代理）──
    rule(`${ROOT} summary:hover`, { color: `${color.text} !important` }),
    rule(`${ROOT} summary:focus-visible`, {
      outline: `2px solid ${color.accent}`,
      outlineOffset: "2px",
      borderRadius: `${radius.sm}px`
    }),
    // ── 标题字重与行距（右侧栏窄，标题太轻会糊）──
    // ⚠️ 裸 <button> 的 UA 默认灰底（ButtonFace）会透出来 —— 书卡标题按钮走 TAP
    // 不走 Btn，0.13.1 里书名底下那条"灰色横条"就是它（用户看作"与下方重叠"）。
    // 这里统一抹掉 UA 外观；真按钮（[data-nf-btn] / [data-nf-seg]）的规则
    // 权重更高，不受影响。
    rule(`${ROOT} button`, { font: "inherit", background: "transparent", border: "none" }),
    // ── 深色专属微调 ──
    // 用 `:where()` 把选择器权重降到 0，**否则会压过上面的 `:active` 内阴影**
    // （`body[data-x] [y]` 比 `[y]:active` 权重更高）。这类"降权重"是深色补丁的通用手法。
    rule(`${DARK} ${ROOT} [data-nf-tap]`, {
      boxShadow: "var(--nf-elev-1), inset 0 1px 0 rgba(255,255,255,.05)"
    }),
    rule(`${DARK} ${ROOT} [data-nf-btn][data-variant="secondary"]`, {
      background: "rgba(255,255,255,.05)",
      borderColor: "rgba(255,255,255,.10)"
    }),
    rule(`${DARK} ${ROOT} [data-nf-btn][data-variant="secondary"]:hover:not(:disabled)`, {
      background: "rgba(255,255,255,.10)",
      borderColor: "rgba(255,255,255,.18)"
    }),
    `/* ── 尺度备查（改间距只动 styles.js，这里仅声明面板不引入外边距抖动）── */
${ROOT} *{box-sizing:border-box}
${ROOT} :where(h1,h2,h3,p){margin:0}
${ROOT} [data-nf-gap]{gap:${space.sm}px}
/* 窄栏里长单词/长路径不撑破布局 */
${ROOT} :where(span,div,p,code){overflow-wrap:anywhere}`,
    // ── 动效弱化（系统开了「减少动态效果」时）──
    // 位移与过渡都停：悬停抬升与按下下沉一并归零，反馈只剩内阴影/底色，信息不丢、不晃。
    // 收成单行：静态自检要求每条含 `{` 的行都带面板根限定，@media 独占一行会破例。
    `@media (prefers-reduced-motion: reduce){${ROOT} [data-nf-btn],${ROOT} [data-nf-tap],${ROOT} [data-nf-seg],${ROOT} input,${ROOT} textarea,${ROOT} select{transition:none}${ROOT} [data-nf-btn]:active:not(:disabled),${ROOT} [data-nf-tap]:hover,${ROOT} [data-nf-tap]:active,${ROOT} [data-nf-seg]:active:not([data-active="1"]){transform:none}}`
  ].join("\n");
}
function ensureStyles(doc = globalThis.document) {
  if (!doc) return null;
  let existing = null;
  try {
    existing = doc.getElementById ? doc.getElementById(STYLE_ID) : null;
    if (!existing && doc.querySelector) existing = doc.querySelector(`#${STYLE_ID}`);
  } catch {
    existing = null;
  }
  if (existing) {
    const css = buildCss();
    if (existing.textContent !== css) existing.textContent = css;
    return existing;
  }
  let el = null;
  try {
    el = doc.createElement("style");
  } catch {
    return null;
  }
  if (!el) return null;
  try {
    el.id = STYLE_ID;
    el.textContent = buildCss();
  } catch {
  }
  const host = doc.head ?? doc.body ?? null;
  if (!host || typeof host.appendChild !== "function") return null;
  try {
    host.appendChild(el);
  } catch {
    return null;
  }
  return el;
}

// src/client/controllers/chapters.js
function createChaptersController(ctx) {
  const { state, notify, seq } = ctx;
  const loadChapter = async (no) => {
    if (!state.selected) return;
    const mine = ++seq.chapter;
    state.chapterNo = no;
    state.discardPending = null;
    state.saveBlocked = "";
    state.ledgerFacts = "";
    state.ledgerEvidence = "";
    state.ledgerCognition = "";
    state.ledgerResult = null;
    state.ledgerEpoch = (state.ledgerEpoch ?? 0) + 1;
    state.reviewVisible = false;
    state.reviewIssues = [];
    state.reviewSelectedIssueIds = [];
    state.reviewChapter = null;
    state.reviewVersion = null;
    state.reviewGuidance = "";
    state.impact = null;
    state.impactChapter = null;
    state.impactError = "";
    state.proposalMerge = null;
    notify();
    try {
      const text = await apiFetch(`/projects/${encodeURIComponent(state.selected)}/chapters/${no}`);
      if (mine !== seq.chapter) return;
      state.baseline = text ?? "";
      state.draft = text ?? "";
      state.draftVersion++;
      state.draftModified = false;
      state.undoStack = [];
    } catch {
      if (mine !== seq.chapter) return;
      state.baseline = "";
      state.draft = "";
      state.draftVersion++;
      state.error = `读取第 ${no} 章失败（刷新或检查服务）`;
      console.warn("[novel-forge] 读取章节失败", state.error);
    }
    notify();
  };
  const saveChapter = async ({ force = false } = {}) => {
    if (!state.selected) return;
    const bookId = state.selected;
    const no = state.chapterNo;
    const snapshot = state.draft;
    const ledger = {
      facts_updates: state.ledgerFacts,
      facts_evidence: state.ledgerEvidence,
      cognition_updates: state.ledgerCognition
    };
    const ledgerSent = Object.fromEntries(Object.entries(ledger).filter(([, v]) => String(v ?? "").trim() !== ""));
    try {
      const value = await apiFetch(`/projects/${encodeURIComponent(bookId)}/chapters/${no}`, {
        // title 不再送占位值：服务端缺省时沿用索引里的原标题（旧实现每次 POST
        // 都写「第 N 章」，存一次就把真标题抹掉一次）。
        method: "POST",
        body: JSON.stringify({ text: snapshot, ...force ? { force: true } : {}, ...ledgerSent })
      });
      const affectedCount = value?.impact?.affected?.length ?? 0;
      const ledgerView = value?.ledger ?? null;
      if (state.selected === bookId && state.chapterNo === no) {
        state.impact = value?.impact ?? null;
        state.impactChapter = value?.impact ? no : null;
        state.ledgerResult = ledgerView;
        state.reviewVisible = false;
        state.reviewIssues = [];
        state.reviewSelectedIssueIds = [];
        state.reviewChapter = null;
        state.reviewVersion = null;
      }
      if (state.selected === bookId && state.chapterNo === no && state.draft === snapshot) {
        state.saveBlocked = "";
        const ledgerWarn = (Array.isArray(value?.warnings) ? value.warnings : []).find((w) => typeof w === "string" && w.startsWith("账本"));
        const ledgerNote = ledgerWarn !== void 0 ? `；${ledgerWarn}` : ledgerView === null ? "" : ledgerView.provided ? `；账本 +${ledgerView.facts} 条事实 / +${ledgerView.cognition} 条认知` : "；账本未提交（后台抽取，待复核）";
        state.notice = `已保存：第 ${no} 章${affectedCount > 0 ? `；${affectedCount} 个后章需要复核（不会自动重写）` : ""}${ledgerNote}`;
        state.baseline = snapshot;
        state.draftModified = false;
        state.undoStack = [];
        const ledgerLanded = ledgerView === null || ledgerView.provided !== true || ledgerView.facts + ledgerView.cognition > 0;
        if (ledgerLanded && state.ledgerFacts === ledger.facts_updates && state.ledgerEvidence === ledger.facts_evidence && state.ledgerCognition === ledger.cognition_updates) {
          state.ledgerFacts = "";
          state.ledgerEvidence = "";
          state.ledgerCognition = "";
          state.ledgerEpoch = (state.ledgerEpoch ?? 0) + 1;
        }
      } else {
        state.notice = `已保存：第 ${no} 章——但编辑器已切走或继续改动，当前改动仍未保存`;
      }
    } catch (error) {
      if (state.selected !== bookId || state.chapterNo !== no) return;
      if (error?.code === "GATE_REJECTED") {
        state.saveBlocked = String(error?.message ?? error);
        state.error = "";
      } else {
        state.error = String(error?.message ?? error);
      }
    }
    notify();
  };
  const approveOutline = async () => {
    if (!state.selected) return;
    const bookId = state.selected;
    const no = state.chapterNo;
    try {
      await apiFetch(`/projects/${encodeURIComponent(bookId)}/chapters/${no}/approve`, { method: "POST", body: "{}" });
      if (state.selected === bookId) {
        state.notice = `已批准第 ${no} 章细纲（人工通道）——novel_write_chapter 现在能写了`;
        state.error = "";
      }
    } catch (error) {
      if (state.selected === bookId) state.error = String(error?.message ?? error);
    }
    notify();
  };
  const loadImpact = async () => {
    if (!state.selected || state.impactLoading) return;
    const bookId = state.selected;
    const no = state.chapterNo;
    state.impactLoading = true;
    state.impactError = "";
    notify();
    try {
      const value = await apiFetch(`/projects/${encodeURIComponent(bookId)}/chapters/${no}/impact`);
      if (state.selected === bookId && state.chapterNo === no) {
        state.impact = value;
        state.impactChapter = no;
      }
    } catch (error) {
      if (state.selected === bookId && state.chapterNo === no) state.impactError = String(error?.message ?? error);
    } finally {
      if (state.selected === bookId && state.chapterNo === no) {
        state.impactLoading = false;
        notify();
      }
    }
  };
  const downloadOne = ({ fileName, content, base64, mime }) => {
    if (typeof document === "undefined") return;
    let blob;
    if (typeof base64 === "string" && base64 !== "") {
      const bin = typeof atob === "function" ? atob(base64) : "";
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      blob = new Blob([bytes], { type: mime || "application/octet-stream" });
    } else {
      const text = String(content ?? "");
      const withBom = (mime ?? "").startsWith("text/plain") ? `\uFEFF${text}` : text;
      blob = new Blob([withBom], { type: mime || "text/plain;charset=utf-8" });
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };
  const exportProject = async () => {
    if (!state.selected) return;
    const format = state.exportFormat ?? "txt";
    const splitVolumes = state.exportSplit === true;
    state.exporting = true;
    notify();
    try {
      const result = await apiFetch(`/projects/${encodeURIComponent(state.selected)}/export`, {
        method: "POST",
        body: JSON.stringify({ format, split_volumes: splitVolumes })
      });
      const files = Array.isArray(result?.files) && result.files.length > 0 ? result.files : [{ fileName: result?.fileName ?? `导出.${format}`, content: result?.content ?? "", mime: "text/plain;charset=utf-8" }];
      for (const file of files) downloadOne(file);
      state.notice = files.length > 1 ? `已导出 ${files.length} 个文件（${format.toUpperCase()}，按卷拆分）` : `已导出：${files[0].fileName}`;
    } catch (error) {
      state.error = String(error?.message ?? error);
    } finally {
      state.exporting = false;
      notify();
    }
  };
  const approveStrategy = async () => {
    if (!state.selected) return;
    const bookId = state.selected;
    try {
      const value = await apiFetch(`/projects/${encodeURIComponent(bookId)}/strategy/approve`, { method: "POST", body: "{}" });
      if (state.selected === bookId) {
        state.notice = "战略蓝图已批准（人工通道）——战略门禁与简报战略位置段生效";
        state.error = "";
        if (state.detail) state.detail = { ...state.detail, strategyView: value };
      }
    } catch (error) {
      if (state.selected === bookId) state.error = String(error?.message ?? error);
    }
    notify();
  };
  const backfillStrategy = async () => {
    if (!state.selected) return;
    const bookId = state.selected;
    try {
      const value = await apiFetch(`/projects/${encodeURIComponent(bookId)}/strategy/backfill`, { method: "POST", body: "{}" });
      if (state.selected === bookId) {
        state.notice = `蓝图骨架已生成（${(value?.sources ?? []).join("、") || "无可抽取结构"}）——待填缺口 ${value?.problems?.length ?? 0} 处，在会话里让模型 strategy_save 填齐后回这里批准`;
        state.error = "";
        if (state.detail) state.detail = { ...state.detail, strategyView: value };
      }
    } catch (error) {
      if (state.selected === bookId) state.error = String(error?.message ?? error);
    }
    notify();
  };
  return { loadChapter, saveChapter, approveOutline, approveStrategy, backfillStrategy, loadImpact, exportProject };
}

// src/client/controllers/lore.js
function createLoreController(ctx) {
  const { state, notify } = ctx;
  const loadLoreEntries = async (bookId) => {
    try {
      state.loreEntries = await apiFetch(`/worldbook/${encodeURIComponent(bookId)}`);
      state.loreError = null;
    } catch (error) {
      state.loreEntries = [];
      state.loreError = `世界书加载失败：${String(error?.message ?? error)}`;
    }
    notify();
  };
  const saveLoreEntry = async () => {
    const f = state.loreForm;
    if (!f.name.trim()) {
      state.error = "条目名称不能为空";
      notify();
      return;
    }
    state.loreBusy = true;
    notify();
    try {
      const bookId = state.selected || f.bookId || "default";
      const body = JSON.stringify({
        name: f.name,
        content: f.content,
        keywords: f.keywords,
        always_active: f.alwaysActive,
        enabled: f.enabled,
        priority: Number(f.priority)
      });
      if (f.mode === "new") await apiFetch(`/worldbook/${encodeURIComponent(bookId)}`, { method: "POST", body });
      else if (f.mode === "edit") await apiFetch(`/worldbook/${encodeURIComponent(bookId)}/${encodeURIComponent(f.id)}`, { method: "PUT", body });
      state.loreForm = emptyLoreForm();
      await loadLoreEntries(bookId);
    } catch (error) {
      state.error = String(error?.message ?? error);
    } finally {
      state.loreBusy = false;
      notify();
    }
  };
  const deleteLoreEntry = async (entryId) => {
    const bookId = state.selected || "default";
    try {
      await apiFetch(`/worldbook/${encodeURIComponent(bookId)}/${encodeURIComponent(entryId)}`, { method: "DELETE" });
      await loadLoreEntries(bookId);
    } catch (error) {
      state.error = String(error?.message ?? error);
      notify();
    }
  };
  const toggleLoreEntry = async (entryId) => {
    const bookId = state.selected || "default";
    const entry = state.loreEntries.find((e) => sameEntryId(e.id, entryId));
    if (!entry) {
      state.error = `找不到要切换的世界书条目（id "${entryId ?? ""}"）`;
      notify();
      return;
    }
    try {
      await apiFetch(`/worldbook/${encodeURIComponent(bookId)}/${encodeURIComponent(entryId)}`, { method: "PUT", body: JSON.stringify({ enabled: !entry.enabled }) });
      await loadLoreEntries(bookId);
    } catch (error) {
      state.error = String(error?.message ?? error);
      notify();
    }
  };
  return { loadLoreEntries, saveLoreEntry, deleteLoreEntry, toggleLoreEntry };
}

// src/client/controllers/proposals.js
function createProposalsController(ctx) {
  const { state, notify, seq } = ctx;
  const loadProposals = async (id) => {
    const bookId = id || state.selected;
    if (!bookId) return;
    const mine = seq.open;
    state.proposalsLoading = true;
    state.proposalsError = null;
    notify();
    try {
      const value = await apiFetch(`/projects/${encodeURIComponent(bookId)}/proposals`);
      if (mine !== seq.open) return;
      state.proposals = Array.isArray(value?.proposals) ? value.proposals : [];
      state.extractionProposals = Array.isArray(value?.extractionProposals) ? value.extractionProposals : [];
      const edits = { ...state.extractionEdits };
      const selected = { ...state.extractionSelected };
      for (const proposal of state.extractionProposals) {
        edits[proposal.id] = { ...edits[proposal.id] ?? {} };
        for (const item of proposal.items ?? []) {
          if (item.status !== "pending") {
            delete edits[proposal.id][item.id];
            delete selected[`${proposal.id}:${item.id}`];
            continue;
          }
          if (!edits[proposal.id][item.id]) {
            edits[proposal.id][item.id] = {
              name: item.name,
              content: item.content,
              aliases: (item.aliases ?? []).join("、"),
              keywords: (item.keywords ?? []).join("、"),
              always: item.always === true,
              priority: item.priority ?? 50
            };
          }
          if (selected[`${proposal.id}:${item.id}`] === void 0) selected[`${proposal.id}:${item.id}`] = true;
        }
      }
      state.extractionEdits = edits;
      state.extractionSelected = selected;
    } catch (error) {
      if (mine === seq.open) {
        state.proposals = [];
        state.proposalsError = String(error?.message ?? error);
      }
    } finally {
      if (mine === seq.open) {
        state.proposalsLoading = false;
        notify();
      }
    }
  };
  const updateExtractionEdit = (proposalId, itemId, field2, value) => {
    const current = state.extractionEdits[proposalId]?.[itemId];
    if (!current) {
      state.error = "找不到要编辑的档案候选";
      notify();
      return;
    }
    current[field2] = value;
  };
  const toggleExtractionItem = (proposalId, itemId, checked) => {
    if (!state.extractionEdits[proposalId]?.[itemId]) {
      state.error = "找不到要选择的档案候选";
      notify();
      return;
    }
    state.extractionSelected[`${proposalId}:${itemId}`] = checked;
  };
  const applyExtraction = async (proposalId) => {
    const proposal = state.extractionProposals.find((entry) => entry.id === proposalId);
    if (!state.selected || !proposal) {
      state.error = "找不到要应用的档案抽取提案";
      notify();
      return;
    }
    const items = (proposal.items ?? []).filter((item) => item.status === "pending" && state.extractionSelected[`${proposalId}:${item.id}`] === true).map((item) => {
      const edit = state.extractionEdits[proposalId]?.[item.id];
      return {
        id: item.id,
        name: String(edit?.name ?? "").trim(),
        content: String(edit?.content ?? "").trim(),
        aliases: String(edit?.aliases ?? "").split(/[,，、]/).map((value) => value.trim()).filter(Boolean),
        keywords: String(edit?.keywords ?? "").split(/[,，、]/).map((value) => value.trim()).filter(Boolean),
        always: edit?.always === true,
        priority: Number(edit?.priority ?? 50)
      };
    });
    if (items.length === 0) {
      state.error = "至少勾选一条档案候选";
      notify();
      return;
    }
    const bookId = state.selected;
    state.extractionBusy = proposalId;
    state.error = "";
    notify();
    try {
      const value = await apiFetch(`/projects/${encodeURIComponent(bookId)}/extraction-proposals/${encodeURIComponent(proposalId)}/apply`, {
        method: "POST",
        body: JSON.stringify({ items })
      });
      state.notice = `已应用 ${value.count} 条档案候选；未勾选项仍留在提案中`;
      await Promise.all([loadProposals(bookId), ctx.loadElements(bookId)]);
    } catch (error) {
      if (state.selected === bookId) state.error = String(error?.message ?? error);
      await Promise.all([loadProposals(bookId), ctx.loadElements(bookId)]);
    } finally {
      if (state.selected === bookId) {
        state.extractionBusy = null;
        notify();
      }
    }
  };
  const ledgerPayloadFor = (proposalId) => {
    const draft = state.proposalLedger?.[proposalId] ?? {};
    const body = {};
    for (const [key, field2] of [["facts", "facts_updates"], ["evidence", "facts_evidence"], ["cognition", "cognition_updates"]]) {
      const value = draft?.[key];
      if (typeof value === "string" && value.trim() !== "") body[field2] = value;
    }
    return body;
  };
  const applyLedgerReceipt = (proposalId, value, { ledgerSent = false } = {}) => {
    const ledger = value?.ledger ?? null;
    if (!ledgerSent) return null;
    state.proposalLedgerResult = { ...state.proposalLedgerResult ?? {}, [proposalId]: ledger };
    if (ledger === null) {
      state.notice += "；服务端未回账本回执，输入已保留";
      return false;
    }
    const warns = (value?.warnings ?? []).filter((w) => typeof w === "string" && /^(认知)?账本/.test(w));
    if (warns.length > 0) {
      state.notice += ` ⚠ ${warns.join("；")}`;
      return false;
    }
    state.notice += `；账本 +${ledger?.facts ?? 0} 条事实 / +${ledger?.cognition ?? 0} 条认知`;
    return true;
  };
  const finishApply = async (bookId, proposalId, value, { merged = false, ledgerSent = false } = {}) => {
    if (state.selected !== bookId) return;
    state.notice = `已${merged ? "应用逐段合并稿" : "应用提案"} ${proposalId}：第${value.chapter}章 v${value.version}（旧版保留）`;
    const landed = applyLedgerReceipt(proposalId, value, { ledgerSent });
    if (landed === true) {
      const next = { ...state.proposalLedger ?? {} };
      delete next[proposalId];
      state.proposalLedger = next;
      state.proposalLedgerEpoch = { ...state.proposalLedgerEpoch ?? {}, [proposalId]: (state.proposalLedgerEpoch?.[proposalId] ?? 0) + 1 };
    }
    const gate = value.gate;
    state.gateNotice = gate && ((gate.blocking?.length ?? 0) > 0 || (gate.warnings?.length ?? 0) > 0) ? { chapter: value.chapter, version: value.version, ...gate } : null;
    if (state.gateNotice) {
      const bits = [...state.gateNotice.blocking ?? [], ...state.gateNotice.warnings ?? []];
      state.notice += ` ⚠ 门禁提示 ${bits.length} 条（详见下方）`;
    }
    if (value.rewriteGuard?.ineffective === true) {
      state.notice += ` ⚠ 疑似无效重写：本版本质句子零增零删（句重叠 ${Math.round((value.rewriteGuard.overlap ?? 0) * 100)}%）——大概率复现同稿，确要改请先改 细纲/场景契约/世界书 之一`;
    }
    if (value.basisUnchanged === true) {
      state.notice += " ⚠ 写作依据（细纲/契约/世界书）没动过——本次改稿大概率复现同稿，要真改先改输入之一";
    }
    state.proposalMerge = null;
    state.proposalDetail = null;
    await Promise.all([loadProposals(bookId), ctx.loadChapterList(bookId)]);
    if (state.selected !== bookId) return;
    const targetChapter = Number(value.chapter);
    if (!Number.isFinite(targetChapter) || targetChapter <= 0) {
      state.notice += "；未拿到被改的章号，编辑器未切换";
      console.warn("[novel-forge] 应用提案返回的 chapter 非法：", value.chapter);
    } else if (state.chapterNo === targetChapter) {
      await ctx.loadChapter(targetChapter);
    } else if (state.draftModified) {
      state.discardPending = { kind: "chapter", no: targetChapter };
      state.notice += `；第 ${state.chapterNo} 章有未保存改动，确认后切到第 ${targetChapter} 章`;
    } else {
      await ctx.loadChapter(targetChapter);
      state.notice += `；已切到第 ${targetChapter} 章`;
    }
    state.impact = value.impact ?? null;
    state.impactChapter = value.impact ? targetChapter : null;
    if ((value.impact?.affected?.length ?? 0) > 0) state.notice += `；${value.impact.affected.length} 个后章需要复核（不会自动重写）`;
  };
  const runApply = async (proposalId, request, options = {}) => {
    if (!state.selected || !proposalId) return;
    const bookId = state.selected;
    state.proposalBusy = proposalId;
    state.error = "";
    notify();
    try {
      const value = await request(bookId);
      await finishApply(bookId, proposalId, value, options);
    } catch (error) {
      if (state.selected === bookId) state.error = String(error?.message ?? error);
    } finally {
      state.proposalBusy = null;
      notify();
    }
  };
  const applyProposalAction = async (proposalId) => {
    const ledger = ledgerPayloadFor(proposalId);
    const ledgerSent = Object.keys(ledger).length > 0;
    await runApply(proposalId, (bookId) => apiFetch(
      `/projects/${encodeURIComponent(bookId)}/proposals/${encodeURIComponent(proposalId)}/apply`,
      { method: "POST", ...ledgerSent ? { body: JSON.stringify(ledger) } : {} }
    ), { ledgerSent });
  };
  const prepareProposalMerge = async (proposalId) => {
    const detail = state.proposalDetail;
    if (!proposalId || detail?.id !== proposalId || !detail.data) {
      state.error = "先展开提案全文，再打开逐段合并";
      notify();
      return;
    }
    const data = detail.data;
    if (state.draftModified && state.chapterNo === Number(data.chapter)) {
      state.error = "当前章有未保存改动——先保存或丢弃，再进行三路合并";
      notify();
      return;
    }
    if (typeof data.baseContent !== "string" || typeof data.currentContent !== "string" || !Number.isInteger(data.latestVersion) || typeof data.currentHash !== "string") {
      state.error = "缺少提案基线或当前正文，无法安全三路合并；旧提案可通读全文后丢弃重提";
      notify();
      return;
    }
    const merged = buildThreeWayMerge(data.baseContent, data.content, data.currentContent);
    state.proposalMerge = {
      id: proposalId,
      rows: merged.rows,
      selections: {},
      conflicts: merged.conflicts,
      currentVersion: data.latestVersion,
      currentHash: data.currentHash
    };
    notify();
  };
  const chooseMergeParagraph = (proposalId, rowId, choice) => {
    const merge = state.proposalMerge;
    if (!merge || merge.id !== proposalId || !merge.rows.some((row) => row.id === rowId) || !["base", "proposal", "current"].includes(choice)) {
      state.error = "逐段选择参数不完整，未修改合并稿";
      notify();
      return;
    }
    merge.selections = { ...merge.selections, [rowId]: choice };
    notify();
  };
  const applyMergedProposal = async (proposalId) => {
    const merge = state.proposalMerge;
    if (!merge || merge.id !== proposalId) {
      state.error = "合并稿已关闭或属于另一条提案";
      notify();
      return;
    }
    if (state.draftModified && state.chapterNo === Number(state.proposalDetail?.data?.chapter)) {
      state.error = "当前章有未保存改动——先保存或丢弃，再应用合并稿";
      notify();
      return;
    }
    const content = mergedText(merge.rows, merge.selections);
    if (content.trim() === "") {
      state.error = "合并稿为空，未提交";
      notify();
      return;
    }
    const ledger = ledgerPayloadFor(proposalId);
    const ledgerSent = Object.keys(ledger).length > 0;
    await runApply(proposalId, (bookId) => apiFetch(
      `/projects/${encodeURIComponent(bookId)}/proposals/${encodeURIComponent(proposalId)}/merge`,
      { method: "POST", body: JSON.stringify({ content, currentVersion: merge.currentVersion, currentHash: merge.currentHash, ...ledger }) }
    ), { merged: true, ledgerSent });
  };
  const discardProposalAction = async (proposalId) => {
    if (!state.selected || !proposalId) return;
    state.proposalBusy = proposalId;
    state.error = "";
    notify();
    try {
      await apiFetch(`/projects/${encodeURIComponent(state.selected)}/proposals/${encodeURIComponent(proposalId)}/discard`, { method: "POST" });
      state.notice = `已丢弃提案 ${proposalId}`;
      if (state.proposalDetail?.id === proposalId) state.proposalDetail = null;
      await loadProposals(state.selected);
    } catch (error) {
      state.error = String(error?.message ?? error);
    } finally {
      state.proposalBusy = null;
      notify();
    }
  };
  const toggleProposalDetail = async (proposalId) => {
    if (!state.selected) return;
    if (!proposalId) {
      state.error = "拿不到提案号（查看钮上应有 data-id）";
      notify();
      return;
    }
    if (state.proposalDetail?.id === proposalId && !state.proposalDetail.loading) {
      state.proposalDetail = null;
      state.proposalMerge = null;
      notify();
      return;
    }
    state.proposalDetail = { id: proposalId, loading: true, data: null, error: "" };
    state.proposalMerge = null;
    notify();
    try {
      const value = await apiFetch(`/projects/${encodeURIComponent(state.selected)}/proposals/${encodeURIComponent(proposalId)}`);
      if (state.proposalDetail?.id !== proposalId) return;
      state.proposalDetail = { id: proposalId, loading: false, data: value, error: "" };
    } catch (error) {
      if (state.proposalDetail?.id !== proposalId) return;
      state.proposalDetail = { id: proposalId, loading: false, data: null, error: String(error?.message ?? error) };
    } finally {
      notify();
    }
  };
  const refreshProposalsIfIdle = () => {
    if (state.view !== "detail" || !state.selected) return;
    if (state.proposalsLoading || state.proposalBusy) return;
    loadProposals(state.selected);
  };
  return {
    loadProposals,
    updateExtractionEdit,
    toggleExtractionItem,
    applyExtraction,
    applyProposalAction,
    prepareProposalMerge,
    chooseMergeParagraph,
    applyMergedProposal,
    discardProposalAction,
    toggleProposalDetail,
    refreshProposalsIfIdle
  };
}

// src/client/controllers/projects.js
function createProjectsController(ctx) {
  const { state, notify, syncSession, withSession: withSession2, seq, player } = ctx;
  let revisionRetry = { key: "", nonce: "" };
  let batchRetry = { key: "", nonce: "" };
  const nonceFor = (slot, key) => {
    if (slot.key !== key || slot.nonce === "") {
      slot.key = key;
      slot.nonce = newInvocationNonce();
    }
    return slot.nonce;
  };
  const clearRetry = (slot) => {
    slot.key = "";
    slot.nonce = "";
  };
  const loadElements = async (id) => {
    const bookId = id || state.selected;
    if (!bookId) return;
    const mine = seq.open;
    state.elementsLoading = true;
    notify();
    try {
      const elements = await apiFetch(`/projects/${encodeURIComponent(bookId)}/elements`);
      if (mine !== seq.open) return;
      state.elements = elements;
    } catch {
      if (mine === seq.open) state.elements = null;
    } finally {
      if (mine === seq.open) {
        state.elementsLoading = false;
        notify();
      }
    }
  };
  const loadChapterList = async (id) => {
    const bookId = id || state.selected;
    if (!bookId) return;
    const mine = seq.open;
    state.chapterListLoading = true;
    notify();
    try {
      const list = await apiFetch(`/projects/${encodeURIComponent(bookId)}/chapters`);
      if (mine !== seq.open) return;
      state.chapterList = list;
    } catch {
      if (mine === seq.open) state.chapterList = [];
    } finally {
      if (mine === seq.open) {
        state.chapterListLoading = false;
        notify();
      }
    }
  };
  const refreshProjects = async () => {
    syncSession();
    state.loading = true;
    state.error = "";
    notify();
    console.info("[novel-forge] GET /projects" + (state.sessionId ? `?session=${state.sessionId}` : "（无会话）"));
    try {
      const scopedUrl = state.sessionId && state.sessionScope !== "all" ? withSession2("/projects") : "/projects";
      state.projects = await apiFetch(scopedUrl);
      if (state.projects.length === 0 && state.sessionId) {
        state.projects = await apiFetch("/projects");
        state.sessionFallback = state.projects.length > 0;
      } else {
        state.sessionFallback = false;
      }
    } catch (error) {
      state.error = String(error?.message ?? error);
      console.warn("[novel-forge] 项目列表加载失败：", state.error);
    } finally {
      state.loading = false;
      notify();
    }
    try {
      state.unclaimed = state.sessionId ? await apiFetch("/projects?scope=unclaimed") : [];
    } catch {
      state.unclaimed = [];
    }
    notify();
  };
  const claimProject = async (id) => {
    if (!state.sessionId) {
      state.error = "未能识别当前会话，无法认领";
      notify();
      return;
    }
    state.busy = true;
    notify();
    try {
      await apiFetch("/projects/claim", {
        method: "POST",
        body: JSON.stringify({ session: state.sessionId, ids: id ? [id] : void 0 })
      });
      state.notice = id ? `已认领：${id}` : "已把未归属的书认领到本会话";
      await refreshProjects();
    } catch (error) {
      state.error = String(error?.message ?? error);
    } finally {
      state.busy = false;
      notify();
    }
  };
  const renameProject = async () => {
    const r = state.rename;
    if (!r || !r.id) return;
    const title = String(r.value ?? "").trim();
    if (!title) {
      state.error = "书名不能为空";
      notify();
      return;
    }
    state.renaming = true;
    state.error = "";
    notify();
    try {
      await apiFetch(`/projects/${encodeURIComponent(r.id)}/rename`, {
        method: "POST",
        body: JSON.stringify({ title })
      });
      state.notice = `已改名：${title}`;
      state.rename = null;
      await refreshProjects();
      if (state.selected === r.id) await ctx.openProject(r.id);
    } catch (error) {
      state.error = String(error?.message ?? error);
    } finally {
      state.renaming = false;
      notify();
    }
  };
  const cloneProject = async () => {
    const c = state.clone;
    if (!c || !c.id) return;
    const newBook = String(c.value ?? "").trim();
    if (!newBook) {
      state.error = "新书目名不能为空";
      notify();
      return;
    }
    state.cloning = true;
    state.error = "";
    notify();
    try {
      const v = await apiFetch(`/projects/${encodeURIComponent(c.id)}/clone`, {
        method: "POST",
        body: JSON.stringify({ newBook, title: newBook, session: state.sessionId ?? void 0 })
      });
      state.notice = v?.next ?? `已克隆：${c.id} → ${newBook}`;
      state.clone = null;
      await refreshProjects();
    } catch (error) {
      state.error = String(error?.message ?? error);
    } finally {
      state.cloning = false;
      notify();
    }
  };
  const deleteListProject = async (id) => {
    if (state.listDeleting) return;
    state.listDeleting = true;
    notify();
    try {
      await apiFetch(`/projects/${encodeURIComponent(id)}`, { method: "DELETE" });
      state.notice = `已删除：${id}`;
      if (state.selected === id) {
        state.selected = null;
        state.detail = null;
        state.chapterList = [];
      }
      state.listDeleteId = null;
      await refreshProjects();
    } catch (error) {
      state.error = String(error?.message ?? error);
    } finally {
      state.listDeleting = false;
      notify();
    }
  };
  const checkUpdate = async () => {
    if (state.updateChecking) return;
    const current = String(state.version || typeof window !== "undefined" && window.__NOVEL_FORGE_VERSION__ || "").trim();
    if (current === "") {
      state.updateError = "读不到当前面板版本号，无法检测更新（刷新面板重试）";
      notify();
      return;
    }
    state.updateChecking = true;
    state.updateError = "";
    notify();
    try {
      state.updateInfo = await apiFetch(`/update-check?current=${encodeURIComponent(current)}`);
    } catch (error) {
      state.updateInfo = null;
      state.updateError = String(error?.message ?? error);
    } finally {
      state.updateChecking = false;
      notify();
    }
  };
  const loadInjection = async (id, chapter) => {
    const bookId = id || state.selected;
    if (!bookId) return;
    const mine = seq.open;
    const arg = chapter !== void 0 && chapter !== null ? String(chapter) : String(state.injectionChapter ?? "");
    const wanted = arg.trim();
    const qs = wanted === "" ? "" : `?chapter=${encodeURIComponent(wanted)}`;
    state.injectionLoading = true;
    state.injectionError = "";
    notify();
    try {
      const value = await apiFetch(`/projects/${encodeURIComponent(bookId)}/injection${qs}`);
      if (mine !== seq.open) return;
      state.injection = value;
      if (value?.chapter !== void 0) state.injectionChapter = String(value.chapter);
    } catch (error) {
      if (mine !== seq.open) return;
      state.injection = null;
      state.injectionError = String(error?.message ?? error);
    } finally {
      if (mine === seq.open) {
        state.injectionLoading = false;
        notify();
      }
    }
  };
  const openProject = async (id) => {
    const myOpen = ++seq.open;
    const myChapter = ++seq.chapter;
    state.selected = id;
    state.view = "detail";
    state.detail = null;
    state.chapterNo = 1;
    state.draft = "";
    state.error = "";
    state.detailTab = "assets";
    state.elements = null;
    state.discardPending = null;
    state.rename = null;
    state.listDeleteId = null;
    state.clone = null;
    state.charsValue = void 0;
    state.charsError = "";
    state.charsSaving = false;
    state.deleteState = null;
    state.gateNotice = null;
    state.saveBlocked = "";
    state.listDeleting = false;
    state.proposals = [];
    state.extractionProposals = [];
    state.extractionEdits = {};
    state.extractionSelected = {};
    state.extractionBusy = null;
    state.proposalsError = null;
    state.proposalBusy = null;
    state.proposalDetail = null;
    state.proposalMerge = null;
    state.reviewVisible = false;
    state.reviewIssues = [];
    state.reviewSelectedIssueIds = [];
    state.reviewVersion = null;
    state.reviewChapter = null;
    state.reviewGuidance = "";
    state.impact = null;
    state.impactChapter = null;
    state.impactError = "";
    state.copiedHandoff = false;
    state.rotatePending = false;
    state.continuity = null;
    state.continuityError = "";
    state.batchResult = null;
    state.revising = null;
    state.dashboard = null;
    state.dashboardError = "";
    state.diagnosis = null;
    state.diagnosisError = "";
    state.injection = null;
    state.injectionError = "";
    state.injectionChapter = "";
    state.reader = null;
    player.stop();
    notify();
    try {
      const [detail, text] = await Promise.all([
        apiFetch(withSession2(`/projects/${encodeURIComponent(id)}`)),
        apiFetch(`/projects/${encodeURIComponent(id)}/chapters/1`).catch(() => "")
      ]);
      if (myOpen !== seq.open) return;
      state.detail = detail;
      state.charsValue = detail?.charView ? detail.charView.charLimits ?? "" : void 0;
      if (myChapter === seq.chapter) {
        state.baseline = text ?? "";
        state.draft = text ?? "";
        state.draftVersion++;
        state.draftModified = false;
        state.undoStack = [];
      }
    } catch (error) {
      if (myOpen === seq.open) state.error = String(error?.message ?? error);
    }
    if (myOpen !== seq.open) return;
    notify();
    await Promise.all([loadChapterList(id), loadElements(id), ctx.loadProposals(id), loadDashboard(id)]);
    if (myOpen !== seq.open) return;
    const maxNo = (state.chapterList ?? []).reduce((m, c) => Math.max(m, c.no ?? 0), 0);
    if (maxNo > 1 && state.chapterNo === 1) await ctx.loadChapter(maxNo);
    notify();
  };
  const loadMaintenance = async (id) => {
    const bookId = id || state.selected;
    if (!bookId) return;
    state.maintenanceLoading = true;
    state.maintenanceError = "";
    notify();
    try {
      state.maintenance = await apiFetch(`/projects/${encodeURIComponent(bookId)}/maintenance`);
    } catch (error) {
      state.maintenance = null;
      state.maintenanceError = String(error?.message ?? error);
    } finally {
      state.maintenanceLoading = false;
      notify();
    }
  };
  const MAINTENANCE_ACTIONS = {
    restore_backup: (payload) => ["backup_restore", { backupId: payload.backupId }],
    purge_trash: () => ["trash_purge", {}],
    rollback: (payload) => ["rollback", { to: Number(payload.to), note: String(payload.note ?? "") }],
    rollback_cancel: () => ["rollback_cancel", {}],
    promise_restore: (payload) => ["promise_restore", { v: Number(payload.v) }]
  };
  const runMaintenance = async (kind, payload = {}) => {
    const spec = MAINTENANCE_ACTIONS[kind];
    if (!spec) {
      state.error = `未知的维护动作：${kind}`;
      notify();
      return;
    }
    const bookId = state.selected;
    if (!bookId) {
      state.error = "没选中书——维护操作要有书";
      notify();
      return;
    }
    const [action, body] = spec(payload);
    state.maintBusy = true;
    state.error = "";
    notify();
    try {
      const value = await apiFetch(`/projects/${encodeURIComponent(bookId)}/${action}`, {
        method: "POST",
        body: JSON.stringify(body)
      });
      state.maintPending = null;
      state.notice = value?.next ?? "已完成。";
      await reloadDetail(bookId);
      await loadMaintenance(bookId);
    } catch (error) {
      state.error = String(error?.message ?? error);
    } finally {
      state.maintBusy = false;
      notify();
    }
  };
  const reloadDetail = async (id) => {
    const bookId = id || state.selected;
    if (!bookId) return;
    try {
      const detail = await apiFetch(withSession2(`/projects/${encodeURIComponent(bookId)}`));
      if (state.selected !== bookId) return;
      state.detail = detail;
    } catch (error) {
      state.error = String(error?.message ?? error);
    }
  };
  const createProject = async () => {
    if (!state.title.trim()) {
      state.error = "请先输入书名";
      notify();
      return;
    }
    state.creating = true;
    state.error = "";
    notify();
    try {
      await apiFetch("/projects", {
        method: "POST",
        // 创建即打会话戳：面板按会话过滤时它才会出现在本会话里
        // 题材：面板没有题材输入框，留空就不传（服务端默认「未分类」），
        // 别再学早期把 'fantasy' 写死在默认值里（书卡上全是英文 chip 的来历）。
        // chars：开书时收集的每章字数（用户 2026-10-20）——留空＝不设，
        // 服务端会回落到平台口径/插件默认；写错了服务端回 400，原样摆在 error 上。
        body: JSON.stringify({
          title: state.title.trim(),
          genre: state.genre.trim() || void 0,
          session: state.sessionId ?? void 0,
          ...state.newChars.trim() ? { chars: state.newChars.trim() } : {}
        })
      });
      state.title = "";
      state.newChars = "";
      state.titleReset = (state.titleReset ?? 0) + 1;
      await refreshProjects();
    } catch (error) {
      state.error = String(error?.message ?? error);
    } finally {
      state.creating = false;
      notify();
    }
  };
  const saveBookChars = async (specArg) => {
    const bookId = state.selected;
    if (!bookId) {
      state.charsError = "先打开一本书再设置字数";
      notify();
      return;
    }
    const spec = specArg === void 0 ? state.detail?.charView?.charLimits ?? "" : specArg;
    state.charsSaving = true;
    state.charsError = "";
    notify();
    try {
      const value = await apiFetch(`/projects/${encodeURIComponent(bookId)}/chars`, {
        method: "POST",
        body: JSON.stringify({ chars: spec ?? "" })
      });
      if (state.detail) state.detail = { ...state.detail, charView: value };
      state.charsValue = value?.charLimits ?? "";
      state.notice = value?.charLimits ? `本章字数已设为 ${value.charMin}–${value.charMax}（出处：${charsSourceText(value.charSource)}）` : `已清除自定义——回到 ${value?.charMin ?? "?"}–${value?.charMax ?? "?"} 字（${charsSourceText(value?.charSource)}）`;
    } catch (error) {
      state.charsError = String(error?.message ?? error);
    } finally {
      state.charsSaving = false;
      notify();
    }
  };
  const charsSourceText = (source) => source === "custom" ? "本书自定义" : source === "platform" ? "投放平台口径" : "插件默认";
  const deleteProject = async () => {
    if (!state.selected) return;
    state.deleteState = "busy";
    notify();
    try {
      await apiFetch(`/projects/${encodeURIComponent(state.selected)}`, { method: "DELETE" });
      player.stop();
      state.selected = null;
      state.view = "projects";
      state.detail = null;
      state.chapterList = [];
      await refreshProjects();
    } catch (error) {
      state.error = String(error?.message ?? error);
      state.deleteState = "confirm";
    }
    notify();
  };
  const goBack = async () => {
    player.stop();
    state.view = "projects";
    state.selected = null;
    state.detail = null;
    state.discardPending = null;
    state.draftModified = false;
    state.rename = null;
    state.listDeleteId = null;
    state.clone = null;
    state.deleteState = null;
    state.gateNotice = null;
    state.saveBlocked = "";
    await refreshProjects();
  };
  const loadContinuity = async () => {
    if (!state.selected) return;
    const mine = seq.open;
    state.continuityLoading = true;
    state.continuityError = "";
    notify();
    try {
      const result = await apiFetch(`/projects/${encodeURIComponent(state.selected)}/continuity`);
      if (mine !== seq.open) return;
      state.continuity = result;
    } catch (error) {
      if (mine !== seq.open) return;
      state.continuity = null;
      state.continuityError = String(error?.message ?? error);
    } finally {
      if (mine === seq.open) {
        state.continuityLoading = false;
        notify();
      }
    }
  };
  const loadDashboard = async (id) => {
    const bookId = id || state.selected;
    if (!bookId) return;
    const mine = seq.open;
    state.dashboardLoading = true;
    state.dashboardError = "";
    notify();
    try {
      const result = await apiFetch(`/projects/${encodeURIComponent(bookId)}/dashboard`);
      if (mine !== seq.open) return;
      state.dashboard = result;
    } catch (error) {
      if (mine !== seq.open) return;
      state.dashboard = null;
      state.dashboardError = String(error?.message ?? error);
    } finally {
      if (mine === seq.open) {
        state.dashboardLoading = false;
        notify();
      }
    }
  };
  const loadDiagnosis = async () => {
    if (!state.selected || state.diagnosisLoading) return;
    const mine = seq.open;
    state.diagnosisLoading = true;
    state.diagnosisError = "";
    notify();
    try {
      const result = await apiFetch(`/projects/${encodeURIComponent(state.selected)}/diagnose`);
      if (mine !== seq.open) return;
      state.diagnosis = result;
    } catch (error) {
      if (mine !== seq.open) return;
      state.diagnosis = null;
      state.diagnosisError = String(error?.message ?? error);
    } finally {
      if (mine === seq.open) {
        state.diagnosisLoading = false;
        notify();
      }
    }
  };
  const REVISION_TIMEOUT_MS = 6e5;
  const revisionErrorText = (error, mode) => {
    const raw = String(error?.message ?? error);
    const what = mode === "proofread" ? "校对" : "润色";
    if (/ENGINE_UNAVAILABLE|引擎未就绪/.test(raw)) return `${what}需要模型服务：本进程还没有可用的模型路由，先在会话里正常对话一次再试。`;
    if (/NO_ROUTE/.test(raw)) return `${what}通道没有可用模型：先在 dsh 里选定模型（正常对话一次即可，润色/校对会直接用当前选中的模型），或检查插件配置里的 engine.channels.${mode}。`;
    if (/GUARD_BLOCKED|守卫/.test(raw)) return `${what}结果被守卫拦下（改动过大或与原文偏离太多），已丢弃——正文没动。`;
    if (/ABORTED/.test(raw)) return `${what}被中止。`;
    return raw;
  };
  const runRevision = async (mode) => {
    if (!state.selected || state.revising) return;
    const bookId = state.selected;
    const chapterNo = state.chapterNo;
    const filtered = mode === "polish" && state.reviewVisible;
    if (filtered && (state.reviewLoading || state.reviewChapter !== chapterNo || !Number.isInteger(state.reviewVersion))) {
      state.error = "审稿项尚未加载完成，请稍候或重新打开审稿项";
      notify();
      return;
    }
    const selectedIssueIds = filtered ? [...state.reviewSelectedIssueIds] : null;
    const guidance = filtered ? state.reviewGuidance.trim() : "";
    if (filtered && selectedIssueIds.length === 0 && guidance === "") {
      state.error = "至少勾选一条审稿项，或填写作者指导；未选意见不会进入提示词";
      notify();
      return;
    }
    const retryKey = `${bookId}:${chapterNo}:${mode}:${filtered ? `${state.reviewVersion}:${selectedIssueIds.slice().sort().join(",")}:${guidance}` : "all"}`;
    const invocationNonce = nonceFor(revisionRetry, retryKey);
    state.revising = mode;
    state.error = "";
    state.notice = "";
    notify();
    try {
      const value = await apiFetch(
        `/projects/${encodeURIComponent(bookId)}/chapters/${chapterNo}/${mode}`,
        {
          method: "POST",
          timeoutMs: REVISION_TIMEOUT_MS,
          // session = 面板锚定的会话 id：服务端拿它找活的父 agent 起子代理
          // （SubagentStartRequest.parent 必填，缺了宿主直接炸进程——0.13.2 前的缺陷）。
          body: JSON.stringify({
            session: state.sessionId ?? void 0,
            invocationNonce,
            ...filtered ? { selectedIssueIds, guidance, chapterVersion: state.reviewVersion } : {}
          })
        }
      );
      if (state.selected !== bookId) return;
      const what = mode === "proofread" ? "校对" : "润色";
      const delta = Number(value?.deltaChars ?? 0);
      state.notice = `${what}完成：提案 ${value.proposalId}（${value.chars} 字，改动 ${delta >= 0 ? "+" : ""}${delta}）—— 到「待批准提案」里点应用才生效`;
      if (value.replayed === true) state.notice += "；已回放首次成功回执，未重复调用模型";
      const warnings = Array.isArray(value.warnings) ? value.warnings.filter((warning) => typeof warning === "string" && warning !== "") : [];
      if (warnings.length > 0) state.notice += `；注意：${warnings.join("；")}`;
      clearRetry(revisionRetry);
      if (filtered) {
        state.reviewVisible = false;
        state.reviewIssues = [];
        state.reviewSelectedIssueIds = [];
        state.reviewVersion = null;
        state.reviewChapter = null;
        state.reviewGuidance = "";
      }
      await ctx.loadProposals(bookId);
    } catch (error) {
      if (Number.isInteger(error?.status)) clearRetry(revisionRetry);
      if (state.selected === bookId) state.error = revisionErrorText(error, mode);
    } finally {
      state.revising = null;
      notify();
    }
  };
  const loadReviewIssues = async () => {
    if (!state.selected || state.reviewLoading) return;
    if (state.reviewVisible) {
      state.reviewVisible = false;
      notify();
      return;
    }
    const bookId = state.selected;
    const chapterNo = state.chapterNo;
    state.reviewVisible = true;
    state.reviewLoading = true;
    state.reviewError = "";
    state.reviewIssues = [];
    state.reviewSelectedIssueIds = [];
    state.reviewChapter = null;
    state.reviewVersion = null;
    notify();
    try {
      const value = await apiFetch(`/projects/${encodeURIComponent(bookId)}/chapters/${chapterNo}/review-issues`);
      if (state.selected !== bookId || state.chapterNo !== chapterNo) return;
      state.reviewIssues = Array.isArray(value?.issues) ? value.issues : [];
      state.reviewSelectedIssueIds = state.reviewIssues.filter((issue) => issue.status === void 0 || issue.status === "open").map((issue) => issue.id);
      state.reviewChapter = chapterNo;
      state.reviewVersion = value?.version ?? null;
    } catch (error) {
      if (state.selected === bookId && state.chapterNo === chapterNo) state.reviewError = String(error?.message ?? error);
    } finally {
      if (state.selected === bookId && state.chapterNo === chapterNo) {
        state.reviewLoading = false;
        notify();
      }
    }
  };
  const setReviewSelection = (all) => {
    state.reviewSelectedIssueIds = all ? state.reviewIssues.filter((issue) => issue.status === void 0 || issue.status === "open").map((issue) => issue.id) : [];
    notify();
  };
  const setReviewIssueStatus = async (id, status) => {
    if (!state.selected || !id || !["open", "resolved", "stale"].includes(status)) {
      state.error = "批注状态动作缺少有效 id 或目标状态";
      notify();
      return;
    }
    const bookId = state.selected;
    const chapterNo = state.chapterNo;
    try {
      const value = await apiFetch(`/projects/${encodeURIComponent(bookId)}/chapters/${chapterNo}/annotations/${encodeURIComponent(id)}`, {
        method: "POST",
        body: JSON.stringify({ status })
      });
      if (state.selected !== bookId || state.chapterNo !== chapterNo) return;
      const annotation = value?.annotation;
      state.reviewIssues = state.reviewIssues.map((issue) => issue.id === id ? { ...issue, ...annotation } : issue);
      state.reviewSelectedIssueIds = state.reviewSelectedIssueIds.filter((selectedId) => selectedId !== id);
      state.notice = status === "resolved" ? "批注已解决；记录保留，正文未自动修改" : status === "open" ? "批注已重开" : "批注已标为失效";
    } catch (error) {
      state.error = String(error?.message ?? error);
    }
    notify();
  };
  const writeSingleChapter = async () => {
    if (!state.selected || state.batchBusy) return;
    const no = state.chapterNo || 1;
    state.batchFrom = String(no);
    state.batchCount = "1";
    state.batchConcurrency = "1";
    await runBatch();
  };
  const runBatch = async (opts = {}) => {
    if (!state.selected || state.batchBusy) return;
    const bookId = state.selected;
    const batchFrom = Number(state.batchFrom) || 1;
    const batchCount = Number(state.batchCount) || 1;
    const retryKey = JSON.stringify({ bookId, batchFrom, batchCount, concurrency: Number(state.batchConcurrency) || 1, force: state.batchForce === true, resume: opts.resume === true });
    const invocationNonce = nonceFor(batchRetry, retryKey);
    state.batchBusy = true;
    state.error = "";
    state.notice = "";
    state.batchResult = null;
    notify();
    try {
      state.batchResult = await apiFetch(`/projects/${encodeURIComponent(bookId)}/draft-batch`, {
        method: "POST",
        timeoutMs: 9e5,
        body: JSON.stringify({
          from: batchFrom,
          count: batchCount,
          concurrency: Number(state.batchConcurrency) || 1,
          force: state.batchForce === true,
          session: state.sessionId ?? void 0,
          invocationNonce,
          // 断点续跑：参数由服务端从 .novel/batch-checkpoint.json 恢复
          ...opts.resume === true ? { resume: true } : {}
        })
      });
      if (state.selected !== bookId) return;
      const st = state.batchResult?.stats ?? {};
      state.notice = `${state.batchResult?.resumed === true ? "断点续跑：" : ""}批量起草完成：落盘 ${st.committed ?? 0} 章，被拦 ${st.failed ?? 0} 章`;
      if (state.batchResult?.replayed === true) state.notice += "；已回放首次成功回执，未重复生成或落章";
      clearRetry(batchRetry);
      if (state.detail?.batchCheckpoint) {
        const batchCheckpoint = state.batchResult?.checkpoint ?? {
          ...state.detail.batchCheckpoint,
          status: (st.failed ?? 0) === 0 ? "done" : "partial"
        };
        state.detail = { ...state.detail, batchCheckpoint };
      }
      if (state.detail && Array.isArray(state.batchResult?.recoveryCandidates)) {
        state.detail = { ...state.detail, recoveryCandidates: state.batchResult.recoveryCandidates };
      }
      await Promise.all([loadChapterList(bookId), ctx.loadProposals(bookId)]);
      if (state.selected !== bookId) return;
      state.continuity = null;
      state.diagnosis = null;
      if ((st.committed ?? 0) > 0 && state.chapterNo >= batchFrom && state.chapterNo < batchFrom + batchCount) {
        await ctx.loadChapter(state.chapterNo);
        state.notice += `；第 ${state.chapterNo} 章已在编辑器里重载为最新版本`;
      }
    } catch (error) {
      if (Number.isInteger(error?.status)) clearRetry(batchRetry);
      if (state.selected === bookId) {
        const raw = String(error?.message ?? error);
        state.error = /ENGINE_UNAVAILABLE|引擎未就绪/.test(raw) ? "批量起草需要模型服务：本进程还没有可用的模型路由。" : raw;
      }
    } finally {
      state.batchBusy = false;
      notify();
    }
  };
  const loadRecoveryCandidate = async (recoveryId) => {
    if (!state.selected || !recoveryId) return;
    if (state.draftModified) {
      state.error = "当前章节还有未保存修改——先保存或丢弃，再载入恢复候选。";
      notify();
      return;
    }
    const bookId = state.selected;
    const mine = ++seq.chapter;
    state.error = "";
    state.notice = "";
    notify();
    try {
      const candidate = await apiFetch(`/projects/${encodeURIComponent(bookId)}/recovery-candidates/${encodeURIComponent(recoveryId)}`);
      if (mine !== seq.chapter || state.selected !== bookId) return;
      let baseline = "";
      try {
        baseline = await apiFetch(`/projects/${encodeURIComponent(bookId)}/chapters/${candidate.chapter}`);
      } catch {
        baseline = "";
      }
      if (mine !== seq.chapter || state.selected !== bookId) return;
      state.chapterNo = candidate.chapter;
      state.baseline = baseline ?? "";
      state.draft = candidate.partialText ?? "";
      state.draftVersion += 1;
      state.draftModified = state.draft !== state.baseline;
      state.undoStack = [];
      state.saveBlocked = "";
      state.detailTab = "write";
      state.notice = `已载入第 ${candidate.chapter} 章恢复候选（${candidate.chars} 字）——尚未写入正文；检查后继续补完并手动保存。${candidate.stale ? "该章后来已有正文，保存会生成新版本。" : ""}`;
    } catch (error) {
      if (mine === seq.chapter) state.error = String(error?.message ?? error);
    }
    notify();
  };
  const createSession = async () => {
    if (!state.sessionId) {
      state.error = "缺会话 id（面板未挂在会话上）——无法创建新会话";
      notify();
      return;
    }
    const oldSessionId = state.sessionId;
    const handoff = state.detail?.session?.handoff ?? "";
    const canJump = typeof ctx.openSession === "function";
    state.busy = true;
    notify();
    try {
      const value = await apiFetch("/session/create", {
        method: "POST",
        // book：服务端据此把新会话 cwd 落到书的工作区根 + 顺手认领（面板跳进即见书）；
        // handoff：服务端 prompt 进新会话（能跳才直发——不能跳时用户还得靠剪贴板，
        // 但直发不冲突：queue 模式下消息就在新会话里等着，粘贴只是多一条）；
        // deferArchive：能跳就延迟归档（先跳后归档，躲开 clearMain 竞态）。
        body: JSON.stringify({
          session: oldSessionId,
          // 必须是**目录名**（bookId）：服务端 locateBook / 认领认的都是它。
          // detail.id 是 novel.json 的内部 id（nb_…），用它传等于书定位与认领双失效。
          book: state.detail?.bookId ?? state.selected ?? state.detail?.id ?? "",
          bookTitle: state.detail?.title ?? "",
          ...handoff ? { handoff } : {},
          ...canJump ? { deferArchive: true } : {}
        })
      });
      if (handoff && !value.prompted && typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(handoff).then(() => {
          state.copiedHandoff = true;
          notify();
        }).catch(() => {
        });
      }
      const archive = canJump ? "" : value.archived ? "旧会话已归档" : value.archiveError ? `旧会话归档失败：${value.archiveError}` : "旧会话可在会话列表手动归档";
      const registered = value.accounted === true || value.inserted;
      const place = registered ? value.inserted ? "已插到原会话旁边" : "已登记进工作区列表" : value.insertError || value.attachError ? `，但登记到工作区列表失败：${value.insertError ?? value.attachError}` : "，且未登记进工作区列表（宿主未暴露工作区面）——到会话列表按名字找";
      const named = value.title ?? (value.renamed ? "（已创建，名未取得）" : "（未命名）");
      const claim = value.claimed ? "，已认领这本书" : value.claimError ? `，认领失败：${value.claimError}` : "";
      const delivery = value.prompted ? "交接摘要已自动发进新会话——它正在开写" : value.promptError ? `摘要直发失败（${value.promptError}），已复制到剪贴板——打开新会话粘贴即续写` : "打开它粘贴交接摘要即续写";
      state.notice = value.createdSessionId ? `新会话「${named}」已创建${value.workspaceMatched ? "，落在原会话的工作区" : ""}${claim}${place}${value.accounted === false ? "；侧栏暂未登记（可刷新页面或到全部会话找）" : ""}——${delivery}${archive ? `；${archive}` : ""}` : "新会话已创建但未取得 id——请到会话列表查看";
      if (value.createdSessionId && canJump) {
        notify();
        const newId = value.createdSessionId;
        const archiveOld = () => apiFetch("/session/archive", { method: "POST", body: JSON.stringify({ session: oldSessionId }) }).catch((error) => console.warn("[novel-forge] 旧会话延迟归档失败（可在会话列表手动归档）：", error?.message ?? error));
        let tries = 0;
        const waitMainThenArchive = () => {
          try {
            ctx.syncSession();
          } catch {
          }
          if (state.sessionId === newId || tries >= 40) {
            archiveOld();
            return;
          }
          tries += 1;
          setTimeout(waitMainThenArchive, 100);
        };
        setTimeout(() => {
          try {
            ctx.openSession(newId);
            waitMainThenArchive();
          } catch {
            archiveOld();
          }
        }, 60);
      }
    } catch (error) {
      state.error = String(error?.message ?? error);
    } finally {
      state.busy = false;
      notify();
    }
  };
  const rotateSession = async () => {
    if (!state.sessionId) {
      state.error = "缺会话 id（面板未挂在会话上）——无法轮换";
      notify();
      return;
    }
    state.busy = true;
    notify();
    try {
      const value = await apiFetch("/session/rotate", {
        method: "POST",
        body: JSON.stringify({ session: state.sessionId })
      });
      state.rotatePending = false;
      state.notice = value.archived ? "已开新会话并归档旧会话——到会话列表打开新会话，点「复制交接摘要」粘一句即可续写" : `新会话已创建，但旧会话归档失败${value.archiveError ? `：${value.archiveError}` : ""}——可在会话列表手动归档`;
    } catch (error) {
      state.error = String(error?.message ?? error);
    } finally {
      state.busy = false;
      notify();
    }
  };
  return {
    loadElements,
    loadChapterList,
    refreshProjects,
    claimProject,
    renameProject,
    cloneProject,
    deleteListProject,
    openProject,
    createProject,
    deleteProject,
    goBack,
    rotateSession,
    createSession,
    loadContinuity,
    loadDiagnosis,
    loadDashboard,
    loadInjection,
    checkUpdate,
    runRevision,
    loadReviewIssues,
    setReviewSelection,
    setReviewIssueStatus,
    writeSingleChapter,
    runBatch,
    saveBookChars,
    loadRecoveryCandidate,
    loadMaintenance,
    runMaintenance,
    reloadDetail
  };
}

// src/client/controllers/events.js
function createEventsController(ctx) {
  const { state, notify, syncSession, player } = ctx;
  const needsModel = (msg) => {
    state.error = msg;
    notify();
  };
  const intentLeave = (pending) => {
    if (state.draftModified) {
      state.discardPending = pending;
      notify();
      return false;
    }
    return true;
  };
  const saveHostConfig = async () => {
    const values = state.hostDraft;
    if (!values || Object.keys(values).length === 0) {
      state.notice = "没有要保存的改动";
      notify();
      return;
    }
    state.hostSaving = true;
    state.error = "";
    state.notice = "";
    notify();
    try {
      await apiFetch("/host-config", { method: "POST", body: JSON.stringify({ values }) });
      state.hostDraft = null;
      state.hostSavedAt = Date.now();
      state.notice = "已写回配置，dsh 正在自动重载（约 2 秒）。";
      setTimeout(() => {
        invalidatePanelConfig();
        void fetchPanelConfig().then((cfg) => {
          state.panelConfig = cfg ?? null;
          notify();
        }).catch(() => {
        });
      }, 2500);
    } catch (error) {
      state.error = `保存宿主设置失败：${error.message}`;
    } finally {
      state.hostSaving = false;
      notify();
    }
  };
  let restartCopiedTimer = null;
  const copyRestartCommand = async () => {
    const cmd = RESTART_COMMAND;
    try {
      await navigator.clipboard.writeText(cmd);
      state.restartCopied = true;
      state.error = "";
      notify();
      if (restartCopiedTimer) clearTimeout(restartCopiedTimer);
      restartCopiedTimer = setTimeout(() => {
        state.restartCopied = false;
        notify();
      }, 1500);
    } catch {
      state.error = `复制失败，请手动执行：${cmd}`;
      notify();
    }
  };
  const handleAction = async (action, target) => {
    syncSession();
    state.error = "";
    state.notice = "";
    switch (action) {
      case "reload-proposals":
        state.proposalsError = null;
        await ctx.loadProposals(state.selected);
        break;
      case "refresh-dashboard":
        await ctx.loadDashboard(state.selected);
        break;
      case "settle-debt": {
        const chapter = Number(target.dataset.id);
        if (!Number.isInteger(chapter) || chapter < 1) {
          state.error = "结清按钮缺章号（data-id 没送达）——面板契约 bug，请附 console 的 [novel-forge] 日志反馈";
          notify();
          break;
        }
        if (!state.selected) break;
        state.settling = { ...state.settling ?? {}, [chapter]: true };
        notify();
        try {
          const value = await apiFetch(`/projects/${encodeURIComponent(state.selected)}/quality/settle`, {
            method: "POST",
            body: JSON.stringify({ chapter })
          });
          state.notice = value?.count > 0 ? `第 ${chapter} 章的 ${value.count} 笔债已结清。` : `第 ${chapter} 章没有未结的债（可能已被并发结清）。`;
          await ctx.loadDashboard(state.selected);
        } catch (error) {
          state.error = `结清失败：${error.message}`;
        } finally {
          state.settling = { ...state.settling ?? {}, [chapter]: false };
          notify();
        }
        break;
      }
      case "refresh-projects":
        await ctx.refreshProjects();
        break;
      case "toggle-scope":
        if (!state.sessionId) break;
        state.sessionScope = state.sessionScope === "all" ? "session" : "all";
        await ctx.refreshProjects();
        break;
      case "create":
        await ctx.createProject();
        break;
      case "open":
        await ctx.openProject(target.dataset.id);
        break;
      case "rename-open": {
        const id = target.dataset.id;
        const p = state.projects.find((x) => x.name === id) || state.unclaimed.find((x) => x.name === id);
        state.rename = { id, value: p?.title || p?.name || "" };
        state.listDeleteId = null;
        notify();
        break;
      }
      case "rename-confirm":
        await ctx.renameProject();
        break;
      case "rename-cancel":
        state.rename = null;
        notify();
        break;
      // 克隆为模板：与改名同款内联表单（clone = {id, value}）。互斥——开一个关另一个
      case "clone-open": {
        const id = target.dataset.id;
        if (!id) {
          state.error = "拿不到要克隆的书（按钮上应有 data-id）";
          notify();
          break;
        }
        state.clone = { id, value: "" };
        state.rename = null;
        state.listDeleteId = null;
        notify();
        break;
      }
      case "clone-confirm":
        await ctx.cloneProject();
        break;
      case "clone-cancel":
        state.clone = null;
        notify();
        break;
      case "list-delete":
        if (state.listDeleteId === target.dataset.id) await ctx.deleteListProject(target.dataset.id);
        else {
          state.listDeleteId = target.dataset.id;
          state.rename = null;
          notify();
        }
        break;
      case "list-delete-cancel":
        state.listDeleteId = null;
        notify();
        break;
      case "back":
        if (!intentLeave({ kind: "back" })) break;
        await ctx.goBack();
        break;
      case "claim":
        await ctx.claimProject(target.dataset.id || null);
        break;
      // 全局提案横幅「去处理」：跳进第一本有待批的书的提案 tab。
      // 已在详情且就是这本 → 只切 tab；否则先 openProject（它内部已 loadProposals）。
      // 书名走 data-id（Btn 写 data-id，与 play-from 同一纪律）；拿不到 id 要报错不许静默。
      case "goto-proposals": {
        const id = target.dataset.id;
        if (!id) {
          state.error = "拿不到目标书（按钮上应有 data-id）";
          notify();
          break;
        }
        if (state.view !== "detail" || state.selected !== id) {
          await ctx.openProject(id);
          if (state.selected !== id) return;
        }
        state.detailTab = "proposals";
        await ctx.loadProposals(id);
        notify();
        break;
      }
      // 详情页六个标签：资料 / 写作 / 体检 / 提案 / 批量 / 章节
      case "detail-tab": {
        const wanted = target.dataset.tab;
        const tab = ["assets", "write", "check", "proposals", "batch", "chapters"].includes(wanted) ? wanted : "assets";
        if (state.detailTab !== tab) state.detailTab = tab;
        target.closest?.("[data-nf-body]")?.scrollTo?.(0, 0);
        if (tab === "chapters") await ctx.loadChapterList();
        notify();
        break;
      }
      case "play-from": {
        state.detailTab = "chapters";
        const no = Number(target.dataset.id);
        if (!Number.isFinite(no) || no <= 0) {
          state.error = `拿不到要播的章号（播放钮上应有 data-id，实际是 "${target.dataset.id ?? ""}"）`;
          notify();
          break;
        }
        try {
          await player.playFrom(no);
        } catch (error) {
          state.error = String(error?.message ?? error);
          notify();
        }
        break;
      }
      case "read-chapter": {
        state.detailTab = "chapters";
        const no = Number(target.dataset.id);
        if (!Number.isFinite(no) || no <= 0) {
          state.error = `拿不到要读的章号（阅读钮上应有 data-id，实际是 "${target.dataset.id ?? ""}"）`;
          notify();
          break;
        }
        const meta = state.chapterList.find((c) => c.no === no);
        state.reader = { no, title: meta?.title ?? `第 ${no} 章`, text: "", loading: true };
        notify();
        try {
          const text = await apiFetch(`/projects/${encodeURIComponent(state.selected)}/chapters/${no}`);
          if (state.reader?.no === no) {
            state.reader = { no, title: meta?.title ?? `第 ${no} 章`, text: String(text ?? ""), loading: false };
          }
        } catch (error) {
          if (state.reader?.no === no) state.reader = null;
          state.error = `读不出第 ${no} 章正文：${String(error?.message ?? error)}`;
        }
        notify();
        break;
      }
      case "review-open-chapter": {
        const no = Number(target.dataset.id);
        if (!Number.isFinite(no) || no <= 0) {
          state.error = `拿不到要打开的章号（审稿条目上应有 data-id，实际是 "${target.dataset.id ?? ""}"）`;
          notify();
          break;
        }
        state.detailTab = "write";
        if (no === state.chapterNo) break;
        if (!intentLeave({ kind: "chapter", no })) break;
        await ctx.loadChapter(no);
        break;
      }
      case "close-reader":
        state.reader = null;
        notify();
        break;
      case "playback-pause":
        player.pause();
        notify();
        break;
      case "playback-resume":
        player.resume();
        notify();
        break;
      case "playback-stop":
        player.stop();
        notify();
        break;
      case "goto-lorebook":
        state.view = "lorebook";
        state.selected = target.dataset.id || state.selected;
        await ctx.loadLoreEntries(state.selected || "default");
        break;
      case "back-from-lore":
      case "back-from-settings":
        state.view = state.selected ? "detail" : "projects";
        notify();
        break;
      case "goto-settings":
        state.view = "settings";
        state.hostDraft = null;
        state.restartCopied = false;
        notify();
        break;
      case "save-host-config":
        await saveHostConfig();
        break;
      case "reset-host-config":
        state.hostDraft = null;
        notify();
        break;
      case "copy-restart-cmd":
        await copyRestartCommand();
        break;
      case "write":
        await ctx.writeSingleChapter();
        break;
      case "polish":
        await ctx.runRevision("polish");
        break;
      case "review-options":
        await ctx.loadReviewIssues();
        break;
      case "review-select-all":
        ctx.setReviewSelection(true);
        break;
      case "review-select-none":
        ctx.setReviewSelection(false);
        break;
      case "annotation-status":
        if (!target.dataset.id || !target.dataset.choice) {
          state.error = "批注按钮缺少 data-id 或 data-choice";
          notify();
          break;
        }
        await ctx.setReviewIssueStatus(target.dataset.id, target.dataset.choice);
        break;
      case "proofread":
        await ctx.runRevision("proofread");
        break;
      case "impact":
        await ctx.loadImpact();
        break;
      case "continuity":
        await ctx.loadContinuity();
        break;
      case "draft-batch":
        await ctx.runBatch();
        break;
      case "draft-batch-resume":
        await ctx.runBatch({ resume: true });
        break;
      case "recovery-load":
        if (!target.dataset.id) {
          state.error = "恢复按钮缺少 data-id，未载入任何候选";
          notify();
          break;
        }
        await ctx.loadRecoveryCandidate(target.dataset.id);
        break;
      case "diagnose":
        await ctx.loadDiagnosis();
        break;
      // 维护操作（破坏性/还原类动作的作者通道）：两段确认——
      // 第一击只上膛（maintPending），第二击才发请求。破坏性动作不许单击即生效。
      case "maintenance-load":
        await ctx.loadMaintenance();
        break;
      case "maint-arm": {
        const kind = target.dataset.kind;
        if (!kind) {
          state.error = "维护按钮缺少 data-kind，未选择任何动作";
          notify();
          break;
        }
        const payload = {};
        if (kind === "restore_backup") payload.backupId = target.dataset.id ?? "";
        if (kind === "promise_restore") {
          const v = String(state.maintPromiseV ?? "").trim();
          if (!v) {
            state.error = "请先填写要回退到的承诺书版本号（见「共 N 个历史版本」）";
            notify();
            break;
          }
          payload.v = v;
        }
        if (kind === "rollback") payload.to = state.maintTo;
        state.maintPending = { kind, payload, label: target.dataset.label ?? kind };
        notify();
        break;
      }
      case "maint-confirm": {
        const pending = state.maintPending;
        if (!pending) {
          state.error = "没有待确认的维护动作";
          notify();
          break;
        }
        await ctx.runMaintenance(pending.kind, pending.payload);
        break;
      }
      case "maint-cancel":
        state.maintPending = null;
        notify();
        break;
      case "load-injection":
        await ctx.loadInjection();
        break;
      case "check-update":
        await ctx.checkUpdate();
        break;
      case "import-demo":
      case "import-file":
        needsModel("请在会话中调用 novel_import 导入");
        break;
      case "save":
        state.saveBlocked = "";
        await ctx.saveChapter();
        break;
      // 本书每章字数区间（用户 2026-10-20）：保存读编辑框当前值；
      // 「跟随平台/插件默认」= 清除自定义（送空串），两条都是显式一键。
      case "save-chars":
        await ctx.saveBookChars(state.charsValue);
        break;
      case "clear-chars":
        state.charsValue = "";
        await ctx.saveBookChars("");
        break;
      // 门禁拦下后的二次确认：只有这一条路径带 force（内容门禁类判定可放行，
      // 字数/账本/熔断服务端仍硬拦）——不做默认放行，也不许静默跳过。
      case "save-force":
        await ctx.saveChapter({ force: true });
        break;
      // 闸门收紧 B 的人通道：人工批准本章细纲（打 REST /approve，via:'panel'）。
      // requireHumanApprove 开着时模型面不放行，这里是唯一批准入口。
      case "approve-outline":
        await ctx.approveOutline();
        break;
      case "approve-strategy":
        await ctx.approveStrategy();
        break;
      case "backfill-strategy":
        await ctx.backfillStrategy();
        break;
      // M14 修复：刷新会重拉当前章、覆盖编辑器——有未保存改动时走同一套
      // 「确认丢弃」流程（与切章一致），不再静默把草稿冲掉
      case "refresh":
        if (state.selected && state.chapterNo) {
          if (state.draftModified) {
            state.discardPending = { kind: "chapter", no: state.chapterNo };
            notify();
          } else await ctx.loadChapter(state.chapterNo);
        }
        break;
      // 提案：应用 / 丢弃都是**用户主权动作**（工具面刻意不提供，见 lib/proposals.js）
      case "proposal-view":
        await ctx.toggleProposalDetail(target.dataset.id);
        break;
      case "proposal-apply":
        await ctx.applyProposalAction(target.dataset.id);
        break;
      case "extraction-apply":
        if (!target.dataset.id) {
          state.error = "档案提案应用按钮缺少 data-id";
          notify();
          break;
        }
        await ctx.applyExtraction(target.dataset.id);
        break;
      case "proposal-discard":
        await ctx.discardProposalAction(target.dataset.id);
        break;
      case "proposal-merge-open":
        await ctx.prepareProposalMerge(target.dataset.id);
        break;
      case "proposal-merge-choice":
        ctx.chooseMergeParagraph(target.dataset.id, target.dataset.row, target.dataset.choice);
        break;
      case "proposal-merge-cancel":
        state.proposalMerge = null;
        notify();
        break;
      case "proposal-merge-apply":
        await ctx.applyMergedProposal(target.dataset.id);
        break;
      case "export":
        await ctx.exportProject();
        break;
      case "delete":
        if (state.deleteState === "busy") break;
        if (state.deleteState === "confirm") await ctx.deleteProject();
        else {
          state.deleteState = "confirm";
          notify();
        }
        break;
      case "delete-cancel":
        state.deleteState = null;
        notify();
        break;
      // 未保存改动：确认丢弃后才真正离开 / 换章；取消则留在原地
      case "discard-confirm": {
        const pending = state.discardPending;
        state.discardPending = null;
        state.draftModified = false;
        if (pending?.kind === "back") await ctx.goBack();
        else if (pending?.kind === "chapter") await ctx.loadChapter(pending.no);
        else notify();
        break;
      }
      case "discard-cancel":
        state.discardPending = null;
        notify();
        break;
      case "copy-handoff": {
        const handoff = state.detail?.session?.handoff;
        if (!handoff) break;
        const clipboard = typeof navigator !== "undefined" ? navigator?.clipboard : void 0;
        if (typeof clipboard?.writeText !== "function") {
          state.error = "剪贴板不可用（非安全上下文）——请在详情里手动选中交接摘要复制";
          notify();
          break;
        }
        clipboard.writeText(handoff).then(() => {
          state.copiedHandoff = true;
          notify();
        }).catch((error) => {
          state.error = `复制失败：${error?.message ?? error}`;
          notify();
        });
        break;
      }
      case "session-create":
        await ctx.createSession();
        break;
      case "session-rotate": {
        if (!state.rotatePending) {
          state.rotatePending = true;
          notify();
          break;
        }
        state.rotatePending = false;
        await ctx.rotateSession();
        break;
      }
      case "lore-new":
        state.loreForm = { ...emptyLoreForm(), mode: "new" };
        state.loreDeleteId = null;
        notify();
        break;
      case "lore-edit": {
        const entry = state.loreEntries.find((x) => sameEntryId(x.id, target.dataset.id));
        if (entry) {
          state.loreForm = {
            mode: "edit",
            id: String(entry.id),
            name: entry.name,
            content: entry.content,
            keywords: (entry.keywords || []).join(","),
            alwaysActive: entry.always_active,
            enabled: entry.enabled,
            priority: String(entry.priority),
            bookId: entry.book_id || ""
          };
          state.loreDeleteId = null;
          notify();
        } else if (target.dataset.id !== void 0) {
          state.error = `找不到要编辑的世界书条目（id "${target.dataset.id}"）`;
          notify();
        }
        break;
      }
      case "lore-save":
        await ctx.saveLoreEntry();
        break;
      case "lore-cancel":
        state.loreForm = emptyLoreForm();
        notify();
        break;
      case "lore-toggle":
        await ctx.toggleLoreEntry(target.dataset.id);
        break;
      // 删除两步确认（与列表页删书同款）：第一次点只点亮确认行，再点才真删——
      // 世界书条目删了就没了（关键词、优先级、内容全在一条里），误触不可逆。
      case "lore-delete":
        if (sameEntryId(state.loreDeleteId, target.dataset.id)) {
          state.loreDeleteId = null;
          await ctx.deleteLoreEntry(target.dataset.id);
        } else {
          state.loreDeleteId = target.dataset.id;
          notify();
        }
        break;
      case "lore-delete-cancel":
        state.loreDeleteId = null;
        notify();
        break;
      default:
        state.error = `未处理的动作：${action}（界面按钮与控制器动作名不符，请报告）`;
        console.warn("[novel-forge] unknown action:", action);
        notify();
        break;
    }
  };
  const onClick = (e) => {
    const actionEl = e.target?.closest?.("[data-action]");
    if (actionEl) {
      e.preventDefault();
      e.stopPropagation();
      void handleAction(actionEl.dataset.action, actionEl);
    }
  };
  const onHostField = (e) => {
    const field2 = e.target?.dataset?.field;
    if (!field2?.startsWith("host-") || field2 === "host-save") return false;
    const key = field2.slice(5);
    const knob = (state.panelConfig?.hostKnobs ?? []).find((k) => k.key === key);
    if (!knob) return true;
    let value;
    if (knob.type === "bool") value = e.target.checked === true;
    else if (knob.type === "int") {
      const n = Number(e.target.value);
      if (e.target.value === "" || !Number.isInteger(n)) return true;
      value = n;
    } else value = e.target.value;
    const original = knob.current;
    const draft = { ...state.hostDraft ?? {} };
    if (value === original) delete draft[key];
    else draft[key] = value;
    state.hostDraft = draft;
    notify();
    return true;
  };
  const onInput = (e) => {
    const field2 = e.target?.dataset?.field;
    if (onHostField(e)) return;
    if (field2 === "title") {
      state.title = e.target.value;
    } else if (field2 === "new-chars") {
      state.newChars = e.target.value;
    } else if (field2 === "chars-value") {
      state.charsValue = e.target.value;
    } else if (field2 === "maint-to") state.maintTo = e.target.value;
    else if (field2 === "maint-promise-v") state.maintPromiseV = e.target.value;
    else if (field2 === "project-filter") {
      state.filter = e.target.value;
      notify();
    } else if (field2 === "draft") {
      state.draft = e.target.value;
      state.draftModified = e.target.value !== state.baseline;
    } else if (field2 === "review-guidance") state.reviewGuidance = e.target.value;
    else if (field2 === "ledger-facts") state.ledgerFacts = e.target.value;
    else if (field2 === "ledger-evidence") state.ledgerEvidence = e.target.value;
    else if (field2 === "ledger-cognition") state.ledgerCognition = e.target.value;
    else if (field2 === "proposal-ledger-facts" || field2 === "proposal-ledger-evidence" || field2 === "proposal-ledger-cognition") {
      const pid = e.target?.dataset?.pid;
      if (!pid) {
        state.error = "提案账本输入缺少 data-pid，本次输入未记录";
        notify();
        return;
      }
      const key = {
        "proposal-ledger-facts": "facts",
        "proposal-ledger-evidence": "evidence",
        "proposal-ledger-cognition": "cognition"
      }[field2];
      const draft = { ...state.proposalLedger?.[pid] ?? {}, [key]: e.target.value };
      state.proposalLedger = { ...state.proposalLedger ?? {}, [pid]: draft };
    } else if (field2 === "export-format") {
      state.exportFormat = e.target.value;
      notify();
    } else if (field2 === "rename-value") {
      if (state.rename) state.rename.value = e.target.value;
    } else if (field2 === "clone-value") {
      if (state.clone) state.clone.value = e.target.value;
    } else if (field2 === "chapterNo") {
      const no = Number(e.target.value);
      if (Number.isInteger(no) && no >= 1) {
        if (state.draftModified) {
          state.discardPending = { kind: "chapter", no };
          notify();
        } else void ctx.loadChapter(no);
      }
    } else if (field2 === "lore-name") state.loreForm.name = e.target.value;
    else if (field2 === "lore-keywords") state.loreForm.keywords = e.target.value;
    else if (field2 === "lore-content") state.loreForm.content = e.target.value;
    else if (field2 === "lore-priority") state.loreForm.priority = e.target.value;
    else if (field2?.startsWith("extraction-") && field2 !== "extraction-selected" && field2 !== "extraction-always") {
      const pid = e.target?.dataset?.pid;
      const id = e.target?.dataset?.id;
      if (!pid || !id) {
        state.error = "档案候选输入缺少 data-pid 或 data-id";
        notify();
        return;
      }
      const key = { "extraction-name": "name", "extraction-content": "content", "extraction-aliases": "aliases", "extraction-keywords": "keywords", "extraction-priority": "priority" }[field2];
      if (key) ctx.updateExtractionEdit(pid, id, key, e.target.value);
    } else if (field2 === "batch-from") state.batchFrom = e.target.value;
    else if (field2 === "injection-chapter") state.injectionChapter = e.target.value;
    else if (field2 === "batch-count") state.batchCount = e.target.value;
    else if (field2 === "batch-concurrency") state.batchConcurrency = e.target.value;
    else if (field2 === "batch-force") state.batchForce = e.target.checked === true;
    else if (field2 === "review-issue") {
      const id = e.target?.dataset?.id;
      if (!id) {
        state.error = "审稿项缺少 data-id，未修改选择";
        notify();
        return;
      }
      const selected = new Set(state.reviewSelectedIssueIds);
      if (e.target.checked === true) selected.add(id);
      else selected.delete(id);
      state.reviewSelectedIssueIds = [...selected];
      notify();
    } else if (field2 === "extraction-selected" || field2 === "extraction-always") {
      const pid = e.target?.dataset?.pid;
      const id = e.target?.dataset?.id;
      if (!pid || !id) {
        state.error = "档案候选复选框缺少 data-pid 或 data-id";
        notify();
        return;
      }
      if (field2 === "extraction-selected") ctx.toggleExtractionItem(pid, id, e.target.checked === true);
      else ctx.updateExtractionEdit(pid, id, "always", e.target.checked === true);
      notify();
    }
  };
  const onChangeEvent = (e) => {
    const field2 = e.target?.dataset?.field;
    if (onHostField(e)) return;
    if (field2 === "lore-always") state.loreForm.alwaysActive = e.target.checked;
    else if (field2 === "ledger-open") {
      state.ledgerOpen = e.target.checked === true;
      notify();
    } else if (field2 === "proposal-ledger-open") {
      const pid = e.target?.dataset?.pid;
      if (!pid) {
        state.error = "提案账本开关缺少 data-pid，输入区未切换";
        notify();
        return;
      }
      state.proposalLedgerOpen = { ...state.proposalLedgerOpen ?? {}, [pid]: e.target.checked === true };
      notify();
    } else if (field2 === "export-split") {
      state.exportSplit = e.target.checked === true;
      notify();
    } else if (field2 === "batch-concurrency") state.batchConcurrency = e.target.value;
    else if (field2 === "batch-force") state.batchForce = e.target.checked === true;
    else if (field2 === "review-issue") {
      const id = e.target?.dataset?.id;
      if (!id) {
        state.error = "审稿项缺少 data-id，未修改选择";
        notify();
        return;
      }
      const selected = new Set(state.reviewSelectedIssueIds);
      if (e.target.checked === true) selected.add(id);
      else selected.delete(id);
      state.reviewSelectedIssueIds = [...selected];
      notify();
    } else if (field2 === "extraction-selected" || field2 === "extraction-always") {
      const pid = e.target?.dataset?.pid;
      const id = e.target?.dataset?.id;
      if (!pid || !id) {
        state.error = "档案候选复选框缺少 data-pid 或 data-id";
        notify();
        return;
      }
      if (field2 === "extraction-selected") ctx.toggleExtractionItem(pid, id, e.target.checked === true);
      else ctx.updateExtractionEdit(pid, id, "always", e.target.checked === true);
      notify();
    }
  };
  let bound = null;
  const attach = (node) => {
    if (!node || bound === node) return;
    detach();
    bound = node;
    node.addEventListener("click", onClick);
    node.addEventListener("input", onInput);
    node.addEventListener("change", onChangeEvent);
  };
  const detach = () => {
    if (restartCopiedTimer) {
      clearTimeout(restartCopiedTimer);
      restartCopiedTimer = null;
    }
    if (!bound) return;
    try {
      bound.removeEventListener("click", onClick);
      bound.removeEventListener("input", onInput);
      bound.removeEventListener("change", onChangeEvent);
    } catch {
    }
    bound = null;
  };
  return { handleAction, attach, detach };
}

// src/client/panel.js
var ForgeBoundary = typeof Component === "function" ? class extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error) {
    console.error("[novel-forge] 面板渲染失败：", error);
  }
  render() {
    if (this.state.error) {
      return h(
        "div",
        { style: { padding: "16px", color: color.danger, fontSize: "12.5px", lineHeight: 1.7, whiteSpace: "pre-wrap" } },
        "面板渲染失败：" + String(this.state.error?.message ?? this.state.error)
      );
    }
    return this.props.children;
  }
} : null;
function createForgeController({ sessionId = null, resolveSessionId = null, onChange = () => {
}, openSession = null } = {}) {
  const state = initialState();
  state.sessionId = sessionId ?? null;
  const notify = () => {
    try {
      onChange();
    } catch (error) {
      console.error("[novel-forge] 面板重渲染失败：", error);
    }
  };
  const syncSession = () => {
    if (typeof resolveSessionId !== "function") return;
    try {
      const id = resolveSessionId();
      if (typeof id === "string" && id !== "" && id !== state.sessionId) state.sessionId = id;
    } catch {
    }
  };
  const withSession2 = (path) => {
    syncSession();
    if (!state.sessionId) return path;
    const sep = path.includes("?") ? "&" : "?";
    return `${path}${sep}session=${encodeURIComponent(state.sessionId)}`;
  };
  setSessionProvider(() => {
    syncSession();
    return state.sessionId;
  });
  const seq = { open: 0, chapter: 0 };
  const player = createTtsPlayer({
    synth: resolveSynth(),
    loadChapter: (no) => apiFetch(`/projects/${encodeURIComponent(state.selected)}/chapters/${no}`),
    hasChapter: (no) => state.chapterList.some((c) => c.no === no),
    // 连播/空章跳过都要"下一个存在的章"，不是 currentNo+1 —— 章号有缺口不能早停
    //（chapterList 服务端已按 no 升序排）
    nextChapterAfter: (no) => {
      const n = state.chapterList.find((c) => c.no > no);
      return n ? n.no : null;
    },
    onChange: (playback) => {
      state.playback = playback;
      notify();
    }
  });
  const ctx = { state, notify, syncSession, withSession: withSession2, seq, player, openSession };
  Object.assign(ctx, createChaptersController(ctx));
  Object.assign(ctx, createLoreController(ctx));
  Object.assign(ctx, createProposalsController(ctx));
  Object.assign(ctx, createProjectsController(ctx));
  Object.assign(ctx, createEventsController(ctx));
  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    void fetchPanelConfig().then((cfg) => {
      state.panelConfig = cfg ?? null;
      notify();
    }).catch(() => {
    });
    void ctx.refreshProjects();
  };
  const setSession = (next) => {
    const id = next ?? null;
    if (state.sessionId === id) return;
    state.sessionId = id;
    seq.open += 1;
    seq.chapter += 1;
    player.stop();
    state.selected = null;
    state.detail = null;
    state.view = "projects";
    state.chapterList = [];
    state.rename = null;
    state.listDeleteId = null;
    state.clone = null;
    state.sessionScope = "session";
    state.loreDeleteId = null;
    state.filter = "";
    started = true;
    notify();
    void ctx.refreshProjects();
  };
  return {
    state,
    notify,
    attach: ctx.attach,
    detach: ctx.detach,
    start,
    setSession,
    refreshProjects: ctx.refreshProjects,
    handleAction: ctx.handleAction,
    syncSession,
    loadProposals: ctx.loadProposals,
    refreshProposalsIfIdle: ctx.refreshProposalsIfIdle,
    stopPlayback: () => player.stop()
  };
}
function panelSubtitle(s) {
  if (s.view === "detail") {
    const title = s.detail?.title || s.selected || "这本书";
    const n = (s.chapterList ?? []).length;
    return n > 0 ? `${title} · 已写 ${n} 章` : title;
  }
  if (s.view === "lorebook") return `${s.selected || "默认"} · 世界书`;
  if (s.view === "settings") return "能力清单";
  const total = (s.projects ?? []).length;
  if (s.loading && total === 0) return "载入中…";
  const unclaimed = (s.unclaimed ?? []).length;
  return `${total} 本书` + (unclaimed > 0 ? ` · ${unclaimed} 本待认领` : "");
}
function ForgePanel(props) {
  const sessionId = props?.sessionId ?? null;
  const resolveSessionId = props?.resolveSessionId ?? null;
  const [, forceTick] = useState(0);
  const controllerRef = useRef(null);
  const nodeRef = useRef(null);
  if (controllerRef.current === null) {
    controllerRef.current = createForgeController({
      sessionId,
      resolveSessionId,
      onChange: () => forceTick((n) => n + 1)
    });
  }
  const controller = controllerRef.current;
  useEffect(() => {
    controller.setSession(sessionId);
  }, [sessionId]);
  useEffect(() => {
    ensureStyles();
    const node = nodeRef.current;
    if (node) controller.attach(node);
    controller.start();
    const reloadIfIdle = () => controller.refreshProposalsIfIdle();
    document.addEventListener("visibilitychange", reloadIfIdle);
    window.addEventListener("focus", reloadIfIdle);
    return () => {
      controller.stopPlayback();
      controller.detach();
      document.removeEventListener("visibilitychange", reloadIfIdle);
      window.removeEventListener("focus", reloadIfIdle);
    };
  }, []);
  const s = controller.state;
  const view = h(
    "div",
    {
      [PANEL_ATTR]: "1",
      ref: nodeRef,
      style: rootStyle
    },
    // 品牌条：logo（自绘铁砧 + 火苗，不再是系统 emoji）+ 标题 + 副题 + 会话范围
    h(
      "div",
      { style: headerStyle },
      h(
        "div",
        { style: brandMarkStyle },
        Ico("forge", { size: 19, strokeWidth: 1.6 })
      ),
      h(
        "div",
        { style: { flex: "1 1 auto", minWidth: 0 } },
        h(
          "div",
          { style: { display: "flex", alignItems: "center", gap: space.sm } },
          h("span", { style: titleStyle }, "锻炉"),
          h("span", { style: chip() }, "v" + (window.__NOVEL_FORGE_VERSION__ || "?"))
        ),
        h("div", { style: subtitleStyle }, panelSubtitle(s))
      ),
      s.sessionId ? h("button", {
        "data-action": "toggle-scope",
        title: "书单范围：本会话 ⇄ 全部项目（多会话各写各的书，只看本会话会漏掉别的会话建的书）",
        style: { ...chip({ tone: s.sessionScope === "all" ? "neutral" : "accent" }), cursor: "pointer" }
      }, s.sessionScope === "all" ? "全部项目" : "本会话") : h("span", {
        style: { ...chip({ tone: "neutral" }) }
      }, "全部项目"),
      // 设置入口常驻在头部：详情页/世界书页都够不到列表页那个按钮，
      // 用户想看一眼「面板到底能做什么」时不该先退回列表
      h("button", {
        "data-action": "goto-settings",
        // 走按钮皮肤：底/描边/字色交给 css.js，这样它有悬停与按下反馈
        "data-nf-btn": "1",
        "data-variant": "secondary",
        title: "设置 · 能力清单",
        "aria-label": "设置 · 能力清单",
        style: {
          flex: "none",
          cursor: "pointer",
          fontFamily: "inherit",
          fontSize: "13px",
          lineHeight: 1,
          padding: "5px 7px",
          borderRadius: "8px",
          display: "inline-flex",
          alignItems: "center"
        }
      }, Ico("settings", { size: 15 }))
    ),
    h(
      "div",
      { "data-nf-body": "1", style: bodyStyle },
      s.view === "projects" ? h(ProjectListView, { state: s }) : null,
      s.view === "detail" ? h(ProjectDetailView, { state: s }) : null,
      s.view === "lorebook" ? h(LorebookView, { state: s }) : null,
      s.view === "settings" ? h(SettingsView, { state: s }) : null
    )
  );
  return ForgeBoundary ? h(ForgeBoundary, null, view) : view;
}

// src/client/index.js
var PLUGIN_VERSION = "1.18.1";
window.__NOVEL_FORGE_VERSION__ = PLUGIN_VERSION;
var inject = ["slots", "sidebarRightTabs", "sidebarRight", "sessions"];
function apply(ctx) {
  console.info("[novel-forge] client apply v" + PLUGIN_VERSION + " — 注册右侧栏 tab");
  try {
    registerForgeTab(ctx, (props) => ForgePanel({
      ...props,
      resolveSessionId: () => currentSessionId(ctx),
      // 宿主客户端导航面（dsh-client-ui-workspace，宿主 UI 插件同款用法）：
      // 「创建新会话并交接」成功后直接跳进新会话，不落在「选择工作区」空白页。
      // 面不存在（旧宿主/服务未装载）时为 null，面板退化为提示手动打开。
      openSession: (id) => ctx.uiWorkspace?.openSession?.(id)
    }));
  } catch (error) {
    console.error("[novel-forge] 右侧栏 tab 注册失败（可从右侧栏 guide 页手动进入）", error);
  }
  try {
    let openedByAuto = null;
    let disposed = false;
    if (typeof ctx.effect === "function") {
      ctx.effect(
        () => () => {
          disposed = true;
          if (typeof openedByAuto === "function") openedByAuto();
        },
        "dsh-novel-forge: 自动打开锻炉 tab"
      );
    }
    const gate = typeof fetch === "function" ? fetchPanelConfig().then(
      (cfg) => cfg?.autoOpenPanel !== false,
      () => true
    ) : Promise.resolve(true);
    gate.then((shouldOpen) => {
      if (disposed || !shouldOpen || openedByAuto) return;
      try {
        openedByAuto = openForgeTab(ctx);
      } catch (error) {
        console.warn('[novel-forge] 独立打开右侧栏 tab 失败，可从右侧栏 guide 页手动进入（"小说锻炉"）', error);
      }
    }, () => {
    });
  } catch (error) {
    console.warn('[novel-forge] 独立打开右侧栏 tab 失败，可从右侧栏 guide 页手动进入（"小说锻炉"）', error);
  }
  if (typeof window !== "undefined") {
    window.__novelForge = {
      version: PLUGIN_VERSION,
      kind: TAB_KIND,
      open: () => openForgeTab(ctx, { maxTries: 1 })
    };
  }
}
var __internals = {
  TAB_ID,
  TAB_KIND,
  tabDefinition,
  openForgeTab,
  currentSessionId,
  startForgeAutoOpen,
  ForgePanel,
  createForgeController,
  chunkText,
  createTtsPlayer,
  resolveSynth,
  apiFetch,
  FETCH_TIMEOUT_MS,
  // 交互态样式表：测试要能验证「三态规则齐不齐」「注入是不是单例」
  buildCss,
  ensureStyles,
  PANEL_ATTR,
  STYLE_ID,
  // 视图原语：Feedback 的 role 契约、列表筛选的匹配与渲染
  projectMatches,
  ProjectListView,
  Feedback,
  // Btn（无障碍名是否真落到 props）与章节目录视图（图标按钮的 aria-label 端到端）
  Btn,
  ChapterListView,
  // 世界书视图：测试要拿它真实渲染出的 data-id（字符串 id 'W1'）驱动控制器
  LorebookView,
  // 其余视图导出：动作契约对账用例要渲染它们、收集真实 data-action（视图↔控制器一致性）
  ProjectDetailView,
  ProjectOverviewView,
  SettingsView,
  BatchRecordsView,
  RecoveryCandidatesView,
  ProposalMergeView,
  ExtractionProposalView
};

		return module.exports;
	}
});

