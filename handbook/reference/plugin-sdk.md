# 插件接口现状

目前没有通用 SDK。以下约定用于回归已有接口，不能直接据此安装第三方服务。

| 输入 | 保存位置与行为 | 验收入口 |
|---|---|---|
| 面板 id、name、version、metrics | 浏览器存储。指标限 cpu、ram、free，市场额外的 description 不写入离线文件 | tests/catalog.py 与 tests/ui.cjs |
| 内置模块开关 | 设备端固定 ID。status 查询，on 和 off 修改对应状态位 | tests/api.py |
| 内存诊断 | install:memcheck 后跟换行及原始文件。repair:memcheck 后跟换行及同版原始文件，仅用于替换已损坏的受信路径下的普通文件。安装与修复均不执行脚本。run:memcheck 返回总内存、可用内存、Swap 总量和空闲量，单位 KiB。remove:memcheck 删除 | tests/arm.sh 与 src/package.h |

设备请求约束见[安全规范](../architecture/security.md)。P4 需在实现第二类设备包之前评审清单格式、平台兼容范围、权限、来源校验、升级事务、撤销和回滚。不能用可执行脚本替代面板，也不能按目录内容直接执行代码。
