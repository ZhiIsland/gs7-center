# 构建与验收

完整固件从 [gs7-firmware](https://github.com/ZhiIsland/gs7-firmware) 递归克隆，固件仓记录中心提交。中心仓原有 build.sh 只保留作早期回归，使用其指定的本地基线。不得把两个入口的输出混为同一次构建。

| 检查 | 执行位置 | 证据范围 |
|---|---|---|
| python3 tests/handbook.py、catalog.py、storage.py、api.py（均在 tests 下） | 中心仓 GitHub Actions 和本机 | 文档链接、目录一致性、外置路径检查、临时目录 C 接口测试 |
| python3 tests/package_lock.py、python3 tests/runner.py | 中心仓 GitHub Actions 和本机 | 多进程互斥、异常退出重试、超时和直接子进程回收 |
| python3 tests/async_memory.py | 原生 Linux x86 和 ARM64 CI | 用独立进程提交、轮询和回收，检查短时失效、互斥、失败及文件安全 |
| sh tests/memory_job.sh | 非 root Linux，需要 cc、OpenSSL 开发库和 timeout | 临时目录运行固定诊断，验证轮询、互斥、超时回收和重试。root 仅验证拒绝启动 |
| node tests/responsive.cjs | 中心仓 x86 CI 和本机 Chrome | 无需固件，模拟不同容器宽度和采样中断 |
| python3 -B tools/test_check_recovery.py | 固件仓 GitHub Actions 和本机 | 使用合成文件验证恢复工具的判定逻辑 |
| python3 tests/integration.py | 固件仓 GitHub Actions 和本机 | 子模块指针、合成页面注入和脚本语法 |
| bash tests/arm.sh | 已准备工具链的本机 | ARM64 容器中执行诊断、损坏拦截、修复、重新运行及卸载 |
| bash tests/run.sh | 有中心构建输出的本机 | 原厂菜单片段和模拟响应，需安装 Playwright 和 Chrome |
| node tests/pages.cjs --offline | 中心仓 x86 CI 和本机 | 使用测试专属回环 HTTP 服务提供本地市场下载，检查分类、版本选择、压缩包、同长度篡改、长度异常和文件选择期间的网络请求 |
| node tests/pages.cjs | 市场部署后 | 在线站点下载、窄屏布局和跨域读取 |
| 设备验收 | [独立测试环境](../planning/pending-manual-tests.md) | 登录、启停、网络、恢复及故障降级 |

推送检查不包含刷机和完整固件编译。中心仓 CI 只缓存浏览器测试的 npm 下载。固件仓更新中心指针或集成脚本时运行快速集成检查。集成脚本变更后复用本地基线检查打包结果。只有推送涉及 baseline/prepare.sh 或 baseline/Dockerfile* 的改动，或手动启动时才运行[整机任务](https://github.com/ZhiIsland/gs7-firmware/actions/workflows/baseline.yml)，只做临时构建与校验。每次改动应分别列出通过、失败和未运行的检查。

## 日常开发

在中心仓运行 `python3 tests/dev.py`。它并行执行手册、市场目录、设备下载包、存储边界、接口、并发、超时、修复故障、空间估算、浏览器布局、设置备份、外置目录模拟、SDK 和设备包解码检查。任一失败都会输出详情并返回非零状态。需要 Python 3.9+、C 编译器、Node.js、Playwright 和 Chrome。Linux 另需 OpenSSL 开发库。

完整的日常回归可运行 `python3 tests/dev.py --native --shell`，两个选项可单独使用。

- `--native` 运行 `bash tests/arm.sh --native`，在 ARM64 Linux 容器中编译、链接并运行诊断测试。首次需要联网构建 Alpine 开发镜像，后续复用镜像，测试容器断网。更新依赖时用 `docker build --platform linux/arm64 -t gs7-dev:arm64 - < tests/arm.Dockerfile` 重建。非 ARM64 宿主可能使用模拟器。
- `--shell` 使用本机已准备的原厂基线卷测试菜单和页面。无需重新编译固件。

Alpine 的 GCC、musl 与 OpenSSL 版本可能和路由器不同。原生回归通过后，涉及设备接口的改动仍需执行 `bash tests/arm.sh` 复核目标 SDK，并做离线集成。以上命令均不刷机。

## 设置备份、离线 SDK 和兼容性核查

- P6-09 使用本地 `gs7-dev:arm64` 镜像运行 `python3 -B tests/settings_restore.py`。在断网容器的临时文件系统内模拟内置卷类型，检查开关原值冲突、空间不足、并发写入及替换前后的故障。用 `node tests/backup.cjs` 检查模拟后台的备份、预览和恢复。真实 UBIFS 恢复另见 [M14](../planning/pending-manual-tests.md)。
- P3-04、P4-04 运行 `python3 -B tests/sdk.py`，核对独立包的固定脚本、摘要、权限和交叉替换拒绝。具体范围见 [SDK 说明](plugin-sdk.md)。这一步不安装设备插件。
- P8-01 按[兼容性清单](../../COMPATIBILITY.md)复核固定 rogsoft 快照。可用本地源码和对应的 Git 目录树记录离线核对，或通过 GitHub CLI 只读获取。另用 `python3 -B tests/compat_inventory.py --mtk` 只读核对虚拟内存 3.1 和 USB2JFFS 2.2.1 的 MTK 包。共 29 个普通文件，仅两个平台标识与 HND 源码不同。许可与实际兼容性未确认。

## 外置卷原型检查

在中心仓运行 `python3 -B tests/volume_guard.py` 检查合成挂载快照。预先准备上文的 `gs7-dev:arm64` 镜像后，运行 `python3 -B tests/volume_probe.py`。脚本在断网容器中编译只读探测程序，使用临时 tmpfs 检查挂载表、卷身份、路径、权限及容量。测试版注入延迟以模拟采样间目录替换和超时，随后复测原版。测试无需接入 USB，真实掉盘和内核 I/O 阻塞仍需 M07 验收。

## P7-11 DDNS-Go 网页安装

将官方包和校验文件放入上文的 `out/ddns-eval`。使用本地 ARM64 测试镜像执行 `python3 -B tests/ddns_fetch.py` 和 `python3 -B tests/ddns_upload.py`，分别验证固定来源下载与分块上传。下载测试用断网替身检查 curl 参数、降权、超时和校验失败。另将 [v6.18.3](https://github.com/jeessy2/ddns-go/releases/tag/v6.18.3) 的 `ddns-go_6.18.3_linux_arm64.tar.gz` 和同版 `checksums.txt` 放入 `out/ddns-next/`。运行 `node tests/ddns_upload.cjs` 验证浏览器确认、状态复核与卸载。均不访问路由器或真实 DNS。

先按[指南](../guide.md#ddns-go)准备官方 Linux ARM64 包和 `checksums.txt`，放在未跟踪的 `out/ddns-eval/`。浏览器测试需要 Chrome 与 Playwright，另两项需要本地 `gs7-dev:arm64` 镜像。下载测试需要 zlib 开发头文件，可从已有只读基线卷获取。

```sh
node tests/ddns_upload.cjs
python3 -B tests/ddns_versions.py
python3 -B tests/ddns_provider.py --upgrade
python3 -B tests/ddns_provider.py --upgrade --restart
python3 -B tests/ddns_provider.py --upgrade --sustained
python3 -B tests/ddns_upload.py --upgrade
python3 -B tests/ddns_upload.py
python3 -B tests/ddns_fetch.py
```

- 浏览器测试使用真实发布文件和模拟后台，检查 HTTPS 能力、只选文件不上传、二次确认、84 个分块、异常回执、关窗中止、提交响应丢失及成功刷新不启动。用虚拟时钟核对设备在线安装最多等待 150 秒。
- 上传测试在断网 ARM64 容器内调用管理处理函数，核对任务过期、中止、重复分块、摘要与写入。设备要求 `MemAvailable` 至少 64 MiB，本地上传从开始起限 180 秒。另见[存储预算](../architecture/storage.md)。
- 在线下载测试在容器内用模拟 curl 提供官方包，验证固定下载入口及错误路径。真实设备的 HTTPS 登录、时间、证书、GitHub 可达性、JFFS 写入和重启行为仍待 M09。公开市场不安装，HTTP 后台不上传。

## DDNS-Go 离线准备和暂存测试

先按[离线准备指南](../guide.md#ddns-go)获取 v6.18.2 两个上游文件。在中心仓运行以下测试。第一条只跑合成故障用例，第二条还验证真实发布包及禁止覆盖。第三条需要本地 `gs7-dev:arm64` 镜像，使用断网容器和临时目录检查安装器，覆盖权限、错误输入、空间不足、重复写入、故障重试和移除。三条命令都不会启动 DDNS-Go。

```sh
python3 -B tests/ddns_prepare.py
python3 -B tests/ddns_prepare.py ddns-go_6.18.2_linux_arm64.tar.gz checksums.txt
python3 -B tests/ddns_install.py ddns-go_6.18.2_linux_arm64.tar.gz checksums.txt
```

固件集成目标为 `/usr/sbin/gs7-ddns-install`，嵌入[安装器](../../tools/ddns_install.c)。检查镜像时单独核对该文件、固定目录和权限，确认没有上游客户端、密钥或启动项。安装器的 `install` 从标准输入读取固定长度的原始程序，`verify` 以共享锁逐块核对暂存文件的 SHA-256，不清理未完成的写入，`remove` 移除暂存客户端。不要将上游程序、凭据、设备配置及原始日志提交到仓库。实机检查见 M09。

## 服务监管与存储工具

将已核对的上游归档和 checksums.txt 置于不跟踪的 out/ddns-eval/，预先运行 `bash tests/arm.sh --native` 准备本地镜像。使用 `python3 -B tests/ddns_config.py` 检查配置规则，`python3 -B tests/ddns_service.py` 验证真实客户端与管理处理函数，`python3 -B tests/ddns_provider.py` 使用本地 Go 工具链生成独立 HTTPS 回环测试服务。仅使用合成凭据。运行 `python3 -B tests/ddns_status_ipc.py` 验证直接查询协议。测试容器只用本地模拟对端，不需要下载客户端。另运行 `python3 -B tests/volume_cli.py` 检查外置目录与模拟交换操作。

## ddns-go 隔离检查

从上游 v6.18.2 获取 Linux ARM64 压缩包与 checksums.txt，按 `tests/ddns_runtime.py` 的 IMAGE 预先拉取固定的 ARM64 Alpine 镜像。进入中心仓运行以下命令，将文件路径换成本机保存位置。

```sh
python3 -B tests/ddns_runtime.py ddns-go_6.18.2_linux_arm64.tar.gz checksums.txt
python3 -B tests/ddns_mock.py ddns-go_6.18.2_linux_arm64.tar.gz checksums.txt
```

脚本核对压缩包和二进制摘要，在断网容器内使用空配置启动，检查十次 IPv4 和 IPv6 TCP 监听后发送 SIGTERM。退出码 143 表示信号终止，不能证明应用完成了优雅退出。

`tests/ddns_mock.py` 在六个独立的 `--network=none` 容器内运行。对照组应等待联网，客户端未发出 IP 或回调请求。另五组仅在容器内将 `alidns.aliyuncs.com` 映射到 `127.0.0.1`，检查客户端从回环服务取得 `192.0.2.42`，向本地回调提交 `router.example.invalid` 的 A 记录请求，并正确记录 HTTP 200 成功和 503 失败。恢复组使用 `-f 2`，检查同一进程先收到 503、下一轮收到 200，未验证默认 300 秒间隔。地址变化组也使用两秒间隔，依次返回两次 192.0.2.42 和一次 192.0.2.43，检查回调次数并记录进程驻留内存、峰值与线程数。IPv6 组要求容器具有 ::1 地址，地址源通过 IPv6 回环提供 2001:db8::42，回调通过 IPv4 回环接收 AAAA 请求。以上检查不访问真实 DNS 服务，也不修改宿主机 hosts。

将脚本名分别换为 `tests/ddns_lifecycle.py` 和 `tests/ddns_supervisor.py` 可复测上游多实例行为和独立监管原型，两个参数保持不变。

## 修改页面时如何跳过整机编译

先执行 `bash tests/arm.sh` 生成 SDK 测试程序，再执行 `GS7_ARM_UI=1 bash tests/run.sh --source`。浏览器将中心请求转交断网 ARM64 容器内的测试程序，核对安装、异步运行、升级、再次运行及卸载。测试使用临时目录与模拟 HTTP 传输，不验证原厂登录或实际网络。

只改插件页面和弹窗时，先用 `node tests/responsive.cjs` 直接测试源码。如果需要同时检查原厂菜单、导航和状态栏，已有本地基线卷的开发者可运行 `bash tests/run.sh --source`。脚本只读挂载基线卷，在临时目录重新注入当前页面，截图和日志保存在 `out/source-ui/`，不替换已有镜像和打包页面。两种测试都需要 Playwright 与 Chrome，设备响应由测试模拟。

涉及原生接口或镜像内容时，仍需离线打包，再用不带参数的 `bash tests/run.sh` 验证打包时导出的页面。只有验证全量复现或更新基线时才需要从原始源码重新编译整机。

## 维护市场与早期构建入口

GitHub Pages 发布 main 分支的 /docs，无需自建服务。若使用自己的仓库，请同步修改 src/center.js 与测试中的站点地址。新增面板时，在 docs/catalog.json 添加 id、name、version、metrics、description，在 docs/panels/ 保存同名 JSON，去掉 description。使用 [SDK 的 pack-panel](plugin-sdk.md) 生成同名 `.tar.gz`，同步 `docs/market.js` 中的下载元数据，更新请递增版本。提交前运行以下检查。Linux 本机测试需要 OpenSSL 开发库，macOS 使用系统 CommonCrypto。

```sh
python3 tests/catalog.py
python3 tests/package_catalog.py
python3 tests/sdk.py
node tests/pages.cjs --offline
python3 tests/storage.py
python3 tests/api.py
```

本地预览可运行 `python3 -m http.server 8080 --directory docs --bind 127.0.0.1`。部署后使用已安装 Playwright 与 Chrome 的环境运行 `node tests/pages.cjs`，检查线上搜索、下载、移动端宽度和跨域响应。

### 早期离线集成

完整固件统一从 [gs7-firmware](https://github.com/ZhiIsland/gs7-firmware) 构建。下文为中心仓早期回归入口。

src/ 保存页面、图标、接口与原厂补丁。build.sh 依赖自行准备的 GS7 GPL 构建产物、Docker 卷 gs7-58624-validation 和工具镜像 gs7-58624:deps、gs7-58624:audit。卷内工作目录为 /work/src/asuswrt/release/src-mtk-7988_7990。仓库不包含厂商源码、预编译对象、编译环境和固件。仅克隆仓库无法完成整机打包。

构建环境就绪后运行 bash build.sh，再用 bash tests/arm.sh、bash tests/run.sh 检查 ARM64 接口及模拟管理页面。后者使用本地构建产物、Chrome 和 Playwright，模拟设备及市场响应。打包检查包含内核、设备树、文件差异、镜像头和散列校验，不能代替实机测试。

### P7-10 默认轮询间隔

执行 `python3 -B tests/ddns_provider.py --sustained`。使用与上节相同的输入，三个独立断网 ARM64 容器各启动一次客户端，等待下一次默认轮询，约需五分钟，另加容器准备时间。无需缩短间隔或重启客户端。测试在容器内把 IPv4 地址源和 DNSPod API 映射到回环 HTTPS，使用保留测试地址和模拟令牌。

| 首次请求 | 下一轮 | 本地观测 |
|---|---|---|
| 模拟 DNSPod 返回 503 | 同地址恢复为 200 | 300.07 秒后再次提交，活动状态由失败变为成功，成功时间从零变为有效值 |
| 修改 A 记录成功 | 地址不变 | 300.11 秒后再次读取地址，观察窗口内没有重复修改，保留上次成功时间 |
| 修改 A 记录成功 | 地址由 192.0.2.42 变为 192.0.2.43 | 300.02 秒后提交新地址，成功时间更新 |

各组检查同一客户端进程仍在运行、停止后清除配置并移除程序。此处服务商成功仅指模拟接口返回成功。地址不变时仍可能看到上一条成功事件，不能把读取状态的时间当作新的成功时间。未测试真实 WAN 重连、权威 DNS 或设备重启。

### P7-15 异常退出后继续更新

使用与 P7-10 相同的固定版本和断网环境。下面两条命令只在专用容器中结束测试客户端，不向主机上的 DDNS-Go 发送信号。

```sh
python3 -B tests/ddns_provider.py --restart
python3 -B tests/ddns_provider.py --restart --usb
```

模拟 DNSPod 依次核对四个不同的 IPv4 地址。第一次启动、两次自动重启都要收到正确的更新请求，且最后成功时间必须递增。每次提交后结束客户端，第三次退出后检查监管进程已退出、配置未变、未出现第四轮查询且能重新保存。手动启动才提交第四个地址，最后停止并清除测试数据。

外置组先移除内置副本，再从模拟卷启动。首次启动后暂时移走卷上的程序文件，两次重启使用已验证的内存副本。重试用尽后，文件仍缺失时拒绝新启动。还原文件后才允许手动启动。模拟卷未拔出，未启用虚拟内存。真实断电、介质损坏和联网解析另测。

## P6-08 外置程序与自动解析

准备与 P7-11 相同的本地发布包，使用已有 ARM64 测试镜像和本地 Go 工具链。以下命令不联网，不需要真实存储设备或 DNS 账号。

```sh
python3 -B tests/volume_ddns.py
python3 -B tests/ddns_provider.py --usb
python3 -B tests/ddns_provider.py --usb --sustained
```

首项在 tmpfs 模拟挂载身份，注入写入中断、同步失败和卷丢失，检查原件及匿名文件回收。后两项先导出并校验，启动前确认内置客户端不存在，由外置程序启动路径运行固定版本。短测核对 Cloudflare 和 DNSPod 的新增与修改。长测并行等待三个 DNSPod 场景的默认刷新周期。回环结果只能证明模拟服务收到预期请求，无法证明公网解析生效。真实 ext4 上的文件语义与完整镜像回读请查[固件验证记录](https://github.com/ZhiIsland/gs7-firmware/blob/main/docs/validation.md)。

另用 `python3 -B tests/ddns_fetch.py` 在同一隔离环境走网页直装 USB。固定下载助手接收模拟 curl 返回的官方包，验证低内存、超时、错包、中断、同步失败和挂载消失。检查设备侧没有内置程序，目标重复时拒绝覆盖。

本次外置启动的回环测试中，首轮 503 后经过 300.01 秒重试并收到 200。地址不变组在 300.01 秒后再次取值，没有重复写入。地址变化组在 300.03 秒后提交新地址。三组均完成停止和清理。

## 首次登记专用 U 盘

- `python3 -B tests/volume_cli.py` 使用模拟挂载与临时文件系统，覆盖空盘、非空目录、重复登记、同时写入、同步失败和中途中断。
- `python3 -B tests/volume_web.py` 在断网 ARM64 环境复核网页任务，要求领取候选列表，拒绝过期、错盘和重复提交。
- `node tests/responsive.cjs` 使用模拟数据验证小屏选择和确认步骤。macOS 可能有更新进程继承浏览器的输出连接。四个浏览器测试在自身的清理流程结束后，最多再等待 1.5 秒退出，保留测试失败状态。不会结束其他浏览器或更新进程。
- [固件仓验证记录](https://github.com/ZhiIsland/gs7-firmware/blob/7a7692f/docs/validation.md)覆盖从空白 ext4 虚拟盘登记到安装、迁移和交换文件操作。来宾预先设置盘的专用权限，不代表实机默认挂载的盘能直接登记。

### 运行状态查询对照

`python3 -B tests/ddns_service.py` 在同一模拟后台进程和运行中的客户端上，交替执行 6 轮，每轮每条路径 100 次。旧路径用仅供测试的 `GS_TEST_DDNS_LEGACY_STATUS` 开关。校验每条响应、进程创建次数、客户端身份和打开的文件数量。CPU 为模拟后台自身与其回收的辅助进程合计，不含监管进程、客户端、浏览器或网络。

本地断网 ARM64 连续三次，每次每条路径 600 次查询。旧路径分别消耗 152.508、179.622、203.750 毫秒 CPU，新路径为 2.085、2.202、2.265 毫秒。累计经过时间分别为 152.334、178.565、203.046 毫秒和 3.348、3.772、3.718 毫秒。每次新建辅助进程从 600 次降到 0 次。停止态两条路径均每次查询调用一次辅助程序。测试为连续请求，真实窗口前台每 10 秒刷新一次，不能推算为整机或网络提速。

## P9-07 运行中的空闲等待

`python3 -B tests/ddns_status_ipc.py` 也会编译 `tests/ddns_wait.c`。模拟日志管道提前关闭后仍能响应控制，再让子进程恰好在退出检查与休眠之间结束，验证待处理信号唤醒等待且进程已回收。测试只在容器内操作自建子进程。

`python3 -B tests/ddns_service.py` 对同一官方客户端、同一配置和容器分别启动带 `GS_TEST_DDNS_LEGACY_WAIT` 的对照版与默认版本。前者保留 250 毫秒间隔。每次开始后稳定 1 秒，在没有状态请求的 4 秒内，用监管进程的 voluntary_ctxt_switches 与用户、内核 CPU 时钟计数作比较，再验证同一客户端仍在运行且能手动停止。两轮对照版各 17 次，新版为 1 和 2 次，四个窗口均未观测到完整的 CPU 时钟计数增量。主动上下文切换也可能来自日志等活动，不能直接换算成电量、整机 CPU 或网速。

### P9-08 内置容量读数

运行 `python3 -B tests/storage_snapshot.py`。断网 ARM64 容器在同一进程中处理 256 次 HTTPS 状态请求，模拟每次变化的空间。覆盖只读、零块、无效块大小、可用量超过总量、溢出和读取失败。另运行 `python3 -B tests/settings_restore.py` 检查恢复时空间突然不足仍拒绝写入。

以存储工具开启、无进行中的上传为条件，插桩统计中心显式调用。旧版 51a7a45 的 256 次正常查询调用 256 次路径容量查询、512 次描述符容量查询和 512 次挂载类型查询。新版分别为 0、256、256。计数不代表底层系统调用、闪存读写次数或实机提速比例。
