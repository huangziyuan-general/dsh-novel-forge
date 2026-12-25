// src/client/controllers/lore.js — 世界书面板域：列 / 存 / 删 / 启用停用。
// 从 panel.js 的 createForgeController 按域拆出；只依赖共享 ctx（state/notify）。
import { apiFetch } from '../api.js';
import { sameEntryId } from '../../../lib/store.js';
import { emptyLoreForm } from '../state.js';

export function createLoreController(ctx) {
	const { state, notify } = ctx;

	const loadLoreEntries = async (bookId) => {
		try {
			state.loreEntries = await apiFetch(`/worldbook/${encodeURIComponent(bookId)}`);
			state.loreError = null;
		} catch (error) {
			// 加载失败不许伪装成「空世界书」（不变量 11：失败必须可见——作者盯着空列表
			// 会误以为条目被吞）。清空列表但挂错误横幅，视图据 state.loreError 显示。
			state.loreEntries = [];
			state.loreError = `世界书加载失败：${String(error?.message ?? error)}`;
		}
		notify();
	};

	const saveLoreEntry = async () => {
		const f = state.loreForm;
		if (!f.name.trim()) { state.error = '条目名称不能为空'; notify(); return; }
		state.loreBusy = true; notify();
		try {
			const bookId = state.selected || f.bookId || 'default';
			const body = JSON.stringify({
				name: f.name, content: f.content, keywords: f.keywords,
				always_active: f.alwaysActive, enabled: f.enabled, priority: Number(f.priority),
			});
			// 条目 id 可能是任意字符串（自定义 id 不限 W1/W2 形态）——不 encode 的话
			// 含 / # ? % 的 id 会把 URL 切碎，增删改静默打到错误资源上。
			if (f.mode === 'new') await apiFetch(`/worldbook/${encodeURIComponent(bookId)}`, { method: 'POST', body });
			else if (f.mode === 'edit') await apiFetch(`/worldbook/${encodeURIComponent(bookId)}/${encodeURIComponent(f.id)}`, { method: 'PUT', body });
			state.loreForm = emptyLoreForm();
			await loadLoreEntries(bookId);
		} catch (error) { state.error = String(error?.message ?? error); }
		finally { state.loreBusy = false; notify(); }
	};

	const deleteLoreEntry = async (entryId) => {
		const bookId = state.selected || 'default';
		try { await apiFetch(`/worldbook/${encodeURIComponent(bookId)}/${encodeURIComponent(entryId)}`, { method: 'DELETE' }); await loadLoreEntries(bookId); }
		catch (error) { state.error = String(error?.message ?? error); notify(); }
	};

	const toggleLoreEntry = async (entryId) => {
		const bookId = state.selected || 'default';
		// 条目 id 是字符串（工具默认 W1/W2）——严禁 Number 强转（'W1'→NaN 永不命中，
		// 「启用/停用」对工具生成的条目会静默失效：点了没反应）。一律按字符串比较。
		const entry = state.loreEntries.find((e) => sameEntryId(e.id, entryId));
		if (!entry) { state.error = `找不到要切换的世界书条目（id "${entryId ?? ''}"）`; notify(); return; }
		try {
			await apiFetch(`/worldbook/${encodeURIComponent(bookId)}/${encodeURIComponent(entryId)}`, { method: 'PUT', body: JSON.stringify({ enabled: !entry.enabled }) });
			await loadLoreEntries(bookId);
		} catch (error) { state.error = String(error?.message ?? error); notify(); }
	};

	return { loadLoreEntries, saveLoreEntry, deleteLoreEntry, toggleLoreEntry };
}