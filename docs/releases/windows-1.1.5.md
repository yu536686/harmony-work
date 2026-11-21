# Windows 1.1.5 正式发布

基于 Windows 1.1.4 发布基线 `f4ca2dd`。本版包含腕表如诗素材上传和图片查询权限修复，以及 Windows 更新器空闲误判、滞留任务和重试重复下载的修复。轻量包不替换外部运行环境。

## 发布清单

- [x] Windows 主程序、安装器、卸载器和轻量包版本统一；依赖锁仅变更应用版本。
- [x] 前端、构建契约、轻量兼容性与 Windows 生产编译。构建目录 `E:\harmony-work-115-stable`。
- [x] 完成两包载荷和完整性核对、轻量更新验签、COS 和 CDN 整包回下载。
- [x] 切换官网 Windows 发布记录和正式更新通道，验证下载入口；保留测试通道、Mac 更新通道和旧版本产物。
- [x] Mac 1.1.4 独立重建，包含素材上传修复，官网和 CDN 下载已上线。仅 ad-hoc 签名，未经 Apple 公证。

正式发布取证与回退记录保存在 `release/verification/windows-1.1.5/`。未覆盖当前用户安装，也不将编译、验签或载荷校验视为真实交互安装验收。

## 安装包

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `Harmony-Work-1.1.5-x64-setup.exe` | 795024945 | `ece403fce94e0fd757e139a7308476d3dee1bb949b889ab895a9732f8e41d1eb` |
| `Harmony-Work-1.1.5-x64-light.exe` | 18793574 | `e7228bf86d3568d9c7516528c4a9c0d189f6f7db26b146853e1716a166d44698` |

全量包的嵌入式 Python 已从固定离线缓存重新生成并通过导入检查，未更改锁定依赖。轻量包应用依赖与 1.1.4 正式包一致，并保留标准/嵌入式 Python 两套兼容清单；更新签名通过验证，篡改文件被拒绝。该签名用于客户端更新，不是 Windows Authenticode。

## 线上结果与回退

- 2026-11-10：官网 Windows 发布 ID `e926f5b3-79e0-41cd-a1e8-f78e912288f0`；前一版本 `3df98503-cf7f-4021-8268-4ed44a3b2069`。主域和 www 均通过首页、产品页、直接跳转、会话下载与 CDN Range 验证。
- [Windows 正式更新清单](https://download.harmonywatch.cn/updates/windows/x86_64/stable.json) 已读回 `1.1.5`。Windows 测试通道仍为 `1.1.5-rc1`，Mac 在线更新清单未修改。
- [Windows 全量包](https://download.harmonywatch.cn/releases/Harmony-Work-1.1.5-x64-setup.exe) · [Windows 轻量包](https://download.harmonywatch.cn/releases/Harmony-Work-1.1.5-x64-light.exe) · [Mac 1.1.4 离线包](https://download.harmonywatch.cn/releases/Harmony-Work-1.1.4-macos-arm64-offline.dmg)。
- 发布前清单及官网旧记录分别保存在 `feeds-before.json`、`website-before.json`；回退时只恢复官网旧记录及 Windows stable 清单，条件更新需检查当前 ETag，不覆盖新旧安装包。
