<div align="center">

<img src="src-tauri/icons/icon.png" width="128" height="128" alt="Harmony Work Logo">

# Harmony Work

**让 AI 不只回答问题，还能在项目、文档、创作、工具与 IM 会话中完成工作。**

[![Version](https://img.shields.io/badge/source-2.2.1-7654E8?style=flat-square)](https://www.harmonywork.com.cn/)
[![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?style=flat-square&logo=windows11&logoColor=white)](#windows-安装)
[![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon-000000?style=flat-square&logo=apple&logoColor=white)](#macos-正式版)
[![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white)](https://tauri.app/)
[![React](https://img.shields.io/badge/React-18-149ECA?style=flat-square&logo=react&logoColor=white)](https://react.dev/)
[![Rust](https://img.shields.io/badge/Rust-stable-000000?style=flat-square&logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg?style=flat-square)](LICENSE)
[![Codex](https://img.shields.io/badge/Agent-Codex%20Harness-111111?style=flat-square)](https://github.com/openai/codex)

[下载 Windows 版](https://www.harmonywork.com.cn/workbuddy#download) · [下载 macOS 版](https://download.harmonywatch.cn/releases/Harmony-Work-2.2.1-macos-arm64-offline.dmg) · [功能概览](#功能概览) · [Windows 安装](#windows-安装) · [macOS 正式版](#macos-正式版) · [源码构建](#从源码构建) · [常见问题](#常见问题)

</div>

---

## 项目简介

Harmony Work 是一款桌面 AI Agent 工作台，提供 Windows 稳定版和 Apple Silicon Mac 正式版。它将对话、项目、任务、文件、长期记忆、技能、创作工具、办公文档和即时通讯整合到同一套工作流中，让模型能够理解目标、调用工具、请求批准、持续执行并交付可下载的成果。

主会话由 **Codex app-server** 驱动，无人值守任务通过 **Codex exec** 执行；Harvis、Office、技能、记忆、IM、交互确认与任务规划等业务能力由独立的 **WorkBuddy MCP Host** 提供。界面继续负责项目与会话管理、Todo、活动记录、权限审批和成果展示。

产品名为 **Harmony Work**，对话中的助手仍称为 **小亨**。首次使用时，请先设置模型、工作区和文件访问权限；授权范围会影响 Agent 能访问的本机资源。

## 功能概览

| 能力 | 说明 |
| --- | --- |
| **Agent 对话工作台** | 支持流式回复、附件、模型切换、Todo、工具活动、权限审批、成果卡片和任务中断。 |
| **项目与会话** | 按项目目录组织会话，保存上下文、工作区、文件引用和 Codex Thread 映射。 |
| **手机与桌面协作** | 同一账号扫码配对手机与桌面客户端，同步手机会话并承接远程任务。Mac 1.1.2 内部版使用 AppKit 配对窗口。 |
| **任务规划与交互确认** | 复杂多步骤任务自动呈现中文阶段规划卡片（支持 `update_task_plan` MCP 工具及 ≥3 步自动归类）；支持执行中插话引导与 `ask_user` 方案确认卡片。 |
| **Harvis AI 创作** | 提供账号级统一图片、音乐与视频创作队列，支持会话内 AI 生图与本地附件图生图（大图自动压缩）、动画进度条卡片实时百分比同步、步骤中文化提示与成品预览下载。 |
| **Office 成果生成** | 通过 Artifact Runtime 创建并验证 Word、PowerPoint 和 Excel 文件，生成后直接进入成果区。 |
| **技能与 MCP** | 浏览多个技能市场渠道，查看已安装版本、下载与安装进度，并可更新、打开目录或卸载技能。 |
| **长期记忆** | 记忆页面集成于设置，支持私密与企微群聊共享分层、语义向量检索与对话后自动整理（Dream），并可手动增删改查与一键补建向量索引。 |
| **素材库与数据看板** | 登录后浏览、筛选和预览素材，将文件暂存到会话，或基于看板数据新建分析任务。 |
| **腕表如诗内容看板** | 获授权的营销用户可查看拍摄素材、检索型号与共享档案；支持流式视频、毛玻璃档案弹层、阶段进度和统一断点上传任务。 |
| **个人设置云同步** | 登录后可按类别选择加密备份或恢复设置与记忆记录；记忆按逻辑记录同步，不上传本地数据库和向量索引。本机路径和 IM 凭据不迁移。 |
| **IM 渠道** | 支持企业微信智能机器人长连接（含群聊工作分身并发响应与工作记忆隔离）和个人微信 iLink，每渠道独立会话并支持 `/new` 重置上下文。 |
| **自动化与桌面工具** | 支持定时任务、文件操作、Shell、浏览器控制和 Windows UI 自动化。 |

## 运行架构

```mermaid
flowchart LR
    UI[React / Tauri Desktop UI]
    HOST[WorkBuddy Application Host]
    APP[Codex app-server]
    EXEC[Codex exec]
    MCP[WorkBuddy MCP Host]
    TOOLS[Harvis / Office / Skills / Memory]
    BIZ[IM / AskUser / Marketing / Automation]

    UI -->|Tauri IPC| HOST
    HOST -->|交互式会话| APP
    HOST -->|IM、定时与后台任务| EXEC
    APP -->|MCP| MCP
    EXEC -->|MCP| MCP
    MCP --> TOOLS
    MCP --> BIZ
```

- **Codex app-server**：管理交互式线程、上下文、计划、工具调用、审批和增量事件。
- **Codex exec**：运行 IM、定时任务和其他无头任务。
- **WorkBuddy Application Host**：管理桌面窗口、用户、项目、会话索引、权限 UI 和成果索引。
- **WorkBuddy MCP Host**：向 Agent 提供业务工具，不维护第二套 Agent Loop。

## Windows 安装

### 系统要求

- Windows 10 或 Windows 11 x64，推荐使用最新 Windows 11。
- 通过全量安装包安装时，离线 WebView2 Runtime 已内置，无需另行下载。
- 可访问所选模型服务的网络，以及对应供应商的 API Key。
- 若使用 Office 桌面控制能力，需要安装 Microsoft Office。
- 若使用企业微信企业能力，安装包已包含 WeCom CLI，但仍需用当前 Windows 账户完成官方授权。

### 全量离线安装包

正式发布的全量包使用 WPF 安装界面，内置 Tauri 应用、离线 WebView2、Node.js、Python 嵌入式运行时、PortableGit、WeCom CLI、浏览器与桌面自动化组件，以及 Harmony Cut 的 Python 依赖。私有运行时不会覆盖系统环境；Python 无须通过系统 MSI 安装。企业微信授权、账号登录和模型 API Key 仍需由用户自行配置。

当前源码版本为 `2.2.1`，Windows 与 macOS 同步发布正式版（Windows 提供全量离线包与兼容 `2.0.0` 运行时基线的轻量更新包，macOS 提供 Apple Silicon 离线 DMG 与在线更新包）。构建产物与独立深度卸载器不纳入 Git 仓库。

本版重点升级 Harvis AI 创作体验，新增会话内 AI 生图/本地附件图生图（支持大图自动压缩防 413）、动画进度条卡片与中转站实时百分比同步、Harvis 执行步骤中文化提示，以及账号级 Harvis 统一模型与创作队列管理，并同步完善技能市场与 Windows/macOS 双端纯白浅色工作台体验。

### 1. 下载安装包

从 [Harmony Work 官网](https://www.harmonywork.com.cn/workbuddy#download) 下载 Windows x64 安装包。官网入口会跳转至腾讯云 CDN，当前文件为：

- [2.2.1 正式版全量离线安装包](https://download.harmonywatch.cn/releases/Harmony-Work-2.2.1-x64-setup.exe)（933,826,097 字节，SHA-256 `a274dbad8fd8dbbb50e0d61ce9bcf84b091dc0e1045318bdcb310fd4c1862e0c`）：首次安装或运行环境不完整时使用。
- [2.2.1 正式版轻量更新包](https://download.harmonywatch.cn/releases/Harmony-Work-2.2.1-x64-light.exe)（19,811,657 字节，SHA-256 `f738bf0304a5bf963cffdf1135dc7826499793c5fb531e82efdae1c35a0a3608`）：需要已有兼容的 Windows 完整安装，复用已安装的运行环境；旧版客户端也可直接通过正式通道在线更新。

需要核对文件完整性时，在安装包所在目录运行：

```powershell
Get-FileHash .\Harmony-Work-<version>-x64-setup.exe -Algorithm SHA256
```

文件摘要以官网对应版本的发布信息为准，不要用源码版本号推断官网安装包版本。

### 2. 运行安装程序

双击安装包并按提示完成安装。安装包可能尚未包含受信任的 Windows 代码签名，因此 SmartScreen 或智能应用控制可能显示“未知发布者”。请只从官网获取安装包并核对 SHA-256；受企业策略限制的设备应由管理员核准，不建议关闭系统安全防护。

### 3. 运行环境

使用全量离线安装包时，安装阶段已经部署以下私有运行时：

1. Node.js
2. Python 与 Harmony Cut 依赖
3. PortableGit
4. WeCom CLI

运行时位于 `%LOCALAPPDATA%\Harmony\WorkBuddy\runtime`，不会修改系统 PATH，也不会覆盖电脑上已有的开发环境。更新时会检查已安装组件，仅补装缺失或版本不匹配的载荷。

### 4. 登录或跳过

- **登录**：解锁线上营销工作台、素材库、数据看板、技能市场和团队协作等高阶模块。
- **注册**：打开线上注册页面。新账号需要管理员审批后才能登录高阶模块。
- **跳过**：直接进入基础对话功能，之后可以从左下角账户菜单再次登录。

首次成功登录后，若账号已有个人设置备份，应用会询问是否恢复；没有备份时可选择加密备份当前设置。之后可在“设置 → 我的云端配置”中按类别选择 AI 提供商与模型、视觉模型、Agent 运行偏好、工具偏好、交互与安全策略，以及长期记忆进行上传与恢复。记忆同步传输加密的逻辑记录，不上传整个本地数据库；工作区、会话、MCP、SSH 与 IM 渠道凭据始终保留在当前设备。

### 5. 配置模型

首次配置页面提供供应商指引、API Key 输入、模型列表获取、默认模型和启用模型选择。

当前 Codex 主执行链路重点验证：

- OpenAI Responses API
- DeepSeek Responses API
- Harmony 内部网关（Responses）

设置界面还提供 Anthropic、通义千问、MiniMax、智谱 GLM、Kimi、SiliconFlow、Harmony 和自定义 OpenAI 兼容接口。实际可用性取决于供应商是否兼容当前 Codex Responses 执行协议。

**Harmony 内部网关（公司统一计费）**：选择「Harmony-亨吉利」后，Base URL 默认为 `https://api.harmonywatch.cn/v1`，填入门户「我的控制台」中生成的 Harmony API Key 即可调用。用量由网关按个人 Key 统计。

门户入口为 `https://portal.harmonywatch.cn`，技能市场为 `https://market.harmonywatch.cn`。升级时会自动迁移已知旧公网端口地址（8090、8787、13001）；局域网与自定义服务地址保持不变，无需重新填写 API Key。

推荐配置流程：

1. 选择 AI 供应商。
2. 按页面链接创建并填写 API Key。
3. 点击“获取模型列表”。
4. 选择启动/默认模型。
5. 勾选允许在会话底部切换的模型。
6. 选择工作区目录和会话权限策略。

在“设置 → 渠道与 API”配置 Harmony 时，可获取可用模型列表，并从下拉框选择向量模型；也可以不指定模型，仅使用关键词检索。原选择已不可用时会提示重新选择。向量服务故障不会阻止记忆写入，检索会回退到关键词匹配。

API Key 和 IM 密钥在写入本地设置前使用 ChaCha20-Poly1305 加密。模型请求会发送到用户选择的模型服务，请根据业务的数据安全要求配置供应商和权限模式。

## 常用配置

### 会话权限

小亨提供不同的执行权限级别。需要修改文件、运行 Shell 或控制桌面时，Agent 会遵循当前会话权限并在必要时弹出批准请求。建议日常使用“请求批准”，只在可信任务中开启“完全访问”。

### 企业微信

1. 在企业微信中创建智能机器人，选择 API 模式并启用长连接。
2. 在“设置 → IM 渠道 → 企业微信”填写 Bot ID 和 Secret。
3. 保存后点击“连接渠道”。
4. 如需通讯录、消息、文档、会议、日程和待办能力，再执行：

```powershell
%LOCALAPPDATA%\Harmony\WorkBuddy\runtime\wecom\wecom-cli.cmd auth init
```

旧版 CLI 使用：

```powershell
%LOCALAPPDATA%\Harmony\WorkBuddy\runtime\wecom\wecom-cli.cmd init
```

### 个人微信 iLink

1. 在“设置 → IM 渠道 → 微信”启用通道。
2. 保存设置并点击“连接渠道”。
3. 点击“绑定微信”，使用手机微信扫描二维码并确认授权。

绑定完成后，微信消息会关联到 WorkBuddy 的 IM 项目会话。

### 长期记忆与卸载

长期记忆以 Harmony Work 本地数据库为准。记忆页面、手动或定期整理、Agent 的记忆工具使用同一批记录；`self-improvement-codex` 技能也按这套记录读写，不另建记忆文件。该技能可从 Harmony 技能市场安装，但技能包不等同于自动触发机制；安装后仍需在客户端验证调用。

普通卸载会保留用户数据。全量安装包内置深度卸载器，可从开始菜单的“卸载 Harmony Work”启动；构建机 `release/full/` 也提供独立卸载器。选择深度清理后会删除应用数据和已安装技能，但保留用户选定的工作区及共享运行环境。已有数据库中无法可靠区分来源的旧记录不会在升级时被自动删除；如需验证全新安装，应先完成深度卸载，并在重装登录时不要恢复云端数据。

## 从源码构建

### 获取源码

本仓库公开提供源码，项目原创代码采用 [MIT 许可证](LICENSE)。可以直接克隆后按以下步骤构建：

```powershell
git clone https://github.com/yu536686/harmony-work.git
cd harmony-work
git switch main
```

### 一键准备并构建

在 Windows 11 管理员 PowerShell 中运行：

```powershell
Set-ExecutionPolicy -Scope Process Bypass
.\scripts\bootstrap-windows.ps1
```

脚本会检查 Node.js、Rust MSVC 工具链和 Visual Studio C++ Build Tools，并准备构建依赖。开发环境的安装与产品全量离线安装包是两条不同流程。

### 已有开发环境

环境要求：

- Git
- Node.js 22 或更高版本
- Rust stable MSVC toolchain
- Visual Studio 2022 Build Tools，包含“使用 C++ 的桌面开发”工作负载

执行：

```powershell
npm ci
npm test
npm run build
cargo test --manifest-path src-tauri\Cargo.toml --workspace
npm run tauri build -- --target x86_64-pc-windows-msvc --bundles nsis,msi
```

Tauri 内层安装包位于：

```text
target\x86_64-pc-windows-msvc\release\bundle\nsis\
target\x86_64-pc-windows-msvc\release\bundle\msi\
```

## 全量安装包构建

在 Windows 构建机上、完成依赖安装后执行：

```powershell
.\scripts\build-full-installer.ps1
```

脚本校验离线载荷、构建 Tauri NSIS 内层安装包，再生成 WPF 外层安装器。最终文件位于 `release\full\Harmony-Work-<version>-x64-setup.exe`。构建与安装细节见 [安装器说明](installer/README.md)。运行时载荷和打包产物不提交到 Git。

## macOS 正式版

### 2.2.1 正式版

`2.2.1` 正式版在保持原生 Liquid Glass 侧边栏、纯白浅色主画布和 AppKit 外壳的基础上，全面同步 Windows `2.2.1` 的 Harvis 统一账号创作队列、会话内 AI 生图与本地附件图生图、动画进度条卡片实时百分比同步、Harvis 步骤中文化展示及技能市场管理能力。

离线载荷包含 Node.js 24.18.0、Git 2.54.0、Python 3.12.12、WeCom CLI 0.1.9、FFmpeg 和 Harmony Cut 所需的锁定 Python 依赖，不覆盖系统环境。手机配对、模型服务和企业微信仍需要用户账号或官方授权，不代表这些云服务可离线使用。

官网和腾讯云 CDN 已发布 `2.2.1` 正式离线 DMG 及在线更新清单（`updates/macos/aarch64/stable.json`）。在线更新流程在本地校验应用归档、可信下载域名与 Ed25519 minisign 签名，并在异常时支持应用包回滚。

### 正式离线包

macOS 版目前提供 Apple Silicon（arm64）安装包，最低系统版本为 macOS 13.5，暂不支持 Intel Mac。

从 [Harmony Work 官网下载 macOS 版](https://www.harmonywork.com.cn/workbuddy#download)，或直接从 [腾讯云 CDN 下载](https://download.harmonywatch.cn/releases/Harmony-Work-2.2.1-macos-arm64-offline.dmg)。当前文件为 `Harmony-Work-2.2.1-macos-arm64-offline.dmg`，大小为 662,751,470 字节（632.0 MB），SHA-256：

```text
2fc08e75cdaf17b59df1fa9cb78683f8a10c170054806d8080a5938d8745adca
```

该安装包尚未进行 Apple Developer ID 签名和公证。首次打开时，macOS 可能提示无法验证开发者；请先确认文件来自 Harmony Work 官网并核对 SHA-256，再按组织的设备安全策略决定是否运行。不要为安装此应用关闭 Gatekeeper。

桌面操控首次使用时，需要用户在“系统设置 → 隐私与安全性”中授予辅助功能和屏幕录制权限；安装包不能代为授权。

此 Mac 包将 Git 2.54.0、完整 Node.js/npm 24.18.0、Python/pip 3.12.12 和 WeCom CLI 0.1.9 放在应用自身的资源目录中；首次向导只检查这些程序，不要求用户访问 GitHub、npm 或 Python 下载站点。企业微信授权及实际线上服务仍需网络。

构建机需要 Node.js `v24.18.0`、Rust stable、Xcode Command Line Tools、`uv` 管理的 Python 3.12.12，以及首次获取锁定载荷和 npm/Cargo 依赖所需的网络。不要在 Windows 共用的 `node_modules` 中直接执行 macOS 的 `npm ci`；先使用独立的 Mac 检出目录。Mac 构建脚本校验离线包的 SHA-256，并把依赖仅放入 Mac 专属 Tauri 资源，不改 Windows 安装载荷。包内还附带与内置 Git 二进制对应的源码归档及许可证。

```sh
npm ci
npm test
./scripts/build-mac.sh
```

脚本使用 Mac 专属 Tauri 配置，不执行 Windows FlaUI/安装器暂存。生成的 `.app` 和 `.dmg` 位于脚本输出的 Cargo target 目录。构建后可运行 `zsh scripts/verify-macos-offline-bundle.sh "<Harmony Work.app 的完整路径>"`，在不使用用户 PATH 中运行时的条件下验证包内版本和可执行路径。

## 项目结构

```text
harmony-work/
├─ src/                              React 桌面界面与状态管理
├─ src-tauri/                        Tauri / Rust 应用宿主
│  └─ workbuddy-mcp-host/            WorkBuddy 业务 MCP Host
├─ artifact-runtime/                 Word、PowerPoint、Excel 成果运行时
├─ installer/                        Windows 全量离线安装器与运行时版本锁
├─ scripts/                          环境准备、Sidecar 暂存与构建脚本
└─ docs/                             设计与实施记录
```

## 开源与贡献

欢迎通过 [GitHub Issues](https://github.com/yu536686/harmony-work/issues) 报告问题、提出改进建议，或提交 Pull Request。报告问题时请提供系统与客户端版本、复现步骤、预期和实际行为，以及脱敏后的日志；请勿提交 API Key、账号凭据或用户业务数据。

提交 Pull Request 前，请说明改动目的和验证结果，并根据改动范围运行下方“开发验证”中的检查。Windows 与 macOS 的适配状态不同，涉及平台功能时请注明实际验证的平台。贡献者应确保有权提交相关内容；提交贡献即表示同意按本项目 MIT 许可证许可该贡献，第三方内容须保留原有许可与来源说明。

## 许可证与第三方组件

本项目原创代码与文档采用 [MIT 许可证](LICENSE)，允许使用、复制、修改和商业分发，分发时须保留版权与许可声明。

第三方源码、依赖和随安装包分发的运行环境保留各自的版权与许可，不因本项目采用 MIT 而改变。已知组件与现有声明入口见 [第三方说明](THIRD_PARTY_NOTICES.md)。Harmony Work 的名称、Logo 和商标不因代码许可而获得商标使用授权。在线服务、第三方 API 和账号访问仍须遵守相应服务条款。

## 开发验证

提交前至少执行：

```powershell
npm test
npm run build:web
cargo fmt --manifest-path src-tauri\Cargo.toml --check
cargo clippy --manifest-path src-tauri\Cargo.toml --workspace -- -D warnings
cargo test --manifest-path src-tauri\Cargo.toml --workspace
```

涉及 Codex Sidecar、MCP Host 或 Office Artifact Runtime 时，还应执行：

```powershell
npm run test:codex-sdk
npm run test:codex-sidecar
npm run test:mcp-host
npm run test:artifact-runtime
```

## 常见问题

<details>
<summary><strong>安装程序被 Windows 标记为未知发布者</strong></summary>

安装包可能尚未完成 Windows 代码签名。请确认文件来自官网并核对 SHA-256。若设备启用了禁止未知应用的企业安全策略，请由管理员完成软件白名单或使用已签名的内部发行包，不建议关闭系统级安全保护。

</details>

<details>
<summary><strong>无法获取模型列表或发送消息</strong></summary>

检查 API Key、Base URL、模型 ID 和网络代理。主 Agent 需要兼容 Responses API 的模型服务；自定义兼容接口若只支持 Chat Completions，可能无法用于当前 Codex 主执行链路。

</details>

<details>
<summary><strong>WeCom CLI 已初始化，但应用仍显示未授权</strong></summary>

在安装应用的同一 Windows 账户下通过内置 WeCom CLI 完成 `auth init`，确认命令返回已授权状态，然后重启 Harmony Work 并重新测试。旧版 CLI 才使用 `wecom-cli init`。

</details>

<details>
<summary><strong>首次启动无法通过环境检测</strong></summary>

完成安装后先点击“重新检测”。如私有运行时缺失，请重新运行官网下载的全量安装包；它会检查并补装缺失组件，无须手动修改系统 `PATH`。

</details>

<details>
<summary><strong>构建时提示缺少 Codex 或 WorkBuddy MCP Host 资源</strong></summary>

先执行 `npm ci` 和 `npm run build`。构建脚本会从固定版本的 `@openai/codex-sdk` 暂存 Codex Sidecar，并编译、暂存 WorkBuddy MCP Host。

</details>

## 版本与反馈

- 当前源码版本：`2.2.1`；公开安装包版本以 [官网](https://www.harmonywork.com.cn/workbuddy#download) 为准。
- 问题反馈：[GitHub Issues](https://github.com/yu536686/harmony-work/issues)

---

<div align="center">

**Harmony Work · Codex-powered desktop AI work assistant**

</div>
