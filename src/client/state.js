// src/client/state.js — 抽屉的全部可变状态。
//
// 为什么不用 React state：宿主环境下 React 合成事件不可靠，交互统一走
// `data-action` + 原生 click 代理；因此状态放在闭包对象里，改完手动 render()。
// 好处是 headless 测试可以构造 state 直接断言，不必驱动 React。

/** 一次性的世界书表单（避免同一坨字面量在 5 处重复）。 */
export function emptyLoreForm() {
	return {
		mode: 'none', // 'none' | 'new' | 'edit'
		id: '', name: '', content: '', keywords: '',
		alwaysActive: false, enabled: true, priority: '50', bookId: '',
	};
}

/** 抽屉初始状态。 */
export function initialState() {
	return {
		// 会话身份（slot inject 工厂注入）—— 列表/创建/认领都按它过滤
		sessionId: null,
		// 视图路由
		view: 'projects', // 'projects' | 'detail' | 'lorebook' | 'settings'
		selected: null,
		// 项目列表
		// sessionFallback：会话过滤为空但全量有书 → 回落显示全部（宿主 slot 会话标识
		// 与工具写入的 session id 可能不同源）。null = 未触发过回落。
		projects: [], sessionFallback: null, unclaimed: [], loading: true, error: '', notice: '',
		creating: false, busy: false, title: '', genre: '',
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
		newChars: '', charsValue: undefined, charsSaving: false, charsError: '',
		// 列表筛选（>8 本才显示输入框）：按书名/目录名/题材做客户端子串匹配
		filter: '',
		// 列表内联改名 / 删除：rename = {id, value} | null；listDeleteId = 待确认删除的书 id | null
		// listDeleting：删除请求在途的**独立**标记。不能拿 listDeleteId 塞 'busy' 当哨兵——
		// 确认行的渲染条件是 `listDeleteId === p.name`，哨兵会让整行卸载（闪一下）且
		// 「删除中…」分支永远不可达。
		// clone = {id, value} | null：克隆为模板的输入行（value 是新书目录名）
		rename: null, renaming: false, listDeleteId: null, listDeleting: false, clone: null, cloning: false,
		// 项目详情
		detail: null, chapterNo: 1, writing: false,
		draft: '', draftVersion: 0,
		// 旁路引擎动作（0.13.0）：'polish' | 'proofread' | null。
		// 两者都是**长任务**（服务端可能重试到几分钟），所以单独一个忙标记，
		// 而不是复用 writing —— 否则「写章中」和「润色中」会互相把按钮按死。
		revising: null,
		// 可勾选审稿项：只有这个面板打开且已加载时，润色才按选择集发送。
		reviewVisible: false, reviewLoading: false, reviewIssues: [], reviewSelectedIssueIds: [],
		reviewChapter: null, reviewVersion: null, reviewGuidance: '', reviewError: '',
		// 前章影响清单：只读提示，不自动重写后章。
		impact: null, impactChapter: null, impactLoading: false, impactError: '',
		// 全书体检（GET /continuity，纯函数零 token）：null = 没查过
		continuity: null, continuityLoading: false, continuityError: '',
		// 创作驾驶舱（GET /dashboard，只读聚合）：打开详情自动拉，手动可刷新
		dashboard: null, dashboardLoading: false, dashboardError: '',
		// 黄金三章诊断（GET /diagnose，同为纯函数零 token）：null = 没查过
		diagnosis: null, diagnosisLoading: false, diagnosisError: '',
		// 写前注入预览（GET /injection，只读零 token）：模型收到的简报全文 + 预算报账。
		// injectionChapter 是输入框值（空串 = 用服务端默认「最新已写章+1」）。
		injection: null, injectionLoading: false, injectionError: '', injectionChapter: '',
		// 更新检测（GET /update-check，按需触发、只读不装）：version 是面板版本号（apply 写入）。
		version: typeof window !== 'undefined' && window.__NOVEL_FORGE_VERSION__ ? String(window.__NOVEL_FORGE_VERSION__) : '',
		updateInfo: null, updateChecking: false, updateError: '',
		// 批量起草（D2）：表单值 + 忙标记 + 结果
		batchFrom: 1, batchCount: 3, batchConcurrency: 1, batchForce: false,
		batchBusy: false, batchResult: null,
		// 小说基本要素（基本信息标签：档案/大纲/角色卡/设定/账本时间线）
		elements: null, elementsLoading: false,
		// 详情页六个标签（2026-11-23 重排，资料置首）：
		// 'assets'（资料：档案/大纲/角色卡/设定/时间线，默认首屏）
		// | 'write'（写作）| 'check'（体检：驾驶舱/全书体检/三章诊断）
		// | 'proposals'（提案）| 'batch'（批量）| 'chapters'（章节）。
		// 原设计只有 'info'|'chapters'，9 个功能卡片全堆在 info 里，写章编辑
		// 排第 8 位——用户要滚过驾驶舱/体检/诊断才够得到正文。
		detailTab: 'assets',
		chapterList: [], chapterListLoading: false,
		playback: { status: 'idle', currentNo: null },
		// 阅读器（0.13.1）：点目录行的 📖 展开正文。{ no, title, text, loading } | null
		// 与播放互相独立——可以一边听一边看。
		reader: null,
		// 提案队列（0.7.0）：模型提的修订稿，pending 时等用户点「应用」才生成新版本。
		// 工具面没有 apply（见 lib/proposals.js）——「批准钥匙」在面板这一侧。
		proposals: [], proposalsLoading: false,
		extractionProposals: [], extractionEdits: {}, extractionSelected: {}, extractionBusy: null,
		proposalsError: null, // 提案队列加载失败——必须可见，不得伪装成「没有待批」
		sessionScope: 'session', // 书单范围：'session'=只看本会话名下的书（默认）；'all'=全部书（多会话工作流必需）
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
		proposalLedger: {}, proposalLedgerOpen: {}, proposalLedgerResult: {},
		// 应用提案时服务端跑出的内容门禁提示：{ok, blocking[], warnings[]} | null。
		// 应用是用户主权（不拦），但「这版改出了死人复活/隐藏人物泄底」必须当场看见，
		// 不能等下一次写章才在别的章节冒出来。
		gateNotice: null,
		// 世界书
		loreEntries: [], loreForm: emptyLoreForm(), loreBusy: false,
		// loreDeleteId：待确认删除的世界书条目 id（字符串，与 dataset.id 同形）| null
		loreDeleteId: null,
		// 导出 / 删除
		// 导出格式与 novel_export 工具同口径（md/txt/docx/epub）；split 按全书大纲的卷区间一卷一文件。
		// 默认 txt = 1.15.x 的既有行为（面板以前只会出 txt）。
		exporting: false, exportFormat: 'txt', exportSplit: false, deleteState: null,
		// 账本变更（可选，随「保存」一并提交）：三段多行文本，格式与写章链 / REST 入参**完全同形**
		// （「实体|键|值[|备注][|状态]」/「实体|键|正文原句」/「谁|知道|信息」）。
		// 留空 = 不提交 → 服务端沿用后台抽取（ledgerExtract），与以前行为一致。
		// ledgerOpen 只控制输入区展开；ledgerResult 是上次保存的回执 {facts, cognition, provided}。
		ledgerFacts: '', ledgerEvidence: '', ledgerCognition: '', ledgerOpen: false, ledgerResult: null,
		// 撤销栈与基线（保存判定依据）
		undoStack: [], baseline: '', draftModified: false,
		// 未保存离开确认：null | {kind:'back'} | {kind:'chapter', no:number}
		discardPending: null,
		// 面板保存被门禁拦下时的原文（409 GATE_REJECTED）。非空 = 编辑区显示
		// 「仍要保存（跳过内容门禁·记审计）」二次确认——门禁不许静默绕过，也不许
		// 只报一句「保存失败」把人堵死。换章/换书/保存成功后复位。
		saveBlocked: '',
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
		hostSavedAt: 0,       // 最近一次保存成功时间戳：视图显示「已保存，正在重载…」
		// 硬重启命令复制反馈：true 时复制按钮上方弹「复制成功」，约 1.5s 后自动复位
		restartCopied: false,
		// 维护操作（破坏性/还原类动作的**作者通道**，GET /projects/:id/maintenance）：
		// 这族动作在模型面被人工闸锁住（lib/project-gates.js 的 assertDestructiveAllowed），
		// 这里是作者能点的唯一入口——闸门若没有配套出口，这族动作等于作废。
		//   maintenance = {backups[], trash[], promiseRevisions[], rollbackPoint, archivedChapters[]}
		//   maintPending = 待确认的破坏性动作 {kind, label, payload} | null（两段确认的第一击）
		//   maintBusy = 动作在途；maintTo / maintPromiseV = 两个输入框的值
		maintenance: null, maintenanceLoading: false, maintenanceError: '',
		maintPending: null, maintBusy: false, maintTo: '', maintPromiseV: '',
	};
}
