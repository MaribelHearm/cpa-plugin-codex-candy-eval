<div align="center">
  <h1>模型检测与缓存追踪（CLIProxyAPI 插件）</h1>
  <p>在 <a href="https://github.com/router-for-me/CLIProxyAPI">CLIProxyAPI</a> 管理面板中用<strong>糖果题</strong>、<strong>指纹检测</strong>、<strong>画鹈鹕</strong>和 <strong>SIWC 检测</strong>测试 Codex 凭证。</p>
  <p>
    <a href="https://github.com/haowang02/cpa-plugin-codex-candy-eval/releases/latest"><img src="https://img.shields.io/github/v/release/haowang02/cpa-plugin-codex-candy-eval?label=release" alt="Latest release"></a>
    <a href="https://github.com/haowang02/cpa-plugin-codex-candy-eval/releases"><img src="https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/haowang02/cpa-plugin-codex-candy-eval/badges/downloads.json" alt="Plugin package downloads"></a>
    <img src="https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Platforms: Windows, macOS, and Linux">
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT License"></a>
  </p>
</div>
<img src="docs/images/example.png" alt="example" width="100%" />

在「模型检测与缓存追踪」顶部用「字号 − / ＋」调节五个页签的文字大小（80%–150%），点百分比恢复 100%。字号保存在当前浏览器，切换页签或刷新后沿用。手机上可以在表格内左右滑动查看完整记录。

## 安装

### CPA 版本要求

最低要求 CPA [v7.3.3](https://github.com/router-for-me/CLIProxyAPI/releases/tag/v7.3.3)。

### 插件商店

CPA 管理面板（CPAMC、CPAMP 或 [Oh My CPA](https://github.com/WizisCool/oh-my-cpa)）插件商店搜索安装 `cpa-codex-candy-eval`，并在面板左侧打开「Codex 降智测试」。

### 人工安装

进入 CPA 工作目录，执行对应的安装命令。macOS 和 Linux：

```sh
curl -fsSL https://raw.githubusercontent.com/haowang02/cpa-plugin-codex-candy-eval/main/install.sh | sh
```

Windows 请先停止 CPA，再在 PowerShell 中运行：

```powershell
irm https://raw.githubusercontent.com/haowang02/cpa-plugin-codex-candy-eval/main/install.ps1 | iex
```

也可以从 [Releases](https://github.com/haowang02/cpa-plugin-codex-candy-eval/releases/latest) 下载对应平台的压缩包，解压后将插件文件重命名为 `cpa-codex-candy-eval-v<版本号>.<扩展名>`，放入对应的 `plugins/<系统>/<架构>/` 目录。

在 CPA 的 `config.yaml` 中启用插件：

```yaml
plugins:
  enabled: true
  dir: "plugins"
  configs:
    cpa-codex-candy-eval:
      enabled: true
```

## 使用

在「凭证」标题右侧选择类型，默认「认证文件 · codex」，也可选择「全部凭证」。点击凭证旁的按钮单独测试，或勾选多个凭证批量测试。未勾选时，批量操作针对当前类型下的全部可用凭证。

### 糖果题

选择模型、推理强度和每凭证次数，点击「测试」。推理强度选择 `none` 时由 CPA 决定。

正确答案为 **21**。展开凭证可查看历次回答，正确率按当前选择的模型和推理强度统计。

### 指纹检测

选择模型，点击凭证旁的「测试」，或勾选凭证批量测试。插件从参考库的 36 道数字挑战中随机抽取 3 道，与参考库中的模型比对，显示最接近的模型、家族及归因概率。测试 gpt-6.1-sol 时命中 gpt-6-astra/6.1-sol，测试 deepseek-flash 时命中 deepseek-v4.1-flash-1017，均视为一致。展开凭证可查看历史记录和详情。

### 缓存追踪（CPA RPC schema 10）

使用一个 `cpa-codex-candy-eval` 插件、一个管理入口。新安装时点「缓存追踪 → 开启缓存追踪」。该页展示全网关的用量、命中趋势、未命中原因、模型和凭据统计、同会话掉缓存、请求查询与前缀 Diff。默认只统计主调用；可另选内部子调用、压缩或非生成请求。长会话表中的「缓存 Diff」打开同一笔记录。缓存明细到期后，长会话指标仍可独立查询。

从独立版迁移前，备份配置和两个数据目录。移出独立版 `cpa-cache-tracker` 动态库，把原 `plugins.configs.cpa-cache-tracker` 下的 `trace_enabled`、`retention_days`、`max_disk_mb`、`max_message_hashes` 和 `data_dir` 移到 `plugins.configs.cpa-codex-candy-eval`，保留原巡检设置，增加 `cache_enabled: true`。删除旧配置块后再加载，避免两个写入者。`data_dir` 需使用可写的私有目录（0700），默认 `plugins/cache-tracker`。保留 `.aliases` 文件；原 JSONL 不改写，读取时脱敏，新记录按下游客户端隔离会话，从新段开始比对。

「设置」可修改缓存明细保留天数（默认 14，0 关闭按天删除）、容量（默认 200 MiB）、摘要条数（默认 512）、停用追踪或清理缓存明细。关闭前缀追踪后缓存页仍记录用量；单独开启的长会话观测仍会在内存中比较指定目标的前缀。管理接口在 `/v0/management/plugins/cpa-codex-candy-eval/cache/` 下：`GET status`、`GET summary`、`GET records`、`GET records/diff?id=…`、`POST purge`。配置走同一插件的 `PATCH /config`。

### 长会话观测（CPA RPC schema 10）

在「指纹检测 → 长会话观测 → 观测设置」中选择 CPA 凭据和业务模型。可按凭据填写供应商完整分组名；切组时手动更新，不确定时留空。分组取请求拦截时的标注，不按当前设置补写。此功能不发起测试、不改请求或路由。独立指纹检测仍按自己的配置收费，面板只把同凭据、同模型前后 30 分钟的探针作为参照。

默认关闭。开启后，最近 300 条带客户端和会话标识的业务用量留在内存。另勾选「保存匿名业务历史」才会将后续指标写入 `plugins/cpa-codex-candy-eval-sessions/history.db`。数据库同时保存本地随机密钥，使用 HMAC 对客户端和会话联合去标识；备份时按私有数据保护整个目录。记录包含脱敏的 CPA 凭据编号（管理面板按当前目标匹配凭据）、手动组名、模型、推理档、时间、成败、延迟、Token 和接续提示，不保存客户端或上游的 API Key、原会话 ID、正文或前缀摘要。队列满时丢弃新记录，面板显示本次运行的丢弃数和存储错误。保留 30 天、约 20 万条，先到者为准。关闭、移除目标或清空测试记录不删除已有业务历史。

点击会话编号查历史，或调用管理接口 `GET /v0/management/plugins/cpa-codex-candy-eval/observations`。可传 `session`、RFC3339 的 `from`（含）和 `until`（不含）。按写入顺序倒排，每页 100 条，下一页传 `before=<next>`，`next=0` 表示结束。

接续提示比较的是执行器改写前的请求前缀与上游返回的计量。单次选择编号优先，否则只接受同凭据下唯一的追踪编号或请求编号。连续请求须在 5 分钟内且前缀延长；从最近 12 轮找输入比本次缓存读取多 0–16 Token 的唯一候选。这个窗口是启发式，不代表固定偏差。失败、重试、并发、压缩、分支、前缀不完整、配置或提示变化会中断比较。重启后可查原记录，但不跨重启推断接续。不能据此确认上游账号或模型身份。

缓存面板、存储、请求摘要、计量及诊断适配自 Cache Tracker，见 [MIT 许可](internal/cachetrack/LICENSE)。构建需要 CGO 和 C 编译器。

### 画鹈鹕

选择模型、推理强度和版本，点击「测试」。

- **原版**：模型写出一个用 SVG 绘制鹈鹕骑自行车动画的 HTML 页面。
- **多合一版**：模型画一张 SVG 图片，鹈鹕骑车在孙悟空驾驶的飞机机翼上，翅膀托着秦始皇骑的北极熊，并喊出糖果题的答案。

列表和历史记录显示缩略画面，点击即可放大查看，动画在放大后播放。

### SIWC 检测

在 CPA 的「OAuth 登录」中绑定 SIWC，开启凭证的「使用 SIWC」，选择模型后点击「检测」。未绑定的 Codex 凭证会提示先绑定。

`use_siwc` 关闭时无法检测，开启后也会用于该凭证的非 Codex 客户端请求。检测结果区分 SIWC 可用、订阅共享受限、认证异常和额度限制，可作为账号风控的参考。

### 记录与额度

- 测试会消耗凭证额度。糖果题、指纹检测和画鹈鹕每次请求都以新会话的完整 Codex CLI 上下文发出，输入约 1.4 万 Token；SIWC 检测仅发送简短请求。
- 每个凭证的每种测试都保留最近 20 次记录，刷新或重启后仍可查看。
- 点击标签栏右侧的垃圾桶可清空全部测试记录；凭证列表右上角的垃圾桶只清空当前测试的记录。
- 单次请求有时间限制：SIWC 检测 1 分钟，指纹检测 3 分钟，糖果题和画鹈鹕 10 分钟。超时的请求会被中断。
- SIWC 检测仅请求一次；其他测试遇到请求失败或无效回答时最多尝试 3 次。凭证冷却、额度用尽及糖果题答错不重试。耗时和 Token 包含所有重试；CPA 自身的重试由其配置决定。

### 定时巡检

巡检脚本定时用糖果题测试账号，默认跳过 Free 订阅。每个账号先测一次，状态变化须经两次复测确认；降智账号恢复前的复测等待 240 秒。开启自动调整后，脚本改变 priority，并通过 ntfy 或 Bark 通知恢复或降智。部署方法见 [定时糖果巡检](docs/inspection.md)。

也可以补全下面的提示词，发给 Codex、Claude Code 等 AI 助手，让它帮你部署：

```text
请按照 https://raw.githubusercontent.com/haowang02/cpa-plugin-codex-candy-eval/main/docs/inspection.md 中的教程，在这台机器上部署 Codex 降智测试插件的定时巡检。

我的配置（没写的项保持脚本默认值）：
- CPA 地址：
- CPA 管理密钥：
- 巡检频率：（例如每 30 分钟）
- 糖果测试模型和推理强度：（例如 gpt-6.1-sol、low）
- 巡检范围：（例如所有 codex- 开头的认证文件）
- 是否自动调整 priority：（是或否，可指定降智和正常账号的 priority）
- 通知方式：（ntfy 的服务器地址、主题和账号密码，Bark 的推送地址，或不通知）

部署后先手动运行一次，确认巡检能正常完成，再配置 crontab，最后告诉我日志的位置。缺少必要信息时先问我。
```

## 致谢

- [codex-candy-eval](https://github.com/haowang02/codex-candy-eval)
- [LM Fingerpoint Detector](https://github.com/Ikaleio/lm-detector) — 指纹检测使用的数字指纹归因算法与参考库（MIT）
- [LINUX DO](https://linux.do/) - 新的理想型社区
