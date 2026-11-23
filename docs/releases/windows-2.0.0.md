# Windows 2.0.0 正式版

2026-11-23 发布 Windows x64 全量离线安装包。[官网产品页](https://harmonywork.com.cn/workbuddy#download)和 [CDN 下载](https://download.harmonywatch.cn/releases/Harmony-Work-2.0.0-x64-setup.exe)均已验证。

- 构建产物：`E:\harmony-work-200-stable\release\Harmony-Work-2.0.0-x64-setup.exe`。
- 大小：931,380,785 字节。SHA-256：`9940f7a02161a0a53b9d1fc16ee65203a1aa79968b89fca4f6337659e8e21092`。
- EXE 文件版本为 `2.0.0`，内置 Codex `0.171.0`。未使用 Authenticode 签名，Windows 可能提示未知发布者。
- 腾讯云源站和 CDN 整包与构建产物一致。官网两个域名的首页、产品页、直接下载和下载会话均指向该 CDN 文件。未发布轻量包，Mac 下载未变更。

## Windows 正式更新通道

- [正式清单](https://download.harmonywatch.cn/updates/windows/x86_64/stable.json) 已发布 `2.0.0`，指向[全量更新安装器](https://download.harmonywatch.cn/releases/Harmony-Work-2.0.0-x64-full-update-r2.exe)，931,388,977 字节。SHA-256：`13bfcc32b8dd8be6339f838634435cb5517d2a48b7b482ef44c0800358eadeb8`。
- 更新包与官网安装器使用相同的离线载荷，额外支持旧客户端的预检、原目录覆盖与启动交接。已通过客户端更新验签和单字节篡改拒绝检查；该签名不是 Windows Authenticode 签名。
- 实际验证 `1.1.5 → 2.0.0`，Codex `0.156.1 → 0.171.0`。带连续空格的安装路径、自启设置、应用数据和工作区测试文件均保留。测试使用构建账户的临时数据，未覆盖用户日常安装。
- 已确认腾讯云源站、CDN 和实际测试包的整包哈希相同。仅更新 Windows 正式通道；Windows 测试通道、Mac 通道和官网原安装包保持不变。

## 本次交互验收

1. 右键会话中的本地文件链接。验证默认打开、「打开方式」选择系统应用和在资源管理器定位。
2. 在会话交付卡片及右侧成果列表分别打开下拉菜单和右键菜单。确认两处都有系统打开和定位文件选项。
3. 右键会话标题，验证重命名、移动项目、置顶、标记未读和删除确认。移动项目只改会话归属及后续工作目录，不搬动磁盘文件。
4. 在成果预览标题栏打开「分享文件」，验证复制文件后可在资源管理器粘贴，也可以另存一份或复制路径。

发布前通过 Windows 编译、433 项前端测试、41 项合约测试、46 项 MCP 测试和 17 项运行时打包测试。Windows 安装器内容、7 项离线载荷、Codex 握手、菜单布局及命令路由已核对；未在真实桌面交互运行全量安装向导、系统应用选择框或粘贴文件。
