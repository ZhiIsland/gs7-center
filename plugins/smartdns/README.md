# SmartDNS 隔离测试

SmartDNS 能暂存常用域名的查询结果。这个 P7 候选已在独立测试环境中跑通查询和缓存。**路由器上暂时不能安装**，也没有更改家中设备的上网设置。

## 测试范围

只在没有外网的 ARM64 容器中运行。测试程序临时启动 SmartDNS，经容器内的模拟服务器解析 `gs7.test`，不发送真实域名。服务只监听回环地址 `127.0.0.1:15453` 的 UDP 和 TCP，模拟服务器使用 `127.0.0.1:15454`。不开管理页面，不改系统 DNS，不使用 USB，不注册启动项。关闭测速、预取、持久缓存和查询日志，缓存上限 128 条。退出时销毁临时目录和容器。

- 先占用 UDP、TCP 端口各一次，确认启动前拒绝冲突。损坏压缩包不能写出程序。
- 用 UDP 分别查询 IPv4 和 IPv6 地址，核对返回结果。再用 TCP 重复查询，每个地址类型仅收到一次上游请求。
- 强制结束一次，检查端口释放。手动重启后再次确认查询和缓存，最后正常停止并检查端口。
- 以上在本地 Linux ARM64 非特权容器通过。一次测试中两次查询结束后进程常驻内存分别为 5,756 与 5,748 KiB。仅为短时采样，不代表 GS7 上的长期占用或速度。

设备接入前还要验证原厂 DNS 共存、上游异常时恢复、设备端安装与卸载、权限隔离和资源限制。启动前端口探测无法保证之后一定能绑定成功，仍需核对实际监听与查询结果。本原型没有接入市场、设备接口和开机流程。

## 上游来源

[pymumu/smartdns Release48.5](https://github.com/pymumu/smartdns/releases/tag/Release48.5) · [源码](https://github.com/pymumu/smartdns/tree/Release48.5) · [GPL v3 许可](https://github.com/pymumu/smartdns/blob/Release48.5/LICENSE)

直接使用上游 Linux aarch64 压缩包，未修改上游代码。仓库仅提供自研测试代码，不分发上游二进制。压缩包 9,216,268 字节，校验 SHA-256 后从内存中只读取主程序、musl 加载器和 libgcc 共 7,105,168 字节，逐项核对大小和摘要。跳过软链接、管理界面和安装脚本。

## 在开发电脑复核

需本地已有支持 Python 3 的 ARM64 审计镜像 `gs7-58624:audit` 和 Docker。在本目录执行。第一步从 GitHub 获取上游压缩包，只需联网一次。也可以把已下载的同版文件放入下方路径，直接从第二步开始。

```sh
mkdir -p .local
curl -fLsS --proto '=https' --proto-redir '=https' \
  https://github.com/pymumu/smartdns/releases/download/Release48.5/smartdns.1.2026.11.20-0147.aarch64-linux-all.tar.gz \
  -o .local/smartdns.tar.gz
```

下面的测试禁止容器联网，不开放宿主机端口，不挂载任何设备。

```sh
docker run --pull=never --rm --platform linux/arm64 --network none --cap-drop=ALL \
  --security-opt=no-new-privileges --read-only --user 65534:65534 --pids-limit 48 \
  --memory 128m --tmpfs /tmp:rw,exec,nosuid,nodev,size=20m,mode=1777 \
  -v "$PWD/.local/smartdns.tar.gz:/input.tar.gz:ro" \
  -v "$PWD/prototype.py:/test/prototype.py:ro" \
  -v "$PWD/test_offline.py:/test/test_offline.py:ro" \
  gs7-58624:audit python3 -B /test/test_offline.py
```

## 两个服务串联时的故障恢复

这是 P7-14 和 P7-17 共用的断网实验。测试程序在 ARM64 容器内将 AdGuard Home 和 SmartDNS 串联。广告过滤在前，允许的请求经过测试转发器再交给缓存，最后由模拟原厂服务回答。所有地址都在容器内。转发器仅处理指定测试域名的 UDP IPv4 地址查询，不适合接收实际网络流量。

| 测试条件 | 预期行为 |
|---|---|
| 缓存正常 | 相同请求复用缓存，广告域名不传给上游 |
| 缓存进程暂停或被强制结束 | 转发器等待缓存最多 120 毫秒，失败后尝试模拟原厂解析。只跳过缓存，仍先过滤广告 |
| 模拟原厂服务也不响应 | 转发器同样等待最多 120 毫秒，普通查询收到 SERVFAIL，广告域名仍被拦截 |
| 缓存重新响应 | 每次探测使用新测试域名，拒绝间歇应答。连续两次成功才恢复使用缓存 |
| 过滤程序被强制结束 | 测试主动直查原厂服务，明确报告未过滤。重新启动过滤程序后才恢复拦截 |
| 停止 | 确认两个进程结束、后台线程退出、临时文件删除，重新绑定所有测试用 UDP 和 TCP 端口 |

在中心仓根目录执行。先按上方说明准备 SmartDNS 压缩包和本地审计镜像，再把 [AdGuard Home 官方包](../adguardhome/README.md)放到 `plugins/adguardhome/.local/upstream.tgz`。两个文件均由脚本核对，不提交到仓库。

```sh
sh tests/dns_pair.sh
```

三轮离线测试通过。每轮先暂停并恢复缓存程序，再强制结束并手动重启。暂停后首次回退的客户端查询耗时 121.4 至 122.7 毫秒。每次回退查询设有 1 秒验收上限，早期测试进程设有 45 秒总时限。这些结果只反映合成请求，不代表路由器上的网络延迟或可用性。没有接管原厂 DNS、自动重启设备服务或更改防火墙。设备端故障处理、授权、真实并发和卸载仍待 M15 核验。

### P7-19 双服务安装与卸载

`sh tests/dns_pair.sh` 现在在断网 ARM64 容器中从两个指定上游原包生成 v2 包，再通过同一安装工具写入临时目录。配置与程序分开，启动前和停止后核对程序内容。运行时持有插件目录锁，拒绝同时卸载。校验失败的规则不会覆盖原配置。两个服务均停止后，先移除过滤程序，确认缓存程序文件仍在，再移除缓存程序。总时限 90 秒，容器内存上限 384 MiB，包含打包开销。

本轮仅验证开发工具与两个上游程序可配合使用。容器共用非特权身份，尚未验证设备分用户运行、原厂解析接管、闪存容量和实际网络故障恢复。
