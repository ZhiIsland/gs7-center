# GS7 软件中心 v0.6

[打开插件市场](https://zhiisland.github.io/gs7-center/) · [JSON 目录](docs/catalog.json) · [Koolshare 兼容性与存储方案](COMPATIBILITY.md)

面向华硕 GS7 标准版 3.0.0.6.102_58624 的社区实验项目。软件中心作为原厂管理后台的一级菜单，使用现有 httpd 登录和端口。本仓库提供集成代码和静态站点。未验证实机启动、签名、升级接受性和恢复，不提供刷机包。

## 使用市场

已集成 v0.6 的后台可在「软件中心 → 在线市场」搜索并安装面板。也可以从网页下载 JSON，在「中心工具 → 导入面板」选择文件。面板仅保存在当前浏览器的当前站点，清除网站数据会移除面板。更新同 ID 的面板需要确认，已安装面板可离线打开。

- 内置资源监控、存储空间、硬件加速检查、IPv4 子网计算器和网络诊断入口。首次修改开关时把五个状态位写入内置 `/jffs/.gs7-center/state`。状态仅控制面板，不会停用加速或网络服务。
- 管理页只在用户打开市场或点刷新时向 GitHub Pages 读取公开目录。浏览器不发送登录凭据和 Referer，跨域协议会发送 Origin，服务端可见请求来源 IP。目录请求 7 秒超时，失败后可离线导入。开机、后台登录和内置插件均无新增 USB 或外网依赖。
- 当前仅接受 CPU 占用、内存占用和空闲内存的组合。目录上限 64 KiB、100 项，单个导入文件上限 4 KiB，本地最多 20 个面板。禁止脚本和额外字段。不安装 tar.gz 或系统服务。

## 发布目录

GitHub Pages 发布 main 分支的 /docs，无需自建服务。若使用自己的仓库，请同步修改 src/center.js 与测试中的站点地址。新增面板时，在 docs/catalog.json 添加 id、name、version、metrics、description，在 docs/panels/ 保存同名 JSON，去掉 description。更新请递增版本。提交前运行以下检查。

```sh
python3 tests/catalog.py
python3 tests/storage.py
python3 tests/api.py
```

本地预览可运行 `python3 -m http.server 8080 --directory docs --bind 127.0.0.1`。部署后使用已安装 Playwright 与 Chrome 的环境运行 `node tests/pages.cjs`，检查线上搜索、下载、移动端宽度和跨域响应。

## 离线集成

src/ 保存页面、图标、接口与原厂补丁。build.sh 依赖自行准备的 GS7 GPL 构建产物、Docker 卷 gs7-58624-validation 和工具镜像 gs7-58624:deps、gs7-58624:audit。卷内工作目录为 /work/src/asuswrt/release/src-mtk-7988_7990。仓库不包含厂商源码、预编译对象、编译环境和固件。仅克隆仓库无法完成整机打包。

构建环境就绪后运行 bash build.sh，再用 bash tests/arm.sh、bash tests/run.sh 检查 ARM64 接口及模拟管理页面。后者使用本地构建产物、Chrome 和 Playwright，模拟设备及市场响应。打包检查包含内核、设备树、文件差异、镜像头和散列校验，不能代替实机测试。
