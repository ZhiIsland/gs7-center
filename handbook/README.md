# GS7 工程手册

面向使用者的说明见[使用指南](guide.md)，参与开发请读[贡献指南](../CONTRIBUTING.md)。

**先看[路线图](planning/roadmap.md)**。当前可追溯的固件样本来自 [gs7-firmware](https://github.com/ZhiIsland/gs7-firmware)，中心开发版本固定为 0.1.0-dev。静态市场继续由仓库根目录的 docs 发布。

| 分类 | 入口 |
|---|---|
| 协作 | [协作约定](../AGENTS.md) · [术语](../CONTEXT.md) · [产品说明](../README.md) |
| 规划 | [开发与验收清单](planning/execution.md) · [公开项目计划](../ROADMAP.md) · [已定决策](planning/decisions.md) · [待定问题](planning/pending-decisions.md) · [待实机验证](planning/pending-manual-tests.md) |
| 架构 | [总体架构](architecture/overview.md) · [插件生命周期](architecture/plugin-system.md) · [存储](architecture/storage.md) · [安全](architecture/security.md) · [市场](architecture/marketplace.md) |
| 固件 | [基线和构建](https://github.com/ZhiIsland/gs7-firmware/blob/main/baseline/README.md) · [镜像检查与恢复前提](https://github.com/ZhiIsland/gs7-firmware/blob/main/docs/validation.md) |
| 参考 | [USB 目录与虚拟内存](reference/usb.md) · [硬件与约束](reference/hardware.md) · [当前插件接口与 SDK 缺口](reference/plugin-sdk.md) · [构建与测试](reference/build.md) |
| 调研 | [Koolshare 与候选插件](../COMPATIBILITY.md) · [精简与性能验证](research/optimization.md) |

路线图维护当前状态及下一步，决策记录说明理由，实际代码和测试提供证据。新增手册页先登记到这里。待测项完成后记录日期、两仓提交、环境、预期、实际结果和脱敏证据；首次有已验收项目时建立归档。
