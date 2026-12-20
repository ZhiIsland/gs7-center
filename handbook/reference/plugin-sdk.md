# GS7 设备插件 SDK · 清单 v1 与 v2 离线校验

[生命周期](../architecture/plugin-system.md) · [安全边界](../architecture/security.md) · [市场发布](../architecture/marketplace.md) · [上架规则](../../PLUGIN_POLICY.md)

SDK 只在本机打包和校验，不下载、安装或执行内容。**内存诊断使用 v1 包，系统运行时间使用 v2 包，DDNS-Go 沿用专用安装流程。** P4-04 的 v2 离线实验覆盖内存诊断、系统运行时间、DDNS-Go、SmartDNS 和 AdGuard Home。运行时间的 v2 压缩包已有后台专用入口，其余 v2 包未接入市场或路由器。

## P4-04 · v2 离线测试包

在中心仓根目录运行下列命令。使用仓库外的新文件名，已有文件不会被覆盖。DDNS-Go 例子假定已通过[离线准备](../guide.md#ddns-go)取得 Linux ARM64 的原始程序。

```sh
python3 -B tools/plugin_sdk.py pack-v2 --id memcheck --version 1.1 docs/plugins/memcheck-1.1.sh ../memcheck.v2.tar.gz
python3 -B tools/plugin_sdk.py verify-v2 ../memcheck.v2.tar.gz
python3 -B tools/plugin_sdk.py pack-v2 --id uptime --version 1.0 ../uptime.v2.tar.gz
python3 -B tools/plugin_sdk.py verify-v2 ../uptime.v2.tar.gz
python3 -B tools/plugin_sdk.py pack-v2 --id ddns-go --version 6.18.2 ../ddns-go.prepared ../ddns-go.v2.tar.gz
python3 -B tools/plugin_sdk.py verify-v2 ../ddns-go.v2.tar.gz
```

`pack-v2` 必须明确选择插件 ID 和版本。内存诊断和 DDNS-Go 必须提供本机普通文件，分别使用审核脚本和解压后的原始程序。仅 uptime 1.0 和 1.1 可省略输入文件，此时使用工具内置的固定脚本。显式输入也必须与审核版本的长度和摘要完全匹配。上游压缩包、配置和令牌均不加入包中。命令成功时只打印已核对的清单，失败返回非零。测试产物只供本地评审，不要上传到市场。

| 本地审核项 | 运行身份 UID/GID | 声明权限与依赖 | 目标和文件权限 |
|---|---|---|---|
| memcheck 1.0、1.1 | 65534 / 65534 | `meminfo.read`，依赖 sh、awk、procfs | `memcheck.sh`，0600 |
| uptime 1.0、1.1 | 48732 / 48732（拟用） | `uptime.read`，依赖 sh、awk、procfs | `uptime.sh`，0600 |
| ddns-go 6.18.2 | 48731 / 48731 | `ddns.config.read`、`public-ipv4.read`、`dns-a.update`，依赖专用监管器和 CA 证书 | `ddns-go/client`，0500 |
| smartdns 48.5 | 48733 / 48733（拟用） | 回环 DNS 监听与查询，依赖候选监管器 | `smartdns/smartdns` 和 `smartdns/libc.so` 均为 0500，`smartdns/libgcc_s.so.1` 为 0400 |
| adguardhome 1.0.2 | 48734 / 48734（拟用） | 回环 DNS 监听与查询、读取规则，依赖候选监管器 | `adguardhome/AdGuardHome`，0500 |

目标字段固定相对于内置 `/jffs/.gs7-center/`。身份指插件运行时的用户和组，文件由安装器管理。所有条目限定 GS7 标准版、`aarch64`、`3.0.0.6.102_58624` 和 `autostart=false`。这些声明仅用于审核，工具不会授权或实施运行时隔离，也不会检测设备上是否存在依赖或剩余空间。

- 内存诊断沿用下方 v1 两个版本各自的原始脚本长度和摘要。DDNS-Go 原始程序为 10,879,138 字节，SHA-256 为 `0ca6d53041c715a2af858cd448b4f77a08e2e210bfdb44f7807253f27dc1861b`。
- v2 是单个 gzip 流，默认压缩上限 5 MiB，解压上限 11 MiB。仅与本地 AdGuard Home 清单和归档头完全匹配的包可使用 12 MiB 压缩和 33 MiB 解压上限。再按各版规范归档的精确长度限制实际解压量。USTAR 只含两个普通成员，顺序为 `manifest.json` 和 `payload`，归档模式 0644，uid、gid、mtime 为 0。两个诊断插件各版本解压后均为 10,240 字节，DDNS-Go 为 10,885,120 字节。归档模式与目标文件权限分开核对。
- [本地策略](../../tools/plugin_sdk.py)固定清单的全部字段、类型、顺序与内容。清单使用紧凑 UTF-8 JSON 加一个 LF。Python 接口 `verify_manifest_v2(raw)` 只匹配清单，`verify_v2(raw)` 还核对完整归档、成员范围、零填充和载荷摘要。两者只返回本地策略的副本。
- 校验不采用包内给出的访问路径、信任源或命令。额外下载地址、发布者授权、启动钩子、重复键、路径变更、超长解压、多重 gzip 流和自行替换摘要都会被拒绝。v1 和 v2 不能混用。
- `python3 -B tests/sdk.py` 运行 v1、v2 和面板回归。若本地存在 `out/ddns-eval/ddns-go_6.18.2_linux_arm64.tar.gz`，还会对固定摘要的官方包执行实际程序打包、复核及同长度篡改测试。缺少该文件时显示跳过，清单与固件摘要对照仍会执行。

### P4-04 · SmartDNS 与 AdGuard Home

这两项使用 Linux ARM64 的官方原始压缩包作为输入，无需手动解压。按 [SmartDNS](../../plugins/smartdns/README.md) 和 [AdGuard Home](../../plugins/adguardhome/README.md) 说明准备对应版本，替换示例中的输入路径。没有上游包时仍可运行清单与错误输入测试。

```sh
python3 -B tools/plugin_sdk.py pack-v2 --id smartdns --version 48.5 /path/to/smartdns.1.2026.11.20-0147.aarch64-linux-all.tar.gz ../smartdns.v2.tar.gz
python3 -B tools/plugin_sdk.py verify-v2 ../smartdns.v2.tar.gz
python3 -B tools/plugin_sdk.py pack-v2 --id adguardhome --version 1.0.2 /path/to/AdGuardHome_linux_arm64.tar.gz ../adguardhome.v2.tar.gz
python3 -B tools/plugin_sdk.py verify-v2 ../adguardhome.v2.tar.gz
```

| 上游版本 | 输入字节 | 上游解压字节 | 程序与依赖字节 | v2 解压字节 |
|---|---:|---:|---:|---:|
| SmartDNS Release48.5 | 9,216,268 | 19,363,840 | 7,105,168 | 7,116,800 |
| AdGuard Home v1.0.2 | 11,703,993 | 33,853,440 | 33,620,128 | 33,628,160 |

1. 先核对整个上游包的精确长度及 SHA-256，再按表中大小有界解压。只读取固定名称、唯一出现的普通文件。安装脚本、软链接、外部网页目录和附带的配置文件均不提取。上游包无法直接通过 `verify-v2`。
2. AdGuard Home 使用单程序。SmartDNS 的 `payload` 依次拼接主程序、musl 加载器和 libgcc 库的原始字节，无额外分隔或填充。清单的 `size` 和 `sha256` 针对整段。多文件清单使用固定顺序的 `files` 代替顶层 `destination` 和 `mode`，逐项固定相对路径、权限、长度和摘要。核对全部内容后，`verified_files_v2(raw)` 返回清单副本和相对路径到（八进制权限整数，文件字节）的映射。该接口不会落盘。
3. 在本机将官方原包分别放入忽略路径 `plugins/smartdns/.local/smartdns.tar.gz` 与 `plugins/adguardhome/.local/upstream.tgz` 后运行 `python3 -B tests/sdk.py`。测试逐一比对四个目标文件，再逐段篡改并确认因摘要不符被拒绝。文件缺失时分别显示跳过。测试包只供本地评审，不包含设备安装许可。两个上游项目均沿用各自的 GPL v3 许可，未随中心分发。

### P3-04 · 两个独立的只读诊断包

内存诊断读取 `/proc/meminfo`，返回内存与交换空间数据。系统运行时间读取 `/proc/uptime`，只输出本次开机以来的整秒数和一个换行符。例如输入 `123.99 449.51` 时输出 `123`，丢弃小数和所有处理器累计的空闲时间。1.1 允许省略第二列，支持整数和 1 至 9 位小数。输入为空、首列缺失、多行或数值格式异常时，脚本应以失败状态退出且无输出。脚本不查询网络、地址、设备名或配置。

1.1 使用 `UPTIME_V11`，共 679 字节。1.0 运行时间脚本位于 [SDK](../../tools/plugin_sdk.py) 的 `UPTIME_V1`，共 418 字节，SHA-256 为 `35c2222b333e35f17c10d0d50bda953ad5e68857c67c08a6dc22c41c604dc3f1`。两个诊断包分别打包，分别校验。交换程序、权限、目标路径或运行身份都会被拒绝。即使同时改写程序和包内摘要，也无法通过本地审核表。

[离线回归](../../tests/sdk.py) 使用模拟输入验证已核对摘要的 awk 表达式，不执行包内内容。[设备处理程序](../architecture/plugin-system.md#p3-04-内存和运行时间)已在 ARM64 容器验证 UID/GID 48732、互斥与跨插件隔离，仍需在实机核对身份冲突和原厂认证。

## v1 生成与校验

在中心仓根目录运行 [Python 工具](../../tools/plugin_sdk.py)，只需要 Python 3.9 或更高版本的标准库。输出路径必须尚不存在。检查失败时命令返回非零，成功时输出已核对的清单。

```sh
python3 tools/plugin_sdk.py pack docs/plugins/memcheck.sh memcheck-1.0.tar.gz
python3 tools/plugin_sdk.py verify memcheck-1.0.tar.gz
python3 tools/plugin_sdk.py pack --version 1.1 docs/plugins/memcheck-1.1.sh memcheck-1.1.tar.gz
python3 tools/plugin_sdk.py verify memcheck-1.1.tar.gz
python3 tools/plugin_sdk.py pack-panel docs/panels/cpu-pulse.json cpu-pulse.tar.gz
python3 tools/plugin_sdk.py pack docs/plugins/memcheck.sh memcheck.gs7.json
python3 tools/plugin_sdk.py verify memcheck.gs7.json
python3 tools/plugin_sdk.py pack --version 1.1 docs/plugins/memcheck-1.1.sh memcheck-1.1.gs7.json
python3 tools/plugin_sdk.py verify memcheck-1.1.gs7.json
python3 tests/sdk.py
python3 tests/package_upgrade.py
```

打包读取显式指定的普通文件，拒绝符号链接。`pack` 默认输出 `.tar.gz` 压缩包，仅显式指定 `.gs7.json` 后缀时输出旧格式。`verify` 自动识别这两种设备包，不接受个人面板。1.0 原始脚本使用 LF，634 字节，生成的 `memcheck.gs7.json` 共 938 字节。用文本编辑器保存、换行转换或重新缩进可能破坏包格式。

## v1 市场压缩包

每个包最多 4096 字节。SDK 使用单个 gzip 数据流，mtime 为 0，解压后为 10,240 字节的 USTAR。成员均为普通文件，权限 0644，uid、gid、mtime 为 0，属主和组名留空。压缩库可能影响 gzip 字节，网页展示的 SHA-256 针对实际发布的压缩包。

| 类型 | 成员与顺序 | 验证方法 |
|---|---|---|
| 内存诊断 | `manifest.json` 为下面清单的紧凑 UTF-8 JSON，末尾一个 LF。第二个成员 `memcheck.sh` 是审核脚本的原始字节 | 校验完整 USTAR，包括头、顺序和零填充。浏览器只提交审核脚本，设备另查长度与摘要 |
| 个人面板 | 仅 `panel.json`，保留面板源文件的原始字节 | `pack-panel` 检查面板字段与大小。`tests/catalog.py` 比对目录与发布文件。只写入浏览器存储 |

DDNS-Go 上游压缩包走[专用离线准备](../guide.md#ddns-go)，不属于 v1 设备包。

## v1 兼容的 JSON 设备包

文件是单个 UTF-8 JSON 对象，含最终换行在内最多 4096 字节。顶层只接受两个键，顺序为 `manifest`、`script`。前者为下表规定的对象，后者为原始脚本的完整字符串。解码后保留脚本自身的末尾 LF。包内没有路径、外部下载地址、命令参数或其他文件。

| 清单字段顺序 | memcheck 1.0 的值 | 校验规则 |
|---|---|---|
| schema | `1` | JSON 整数。布尔值和小数均不接受 |
| id | `memcheck` | 已审核插件标识，不作为文件路径 |
| name | `内存诊断` | 固定显示名 |
| version | `1.0` | 插件版本字符串，独立于中心版本 |
| model | `GS7` | 精确机型，不包含 Air 或 Pro |
| arch | `aarch64` | 目标用户态架构 |
| firmware | `3.0.0.6.102_58624` | 指定的固件基线 |
| kind | `diagnostic` | 按需读取状态 |
| size | `634` | 解码后脚本 UTF-8 字节数，不含 JSON 封装 |
| sha256 | `d3a771363778d761c7aa42314a3009420bc851a63c51c214c8b9e3bd0b82b100` | 解码后脚本原始字节的 SHA-256，小写十六进制 |

按表中顺序构造清单，以紧凑 JSON 输出，中文原样编码，不带 BOM，JSON 对象后只加一个 LF。浏览器可用 `JSON.stringify({manifest, script}) + '\n'` 重建，并与原始字节逐一比较。重建所用清单必须来自本地可信定义。直接把输入解析后再序列化可能保留错误字段或顺序。

1.1 只变更 version、size（853 字节）和 sha256（`737a4a9506cd3513fbbf94cd7868315fb6f3218aa47e9d14a33b6ecb0edf0d72`）。使用 `upgrade:memcheck` 后跟换行与 1.1 脚本，从有效的 1.0 升级。使用 `rollback:memcheck` 从 1.1 恢复内置的 1.0。状态字段 `memcheckVersion` 表示校验所得版本，`memcheckRollback` 为 1 时可回退。

## v1 审核边界

1. [工具](../../tools/plugin_sdk.py) 对设备包只接受本地 `REVIEWED` 或 `UPGRADE` 中的精确清单，按脚本字节计算长度和摘要，再重建规范包。缺失、重复、额外字段、错误平台、脚本篡改及不规范编码都会被拒绝。自行改写包内摘要也不能通过。
2. 清单不赋予执行权限。管理页在安装或修复前解出脚本文本，只向设备提交对应动作及原始脚本。设备仍以[固件内的固定长度和摘要](../../src/package.h)独立校验。只有用户另行发起运行请求才执行已审脚本。
3. 新增插件需要单独审核来源、许可、平台、权限、资源和卸载流程，并补齐设备端实现、中心客户端与测试。仅在 SDK 中增加记录或向市场上传文件不能启用插件。需要额外字段或不同运行方式时评审新版本，v1 保持拒绝未知字段。
4. [SDK 回归](../../tests/sdk.py)核对固件摘要、规范序列化、命令行与异常输入。它不证明发布者身份、设备安装成功或整机稳定性。

## 与现有接口的关系

| 输入 | 保存位置与行为 | 验收入口 |
|---|---|---|
| 面板 id、name、version、metrics | 浏览器存储。指标限 cpu、ram、free，市场额外的 description 不写入离线文件 | tests/catalog.py 与 tests/ui.cjs |
| 内置模块开关 | 设备端固定 ID。status 查询，on 和 off 修改对应状态位 | tests/api.py |
| 内存诊断 | install:memcheck 后跟换行及原始文件。repair:memcheck 后跟换行及同版原始文件，仅用于替换已损坏的受信路径下的普通文件。安装与修复均不执行脚本。异步入口与状态字段见[后台任务](../architecture/plugin-system.md)。兼容入口 run:memcheck 返回总内存、可用内存、Swap 总量和空闲量，单位 KiB。remove:memcheck 删除 | tests/arm.sh 与 src/package.h |

设备请求约束见[安全规范](../architecture/security.md)。v2 接入设备前仍需按 [Q04](../planning/pending-decisions.md) 评审发布者信任、撤销与升级回滚，并完成设备端独立校验和故障演练。不能用可执行脚本替代面板，也不能按目录内容直接执行代码。
