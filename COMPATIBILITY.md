# GS7 与 Koolshare 插件兼容性

以下为对 [rogsoft 固定版本](https://github.com/koolshare/rogsoft/tree/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6) 和 GS7 58624 GPL 构建目录的静态核对。未在路由器上运行第三方插件。

## 插件范围

[开发指南](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/华硕路由器软件中心开发指南.md) 将 GS7 列入 MTK/AArch64，对应 mtksoft 分发平台。不要把默认 HND 包用于 GS7。二进制架构相同仍需检查动态库、内核功能、配置和服务接口。以 [ROG 工具箱安装脚本](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/rog/rog/install.sh) 为例，依赖 /koolshare、base.sh 和 skipd。原厂构建产物中未找到 /koolshare 和 /usr/bin/skipd。当前中心不提供其 DBus、httpdb、/_api 和脚本调度环境，无法直接运行这些包。

| 候选 | 参考方向 | 前提 |
|---|---|---|
| [ROG 工具箱](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/rog/rog/scripts/rog_status.sh) | 只读温度及硬件状态 | 核实 GS7 的 mwctl、ra0/rai0 和温度单位 |
| [ddns-go](https://github.com/jeessy2/ddns-go) | 多服务商动态域名解析 | 禁用独立 Web 页面，配置由中心管理 |
| [frpc](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/frpc/build.sh) 和 [Tailscale](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/tailscale/build_mtk.sh) | 评估 ARM64 上游版本 | 单独验证资源占用、网络权限和卸载恢复 |

以上是候选功能。接入可执行插件前需逐项核对许可、来源、完整性、权限与回滚，当前市场分发浏览器面板和一个经过固定摘要校验的只读设备插件。

## JFFS 与 USB

[USB2JFFS 切换脚本](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/usb2jffs/usb2jffs/scripts/usb2jffs_config.sh#L172-L225) 把原目录复制到外置盘，卸载 /jffs，再将外置目录绑定到 /jffs。内置卷可另挂到 /cifs2。反向同步会删除部分仅存在于内置卷的文件。上游 [硬拔警告](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/usb2jffs/README.md#L270-L278) 说明了卸载钩子失效和文件丢失的风险。

原厂 router/rc/services.c 包含 /jffs/cert.tgz、/jffs/.sys/Permission、/jffs/.sys/TrafficAnalyzer 等路径，实际使用取决于配置。开机没有盘、运行中拔盘和盘仍连接但 I/O 阻塞是三种不同故障。原挂载点保持不变才能避免引入整卷切换风险。

建议以后仅让明确选择外置存储的插件在独立目录保存大文件。只在核心网络和管理服务就绪后检查目标卷身份和可写性。无盘时跳过该插件，禁止往空挂载目录或内置 JFFS 回填。不要在 httpd 中同步读盘。数据与配置分离，备份按插件恢复，避免整卷反向镜像。当前 0.1.0-dev 不访问 USB。

## 虚拟内存

GS7 58624 构建树 linux/linux-5.4.x/.config 启用 CONFIG_SWAP，未启用 ZSMALLOC，当前不能直接使用依赖它的 zram。目标文件系统含 BusyBox 的 mkswap、swapon、swapoff。以上是构建侧证据，未确认实机内存压力。

[启动脚本](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/swap/swap/init.d/M50swap.sh) 会启用 swapfile，[创建脚本](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/swap/swap/scripts/swap_make.sh) 包含格式化路径。交换页可能属于系统进程，掉盘时无法保证服务正常。内核 mm/page_io.c 与 mm/memory.c 的换入错误处理路径可返回 VM_FAULT_SIGBUS。先观察内存余量与换页需求，后续单独评估 zram，不自动格式化、启用 USB 交换或写入内置闪存作为交换区。

## ddns-go 适配验证

选用 [jeessy2/ddns-go v6.18.2](https://github.com/jeessy2/ddns-go/releases/tag/v6.18.2) Linux ARM64 版本，MIT 许可，重新分发需保留授权声明。本仓库不分发上游程序。

- 官方包 4,319,464 字节，解压后可执行文件 10,879,138 字节。已核对 GitHub 发行文件摘要及 checksums.txt，包 SHA-256 为 `98ab717c0519096f98dbca59f423092e038e4ced5d284d086438437c3b3a3173`。使用 `python3 tests/ddns_inspect.py ddns-go_6.18.2_linux_arm64.tar.gz checksums.txt` 可离线核对架构、大小与摘要。清单应取自可信来源。
- [上游入口](https://github.com/jeessy2/ddns-go/blob/v6.18.2/main.go#L125-L182) 支持 -noweb。在禁网、非特权 ARM64 容器中验证进程可启动和终止，等待网络时无 TCP 监听，单次 RSS 约 9 MiB。未测试联网更新或实机性能。
- 现有[离线准备](handbook/guide.md#ddns-go)只做文件校验、空间检查和独立安装器暂存。没有客户端自启、配置或 DNS 更新。- 拟独立按需安装，默认关闭，保留内置配置，禁止在 httpd 请求或启动路径同步等待网络。仅由中心监管专属进程，使用 -noweb 和显式配置路径。配置文件权限 0600，不回显令牌，屏蔽命令与回调字段。配置更新后重启对应进程，区分进程状态和域名更新结果。
