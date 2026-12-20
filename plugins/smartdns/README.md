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
