// lib/outline-log.js — 细纲留痕台账（纯函数，零 io、零模型调用）。
//
// 背景：细纲拿合法身份的最后关口是 approve（lib/outline-approve.js 单一实现），
// 但作者**手工改细纲文件、不经工具**这一段此前没有任何痕迹——门禁只认批准指纹
// （novel.approvals.outlinePrints，sha1），指纹变了只知道「改过」，不知道**改了哪几行、
// 什么时候改的**。全书大纲有 outline-revisions.json 全文快照，逐章细纲没有。
//
// 本模块补上这条痕：append-only 台账（机器状态 JSON，与 canon-locks 同形态，放 账本/）——
//   · save 行：save_chapter 覆盖写**且文本相对上次留痕有变化**时落行（无变化=无事件，不落）。
//     行内带全文基线 text（下次 diff 的对向）——顺带让逐章细纲有了可查的旧全文。
//   · approve 行：批准是事实事件，必落（经 outline-approve.js，工具/REST/MCP 三通道同记）。
//     存 drift 核对结论：本次批准文本 vs 该章最近一条留痕基线是否逐行一致——
//     **不一致（drift=true）+ 具体 added/removed 行，就是「save 之后被手改过」的机器留痕**。
//
// 纪律（与 canon-locks / 写法规则台账同档）：
//   - 纯函数，now/at 由调用方传（AGENTS.md 不变量 2）；
//   - diff 是行级 LCS（trim 后比较，空行/尾空白不算差异），变化行截断限量——台账是
//     留痕不是全文档库：全量改动看行数与截断标记，旧全文找同章最近 save 行的 text；
//   - 坏行过滤不炸整份台账（读取面容错，同 canonLocksOf 口径）。

const DEFAULT_LINE_LIMIT = 12;
const DEFAULT_CLIP = 60;

/** 行归一：trim（尾空白/空行不进 diff 视野——手改一个行尾空格不算「改了内容」）。 */
function normLines(text) {
    return String(text ?? '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l !== '');
}

const clipLine = (s, clip) => (s.length > clip ? `${s.slice(0, clip - 1)}…` : s);

/**
 * 行级 diff（LCS）：oldText → newText。
 * @returns {{
 *   oldLines: number, newLines: number,
 *   added: string[]（新文有、旧文无的行，按新文序，已截断限量）,
 *   removed: string[]（旧文有、新文无的行，按旧文序，已截断限量）,
 *   addedTotal: number, removedTotal: number, // 截断前的全量行数（台账显示「共 N 行」）
 *   changed: boolean,
 * }}
 */
export function outlineTextDiff(oldText, newText, { lineLimit = DEFAULT_LINE_LIMIT, clip = DEFAULT_CLIP } = {}) {
    const oldLines = normLines(oldText);
    const newLines = normLines(newText);
    const n = oldLines.length;
    const m = newLines.length;
    // LCS DP（细纲量级 <500 行，n×m ≤ 25 万单元，同步可接受）
    const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            dp[i][j] = oldLines[i] === newLines[j]
                ? dp[i + 1][j + 1] + 1
                : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
    }
    // 回溯：不在 LCS 上的旧行 = removed，不在 LCS 上的新行 = added
    const removed = [];
    const added = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (oldLines[i] === newLines[j]) { i += 1; j += 1; }
        else if (dp[i + 1][j] >= dp[i][j + 1]) { removed.push(oldLines[i]); i += 1; }
        else { added.push(newLines[j]); j += 1; }
    }
    while (i < n) { removed.push(oldLines[i]); i += 1; }
    while (j < m) { added.push(newLines[j]); j += 1; }
    return {
        oldLines: n,
        newLines: m,
        added: added.slice(0, lineLimit).map((l) => clipLine(l, clip)),
        removed: removed.slice(0, lineLimit).map((l) => clipLine(l, clip)),
        addedTotal: added.length,
        removedTotal: removed.length,
        changed: removed.length > 0 || added.length > 0,
    };
}

/** 台账读面（容错）：坏行（非对象/缺 chapter）过滤掉，返回 { rows, corrupted }。 */
export function outlineLogRows(raw) {
    const list = Array.isArray(raw) ? raw : [];
    const rows = list.filter((r) => r !== null && typeof r === 'object' && Number.isInteger(r.chapter));
    return { rows, corrupted: list.length - rows.length };
}

/**
 * 台账追加。
 * @param {Array|null} existing 现有台账（readJson 原样，不存在为 null）
 * @param {object} entry {
 *   chapter, at（ISO，调用方传）, via（'tool'|'panel'|'mcp'）,
 *   kind（'save'|'approve'）,
 *   text（本次全文：save 必填——存入行作基线；approve 可省——只算 drift 不存基线）,
 *   prevText?（可选：覆盖写前读到的旧文件内容，优先于台账基线当 diff 对向）,
 * }
 * @returns {{ log: Array, recorded: boolean, diff: object|null, base: string }}
 *   base：diff 对向来源（'prev' 覆盖前文件 / 'log' 台账基线 / 'empty' 无基线）
 *   recorded=false：save 且与基线逐行一致（无事件）→ 原台账返回（approve 恒 recorded=true）
 */
export function appendOutlineLog(existing, entry) {
    const { rows } = outlineLogRows(existing);
    const text = typeof entry.text === 'string' ? entry.text : '';
    // diff 对向：① 调用方给的覆盖前旧文（save 路径）；② 台账同章最近一条**带 text 基线**的行；
    // ③ 都没有 = 首次留痕（空基线，diff 全量 added 或全空）。
    // 台账基线恒先查（lastTextWithBase）——「无事件」判定只认它（见下）。
    let lastTextWithBase = '';
    for (let k = rows.length - 1; k >= 0; k--) {
        const r = rows[k];
        if (r.chapter === entry.chapter && typeof r.text === 'string' && r.text !== '') {
            lastTextWithBase = r.text;
            break;
        }
    }
    let baseText = null;
    let base = 'empty';
    if (typeof entry.prevText === 'string') {
        baseText = entry.prevText;
        base = 'prev';
    } else if (lastTextWithBase !== '') {
        // 只认**带全文的基线行**（save 行）。同章只有 approve 历史时不构成基线——
        // approve 行不存 text（见下），拿空串当对向会把「没得比」算成「全量手改」，
        // 第二次 approve 就恒报 drift（真 bug，2026-12-21 修）。
        baseText = lastTextWithBase;
        base = 'log';
    }
    if (baseText === null) baseText = '';
    const diff = outlineTextDiff(baseText, text);
    // 「无事件」判定**只比台账基线**，不比对向 prevText——save 的 diff 清单本来就是给
    // 「覆盖前文件 vs 新文本」的（手改恰好体现在这里，必须留住）；若 prevText 被手改过，
    // diff.changed=true 是**真事件**（落行 + 清单），把它当无事件吞掉就把手改段弄丢了。
    const changedVsLedger = (base === 'prev')
        ? outlineTextDiff(lastTextWithBase, text).changed
        : diff.changed;
    // save：相对台账基线无变化 = 无事件，不落行（重存原样细纲不算一次修订）。
    if (entry.kind === 'save' && !changedVsLedger) {
        return { log: rows, recorded: false, diff: null, base };
    }
    const row = {
        chapter: entry.chapter,
        at: entry.at,
        via: entry.via,
        kind: entry.kind,
        chars: text.length,
        // drift 只对 approve 行有意义（save 行是基线更新动作本身，恒不报漂移）：
        // 基线存在 → drift=批准文本相对基线是否逐行不一致（「save 后被手改过」的机器留痕）；
        // 无基线（存量书首次 approve / 该章从未留痕 / 该章只有 approve 历史没 save 过）
        // → noBaseline=true，**不报 drift**——
        // 「没得比」不是「被改过」，报了就是假阳性。
        ...(entry.kind === 'approve'
            ? (base === 'empty' ? { noBaseline: true } : { drift: diff.changed })
            : {}),
        // diff 清单只在**有真对向**（prev / log 基线）时才有意义：无基线行对空串 diff
        // 出来的「全量新增」是噪声（没得比就是没得比），不进台账。
        ...(base !== 'empty' && diff.changed ? {
            addedLines: diff.added,
            removedLines: diff.removed,
            ...(diff.addedTotal > diff.added.length || diff.removedTotal > diff.removed.length
                ? { truncated: true } : {}),
            addedTotal: diff.addedTotal,
            removedTotal: diff.removedTotal,
        } : {}),
        // save 行存全文基线（下次 diff 的对向）；approve 行不存——基线由 save 行维护，
        // 批准事实本身不需要再抄一份全文（磁盘与台账膨胀都省掉）。
        ...(entry.kind === 'save' ? { text } : {}),
    };
    return { log: [...rows, row], recorded: true, diff, base };
}
