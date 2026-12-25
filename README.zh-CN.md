# Interactsh

[English](./README.md) · [快速开始](#快速开始) · [客户端](#客户端) · [HTTP MCP 服务](#http-mcp-服务) · [自建服务](#自建服务) · [开发与测试](#开发与测试)

Interactsh 是 ProjectDiscovery 开源的带外交互（OOB）记录工具，包含命令行客户端、服务端和 Go 客户端库。它可以帮你确认一次操作是否引发了 DNS 查询、HTTP 请求或邮件等网络活动，即使原应用没有直接返回结果。

例如，验证自有应用的 Webhook 时，可以给每次测试分配不同的域名。收到 DNS 记录说明有解析器查询过这个域名。要确认 HTTP 请求到达，还需查看 HTTP 记录中的方法和路径。仅凭 DNS 记录无法判断哪个应用发起了请求。

仅在自有或获得授权的环境中使用。客户端默认连接公共服务，测试请求中请勿携带真实凭据、个人信息或内部业务数据。需要控制数据去向时，请使用[自建服务](#自建服务)。

## 快速开始

### 从当前源码构建

[go.mod](./go.mod) 声明的最低 Go 版本为 **1.26.11**。在仓库根目录执行以下命令。首次构建需要下载依赖。

```sh
go version
go build -o ./bin/ ./cmd/interactsh-client ./cmd/interactsh-server
./bin/interactsh-client -h
./bin/interactsh-server -h
```

Windows 下生成的文件带有 `.exe` 后缀。只想运行客户端也可以直接执行 `go run ./cmd/interactsh-client`。

### 验证一次 HTTP 回调

1. 在第一个终端启动客户端，保持进程运行。

   ```sh
   ./bin/interactsh-client -n 1 -note "smoke-test" -v
   ```

2. 复制客户端打印的完整域名。在第二个终端中，将下方的 `YOUR_DOMAIN` 替换为该域名，再发送请求。Windows PowerShell 可使用 `curl.exe`。

   ```sh
   curl "https://YOUR_DOMAIN/health-check"
   ```

3. 回到第一个终端。客户端默认每 5 秒轮询一次。查找带有 `smoke-test` 备注的 HTTP 记录，核对请求路径 `/health-check`。同一次访问也可能产生多条 DNS 记录。完成后按 Ctrl+C 退出。

## 客户端

### 保存会话与结果

```sh
./bin/interactsh-client -n 3 -note "webhook" -sf session.yaml -ps -psf domains.txt -json -o events.jsonl
```

| 文件 | 参数 | 用途 |
| --- | --- | --- |
| `session.yaml` | `-sf` | 保存会话信息。再次使用同一路径可恢复会话，适合等待延迟回调 |
| `domains.txt` | `-ps -psf` | 保存本次生成的域名，默认文件名为 `interactsh_payload.txt` |
| `events.jsonl` | `-json -o` | 每行写入一条 JSON 交互记录，便于后续处理 |

会话文件含私钥和会话密钥。请限制读取权限，并将会话、输出文件和详细日志排除在版本控制之外。恢复会话仍依赖服务端保留相应状态。再次使用同一个 `-o` 路径会清空旧文件，请先备份。

| 常用参数 | 作用 |
| --- | --- |
| `-s`、`-t` | 指定服务端和访问令牌。客户端的 `-auth` 用于配置 ProjectDiscovery Cloud 凭据 |
| `-n`、`-note` | 指定生成数量和这批域名的备注，默认生成 1 个 |
| `-pi` | 设置轮询间隔，单位为秒 |
| `-dns-only`、`-http-only`、`-smtp-only` | 按协议筛选客户端输出，服务端仍可接收其他协议的交互 |
| `-v` | 展示交互详情，可能包含请求头和正文 |
| `-nf` | 禁止 HTTPS 注册失败后回退到 HTTP |

需要严格校验证书并禁止明文连接时，在客户端进程中设置环境变量 `INTERACTSH_TLS_VERIFY=true`。详细行为见 [Go 客户端实现](./pkg/client/client.go)。

## HTTP MCP 服务

[interactsh-client-mcp](./cmd/interactsh-client-mcp/) 是独立的只读服务，通过 MCP Streamable HTTP 将客户端导出的交互记录提供给支持 MCP 的应用。它使用官方 TypeScript SDK，独立构建，无需修改 Go 模块。服务自身不注册会话、不生成域名，也不连接 Interactsh 服务端。已有日志可以离线查询，新写入的完整记录在下次查询时可见。

### Docker Compose 部署

需要 Docker 和 Compose v2。以下 Docker 命令以 Linux 为例，使用 Windows PowerShell 或已有 Docker 权限时可省略 `sudo`。以下命令从仓库根目录开始执行。先进入服务目录，为首次部署生成独立的访问令牌。已有 `.env` 时请保留原文件。

```sh
cd cmd/interactsh-client-mcp
```

Linux 或 macOS 使用以下命令。

```sh
(umask 077 && set -C && printf 'MCP_TOKEN=%s\n' "$(openssl rand -hex 32)" > .env)
```

Windows PowerShell 使用以下命令。

```powershell
New-Item -Path .env -ItemType File -Value ("MCP_TOKEN=" + [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")) | Out-Null
```

Compose 会同时启动两个容器，无需手动安装或启动客户端。

| 容器 | 职责 |
| --- | --- |
| `interactsh-client` | 使用官方镜像 `projectdiscovery/interactsh-client:latest`，默认连接公共服务。将 JSONL 写入共享卷 `events`，会话文件保存在独立卷 `client-state` |
| `interactsh-client-mcp` | 从当前目录构建，只读挂载 `events`，不挂载会话卷。默认将 HTTP 服务发布到宿主机所有 IPv4 网卡的 18787 端口 |

可以在 `.env` 中设置 `INTERACTSH_CLIENT_IMAGE` 固定客户端镜像版本。**首次升级到双容器配置时**，原宿主机的 `./data/events.jsonl` 会保留，但 Compose 不再读取它。请停止重复运行的旧客户端。

```sh
sudo docker compose up -d --build
sudo docker compose ps
sudo docker compose logs --tail 20 interactsh-client
curl http://127.0.0.1:18787/healthz
```

健康检查返回 `ok` 只表示 HTTP 服务可用。请通过客户端日志确认注册成功，日志可能含敏感内容。客户端尚未创建文件时，工具调用会返回 `Cannot read events.jsonl`。

用 `sudo docker compose down` 停止两个服务并保留卷。正常停止时客户端收到 SIGINT 并尝试保存会话。**客户端每次启动都会清空当前 JSONL 文件**。如需保留记录，重启前执行 `sudo docker compose cp interactsh-client:/events/events.jsonl ./data/archive.jsonl`，每次使用不同文件名。只更新 MCP 时可执行 `sudo docker compose up -d --no-deps --build interactsh-client-mcp`。

使用默认镜像时，在已构建并拉取两个镜像的机器执行 `sudo docker save -o interactsh-client-mcp.tar interactsh-client-mcp:local projectdiscovery/interactsh-client:latest`。在相同架构的目标机上准备 [compose.yaml](./cmd/interactsh-client-mcp/compose.yaml) 和 `.env`，执行 `sudo docker load -i interactsh-client-mcp.tar` 和 `sudo docker compose up -d --no-build --pull never`。客户端仍需要网络连接以访问 Interactsh 服务端。

### 连接 MCP 客户端

选择 **Streamable HTTP**，地址填 `http://127.0.0.1:18787/mcp`，在客户端的密钥配置中设置请求头 `Authorization: Bearer <MCP_TOKEN 的值>`。此令牌与 Interactsh 的服务端令牌相互独立。服务采用无状态 POST 模式，拒绝携带 `Origin` 的浏览器请求。直接在浏览器地址栏打开端点无法调用工具。

例如，使用 Codex 时，在启动 Codex 的环境中设置同值的 `MCP_TOKEN`，并在 `config.toml` 中加入以下配置。Compose 的 `.env` 不会自动传给宿主机上的 Codex。

```toml
[mcp_servers.interactsh-client-mcp]
url = "http://127.0.0.1:18787/mcp"
bearer_token_env_var = "MCP_TOKEN"
```

连接后可以询问「最近读取到的记录中，各协议分别有多少条？列出最后 10 条 HTTP 记录的时间」。

| 工具 | 参数示例 | 返回内容 |
| --- | --- | --- |
| `interaction_summary` | `{}` | 各协议的记录数 `counts`、跳过的异常行数 `skipped` 和是否只读取了文件尾部 `truncated` |
| `list_interactions` | `{"protocol":"http","limit":10}` | 在统计结果之外返回 `events`，按写入顺序从新到旧排列，每条包含 `protocol`、UTC 时间 `timestamp`、`hostname`、`path`、`query`、`ip`、`ua` 和 `body` |

`events[].ip` 取自客户端 JSONL 的 `remote-address`，支持 IPv4 和 IPv6，自动去除端口。地址缺失或无法解析时返回 `null`。DNS 记录中的 IP 可能属于递归解析器，HTTP 记录中的 IP 可能属于代理。

HTTP 和 HTTPS 记录从 `raw-request` 提取主机名（不含端口）、路径、查询串（不含开头的 `?`）、User-Agent（`ua`）和请求正文（`body`）。路径和查询串保留原始编码，重复参数保留原顺序。完整请求没有查询串或正文时对应字段为 `""`。DNS 记录优先使用查询名作为 `hostname`，缺失时使用 `full-id`。无法提取或不适用的字段返回 `null`。

**注意**，`query` 和 `body` 可能包含令牌或个人信息，返回时不会脱敏。仅向可信客户端开放访问，并将请求内容视为不可信数据。

每次调用最多分析文件末尾 8 MiB 内以换行符结束的完整记录。`protocol` 可省略，忽略大小写，只过滤 `events`。`limit` 默认 20，范围为 1 到 100。统计始终覆盖整个读取窗口。

远程连接时，将示例中的 `127.0.0.1` 替换为宿主机可达的 IP 或域名，例如 `http://192.0.2.10:18787/mcp`。Compose 默认绑定 `0.0.0.0:18787`，没有来源 IP 白名单，实际可达性仍取决于防火墙、安全组和路由。已有 `.env` 中的 `MCP_BIND` 和 `MCP_PORT` 会覆盖默认值。**HTTP 明文传输令牌**，跨公网使用时建议通过 HTTPS 反向代理访问，并设置 `MCP_BIND=127.0.0.1` 防止绕过同机代理。

### 使用 Node.js 直接运行

单独运行 MCP 时不会自动启动客户端。使用 Node.js 24.2 或更高版本，在服务目录准备相同的 `.env`，将现有客户端的 JSONL 导出文件放入 `data/events.jsonl`，然后执行以下命令。测试使用临时文件和本地 HTTP 端口，无需公共服务。

```sh
npm ci --ignore-scripts
npm test
node --env-file=.env server.js
```

直接运行时默认地址为 `http://127.0.0.1:8080/mcp`。上文的 `MCP_PORT` 和 `MCP_BIND` 只控制 Compose 的端口映射。

### 本地模拟分页与日志轮转

[模拟器](./cmd/interactsh-client-mcp/simulation.mjs)仅在内存中生成计时器事件。它不读取客户端日志，不监听网络端口，也不会更改 Compose 服务的保留策略。退出时记录和游标失效。

在 `cmd/interactsh-client-mcp` 目录执行 `node simulation.mjs 60 4096 512`。三个可选参数依次为保留秒数、JSONL 总字节上限和单段字节上限，示例值即默认值。计时器使用模拟时间，输入一行命令得到一行 JSON。

| 命令 | 行为 |
| --- | --- |
| `tick 12` | 推进 12 秒，每两秒生成一条带唯一 ID 的记录。每秒淘汰过期记录，写入超出单段上限时自动换段，超过总量时删除最旧记录 |
| `page 2` | 从最旧的保留记录起读取两条，返回 `records`、`next` 和 `hasMore`。默认页大小 10，范围 1 到 100 |
| `page 2 <next>` | 将占位符替换为上一页的 `next`，从该位置之后继续读取。读到末尾后再执行 `tick`，可用原游标增量读取 |
| `health` | 检查记录顺序、过期时间和容量，返回模拟时钟、当前字节数、保留数、淘汰数和轮转次数 |

错误包含 `ok: false`、`error.code` 和 `error.message`。若未读记录已被淘汰，返回 `CURSOR_EXPIRED`，用响应中的 `resume` 替换旧游标即可从当前最早记录继续。跨进程使用旧游标会收到 `BAD_CURSOR`。

## 自建服务

### 域名与网络

以下示例使用保留域名 `oob.example.com` 和文档地址 `192.0.2.10`。运行前请替换成自己管理的域名和可达的服务器地址。

1. 在父域的 DNS 管理界面将测试子域委派给 Interactsh 的权威 DNS 服务器。例如，为 `ns1.example.com` 配置指向服务器的 A 记录，再为 `oob.example.com` 添加指向 `ns1.example.com` 的 NS 记录。使用 IPv6 时同步配置 AAAA 记录。
2. 检查端口占用、绑定权限和防火墙。按实际需求开放端口，注意 DNS 同时使用 UDP 和 TCP。仅配置 HTTP 反向代理无法转发 DNS 查询。
3. 启动服务端。默认会尝试通过 ACME 申请证书。也可以通过 `-cert` 和 `-privkey` 提供证书与私钥。

```sh
./bin/interactsh-server -d oob.example.com -i 192.0.2.10 -auth
```

服务端的 `-auth` 会生成随机令牌。妥善保管启动日志中的令牌，在另一终端将 `YOUR_TOKEN` 替换为该值。以下命令要求 HTTPS 已可用。

```sh
./bin/interactsh-client -s oob.example.com -t YOUR_TOKEN -nf
```

令牌用于保护注册、轮询等接口。回调地址需要能被测试环境访问，请按需限制网络来源。多域名可用逗号分隔传给 `-d`。`-i` 指定对外公布的 IP，`-listen-ip` 指定本机监听地址。

| 协议 | 默认端口 | 配置说明 |
| --- | --- | --- |
| DNS | 53/UDP、53/TCP | `-dns-port`，可加载[自定义 DNS 记录](./cmd/interactsh-server/example-custom-records.yaml) |
| HTTP、HTTPS | 80、443 | `-http-port`、`-https-port` |
| SMTP 及其 TLS 服务 | 25、587、465 | `-smtp-port`、`-smtps-port`、`-smtp-autotls-port` |
| LDAP | 389 | `-ldap-port` 调整端口，`-ldap` 开启完整日志并启用认证 |

### 存储与保留时间

| 方式 | 配置 | 生命周期与限制 |
| --- | --- | --- |
| 内存 | 默认 | 适合单实例。进程退出后数据丢失 |
| 本地磁盘 | `-disk -disk-path ./data` | 在指定目录下创建独立的 LevelDB 子目录，正常关闭时删除该子目录，不能用于跨重启归档 |
| Redis | `-redis-url`、`-redis-prefix` | 多实例使用相同的 Redis 数据库和键前缀共享状态。默认前缀为 `interactsh:`，启用后优先于磁盘存储 |

默认淘汰周期为 30 天（`-eviction`），默认策略为滑动过期（`sliding`）。需要固定过期时间时使用 `-eviction-strategy fixed`。需要长期留存的事件可通过客户端 `-json -o` 单独保存。

### 文件托管

自建服务端显式启用 `-upload` 后，客户端可用 `-file` 上传文件，用 `-fsf` 保存访问地址。上传会启用认证，文件保存在单个实例的本地文件系统，**不能与 `-redis-url` 同时使用**。只上传允许公开访问的测试文件。

默认限制为单文件 `1mb`、每会话 5 个文件、全局 `1gb`、最长保留 24 小时。对应参数为 `-upload-max-file-size`、`-upload-max-files`、`-upload-max-total-size` 和 `-upload-ttl`。

## 开发与测试

客户端通过 `/register` 注册会话，生成由会话标识、随机后缀和服务域名组成的地址。服务端从交互中识别会话并写入存储，客户端通过 `/poll` 取回结果。默认标识和随机后缀分别为 20 和 13 个字符。自定义 `-cidl`、`-cidn` 时，客户端和服务端需保持一致。

| 入口 | 阅读重点 |
| --- | --- |
| [客户端命令](./cmd/interactsh-client/main.go) · [服务端命令](./cmd/interactsh-server/main.go) | 参数、配置、服务启动和退出处理 |
| [Go 接入示例](./examples/client.go) · [客户端库](./pkg/client/) | 创建客户端、启动轮询、生成域名、停止轮询与关闭会话。示例默认访问公共服务 |
| [协议服务](./pkg/server/) | DNS、HTTP、SMTP、LDAP 等协议处理和会话接口 |
| [存储层](./pkg/storage/) | 内存、LevelDB、Redis 实现及其测试 |
| [部署说明](./deploy/README.md) | Ansible 部署和监控配置 |

在仓库根目录运行会话备注和本地存储的回归测试：

```sh
go test ./pkg/client -run '^TestNote'
go test ./pkg/storage -run '^TestFullRoundTrip'
```

要验证多实例共享状态，先安装 Docker Compose，并确保本机端口 8080、8081 可用。[测试环境](./deploy/redis-test/docker-compose.yml)使用固定测试令牌和明文 HTTP，请仅在隔离的开发环境运行。

```sh
sudo docker compose -f deploy/redis-test/docker-compose.yml up -d --build
go run ./deploy/redis-test/verify
sudo docker compose -f deploy/redis-test/docker-compose.yml down
```

[验证程序](./deploy/redis-test/verify/main.go)向实例 A 注册，向实例 B 发送 HTTP 请求，再从 A 轮询。输出 `verify OK` 表示跨实例读取成功。验证失败时也请执行最后一条命令清理测试容器。

## 许可证

本项目采用 [MIT 许可证](./LICENSE.md)。
