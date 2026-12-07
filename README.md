# OpenWangShen

> 通过自然语言对话完成校招网申（WangShen）：让你的 AI Agent 基于**证据可溯源的本地简历档案**，自动检索在招岗位、填写北森与 Moka 等复杂网申表单、比对预览防篡改，并在你设定的安全边界内完成投递。

[![CI](https://img.shields.io/github/actions/workflow/status/Misty-Star/OpenWangShen/ci.yml?label=CI)](https://github.com/Misty-Star/OpenWangShen/actions)
[![npm version](https://img.shields.io/npm/v/wangshen?logo=npm&color=cb3837)](https://www.npmjs.com/package/wangshen)
![Node.js >=24.0.0](https://img.shields.io/badge/node-%3E%3D24.0.0-339933?logo=node.js&logoColor=white)
![Playwright](https://img.shields.io/badge/playwright-chromium-2EAD33?logo=playwright&logoColor=white)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

## 使用体验

安装完成后，你无需记忆繁琐的命令行参数或手写 JSON，只需在 Claude Code、Codex、Antigravity、Cursor 等 AI Agent 中用日常语言对话：

```text
你：把 ./resume.pdf 录入我的求职档案并设为默认简历，证件照用 ./avatar.jpg。

Agent：已完成简历解析与建档（均绑定原文片段出处，0 冲突）：
      - 基本信息与教育经历 1 条、实习经历 2 条、项目经历 3 条、获奖与技能 8 条
      - 已将 resume.pdf 与 avatar.jpg 设为默认自动上传附件。

你：帮我搜一下深圳和广州的「AI应用」北森校招岗，过滤掉停招和已投过的，挑匹配的开始填表。

Agent：已筛出 4 个在招岗位（自动剔除 2 个已停招链接、1 个已投岗位）。
      正在打开第 1 个岗位填写表单……基础信息、实习、项目与简历附件已填完，还差 2 项需你确认：
      1. 「是否有亲友在本公司任职」（是 / 否）
      2. 「期望月薪（税前）」

你：没有亲友任职，以后问这类问题都填否；这个岗期望月薪填 12000。

Agent：已将「无亲友任职」记为北森平台跨企业通用偏好（后续投其他公司自动填写），期望月薪仅用于本岗。
      表单必填项已全部就绪，实时核对最终预览页与本地档案一致（毕业时间与学历未被覆盖）。
      - [默认模式] 专用浏览器窗口已停在最终预览页，请核对后点击提交。
      - [预授权代投模式] 已自动完成承诺勾选并收到官网投递成功回执，准备处理下一个岗位。
```

## 目录

- [为什么选择 OpenWangShen](#为什么选择-openwangshen)
- [快速开始（三步上手）](#快速开始三步上手)
- [日常怎么和 Agent 配合](#日常怎么和-agent-配合)
  - [1. 建立与维护个人档案](#1-建立与维护个人档案)
  - [2. 搜岗筛岗与链接直投](#2-搜岗筛岗与链接直投)
  - [3. 缺项问答与跨企业记忆](#3-缺项问答与跨企业记忆)
  - [4. 两种终审模式与人工接管红线](#4-两种终审模式与人工接管红线)
- [可选配置与北森自动收码（SmsForwarder）](#可选配置与北森自动收码smsforwarder)
- [架构与目录结构](#架构与目录结构)
- [开发与测试](#开发与测试)
- [平台支持与已知边界](#平台支持与已知边界)
- [合规使用与免责声明](#合规使用与免责声明)
- [开源协议](#开源协议)

## 为什么选择 OpenWangShen

秋招、春招与日常实习投递中，应届生最耗精力的往往不是改简历，而是在几十上百家企业的北森（`*.zhiye.com`）、Moka（`app.mokahr.com`）、飞书招聘门户里一遍遍重填同样的经历。

相比传统浏览器填表插件或纯提示词脚本，OpenWangShen 采用**「本地证据数据库 + 确定性浏览器引擎 + Agent Skill」**架构：

- **拒绝 AI 简历幻觉**：引擎强制要求写入档案库的每一项客观事实都必须关联简历原文出处或你的明确原话；网页要求具体「年月日」而简历只有「年月」时会主动询问，绝不凭空编造日期。
- **主流校招网申系统深度适配**：原生驱动北森 Phoenix（省市级联、多选标签、动态加行、技能矩阵反查）、Moka（校招/社招桌面与嵌入式表单、复合年月、附件重试）、飞书、Hotjob、字节及主流前端组件库。
- **前置停招探活与投递去重**：内置校招岗位检索支持按北森 / Moka 平台筛选，自动隐藏本地已投岗位，并在拉起浏览器前毫秒级剔除已停止招聘或 404 的北森失效链接。
- **越投越省心的跨租户记忆**：在一家北森或 Moka 企业确认过的字段映射与通用问答偏好，会自动共享给同平台的其他企业租户，避免重复回答相同问题。
- **预览防篡改复核**：提交前自动比对「本地档案 ↔ 表单草稿 ↔ 官网最终预览页」，防止招聘系统同步旧简历时静默改错毕业日期或清空学位。
- **数据 100% 留在本机**：简历档案库（SQLite）、浏览器登录态与附件白名单全部保存在本机 `~/.local/share/wangshen`（`0700` 权限），不经过任何第三方云端简历服务器。

## 快速开始（三步上手）

### 环境要求

- **Node.js `>= 24.0.0`**
- **Chromium**（由下方 Playwright 命令一键安装，或复用本机已有浏览器）
- **`pdftotext`**（仅导入 PDF 简历时需要；Ubuntu/Debian 运行 `sudo apt install poppler-utils`，macOS 运行 `brew install poppler`）
- **桌面图形环境**（默认保留可见浏览器窗口供扫码登录与预览核对；纯命令行环境可设 `WANGSHEN_HEADLESS=1`）

### 第一步：全局安装引擎与浏览器内核

```bash
npm install -g wangshen
npx playwright install chromium
```

### 第二步：安装 Agent 技能（自选你使用的客户端）

通过 [Skills CLI](https://skills.sh) 安装 `wangshen` 技能——终端会弹出交互式菜单，供你勾选正在使用的 AI 客户端（**Claude Code、Cursor、Codex、Antigravity、Windsurf、Cline** 等，加 `-g` 全局生效）：

```bash
npx skills add Misty-Star/OpenWangShen -g
```

> 后续可通过 `npx skills update` 一键同步技能升级；若处于无法访问 GitHub 的离线网络环境，可在下一步改用 `wangshen init --offline-skill` 直接从本地包释放离线技能。

### 第三步：初始化求职目录并填写个人偏好

无需克隆本源码仓库——在任意位置新建你的校招求职文件夹并初始化配置：

```bash
mkdir my-wangshen && cd my-wangshen
wangshen init
```

执行后会自动生成通用工作流手册 `AGENTS.md`、Claude Code 桥接文件 `CLAUDE.md`、个人求职口径 `AGENTS.local.md`、`.env.example` 与隐私忽略规则 `.gitignore`。（后续升级版本需同步模板时运行 `wangshen init --force` 即可，不会覆盖你私有的 `AGENTS.local.md`。）

打开 `AGENTS.local.md`（已被 `.gitignore` 忽略），花两分钟填好你的**毕业届别、目标岗位方向、意向城市、期望薪资区间与直系亲属单位回避说明**，并在第 1 节选择偏好的提交边界：
- **人机协作保守模式（默认）**：Agent 填完并核对无误后停在预览页，由你本人在浏览器窗口点击最终提交；
- **预授权全自动代投模式**：除手写签名、测评等安全红线外，允许 Agent 核对预览无误后自动勾选常规承诺并完成最终提交。

最后将你的简历、证件照和证明材料放入该目录（如 `./resume/`），直接在 `my-wangshen` 下启动你常用的 AI Agent 开始对话！

## 日常怎么和 Agent 配合

配置完成后，日常求职全部通过向 Agent 发送自然语言完成。以下是四个高频场景的交互示例：

### 1. 建立与维护个人档案

你可以随时提供 PDF / Markdown / TXT 格式的简历、补充证明材料或口头更正经历细节：

- **首次导入简历与照片**：
  > 「读取 `./resume/后端简历.pdf` 帮我建立个人求职档案，把这份简历设为默认上传简历，`./resume/avatar.jpg` 设为默认证件照。」
- **补充多份材料或核对冲突**：
  > 「我又放了一份 `./resume/AI应用简历.pdf` 和成绩单 `./resume/transcript.pdf`，帮我把新增的项目补充进档案；如果两份简历有不一致的地方列出来问我。」
- **口头补充或修改信息**：
  > 「更新一下我的档案：我的政治面貌是共青团员，预计毕业时间是 2027-06-30，第一段实习的结束时间改成 2026-09。」

### 2. 搜岗筛岗与链接直投

既可以让 Agent 按条件检索校招岗位，也可以直接把牛客、公众号或官网看到的网申链接丢给它：

- **按方向与平台搜在招岗**：
  > 「帮我搜一下上海和杭州的『后端开发』北森校招岗（也顺便看看 Moka 的），过滤掉已经投递过和停招下线的岗位，列出来给我挑。」
  *(注：首次检索岗位若提示未登录，Agent 会自动弹出窗口或终端二维码，你用手机微信扫一下即可长期保持会话。)*
- **指定链接直接投递**：
  > 「帮我投递这个岗位：`https://example.zhiye.com/campus/detail?jobAdId=123456`」

### 3. 缺项问答与跨企业记忆

表单填写过程中遇到档案里还没有的信息时，Agent 会把待确认问题整理后一次性问你，并自动区分记忆范围：

- **跨企业通用信息（说一次就记住）**：例如学习形式、生源地、获奖具体日期、是否服从调剂、无亲友任职等，你回答一次后 Agent 会将其存入本地档案或平台偏好，之后投其他北森 / Moka 企业时自动复用。
- **单岗位定制信息（仅当次生效）**：例如当前岗位的意向城市、期望薪资、最快到岗时间、开放主观题或额外上传的竞赛证书，只会用于当前申请任务，不会污染其他岗位的填写。

### 4. 两种终审模式与人工接管红线

无论你是否开启了全自动代投，遇到以下**安全红线场景**时，Agent 都会主动暂停并保留当前可见浏览器窗口，提示你介入处理：

1. **手写电子签名画布（Canvas 签字板）**或实名人脸核身；
2. **未自动通过的图形验证码 / 滑块**或需要手机扫码登录；
3. **强制弹出的在线测评 / 行测 / 编程笔试**；
4. **档案中无据可查的必填客观事实**，或目标公司恰好与你在 `AGENTS.local.md` 中声明的亲友所在单位重名。

你在保留的浏览器窗口里手动签完字或过完验证后，只需回来对 Agent 说一句：
> **「我处理好了，继续吧。」**

Agent 就会无缝接管当前窗口，完成剩余检查、对账与投递简报汇总。

<details>
<summary>面向脚本与工具开发者的底层 CLI 说明</summary>

如果你希望脱离对话式 Agent，在自己的自动化脚本中直接调用底层 `wangshen` 命令行（所有命令向 `stdout` 输出结构化 JSON），运行 `wangshen --help` 查看入口，完整子命令参数、`schema` 字段键与 `--stdin` JSON 协议请参阅 **[OpenWangShen CLI 参考手册](skills/wangshen/references/cli-reference.md)**。

</details>

## 可选配置与北森自动收码（SmsForwarder）

常规使用无需额外配置环境变量。如需自定义数据目录、启用自动短信收码或第三方验证码服务，可将根目录的 [`.env.example`](.env.example) 复制为 `.env` 按需填写：

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `WANGSHEN_HOME` | `~/.local/share/wangshen` | 本地数据目录（存放档案库 `materials.sqlite`、浏览器会话等） |
| `WANGSHEN_HEADLESS` | 未设置（可见窗口） | 设为 `1` 启用无头模式（适用于无桌面环境终端扫码或跑测试） |
| `WANGSHEN_CHROMIUM` | Playwright 内置 Chromium | 指定本机自定义 Chromium 可执行文件路径 |
| `WANGSHEN_MAX_SKILL_ROWS` | `8` | 表单「技能」多行区块自动新增行数的上限 |
| `WANGSHEN_SMS_PHONE` | 未设置 | **可选**：北森网申短信登录手机号 |
| `WANGSHEN_SMS_WEBHOOK_URL` | 未设置 | **可选**：验证码查询地址（本机 `sms-serve` 默认 `http://127.0.0.1:8787/api/codes`） |
| `WEBHOOK_SECRET` | 自动生成 | **可选**：本机 `wangshen sms-serve` 校验手机 SmsForwarder 请求的加签密钥 |
| `QUERY_TOKEN` | 自动生成 | **可选**：验证码查询接口的 Bearer 令牌 |
| `CAPSOLVER_API_KEY` | 未设置 | **可选**：CapSolver API Key，用于登录页与提交阶段自动求解 GeeTest 验证码 |

### 可选模块：配合 SmsForwarder 实现北森自动短信登录（无需服务器和域名）

> [!NOTE]
> **本模块完全可选**。不配置短信转发同样可以顺畅使用 OpenWangShen：首次打开某家北森企业遇到登录页时，你在弹出的浏览器窗口手动填一次手机验证码，告诉 Agent「登录好了继续」即可（浏览器登录态会自动持久化保存）。仅当你希望**全程免掏手机、无人值守完成北森首次短信登录**时，才需选装本模块。

`wangshen` 已**内置本机短信验证码接收服务**（`wangshen sms-serve`），配合开源 Android 应用 [SmsForwarder（短信转发器）](https://github.com/pppscn/SmsForwarder/releases)，**普通用户无需购买云服务器或域名**即可开箱使用（验证码仅在内存保留 10 分钟且不落盘）：

```mermaid
flowchart LR
    Phone["Android 手机 (SmsForwarder)"] -->|"POST /webhook/sms (HMAC加签)"| Receiver["本机 wangshen sms-serve (或云服务器)"]
    CLI["OpenWangShen 填表进程"] -->|"GET /api/codes (Bearer)"| Receiver
    CLI <-->|"自动填手机号与验证码"| Beisen["北森招聘登录页 (*.zhiye.com)"]
```

#### 第一步：手机端安装并配置 SmsForwarder（所有方案通用）

1. 前往 [SmsForwarder 官方 Releases](https://github.com/pppscn/SmsForwarder/releases) 下载安装 APK，授予读取短信权限，并在系统设置中开启**「省电无限制 + 允许自启动 + 后台任务卡片上锁」**（防止锁屏被杀后台）。
2. 在「转发规则」中新增短信规则，**务必配置正则匹配 `(验证码|校验码|动态码|OTP)`**，仅转发验证码短信，避免泄露私人日常短信。

#### 第二步：按你的网络环境三选一接入电脑

| 场景与人群 | 推荐方案 | 操作步骤 |
|---|---|---|
| **1. 校园网 / 宿舍首选**<br>*(有 AP 隔离、零成本最稳)* | **本机 `sms-serve` + USB 数据线** | ① 在求职目录新开终端运行 `wangshen sms-serve`（首次运行会自动生成密钥写入 `.env`，请在 `.env` 补填 `WANGSHEN_SMS_PHONE`）；<br>② 手机插 USB 线开启 USB 调试，电脑执行 `adb reverse tcp:8787 tcp:8787`；<br>③ 手机 SmsForwarder 新增 POST Webhook 通道，地址固定填 `http://127.0.0.1:8787/webhook/sms`，填入终端显示的 `Secret` 加签密钥（流量纯走数据线，极度安全）。 |
| **2. 在家 / 手机热点 / 跨网无线**<br>*(不想插数据线、零成本)* | **本机 `sms-serve --lan`<br>（可选配 Tailscale）** | ① 在求职目录运行 `wangshen sms-serve --lan`（并在 `.env` 补填 `WANGSHEN_SMS_PHONE`）；<br>② **同一家庭 Wi-Fi 或手机热点**：直接把终端打印出的局域网地址 `http://192.168.x.x:8787/webhook/sms` 填入手机 SmsForwarder；<br>③ **校园网或手机用 5G 流量**：手机和电脑各装一个免费的 [Tailscale](https://tailscale.com) 登录同一账号，填入终端打印的 `http://100.x.y.z:8787/webhook/sms`（WireGuard 全程加密且 IP 固定）。 |
| **3. 已有云服务器与域名**<br>*(追求 7×24 全天候免开终端)* | **独立部署 [`sms-webhook/`](sms-webhook/README.md)** | 无需在本机运行 `sms-serve`，直接按 **[sms-webhook/README.md](sms-webhook/README.md)** 在 Ubuntu 服务器上通过 `systemd` + Caddy HTTPS 常驻运行零依赖 Python 服务端，并将本机 `.env` 的 `WANGSHEN_SMS_WEBHOOK_URL` 指向 `https://你的域名/api/codes`。 |

> [!WARNING]
> `.env`、`AGENTS.local.md`、`~/.local/share/wangshen` 下的数据库与浏览器会话均包含未加密的个人隐私或登录凭证，请妥善保管本机文件，切勿上传至公开代码仓库。

## 架构与目录结构

```text
OpenWangShen/
├── AGENTS.md                   # 仓库级通用 Agent 协作流程、查证优先级与安全红线
├── CLAUDE.md                   # Claude Code 上下文自动加载桥接文件 (@AGENTS.md)
├── AGENTS.local.example.md     # 个人求职偏好与预授权模板（复制或 init 为 AGENTS.local.md）
├── skills/wangshen/            # 支持 npx skills 跨客户端安装的 Agent Skill 与 CLI 参考手册
├── sms-webhook/                # 供云服务器 7×24 托管的独立短信中转服务（无服务器用户直接用内置 wangshen sms-serve）
├── src/                        # wangshen 核心引擎源码（档案库、职悟空检索、北森/Moka 表单驱动、预览核对）
├── scripts/                    # 浏览器沙箱 V8 覆盖率映射辅助脚本
└── test/                       # 50 套单元、控件、平台回放与端到端回归测试
```

```mermaid
flowchart LR
    User["求职者 (自然语言对话)"] <--> Agent["AI Agent (AGENTS.md + wangshen Skill)"]
    Agent <-->|"JSON 状态机调用"| CLI["wangshen 本地引擎"]
    CLI --> DB[("本地证据档案库 (SQLite WAL)")]
    CLI --> Browser["持久化 Stealth Chromium (北森 / Moka / 飞书)"]
    CLI -. 可选 .-> Ext["岗位检索 / sms-webhook / CapSolver"]
```

## 开发与测试

如需从源码参与开发或本地调试：

```bash
git clone https://github.com/Misty-Star/OpenWangShen.git
cd OpenWangShen
npm ci
npx playwright install chromium
npm run build && npm link

# 运行全部回归测试（无头模式）
WANGSHEN_HEADLESS=1 npm test

# 运行测试并校验覆盖率门禁（行覆盖率 >= 80%）
WANGSHEN_HEADLESS=1 npm run coverage
```

欢迎通过 Issues 反馈校招网申页面的组件兼容问题，或提交 PR 补充脱敏表单样例与平台识别规则。

## 平台支持与已知边界

- **已支持平台与控件**：原生 HTML、ARIA、Element UI/Plus、Ant Design、iView 及部分 `sd-*` 组件；内置北森 Phoenix、Moka、飞书、Hotjob、字节跳动专用表单识别规则。
- **已知边界**：
  - 当前仅扫描主页面文档，不自动穿透跨域 `iframe`。
  - 当网页强制要求具体日期（年月日）而简历仅有年月精度时，会停下向你确认具体日期，不自动伪造“1号”。
  - 遇到手写签名、活体核身、在线测评或未配置密钥的人机验证时，需由本人在保留的浏览器窗口完成后让 Agent 继续。

## 合规使用与免责声明

1. **用途限定**：本项目仅供求职者**个人校招/实习求职提效**及本地浏览器自动化技术研究使用，**严禁用于商业收费代投、批量虚假简历投递、恶意刷量或未授权的招聘数据抓取**。
2. **信息真实性责任**：使用者对录入本地档案、`AGENTS.local.md` 及提交至各招聘网站的全部个人信息、经历与附件的**真实性、准确性与合法性负全部责任**。默认模式下所有申请均在浏览器窗口由本人核对提交；若使用者自行配置启用预授权代投或第三方辅助组件，即视作本人对投递行为及内容的完全确认。
3. **平台条款与风险自担**：各招聘网站的服务条款与页面结构可能随时调整。使用者应自觉遵守目标网站的用户协议与投递频率规范，因不当使用导致的账号受限、投递异常或其他后果均由使用者自行承担，项目作者与贡献者不承担任何连带责任。

## 开源协议

本项目基于 [Apache License 2.0](LICENSE) 开源。
