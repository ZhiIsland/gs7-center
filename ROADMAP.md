# GS7 项目计划

[软件中心](https://github.com/ZhiIsland/gs7-center) 与[改版固件](https://github.com/ZhiIsland/gs7-firmware) 共用这份计划。目标机型是华硕 GS7 标准版，基线为 3.0.0.6.102_58624。在原有管理端口进入软件中心。基本网络、登录和中心入口都应能在无 U 盘、市场离线时使用。

**当前阶段 · P1 固件构建与恢复验证**　已有离线镜像，暂无可刷写的发布版本。独立测试机的原厂恢复演练和改版升级接受性仍待验证。离线开发可以并行推进。

[公开市场](https://zhiisland.github.io/gs7-center/)和[路由器后台](handbook/guide.md#浏览在线市场)都用小图标和名称。点开图标，在网站下载压缩包，在后台安装或管理。

按[剩余工作与交付条件](handbook/planning/execution.md#当前执行顺序与交付条件)推进。诊断偏好和备份、内置 DDNS-Go 可选自启、运行时间更新和回退已集成。DDNS-Go 显示启动方式和重试次数，支持[内置程序升级和回退](handbook/guide.md#更新内置程序或返回旧版)，SmartDNS 可用官方原包修复单个损坏的程序文件。内存诊断和系统运行时间已支持[手动管理 U 盘副本](handbook/reference/usb.md#诊断插件的-u-盘副本)。广告过滤和 DNS 缓存支持独立试运行。[四轮离线 DNS 恢复检查](https://github.com/ZhiIsland/gs7-firmware/blob/1d39cd6/docs/dns-integration.md#e3g-重载与同名查询恢复)发现同名请求可能延迟恢复，家庭网络暂不接管。

## 现在能用什么

[四版离线验证](https://github.com/ZhiIsland/gs7-firmware/blob/2b40bb7/docs/validation.md#p2-在线市场小图标宫格)覆盖有盘和无盘启动、插件恢复和内置 DDNS-Go 双版本切换。可从内置空间安装和运行 DDNS-Go。只有 U 盘上装了程序时，缺盘会拒绝启动并保留设置。整机开机与联网仍待实测。

- [GitHub Pages 市场](https://zhiisland.github.io/gs7-center/)提供个人面板和内存诊断的 `.tar.gz` 下载，另有[使用指南](handbook/guide.md)。面板只保存在当前浏览器。后台在线取包前会核对适用版本和上架状态，不影响本地导入。系统运行时间也提供 1.0 和 1.1 压缩包。后台随附两版，断网也可更新、修复和回退。
- 模拟管理页和隔离环境已验证一级菜单、插件弹窗、中心工具、两款诊断插件的显示设置、内存诊断安装与修复、1.0 到 1.1 升级及离线回退。详情见[插件 SDK](handbook/reference/plugin-sdk.md)。
- [DDNS-Go](handbook/guide.md#ddns-go) 已有官方包校验、HTTPS 在线和本地安装、配置、启停及卸载。Cloudflare、DNSPod 中国的单条 IPv4 更新在隔离回环环境测试过。内置和外置程序均通过 DNSPod 300 秒轮询测试，覆盖失败重试、地址不变跳过和变化后更新。可[查看公共 DNS 返回的地址](https://zhiisland.github.io/gs7-center/dns.html)。真实域名自动更新、整机安装和重启仍待测。
- [USB 插件目录和交换空间](handbook/reference/usb.md)已有手动管理入口，完成了模拟和 [ARM64 虚拟机检查](https://github.com/ZhiIsland/gs7-firmware/blob/f3087bb/docs/validation.md)。可在后台登记符合要求的空白专用盘，之后点击「查找 U 盘」选择。DDNS-Go 可查看设置是否已保存，运行时自动刷新更新状态，查询直接复用现有服务，减少后台进程启动次数。四版断网虚拟机在有盘和无盘环境合计通过 [768 次运行状态查询](https://github.com/ZhiIsland/gs7-firmware/blob/19d08b9/docs/validation.md#p9-07-ddns-go-空闲等待)。DDNS-Go 空闲时改为等待通知，域名检查周期不变。可在线或用本地压缩包直接安装到 U 盘，在内置空间仅保存配置。也可从内置导出。导出并校验后可单独卸载内置程序，模拟 UBIFS 可用空间增加约 4.85 MiB。支持直装的版本无需回迁即可修改配置。没有自动迁移插件或开机启用交换区。**活动交换区所在的盘严禁拔出。**
- 复用基线可批量构建标准、紧凑布局及各自关闭 UU 的版本。四个样本通过离线回读和虚拟机分项检查。中心 1e5805c 的紧凑关闭 UU 版比同批标准保留版小 165,204 字节，设备启动、校时和性能仍待测。

## 接下来的优先级

[逐项查看开发与验收清单](handbook/planning/execution.md)。先让多个插件共用压缩包安装和失败恢复，再接入后台与市场。广告过滤、SmartDNS、存储保护和固件检查并行验证。实机操作单独记录。

| 顺序 | 可并行推进的开发 | 如何验收 |
|---|---|---|
| 已集成，待实机验证 | P7-11 通过 HTTPS 后台安装 DDNS-Go，全程无需 SSH。P9-03 在固件仓做可选的 UU 游戏加速精简 | 分别验证错包与中断可恢复、安装后保持停止，以及精简前后的文件差异、菜单、时间同步和恢复原版构建 |
| [SDK v2](handbook/reference/plugin-sdk.md) 支持五种插件的离线包，已验证分开安装、修复和版本恢复 | P3–P5 让多个审核插件共用安装包、配置、日志、启停和更新流程。常驻服务按插件选择是否自启 | 两个不同插件独立升级、回退和卸载，故障互不影响。市场离线仍能管理本地插件，敏感配置不进入日志 |
| DDNS-Go 外置迁移已通过虚拟机验证 | P6 按插件选择外置存储池、迁移、备份和恢复。P7 逐项评估实用插件。P8 已[比对虚拟内存和 USB2JFFS 的 MTK 发行包与 HND 源码](COMPATIBILITY.md)，依赖和许可仍限制直接安装 | 无盘时跳过依赖该盘的实例。迁移中断可恢复原目录，内置 JFFS 保持原挂载。逐包公布依赖、许可与支持范围 |
| 持续测量，收益待证实 | 后台刷新时共用一次内置容量读数。P9 对照 MTK 硬件加速、内存压力和系统精简方案。提供[网络和内存中文简报](https://github.com/ZhiIsland/gs7-firmware/blob/a679d73/docs/benchmark.md#直接看中文结果) | 在相同固件基线和负载下复测吞吐、时延、温度、内存和稳定性，逐项提供撤销方法。只读镜像缩小不会增加 JFFS 容量 |

### 实用插件清单

| 功能 | 当前边界与后续工作 |
|---|---|
| DDNS-Go | 在线市场与中心工具均可打开设置，按服务商显示令牌申请提示。内置程序可选开机自启，默认关闭。已验证[异常退出后最多两次重启](handbook/reference/build.md#p7-15-异常退出后继续更新)，模拟服务商收到新的地址。复核设备下载、本地上传、卸载与测试域名更新 |
| 系统监控、流量统计 | 已有 CPU 与内存面板，可按接口查看实时收发速度，待实测硬件加速对计数的影响 |
| USB 存储管理、虚拟内存 | 选盘后可检查虚拟内存是否在用，已有文件自动识别大小。DDNS-Go 支持在线或用本地压缩包直接安装到 U 盘、手动导出、校验、外置启动、回迁和移除，待实机验证 |
| 配置备份与恢复 | 开发版可将五个内置插件开关、诊断显示设置和个人面板保存为一个 .tar.gz 文件。恢复前分别预览和确认，已有面板保留当前版本。[四版无盘恢复](https://github.com/ZhiIsland/gs7-firmware/blob/a679d73/docs/validation.md#p6-09-无盘恢复内置开关)通过虚拟机验证。仅备份中心设置，排除 DDNS-Go 配置、凭据和 U 盘文件。待实机验收 |
| [广告过滤](plugins/adguardhome/README.md)和 [SmartDNS 缓存](plugins/smartdns/README.md) | 已在隔离环境测试压缩包安装、拦截、缓存、故障回退和卸载。开发版支持手动安装、检查、试运行和卸载 SmartDNS，可在中心工具中[管理过滤名单和试运行](plugins/smartdns/README.md#在中心工具里试用广告过滤)。仅测试拦截和放行，不接管家庭网络解析 |
| 网络测速、定时任务 | 已接入局域网下载测速和每日只读检查。可随时取消测速，计划默认关闭，待实机核对 |

## 实机与发布

1. **P1 先验证能恢复。** 离线核对页面会列出本次尚未匹配的原厂材料，重复文件只算一项。 本地新卷和 [GitHub Actions](https://github.com/ZhiIsland/gs7-firmware/actions/runs/50503831042) 已独立编译集成。[镜像差异](https://github.com/ZhiIsland/gs7-firmware/blob/main/docs/validation.md)及[官方恢复文件](https://github.com/ZhiIsland/gs7-firmware/blob/main/docs/recovery.md)已有核对记录。可下载[离线核对页面](https://github.com/ZhiIsland/gs7-firmware/blob/19d08b9/docs/recovery.html)用浏览器排除误选的改版文件。先在独立测试机验证原厂恢复与升级条件。
2. **P2–P9 按功能复测。** 验证原厂登录与退出、手机和桌面操作、插件故障、无盘冷启动、真实 DNS 结果与性能。模拟结果和离线镜像不能代替实机记录。
3. **P10 复验发布候选。** 对应两仓提交、镜像摘要、恢复说明和许可审查均齐备后再决定是否发布。暂无发布日期。

[工程路线图](handbook/planning/roadmap.md) · [待定问题](handbook/planning/pending-decisions.md) · [实机测试清单](handbook/planning/pending-manual-tests.md) · [提出需求](https://github.com/ZhiIsland/gs7-center/issues)
