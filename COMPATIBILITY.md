# GS7 与 Koolshare 插件兼容性

以下为对 [rogsoft 固定版本](https://github.com/koolshare/rogsoft/tree/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6) 和 GS7 58624 GPL 构建目录的静态核对。未在路由器上运行第三方插件。

## 插件范围

[开发指南](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/华硕路由器软件中心开发指南.md) 将 GS7 列入 MTK/AArch64，对应 mtksoft 分发平台。不要把默认 HND 包用于 GS7。二进制架构相同仍需检查动态库、内核功能、配置和服务接口。以 [ROG 工具箱安装脚本](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/rog/rog/install.sh) 为例，依赖 /koolshare、base.sh 和 skipd。原厂构建产物中未找到 /koolshare 和 /usr/bin/skipd。当前中心不提供其 DBus、httpdb、/_api 和脚本调度环境，无法直接运行这些包。

| 候选 | 参考方向 | 前提 |
|---|---|---|
| [ROG 工具箱](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/rog/rog/scripts/rog_status.sh) | 只读温度及硬件状态 | 核实 GS7 的 mwctl、ra0/rai0 和温度单位 |
| [Cloudflare DDNS](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/cfddns/cfddns/scripts/cfddns_config.sh#L93-L98) | 地址变化时才更新 | 设备端安全保存最小权限令牌 |
| [frpc](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/frpc/build.sh) 和 [Tailscale](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/tailscale/build_mtk.sh) | 评估 ARM64 上游版本 | 单独验证资源占用、网络权限和卸载恢复 |

以上是候选功能。接入可执行插件前需逐项核对许可、来源、完整性、权限与回滚，当前市场只分发数据面板。

## JFFS 与 USB

[USB2JFFS 切换脚本](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/usb2jffs/usb2jffs/scripts/usb2jffs_config.sh#L172-L225) 把原目录复制到外置盘，卸载 /jffs，再将外置目录绑定到 /jffs。内置卷可另挂到 /cifs2。反向同步会删除部分仅存在于内置卷的文件。上游 [硬拔警告](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/usb2jffs/README.md#L270-L278) 说明了卸载钩子失效和文件丢失的风险。

原厂 router/rc/services.c 包含 /jffs/cert.tgz、/jffs/.sys/Permission、/jffs/.sys/TrafficAnalyzer 等路径，实际使用取决于配置。开机没有盘、运行中拔盘和盘仍连接但 I/O 阻塞是三种不同故障。原挂载点保持不变才能避免引入整卷切换风险。

建议以后仅让明确选择外置存储的插件在独立目录保存大文件。只在核心网络和管理服务就绪后检查目标卷身份和可写性。无盘时跳过该插件，禁止往空挂载目录或内置 JFFS 回填。不要在 httpd 中同步读盘。数据与配置分离，备份按插件恢复，避免整卷反向镜像。当前 v0.6 不访问 USB。

## 虚拟内存

GS7 58624 构建树 linux/linux-5.4.x/.config 启用 CONFIG_SWAP，未启用 ZSMALLOC，当前不能直接使用依赖它的 zram。目标文件系统含 BusyBox 的 mkswap、swapon、swapoff。以上是构建侧证据，未确认实机内存压力。

[启动脚本](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/swap/swap/init.d/M50swap.sh) 会启用 swapfile，[创建脚本](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/swap/swap/scripts/swap_make.sh) 包含格式化路径。交换页可能属于系统进程，掉盘时无法保证服务正常。内核 mm/page_io.c 与 mm/memory.c 的换入错误处理路径可返回 VM_FAULT_SIGBUS。先观察内存余量与换页需求，后续单独评估 zram，不自动格式化、启用 USB 交换或写入内置闪存作为交换区。
