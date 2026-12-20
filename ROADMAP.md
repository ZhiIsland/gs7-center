# GS7 项目计划

[软件中心](https://github.com/ZhiIsland/gs7-center) 与[改版固件](https://github.com/ZhiIsland/gs7-firmware) 共用这份计划。目标机型是华硕 GS7 标准版，基线为 3.0.0.6.102_58624。在原有管理端口进入软件中心。基本网络、登录和中心入口都应能在无 U 盘、市场离线时使用。

**当前阶段 · P1 固件构建与恢复验证**　已有离线镜像，暂无可刷写的发布版本。独立测试机的原厂恢复演练和改版升级接受性仍待验证。离线开发可以并行推进。

## 现在能用什么

- [GitHub Pages 市场](https://zhiisland.github.io/gs7-center/)提供个人面板和内存诊断的 `.tar.gz` 下载，另有[使用指南](handbook/guide.md)。面板只保存在当前浏览器。设备包目前只支持经过审核的内存诊断版本。
- 模拟管理页和隔离环境已验证一级菜单、插件弹窗、中心工具、内存诊断安装与修复、1.0 到 1.1 升级及离线回退。详情见[插件 SDK](handbook/reference/plugin-sdk.md)。
- [DDNS-Go](handbook/guide.md#ddns-go) 已有官方包校验、HTTPS 在线和本地安装、配置、启停及卸载。Cloudflare、DNSPod 中国的单条 IPv4 更新在隔离回环环境测试过。真实域名更新、整机安装和重启仍待测。
- [USB 插件目录和交换空间](handbook/reference/usb.md)已有手动管理入口，完成了模拟和 [ARM64 虚拟机检查](https://github.com/ZhiIsland/gs7-firmware/blob/a02d310/docs/validation.md)。没有自动迁移插件或开机启用交换区。**活动交换区所在的盘严禁拔出。**

## 接下来的优先级

| 顺序 | 可并行推进的开发 | 如何验收 |
|---|---|---|
| 已集成，待实机验证 | P7-11 通过 HTTPS 后台安装 DDNS-Go，全程无需 SSH。P9-03 在固件仓做可选的 UU 游戏加速精简 | 分别验证错包与中断可恢复、安装后保持停止，以及精简前后的文件差异、菜单、时间同步和恢复原版构建 |
| 共用包离线验证中 | P3–P5 让多个审核插件共用安装包、配置、日志、启停和更新流程。常驻服务按插件选择是否自启 | 两个不同插件独立升级、回退和卸载，故障互不影响。市场离线仍能管理本地插件，敏感配置不进入日志 |
| 迁移原型验证中 | P6 按插件选择外置存储池、迁移、备份和恢复。P7 逐项评估实用插件。P8 逐包核对 Koolshare 兼容性 | 无盘时跳过依赖该盘的实例。迁移中断可恢复原目录，内置 JFFS 保持原挂载。逐包公布依赖、许可与支持范围 |
| 持续测量，收益待证实 | P9 对照 MTK 硬件加速、内存压力和系统精简方案 | 在相同固件基线和负载下复测吞吐、时延、温度、内存和稳定性，逐项提供撤销方法。只读镜像缩小不会增加 JFFS 容量 |

### 实用插件清单

| 功能 | 当前边界与后续工作 |
|---|---|
| DDNS-Go | 复核设备下载、本地上传、卸载与测试域名更新 |
| 系统监控、流量统计 | 已有 CPU 与内存面板。计划核对设备读数，另评估流量计数的准确性和写入量 |
| USB 存储管理、虚拟内存 | 已有手动目录与交换文件操作。DDNS-Go 支持手动导出、校验、外置启动、回迁和移除，待实机验证 |
| 配置备份与恢复 | 计划按插件导出和恢复，默认排除凭据，保留恢复失败前的配置 |
| 网络测速、定时任务、AdGuard Home | 候选，尚未接入。分别核对负载上限、任务权限、DNS 端口冲突与故障恢复 |

## 实机与发布

1. **P1 先验证能恢复。** 本地新卷和 [GitHub Actions](https://github.com/ZhiIsland/gs7-firmware/actions/runs/50503831042) 已独立编译集成。[镜像差异](https://github.com/ZhiIsland/gs7-firmware/blob/main/docs/validation.md)及[官方恢复文件](https://github.com/ZhiIsland/gs7-firmware/blob/main/docs/recovery.md)已有核对记录。先在独立测试机验证原厂恢复与升级条件。
2. **P2–P9 按功能复测。** 验证原厂登录与退出、手机和桌面操作、插件故障、无盘冷启动、真实 DNS 结果与性能。模拟结果和离线镜像不能代替实机记录。
3. **P10 复验发布候选。** 对应两仓提交、镜像摘要、恢复说明和许可审查均齐备后再决定是否发布。暂无发布日期。

[工程路线图](handbook/planning/roadmap.md) · [待定问题](handbook/planning/pending-decisions.md) · [实机测试清单](handbook/planning/pending-manual-tests.md) · [提出需求](https://github.com/ZhiIsland/gs7-center/issues)
