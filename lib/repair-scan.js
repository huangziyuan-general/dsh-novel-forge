// lib/repair-scan.js — 「正文目录里哪些文件是孤儿」的**唯一判据**（纯函数，零 io）。
//
// 从 lib/tools/project-tool.js 的 repair 里提出来（2026-12，P2 版本保留策略）：
//   · 判据要能被单测直接钉住（它在工具里时只能靠宿主 SDK 端到端跑）；
//   · 判据要能被第二处复用（将来导出/归档扫描也要问同一个问题）。
//
// 判据本身（为什么这么定）：
//   ① `rec.files[]` 与 `rec.path` 都算「在用」——path 优先是 chapterRelPath 的读取语义，
//      作者手工把 path 改指到别处时，那个文件仍在被读，不是孤儿；
//   ② `rec.pruned[]` 也算「在用」——索引每章只留最近 DEFAULT_VERSION_KEEP 条，更早的条目
//      被裁出 files 但**文件还在磁盘上**（永不覆盖的承诺）。不并进来，repair 就会把作者
//      自己的版本历史报成「未被索引引用的正文文件」，等于让完整性检查把历史当垃圾。

import { chapterRelPath } from './store.js';

/**
 * @param {object} args
 * @param {object} args.chapters novel.json.chapters（章号 → 记录）
 * @param {string[]} args.onDisk 正文目录里的文件名（io.listNames 的产物）
 * @param {string} args.book 书目名（chapterRelPath 的越书守卫用）
 * @returns {{orphanFiles: string[], prunedOnDisk: number, evictedHistory: number}}
 *   orphanFiles = 真的没有任何索引条目引用的正文文件（升序）；
 *   prunedOnDisk = 磁盘上属于「被保留策略裁剪的历史版本」的文件数（不是孤儿，只报数）；
 *   evictedHistory = 各章 pruned 台账溢出逐出的历史版本累计数（文件名已不可对账，
 *   单章修订超 files+pruned 上限才会产生——repair 文案要单独点名，不能装账还在）。
 */
export function scanChapterFiles({ chapters, onDisk, book }) {
    const referenced = new Set();
    const prunedNames = new Set();
    let evictedHistory = 0;
    for (const rec of Object.values(chapters ?? {})) {
        evictedHistory += Number(rec?.prunedEvicted) || 0;
        for (const f of rec?.files ?? []) {
            const name = (f?.file ?? '').split('/').pop();
            if (name !== undefined && name !== '') referenced.add(name);
        }
        for (const f of rec?.pruned ?? []) {
            const name = (f?.file ?? '').split('/').pop();
            if (name !== undefined && name !== '') {
                prunedNames.add(name);
                referenced.add(name);
            }
        }
        const used = chapterRelPath(rec, book);
        if (used !== null && used !== undefined) {
            const name = used.split('/').pop();
            if (name !== undefined && name !== '') referenced.add(name);
        }
    }
    const mdFiles = (onDisk ?? []).map((n) => String(n)).filter((n) => n.endsWith('.md'));
    return {
        orphanFiles: mdFiles.filter((n) => !referenced.has(n)).sort(),
        // 两边天然不交（files 是最近 K 条、pruned 是被裁出去的更早条目），所以直接数即可。
        prunedOnDisk: mdFiles.filter((n) => prunedNames.has(n)).length,
        evictedHistory,
    };
}
