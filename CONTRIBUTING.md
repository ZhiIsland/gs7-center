# 参与 GS7 软件中心

欢迎提交界面改进、文档勘误、可复现的问题和面板示例。新设备插件请先说明使用场景、所需权限和存储位置，避免直接提交二进制文件、凭据或来自设备的完整日志。

1. 在 [Issues](https://github.com/ZhiIsland/gs7-center/issues) 查找已有讨论。一般使用问题请先看[使用指南](handbook/guide.md)。
2. 修改市场时可使用 Python 3 在仓库根目录运行 `python3 -m http.server 8080 --directory docs --bind 127.0.0.1`，打开 http://127.0.0.1:8080/ 预览。此方式只运行静态网站。
3. 提交面板时按[接口说明](handbook/reference/plugin-sdk.md)同步更新目录与离线文件。代码变更参见[构建与测试](handbook/reference/build.md)。
4. 在拉取请求中说明改动目的、适用机型、实际测试环境和已知限制。界面变更请附脱敏截图。

[工程手册](handbook/README.md) · [固件构建项目](https://github.com/ZhiIsland/gs7-firmware)
