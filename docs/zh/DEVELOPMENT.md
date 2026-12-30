> 本文从 [主 README](../../README.md) 拆出。

## 开发与测试

```bash
npm run setup-dev   # 把 DSH checkout 的宿主 SDK 真包 symlink 进本地 node_modules
npm run build       # src/client/ → lib/client.js（改客户端源码后必须跑；npm test 会自动跑）
npm run audit       # 静态自检：① 调用了但没导入/声明 ② 孤儿 dataset.X 读取（npm test 前置也跑）
npm run preview     # 生成可交互 UI 预览 preview/forge-ui.html（内联真产物 + 宿主真 token，离线可开）
npm test            # node --test 全量用例（纯逻辑单测 + 假 fs 全链路冒烟 + REST 行为测试 + 真校验器输出契约 + headless 行为测试；条数见顶部 tests 徽章）
node scripts/demo.mjs   # 端到端演示：init→细纲→写章→账本→扫描→提案 全流程
npm run verify-release  # 发布验收：版本四落点/产物/清单/CHANGELOG/静态审计/隐私扫描/样例库（加 -- --tests 附跑全量测试）
npm run migrate-legacy -- <工作区根>           # 旧数据迁移 dry-run（加 -- --apply 才落盘；每本先备份到 .novel/legacy-backup-*.json）
```

合成样例库在 `samples/`（详见 `samples/README.md`）：`test/samples-library.test.mjs` 用真实工具链
加载样例并跑一致性/简报/机审/质量体检，防止样例与门禁口径漂移。

开发约定（纯逻辑与 io 分离、output.schema 逐字段一致、peerDependencies、客户端源码/产物分离、
面板入口三步契约等）见 [AGENTS.md](../../AGENTS.md)。

---

[← 返回主 README](../../README.md)
