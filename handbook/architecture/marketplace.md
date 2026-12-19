# 静态市场与发布

[架构总览](overview.md) · [待定问题](../planning/pending-decisions.md)

## 现状

[GitHub Pages](https://zhiisland.github.io/gs7-center/) 从 `ZhiIsland/gs7-center` 的 `main` 分支 `docs/` 发布。站点提供搜索和下载，设备安装由路由器管理页发起。工程手册位于 `handbook/`，不参与站点发布。

| 路径 | 用途 |
| --- | --- |
| `docs/catalog.json` | 浏览器面板目录。结构为 `schema: 1` 和 `plugins`，上限 64 KiB、100 项 |
| `docs/panels/<id>.json` | 离线面板文件，保留 `id`、`name`、`version`、`metrics`，去掉目录中的 `description`。单份上限 4 KiB，每个浏览器站点最多 20 份 |
| `docs/plugins/memcheck.sh` | 单独的设备诊断包，固件固定审核摘要，不能通过面板目录替换 |

`src/center.js` 在用户打开市场或刷新时请求目录，超时 7 秒。点击安装设备插件才下载脚本，下载与同源提交共用 10 秒预算。跨域请求省略凭据和 Referer，拒绝重定向。站点仍可见来源 IP 和浏览器发送的 Origin。市场断网时可用本地面板与离线导入。

## P0 提出的后续发布流程

只评估 [ddns-go](https://github.com/jeessy2/ddns-go) 一个新增设备服务。现有目录不接受可执行包。目前站点未分发 ddns-go。

1. 固定上游版本和 Linux ARM64 资产，记录来源、许可证、长度与可信摘要。使用 `tests/ddns_inspect.py` 在内存核对归档、路径、架构和解释器。上游同源校验文件无法独立证明发布者身份。
2. 若允许分发，保留 MIT 声明。使用不可变的版本化文件名，先验证线上文件再更新目录。设备包与面板分开描述，记录兼容机型、固件、架构、版本、大小和摘要。具体信任与分发方案待规划确认。
3. 设备依据独立可信策略校验，不能由远程目录单独授权执行。明确提示安装位置、权限与空间需求，用户确认后按[生命周期规范](plugin-system.md)安装。禁止静默自更新。
4. 撤回异常版本时停止推荐，保留可信的上一版本。目录回退不会更改已安装设备，设备端需独立验证和恢复。

## 验收

`tests/catalog.py` 检查面板目录与离线文件一致性。`tests/ui.cjs` 模拟后台安装、更新、错误包和断网。`tests/pages.cjs` 检查线上搜索、下载、窄屏和跨域读取。ddns-go 上架前另测错误架构、超限、下载中断、摘要不匹配、旧目录缓存和版本撤回，确认拒绝安装且原服务不受影响。
