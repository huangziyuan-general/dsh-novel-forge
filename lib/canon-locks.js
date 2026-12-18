// lib/canon-locks.js — canon 锁定（纯函数，零 io，零模型调用）。
//
// 「AI 不能静默改 canon」的数据侧（借鉴 webnovel-writer-opencode 的 canon locks /
// NarraLume locked facts，口径为本插件自己的）：作者显式钉死某条设定
// （subject.field = value，带理由 + 确立章号），写章提交链做**确定性**比对——
// 同 (subject, field) 的 facts_updates 新值 ≠ 锁定值 → 拒稿（force 可放行→审计+hard 债）。
//
// 设计纪律（与账本/门禁同构）：
//   - 只比字符串**完全相等**：「斗师」与「斗师巅峰」是否等价由作者决定，不由编辑距离决定；
//   - 锁文件损坏时**写入面 fail-loud**（拒绝提交），读取面降级为空集（简报/门禁可见提示）；
//   - 锁是**作者主权**数据（设定/ 语义域，机器状态 JSON 走 账本/ 与 facts 同构）：
//     解锁必须是显式动作，绝不自动过期、绝不按值漂移悄悄放开。
//   - 一行一把锁，多行给；坏行进 errors 不炸整批（同写法规则台账口径）。

/** 锁条目（最小形状；id 由台账自动生成，锁定语义看 subject+field）。 */
export const CANON_LOCK_STATUSES = ['locked'];

/**
 * 解析多行 canon 锁定文本：行式「subject|field|value|理由|确立章号」（后两段可省，
 * 章号须为正整数；value 不得为空——锁一个空值没有意义）。
 * @returns { locks: string[]（合法行原样）， errors: string[] }
 */
export function parseCanonLockLines(text) {
    const lines = String(text ?? '').split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l !== '' && !l.startsWith('#'));
    const locks = [];
    const errors = [];
    for (const line of lines) {
        const parts = line.split('|').map((s) => s.trim());
        const [subject, field, value, rationale, chapterRaw] = parts;
        // 三段必填：undefined（段数不够）与 ''（段在但空）都要拦
        if (subject === undefined || subject === '' || field === undefined || field === '' || value === undefined || value === '') {
            errors.push(`行不完整（subject|field|value 三段必填）：${line.slice(0, 40)}`);
            continue;
        }
        const chapter = chapterRaw === undefined || chapterRaw === '' ? null : Number(chapterRaw);
        if (chapterRaw !== undefined && chapterRaw !== '' && (!Number.isInteger(chapter) || chapter < 1)) {
            errors.push(`确立章号须为正整数：${line.slice(0, 40)}`);
            continue;
        }
        // 归一成五段（后两段缺省给空）——台账里一把锁一行，形状唯一
        locks.push(`${subject}|${field}|${value}|${rationale ?? ''}|${chapter ?? ''}`);
    }
    return { locks, errors };
}

/**
 * 解析 canon_unlock 的删除行：行式「subject|field」（两段，删该键全部锁，value 不管）。
 * 与 parseCanonLockLines 分开——删除不需要 value，段数不同，不能复用同一校验。
 * @returns { keys: string[]（合法删除键，形如「subject|field」）， errors }
 */
export function parseCanonUnlockLines(text) {
    const lines = String(text ?? '').split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l !== '' && !l.startsWith('#'));
    const keys = [];
    const errors = [];
    for (const line of lines) {
        const parts = line.split('|').map((s) => s.trim());
        const [subject, field] = parts;
        if (subject === undefined || subject === '' || field === undefined || field === '') {
            errors.push(`删除行需「实体|键」两段：${line.slice(0, 40)}`);
            continue;
        }
        keys.push(`${subject}|${field}`);
    }
    return { keys, errors };
}

/**
 * 台账合并（add + remove 共用一条 reconcile，同写法规则台账口径）。
 * @param existing string[]  现有锁行
 * @param addText string     多行「实体|键|值[|理由][|确立章号]」
 * @param removeText string  多行「实体|键」（删该键全部锁，value 不管）
 * @returns { locks, added, removed, errors }
 */
export function reconcileCanonLocks(existing, addText, removeText) {
    const base = Array.isArray(existing) ? existing.filter((s) => typeof s === 'string' && s.trim() !== '') : [];
    const { locks: addLocks, errors: addErrors } = parseCanonLockLines(addText);
    const { keys: removeKeys, errors: removeErrors } = parseCanonUnlockLines(removeText);
    // removeKeys 已是「subject|field」键串；lockKey 对「subject|field|value|…」与「subject|field」都取前两段，统一
    const removeSet = new Set(removeKeys.map((k) => lockKey(k)));
    const kept = base.filter((row) => !removeSet.has(lockKey(row)));
    const removed = base.filter((row) => removeSet.has(lockKey(row)));
    const next = [...kept, ...addLocks.filter((l) => !removeSet.has(lockKey(l)))];
    // 同键重复：后登记的覆盖（一行一把锁语义），避免同 (subject,field) 多值并存自相矛盾
    const byKey = new Map();
    for (const row of next) byKey.set(lockKey(row), row);
    const merged = [...byKey.values()];
    const added = merged.filter((r) => !base.includes(r));
    return {
        locks: merged,
        added,
        removed,
        errors: [...addErrors, ...removeErrors],
    };
}

/** 锁键：subject|field（不含 value——同一设定只能锁一个值）。 */
export function lockKey(row) {
    const [subject, field] = String(row ?? '').split('|').map((s) => s.trim());
    return `${subject}\u0000${field}`;
}

/**
 * 写章提交链的确定性比对：本章 facts_updates 里凡命中锁定键、且新值 ≠ 锁定值的，
 * 全部列出来（调用方据此拒稿或 force 放行）。纯函数，只算不判。
 * @param locks string[] canon 锁行
 * @param updates [{entity, key, value, ...}] 本次提交的事实更新（grounded 后）
 * @returns [{ subject, field, locked, attempted, row }]
 */
export function canonLockConflicts(locks, updates) {
    const table = new Map();
    for (const row of locks ?? []) {
        const [subject, field, value] = String(row ?? '').split('|').map((s) => s.trim());
        if (subject === '' || field === '') continue;
        table.set(lockKey(`${subject}|${field}`), { subject, field, locked: value ?? '', row });
    }
    const out = [];
    for (const u of updates ?? []) {
        const hit = table.get(lockKey(`${u?.entity ?? ''}|${u?.key ?? ''}`));
        if (hit === undefined) continue;
        if (String(u.value) === hit.locked) continue; // 同值=幂等，不算冲突
        out.push({ subject: hit.subject, field: hit.field, locked: hit.locked, attempted: String(u.value), row: hit.row });
    }
    return out;
}

/**
 * 读路径的锁解析（简报注入/门禁展示用）：坏行跳过不抛，返回可用锁 + 异常说明。
 * @param raw io.readJson 的原始结果（null / 坏 JSON / 数组 / 对象壳都兼容）
 * @returns { locks: string[], corrupted: boolean }
 */
export function canonLocksOf(raw) {
    let rows = raw;
    if (rows && !Array.isArray(rows) && Array.isArray(rows.locks)) rows = rows.locks;
    if (rows === null || rows === undefined) return { locks: [], corrupted: false };
    if (!Array.isArray(rows)) return { locks: [], corrupted: true };
    const locks = rows.filter((s) => typeof s === 'string' && s.trim() !== '');
    return { locks, corrupted: false };
}

/**
 * 写路径的锁解析（fail-loud 口径）：结构坏了直接抛——作者的硬约束不能靠猜。
 * @returns string[]
 */
export function canonLocksStrict(raw) {
    const { locks, corrupted } = canonLocksOf(raw);
    if (corrupted) {
        throw new Error('canon-locks.json 结构损坏（不是字符串数组）——锁是作者的硬约束，读坏时写入中止；修复该文件（或临时改名）后重试');
    }
    return locks;
}
