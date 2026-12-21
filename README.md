# ES DSL Profiler

单机版 Elasticsearch 慢查询分析器。Go 标准库提供本地服务和 ES 客户端，原生 JavaScript 在浏览器中分析计时树。运行时只需一个可执行文件。基于es profile原理开发

## 启动

```sh
go build -o es-dsl-profiler .
./es-dsl-profiler
```

打开 http://127.0.0.1:8765 。已有可执行文件时跳过编译。可用 `-port 8766` 更换端口，使用 `-ca /path/to/http_ca.crt` 信任额外的 PEM CA。按 Ctrl+C 停止。

首页展示模拟数据。点击「连接集群并查询」，填写 ES 根地址及认证方式，输入索引、别名或模式（例如 logs-*）和 JSON 搜索请求体。支持匿名、Basic、encoded API Key。测试连接调用 GET /，需要相应监控权限，可直接执行查询。直接输入 IP:端口 默认使用 HTTP，无需证书。HTTP 会明文传输查询和凭据，请仅在可信网络使用。HTTPS 需显式输入 https://，保留证书校验，连接失败不会自动降级。仅连接可信集群，推荐具有目标索引 read 权限的只读账号。

服务向指定 ES 发送一次 POST /{index}/_search，强制开启 profile，使用 filter_path 过滤文档内容。请求上限 4 MiB，ES 响应上限 32 MiB，客户端超时 90 秒。应用默认只监听本机，不保存连接凭据。Chrome 等浏览器可能提供自己的密码保存功能。避免将服务暴露到公网。Profile 有额外开销，建议先限定索引和时间范围。

## 从 Mac 部署到 Linux

macOS 编译出的 Mach-O 文件无法在 Linux 上运行，即使两台机器都用 ARM 芯片。请上传与服务器架构对应的 Linux ELF 文件。网页已打包进程序，服务器无需安装 Go 或 Node.js。

### 1. 在 Linux 服务器确认架构

```sh
uname -m
```

| 输出 | 服务器架构 | 应上传的文件 |
| --- | --- | --- |
| `x86_64` | Intel 或 AMD 64 位 | `dist/linux-amd64/es-dsl-profiler` |
| `aarch64` | ARM 64 位 | `dist/linux-arm64/es-dsl-profiler` |

### 2. 在 Mac 上交叉编译并上传

在项目根目录使用 Go 1.23 或更高版本执行。已有对应的 Linux 文件时可跳过编译。

```sh
mkdir -p dist/linux-amd64 dist/linux-arm64
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o dist/linux-amd64/es-dsl-profiler .
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o dist/linux-arm64/es-dsl-profiler .
file dist/linux-*/es-dsl-profiler
```

将下方的 `user@server` 替换为 SSH 用户名和服务器地址。ARM 服务器请将 `linux-amd64` 改为 `linux-arm64`。只需上传一个文件。

```sh
scp dist/linux-amd64/es-dsl-profiler user@server:~/es-dsl-profiler
```

### 3. 使用启动和停止脚本

项目提供 `scripts/start.sh` 和 `scripts/stop.sh`。它们会管理后台进程、PID 文件和日志，不需要手动拼接 `nohup` 命令。脚本默认使用项目根目录下的 `es-dsl-profiler.pid` 和 `es-dsl-profiler.log`。

在受控内网中允许匿名访问：

```sh
chmod +x es-dsl-profiler scripts/start.sh scripts/stop.sh
ES_DSL_ALLOW_ANONYMOUS=1 ES_DSL_HOST=0.0.0.0 ES_DSL_PORT=8765 ./scripts/start.sh
./scripts/stop.sh
```

推荐使用网页登录密码。交互式启动时脚本会安全地询问密码：

```sh
ES_DSL_HOST=0.0.0.0 ES_DSL_PORT=8765 ./scripts/start.sh
./scripts/stop.sh
```

非交互启动或部署脚本中通过环境变量提供密码：

```sh
export PROFILER_PASSWORD='请替换为独立的随机长密码'
export ES_DSL_HOST=0.0.0.0
export ES_DSL_PORT=8765
./scripts/start.sh
./scripts/stop.sh
```

常用环境变量如下。

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| `ES_DSL_HOST` | `0.0.0.0` | 监听 IP。指定内网 IP 可限制网卡。 |
| `ES_DSL_PORT` | `8765` | Web 端口。 |
| `PROFILER_PASSWORD` | 空 | 网页密码。为空时交互式启动会询问，非交互启动会失败。 |
| `ES_DSL_USER` | `profiler` | 网页登录用户名。 |
| `ES_DSL_ALLOW_ANONYMOUS` | `0` | 设为 `1` 允许匿名访问。 |
| `ES_DSL_PID_FILE` | `es-dsl-profiler.pid` | PID 文件路径。 |
| `ES_DSL_LOG_FILE` | `es-dsl-profiler.log` | 日志文件路径。 |
| `ES_DSL_BINARY` | `es-dsl-profiler` | 可执行文件路径。 |
| `ES_DSL_CA` | 空 | 连接 ES 时额外信任的 PEM CA。 |
| `ES_DSL_PUBLIC_URL` | 空 | 域名或反向代理的外部地址。 |
| `ES_DSL_TLS_CERT` / `ES_DSL_TLS_KEY` | 空 | 同时设置以启用 Web HTTPS。 |

脚本也接受额外参数并传给程序，例如：

```sh
ES_DSL_HOST=0.0.0.0 ES_DSL_ALLOW_ANONYMOUS=1 ./scripts/start.sh -public-url http://profiler.example.com
```

### 4. 团队内网访问

升级前请先停止旧进程。通过 `./es-dsl-profiler -h` 确认新版本支持 `-host`。在 Linux 的 Bash 中运行以下命令，输入独立的网页登录密码，输入时不会显示字符。

```bash
cd ~
chmod +x es-dsl-profiler
read -rsp '网页登录密码: ' PROFILER_PASSWORD
echo
export PROFILER_PASSWORD
./es-dsl-profiler -host 0.0.0.0 -port 8765
```

在同一内网的浏览器打开 `http://服务器内网IP:8765/`，使用默认用户名 `profiler` 和上面设置的密码登录。网页内再单独填写 ES 认证信息。网页服务器需要能访问目标 ES。若只希望特定网卡接收请求，将 `0.0.0.0` 换成服务器实际拥有的内网 IP。

| 配置 | 用途 |
| --- | --- |
| `-host` | 默认 `127.0.0.1`。可指定 IP 或可解析到本机的主机名。`0.0.0.0` 监听所有 IPv4 网卡。 |
| `-port` | 默认 8765。更换后同步修改访问地址、防火墙和代理配置。 |
| `-user` / `PROFILER_PASSWORD` | 网页 Basic 认证用户名和密码。密码通过环境变量传入，独立于 ES 账号。 |
| `-tls-cert` / `-tls-key` | 同时指定网页证书链和私钥的 PEM 路径，使用 HTTPS 访问。连接 ES 的 CA 仍用 `-ca`。 |
| `-public-url` | 额外信任的浏览器源地址，如 `https://profiler.example.com`，不含路径。通过域名、端口映射或反向代理访问时配置，代理须保留外部 Host 和 Origin。 |
| `-allow-anonymous` | 显式允许匿名访问，和设置密码互斥。仅适用于受控网络或已有身份验证的代理。 |

**团队部署建议使用 HTTPS。** HTTP 会明文传输网页登录密码、查询和 ES 凭据。请将访问来源限制在可信网段。任何可以使用页面的人都能让服务器向指定地址发送请求，应限制服务器的出站访问范围。非回环监听或指定 `-public-url` 时需要设置密码或显式启用匿名模式。

若只需临时后台运行，先按 Ctrl+C 停止前台进程，再在已设置密码的同一终端执行以下命令。

```sh
nohup ./es-dsl-profiler -host 0.0.0.0 -port 8765 > profiler.log 2>&1 &
echo $! > profiler.pid
unset PROFILER_PASSWORD
tail -n 20 profiler.log
```

需要停止时，在同一目录执行 `kill "$(cat profiler.pid)"`。可用 `ss -lnt | grep ':8765'` 检查监听地址。用 `curl -u profiler http://服务器内网IP:8765/ -o /dev/null -w '%{http_code}\n'` 检查登录，输入密码后应返回 200。

### 5. 长期运行与开机自启（systemd）

在使用 systemd 的 Linux 服务器上，将程序安装到固定路径。先停止手动启动的进程，避免端口冲突。

```sh
sudo install -m 0755 ./es-dsl-profiler /usr/local/bin/es-dsl-profiler
sudo touch /etc/es-dsl-profiler.env
sudo chmod 0600 /etc/es-dsl-profiler.env
sudoedit /etc/es-dsl-profiler.env
```

写入一行 `PROFILER_PASSWORD=替换为独立的随机长密码`。将以下配置保存为 `/etc/systemd/system/es-dsl-profiler.service`。

```ini
[Unit]
Description=ES DSL Profiler
After=network-online.target
Wants=network-online.target

[Service]
DynamicUser=yes
EnvironmentFile=/etc/es-dsl-profiler.env
ExecStart=/usr/local/bin/es-dsl-profiler -host 0.0.0.0 -port 8765
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now es-dsl-profiler
sudo systemctl status es-dsl-profiler
sudo journalctl -u es-dsl-profiler -n 30
```

修改服务文件后先执行 `sudo systemctl daemon-reload`。更换二进制、修改密码或服务配置后执行 `sudo systemctl restart es-dsl-profiler`。

### 6. 仅限个人使用的 SSH 隧道

不需要团队共享时，在服务器运行 `./es-dsl-profiler`，默认只监听服务器的 `127.0.0.1`。在自己的电脑上新开一个终端，建立 SSH 端口转发，无需对外开放 8765 端口。

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:8765:127.0.0.1:8765 user@server
```

保持终端打开，在浏览器访问 [http://127.0.0.1:8765](http://127.0.0.1:8765)。按 Ctrl+C 可关闭隧道。页面中的 ES 地址由 Linux 服务器访问，填写 `127.0.0.1:9200` 会连接服务器本机的 ES。

### 常见问题

| 现象 | 处理方法 |
| --- | --- |
| `Exec format error` 或 `cannot execute binary file` | 在服务器运行 `file ~/es-dsl-profiler`，确认显示 ELF，且架构与 `uname -m` 一致。若显示 Mach-O，请重新上传 Linux 版本。 |
| `Permission denied` | 执行 `chmod +x ~/es-dsl-profiler`，并确认文件所在目录允许执行程序。 |
| `Address already in use` | 检查本机和服务器是否已有程序占用端口。可用 `./es-dsl-profiler -port 8766` 启动，并将 SSH 命令的两个端口及浏览器地址一起改为 8766。 |
| 页面提示「无效主机」 | 直接访问请使用监听的 IP 和端口。使用域名或代理时，检查 `-public-url` 和代理传递的 Host。 |
| 内网连接超时或被拒绝 | 检查服务日志、监听地址、服务器防火墙及安全组。只向团队网段开放端口。 |
| 网页返回 401 | 使用网页登录账号。若页面打开后测试 ES 连接返回 401，请检查 ES 凭据。 |

## 第一次看报告

先用首页的模拟数据练习。时间范围筛选累计约 92.5 毫秒，占可估算查询开销的 66.1%。其中 logs 的 0 号分片有一条 74 毫秒的记录，准备匹配文档用了 68 毫秒。三个数分别代表跨分片累计、单条记录和记录内的一个步骤，不能相加。

1. 先看顶部有没有超时或失败提示。部分结果只能说明返回的那些分片发生了什么。
2. 展开「各类操作花了多久」。若读取文档占用较多，先检查返回条数和字段。若聚合计时较高，查看分组数量。若查询计时较高，再看下面的具体条件。
3. 点「查看可能对应的查询条件」核对字段和值。点「查看这条执行记录」检查阶段耗时、调用次数和原始描述。一个条件可能拆成多个操作，组合操作也可能来自多个条件。
4. 保存原分析作基准。在测试环境每次只改一个条件，交替测几次，同时核对结果内容、排序和统计值。关闭 Profile 后再比较真实请求耗时。
5. 如果请求仍慢而各项计时都很小，把脱敏后的分析文件、发生时间、索引范围和正常时的耗时交给维护集群的同事，排查排队、节点负载和协调阶段。

## 解读

- 查询分布只累计普通查询树的已知估算自身耗时，同一 DSL 路径跨分片累加。父节点减去直接子节点的结果为负时标为未知。按字段或聚合名推测映射，多候选不强行归属。组合节点和未定位节点单列。
- 排行包含其他操作。执行树及阶段明细包含子节点，阶段百分比相对选中节点总耗时。分片并行、不同计时重叠、网络和排队等未采集，因此不能相加还原请求耗时。
- 面向 ES 8.x，已在 8.16.1 验证。支持常用英文小写索引模式，不支持带路径前缀的代理、跨集群索引语法和 Dev Tools 请求行。诊断建议需在相同数据和缓存条件下复测。
- `rewrite_time` 是 `ContextIndexSearcher` 在 Lucene `IndexSearcher.rewrite` 周围累计的时间。Lucene 会迭代 rewrite 到查询不再变化，再执行权重创建和查询。Profile 没有每一轮 rewrite 的时间或子句标识，因此这里只报告每个 shard search 的独立总量，不摊给 DSL 条件。集群阶段的 ES `Rewriteable` 请求准备也不是这个字段的逐项明细。
- DSL 与 Profile 的映射根据字段、查询类型、文本、权重和子节点推测。类型不符时不再退回到同字段条件。嵌套查询、parent/child、`dis_max`、函数评分过滤器和聚合过滤条件会识别常见结构，具体节点类型仍受版本和 rewrite 影响。
- Profile 不单列每个脚本评分函数、距离排序字段或返回字段的耗时。网络、排队、协调节点合并和聚合 reduce 等时间也不在 shard 查询 breakdown 中。此类开销不能用现有 Profile 精确分摊，需结合其他诊断数据。

## 开发验证

Go 1.23+ 和 Node.js 22+，无需安装项目依赖。

```sh
go test ./...
go vet ./...
node --test web/profile.test.js
```

修改 web 文件后重新编译，页面静态资源在构建时嵌入。

## 分析复杂查询

展开分布表的一行可查看该组的 DSL 路径、分片和各节点自身耗时。匹配使用字段、操作、查询值、权重和子节点路径等线索。同一路径的多字段检索按字段分别显示，跨字段组合的自身耗时单列。未能唯一映射的节点按类型和描述分别列出，候选之间不平分计时。Lucene 查询改写可能合并、删除或重新组织条件，唯一候选也只是推测。

执行阶段分布只累计普通查询根节点的 breakdown，分母为这些阶段计时之和。子操作可能嵌套在父操作内。函数评分、距离排序和返回字段通常无法再拆到单个函数或字段。各阶段建议用于辅助排查，修改查询前应验证召回和排序。

「保存分析」会在本机下载含 DSL 和 Profile 的 JSON，可能包含业务字段、查询值、索引名和节点信息。分享前请脱敏。使用「打开分析」可离线重看，也可以直接导入 ES Profile 响应（缺少 DSL 时只看底层执行信息）。导入不会发送搜索请求。
