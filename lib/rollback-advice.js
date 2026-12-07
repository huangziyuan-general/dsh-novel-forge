// lib/rollback-advice.js — 熔断定向回退建议（纯函数，零 IO、零 token）。
//
// 问题：熔断只说「改细纲或场景契约」——作者不知道改哪条、改完影响哪几章，于是
// 最容易的「解法」是原样重存刷计数（已在 scene-tools / outline-approve 堵死），
// 或者凭感觉改一句再试，来回几轮还是撞同一堵墙。
//
// 做法：gateFailures[n:last] 里已有拒因码（audit / ledger-* / outline-banned /
// pacing-brake / 内容门禁 code）和 detail（机审问题原文）。本模块把「拒因 →
// 改哪份文档、哪一段、按什么顺序」做成可机判的分类表，再按大纲卷段给出受影响的
// 章节范围（同卷已写章 + 后续章的上下文依赖）。
//
// 纪律：只出建议，不改任何东西、不自动放行；分类按 code 与 detail 文本特征，
// 不保证覆盖所有新拒因——未知码落到通用建议（重读细纲与契约再改），不静默消失。

/** 拒因码 → 改动目标。按 code 前缀匹配（内容门禁 code 是逗号串，逐个试）。 */
const ROUTES = [
    {
        test: (code, detail) => /outline-banned/.test(code),
        target: '细纲禁项段',
        steps: [
            '打开本书细纲，找「本章禁止偏离项」段里被命中的禁词。',
            '确认命中是真踩禁项还是条件型误报（「不得让X说…」这类按人名收的禁词容易误伤）。',
            '真踩了就改细纲场景描述避开它，改完 novel_outline approve 重批。',
        ],
    },
    {
        test: (code, detail) => /ledger-conflict/.test(code),
        target: '账本同章记录',
        steps: [
            '同一章的账本（facts / relations / arcs）出现了两个互相冲突的值。',
            '用 novel_project 查该章账本记录，删掉过期那条或改一致，再重写本章。',
            '冲突未解前改正文没用——每次提交都会在同一处被拦。',
        ],
    },
    {
        test: (code, detail) => /ledger-evidence/.test(code),
        target: '正文关键断言的证据',
        steps: [
            '正文里有断言被标记为需要证据但没给（「据账本记载…」却无对应登记）。',
            '要么在正文前先通过账本工具补证据，要么把这句话改成人物口述/推测，不写成事实。',
        ],
    },
    {
        test: (code, detail) => /pacing-brake/.test(code),
        target: '细纲的信息投放节奏',
        steps: [
            '本章一次翻了太多底牌（节奏反向刹车 blocking 档）。',
            '把揭示类场景拆到后续章，本章只留引子与选择。',
            '改细纲后 approve 重批——正文层面删句子治不了结构性的节奏问题。',
        ],
    },
    {
        test: (code, detail) => /audit/.test(code) && /重复|jaccard/.test(detail),
        target: '细纲里与前文雷同的场景',
        steps: [
            '机审报跨章高度重复——正文层面的换词救不了，根子是细纲场景跟上一章撞了。',
            '找到 detail 里点名的章号，对比两章的「本章必写场景」，把本章场景换成推进而不是复述。',
            '改细纲 → approve → 重写本章；别在原稿上同义词替换。',
        ],
    },
    {
        test: (code, detail) => /audit/.test(code) && /字数|低于下限/.test(detail),
        target: '细纲的场景颗粒度',
        steps: [
            '正文反复卡在字数下限——细纲每条场景太粗，模型写不出足量内容。',
            '把每个场景的拍写到 3–5 条（动作/环境/对话具体要点），并把场景契约的 goal/conflict/outcome 补上。',
            '区间本身定太窄也是原因：确认本书字数区间是否合理（面板「本章字数」）。',
        ],
    },
    {
        // hidden 泄底路由**必须排在泛化 /audit/ 兜底之前**（评审圆桌 2026-12-07）：
        // find 按序首匹配，若未来拒因码带上 audit 字样（如聚合码）而 detail 是泄底文案，
        // 泛化路由会把更具体的 hidden 建议吞掉。今天内容门禁的 code 是 blocking 码逗号串
        // （hidden-character-leaked 等，不含 audit），顺序只是防御，不是在修现有 bug。
        test: (code, detail) => /hidden|conceal|spoiler|泄底|留白/.test(`${code} ${detail}`),
        target: '场景契约的 hidden 名单',
        steps: [
            '内容门禁报隐藏人物泄底——正文出现了揭晓前不该露面的名字或痕迹。',
            '检查本章场景契约的 hidden 是否漏声明了该人物，或 notes/goal 里自己写漏了。',
            '补 hidden 后重新 save；已有正文里删名字只能救本章，下一章还会再犯。',
        ],
    },
    {
        test: (code, detail) => /audit/.test(code),
        target: '细纲与场景契约',
        steps: [
            '机审未过——先读 detail 里点名的具体问题，分清是正文层面还是设定层面。',
            '同一处连续多次被拒就别再改正文了：改细纲的场景描述或补场景契约三要素（目标/冲突/结局），再 approve 重批。',
            '字数类问题优先检查本书区间与细纲场景颗粒度，不要靠注水凑字。',
        ],
    },
];

const FALLBACK = {
    target: '细纲与场景契约',
    steps: [
        '拒因不在已知分类里——先完整重读本次 detail，别凭印象改。',
        '按 detail 指出的位置改细纲或场景契约，改完 novel_outline approve / novel_scene save（须真改动，原样重存不清零）。',
        '改完仍被拒就把 detail 原文贴给作者看，不要盲目重试。',
    ],
};

function classify(code, detail) {
    const c = String(code ?? '');
    const d = String(detail ?? '');
    return ROUTES.find((r) => r.test(c, d)) ?? FALLBACK;
}

/**
 * 生成定向回退建议。
 *
 * @param novel         novel.json（读 gateFailures[n:last] 与 chapters / logline）
 * @param chapter       章号
 * @param bookOutline   全书大纲（可选，用于圈定同卷受影响章节）
 * @param chapterOutline 本章细纲（可选，用于点名对齐行）
 * @returns { chapter, count, code, detail, target, steps, affected, summary }
 */
export function rollbackAdvice({ novel = null, chapter, bookOutline = '', chapterOutline = '' } = {}) {
    const n = Number(chapter);
    const last = novel?.gateFailures?.[`${n}:last`] ?? {};
    const code = String(last.code ?? '');
    const detail = String(last.detail ?? '');
    const count = Number(novel?.gateFailures?.[String(n)] ?? 0) || 0;
    const route = classify(code, detail);

    // 受影响章节：本章（v === n，改完要重写）+ 同卷后续已写章（v > n，上一章结尾依赖本章）。
    // 只列「已写」的章；未写章用 nextWritten 提示。
    const written = Object.keys(novel?.chapters ?? {})
        .map(Number).filter((v) => Number.isInteger(v)).sort((a, b) => a - b);
    const vol = volumeOf(bookOutline, n);
    const affected = written.filter((v) => v >= n && (vol === null || volumeOf(bookOutline, v) === vol));
    const nextWritten = written.find((v) => v > n);

    // 细纲对齐行点名：有就带上，让作者知道从哪一段开始改。
    const alignLine = String(chapterOutline).split(/\r?\n/)
        .find((line) => /^\s*(?:[-*]\s*|\d+[.、]\s*)?(?:\*\*)?(?:本章定位|对齐|大纲对齐|卷段对齐)/.test(line));

    const summary = [
        `第${n}章连续驳回 ${count} 次`,
        code !== '' ? `拒因：${code}` : null,
        `先改：${route.target}`,
    ].filter(Boolean).join(' · ');

    return {
        chapter: n,
        count,
        code,
        detail,
        target: route.target,
        steps: [...route.steps],
        affected,
        nextWritten: nextWritten ?? null,
        alignLine: alignLine ?? null,
        summary,
    };
}

/** 卷号粗判：从「## 卷X …（第 a-b 章）」行抽区间。无卷结构返回 null（不猜）。 */
function volumeOf(bookOutline, chapter) {
    const text = String(bookOutline ?? '');
    const re = /^#{1,6}\s*(卷[一二三四五六七八九十\d]+)[^\n（(]*[（(]\s*第\s*(\d+)\s*[-–—~～]\s*(\d+)\s*章/gm;
    let m;
    while ((m = re.exec(text)) !== null) {
        const from = Number(m[2]);
        const to = Number(m[3]);
        if (chapter >= from && chapter <= to) return m[1];
    }
    return null;
}

/** 渲染成可直接贴进回执/面板的文本。 */
export function renderRollbackAdvice(advice) {
    if (advice === null) return '';
    const lines = [`【定向回退建议】${advice.summary}`];
    if (advice.detail !== '') lines.push(`拒因原文：${advice.detail.slice(0, 220)}`);
    advice.steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
    if (advice.affected.length > 0) {
        lines.push(`改完需复核：第${advice.affected.join('、')}章（同卷已写，上下文/账本连带）`);
    }
    if (advice.nextWritten !== null) {
        lines.push(`第${advice.nextWritten}章的上一章结尾依赖本章，改完要顺手核一下衔接。`);
    }
    if (advice.alignLine !== null) lines.push(`本章细纲对齐行：${advice.alignLine.trim()}`);
    lines.push('解锁通道：真改动细纲后 approve，或改场景契约后 save；原样重存不清零，force 不认。');
    return lines.join('\n');
}
