# 构建与验收

完整固件从 [gs7-firmware](https://github.com/ZhiIsland/gs7-firmware) 递归克隆，固件仓记录中心提交。中心仓原有 build.sh 只保留作早期回归，使用其指定的本地基线。不得把两个入口的输出混为同一次构建。

| 检查 | 执行位置 | 证据范围 |
|---|---|---|
| python3 tests/handbook.py、catalog.py、storage.py、api.py（均在 tests 下） | 中心仓 GitHub Actions 和本机 | 文档链接、目录一致性、外置路径检查、临时目录 C 接口测试 |
| python3 tests/integration.py | 固件仓 GitHub Actions 和本机 | 子模块指针、合成页面注入和脚本语法 |
| bash tests/arm.sh | 已准备工具链的本机 | ARM64 容器中执行诊断、损坏拦截及卸载 |
| bash tests/run.sh | 有中心构建输出的本机 | 原厂菜单片段和模拟响应，需安装 Playwright 和 Chrome |
| node tests/pages.cjs | 市场部署后 | 在线站点下载、窄屏布局和跨域读取 |
| 设备验收 | [独立测试环境](../planning/pending-manual-tests.md) | 登录、启停、网络、恢复及故障降级 |

CI 不包含刷机和完整固件编译。每次改动应分别列出通过、失败和未运行的检查。
