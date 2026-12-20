<div align="center">
  <img src="docs/logo.svg" alt="GS7 Center" width="104" height="104">
  <h1>GS7 Center</h1>
  <p><strong>华硕 GS7 软件中心 · 在路由器后台查看负载、诊断网络、管理插件</strong></p>
  <p>
    <a href="https://github.com/ZhiIsland/gs7-center/actions/workflows/ci.yml"><img alt="GitHub Actions" src="https://github.com/ZhiIsland/gs7-center/actions/workflows/ci.yml/badge.svg"></a>
    <img alt="ASUSWRT 58624" src="https://img.shields.io/badge/ASUSWRT-58624-3864af?style=flat">
    <img alt="ARM64" src="https://img.shields.io/badge/MTK-ARM64-7953bc?style=flat">
    <img alt="开发预览" src="https://img.shields.io/badge/status-preview-e42a50?style=flat">
    <a href="LICENSE"><img alt="非商业源码共享许可" src="https://img.shields.io/badge/license-NC%20Share--Alike-0d7964?style=flat"></a>
  </p>
  <p><a href="https://zhiisland.github.io/gs7-center/">插件市场</a> &nbsp; · &nbsp; <a href="handbook/guide.md">使用指南</a> &nbsp; · &nbsp; <a href="https://github.com/ZhiIsland/gs7-firmware">改版固件</a> &nbsp; · &nbsp; <a href="https://github.com/ZhiIsland/gs7-center/issues">问题反馈</a></p>
</div>

![软件中心首页和资源监控窗口，使用模拟设备数据](handbook/images/showcase.png)

## 功能特性

- **原生入口**　从华硕后台打开软件中心，沿用现有账号和端口，无需单独登录。
- **资源监控**　每 4 秒采集 CPU 和内存占用，展示最近 6 分钟的趋势，关闭窗口即停止采样。
- **网络工具**　查看硬件加速模块、计算 IPv4 子网，一键进入路由表、无线日志和实时流量。
- **插件管理**　支持在线安装和离线导入。无需 U 盘，断网时仍可使用已安装的本地工具。

## 快速开始

[查看路由器后台的在线市场宫格](handbook/guide.md#浏览在线市场)

**先看效果**　打开[插件市场](https://zhiisland.github.io/gs7-center/)，按「设备插件」或「个人面板」浏览。内存诊断的详情页提供首次安装或修复用的 1.0 包，以及从 1.0 升级用的 1.1 包。下载后可在市场选择「校验本地压缩包」。上图使用模拟数据，市场网页不会访问你的路由器。

**在集成版后台安装第一个插件**

1. 在左侧菜单打开 **软件中心 → 在线市场**。
2. 点击「内存诊断」图标，在弹窗里选择 **在线安装**。
3. 回到 **我的插件**，打开「内存诊断」查看可用内存和交换空间。

> 目前面向华硕 GS7 标准版开发。原厂固件没有软件中心入口，尚未发布可刷写的集成固件。

## 插件与面板

| 名称 | 用途 | 保存位置 |
|---|---|---|
| [系统运行时间](handbook/guide.md#查看上次开机时间) | 查看从上次启动到现在经过了多久 | 路由器，可从市场或随附压缩包安装，支持离线回退 |
| [流量、局域网测速和每日检查](handbook/guide.md#查看流量测速与每日检查) | 分接口看收发速度、测到路由器的下载速度、定时记录空闲内存或开机时长 | 开发版新增，待实机核对 |
| 内存诊断 | 查看物理内存和 Swap，按需运行 | 路由器，换浏览器仍可用 |
| CPU 负载 | 单独查看处理器使用率 | 当前浏览器 |
| 内存余量 | 查看内存占比及空闲容量 | 当前浏览器 |
| 双指标速览 | 同时查看 CPU 和内存 | 当前浏览器 |

[离线安装与卸载](handbook/guide.md) · [插件兼容性](COMPATIBILITY.md)

## 项目计划

当前优先验证固件能否从干净环境重复构建，以及设备出现故障时如何恢复。内存诊断已支持升级与离线回退。[DDNS-Go](handbook/guide.md#ddns-go) 支持 HTTPS 后台在线安装或选择官方压缩包，可管理 DNSPod 或 Cloudflare 的单条 A 记录，默认停用。启动后可在浏览器中[检查域名是否生效](https://zhiisland.github.io/gs7-center/dns.html)。[外置插件目录和虚拟内存](handbook/reference/usb.md)仅按需手动使用。[SmartDNS](plugins/smartdns/README.md) 可在开发版中心工具中手动安装、检查、试运行和卸载，试运行只使用测试域名。这些功能仍需实机验收。

[查看项目计划与进度](ROADMAP.md)

## 参与项目

欢迎[提交问题或插件建议](https://github.com/ZhiIsland/gs7-center/issues)。新版后台提供内存诊断和系统运行时间的独立安装入口，DDNS-Go 在中心工具中单独安装和卸载，暂不支持直接安装 Koolshare 压缩包。

[插件上架规则](PLUGIN_POLICY.md) · [贡献指南](CONTRIBUTING.md) · [开发文档](handbook/README.md)

## 授权与安全

**非商业使用免费，禁止商用。** 自研部分采用 [GS7 非商业源码共享许可 1.0](LICENSE)。发布二次开发版本或对外提供修改版网络服务时，必须免费公开对应源码、保留署名并沿用相同许可。个人非商业自用的未发布修改无需公开。

本项目采用源码可用许可。第三方组件和受 GPL 约束的部分遵循各自许可。设备插件还须遵守[市场上架规则](PLUGIN_POLICY.md)。

[第三方与品牌声明](NOTICE.md) · [使用风险](DISCLAIMER.md) · [私密报告漏洞](SECURITY.md) · [社区准则](CODE_OF_CONDUCT.md)
