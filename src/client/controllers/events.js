// src/client/controllers/events.js — 动作分发（handleAction）+ 原生事件代理。
// 从 panel.js 的 createForgeController 拆出：视图发 `data-action`，这里统一路由到各域动作。
// 跨域动作经 ctx 晚绑定调用（装配完成后回填），因此拆分不引入模块循环 import。
import { apiFetch, fetchPanelConfig, invalidatePanelConfig } from '../api.js';
import { sameEntryId } from '../../../lib/store.js';
import { emptyLoreForm } from '../state.js';
import { RESTART_COMMAND } from '../restart-command.js';

export function createEventsController(ctx) {
	const { state, notify, syncSession, player } = ctx;

	/** 需要模型参与的动作：面板只给引导，真动作在会话里。 */
	const needsModel = (msg) => { state.error = msg; notify(); };

	/** 有未保存改动时，把「离开意图」挂起，由视图里的 丢弃改动/取消 二选一。 */
	const intentLeave = (pending) => {
		if (state.draftModified) { state.discardPending = pending; notify(); return false; }
		return true;
	};

	/**
	 * 宿主旋钮保存：草稿里只放**被改过**的键（输入时与主值比对得出）。POST 到服务写回
	 * profile patch，HMR 自动重载。成功后清草稿 + 重拉 /panel-config，让回显跟上新值；
	 * 失败保留草稿，错误显示在设置页。process 不重启，所以不需要用户重新登录。
	 */
	const saveHostConfig = async () => {
		const values = state.hostDraft;
		if (!values || Object.keys(values).length === 0) { state.notice = '没有要保存的改动'; notify(); return; }
		state.hostSaving = true; state.error = ''; state.notice = ''; notify();
		try {
			await apiFetch('/host-config', { method: 'POST', body: JSON.stringify({ values }) });
			state.hostDraft = null;
			state.hostSavedAt = Date.now();
			state.notice = '已写回配置，dsh 正在自动重载（约 2 秒）。';
			// 回显刷新：清掉 api.js 的单飞缓存，重拉一份新读数。HMR 重载有 ~2s 写稳定窗口，
			// 稍等再拉，否则可能读到旧 config；失败不覆盖刚才的成功提示。
			setTimeout(() => {
				invalidatePanelConfig(); // 不清缓存的话拿到的还是写回前的旧值
				void fetchPanelConfig().then((cfg) => { state.panelConfig = cfg ?? null; notify(); }).catch(() => {});
			}, 2500);
		} catch (error) {
			state.error = `保存宿主设置失败：${error.message}`;
		} finally {
			state.hostSaving = false; notify();
		}
	};

	/** 硬重启命令兜底：按钮复制命令，不自动执行（面板跑在 dsh 里，自杀式重启不可控）。
	 *  成功不写 state.notice（那是绿色反馈条的位），改亮按钮上方的「复制成功」气泡。 */
	let restartCopiedTimer = null;
	const copyRestartCommand = async () => {
		const cmd = RESTART_COMMAND;
		try {
			await navigator.clipboard.writeText(cmd);
			state.restartCopied = true;
			state.error = '';
			notify();
			if (restartCopiedTimer) clearTimeout(restartCopiedTimer);
			restartCopiedTimer = setTimeout(() => {
				state.restartCopied = false; notify();
			}, 1500);
		} catch {
			state.error = `复制失败，请手动执行：${cmd}`;
			notify();
		}
	};

	const handleAction = async (action, target) => {
		syncSession();   // 所有带会话戳的动作（润色/校对/写章/认领/创建）先对齐真会话 id
		state.error = ''; state.notice = '';
		switch (action) {
			case 'reload-proposals': state.proposalsError = null; await ctx.loadProposals(state.selected); break;
			case 'refresh-dashboard': await ctx.loadDashboard(state.selected); break;
			case 'settle-debt': {
				// 已核对，结清（作者主权动作）：hard 债只能在这里/REST 结清，模型工具面 settle
				// 遇 hard 拒（lib/debt-settle.js）。控制器拿不到参数要报错，不许静默。
				const chapter = Number(target.dataset.id);
				if (!Number.isInteger(chapter) || chapter < 1) {
					state.error = '结清按钮缺章号（data-id 没送达）——面板契约 bug，请附 console 的 [novel-forge] 日志反馈';
					notify(); break;
				}
				if (!state.selected) break;
				state.settling = { ...(state.settling ?? {}), [chapter]: true }; notify();
				try {
					const value = await apiFetch(`/projects/${encodeURIComponent(state.selected)}/quality/settle`, {
						method: 'POST', body: JSON.stringify({ chapter }),
					});
					state.notice = value?.count > 0
						? `第 ${chapter} 章的 ${value.count} 笔债已结清。`
						: `第 ${chapter} 章没有未结的债（可能已被并发结清）。`;
					await ctx.loadDashboard(state.selected);
				} catch (error) {
					state.error = `结清失败：${error.message}`;
				} finally {
					state.settling = { ...(state.settling ?? {}), [chapter]: false }; notify();
				}
				break;
			}
			case 'refresh-projects': await ctx.refreshProjects(); break;
			case 'toggle-scope':
				if (!state.sessionId) break; // 无会话标识时本来就是全量，无可切换
				state.sessionScope = state.sessionScope === 'all' ? 'session' : 'all';
				await ctx.refreshProjects();
				break;
			case 'create': await ctx.createProject(); break;
			case 'open': await ctx.openProject(target.dataset.id); break;
			case 'rename-open': {
				const id = target.dataset.id;
				const p = state.projects.find((x) => x.name === id) || state.unclaimed.find((x) => x.name === id);
				state.rename = { id, value: p?.title || p?.name || '' };
				state.listDeleteId = null; notify(); break;
			}
			case 'rename-confirm': await ctx.renameProject(); break;
			case 'rename-cancel': state.rename = null; notify(); break;
			// 克隆为模板：与改名同款内联表单（clone = {id, value}）。互斥——开一个关另一个
			case 'clone-open': {
				const id = target.dataset.id;
				if (!id) { state.error = '拿不到要克隆的书（按钮上应有 data-id）'; notify(); break; }
				state.clone = { id, value: '' };
				state.rename = null; state.listDeleteId = null; notify(); break;
			}
			case 'clone-confirm': await ctx.cloneProject(); break;
			case 'clone-cancel': state.clone = null; notify(); break;
			case 'list-delete':
				if (state.listDeleteId === target.dataset.id) await ctx.deleteListProject(target.dataset.id);
				else { state.listDeleteId = target.dataset.id; state.rename = null; notify(); }
				break;
			case 'list-delete-cancel': state.listDeleteId = null; notify(); break;
			case 'back':
				if (!intentLeave({ kind: 'back' })) break;
				await ctx.goBack(); break;
			case 'claim': await ctx.claimProject(target.dataset.id || null); break;
			// 全局提案横幅「去处理」：跳进第一本有待批的书的提案 tab。
			// 已在详情且就是这本 → 只切 tab；否则先 openProject（它内部已 loadProposals）。
			// 书名走 data-id（Btn 写 data-id，与 play-from 同一纪律）；拿不到 id 要报错不许静默。
			case 'goto-proposals': {
				const id = target.dataset.id;
				if (!id) { state.error = '拿不到目标书（按钮上应有 data-id）'; notify(); break; }
				if (state.view !== 'detail' || state.selected !== id) {
					await ctx.openProject(id);
					if (state.selected !== id) return; // 期间已切走：本次跳转作废
				}
				state.detailTab = 'proposals';
				await ctx.loadProposals(id);
				notify(); break;
			}
			// 详情页六个标签：资料 / 写作 / 体检 / 提案 / 批量 / 章节
			case 'detail-tab': {
				const wanted = target.dataset.tab;
				const tab = ['assets', 'write', 'check', 'proposals', 'batch', 'chapters'].includes(wanted)
					? wanted : 'assets';
				if (state.detailTab !== tab) state.detailTab = tab;
				// 切换标签后回到内容顶部：否则从批量起草底部切回资料/写作，
				// 视线仍停在半屏以下，会以为「新标签是空的」。
				target.closest?.('[data-nf-body]')?.scrollTo?.(0, 0);
				if (tab === 'chapters') await ctx.loadChapterList();
				notify(); break;
			}
			case 'play-from': {
				state.detailTab = 'chapters';
				// 章号走 data-id（视图是 `Btn({ id: c.no })`，Btn 把 id 写成 data-id）。
				// ⚠️ 曾经这里读的是 `dataset.no` —— 而全项目**没有任何地方写过 data-no**，
				// 于是 Number(undefined) = NaN 一路传进播放器：synth.cancel → status=playing
				// → loadChapter(NaN) 取不到正文 → nextChapterAfter(NaN) 也找不到下一章 → finish 回 idle。
				// 前后两次 emit 把状态**还原成原样**，界面于是"点了毫无反应"——
				// 整列「▶」和顶部「从第 N 章开始听」全是死的（0.13.0 真实故障）。
				const no = Number(target.dataset.id);
				if (!Number.isFinite(no) || no <= 0) {
					state.error = `拿不到要播的章号（播放钮上应有 data-id，实际是 "${target.dataset.id ?? ''}"）`;
					notify();
					break;
				}
				try { await player.playFrom(no); }
				catch (error) { state.error = String(error?.message ?? error); notify(); }
				break;
			}
			case 'read-chapter': {
				// 阅读器：取单章正文展开在目录上方。与播放互相独立（可以边听边看）。
				// 章号同样只认 data-id —— 理由见 play-from 里的注释（字段名对不上＝点了没反应）。
				state.detailTab = 'chapters';
				const no = Number(target.dataset.id);
				if (!Number.isFinite(no) || no <= 0) {
					state.error = `拿不到要读的章号（阅读钮上应有 data-id，实际是 "${target.dataset.id ?? ''}"）`;
					notify();
					break;
				}
				const meta = state.chapterList.find((c) => c.no === no);
				state.reader = { no, title: meta?.title ?? `第 ${no} 章`, text: '', loading: true };
				notify();
				try {
					const text = await apiFetch(`/projects/${encodeURIComponent(state.selected)}/chapters/${no}`);
					// 请求期间用户可能已点了另一章的 📖 —— 只更新仍是同一章的 reader
					if (state.reader?.no === no) {
						state.reader = { no, title: meta?.title ?? `第 ${no} 章`, text: String(text ?? ''), loading: false };
					}
				} catch (error) {
					if (state.reader?.no === no) state.reader = null;
					state.error = `读不出第 ${no} 章正文：${String(error?.message ?? error)}`;
				}
				notify();
				break;
			}
				case 'review-open-chapter': {
					// 平台审稿抽样不是终审，只是把“去哪改”落到动作面：打开命中章。
					// 未保存草稿沿用统一确认，绝不直接覆盖编辑现场。
					const no = Number(target.dataset.id);
					if (!Number.isFinite(no) || no <= 0) {
						state.error = `拿不到要打开的章号（审稿条目上应有 data-id，实际是 "${target.dataset.id ?? ''}"）`;
						notify();
						break;
					}
					state.detailTab = 'write';
					if (no === state.chapterNo) break;
					if (!intentLeave({ kind: 'chapter', no })) break;
					await ctx.loadChapter(no);
					break;
				}
			case 'close-reader': state.reader = null; notify(); break;
			case 'playback-pause': player.pause(); notify(); break;
			case 'playback-resume': player.resume(); notify(); break;
			case 'playback-stop': player.stop(); notify(); break;
			case 'goto-lorebook':
				state.view = 'lorebook'; state.selected = target.dataset.id || state.selected;
				await ctx.loadLoreEntries(state.selected || 'default'); break;
			case 'back-from-lore':
			case 'back-from-settings': state.view = state.selected ? 'detail' : 'projects'; notify(); break;
			case 'goto-settings': state.view = 'settings'; state.hostDraft = null; state.restartCopied = false; notify(); break;
			case 'save-host-config': await saveHostConfig(); break;
			case 'reset-host-config': state.hostDraft = null; notify(); break;
			case 'copy-restart-cmd': await copyRestartCommand(); break;
			case 'write': await ctx.writeSingleChapter(); break;
			case 'polish': await ctx.runRevision('polish'); break;
			case 'review-options': await ctx.loadReviewIssues(); break;
			case 'review-select-all': ctx.setReviewSelection(true); break;
			case 'review-select-none': ctx.setReviewSelection(false); break;
			case 'annotation-status':
				if (!target.dataset.id || !target.dataset.choice) { state.error = '批注按钮缺少 data-id 或 data-choice'; notify(); break; }
				await ctx.setReviewIssueStatus(target.dataset.id, target.dataset.choice); break;
			case 'proofread': await ctx.runRevision('proofread'); break;
			case 'impact': await ctx.loadImpact(); break;
			case 'continuity': await ctx.loadContinuity(); break;
			case 'draft-batch': await ctx.runBatch(); break;
			case 'draft-batch-resume': await ctx.runBatch({ resume: true }); break;
				case 'recovery-load':
					if (!target.dataset.id) { state.error = '恢复按钮缺少 data-id，未载入任何候选'; notify(); break; }
					await ctx.loadRecoveryCandidate(target.dataset.id); break;
			case 'diagnose': await ctx.loadDiagnosis(); break;
			// 维护操作（破坏性/还原类动作的作者通道）：两段确认——
			// 第一击只上膛（maintPending），第二击才发请求。破坏性动作不许单击即生效。
			case 'maintenance-load': await ctx.loadMaintenance(); break;
			case 'maint-arm': {
				const kind = target.dataset.kind;
				if (!kind) { state.error = '维护按钮缺少 data-kind，未选择任何动作'; notify(); break; }
				const payload = {};
				if (kind === 'restore_backup') payload.backupId = target.dataset.id ?? '';
				if (kind === 'promise_restore') {
					const v = String(state.maintPromiseV ?? '').trim();
					if (!v) { state.error = '请先填写要回退到的承诺书版本号（见「共 N 个历史版本」）'; notify(); break; }
					payload.v = v;
				}
				if (kind === 'rollback') payload.to = state.maintTo;
				state.maintPending = { kind, payload, label: target.dataset.label ?? kind };
				notify();
				break;
			}
			case 'maint-confirm': {
				const pending = state.maintPending;
				if (!pending) { state.error = '没有待确认的维护动作'; notify(); break; }
				await ctx.runMaintenance(pending.kind, pending.payload);
				break;
			}
			case 'maint-cancel': state.maintPending = null; notify(); break;
			case 'load-injection': await ctx.loadInjection(); break;
			case 'check-update': await ctx.checkUpdate(); break;
			case 'import-demo': case 'import-file': needsModel('请在会话中调用 novel_import 导入'); break;
			case 'save': state.saveBlocked = ''; await ctx.saveChapter(); break;
			// 本书每章字数区间（用户 2026-10-20）：保存读编辑框当前值；
			// 「跟随平台/插件默认」= 清除自定义（送空串），两条都是显式一键。
			case 'save-chars': await ctx.saveBookChars(state.charsValue); break;
			case 'clear-chars': state.charsValue = ''; await ctx.saveBookChars(''); break;
			// 门禁拦下后的二次确认：只有这一条路径带 force（内容门禁类判定可放行，
			// 字数/账本/熔断服务端仍硬拦）——不做默认放行，也不许静默跳过。
			case 'save-force': await ctx.saveChapter({ force: true }); break;
			// 闸门收紧 B 的人通道：人工批准本章细纲（打 REST /approve，via:'panel'）。
			// requireHumanApprove 开着时模型面不放行，这里是唯一批准入口。
			case 'approve-outline': await ctx.approveOutline(); break;
			case 'approve-strategy': await ctx.approveStrategy(); break;
			case 'backfill-strategy': await ctx.backfillStrategy(); break;
			// M14 修复：刷新会重拉当前章、覆盖编辑器——有未保存改动时走同一套
			// 「确认丢弃」流程（与切章一致），不再静默把草稿冲掉
			case 'refresh':
				if (state.selected && state.chapterNo) {
					if (state.draftModified) { state.discardPending = { kind: 'chapter', no: state.chapterNo }; notify(); }
					else await ctx.loadChapter(state.chapterNo);
				}
				break;
			// 提案：应用 / 丢弃都是**用户主权动作**（工具面刻意不提供，见 lib/proposals.js）
			case 'proposal-view': await ctx.toggleProposalDetail(target.dataset.id); break;
			case 'proposal-apply': await ctx.applyProposalAction(target.dataset.id); break;
			case 'extraction-apply':
				if (!target.dataset.id) { state.error = '档案提案应用按钮缺少 data-id'; notify(); break; }
				await ctx.applyExtraction(target.dataset.id); break;
			case 'proposal-discard': await ctx.discardProposalAction(target.dataset.id); break;
			case 'proposal-merge-open': await ctx.prepareProposalMerge(target.dataset.id); break;
			case 'proposal-merge-choice': ctx.chooseMergeParagraph(target.dataset.id, target.dataset.row, target.dataset.choice); break;
			case 'proposal-merge-cancel': state.proposalMerge = null; notify(); break;
			case 'proposal-merge-apply': await ctx.applyMergedProposal(target.dataset.id); break;
			case 'export': await ctx.exportProject(); break;
			case 'delete':
				if (state.deleteState === 'busy') break; // L17：删除进行中，重复点无效
				if (state.deleteState === 'confirm') await ctx.deleteProject();
				else { state.deleteState = 'confirm'; notify(); }
				break;
			case 'delete-cancel': state.deleteState = null; notify(); break;
			// 未保存改动：确认丢弃后才真正离开 / 换章；取消则留在原地
			case 'discard-confirm': {
				const pending = state.discardPending;
				state.discardPending = null; state.draftModified = false;
				if (pending?.kind === 'back') await ctx.goBack();
				else if (pending?.kind === 'chapter') await ctx.loadChapter(pending.no);
				else notify();
				break;
			}
			case 'discard-cancel': state.discardPending = null; notify(); break;
		case 'copy-handoff': {
			// 会话疲劳横幅的交接摘要：复制到剪贴板，用户去 shell 新建会话粘贴即可续写。
			// 剪贴板要安全上下文（localhost 满足）；不可用时给可行动提示，不静默。
			// ⚠ navigator 必须先过 typeof：headless（vm 测试环境）里它是未声明标识符，
			// 可选链只防 null/undefined，不防未声明——直接 navigator?.clipboard 会 ReferenceError。
			const handoff = state.detail?.session?.handoff;
			if (!handoff) break;
			const clipboard = typeof navigator !== 'undefined' ? navigator?.clipboard : undefined;
			if (typeof clipboard?.writeText !== 'function') {
				state.error = '剪贴板不可用（非安全上下文）——请在详情里手动选中交接摘要复制';
				notify();
				break;
			}
			clipboard.writeText(handoff)
				.then(() => { state.copiedHandoff = true; notify(); })
				.catch((error) => { state.error = `复制失败：${error?.message ?? error}`; notify(); });
			break;
		}
			case 'session-create':
				// 创建新会话并交接（服务端 sessions.create；非破坏性，单击即发）
				await ctx.createSession();
				break;
			case 'session-rotate': {
				// 两段确认：归档的是「正在看面板的这个会话」，第一击 arm 防手滑，第二击才发。
				if (!state.rotatePending) { state.rotatePending = true; notify(); break; }
				state.rotatePending = false;
				await ctx.rotateSession();
				break;
			}
			case 'lore-new': state.loreForm = { ...emptyLoreForm(), mode: 'new' }; state.loreDeleteId = null; notify(); break;
			case 'lore-edit': {
				// id 字符串比较（理由同 toggleLoreEntry）：Number('W1')=NaN 会让「编辑」
				// 对工具生成的条目静默失效（点了没反应）。
				const entry = state.loreEntries.find((x) => sameEntryId(x.id, target.dataset.id));
				if (entry) {
					state.loreForm = {
						mode: 'edit', id: String(entry.id), name: entry.name, content: entry.content,
						keywords: (entry.keywords || []).join(','), alwaysActive: entry.always_active,
						enabled: entry.enabled, priority: String(entry.priority), bookId: entry.book_id || '',
					};
					state.loreDeleteId = null;
					notify();
				} else if (target.dataset.id !== undefined) {
					// 拿不到条目不许静默：报出来，别让「点了没反应」再发生
					state.error = `找不到要编辑的世界书条目（id "${target.dataset.id}"）`;
					notify();
				}
				break;
			}
			case 'lore-save': await ctx.saveLoreEntry(); break;
			case 'lore-cancel': state.loreForm = emptyLoreForm(); notify(); break;
			case 'lore-toggle': await ctx.toggleLoreEntry(target.dataset.id); break;
			// 删除两步确认（与列表页删书同款）：第一次点只点亮确认行，再点才真删——
			// 世界书条目删了就没了（关键词、优先级、内容全在一条里），误触不可逆。
			case 'lore-delete':
				if (sameEntryId(state.loreDeleteId, target.dataset.id)) {
					state.loreDeleteId = null;
					await ctx.deleteLoreEntry(target.dataset.id);
				} else { state.loreDeleteId = target.dataset.id; notify(); }
				break;
			case 'lore-delete-cancel': state.loreDeleteId = null; notify(); break;
			default:
				// 视图发了控制器不认的动作名 = 「按钮点了没反应」（字段名对不上不报错，须显式拒收）。
				// 本项目不许可静默失败：报错可见 + 控制台留痕，client.test.mjs 的「动作契约对账」
				// 用例据此把「视图发出但控制器没有对应 case」判成红灯。
				state.error = `未处理的动作：${action}（界面按钮与控制器动作名不符，请报告）`;
				console.warn('[novel-forge] unknown action:', action);
				notify();
				break;
		}
	};

	// ── 原生事件代理（React 合成事件在宿主环境失效，故走容器级监听） ──
	const onClick = (e) => {
		const actionEl = e.target?.closest?.('[data-action]');
		if (actionEl) { e.preventDefault(); e.stopPropagation(); void handleAction(actionEl.dataset.action, actionEl); }
	};
	/**
	 * 宿主旋钮输入：data-field="host-<key>"。只记录被改过的键到 hostDraft；
	 * 与当前回显值相同就从草稿里删掉（脏标记精确，不误报"有改动"）。
	 * input 与 change 两条代理都调它——浏览器对 checkbox 的事件派发不一致。
	 */
	const onHostField = (e) => {
		const field = e.target?.dataset?.field;
		if (!field?.startsWith('host-') || field === 'host-save') return false;
		const key = field.slice(5);
		const knob = (state.panelConfig?.hostKnobs ?? []).find((k) => k.key === key);
		if (!knob) return true;
		let value;
		if (knob.type === 'bool') value = e.target.checked === true;
		else if (knob.type === 'int') {
			const n = Number(e.target.value);
			if (e.target.value === '' || !Number.isInteger(n)) return true; // 边输边跳过中间态
			value = n;
		} else value = e.target.value;
		const original = knob.current;
		const draft = { ...(state.hostDraft ?? {}) };
		if (value === original) delete draft[key]; else draft[key] = value;
		state.hostDraft = draft; notify();
		return true;
	};

	const onInput = (e) => {
		const field = e.target?.dataset?.field;
		if (onHostField(e)) return;
		// 书名输入是非受控的（defaultValue）：每键只记值不重渲染——
		// 「创建中…」那一下的 notify 由 create 自己负责（每键全列表重渲染白烧）。
		if (field === 'title') { state.title = e.target.value; }
		// 字数区间是自由文本（"2500-3500"）：边输不边报错，提交时才由服务端判（同 batch 表单的纪律）
		else if (field === 'new-chars') { state.newChars = e.target.value; }
		else if (field === 'chars-value') { state.charsValue = e.target.value; }
		// 维护面板的两个输入框（回退目标章号 / 承诺书版本号）：只记值不重渲染——
		// 数字输入框每键 notify 会打断输入焦点（与批次表单同一纪律）。
		else if (field === 'maint-to') state.maintTo = e.target.value;
		else if (field === 'maint-promise-v') state.maintPromiseV = e.target.value;
		else if (field === 'project-filter') { state.filter = e.target.value; notify(); }
		else if (field === 'draft') { state.draft = e.target.value; state.draftModified = e.target.value !== state.baseline; }
		else if (field === 'review-guidance') state.reviewGuidance = e.target.value;
		// 账本输入区（可选）：只记值不重渲染——textareas 是非受控的，每键 notify 会打断输入焦点。
		// 内容随「保存」一起提交（见 controllers/chapters.js 的 saveChapter）。
		else if (field === 'ledger-facts') state.ledgerFacts = e.target.value;
		else if (field === 'ledger-evidence') state.ledgerEvidence = e.target.value;
		else if (field === 'ledger-cognition') state.ledgerCognition = e.target.value;
		// 提案卡的账本输入区：同样只记值不重渲染（textareas 非受控）。
		// 按提案 id 分桶——给第 3 章提案敲的行不能粘到第 5 章；缺 pid 必须报错，不许静默。
		else if (field === 'proposal-ledger-facts' || field === 'proposal-ledger-evidence' || field === 'proposal-ledger-cognition') {
			const pid = e.target?.dataset?.pid;
			if (!pid) { state.error = '提案账本输入缺少 data-pid，本次输入未记录'; notify(); return; }
			const key = {
				'proposal-ledger-facts': 'facts',
				'proposal-ledger-evidence': 'evidence',
				'proposal-ledger-cognition': 'cognition',
			}[field];
			const draft = { ...(state.proposalLedger?.[pid] ?? {}), [key]: e.target.value };
			state.proposalLedger = { ...(state.proposalLedger ?? {}), [pid]: draft };
		}
		// 导出格式是受控 select：必须 notify，否则选完界面还显示旧格式
		else if (field === 'export-format') { state.exportFormat = e.target.value; notify(); }
		else if (field === 'rename-value') { if (state.rename) state.rename.value = e.target.value; }
		else if (field === 'clone-value') { if (state.clone) state.clone.value = e.target.value; }
		else if (field === 'chapterNo') {
			const no = Number(e.target.value);
			// 只收正整数（外部审计 L1）：'1.5' 这类非整数此前会放行，
			// 服务端 400 兜底但编辑器已经先切过去了。注意 '2e3'（=2000）仍是整数、
			// 此处照样放行——穷举写法不值当，不存在的章号由服务端 404 兜底。
			if (Number.isInteger(no) && no >= 1) {
				// 有未保存草稿时换章会丢内容——先确认再切
				if (state.draftModified) { state.discardPending = { kind: 'chapter', no }; notify(); }
				else void ctx.loadChapter(no);
			}
		}
		else if (field === 'lore-name') state.loreForm.name = e.target.value;
		else if (field === 'lore-keywords') state.loreForm.keywords = e.target.value;
		else if (field === 'lore-content') state.loreForm.content = e.target.value;
		else if (field === 'lore-priority') state.loreForm.priority = e.target.value;
		else if (field?.startsWith('extraction-') && field !== 'extraction-selected' && field !== 'extraction-always') {
			const pid = e.target?.dataset?.pid; const id = e.target?.dataset?.id;
			if (!pid || !id) { state.error = '档案候选输入缺少 data-pid 或 data-id'; notify(); return; }
			const key = { 'extraction-name': 'name', 'extraction-content': 'content', 'extraction-aliases': 'aliases', 'extraction-keywords': 'keywords', 'extraction-priority': 'priority' }[field];
			if (key) ctx.updateExtractionEdit(pid, id, key, e.target.value);
		}
		// 批量起草表单：留成受控值，但只在提交时才校验（边输边报错太吵）
		else if (field === 'batch-from') state.batchFrom = e.target.value;
		else if (field === 'injection-chapter') state.injectionChapter = e.target.value;
		else if (field === 'batch-count') state.batchCount = e.target.value;
		else if (field === 'batch-concurrency') state.batchConcurrency = e.target.value;
		else if (field === 'batch-force') state.batchForce = e.target.checked === true;
		else if (field === 'review-issue') {
			const id = e.target?.dataset?.id;
			if (!id) { state.error = '审稿项缺少 data-id，未修改选择'; notify(); return; }
			const selected = new Set(state.reviewSelectedIssueIds);
			if (e.target.checked === true) selected.add(id); else selected.delete(id);
			state.reviewSelectedIssueIds = [...selected]; notify();
		}
		else if (field === 'extraction-selected' || field === 'extraction-always') {
			const pid = e.target?.dataset?.pid; const id = e.target?.dataset?.id;
			if (!pid || !id) { state.error = '档案候选复选框缺少 data-pid 或 data-id'; notify(); return; }
			if (field === 'extraction-selected') ctx.toggleExtractionItem(pid, id, e.target.checked === true);
			else ctx.updateExtractionEdit(pid, id, 'always', e.target.checked === true);
			notify();
		}
	};
	const onChangeEvent = (e) => {
		const field = e.target?.dataset?.field;
		if (onHostField(e)) return;
		if (field === 'lore-always') state.loreForm.alwaysActive = e.target.checked;
		else if (field === 'ledger-open') { state.ledgerOpen = e.target.checked === true; notify(); }
		// 提案卡输入区的折叠开关：按提案 id 分桶，缺 pid 报错（点了没反应比报错更难查）。
		else if (field === 'proposal-ledger-open') {
			const pid = e.target?.dataset?.pid;
			if (!pid) { state.error = '提案账本开关缺少 data-pid，输入区未切换'; notify(); return; }
			state.proposalLedgerOpen = { ...(state.proposalLedgerOpen ?? {}), [pid]: e.target.checked === true };
			notify();
		}
		else if (field === 'export-split') { state.exportSplit = e.target.checked === true; notify(); }
		else if (field === 'batch-concurrency') state.batchConcurrency = e.target.value;
		else if (field === 'batch-force') state.batchForce = e.target.checked === true;
		else if (field === 'review-issue') {
			const id = e.target?.dataset?.id;
			if (!id) { state.error = '审稿项缺少 data-id，未修改选择'; notify(); return; }
			const selected = new Set(state.reviewSelectedIssueIds);
			if (e.target.checked === true) selected.add(id); else selected.delete(id);
			state.reviewSelectedIssueIds = [...selected]; notify();
		}
		else if (field === 'extraction-selected' || field === 'extraction-always') {
			const pid = e.target?.dataset?.pid; const id = e.target?.dataset?.id;
			if (!pid || !id) { state.error = '档案候选复选框缺少 data-pid 或 data-id'; notify(); return; }
			if (field === 'extraction-selected') ctx.toggleExtractionItem(pid, id, e.target.checked === true);
			else ctx.updateExtractionEdit(pid, id, 'always', e.target.checked === true);
			notify();
		}
	};

	let bound = null;
	const attach = (node) => {
		if (!node || bound === node) return;
		detach();
		bound = node;
		node.addEventListener('click', onClick);
		node.addEventListener('input', onInput);
		node.addEventListener('change', onChangeEvent);
	};
	const detach = () => {
		// 卸载清理：复制反馈的 1.5s 复位定时器不许活过面板——卸载后回调写的是
		// 孤儿 state、notify 是孤儿调用。detach 由挂载 effect 的 cleanup 调（panel.js 卸载路径）。
		if (restartCopiedTimer) { clearTimeout(restartCopiedTimer); restartCopiedTimer = null; }
		if (!bound) return;
		try {
			bound.removeEventListener('click', onClick);
			bound.removeEventListener('input', onInput);
			bound.removeEventListener('change', onChangeEvent);
		} catch { /* 节点已被框架拆掉 */ }
		bound = null;
	};

	return { handleAction, attach, detach };
}
