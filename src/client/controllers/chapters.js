// src/client/controllers/chapters.js — 章正文域：读章 / 存章 / 导出 txt。
// 从 panel.js 的 createForgeController 按域拆出，只依赖共享 ctx（state/notify/seq），
// 不反向依赖其它域。陈旧响应守卫用 ctx.seq.chapter（章级请求序号）。
import { apiFetch } from '../api.js';

export function createChaptersController(ctx) {
	const { state, notify, seq } = ctx;

	const loadChapter = async (no) => {
		if (!state.selected) return;
		const mine = ++seq.chapter;
		state.chapterNo = no; state.discardPending = null; state.saveBlocked = '';
		// 账本输入区随章切换清空：上一章的事实行粘到这一章会写进错误的章号
		// （服务端按「本次提交的章号」落账，粘错就是静默写错账）。
		state.ledgerFacts = ''; state.ledgerEvidence = ''; state.ledgerCognition = ''; state.ledgerResult = null;
		state.ledgerEpoch = (state.ledgerEpoch ?? 0) + 1; // 非受控 textarea 靠 key 重挂载才会清空
		state.reviewVisible = false; state.reviewIssues = []; state.reviewSelectedIssueIds = []; state.reviewChapter = null; state.reviewVersion = null; state.reviewGuidance = '';
		state.impact = null; state.impactChapter = null; state.impactError = ''; state.proposalMerge = null; notify();
		try {
			const text = await apiFetch(`/projects/${encodeURIComponent(state.selected)}/chapters/${no}`);
			if (mine !== seq.chapter) return; // 期间已切章/切书：丢弃陈旧正文
			state.baseline = text ?? ''; state.draft = text ?? ''; state.draftVersion++;
			state.draftModified = false; state.undoStack = [];
		} catch {
			if (mine !== seq.chapter) return; // 陈旧失败的报错也不许覆盖新章
			// 读不到正文不能静默——给一句人话，别让用户以为这一章是空的
			state.baseline = ''; state.draft = ''; state.draftVersion++;
			state.error = `读取第 ${no} 章失败（刷新或检查服务）`;
			console.warn('[novel-forge] 读取章节失败', state.error);
		}
		notify();
	};

	const saveChapter = async ({ force = false } = {}) => {
		if (!state.selected) return;
		// M13 修复：await 期间用户可能已切书/切章/继续打字——保存完成后先核对
		// 「还是这本书的这一章、编辑器正文也还是存出去的那份」，再标记干净
		const bookId = state.selected;
		const no = state.chapterNo;
		const snapshot = state.draft;
		// 账本变更与正文同一次提交（P3 面板侧）：留空则不发这三个字段——服务端据此沿用
		// 后台抽取，行为与旧面板完全一致（旧面板根本不发 body 里的账本段）。
		// 非空时服务端按写章链同一套校验：证据逐字、同章改值冲突拒绝、坏格式 400 BAD_LEDGER。
		const ledger = {
			facts_updates: state.ledgerFacts,
			facts_evidence: state.ledgerEvidence,
			cognition_updates: state.ledgerCognition,
		};
		const ledgerSent = Object.fromEntries(Object.entries(ledger).filter(([, v]) => String(v ?? '').trim() !== ''));
		try {
			const value = await apiFetch(`/projects/${encodeURIComponent(bookId)}/chapters/${no}`, {
				// title 不再送占位值：服务端缺省时沿用索引里的原标题（旧实现每次 POST
				// 都写「第 N 章」，存一次就把真标题抹掉一次）。
				method: 'POST',
				body: JSON.stringify({ text: snapshot, ...(force ? { force: true } : {}), ...ledgerSent }),
			});
			const affectedCount = value?.impact?.affected?.length ?? 0;
			const ledgerView = value?.ledger ?? null;
			if (state.selected === bookId && state.chapterNo === no) {
				state.impact = value?.impact ?? null; state.impactChapter = value?.impact ? no : null;
				state.ledgerResult = ledgerView;
				state.reviewVisible = false; state.reviewIssues = []; state.reviewSelectedIssueIds = []; state.reviewChapter = null; state.reviewVersion = null;
			}
			if (state.selected === bookId && state.chapterNo === no && state.draft === snapshot) {
				state.saveBlocked = '';
				// 回执把「账本动了没」说清楚：没带就明说沿用后台抽取，带了就报落了几行——
				// 面板静默吞掉账本结果，用户会以为「填了没用」，下次就不填了。
				// 服务端对账本给出的告警（证据没对上 / 同章改值冲突 / 抽取排队失败）优先展示：
				// 那是「为什么一行都没落」的唯一解释，只报 +0 等于让用户自己猜。
				const ledgerWarn = (Array.isArray(value?.warnings) ? value.warnings : [])
					.find((w) => typeof w === 'string' && w.startsWith('账本'));
				const ledgerNote = ledgerWarn !== undefined
					? `；${ledgerWarn}`
					: (ledgerView === null
						? ''
						: (ledgerView.provided
							? `；账本 +${ledgerView.facts} 条事实 / +${ledgerView.cognition} 条认知`
							: '；账本未提交（后台抽取，待复核）'));
				state.notice = `已保存：第 ${no} 章${affectedCount > 0 ? `；${affectedCount} 个后章需要复核（不会自动重写）` : ''}${ledgerNote}`;
				state.baseline = snapshot; state.draftModified = false; state.undoStack = [];
				// 提交成功才清空输入区：失败（门禁 409 / 格式 400）时必须留着原文让用户改，
				// 清空等于把刚敲的一屏账本行白丢掉。正文存进去了但**账本一行没落**（证据没对上 /
				// 同章改值冲突）同样保留——那正是用户要照着回执改的那几行。
				const ledgerLanded = ledgerView === null || ledgerView.provided !== true
					|| (ledgerView.facts + ledgerView.cognition) > 0;
				if (ledgerLanded
					&& state.ledgerFacts === ledger.facts_updates
					&& state.ledgerEvidence === ledger.facts_evidence
					&& state.ledgerCognition === ledger.cognition_updates) {
					state.ledgerFacts = ''; state.ledgerEvidence = ''; state.ledgerCognition = '';
					state.ledgerEpoch = (state.ledgerEpoch ?? 0) + 1;
				}
			} else {
				state.notice = `已保存：第 ${no} 章——但编辑器已切走或继续改动，当前改动仍未保存`;
			}
		} catch (error) {
			if (state.selected !== bookId || state.chapterNo !== no) return;   // 陈旧失败的报错也不许覆盖新章
			if (error?.code === 'GATE_REJECTED') {
				// 门禁拦下 ≠ 服务故障：原文摆出来（判定逐条可执行），再给「仍要保存」
				// 二次确认。字数线这类硬判定 force 也顶不开——服务端会再回 409，
				// 文案自会说明还差多少，不靠这里猜。
				state.saveBlocked = String(error?.message ?? error);
				state.error = '';
			} else { state.error = String(error?.message ?? error); }
		}
		notify();
	};

	// 细纲批准（闸门收紧 B 的人通道）：面板点「批准细纲」打 REST /approve（via:'panel'）。
	// 这是「细纲须人批准」的前端入口——模型工具面在 requireHumanApprove 开着时不放行，
	// 人工批准从这里完成。成功/失败都走 state.notice/state.error，不静默。
	const approveOutline = async () => {
		if (!state.selected) return;
		const bookId = state.selected;
		const no = state.chapterNo;
		try {
			await apiFetch(`/projects/${encodeURIComponent(bookId)}/chapters/${no}/approve`, { method: 'POST', body: '{}' });
			if (state.selected === bookId) {
				state.notice = `已批准第 ${no} 章细纲（人工通道）——novel_write_chapter 现在能写了`;
				state.error = '';
			}
		} catch (error) {
			if (state.selected === bookId) state.error = String(error?.message ?? error);
		}
		notify();
	};

	const loadImpact = async () => {
		if (!state.selected || state.impactLoading) return;
		const bookId = state.selected; const no = state.chapterNo;
		state.impactLoading = true; state.impactError = ''; notify();
		try {
			const value = await apiFetch(`/projects/${encodeURIComponent(bookId)}/chapters/${no}/impact`);
			if (state.selected === bookId && state.chapterNo === no) { state.impact = value; state.impactChapter = no; }
		} catch (error) {
			if (state.selected === bookId && state.chapterNo === no) state.impactError = String(error?.message ?? error);
		} finally {
			if (state.selected === bookId && state.chapterNo === no) { state.impactLoading = false; notify(); }
		}
	};

	/**
	 * 下载一个导出文件。文本走 UTF-8 Blob（txt 加 BOM，保持旧行为——Excel/记事本开中文不乱码），
	 * 二进制走 base64 → Uint8Array。
	 *
	 * 为什么不直接让浏览器请求二进制端点：REST 层所有响应统一 {ok,value} 包装（错误码体系靠它），
	 * 混一条二进制流会把这层约定撕开；base64 多 33% 传输，但一本书的 docx 也就几 MB，本地回环无感。
	 */
	const downloadOne = ({ fileName, content, base64, mime }) => {
		if (typeof document === 'undefined') return;   // headless（无 DOM）：只做请求，不做下载
		let blob;
		if (typeof base64 === 'string' && base64 !== '') {
			const bin = typeof atob === 'function' ? atob(base64) : '';
			const bytes = new Uint8Array(bin.length);
			for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
			blob = new Blob([bytes], { type: mime || 'application/octet-stream' });
		} else {
			const text = String(content ?? '');
			const withBom = (mime ?? '').startsWith('text/plain') ? `\uFEFF${text}` : text;
			blob = new Blob([withBom], { type: mime || 'text/plain;charset=utf-8' });
		}
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url; a.download = fileName;
		document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
	};

	const exportProject = async () => {
		if (!state.selected) return;
		const format = state.exportFormat ?? 'txt';
		const splitVolumes = state.exportSplit === true;
		state.exporting = true; notify();
		try {
			const result = await apiFetch(`/projects/${encodeURIComponent(state.selected)}/export`, {
				method: 'POST', body: JSON.stringify({ format, split_volumes: splitVolumes }),
			});
			// 新响应带 files[]（多文件 = 分卷）；老服务端只回 content，回落到单文件，
			// 免得面板与旧后端错版本时「点了没反应」。
			const files = Array.isArray(result?.files) && result.files.length > 0
				? result.files
				: [{ fileName: result?.fileName ?? `导出.${format}`, content: result?.content ?? '', mime: 'text/plain;charset=utf-8' }];
			for (const file of files) downloadOne(file);
			state.notice = files.length > 1
				? `已导出 ${files.length} 个文件（${format.toUpperCase()}，按卷拆分）`
				: `已导出：${files[0].fileName}`;
		} catch (error) { state.error = String(error?.message ?? error); }
		finally { state.exporting = false; notify(); }
	};

	// 战略蓝图批准（人工通道）：面板点「批准战略蓝图」打 REST /strategy/approve。
	// requireHumanProject 开着时模型面 strategy_approve 不放行，这里是唯一批准入口。
	// 成功后刷新详情（strategyView 状态翻 approved），失败走 state.error 不静默。
	const approveStrategy = async () => {
		if (!state.selected) return;
		const bookId = state.selected;
		try {
			const value = await apiFetch(`/projects/${encodeURIComponent(bookId)}/strategy/approve`, { method: 'POST', body: '{}' });
			if (state.selected === bookId) {
				state.notice = '战略蓝图已批准（人工通道）——战略门禁与简报战略位置段生效';
				state.error = '';
				if (state.detail) state.detail = { ...state.detail, strategyView: value };
			}
		} catch (error) {
			if (state.selected === bookId) state.error = String(error?.message ?? error);
		}
		notify();
	};

	// 旧书蓝图骨架生成：面板点「生成蓝图骨架」打 REST /strategy/backfill，
	// 回执的 strategyView 直接刷新卡片（缺口清单在卡片上可见，填空走会话 strategy_save）。
	const backfillStrategy = async () => {
		if (!state.selected) return;
		const bookId = state.selected;
		try {
			const value = await apiFetch(`/projects/${encodeURIComponent(bookId)}/strategy/backfill`, { method: 'POST', body: '{}' });
			if (state.selected === bookId) {
				state.notice = `蓝图骨架已生成（${(value?.sources ?? []).join('、') || '无可抽取结构'}）——待填缺口 ${value?.problems?.length ?? 0} 处，在会话里让模型 strategy_save 填齐后回这里批准`;
				state.error = '';
				if (state.detail) state.detail = { ...state.detail, strategyView: value };
			}
		} catch (error) {
			if (state.selected === bookId) state.error = String(error?.message ?? error);
		}
		notify();
	};

	return { loadChapter, saveChapter, approveOutline, approveStrategy, backfillStrategy, loadImpact, exportProject };
}
