# Windows 2.0.0-rc1 手动验收

仅 Windows x64；全量安装器，不适用现有轻量更新。不上官网、CDN、测试更新或正式更新通道。优先使用隔离的 Windows 测试账户。若覆盖正式版，先退出应用并备份应用数据（包括 Codex 运行时数据）；不能把降级安装视作数据回滚。

2026-11-22 核验通过：Windows `E:\harmony-work-200-rc1-20261121\release\Harmony-Work-2.0.0-rc1-x64-setup.exe`，931,421,753 字节。共享文件 SHA-256 为 `04fb5943053c3a9b660bf3701e280a9dadc408eecb28e6bb197a1d228556ae0e`，与远端构建回执一致。7 项离线载荷逐项核对通过。此人工验收包未做 Authenticode 签名，未运行交互安装。

## 快速验证

1. 拼音选词：新建会话，切到微软拼音，输入一段拼音并用 Enter 确认。选词完成后继续输入，确认对话未发送、草稿仍在；再次单独按 Enter 才发送。另测 Shift+Enter 换行和上箭头历史。
2. 现有功能：保留原有 Harmony 网关配置试发一个消息，再恢复一条历史会话。用无敏感数据的临时工作区，分别检查只读、工作区写入、工作区外权限与取消。不应为通过测试而开启完全访问。
3. Alpha Search：在“设置 → 渠道与 API”选择 DeepSeek 官方，填官方 API Key，选 `deepseek-flash`，保存后新建会话。发送“请用联网搜索查找 DeepSeek 官方 Search 和 Fetch API 文档，给出链接和一句说明。”核对时间线的搜索步骤、链接目标，以及关闭这条会话是否不影响其他会话。独立搜索按 DeepSeek 的账户规则计费，不使用 Harmony Key。

## 运行时验证

- Windows x64 运行时来自 `@openai/codex@0.171.0-win32-x64`，完整包按 npm 锁文件核对 SHA-512。安装器随附其 `bin`、`codex-path`、`codex-resources`，不在用户机器上临时下载安装。
- `scripts/probe-codex-app-server.mjs <codex.exe> 0.171.0 read-only` 在临时运行时目录验证握手和只读会话。
- `scripts/probe-codex-alpha-search.mjs <codex.exe>` 验证原生二进制与本地模拟端点的 Search、工具事件及结果传回。它不会访问官方计费接口。
- 真实官方冒烟：给测试进程设置 `DEEPSEEK_API_KEY` 后，加 `--live` 运行上一条命令。2026-11-22 确认本机与远端验收进程未配置该 Key，因此官方冒烟未执行，不能以本地模拟测试代替真实结果验收。
