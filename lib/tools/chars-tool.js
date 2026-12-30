// lib/tools/chars-tool.js — novel_chars：字数预检（纯本地计算、零模型调用、不落盘）。
//
// 存在理由（真机实测的最大隐性成本）：模型提交前想确认字数够不够，此前没有工具可问，
// 只能把**整章正文**塞进 bash + python3 heredoc 数字数——一次一章就 1.1 万字符输入，
// 而且因为口径不同（shell 只能去空白、门禁还要先剥 markdown 强调标记），模型老以为
// 「还差一点」→ 整章重生成 4 遍（2355 → 2549 → 2713 → 2743）。正文成本直接翻倍。
//
// 这个工具把那条路换掉：一次调用，口径与写章门禁**同源**（lib/audit.js 的 countChars），
// 顺便报出本书的字数区间与达标与否——模型不必猜，也就不必重写。
//
// 纯读：不写任何文件（只读 novel.json 取本书字数区间），并发安全。

import { defineTool } from './define-tool.js';
import { pathsFor, effectiveCharConfig } from '../store.js';
import { assertBookName, createFsio, sessionCwd } from '../fsio.js';
import { countChars, chapterCharTarget } from '../audit.js';
import { splitParagraphs } from '../paragraphs.js';
import { requireBook, textBlock } from './common.js';

export function defineCharsTool(ctx, config) {
    return defineTool({
        name: 'novel_chars',
        description: '字数预检（纯本地计算，零模型调用、不落盘）：给 book + text（整章正文）→ 直接给「N 字 / 段数 / 本书字数区间 / 达标与否」。**提交前用它自查字数**：别自己数字数，更别把整章塞进 bash、python、wc 去数——那条路最贵（口径还不一致：门禁先剥 markdown 强调标记再去空白）。口径与写章门禁同源（lib/audit.js 的 countChars）。',
        parameters: {
            book: { type: 'string', required: true, description: '书目名（取本书字数区间：自定义 > 投放平台 > 插件默认）。' },
            text: { type: 'string', required: true, description: '要计数的正文（整章原文）。' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    book: { type: 'string', required: true },
                    chars: { type: 'integer', required: true },
                    paragraphs: { type: 'integer', required: true },
                    min: { type: 'integer', required: true },
                    max: { type: 'integer', required: true },
                    target: { type: 'integer', required: true },
                    // below=低于下限（会被退稿）｜ok=达标｜above=超出上限
                    status: { type: 'string', required: true },
                    // 距下限的余量（负数＝还差多少）
                    margin: { type: 'integer', required: true },
                },
            },
        },
        isConcurrencySafe: () => true,
        async execute(args, exec) {
            const book = assertBookName(args.book);
            const io = createFsio(ctx, exec, sessionCwd(exec));
            const p = pathsFor(book);
            // 书不存在不报错：字数预检只是数个字，不该因为书没建好就失败——
            // 但书在的话要按**本书**的字数区间判（自定义 > 平台 > 默认）。
            let novel = null;
            try { ({ novel } = await requireBook(io, book)); } catch { novel = null; }
            const { config: cfg } = effectiveCharConfig(config, novel ?? {});
            const text = String(args.text ?? '');
            const chars = countChars(text);
            const paragraphs = splitParagraphs(text).length;
            const min = cfg.minChapterChars;
            const max = cfg.maxChapterChars;
            const target = chapterCharTarget(cfg);
            const status = chars < min ? 'below' : (chars > max ? 'above' : 'ok');
            return { book, chars, paragraphs, min, max, target, status, margin: chars - min };
        },
        render: (_args, v) => textBlock(
            `字数 ${v.chars} 字（${v.paragraphs} 段）｜本书区间 ${v.min}–${v.max} 字（目标 ${v.target} 字左右）｜`
            + `${v.status === 'below' ? `⚠ 低于下限 ${v.min}，还差 ${-v.margin} 字——会被退稿` : v.status === 'above' ? `⚠ 超出上限 ${v.max} 字（超 ${v.chars - v.max} 字）` : `✓ 在区间内（距下限余 ${v.margin} 字）`}`,
        ),
    });
}
