# 授权与第三方声明

本仓的独立原创部分适用 [GS7 非商业源码共享许可 1.0](LICENSE)，仅限非商业免费使用。该自定义许可限制商用，不属于 OSI 定义的开源许可。对适用 GPL 的代码，接收者继续享有 GPL 授予的权利，包括依其条款进行商业分发的权利。

**组合分发限制**　非商业限制与 GPL 对附加限制的要求不兼容。如果某项修改与 GPL 代码构成必须整体受 GPL 约束的作品，不能在该整体上附加本许可。若无法同时满足权利人授权和上游要求，请勿分发该组合。公开源码本身无法解决许可冲突。

## 软件中心与上游

| 来源 | 关系与授权边界 |
|---|---|
| [华硕 GS7 GPL 源码](https://dlcdnets.asus.com/pub/ASUS/wireless/GS7/GPL_GS7_300610258624.zip) | 集成脚本定位和修改原厂文件。58624 的 router/httpd/web.c、httpd.c 标注 GPL-2.0-or-later。httpd.c 还含 Jef Poskanzer 的 milli_httpd 声明。分发修改后的源文件或二进制时，请保留相应声明、条件和免责声明并履行源码提供义务 |
| [Koolshare rogsoft](https://github.com/koolshare/rogsoft) | 参考软件中心交互和插件机制。没有据此取得上游插件、图标或程序的再分发许可 |
| [ddns-go 6.18.2](https://github.com/jeessy2/ddns-go/tree/v6.18.2) 和 [6.18.3](https://github.com/jeessy2/ddns-go/tree/v6.18.3) | 支持用户从上游取得原包，不随中心分发程序。另行分发需按 MIT 许可保留版权与许可文本 |
| [SmartDNS Release48.5](https://github.com/pymumu/smartdns/releases/tag/Release48.5) | 开发版内置自研安装器和试运行管理程序。上游程序由用户从官方取得，按[原包 GPL v3 声明](https://github.com/pymumu/smartdns/blob/Release48.5/LICENSE)处理。安装只提取主程序、musl 和 libgcc，不包含原包许可文件，请保留原包和声明。另行分发前须核对各运行库授权、对应源码及安装材料。过滤实验使用自拟规则，未分发第三方订阅 |
| [OpenSSL](https://openssl-library.org/) 与 Apple CommonCrypto | 用于设备端或本机测试中的摘要校验。构建使用各环境提供的库，重新分发时应核对实际版本、链接方式及适用许可 |

市场清单、设备包和浏览器面板须逐项核对来源。第三方提交上架前应说明许可、版本和分发条件，详见[插件上架规则](PLUGIN_POLICY.md)。

## 名称与标识

ASUS、ROG、ASUSWRT 及其他第三方标识归各自权利人所有。提及它们是为了说明适配对象或来源。GS7 Center 和 GS7 Firmware 是社区项目，与设备厂商没有官方隶属关系。

介绍本项目时请准确说明来源。发布衍生版本请明确标注维护方及修改情况，避免让用户误以为是原项目或厂商发布。代码许可本身不授予冒用项目身份或暗示背书的权利。

本页列出已知依赖与参考来源。新增第三方内容时请同步更新本页，保留原许可文本。
