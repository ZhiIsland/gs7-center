# GS7 软件中心 0.1.0-dev

[工程手册](handbook/README.md) · [P0–P10 路线图](handbook/planning/roadmap.md) · [改版固件源码](https://github.com/ZhiIsland/gs7-firmware) · [持续集成](https://github.com/ZhiIsland/gs7-center/actions/workflows/ci.yml)

[打开插件市场](https://zhiisland.github.io/gs7-center/) · [JSON 目录](docs/catalog.json) · [Koolshare 兼容性与存储方案](COMPATIBILITY.md)

面向华硕 GS7 标准版 3.0.0.6.102_58624 的社区实验项目。软件中心作为原厂管理后台的一级菜单，使用现有 httpd 登录和端口。本仓库提供集成代码和静态站点。未验证实机启动、签名、升级接受性和恢复，不提供刷机包。

软件中心处于开发阶段，版本固定为 0.1.0-dev。用 Git 提交号区分构建。插件独立版本与固件版本互不关联。

## 设备插件

首个设备插件是 [内存诊断](docs/plugins/memcheck.sh) 1.0。已集成此代码的后台可通过「在线市场 → 内存诊断 → 安装到设备」下载到浏览器并提交给同源管理接口。也可在「中心工具」选择下载的原始 .sh 文件离线安装。原厂未修改的后台没有此入口。

- 设备端只接受固件固定长度和 SHA-256 白名单匹配的文件。插件原子写入内置 /jffs/.gs7-center/memcheck.sh，跨浏览器共享。安装不会触发运行。请保留原始 LF 换行。
- 在「我的插件」中打开内存诊断时再次校验文件，使用 /bin/sh 和 awk 读取 /proc/meminfo，返回内存与 Swap 总量、可用量。脚本退出后不驻留，不开启 Swap，不挂载 USB，不修改启动流程。卸载会删除插件文件。
- 仅支持该固定版本，暂不支持通用 shell 包、Koolshare 压缩包或任意第三方代码。执行继承 httpd 权限，没有独立沙箱。超时限制约 1.5 秒，期间当前请求会等待子进程。更换脚本需要重新审核并更新固件内的摘要。
- ARM64 容器已验证安装、跨进程读取、运行、损坏拦截与卸载。容器使用临时配置目录，尚未验证实际 JFFS、断电重启和设备端 httpd。

## 浏览器面板

已集成 0.1.0-dev 的后台可在「软件中心 → 在线市场」搜索并安装面板。也可以从网页下载 JSON，在「中心工具 → 导入面板」选择文件。面板仅保存在当前浏览器的当前站点，清除网站数据会移除面板。更新同 ID 的面板需要确认，已安装面板可离线打开。

- 内置资源监控、存储空间、硬件加速检查、IPv4 子网计算器和网络诊断入口。首次修改开关时把五个状态位写入内置 `/jffs/.gs7-center/state`。状态仅控制面板，不会停用加速或网络服务。
- 打开市场或点刷新时读取 GitHub Pages 目录，点击设备安装时另行下载插件。浏览器不发送登录凭据和 Referer，跨域协议会发送 Origin，服务端可见请求来源 IP。目录请求 7 秒超时，失败后可离线导入。开机、后台登录和内置插件均无新增 USB 或外网依赖。
- 浏览器面板仅接受 CPU 占用、内存占用和空闲内存的组合。目录上限 64 KiB、100 项，单个导入文件上限 4 KiB，本地最多 20 个面板。面板禁止脚本和额外字段。不安装 tar.gz 或系统服务。

## 发布目录

GitHub Pages 发布 main 分支的 /docs，无需自建服务。若使用自己的仓库，请同步修改 src/center.js 与测试中的站点地址。新增面板时，在 docs/catalog.json 添加 id、name、version、metrics、description，在 docs/panels/ 保存同名 JSON，去掉 description。更新请递增版本。提交前运行以下检查。Linux 本机测试需要 OpenSSL 开发库，macOS 使用系统 CommonCrypto。

```sh
python3 tests/catalog.py
python3 tests/storage.py
python3 tests/api.py
```

本地预览可运行 `python3 -m http.server 8080 --directory docs --bind 127.0.0.1`。部署后使用已安装 Playwright 与 Chrome 的环境运行 `node tests/pages.cjs`，检查线上搜索、下载、移动端宽度和跨域响应。

## 离线集成

完整固件统一从 [gs7-firmware](https://github.com/ZhiIsland/gs7-firmware) 构建。下文为中心仓早期回归入口。

src/ 保存页面、图标、接口与原厂补丁。build.sh 依赖自行准备的 GS7 GPL 构建产物、Docker 卷 gs7-58624-validation 和工具镜像 gs7-58624:deps、gs7-58624:audit。卷内工作目录为 /work/src/asuswrt/release/src-mtk-7988_7990。仓库不包含厂商源码、预编译对象、编译环境和固件。仅克隆仓库无法完成整机打包。

构建环境就绪后运行 bash build.sh，再用 bash tests/arm.sh、bash tests/run.sh 检查 ARM64 接口及模拟管理页面。后者使用本地构建产物、Chrome 和 Playwright，模拟设备及市场响应。打包检查包含内核、设备树、文件差异、镜像头和散列校验，不能代替实机测试。
