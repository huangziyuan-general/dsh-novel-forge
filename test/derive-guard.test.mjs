// test/derive-guard.test.mjs — 派生面直写守卫（宿主 tools guard 通道）。
//
// 两条红线：
//   · 判定纯函数：novel_* 豁免 / 宿主写工具命中书数据面提示词才拒 / 判不出目标放行
//     （宁漏勿误拒——误拒宿主合法写文件比漏拦更伤）；
//   · 接线层真登记：apply 经 ctx.effect 把 guard 挂进宿主 tools 服务（宿主真机契约：
//     guard 登记返回卸载 disposer；替身已按宿主 ToolsService 镜像，见 helpers/plugin.mjs）。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { derivedWriteDenial, DERIVE_HINTS } from '../lib/derive-guard.js';
import { bootPlugin } from './helpers/plugin.mjs';

test('★ derivedWriteDenial：novel_* 全豁免（合法写派生面的唯一通道）', () => {
    // 即使目标串里全是书数据面提示词，novel_* 也放行（工具链内部才带守卫/审计）
    assert.equal(derivedWriteDenial({ name: 'novel_search', arguments: { } }), undefined);
    assert.equal(
        derivedWriteDenial({ name: 'novel_ledger', arguments: { book: '某书' } }),
        undefined,
    );
    assert.equal(derivedWriteDenial(null), undefined, 'exec 缺失一律放行（不拦未知形状）');
});

test('★ derivedWriteDenial：宿主写工具命中书数据面即拒', () => {
    // bash：命令行里写账本目录 / .novel 目录 / 台账文件名（绝对或相对路径都拦到）
    for (const target of [
        'echo x > 某书/账本/facts.json',
        'echo x >> 某书/账本/facts.json',
        'node -e "fs.writeFileSync(\'某书/.novel/audit.jsonl\', \'\')"',
        'rm -f 某书/.novel/index.db',
        'printf a > 某书/facts.json',
        'cp 备份 某书/伏笔.json',
        // cd 进书目录后写（cd 不算豁免，写段仍拒）
        'cd 某书 && rm -f novel.json',
        'cd 某书/大纲/细纲 && touch 第13章.md',
        'sort -o 某书/大纲/细纲/第16章.md 输入.txt', // sort -o 写文件，不能当只读放行
        'sed --in-place s/a/b/ 某书/正文/第1章.md',
        // 命令替换 / for 循环里夹带写操作（新增语法支持不能变成后门）
        'f=$(rm -f 某书/novel.json); echo "$f"',
        'f=$(cat 某书/novel.json | tee 某书/x.json)',
        'f=`rm -f 某书/novel.json`',
        'for n in 1 2; do rm -f 某书/正文/第$n章.md; done',
        'for n in 1; do sed -i s/a/b/ 某书/正文/第1章.md; done',
        'PATH=/tmp && cat 某书/novel.json',
        'echo $(cat 某书/novel.json', // 括号不闭合：判不出边界 → 拒（fail-closed）
    ]) {
        const d = derivedWriteDenial({ name: 'bash', arguments: { command: target } });
        assert.ok(d !== undefined && typeof d.reason === 'string', `必须拒：${target}`);
    }
    // write / edit：file_path 命中即拒
    const w = derivedWriteDenial({ name: 'write', arguments: { file_path: '某书/.novel/style-whitelist.json', content: '[]' } });
    assert.ok(w !== undefined, 'write 到 .novel/ 必须拒');
    const e = derivedWriteDenial({ name: 'edit', arguments: { file_path: '某书/账本/facts.json', old_string: 'a', new_string: 'b' } });
    assert.ok(e !== undefined, 'edit 账本文件必须拒');
});

test('★ derivedWriteDenial：不命中书数据面放行（宁漏勿误拒）', () => {
    for (const target of [
        'npm test',
        'echo 夜色落进纸里 > 手稿.md',
        'mkdir -p ~/notes && touch ~/notes/a.txt',
        'cat 某书/正文/第1章.md', // 只读正文 Markdown 不在守卫面（守卫只管数据面）
        // cd 链式只读（0.13.x 误拦修复）：cd 进书目录 + ls/tail 全只读，必须放行
        'cd 某书/大纲/细纲 && ls | tail -5',
        'cd 某书 && ls 账本',
        'cd 某书/.novel && wc -l audit.jsonl',
        // 真实误拦（2026-12-16）：管道里的 sort 不在只读白名单 + stderr 重定向 2>/dev/null 被当写
        'cd "某书" && ls 大纲/细纲 | sort -V | tail -6 && echo "=== 16 细纲 ===" && cat "大纲/细纲/第16章.md" 2>/dev/null | head -60',
        'sort 某书/账本/facts.json | uniq | wc -l',
        'jq -r ".title" 某书/novel.json | head -3',
        // 引号里的 | 是检索词（不是管道）；|| true 是无副作用的兜底 —— 均属只读
        'grep -E "第|章" 某书/正文/第1章.md',
        'cat 某书/账本/facts.json || true',
        'grep -rl "a|b" 某书/大纲/细纲',
        // 真实误拦（2026-12-23）：命令替换 `f=$(ls | grep | head)` 与 for 循环被拆段后首 token 不白
        'cd "某书/正文/" && ls -t | grep "第4章" | head -3 && f=$(ls -t | grep "第4章" | head -1) && sed -n \'40,110p\' "$f"',
        'cd "某书/正文/" && for n in 11 12 13 14 15 16; do f=$(ls -t | grep "^第${n}章" | head -1); echo "== $f"; grep -n "结算\\|叮\\|子时" "$f" | head -12; done',
        'f=$(cat 某书/novel.json | jq -r .title); echo "$f"',
        'f=`ls 某书/正文`; echo "$f"',
        'f="某书/正文/第1章.md" && sed -n \'1,20p\' "$f"',
        'echo $((1 + 2)); cat 某书/novel.json',
    ]) {
        assert.equal(
            derivedWriteDenial({ name: 'bash', arguments: { command: target } }),
            undefined,
            `必须放行：${target}`,
        );
    }
    assert.equal(derivedWriteDenial({ name: 'write', arguments: { file_path: 'notes/a.md', content: 'x' } }), undefined);
    assert.equal(derivedWriteDenial({ name: 'bash', arguments: {} }), undefined, '缺参判不出目标 → 放行');
    assert.equal(derivedWriteDenial({ name: 'read', arguments: { file_path: '某书/novel.json' } }), undefined, '非宿主写工具（read）不在判定面 → 放行');
});

test('★ derivedWriteDenial：只读脚本运行（python -c / node -e / heredoc）不误拒', () => {
    for (const target of [
        'cd "某书"; python3 -c "import json; print(json.load(open(\'设定/场景契约.json\'))[\'1\'])"',
        'cd "某书" && node -e "const d=require(\'./设定/场景契约.json\'); console.log(JSON.stringify(d))" 2>&1 | head -80',
        "cd 某书 && python3 - <<'PY'\nimport json\nd=json.load(open('账本/伏笔.json'))\nprint(d)\nPY",
        'python3 - <<\'EOF\'\nimport json\np="某书/设定/世界书.json"\nd=json.load(open(p))\nprint(len(d))\nEOF',
        'node -e "console.log(1)" | head -3',
        // 2026-12-25 线上真实误拦：只读 bash 命令链里混 python heredoc
        'cd "/home/user/novels/某书/人物" && ls -1 && echo \'--- voice\' && python3 - <<\'EOF\'\nimport json\nd=json.load(open(\'../设定/语言基因.json\'))\nprint(json.dumps(d, ensure_ascii=False)[:2500])\nEOF',
        'cd 某书 && ls -1 && cat 正文/第1章.md | head -20 && node -e "const d=require(\'./设定/语言基因.json\'); console.log(Object.keys(d))"',
        'cat 某书/设定/语言基因.json | python3 -c "import json,sys; print(json.dumps(json.load(sys.stdin)))" | head -5',
    ]) {
        assert.equal(
            derivedWriteDenial({ name: 'bash', arguments: { command: target } }),
            undefined,
            `只读脚本必须放行：${target}`,
        );
    }
    // 同一通道里夹带写操作仍必须拒（脚本运行能力不是后门）
    for (const target of [
        'cd 某书 && python3 -c "open(\'账本/facts.json\',\'w\').write(\'{}\')"',
        'node -e "const fs=require(\'fs\'); fs.writeFileSync(\'某书/novel.json\', \'{}\')"',
        "python3 - <<'PY'\nopen('账本/伏笔.json','w').write('[]')\nPY",
        'python3 -c "import os; os.remove(\'某书/novel.json\')"',
        "node -e \"require('fs').rmSync('某书/.novel/audit.jsonl', {recursive: true})\"",
        // 命令链里的 heredoc 写仍拒
        "cd 某书 && ls -1 && python3 - <<'EOF'\nimport json\nd=json.load(open('账本/伏笔.json'))\njson.dump(d, open('账本/伏笔.json','w'))\nEOF",
        'cd 某书/人物/ && python3 script.py',
        'cd 某书/人物/ && ls -1 && node write.js',
    ]) {
        const d = derivedWriteDenial({ name: 'bash', arguments: { command: target } });
        assert.ok(d !== undefined, `脚本写必须拒：${target}`);
    }
});

test('★ derivedWriteDenial：apply_patch 只看补丁头路径，不按整段正文误拒', () => {
    const ok = '*** Begin Patch\n*** Update File: lib/note.js\n@@\n-待改\n+说明：读取 账本/facts.json 与 设定/故事承诺书.md 要走 novel_* 工具\n*** End Patch';
    assert.equal(derivedWriteDenial({ name: 'apply_patch', arguments: { input: ok } }), undefined, '正文提到书数据面 ≠ 写书数据面');
    const bad = '*** Begin Patch\n*** Update File: 某书/账本/facts.json\n@@\n-a\n+b\n*** End Patch';
    assert.ok(derivedWriteDenial({ name: 'apply_patch', arguments: { input: bad } }) !== undefined, '补丁头命中书数据面必须拒');
    const bad2 = '*** Begin Patch\n*** Update File: lib/ok.js\n@@\n-a\n+b\n*** Move to: 某书/正文/第1章.md\n*** End Patch';
    assert.ok(derivedWriteDenial({ name: 'apply_patch', arguments: { input: bad2 } }) !== undefined, 'Move to 命中书数据面必须拒');
});

test('★ derivedWriteDenial：Windows 反斜杠路径同样命中书数据面', () => {
    const d = derivedWriteDenial({ name: 'write', arguments: { file_path: 'D:\\\\books\\\\某书\\\\账本\\\\facts.json', content: '[]' } });
    assert.ok(d !== undefined, '反斜杠路径必须命中');
});

test('DERIVE_HINTS 与 store.js 数据面同源（提示词清单漂移即误放/误拦）', () => {
    // 由 store.pathsFor 派生：.novel/ 账本/ + 书稿 正文/大纲/人物/设定/ + 承诺书 + novel.json + facts.json + 伏笔.json（cd 进目录后相对写也拦到）
    const got = new Set(DERIVE_HINTS);
    const want = ['.novel/', '账本/', '正文/', '大纲/', '人物/', '设定/', '承诺书', 'novel.json', 'facts.json', '伏笔.json'];
    for (const h of want) assert.ok(got.has(h), `缺：${h}`);
});

test('★ 接线层：apply 经 ctx.effect 把 guard 真登记进宿主 tools 服务', async () => {
    const p = await bootPlugin();
    try {
        assert.equal(p.guards.length, 1, 'apply 必须登记且只登记一条派生面守卫');
        const guard = p.guards[0];
        // 登记进宿主的就是判定本体（拒绝理由里指路到工具链）
        const denial = guard({ name: 'bash', arguments: { command: 'echo x > 某书/账本/facts.json' } });
        assert.ok(denial !== undefined, '接线后的守卫必须真拦');
        assert.match(denial.reason, /novel_/, '拒绝文案必须指回工具链');
        // 宿主 guard 契约：登记返回的 disposer 注销后，同函数不再在册（替身镜像真机）
        assert.equal(typeof p.ctx.tools.guard(guard), 'function');
    } finally {
        p.cleanup();
    }
});

test('★ 2026-12-25 全量审计回归：目录提示紧贴命令分隔符 / 引号内重定向字符 / pwsh 别名', () => {
    // 目录提示后紧跟分隔符（&& ; |）没有空白：旧后边界类漏拦
    for (const target of [
        'cd 某书/人物&&rm 第1章.md',
        'cd 某书/人物;rm 第1章.md',
        'cd 某书/人物&&echo x > out',
        'cd 某书/人物|tee out',
        'cd 某书/设定&&mv 世界书.json /tmp/x',
        'rm -rf 某书/正文/*',
    ]) {
        assert.ok(derivedWriteDenial({ name: 'bash', arguments: { command: target } }) !== undefined, `必须拒：${target}`);
    }
    // 引号里的 > / -> 是检索词，不是重定向（旧全局重定向检查误拒）
    for (const target of [
        'grep -n "->" 某书/正文/第1章.md',
        "grep -n 'a > b' 某书/正文/第1章.md",
        'rg -- "=>" 某书/设定',
        'cd 某书/人物&&ls -1',
        'cd 某书/人物;ls',
    ]) {
        assert.equal(derivedWriteDenial({ name: 'bash', arguments: { command: target } }), undefined, `必须放行：${target}`);
    }
    // PowerShell 短别名 rm/cp/mv 与 .NET 写 API
    for (const target of [
        'rm 某书/novel.json',
        'cp a 某书/novel.json',
        'mv a 某书/正文/第1章.md',
        "[System.IO.File]::WriteAllText('某书/novel.json', '{}')",
        'Set-Content -Path 某书/novel.json -Value x',
    ]) {
        assert.ok(derivedWriteDenial({ name: 'pwsh', arguments: { command: target } }) !== undefined, `pwsh 必须拒：${target}`);
    }
    for (const target of [
        'Get-Content 某书/novel.json',
        "Get-Content '某书/novel.json' | ConvertFrom-Json",
        'Select-String -Pattern x 某书/novel.json',
    ]) {
        assert.equal(derivedWriteDenial({ name: 'pwsh', arguments: { command: target } }), undefined, `pwsh 只读必须放行：${target}`);
    }
});

test('★ 2026-12-25 全量审计回归：sed/awk 脚本写能力精确识别（不误拒替换文本，不漏拦 w/e/system/重定向）', () => {
    for (const target of [
        "sed -n '/foo/w out' 某书/正文/第1章.md",
        "sed 's/a/b/w out' 某书/正文/第1章.md",
        "sed 's/a/b/e' 某书/正文/第1章.md",
        "sed '1e rm x' 某书/正文/第1章.md",
        'sed -f script.sed 某书/正文/第1章.md',
        'sed --file=script.sed 某书/正文/第1章.md',
        'awk -f prog.awk 某书/正文/第1章.md',
        `awk 'BEGIN{print "x" > "out"}' 某书/正文/第1章.md`,
        `awk '{print $1 | "sh"}' 某书/正文/第1章.md`,
        `awk '{system("rm x")}' 某书/正文/第1章.md`,
        `awk -e '{print $1 > "out"}' 某书/正文/第1章.md`,
    ]) {
        assert.ok(derivedWriteDenial({ name: 'bash', arguments: { command: target } }) !== undefined, `必须拒：${target}`);
    }
    for (const target of [
        "sed -n '1,20p' 某书/正文/第1章.md",
        "sed 's/a/w b/' 某书/正文/第1章.md",
        "sed -n 's/foo/bar/p' 某书/正文/第1章.md",
        "sed -E 's/甲/乙/g' 某书/正文/第1章.md",
        "awk -F: '{print $1}' 某书/正文/第1章.md",
        `awk '{if ($1 > 5) print $1}' 某书/正文/第1章.md`,
        `awk 'BEGIN{print (1 > 0 ? "a" : "b")}' 某书/正文/第1章.md`,
    ]) {
        assert.equal(derivedWriteDenial({ name: 'bash', arguments: { command: target } }), undefined, `必须放行：${target}`);
    }
});

test('★ 2026-12-25 全量审计回归：uniq 输出文件 / sort -o / find -delete 与命令链分隔符', () => {
    for (const target of [
        'uniq 某书/正文/a.txt 某书/正文/out.txt',
        'uniq -c 某书/正文/a.txt 某书/正文/out.txt',
        'sort --output 某书/正文/out.txt 某书/正文/第1章.md',
        "find 某书/正文 -name '*.md' -delete",
        "find 某书/正文 -name '*.md' -exec rm {} ;",
        'ls 某书 & rm 某书/novel.json',
        'cat <(rm 某书/novel.json)',
        'python3 -c "$(rm 某书/novel.json)"',
        'cd 某书 && LC_ALL=C sort -o 正文/out.txt 正文/第1章.md',
    ]) {
        assert.ok(derivedWriteDenial({ name: 'bash', arguments: { command: target } }) !== undefined, `必须拒：${target}`);
    }
    for (const target of [
        'cat 某书/正文/第1章.md | uniq',
        'uniq -c 某书/正文/第1章.md',
        "find 某书/正文 -name '*.md' -print",
        'diff <(cat 某书/正文/第1章.md) <(cat 某书/正文/第2章.md)',
        'cat 某书/正文/第1章.md &',
        'LC_ALL=C grep -n "甲" 某书/正文/第1章.md',
        'FOO=bar python3 -c "print(1)"',
    ]) {
        assert.equal(derivedWriteDenial({ name: 'bash', arguments: { command: target } }), undefined, `必须放行：${target}`);
    }
});

test('★ 2026-12-25 全量审计回归：heredoc / env 前缀 / node -p / python -m json.tool', () => {
    for (const target of [
        "python3 - <<'PY'\nopen('某书/novel.json','w').write('{}')\nPY",
        "cat 某书/novel.json <<EOF\n$(rm 某书/novel.json)\nEOF",
        "cat 某书/正文/第1章.md <<EOF\n$(echo x > 某书/novel.json)\nEOF",
        "cd 某书 && node -e \"require('fs').writeFileSync('novel.json', '{}')\"",
        'cd 某书 && python3 -m json.tool --outfile novel.json novel.json',
        'cd 某书 && python3 -m json.tool --outfile=novel.json novel.json',
    ]) {
        assert.ok(derivedWriteDenial({ name: 'bash', arguments: { command: target } }) !== undefined, `必须拒：${target}`);
    }
    for (const target of [
        "cd 某书 && cat <<'EOF' | head -3\nhello\nEOF",
        "cat 某书/正文/第1章.md <<'EOF'\n$(rm 某书/正文/第1章.md)\nEOF",
        "python3 - <<EOF\nimport json\nprint(json.load(open('某书/novel.json')))\nEOF",
        'cd 某书 && python3 -m json.tool novel.json',
        'cat 某书/novel.json | python3 -m json.tool',
        "cd 某书 && node -p \"Object.keys(require('./novel.json'))\"",
        'cd 某书 && node --input-type=module -e "console.log(1)"',
    ]) {
        assert.equal(derivedWriteDenial({ name: 'bash', arguments: { command: target } }), undefined, `必须放行：${target}`);
    }
});

test('★ 2026-12-25 全量审计回归（二）：uniq 引号输出 / sed·awk 多程序段 / sort·rg·less 隐式写', () => {
    for (const target of [
        'uniq 某书/正文/a.txt "某书/正文/out.txt"',
        "uniq -c 某书/正文/a.txt '某书/正文/out.txt'",
        "sed 's/a/b/' -e 'w out' 某书/正文/第1章.md",
        "sed -e 'p' -e 's/a/b/w out' 某书/正文/第1章.md",
        "awk -e 'BEGIN{}' -e 'BEGIN{system(\"rm x\")}' 某书/正文/第1章.md",
        "awk -e 'BEGIN{}' --source 'BEGIN{print \"x\" > \"out\"}' 某书/正文/第1章.md",
        "awk '@load \"x.so\" {print}' 某书/正文/第1章.md",
        'sort --compress-program=sh 某书/正文/第1章.md',
        'sort -T 某书/正文 某书/正文/第1章.md',
        "rg --pre 'rm x' 某书/正文",
        'less -o 某书/正文/log 某书/正文/第1章.md',
        "less '+!rm x' 某书/正文/第1章.md",
        "node -e \"require('fs').writeSync(1,'x')\" 某书/正文/第1章.md",
        "cd 某书/正文 && python3 -c \"import os; os.symlink('a','b')\"",
    ]) {
        assert.ok(derivedWriteDenial({ name: 'bash', arguments: { command: target } }) !== undefined, `必须拒：${target}`);
    }
    for (const target of [
        "sed -e 'p' -e 's/a/b/' 某书/正文/第1章.md",
        "awk -e 'BEGIN{print 1}' -e 'BEGIN{print 2}' 某书/正文/第1章.md",
        'rg --heading "甲" 某书/正文/第1章.md',
        'less 某书/正文/第1章.md',
        "less +G 某书/正文/第1章.md",
        "node -e \"console.log(require('fs').readFileSync('某书/novel.json','utf8').replace('a','b'))\"",
    ]) {
        assert.equal(derivedWriteDenial({ name: 'bash', arguments: { command: target } }), undefined, `必须放行：${target}`);
    }
});

test('★ 2027-01 真机误拒修复：自然语目录名 / 字面 heredoc 正文 / 只读 git', () => {
    // 误拒面：提示词正文里空格分隔的目录名（「迷雾 账本 沈砚」）、cat/tee 带引号 heredoc
    // 写非书稿目标、只读 git 查询命令——都不应被直写守卫拦截。
    for (const target of [
        'echo "迷雾 账本 沈砚 人物 设定 大纲 正文" > /tmp/notes.txt',
        "cat <<'EOF' > tmp/prompt.md\n请按大纲与账本写第1章：\n人物 设定 伏笔\nEOF",
        "cat > tmp/prompt.md <<'EOF'\n账本 人物 大纲\nEOF",
        "tee tmp/prompt.md <<'EOF' > /dev/null\n迷雾 账本\nEOF",
        'git status',
        'git status --short',
        'git -C 某书 status',
        'git diff -- 某书/正文/第1章.md',
        'git log --oneline -5',
        'git show HEAD:某书/正文/第1章.md',
        'git grep -n 沈砚 某书/正文',
    ]) {
        assert.equal(derivedWriteDenial({ name: 'bash', arguments: { command: target } }), undefined, `必须放行：${target}`);
    }
    // 仍必须拒：写书稿目标的 heredoc（无论重定向在定界符前还是后）、命令替换、
    // git 写子命令/写文件的 --output、目录名紧贴命令分隔符的旧绕过写法。
    for (const target of [
        "cat <<'EOF' > 某书/novel.json\n账本\nEOF",
        "cat > 某书/novel.json <<'EOF'\n账本\nEOF",
        "cat <<'EOF' > 某书/正文/第1章.md\n正文\nEOF",
        "cat <<EOF\n$(rm 某书/novel.json)\nEOF",
        'git diff --output=某书/正文/out.txt',
        'git checkout -- 某书/正文/第1章.md',
        'git clean -fd 某书/正文',
        'cd 某书/人物&&rm 第1章.md',
        'cd 某书/大纲/细纲 && touch x.md',
        'echo x > 某书/正文/第1章.md',
    ]) {
        assert.ok(derivedWriteDenial({ name: 'bash', arguments: { command: target } }) !== undefined, `必须拒：${target}`);
    }
});
