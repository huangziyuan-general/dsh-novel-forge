// lib/tools/character-tool.js — novel_character（人物卡 + 语言基因卡）。
// 从 project-tools.js 按工具拆出；schema 与描述原样保留。

import { defineTool } from './define-tool.js';
import { pathsFor } from '../store.js';
import { assertBookName, createFsio, sessionCwd, updateJson } from '../fsio.js';
import { audit, requireBook, textBlock } from './common.js';
import { normalizeVoice, normalizeVoiceStored, isEmptyVoice, validateVoice, repairVoiceCard, VOICE_FIELDS } from '../voice.js';
import { applyArcUpdates } from '../arcs.js';
import { progressOf } from '../rollback-tx.js';

export function defineCharacterTool(ctx, config) {
    return defineTool({
        name: 'novel_character',
        description: '人物卡：save 保存/更新「人物/<名>.md」（外在底色、隐性欲望——写章时自动注入上下文包）；'
            + '可选 voice 参数建**语言基因卡**（句长习惯/逻辑风格/口头禅/绝不说/标志性小动作/语域，单独结构化存储，写章时单独注入成醒目区块）：'
            + '多角色同台时防「千人一腔」的关键——口癖与禁忌词是代码可查的，novel_audit voice:true 会核对。list 列出已建人物。'
            + 'voice_repair 对存量语言基因卡做一次性的重切/归一化（默认 dry-run，apply:true 才落盘）。',
        parameters: {
            action: { type: 'string', required: true, enum: ['save', 'list', 'voice_repair'], description: 'save 保存人物卡；list 列出；voice_repair 修复存量语言基因卡（默认 dry-run）。' },
            book: { type: 'string', required: true, description: '书目名。' },
            name: { type: 'string', description: 'save 必填：人物名。voice_repair 可选：只修这一人（缺省修全部）。' },
            card: { type: 'string', description: 'save 必填：人物卡 Markdown 正文（外在底色/隐性欲望/心理阈值/关系网）。**增量更新例外**（B2）：人物卡已存在时可省 card——正文保持原样，只更新 voice/arc；新建人物仍必须给 card。' },
            voice: { type: 'string', description: 'save 可选：语言基因卡，多行「键|值」，如「句长|短句为主，很少超10字」「口头禅|呵,行吧」「禁忌|人家,小女子」「行为规则|不与人争辩第二句」「动作|摸左耳」。可用键：句长/逻辑/口头禅/禁忌/行为规则/动作/语域。口头禅须 ≤12 字且不含引号括号，超限会报错而非静默丢弃。已有人物可只传 voice 不传 card（增量模式，B2）。' },
            arc: { type: 'string', description: 'save 可选（P2 雪花法角色弧三元组）：一句话「目标→变化→结局」（如「从怯懦到无畏：被驱逐后觉醒，终成护城者」）。非空时自动登记一条弧线基线（arcs.json 台账 dimension=角色弧），diagnoseArcStall 把它纳入停滞监测。不填 = 不登记（旧行为零回归）。' },
            apply: { type: 'boolean', description: 'voice_repair 可选：true 才把修复结果写回「设定/语言基因.json」；缺省 false = 只出差异报告，不落盘。' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    book: { type: 'string', required: true },
                    action: { type: 'string', required: true },
                    name: { type: 'string' },
                    path: { type: 'string' },
                    cast: { type: 'array', items: { type: 'string' } },
                    voiceFields: { type: 'array', items: { type: 'string' } },
                    arc: { type: 'string' },
                    voiced: { type: 'array', items: { type: 'string' } },
                    voiceWarnings: { type: 'array', items: { type: 'string' } },
                    repair: { type: 'array', items: {
                        type: 'object', additionalProperties: false, properties: {
                            name: { type: 'string', required: true },
                            changed: { type: 'boolean', required: true },
                            applied: { type: 'boolean', required: true },
                            changes: { type: 'array', required: true, items: {
                                type: 'object', additionalProperties: false, properties: {
                                    field: { type: 'string', required: true },
                                    kind: { type: 'string', required: true },
                                    before: { type: 'string', required: true },
                                    after: { type: 'string', required: true },
                                },
                            } },
                            issues: { type: 'array', required: true, items: {
                                type: 'object', additionalProperties: false, properties: {
                                    severity: { type: 'string', required: true },
                                    code: { type: 'string', required: true },
                                    field: { type: 'string', required: true },
                                    item: { type: 'string', required: true },
                                    message: { type: 'string', required: true },
                                },
                            } },
                        },
                    } },
                },
            },
        },
        isConcurrencySafe: () => false,
        async execute(args, exec) {
            const book = assertBookName(args.book);
            const io = createFsio(ctx, exec, sessionCwd(exec));
            const p = pathsFor(book);
            const { novel } = await requireBook(io, book);
            novel.cast = novel.cast ?? [];

            if (args.action === 'list') {
                const voices = (await io.readJson(p.voices)) ?? {};
                const voiced = novel.cast.filter((nm) => !isEmptyVoice(normalizeVoiceStored(voices[nm])));
                return { book, action: 'list', cast: [...novel.cast], voiceFields: [], voiced };
            }
            if (args.action === 'voice_repair') {
                const voices = (await io.readJson(p.voices)) ?? {};
                const wanted = typeof args.name === 'string' && args.name.trim() !== '' ? args.name.trim() : null;
                if (wanted !== null && !Object.hasOwn(voices, wanted)) {
                    throw new Error(`「${wanted}」没有语言基因卡；已有：${Object.keys(voices).join('、') || '（无）'}`);
                }
                const names = wanted !== null ? [wanted] : Object.keys(voices);
                const repair = [];
                for (const nm of names) {
                    const r = repairVoiceCard(voices[nm]);
                    const applied = args.apply === true && r.changed;
                    if (applied) voices[nm] = r.voice;
                    repair.push({ name: nm, changed: r.changed, applied, changes: r.changes, issues: r.issues });
                }
                if (repair.some((r) => r.applied)) {
                    await io.writeJson(p.voices, voices);
                    await audit(io, p, 'character/voice-repair', { characters: repair.filter((r) => r.applied).length });
                }
                return { book, action: 'voice_repair', repair, cast: [...novel.cast] };
            }
            // B2（2026-12-21）：card 缺省时的**增量更新**——已有人物卡保持正文不动，只更新 voice/arc。
            // 修正 schema 描述与行为不符：此前「只想改 voice」也被迫整卡重贴（报「save 需要
            // name 与 card 正文」），旧卡内容要手工拼接重贴，极易贴花。新建人物（卡不存在）
            // 仍必须给 card——凭空捏卡不是增量，是静默丢设定。
            const name0 = typeof args.name === 'string' ? args.name.trim() : '';
            if (name0 === '') throw new Error('save 需要 name');
            // 名字合法性先于任何盘上读取（2026-12 收口）：增量模式会先读 `人物/<name>.md`
            // 探旧卡——不合法的名字（带 / \ 或 . 前缀）在读之前就拒，否则既是一次
            // 未收口的路径拼接读取，又让「卡存在与否」从报错差异里泄露出去。
            if (/[\\/]/.test(name0) || name0.startsWith('.')) throw new Error(`人物名不合法：「${name0}」（不含 / \\ 与 . 前缀）`);
            let cardText = typeof args.card === 'string' ? args.card.trim() : '';
            if (cardText === '') {
                const prevCard = await io.readText(p.character(name0)).catch(() => null);
                if (prevCard === null || prevCard.trim() === '') {
                    throw new Error(`save 需要 card 正文——人物「${name0}」还没有卡，新建必须给 card；已有人物可省 card 只更新 voice/arc（增量模式）`);
                }
                cardText = prevCard.trim();
            }
            const name = name0;
            // 语言基因卡先解析校验（解析不出就整单失败，避免只写半张卡）
            const voice = args.voice === undefined ? null : normalizeVoice(args.voice);
            if (voice !== null && isEmptyVoice(voice)) {
                throw new Error(`voice 解析不出任何字段——请用「键|值」行；可用键：${VOICE_FIELDS.map((f) => f.label).join('、')}`);
            }
            // 写入侧硬校验（不变量 11：超限/含引号不许静默丢弃——报错，让调用方改输入）
            const check = voice === null ? { errors: [], warnings: [] } : validateVoice(voice);
            if (check.errors.length > 0) {
                throw new Error(`语言基因卡校验未通过：\n${check.errors.map((e) => `- ${e.message}`).join('\n')}`);
            }
            const rel = p.character(name);
            await io.writeText(rel, `${cardText}\n`, 'auto');
            if (!novel.cast.includes(name)) novel.cast.push(name);
            // novel.json cast 读→改→写收口 updateJson（不拿 requireBook 快照整份回写）
            await updateJson(io, p.meta, (latest) => {
                if (latest === undefined || latest === null || typeof latest !== 'object') return undefined;
                const cast = Array.isArray(latest.cast) ? [...latest.cast] : [];
                if (!cast.includes(name)) cast.push(name);
                latest.cast = cast;
                latest.updatedAt = new Date().toISOString();
                return { value: latest };
            });
            await audit(io, p, 'character/save', { name, chars: cardText.length });
            let voiceFields = [];
            if (voice !== null) {
                const voices = (await io.readJson(p.voices)) ?? {};
                voices[name] = voice;
                await io.writeJson(p.voices, voices);
                voiceFields = Object.keys(voice);
                await audit(io, p, 'character/voice', { name, fields: voiceFields });
            }
            // P2 角色弧三元组（雪花法第 3 层）：「目标→变化→结局」一句话，登记进 arcs.json
            // 台账（dimension=角色弧），diagnoseArcStall 把角色弧停滞纳入 major 债监测。
            // 空串/没传 = 不登记（旧行为零回归）。
            let arcText = '';
            if (typeof args.arc === 'string' && args.arc.trim() !== '') {
                arcText = args.arc.trim();
                // 读账本**不许静默兜底**：损坏/空文件要响亮报错（与 arc-tool / relation-tool /
                // ledger-tool 同一口径）。此前 `.catch(() => [])` 会把坏账本当空账本，随后
                // writeJson 把整本弧线覆盖成一条——静默丢历史数据。
                const existing = (await io.readJson(p.arcs)) ?? [];
                // 基线章号取**本书当前已写最大章**（与 arc-tool / chapter-commit / project-tool
                // 的 maxWritten 同一口径），不是硬编码 1：存量书写到第 21 章才登记这条弧，
                // 若记在第 1 章，diagnoseArcStall 会立刻判「此后 20 章未动」落假 no-move 债。
                // 基线章号走 progressOf（回退点口径，与 arc-tool / chapter-commit 同一口径）：
                // 回退后旧线章不算「已写」，弧线基线不该落在已归档的最大章上。
                const arcChapter = progressOf(novel) || 1;
                const { arcs: updatedArcs, added } = applyArcUpdates(existing, [
                    { character: name, dimension: '角色弧', value: arcText, chapter: arcChapter, trend: 'flat', note: 'novel_character save 登记的角色弧基线（可删改）' },
                ], { chapter: arcChapter, now: new Date().toISOString() });
                if (added.length > 0) {
                    await io.writeJson(p.arcs, updatedArcs);
                    await audit(io, p, 'character/arc', { name, chars: arcText.length });
                }
            }
            return {
                book, action: 'save', name, path: rel, cast: [...novel.cast], voiceFields,
                ...(check.warnings.length > 0 ? { voiceWarnings: check.warnings.map((w) => w.message) } : {}),
                ...(arcText !== '' ? { arc: arcText } : {}),
            };
        },
        render: (_args, v) => textBlock(v.action === 'list'
            ? `已建人物 ${v.cast.length}：${v.cast.length === 0 ? '（无）' : v.cast.join('、')}`
                + `\n有语言基因卡：${v.voiced.length === 0 ? '（无——多角色同台建议补）' : v.voiced.join('、')}`
            : v.action === 'voice_repair'
                ? `语言基因卡修复（${v.repair.filter((r) => r.changed).length} 张有差异 / 共 ${v.repair.length} 张）`
                    + v.repair.map((r) => `\n· ${r.name}：${r.changed ? `差异 ${r.changes.length} 处${r.applied ? '（已落盘）' : '（dry-run，未落盘）'}` : '无差异'}`
                        + (r.issues.length > 0 ? `；待人工处理 ${r.issues.length} 项` : '')).join('')
                : `人物卡已保存：${v.path}；当前 cast ${v.cast.length} 人`
                    + (v.voiceFields.length > 0
                        ? `；语言基因卡已建 ${v.voiceFields.length} 个字段（写章时会单独注入）`
                        : '（未建语言基因卡——novel_character voice 可补，防千人一腔）')
                    + (v.voiceWarnings?.length > 0 ? `\n⚠ ${v.voiceWarnings.join('\n⚠ ')}` : '')),
    });
}
