# GS7 设备插件 SDK · 清单 v1

[生命周期](../architecture/plugin-system.md) · [安全边界](../architecture/security.md) · [市场发布](../architecture/marketplace.md) · [上架规则](../../PLUGIN_POLICY.md)

这批 SDK 提供本地打包和校验，目标是让同一份已审核的内存诊断 1.0 或 1.1 脚本生成结构固定、可逐字节核对的 USTAR 内容。工具不下载、安装或运行脚本。当前只支持 GS7 标准版的这一种按需诊断，未开放常驻服务和通用第三方代码。

## 生成与校验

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

## 市场压缩包

每个包最多 4096 字节。SDK 使用单个 gzip 数据流，mtime 为 0，解压后为 10,240 字节的 USTAR。成员均为普通文件，权限 0644，uid、gid、mtime 为 0，属主和组名留空。压缩库可能影响 gzip 字节，网页展示的 SHA-256 针对实际发布的压缩包。

| 类型 | 成员与顺序 | 验证方法 |
|---|---|---|
| 内存诊断 | `manifest.json` 为下面清单的紧凑 UTF-8 JSON，末尾一个 LF。第二个成员 `memcheck.sh` 是审核脚本的原始字节 | 校验完整 USTAR，包括头、顺序和零填充。浏览器只提交审核脚本，设备另查长度与摘要 |
| 个人面板 | 仅 `panel.json`，保留面板源文件的原始字节 | `pack-panel` 检查面板字段与大小。`tests/catalog.py` 比对目录与发布文件。只写入浏览器存储 |

DDNS-Go 上游压缩包走[专用离线准备](../guide.md#ddns-go)，不属于此 SDK。

## 兼容的 JSON 设备包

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

## 审核边界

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

设备请求约束见[安全规范](../architecture/security.md)。P4 需在实现第二类设备包之前评审清单格式、平台兼容范围、权限、来源校验、升级事务、撤销和回滚。不能用可执行脚本替代面板，也不能按目录内容直接执行代码。
