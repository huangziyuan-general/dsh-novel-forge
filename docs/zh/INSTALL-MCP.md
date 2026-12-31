# MCP 客户端安装：在 Claude / Cursor / 任意 MCP 客户端中使用 novel_* 工具

无需安装 DSH 宿主：dsh-novel-forge 自带一个零依赖的 stdio MCP Server，把同一套
`novel_*` 工具（门禁/账本/审计/基线全在工具层）暴露给任意 MCP 客户端。一本小说 =
工作区里的一个目录；所有门禁、账本与审计行为与宿主内完全一致。

## 前置

- **Node.js ≥ 22.19**（与 `package.json` 的 `engines` 一致）。长篇检索索引用到 `node:sqlite`（缺席时自动退化为关键词匹配，其余功能不受影响）。
- **dsh-novel-forge ≥ 1.7.2**（`npx` 直跑形态的版本要求；更早版本在宿主外启动有缺陷）。
- 一份小说工作区目录（空目录即可，第一本书用 `novel_project init` 创建）。

**无需构建**：npx 直跑与全局安装都直接从 npm 拿现成产物，不 clone 源码、不 `npm run build`。
唯一需要自己构建的形态是「源码 clone」（形态 C），且仅开发者需要——普通接入用 A 或 B 即可。

## 三种安装形态

下面三种形态任选其一，`env` 一律相同（见下节 `NOVEL_FORGE_ROOT`）。

### A. npx 直跑（推荐，零安装）

```json
{
  "mcpServers": {
    "novel-forge": {
      "command": "npx",
      "args": ["-y", "dsh-novel-forge@latest"],
      "env": { "NOVEL_FORGE_ROOT": "/你的小说工作区" }
    }
  }
}
```

### B. 全局安装后常驻

```bash
npm install -g dsh-novel-forge
```

```json
{
  "mcpServers": {
    "novel-forge": {
      "command": "dsh-novel-forge-mcp",
      "args": [],
      "env": { "NOVEL_FORGE_ROOT": "/你的小说工作区" }
    }
  }
}
```

### C. 源码 clone（开发者）

```bash
git clone https://github.com/huangziyuan-general/dsh-novel-forge.git
```

```json
{
  "mcpServers": {
    "novel-forge": {
      "command": "node",
      "args": ["/path/to/dsh-novel-forge/mcp/server.mjs"],
      "env": { "NOVEL_FORGE_ROOT": "/你的小说工作区" }
    }
  }
}
```

## 分客户端接入

### Claude Code

一行命令接入（默认只进当前项目；加 `-s user` 让所有项目可用）：

```bash
claude mcp add novel-forge -e NOVEL_FORGE_ROOT=/你的小说工作区 -- npx -y dsh-novel-forge@latest
```

命令里必须带 `@latest`：npm 11 对裸包名（`npx -y dsh-novel-forge`）的直跑解析有缺陷，实测报 `command not found`、客户端侧表现为连接关闭。

### Claude Desktop

编辑配置文件（不在 `mcpServers` 里就新建该键），加入上面任一形态的 JSON，然后重启 Claude Desktop：

- macOS：`~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows：`%APPDATA%\Claude\claude_desktop_config.json`

### Cursor

`~/.cursor/mcp.json` 里加入同一份 `mcpServers` JSON（或 Settings → MCP → Add server 粘贴同样内容），重启 Cursor。

### Codex

`~/.codex/config.toml` 追加：

```toml
[mcp_servers.novel-forge]
command = "npx"
args = ["-y", "dsh-novel-forge@latest"]
env = { NOVEL_FORGE_ROOT = "/你的小说工作区" }
```

### 任意 stdio MCP 客户端

同一份 `mcpServers` JSON（`command` + `args` + `env`）。协议为 JSON-RPC 2.0 over
stdio，零第三方依赖——宿主 peer 包缺席也能启动（输出校验退化为不校验，工具本体照常）。

## NOVEL_FORGE_ROOT（务必显式设置）

| 变量 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- |
| `NOVEL_FORGE_ROOT` | GUI 客户端必填 | 小说工作区根目录（绝对路径） | 一本小说 = 工作区里的一个目录。缺省为进程 cwd；GUI 客户端（Claude Desktop / Cursor）的 cwd 不可控——不设置会落到安装目录，找不到你的书。CLI 客户端（Claude Code / Codex）在项目目录下启动时 cwd 即项目，可省，但显式设置最稳。 |
| `NOVEL_FORGE_READONLY` | 可选 | `1` = 只读 | 只读授权：读全开、写全拒（写正文/改账本/删文件/导出 fail-loud）。适合「让我查一下这本书」的客户端；检索索引在只读模式下不建不写。 |
| `NOVEL_FORGE_REQUIRE_HUMAN_APPROVE` | 可选 | `1` = 开 | 细纲批准只剩人工——MCP 通道里的模型 `novel_outline approve` / 导入补批被拒。注意：MCP 通道没有面板，开启后批准**在本通道没有入口**（等价于「模型只读规划、人工在宿主侧批准」），要么去 DSH 宿主里批，要么别开。 |
| `NOVEL_FORGE_REQUIRE_HUMAN_PROJECT` | 可选 | `1` = 开 | 项目面松动闸门锁死：阶段重置、phase 带 force（绕过入场条件）、承诺书覆盖、伏笔回收豁免证据校验——模型面全拒。与宿主内的 `requireHumanProject` 旋钮同语义（宿主内走 cordis.patch.yml，MCP 通道走这里）。 |
| `NOVEL_FORGE_STRATEGY_GATE` | 可选 | `block` / `warn` / `off` | 长线战略层门禁（写章提交链核对战略蓝图草稿/批准、卷表覆盖、节奏与复盘检查点）：`block` = 新书未批准蓝图拒写（存量降警告），`warn` = 只记警告与 major 债不拦，`off` = 不执行战略门禁。**MCP 通道缺省 `off`**（与宿主内 `strategyGate` 默认 `block` 不同，保持旧客户端行为不变）；`strategy_*` 工具动作本身不受此开关影响。 |
| `NOVEL_FORGE_MODULES` | 可选 | 如 `chapters=ro,planning=rw,quality=none` | 按模块三级权限（`rw` 读写 / `ro` 只读 / `none` 不可见）：`project,planning,settings,ledger,chapters,search,quality,library`。未写的模块不限制；`ro` 只列有只读能力的工具并拒写调用；`none` 工具不出现在列表里。写法非法启动即失败退出。 |
| `NOVEL_FORGE_BOOKS` | 可选 | 如 `书甲,书乙` | 作品范围白名单（逗号/顿号/换行分隔；不配＝全部书）。范围外的 `book` 调用被拒（`BOOK_SCOPE_DENIED`，无副作用）。 |
| `NOVEL_FORGE_MAX_RESULT_CHARS` | 可选 | 正整数 ≥ 100 | 单次工具返回文本的字符预算；超了截断并在文末标注原始字数。用于控制外部客户端的上下文占用。 |
| `NOVEL_FORGE_AUDIT_LOG` | 可选 | 文件路径 | 调用审计 JSONL：每次 `tools/call` 记工具名、脱敏参数（参数名+字符数，不记正文）、耗时、结果字符数、成功/拒绝。写不进只打 stderr，不阻断调用。 |

### 出网端点（可选；不配＝不出网）

MCP 通道没有宿主模型服务时，可以自己指定端点。两组变量互相独立，**全不配＝零出网**；
只配一半（给了 BASE/KEY 却没给 MODEL）会在**启动时**直接报错退出，不带病运行。

| 变量 | 取值 | 说明 |
| --- | --- | --- |
| `NOVEL_FORGE_API_BASE` | 如 `https://<你的端点>/v1` | BYO 直连的引擎端点根（**含版本段**，插件拼 `/chat/completions`）。旁路工序（润色/校对/打标/扩写/起草/账本抽取/一致性复核）改走它 |
| `NOVEL_FORGE_API_KEY` | 可选 | 该端点的 Bearer 凭证；本地推理服务可不配 |
| `NOVEL_FORGE_MODEL` | 如你端点上的模型名 | 引擎模型名（HTTP 传输下 model 单一来源） |
| `NOVEL_FORGE_EMBED_BASE` | 如 `https://<你的端点>/v1` | 检索向量层的嵌入端点根（插件拼 `/embeddings`）。开了它，**正文块**会被送到这个端点做向量化 |
| `NOVEL_FORGE_EMBED_KEY` | 可选 | 嵌入端点凭证 |
| `NOVEL_FORGE_EMBED_MODEL` | 嵌入模型名 | 换这个模型＝向量缓存整体失效（不会把旧模型的向量混进新模型） |

> 出网口径与副作用见 [配置文档 · 出网行为](CONFIG.md#出网行为配了端点之后什么会离开你的机器)。

## 验证

接入后在对话里说「列出小说工具」：应看到 **25 个** `novel_*` 工具；再说
「用 novel_project init 建一本测试书」，`NOVEL_FORGE_ROOT` 下出现新书目录即通。

## 能力边界

- **全功能**：写章门禁、机审、账本（事实/关系/弧线/认知/叙事契约）、伏笔、检索、导入导出、克隆、全书体检等零模型工具。
- **受限**：需要旁路模型的工具（一键润色/校对/语义拆书/档案抽取/批量起草的模型调用）在 MCP 通道返回带指引的报错——它们依赖 DSH 宿主的模型路由；提案审批、批量留痕、三路合并等面板可视化也只在 DSH 宿主内。
- **数据安全**：宿主外的 fs 后端带与宿主相同的 containment 与版本守卫语义；书稿只落在你指定的 `NOVEL_FORGE_ROOT` 下。

## 常见问题

- **启动失败（server 起不来 / 立刻退出）**：多半是 Node 版本不够（需 ≥ 22.19；缺 `node:sqlite` 时自动降级为关键词匹配，不影响其他工具）；或装到的是 1.7.2 之前的旧版本（在宿主外启动有缺陷）——`npx -y dsh-novel-forge@latest` 会拉最新，全局安装先 `npm view dsh-novel-forge version` 确认。
- **工具不显示（客户端里看不到 25 个 `novel_*`）**：改完配置必须**重启客户端**才生效；确认 server 进程在客户端的 MCP 面板/日志里是 connected；再确认 `NOVEL_FORGE_ROOT` 填了——路径不存在或不可写时 server 启动即报错，工具自然一个都列不出来。
- **路径错误（找不到书 / 找不到工作区）**：`NOVEL_FORGE_ROOT` 缺省取进程 cwd；GUI 客户端的 cwd 不可控，务必用绝对路径显式设置。确认该目录存在且当前用户对它有读写权限（权限不足时同样表现为「找不到书」）。
- **权限问题（写不了）**：书稿只落在 `NOVEL_FORGE_ROOT` 下（containment 与宿主同语义），该目录不可写时全部写入类工具报错；把路径指到你有写权限的目录即可，别用 `/` 或系统目录。
