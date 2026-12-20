# GS7 与 Koolshare 插件兼容性

**GS7 暂不直接安装 Koolshare 插件包。** 想用虚拟内存或把 DDNS-Go 装到 U 盘，可在软件中心打开「存储空间」，参考[操作指南](handbook/reference/usb.md)。没有 U 盘时仍可使用内置功能。

以下为对 [rogsoft 固定版本](https://github.com/koolshare/rogsoft/tree/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6)、mtksoft 实际发行包和 GS7 58624 GPL 构建目录的静态核对。未执行第三方安装脚本或程序。

## 插件范围

[开发指南](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/华硕路由器软件中心开发指南.md) 将 GS7 列入 MTK/AArch64，对应 mtksoft 分发平台。不要把默认 HND 包用于 GS7。二进制架构相同仍需检查动态库、内核功能、配置和服务接口。以 [ROG 工具箱安装脚本](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/rog/rog/install.sh) 为例，依赖 /koolshare、base.sh 和 skipd。原厂构建产物中未找到 /koolshare 和 /usr/bin/skipd。当前中心不提供其 DBus、httpdb、/_api 和脚本调度环境，无法直接运行这些包。

| 候选 | 参考方向 | 前提 |
|---|---|---|
| [ROG 工具箱](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/rog/rog/scripts/rog_status.sh) | 只读温度及硬件状态 | 核实 GS7 的 mwctl、ra0/rai0 和温度单位 |
| [ddns-go](https://github.com/jeessy2/ddns-go) | 多服务商动态域名解析 | 禁用独立 Web 页面，配置由中心管理 |
| [frpc](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/frpc/build.sh) 和 [Tailscale](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/tailscale/build_mtk.sh) | 评估 ARM64 上游版本 | 单独验证资源占用、网络权限和卸载恢复 |

当前市场提供三款浏览器面板，以及内存诊断和系统运行时间两款只读设备插件，各有 1.0 和 1.1 两版。DDNS-Go 链接上游原包。接入其他可执行插件前需逐项核对许可、来源、完整性、权限与回滚。

## P8-01 逐包核对

固定 [rogsoft a5d6c35](https://github.com/koolshare/rogsoft/tree/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6) 的两个目录共 38 个 Git 文件。版本来自各自的 `config.json.js`、外层和内层 `version`，三处相符。两份内层 `.valid` 均为 `hnd`，而[开发指南第 164 行](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/华硕路由器软件中心开发指南.md#L164)将 GS7 列在 `mtksoft`。以下先列 Git 源码，再对照实际发行包。

| 模块与版本 | 平台、二进制和依赖 | GS7 处理方式 |
|---|---|---|
| [虚拟内存 3.1](https://github.com/koolshare/rogsoft/tree/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/swap) | `hnd`。模块内没有 ELF 文件。脚本调用系统的 mkswap、swapon、swapoff 和 mkfs.ext3，另有挂载钩子。页面从 `Module_swap.asp` 第 119 行访问 `/_api` | 功能已独立实现。原包仍需兼容接口，不接入格式化和自动启用逻辑 |
| [USB2JFFS 2.2.1](https://github.com/koolshare/rogsoft/tree/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/usb2jffs) | `hnd`。包含一个 ELF 程序 `bin/ws`。页面在 `Module_usb2jffs.asp` 第 257 行使用 `/_api`。依赖挂载、卸载和停服钩子，以及 UBIFS 或 JFFS2 分支 | 不支持整卷替换。只在管理员明确选择时把指定插件的程序放到外置目录 |

两份 `install.sh` 均在第 2 行加载 `/koolshare/scripts/base.sh`，第 43 行检查 `/koolshare`、`/usr/bin/skipd` 和内核版本。两者用 nvram 读取设备设置，用 dbus 管理插件配置，脚本通过 http_response 返回结果。即使脚本能由系统 shell 解析，这些服务也不会随之出现。

USB2JFFS 内的 [ws](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/usb2jffs/usb2jffs/bin/ws) 为 3,159,552 字节，小端 ELF32 ARM，SHA-256 为 `a8de08934c4d274327a395e48bc5dd824a68ffabe22440a4bf9a30b36c2cd049`。外层程序头没有 PT_INTERP 和 PT_DYNAMIC，文件内有 UPX 标记。未解包或执行，不能认定运行时无需动态库。58624 目标根文件系统使用 `ld-musl-aarch64.so.1`，内核虽有 CONFIG_COMPAT，仍需核实芯片对 32 位用户态的支持和实际运行库。

### GS7 平台实际发行包

[平台选择脚本](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/softcenter/softcenter/bin/sc-endpoint#L34) 将 GS7 映射到 mtksoft。[分发地址](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/softcenter/softcenter/bin/sc-endpoint#L168-L169)和[市场目录路径](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/softcenter/softcenter/webs/Module_Softcenter.asp#L450)指向[KoolCenter 平台目录](https://asusgo.koolcenter.com/mtksoft/softcenter/app.json.js)。2026-12-20 查到 49 项，目录 SHA-256 为 `8acbf39fe9484a1879f6172575ac2e718283d85e1b121a90c221a4caa73ad0a3`。本次仅核查下表两项。公开目录会随上游更新。

| 模块 | 版本化地址，相对 `https://asusgo.koolcenter.com/mtksoft/` | 压缩字节数 | SHA-256 |
|---|---|---:|---|
| 虚拟内存 3.1 | `swap/swap-f66f73bb7dd8.ver.tar.gz` | 35,580 | `62f810c06e96ce7bc653a38d279d9fcf83350f615782cda9cd0e74e16540e54d` |
| USB2JFFS 2.2.1 | `usb2jffs/usb2jffs-bfb3fb2716d5.ver.tar.gz` | 3,200,132 | `dd6ca211b58c48ba7583c21df3542b3c48f3db6fd94a598c0eb3ff843349cbe3` |

按包内路径、长度和 Git 文件对象逐一比较，共 10 和 19 个普通文件。每包只有 `.valid` 的内容从 `hnd` 变成 `mtk`，其余 27 个文件与固定源码相同。没有比较归档时间和权限。两个安装脚本仍检查 `/koolshare` 和 `/usr/bin/skipd`，MTK 包内的 ws 仍为上文所列 32 位 ARM 文件。平台标记不能证明安装依赖已满足。

### 来源与许可

固定快照的根目录、这两个模块目录和两份 MTK 发行包均未发现独立的 LICENSE 或 COPYING。可公开浏览源码不代表已获得复制、修改或分发脚本、图标以及 ws 的授权。本项目仅记录接口和行为，不打包这两个模块。上游清单里的 MD5 仅用于版本对应，不能作为安装授权。

**P8-02 选型。** 两个原包均未通过[插件审核](PLUGIN_POLICY.md)，未加入在线市场。虚拟内存继续使用独立实现。USB2JFFS 涉及整卷替换、停服与挂载钩子，当前保留原有 JFFS。若后续提出兼容样例，需要先确认许可、可执行程序依赖和必要的接口范围，再按 [M10](handbook/planning/pending-manual-tests.md) 验证安装、配置、启停、升级、卸载与恢复。

### 如何复核

以下命令在电脑上执行。前两条分别核查 Git 源码和 MTK 发行包，需要 GitHub CLI，第二条另需 curl。后两条使用已保存的递归 Git 目录树与对应文件离线核查。MTK 目录下保留 `softcenter/app.json.js` 及上表的相对路径。所有检查都不执行上游脚本和程序，不连接路由器。

```sh
python3 -B tests/compat_inventory.py --github
python3 -B tests/compat_inventory.py --mtk
python3 -B tests/compat_inventory.py --source /path/to/rogsoft --tree /path/to/rog-tree.json
python3 -B tests/compat_inventory.py --mtk-dir /path/to/mtksoft --tree /path/to/rog-tree.json
```

MTK 模式只读取固定网址，不执行目录中的 JavaScript，也不使用目录下发的地址下载。先核对版本和压缩包 SHA-256，再在内存读取 tar 成员。若版本或文件已变动，需重新审查。

[核对工具](tests/compat_inventory.py)检查固定文件清单、每份文件的长度及 Git 对象编号，列出版本、平台标识、ELF 信息和首次命中依赖关键字的行号。快照清单 SHA-256 为 `f6daab92e949c1fd39bb0c151383b3b55431aad7843493466af7d098eb0b1e20`。行号是供人工复查的线索，动态命令和运行分支需要另外验证。原厂目标树的对照位置为 `linux/linux-5.4.x/.config` 和 `router/aarch64-musl/target`。

## JFFS 与 USB

[USB2JFFS 切换脚本](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/usb2jffs/usb2jffs/scripts/usb2jffs_config.sh#L172-L225) 把原目录复制到外置盘，卸载 /jffs，再将外置目录绑定到 /jffs。内置卷可另挂到 /cifs2。反向同步会删除部分仅存在于内置卷的文件。上游 [硬拔警告](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/usb2jffs/README.md#L270-L278) 说明了卸载钩子失效和文件丢失的风险。

原厂 router/rc/services.c 包含 /jffs/cert.tgz、/jffs/.sys/Permission、/jffs/.sys/TrafficAnalyzer 等路径，实际使用取决于配置。开机没有盘、运行中拔盘和盘仍连接但 I/O 阻塞是三种不同故障。原挂载点保持不变才能避免引入整卷切换风险。

GS7 保留原有 JFFS 挂载。DDNS-Go 可直装、导出或回迁，外置目录仅存放经校验的客户端，配置和令牌留在路由器。管理员 手动发起操作后由独立进程确认卷身份、位置和容量。开机和登录不等待 U 盘，缺盘时外置启动失败，不会自动回填内置存储。[首次登记和断网虚拟机记录](https://github.com/ZhiIsland/gs7-firmware/blob/main/docs/validation.md)不包含实际 GS7 掉盘测试。

## 虚拟内存

GS7 58624 构建树 linux/linux-5.4.x/.config 启用 CONFIG_SWAP，未启用 ZSMALLOC，当前不能直接使用依赖它的 zram。目标文件系统含 BusyBox 的 mkswap、swapon、swapoff。以上是构建侧证据，未确认实机内存压力。

[启动脚本](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/swap/swap/init.d/M50swap.sh) 会启用 swapfile，[创建脚本](https://github.com/koolshare/rogsoft/blob/a5d6c35907d14ac5af20e4cdf02b6ddb15e689c6/swap/swap/scripts/swap_make.sh) 第 165 行含格式化分区的命令。GS7 只在已登记的专用 ext4 卷上手动管理 16、32、64、128 MiB 交换文件。四档均在 ARM64 虚拟机中完成创建、启用、4 MiB 读写回验、停用和删除。**交换区活动时严禁拔盘。**交换页可能属于系统进程，掉盘时无法保证服务正常。内核 mm/page_io.c 与 mm/memory.c 的换入错误处理路径可返回 VM_FAULT_SIGBUS。先观察内存余量与换页需求，后续单独评估 zram，不自动格式化、启用 USB 交换或写入内置闪存作为交换区。

## ddns-go 适配验证

初装、在线下载和外置卷选用 [jeessy2/ddns-go v6.18.2](https://github.com/jeessy2/ddns-go/releases/tag/v6.18.2) Linux ARM64 版本，MIT 许可，重新分发需保留授权声明。本仓库不分发上游程序。

- 官方包 4,319,464 字节，解压后可执行文件 10,879,138 字节。已核对 GitHub 发行文件摘要及 checksums.txt，包 SHA-256 为 `98ab717c0519096f98dbca59f423092e038e4ced5d284d086438437c3b3a3173`。使用 `python3 tests/ddns_inspect.py ddns-go_6.18.2_linux_arm64.tar.gz checksums.txt` 可离线核对架构、大小与摘要。清单应取自可信来源。
- [上游入口](https://github.com/jeessy2/ddns-go/blob/v6.18.2/main.go#L125-L182) 支持 -noweb。在禁网、非特权 ARM64 容器中验证进程可启动和终止，等待网络时无 TCP 监听，单次 RSS 约 9 MiB。未测试联网更新或实机性能。
- [中心服务页](handbook/guide.md#ddns-go)支持内置或外置安装、配置、手动启停和卸载。客户端使用 `-noweb`，沿用路由器的 HTTPS 管理入口。已通过 Cloudflare 与 DNSPod 模拟回环，未验证真实域名更新。服务状态和 DNS 生效需要分别确认。

内置程序可通过[官方 v6.18.3 原包](https://github.com/jeessy2/ddns-go/releases/tag/v6.18.3)升级。两个版本等长，按[双版本摘要](handbook/architecture/plugin-system.md#内置-ddns-go-的双版本切换)识别。新版通过断网 ARM64 模拟服务商的 300 秒轮询，覆盖首次提交失败后重试、地址不变跳过、地址变化更新，三项均回退并比对程序与配置。尚未验证真实服务商和设备。
