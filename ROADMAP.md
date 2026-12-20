# GS7 项目计划

[软件中心](https://github.com/ZhiIsland/gs7-center) 与[改版固件](https://github.com/ZhiIsland/gs7-firmware) 共用这份计划。首个目标是让华硕 GS7 标准版用户在原有后台管理插件，断网或不接 U 盘时仍能使用基本功能。

**当前阶段 · P1 固件构建与恢复验证**　暂无可刷写的发布版本。下列顺序按技术依赖安排，未承诺发布日期。

## 已经可以体验

- [浏览插件市场](https://zhiisland.github.io/gs7-center/)，下载示例，查看[使用指南和界面](handbook/guide.md)。
- 开发者可从源码构建离线样本。中心菜单、管理页面及内存诊断已有模拟或容器测试，尚未在改版实机上验收。

## 进行中

- [x] 固定原厂基线、中心提交和编译入口，核对[离线镜像差异](https://github.com/ZhiIsland/gs7-firmware/blob/main/docs/validation.md)。
- [x] 查证[原厂恢复文件和工具](https://github.com/ZhiIsland/gs7-firmware/blob/main/docs/recovery.md)，区分同名的官方与本地镜像。
- [x] 在本地空源码卷和 [GitHub Actions](https://github.com/ZhiIsland/gs7-firmware/actions/runs/50503831042) 完成独立编译和集成。
- [ ] 核实不同构建中的文件差异是否影响运行。
- [ ] 在可恢复的测试环境验证原厂恢复路径和升级条件。未确认之前不试刷改版。

与固件编译并行，软件中心已在模拟环境验证手机菜单、窄屏弹窗和监控超时重试。内存诊断运行期间，其他进程仍可读取状态和切换开关。浏览器面板已可离线回退一版，存储弹窗可查看 JFFS 总容量和可用比例。中心工具支持估算安装空间，并可在确认后修复损坏的内存诊断脚本。[插件 SDK](handbook/reference/plugin-sdk.md) 支持打包已审核的内存诊断，安装时显示传输和设备校验阶段。支持从 1.0 升级至 1.1 并离线回退。写入结果未确认时会提示刷新校验，防止按旧状态重复提交。待实机验证。

内存诊断已接入异步接口，页面可以关闭并停止查询。执行时限制资源并检查非 root 身份，待实机验证。市场分设备插件和个人面板，提供 `.tar.gz` 下载。内存诊断在同一张卡片按用途选择版本。[DDNS-Go](handbook/guide.md#ddns-go) 可直接校验官方压缩包，并用本机工具复核暂存程序，支持 HTTPS 管理启停和 IPv4 配置。已在默认 300 秒间隔验证模拟 DNSPod 失败重试和地址变化，待实机与测试域名验收。固件增加可选[紧凑布局](https://github.com/ZhiIsland/gs7-firmware/blob/main/docs/optimization.md)，另有[后台子进程启动开销对照](handbook/architecture/overview.md#p9-02-子进程文件描述符)，实际网络表现待测。

[USB 插件目录和交换空间](handbook/reference/usb.md)保留手动命令行工具。P6-07 已将这些操作接入原 HTTPS 后台的「存储空间」弹窗。启动不等待 U 盘，也不自动开启交换区。命令行工具已在 [ARM64 虚拟机](https://github.com/ZhiIsland/gs7-firmware/blob/65092ba/docs/validation.md)完成换页和停用验证，网页已通过模拟验证，GS7 实机待验收。**交换区启用后不能拔盘。**

## 接下来要做什么

| 阶段 | 用户可见的目标 | 达到什么条件才算完成 |
|---|---|---|
| P2 后台体验 | 从原有后台进入软件中心 | 实机登录、退出、插件开关、桌面和手机布局均通过验证 |
| P3–P4 插件管理 | 独立安装、更新和卸载设备插件 | 安装失败可恢复，旧版可回滚，插件故障不拖住管理页面 |
| P5 在线市场 | 按机型和版本找到兼容插件 | 错误包无法安装，市场断网时仍能管理本地插件 |
| P6 存储与内存 | 可选外置存储，基本功能不依赖 U 盘 | 验证无盘启动、挂载失败、无活动交换区时的掉盘，以及后台任务超时后的状态核对。实测交换文件对内存和延迟的影响 |
| P7 动态域名 | 在原有端口管理 ddns-go | 用测试域名确认更新、凭据保护、断网恢复和卸载 |
| P8–P9 兼容与优化 | 公布逐项验证的插件和性能数据 | 核对授权和依赖，提供同条件对照结果及撤销方法 |
| P10 发布准备 | 提供明确的适配范围和恢复说明 | 完成整机验收和分发许可审查后再决定能否发布 |

## 如何参与

[提出需求](https://github.com/ZhiIsland/gs7-center/issues)时请说明机型、要解决的问题和预期结果。新需求先进入评估，只有确定验证方式后才纳入相应阶段。

[工程路线图](handbook/planning/roadmap.md) · [待定问题](handbook/planning/pending-decisions.md) · [实机测试清单](handbook/planning/pending-manual-tests.md)
