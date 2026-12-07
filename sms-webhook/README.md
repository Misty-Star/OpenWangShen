# SmsForwarder 云端常驻转发服务（`sms-webhook`）

> [!TIP]
> **没有云服务器或域名的普通用户无需部署本目录！**  
> `wangshen` CLI 已直接内置了完全同协议的本机接收命令 **`wangshen sms-serve`**（支持 USB `adb reverse` 数据线直连、`--lan` 家庭 Wi-Fi / 热点直连或 Tailscale 免费组网），开箱即用，详见主仓库 [README.md](../README.md#可选配置与北森自动收码smsforwarder)。  
> **本目录仅面向拥有独立 Ubuntu 云服务器与域名的进阶用户**，用于在云端实现 7×24 小时免开本地终端的 HTTPS 托管。

本目录提供与 **OpenWangShen（`wangshen` CLI）** 配套的轻量级短信验证码中转服务，用于实现北森（`*.zhiye.com`）等校招网申系统的自动短信登录。

服务仅依赖 **Python 3 标准库**（零第三方依赖），通过 `systemd` 常驻运行：Android 手机上的 [SmsForwarder（短信转发器）](https://github.com/pppscn/SmsForwarder) 收到验证码短信后以 HMAC-SHA256 加签推送至本服务，`wangshen` CLI 在触发页面发码后通过 Bearer Token 轮询拉取新验证码。

```text
Android 手机 (SmsForwarder) ──POST /webhook/sms (HMAC加签)──▶ sms-webhook (内存保留10分钟) ◀──GET /api/codes (Bearer)── 本机 wangshen CLI
```

## 接口说明

| 方法与路径 | 用途 | 鉴权方式 |
|---|---|---|
| `POST /webhook/sms` | 接收 SmsForwarder 默认表单推送 | SmsForwarder `timestamp` + `sign` 加签密钥（`WEBHOOK_SECRET`） |
| `GET /api/codes` | 返回最多 5 条未过期记录（按接收时间从新到旧，支持 `?from=发送方` 过滤；空列表返回 `[]`） | `Authorization: Bearer <QUERY_TOKEN>` |
| `GET /api/codes/latest` | 返回最新一条未过期验证码（支持 `?from=10690000` 精确过滤；无记录返回 `404`） | `Authorization: Bearer <QUERY_TOKEN>` |

**安全与隐私特性**：
- 每条验证码自服务接收起**最多在内存中保留 10 分钟**，全局最多缓存 5 条，服务重启即清空，不落盘存储任何短信或手机号。
- 服务主动禁用 HTTP 访问日志，避免路径、签名、短信正文或验证码写入系统日志。
- 验证码按字符串原样保存（保留前导零，如 `012345`）。

---

## 1. 部署服务端（Ubuntu 22.04 / 24.04）

进入仓库的 `sms-webhook` 目录执行以下命令完成首次安装：

```bash
sudo apt update
sudo apt install -y python3
sudo install -D -m 0644 sms_webhook.py /opt/sms-webhook/sms_webhook.py
sudo install -m 0644 sms-webhook.service /etc/systemd/system/sms-webhook.service
sudo install -m 0600 /dev/null /etc/sms-webhook.env

# 生成两组独立的随机密钥（WEBHOOK_SECRET 填手机端，QUERY_TOKEN 填本机 .env）
python3 -c 'import secrets; print("WEBHOOK_SECRET=" + secrets.token_hex(32)); print("QUERY_TOKEN=" + secrets.token_hex(32))'
sudoedit /etc/sms-webhook.env
```

将生成的 `WEBHOOK_SECRET=...` 与 `QUERY_TOKEN=...` 两行原样写入 `/etc/sms-webhook.env`（如需修改默认监听地址或端口，可额外添加 `HOST=127.0.0.1`、`PORT=8787`）。随后启动服务：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now sms-webhook
sudo systemctl status sms-webhook --no-pager
```

程序默认仅监听本机回环 `127.0.0.1:8787`。当手机与服务器不在同一局域网/回环环境时，需配置 HTTPS 反向代理对外暴露。

---

## 2. 配置 HTTPS 反向代理（Caddy 示例）

已有 Nginx / Caddy 等反向代理时，将下列路径转发至 `http://127.0.0.1:8787`，保留原始路径、查询参数与 `Authorization` 请求头（建议在代理层关闭该站点的访问日志）。

以下示例使用 Caddy（需提前将域名如 `sms.example.com` 解析至服务器，并放通 TCP `80` / `443` 端口）：

```bash
sudo apt install -y caddy
sudoedit /etc/caddy/Caddyfile
```

在 `Caddyfile` 中添加站点配置（将 `sms.example.com` 替换为你的实际域名）：

```caddyfile
sms.example.com {
    @sms path /webhook/sms /api/codes /api/codes/latest
    handle @sms {
        reverse_proxy 127.0.0.1:8787
    }
    handle {
        respond 404
    }
}
```

校验并重载 Caddy：

```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

> [!TIP]
> 如果 `wangshen` CLI 就运行在这台 Ubuntu 主机上，可从上方 Caddy 的 `@sms path` 中移除 `/api/codes` 和 `/api/codes/latest`（仅对公网暴露手机推送入口 `/webhook/sms`），CLI 直接通过 `http://127.0.0.1:8787/api/codes` 本机查询即可。

---

## 3. 安装与配置 SmsForwarder（Android 手机端）

### 3.1 下载安装与系统后台保活
1. **官方渠道下载**：前往 [SmsForwarder 官方 GitHub Releases](https://github.com/pppscn/SmsForwarder/releases)（或 F-Droid）下载对应架构的 APK 安装在接收求职短信的 Android 手机上。**请勿从不明第三方站点下载修改版安装包，以防短信隐私泄露。**
2. **授予必要权限与后台保活**（国产 ROM 必做，否则锁屏数分钟后会被系统杀后台导致漏收验证码）：
   - 授予「读取短信」「接收短信」与「通知」权限；
   - 在系统设置中将该应用的省电策略设为**「无限制 / 忽略电池优化」**；
   - 开启**「允许自启动 / 后台弹出界面」**，并在手机多任务卡片界面将该应用**下拉上锁**；
   - 在 SmsForwarder「通用设置」中开启前台常驻通知服务。

### 3.2 配置 Webhook 发送通道与隐私过滤规则
1. 打开 SmsForwarder，进入 **「发送通道」→ 新增「Webhook」通道**：

| 设置项 | 填写内容 |
|---|---|
| 通道名称 | 例如 `OpenWangShen-SMS` |
| WebServer / Webhook 地址 | `https://sms.example.com/webhook/sms`（替换为实际域名） |
| 请求方式 | `POST` |
| webParams / 请求参数 | **留空**（使用默认 `application/x-www-form-urlencoded` 表单） |
| Secret / 加签密钥 | 填入 `/etc/sms-webhook.env` 中的 `WEBHOOK_SECRET` 值 |

2. 进入 **「转发规则」→ 新增「短信」规则**并绑定上述通道：
   - **强烈建议配置正则或关键词过滤**（隐私最小化原则）：匹配字段选「短信内容」，匹配模式选「正则匹配」，填入如 `(验证码|校验码|动态码|verification code|OTP)`（或进一步限定含 `北森|招聘|Moka`），**避免将银行动账或私人日常短信转发至公网服务**。

服务会校验表单中的毫秒级 `timestamp` 与 HMAC `sign`（手机与服务器系统时间误差须小于 5 分钟，建议手机开启自动对时）。默认支持提取「验证码 / 驗證碼 / 校验码 / 动态码 / OTP / verification code」附近的 4–8 位半角或全角数字（例如 `【北森】 验证码:012345 （10分钟内有效）` 与 `【北森】 验证码：「０１２３４５」` 均会提取为 `012345`）。更多字段细节参见 [SmsForwarder 官方 Webhook 文档](https://github.com/pppscn/SmsForwarder/wiki/%E9%99%84%E5%BD%951%EF%BC%9A%E5%90%91webhook%E5%8F%91%E9%80%81post-get-put-patch%E8%AF%B7%E6%B1%82)。

---

## 4. 在 OpenWangShen 中配置对接

在运行 `wangshen` 的工作目录创建 `.env`（可复制根目录 `.env.example`）：

```dotenv
WANGSHEN_SMS_PHONE=13800138000
WANGSHEN_SMS_WEBHOOK_URL=https://sms.example.com/api/codes
QUERY_TOKEN=填入_/etc/sms-webhook.env_中的_QUERY_TOKEN
# 若登录页弹出极验滑块/点选，可同时配置 CapSolver API Key 自动求解：
# CAPSOLVER_API_KEY=CAP-...
```

配置完成后，执行 `wangshen fill '<北森岗位链接>'` 遇到未登录状态时，CLI 会自动切换到短信登录、填入手机号、勾选登录协议并轮询拉取新验证码完成登录。

---

## 5. 手动查询与故障排查

### 手动测试查询接口

```bash
read -r -s -p 'QUERY_TOKEN: ' QUERY_TOKEN
printf '\n'
curl -sS -H "Authorization: Bearer ${QUERY_TOKEN}" \
  'https://sms.example.com/api/codes/latest'
```

按发件人过滤时使用 `curl -G --data-urlencode 'from=+8610690000'` 以保留开头的加号。正常响应示例：

```json
{
  "from": "10690000",
  "code": "012345",
  "forwarded_at": "2026-11-20T14:00:00.123Z",
  "received_at": "2026-11-20T14:00:00.400Z",
  "expires_at": "2026-11-20T14:10:00.400Z"
}
```

### 排查收不到验证码

1. **检查服务连通性与签名拦截**：分别从服务器本机与外部网络发送一条无签名测试请求：
   ```bash
   curl -isS --max-time 10 --data-urlencode 'content=webhook-check' 'http://127.0.0.1:8787/webhook/sms'
   curl -isS --max-time 10 --data-urlencode 'content=webhook-check' 'https://sms.example.com/webhook/sms'
   ```
   两次均应返回 `401` 与 `{"error":"invalid_signature_or_timestamp"}`，证明请求已顺利抵达 Python 服务。
   - 若本机失败：执行 `sudo journalctl -u sms-webhook -n 50 --no-pager` 与 `sudo ss -ltnp 'sport = :8787'` 排查启动报错或端口占用。
   - 若仅公网 HTTPS 失败：检查 DNS 解析、云服务器安全组 `443` 端口、TLS 证书与反代路径（必须精确为 `/webhook/sms`）。
2. **在 SmsForwarder 内验证通道与入库**：
   - 点击通道自带的「测试」按钮：由于默认测试文案不含验证码数字，返回 `200` 且 `{"ok":true,"stored":false}` **表示加签与网络完全正常**。
   - 向该手机发送一条真实测试短信（如 `【测试】您的验证码为 012345`）：命中转发规则后返回 `{"ok":true,"stored":true}`，10 分钟内即可通过 `/api/codes` 读到。
   - 若手机端报 `401`：核对 `WEBHOOK_SECRET` 是否一致、手机系统时间是否偏差超过 5 分钟。
   - 若手机端报 `415`：确认请求方式为 `POST`、`webParams` 留空且未自定义 `Content-Type` 请求头。
