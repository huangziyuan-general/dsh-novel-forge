// lib/tools/scene-tools.js — novel_scene：场景契约的读写入口。
//
// 契约决定「本章该注入什么上下文」：
//   · participants 只喂出场人物（省 token：30 章后不必再灌全书人物卡）
//   · hidden 里的人物**档案不进上下文**，且正文一旦出现其名即被内容门禁拦下（悬念保护）
//   · settings 是世界书白名单（给了就只注入这些条目）
//
// 契约由用户/模型显式声明，本工具只负责读写——判定逻辑全在 lib/scene-contract.js（纯函数）。

import { defineTool } from './define-tool.js';
import { pathsFor } from '../store.js';
import { assertBookName, createFsio, sessionCwd, updateJson } from '../fsio.js';
import { audit, requireBook, parseList, textBlock } from './common.js';
import { putTrash } from '../trash-io.js';
import { clearBreaker, breakerState } from '../circuit-breaker.js';
import {
    normalizeContract, setContract, removeContract, contractFor, contractDigest, contractFingerprint,
    missingBeats,
} from '../scene-contract.js';

export function defineSceneTool(ctx, config) {
    return defineTool({
        name: 'novel_scene',
        description: '场景契约（按章）：save 声明第N章的场景/出场人物/隐藏人物/世界书白名单/禁项/场景三要素；get 查；list 列；delete 删。'
            + '三个作用：① 出场人物只注入这些人的卡（写长书时省上下文，避免 30 章后上下文爆炸）；'
            + '② 隐藏人物**档案不入上下文、正文也不许出现其名**（揭晓前不泄底，内容门禁会拦）；'
            + '③ goal/conflict/outcome 三要素写进写前简报，给这一场定「目标→冲突→结局」骨架（雪花法：一场没有这三样就该删）。'
            + '长篇连载里「这个角色第几章才揭晓」靠它保证，不要只靠记忆。',
        parameters: {
            action: { type: 'string', required: true, enum: ['save', 'get', 'list', 'delete'], description: 'save 保存/覆盖；get 查某章；list 列出全部；delete 删除。' },
            book: { type: 'string', required: true, description: '书目名。' },
            chapter: { type: 'integer', description: 'save/get/delete 必填：章号。' },
            scene: { type: 'string', description: 'save：本章场景一句话（进上下文，帮助聚焦）。' },
            participants: { type: 'string', description: 'save：本章出场人物，逗号分隔。给了它，本章只注入这些人的卡；省略则退回工程 cast 全员。' },
            hidden: { type: 'string', description: 'save：本章必须隐藏的人物，逗号分隔——档案不注入，正文出现其名即被门禁拦下。' },
            settings: { type: 'string', description: 'save：世界书白名单（条目 id），逗号分隔。给了就只注入这些条目；省略则按关键词自动匹配。' },
            forbidden: { type: 'string', description: 'save：本章禁项，逗号分隔（如「储物戒指,现代词汇」）。' },
            notes: { type: 'string', description: 'save：补充说明（情绪基调、视角、必须避开的桥段等）。' },
            goal: { type: 'string', description: 'save：本章目标——人物在这一场要拿到什么。与 conflict/outcome 合称场景三要素，写进写前简报。' },
            conflict: { type: 'string', description: 'save：本章冲突——什么在挡。与 goal/outcome 合称场景三要素。' },
            outcome: { type: 'string', description: 'save：本章结局——这一场完事变成什么样（含代价）。与 goal/conflict 合称场景三要素。' },
            pov: { type: 'string', description: 'save：本章**视角人物**（谁在看）。第一人称稿填主角名——插件据此判定「叙述越权」（写进别人心里）与「要素豁免」（第一人称里本名不出现不算漏写）。' },
            povMode: { type: 'string', enum: ['first', 'third'], description: 'save：本章叙述人称（first=第一人称 / third=第三人称）。省略则按正文推断。' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    book: { type: 'string', required: true },
                    action: { type: 'string', required: true },
                    chapter: { type: 'integer' },
                    count: { type: 'integer', required: true },
                    removed: { type: 'boolean' },
                    contract: { type: 'object', additionalProperties: false, properties: {
                        chapter: { type: 'integer', required: true },
                        scene: { type: 'string', required: true },
                        participants: { type: 'array', items: { type: 'string' }, required: true },
                        hidden: { type: 'array', items: { type: 'string' }, required: true },
                        settings: { type: 'array', items: { type: 'string' }, required: true },
                        forbidden: { type: 'array', items: { type: 'string' }, required: true },
                        notes: { type: 'string', required: true },
                        goal: { type: 'string', required: true },
                        conflict: { type: 'string', required: true },
                        outcome: { type: 'string', required: true },
                        pov: { type: 'string' },
                        povMode: { type: 'string' },
                        updatedAt: { type: 'string', required: true },
                    } },
                    contracts: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
                        chapter: { type: 'integer', required: true },
                        scene: { type: 'string', required: true },
                        participants: { type: 'array', items: { type: 'string' }, required: true },
                        hidden: { type: 'array', items: { type: 'string' }, required: true },
                        settings: { type: 'array', items: { type: 'string' }, required: true },
                        forbidden: { type: 'array', items: { type: 'string' }, required: true },
                        notes: { type: 'string', required: true },
                        goal: { type: 'string', required: true },
                        conflict: { type: 'string', required: true },
                        outcome: { type: 'string', required: true },
                        pov: { type: 'string' },
                        povMode: { type: 'string' },
                        updatedAt: { type: 'string', required: true },
                    } } },
                    digest: { type: 'string' },
                    warnings: { type: 'array', items: { type: 'string' }, required: true },
                },
            },
        },
        isConcurrencySafe: () => false,
        async execute(args, exec) {
            const book = assertBookName(args.book);
            const io = createFsio(ctx, exec, sessionCwd(exec));
            const p = pathsFor(book);
            const { novel } = await requireBook(io, book);
            const raw = (await io.readJson(p.sceneContracts)) ?? {};
            const warnings = [];
            // 输出盖章：存量数据可能没有 updatedAt（normalizeContract 会给 null），
            // 而 output schema 声明 string——出口统一补齐，杜绝宿主 strict 校验拒收。
            const stamp = (c) => (c === null ? c : {
                ...c,
                updatedAt: typeof c.updatedAt === 'string' ? c.updatedAt : '',
                goal: typeof c.goal === 'string' ? c.goal : '',
                conflict: typeof c.conflict === 'string' ? c.conflict : '',
                outcome: typeof c.outcome === 'string' ? c.outcome : '',
            });

            if (args.action === 'list') {
                const contracts = Object.keys(raw).map(Number).filter(Number.isInteger).sort((a, b) => a - b)
                    .map((n) => stamp(contractFor(raw, n)));
                return { book, action: 'list', count: contracts.length, contracts, warnings };
            }

            if (!Number.isInteger(args.chapter) || args.chapter < 1) throw new Error(`${args.action} 需要正整数 chapter`);

            if (args.action === 'get') {
                const c = stamp(contractFor(raw, args.chapter));
                return {
                    book, action: 'get', chapter: args.chapter, count: c === null ? 0 : 1,
                    ...(c === null ? {} : { contract: c }),
                    digest: contractDigest(c), warnings,
                };
            }

            if (args.action === 'delete') {
                const oldContract = contractFor(raw, args.chapter);
                const had = oldContract !== null;
                // 删除前留回收站（可 novel_project action=trash 恢复）
                if (had) {
                    try {
                        await putTrash(io, p, { kind: 'scene-contract', label: `场景契约 第${args.chapter}章`, payload: { chapter: args.chapter, contract: oldContract } });
                    } catch { /* 存证失败不阻断删除 */ }
                }
                // 场景契约表读→改→写收口 updateJson（不拿 readJson 快照整份回写）
                await updateJson(io, p.sceneContracts, (cur) => ({ value: removeContract(cur ?? {}, args.chapter) }));
                await audit(io, p, 'scene/delete', { chapter: args.chapter, had });
                return { book, action: 'delete', chapter: args.chapter, count: 0, removed: had, warnings };
            }

            // save
            const prevPrint = (() => {
                const c = contractFor(raw, args.chapter);
                return c === null ? null : contractFingerprint(c);
            })();
            const contract = normalizeContract({
                chapter: args.chapter,
                scene: args.scene,
                participants: args.participants === undefined ? [] : parseList(args.participants),
                hidden: args.hidden === undefined ? [] : parseList(args.hidden),
                settings: args.settings === undefined ? [] : parseList(args.settings),
                forbidden: args.forbidden === undefined ? [] : parseList(args.forbidden),
                notes: args.notes,
                goal: args.goal,
                conflict: args.conflict,
                outcome: args.outcome,
                pov: args.pov,
                povMode: args.povMode,
            });
            if (contract.participants.length === 0 && contract.hidden.length === 0
                && contract.scene === '' && contract.forbidden.length === 0
                && contract.goal === '' && contract.conflict === '' && contract.outcome === '') {
                throw new Error('save 至少要给 scene / participants / hidden / forbidden / goal / conflict / outcome 之一');
            }
            // 场景三要素：warn 档提示，不拒稿（存量书的契约大多没这三段）。
            // 写全了正文才有「这场有没有事发生」的可判定骨架，简报会把它注入。
            // 提示条件（两者满足其一，防存量书每 save 吵一句）：
            //   · 作者本次主动碰过三要素（args.goal/conflict/outcome 至少传了一个）；
            //   · 或该章从没建过契约（isNewContract——新书 / 首次配这章，缺什么报什么）。
            // 存量老契约（已存在但三要素空）在没碰三要素的 save 上**不提示**：那是
            // 与三要素无关的保存（改出场/禁项等），反复提醒同一件旧事是噪音。
            const prev = contractFor(raw, args.chapter);
            const beatsTouched = ['goal', 'conflict', 'outcome'].some((k) => args[k] !== undefined);
            const isNewContract = prev === null; // 首次给该章建契约（新书 / 该章从没配过）
            const missing = (beatsTouched || isNewContract) ? missingBeats(contract) : [];
            if (missing.length > 0) {
                warnings.push(`本章场景三要素缺 ${missing.join('/')}（goal/conflict/outcome）——写前简报里没有这组骨架，容易写出「有场景无事发生」的章。补齐后再 save 一次即可（不用改别的）。`);
            }
            // hidden 是硬保护（lib/scene-contract.js 的 hiddenLeakCheck）：漏配不会报错，
            // 但正文一旦出现「揭晓前不该露面」的长线人物名，内容门禁会把人拦下来，而那时的
            // 直觉归因是「内容门禁乱拦」。所以在 save 当场提示一次（显式传空串＝确实没有，不提示）。
            if (args.hidden === undefined) {
                warnings.push('本次未声明 hidden（隐藏人物）：若本章存在揭晓前不得露面的长线人物（人物卡/大纲里标记过的谜团角色），请用 hidden 声明——否则正文出现其名会被内容门禁拦下；确实没有可传空串。');
            }
            const contradictions = contract.participants.filter((n) => contract.hidden.includes(n));
            if (contradictions.length > 0) {
                warnings.push(`「${contradictions.join('、')}」同时被声明为出场与隐藏——按「隐藏优先」处理，本章不会注入其档案`);
            }
            // 熔断解除通道之二：重写本章场景契约＝重新校准设定。⚠️「重写」必须是
            // **真的改了**——语义指纹相同（原样重存）不清零，否则通道退化成一调用
      // 续命按钮（102 章 scene/save 161 次，每 3 次驳回
            // 刷一次把熔断清零，其中一章 18 分钟 6 轮 12 驳）。
            const changed = prevPrint === null || prevPrint !== contractFingerprint(contract);
            const wasTripped = breakerState(novel, args.chapter).tripped;
            // 时钟在工具层盖章（scene-contract.js 是纯函数，不碰 new Date——不变量 2）
            const next = setContract(raw, contract, new Date().toISOString());
            // 场景契约表读→改→写收口 updateJson（不拿 readJson 快照整份回写）
            await updateJson(io, p.sceneContracts, (cur) => ({ value: setContract(cur ?? {}, contract, new Date().toISOString()) }));
            if (changed) {
                if (wasTripped) await audit(io, p, 'breaker/released_via_scene_save', { chapter: args.chapter });
                clearBreaker(novel, args.chapter);
            } else if (wasTripped) {
                warnings.push(`场景契约与上一版完全相同——熔断未解除（第${args.chapter}章仍被拒写）。解除要真的改：novel_outline save_chapter 改细纲后重 approve，或改 scene/出场/隐藏/禁项后再 save。`);
                await audit(io, p, 'breaker/unchanged_save', { chapter: args.chapter });
            }
            // novel.json 熔断清零读→改→写收口 updateJson（不拿 requireBook 快照整份回写）
            await updateJson(io, p.meta, (latest) => {
                if (latest === undefined || latest === null || typeof latest !== 'object') return undefined;
                if (changed) clearBreaker(latest, args.chapter);
                latest.updatedAt = new Date().toISOString();
                return { value: latest };
            });
            await audit(io, p, 'scene/save', {
                chapter: args.chapter, participants: contract.participants.length,
                hidden: contract.hidden.length, settings: contract.settings.length,
            });
            const saved = stamp(contractFor(next, args.chapter));
            return {
                book, action: 'save', chapter: args.chapter, count: Object.keys(next).length,
                contract: saved, digest: contractDigest(saved), warnings,
            };
        },
        render: (_args, v) => {
            if (v.action === 'list') {
                return textBlock(v.count === 0
                    ? '尚无场景契约（写章按工程 cast 全员注入）'
                    : `场景契约 ${v.count} 章：\n${v.contracts.map((c) => `第${c.chapter}章 — ${contractDigest(c)}`).join('\n')}`);
            }
            if (v.action === 'get') {
                return textBlock(v.count === 0 ? `第${v.chapter}章无场景契约` : `第${v.chapter}章场景契约：${v.digest}`);
            }
            if (v.action === 'delete') {
                return textBlock(v.removed ? `第${v.chapter}章场景契约已删除` : `第${v.chapter}章本就没有契约`);
            }
            return textBlock(`第${v.chapter}章场景契约已保存：${v.digest}`
                + (v.warnings.length > 0 ? `\n⚠ ${v.warnings.join('\n⚠ ')}` : '')
                + `\n（共 ${v.count} 章有契约；写章时 novel_briefing 会自动按它裁剪上下文）`);
        },
    });
}
