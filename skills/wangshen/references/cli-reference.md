# OpenWangShen CLI 参考手册

本文档提供 `wangshen` CLI 的完整命令参数、档案 schema、JSON 载荷格式、环境变量与常见错误处理细节。

## 1. 完整命令速查

| 命令                                                       | 说明                                                              | 典型返回                                                                                         |
| ---------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `wangshen --help`                                           | 列出所有受支持命令                                                | `{"commands":[...]}`                                                                             |
| `wangshen init [dir] [--force] [--offline-skill]`           | 在目标目录释放 `AGENTS.md`、`CLAUDE.md`、`AGENTS.local.md`、`.env.example` 与 `.gitignore`（`--offline-skill` 额外释放离线技能副本，`--force` 更新模板但绝不覆盖已有 `AGENTS.local.md`） | `{"dir","created":[...],"updated":[...],"skipped":[...]}` |
| `wangshen sms-serve [--lan] [--host <ip>] [--port <port>] [--no-write-env]` | 启动内置 SmsForwarder 短信验证码本机接收与查询服务（首次运行自动生成 `WEBHOOK_SECRET` / `QUERY_TOKEN` 写入 `.env`，`--lan` 监听 `0.0.0.0` 供局域网/热点/Tailscale 手机直连） | 常驻监听进程（配置摘要输出至 `stderr`） |
| `wangshen material add <path>`                              | 索引 PDF / MD / TXT 材料                                          | `{"id":"<sha256>","passages":N}`                                                                 |
| `wangshen material show <source-id>`                        | 按原文顺序列出材料片段                                            | `[{"id","path","page","body"},...]`                                                              |
| `wangshen material search <query>`                          | 子串搜索文档材料片段（最多 20 条）                                | `[{"id","path","page","body"},...]`                                                              |
| `wangshen records schema`                                   | 输出内置条目类型、字段键与中文别名                                | `{"person":...,"employment":...,"skill":...}`                                                    |
| `wangshen records list [kind]`                              | 列出未归档条目；省略 `kind` 列出全部                              | `[{"id","kind","sort_order"},...]`                                                               |
| `wangshen records show <record-id>`                         | 查看条目当前字段、冲突、历史与证据                                | `{"id","kind","fields","conflicts","values"}`                                                    |
| `wangshen records apply --stdin`                            | 幂等批量新增或更新条目                                            | `{"ids":["<uuid>",...]}`                                                                         |
| `wangshen records delete <record-id>`                       | 软归档条目（保留证据与旧值，同时撤回关联偏好）                    | `{"deleted":"<uuid>"}`                                                                           |
| `wangshen attachment add <path> [--default resume\|photo]`  | 注册上传白名单文件，可选同时设为默认简历或证件照                  | `{"registered":true,"path":"...","defaultRole"?:"resume\|photo"}`                                |
| `wangshen attachment default <resume\|photo> <path>`        | 注册文件并设为默认简历（`resume`）或证件照（`photo`）             | `{"registered":true,"path":"...","defaultRole":"resume\|photo"}`                                 |
| `wangshen attachment list`                                  | 列出全部已登记白名单文件及当前默认简历/证件照路径                 | `{"files":[...],"defaults":{"resume":...,"photo":...}}`                                          |
| `wangshen facts search <query>`                             | 搜索个人档案与未迁移旧事实（最多 50 条）                          | `[{"id","section","entity","label","value"},...]`                                                |
| `wangshen fields <task> [--section <区块>]`                 | 查询最近表单步骤快照，含网页值、记录身份和可编辑状态              | `{"task","revision","sections":[...]}`                                                           |
| `wangshen facts suggest <task>`                             | 查看可复用字段的值、来源与冲突                                    | `{"task","revision","suggestions":[...]}`                                                        |
| `wangshen facts accept <task> --stdin`                      | 按 ID 采纳已核实的建议，输入 `{"ids":["<建议ID>"]}`               | `{"task","accepted":[...]}`                                                                      |
| `wangshen import <csv>`                                     | 导入 CSV 种子数据                                                 | `{"rows","added","empty","conflicts"}`                                                           |
| `wangshen jobs login`                                       | 微信扫码登录职悟空                                                | `{"state":"logged_in"}`                                                                          |
| `wangshen jobs logout`                                      | 删除本地职悟空会话文件                                            | `{"state":"logged_out"}`                                                                         |
| `wangshen jobs filters`                                     | 获取城市代码与岗位类别代码                                        | `{"onlineCount","newIn7DaysCount","jobTypes","cities"}`                                          |
| `wangshen jobs recommend [opts]`                            | 职悟空推荐岗位                                                    | `{"jobs","totalCount","pageNo","pageSize","isEndPage"}`                                          |
| `wangshen jobs search <kw> [opts]`                          | 职悟空关键词检索                                                  | 同上；加 `--platform` 含 `matchedCount` / `nextPage`，加 `--check-live` 含 `filteredClosedCount` |
| `wangshen jobs detail <id> [src]`                           | 查询岗位详情与投递链接                                            | `{"jobId","title","applicationUrl","sourceUrl",...}`                                             |
| `wangshen jobs fill <id> [src]`                             | 使用职悟空岗位编号创建填表任务（含北森停招前置探活）              | 同 `fill`                                                                                        |
| `wangshen fill <url>`                                       | 创建并启动填表任务（对北森岗位先执行停招/404 轻量探活）           | `{"id","state","gaps"?,"sectionContexts"?,...}`                                                  |
| `wangshen submit <task> [--force] [--close]`                | 在已打开的任务窗口执行预览跳转、承诺勾选、验证码联动与最终提交    | `{"id","state":"applied\|quota_blocked","application":...,"closed":...}`                         |
| `wangshen review <task> [--live \| --stdin]`                | 对比个人档案、官网草稿与实时最终预览页差异                        | `{"task","status","differences","fields":[...]}`                                                 |
| `wangshen tasks list [task ...]`                            | 列出全部或指定任务的简要状态与投递回执                            | `[{"id","state","formState","reason","application","quota","closed"},...]`                       |
| `wangshen applications list`                                | 查看本地已确认投递历史                                            | 按确认时间倒序的记录数组                                                                         |
| `wangshen applications recheck <task> [--account <UserId>]` | 对账官网投递历史记录以补齐回执                                    | 更新后的任务状态                                                                                 |
| `wangshen applications confirm <task>`                      | 本人确认投递成功后手动补记                                        | 该任务的投递记录                                                                                 |
| `wangshen applications quota <task> <reason>`               | 记录官网明确提示的限投/重复投递受阻原因（1–220 字）               | 更新后的任务状态（`state: "quota_blocked"`）                                                     |
| `wangshen status <task>`                                    | 查询任务状态、缺项与投递结果                                      | `{"id","state","application","gaps"?,"sectionContexts"?,"reason"?,"closed"?}`                    |
| `wangshen gaps <task> [--context]`                          | 查询任务缺项（加 `--context` 附带所在区块同行字段值）             | 缺项数组或 `{"gaps":[...],"sectionContexts":[...]}`                                              |
| `wangshen resolve <task> <field> --stdin`                   | 写入单个缺项解决方案（支持 `task`/`fact`/`mapping`/`preference`） | `{"resolved":"<field-id>"}`                                                                      |
| `wangshen resume <task> [--stdin]`                          | 恢复/重启任务，或批量提交答案、补行、字段修改后继续填表           | `{"id","state","gaps"?,"sectionContexts"?,...}`                                                  |
| `wangshen close <task>`                                     | 关闭浏览器窗口并释放锁                                            | `{"id","state":...,"closed":true}`                                                               |

> 说明：`--json` 与 `--stdin` 可传入命令参数，所有命令默认向 `stdout` 输出 JSON。

## 2. 内置档案 Schema（`records schema`）

| `kind`        | 对应区块                                                               | 标准字段键（及中文别名）                                                                                                                                                                                                                                                                  |
| ------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `person`      | 个人信息、基本信息（单实例）                                           | `name`（姓名）、`email`（邮箱/电子邮箱/电子邮件）、`phone`（手机号/手机号码）、`birth_date`（出生日期/出生时间）、`graduation_date`（毕业时间/毕业日期）、`degree`（最高学历）、`学习形式`（学习形式/受教育类型）、`已获得offer数`（已获得offer数/已获得几份其他公司offer）               |
| `employment`  | 工作经历、实习经历                                                     | `organization`（公司名称/单位名称/实习单位）、`employment_type`（工作类型）、`role`（职务/职位名称）、`description`（工作描述/实习内容/工作职责）、`start_date`（开始时间/工作开始时间/入职日期/入职时间）、`end_date`（结束时间/工作结束时间/离职日期/离职时间）、`location`（工作地点） |
| `education`   | 教育经历、教育背景                                                     | `school`（学校/毕业院校/学校名称/就读院校）、`degree`（学历）、`major`（专业/专业名称）、`gpa`（绩点/GPA/成绩(GPA)/平均绩点/平均学分绩点/绩点(如3.7/5.0)）、`学习形式`（学习形式/受教育类型）、`start_date`（开始时间/入学日期/入学时间）、`end_date`（结束时间/毕业日期/毕业时间）       |
| `project`     | 项目经历、项目经验                                                     | `name`（项目名称）、`role`（项目角色/项目职务/职务/担任职务/角色/职位/职责）、`description`（项目描述/项目简介）、`start_date`（开始时间）、`end_date`（结束时间）                                                                                                                        |
| `award`       | 奖励荣誉、获奖情况、获奖经历                                           | `name`（奖励名称/获奖项/奖项名称/获奖名称）、`award_date`（获奖时间/获奖日期）                                                                                                                                                                                                            |
| `skill`       | 技能、专业技能、IT技能、技能特长、专业能力、技术栈                     | `name`（技能名称/技能/技能类别/技能类型/名称/技术名称）、`level`（熟练程度/掌握程度/技能掌握程度/技能水平/熟练度/水平）                                                                                                                                                                   |
| `certificate` | 资格证书、证书、职业资格、专业证书、技能证书、证书信息                 | `name`（证书名称/资格证书/证书/名称/获得证书）、`issue_date`（获得时间/获证时间/发证时间/获得日期/发证日期/取得时间）                                                                                                                                                                     |
| `语言能力`    | 语言能力、外语能力、语言水平                                           | `语言类型`（语言类型/语言类型(语种)/语种/外语语种）、`掌握程度`（掌握程度/熟练程度/外语水平/语言水平）                                                                                                                                                                                    |
| `family`      | 家庭成员、家庭情况、家庭信息、家庭成员信息、家庭关系                   | `name`（姓名/成员姓名/家庭成员姓名/亲属姓名）、`relationship`（关系/称谓/与本人关系/与我的关系/家庭关系/亲属关系）、`organization`（工作单位/工作单位及部门/现工作单位/单位/单位名称/所在单位）、`role`（职务/职位/担任职务/职业）、`phone`（联系电话/联系方式/手机号码/手机号/电话）     |
| `campus`      | 校园经历、在校经历、校内经历、校园活动、在校实践、学生工作、社团活动等 | `organization`（组织名称/社团名称/组织/部门/活动名称等）、`role`（职务/职位/角色/担任职务等）、`description`（活动描述/经历描述/工作内容/职责描述等）、`start_date`（开始时间/开始日期）、`end_date`（结束时间/结束日期）                                                                 |

- 自定义中文区块名也可作为 `kind` 写入（需以汉字开头），字段键可直接使用中文标签。
- 实习经历在表单「实习经历」区块中会按 `employment_type` 是否为 `"实习"` / `"internship"` 自动筛选。
- **技能矩阵反查**：当技能类区块直接以具体技术名作为字段 Label（如 `PyTorch` 或 `Docker / Kubernetes`）要求选择掌握程度时，`Store.matchField` 会自动按 `skill.name` 反查对应条目的 `level`。

## 3. JSON 载荷格式

### `records apply --stdin`

```json
{
  "requestId": "unique-idempotent-key",
  "records": [
    {
      "kind": "education",
      "sort_order": 1,
      "fields": {
        "school": { "value": "示例大学", "passage": "<PASSAGE_ID>" },
        "degree": { "value": "硕士", "passage": "<PASSAGE_ID>" },
        "start_date": { "value": "2023-09", "passage": "<PASSAGE_ID>" },
        "end_date": { "value": { "ongoing": true }, "passage": "<PASSAGE_ID>" }
      }
    },
    {
      "id": "<EXISTING_RECORD_ID>",
      "fields": {
        "end_date": {
          "value": "2026-06",
          "confirmation": "用户确认：预计 2026 年 6 月毕业。"
        }
      }
    }
  ]
}
```

规则约束：

- `passage` 与 `confirmation` 二选一，不能同时提供或同时省略。
- 同一 `requestId` 重复提交完全一致的 `records` 会幂等返回上次结果；内容不同会报错 `无效的 requestId：已用于不同内容`。
- `sort_order` 可选，须为非负安全整数，决定多段经历或技能在表单中的优先填写顺序。

### `resolve <task> <field> --stdin`

```json
// 1. 从材料提取事实写入档案（source 与 confirmation 二选一，均须包含 value 原文）
{"scope": "fact", "source": "<PASSAGE_ID>", "value": "2021-09"}
{"scope": "fact", "confirmation": "用户确认：入学时间是 2021-09。", "value": "2021-09"}

// 2. 学习同站点及同招聘平台（北森 *.zhiye.com / Moka app.mokahr.com/*）的字段映射
{"scope": "mapping", "factId": -12}

// 3. 记录本人确认的站点/平台偏好（confirmed 必须为 true；传 "shared": false 可仅限当前单企业租户）
{"scope": "preference", "confirmed": true, "value": "否"}
{"scope": "preference", "confirmed": true, "value": "是", "shared": false}

// 4. 仅本次任务使用（省略 scope 亦默认 task；支持开放问答或已登记附件绝对路径，multiple: true 可传数组）
{"scope": "task", "value": "/abs/path/to/简历.pdf"}
```

- **跨租户共享规则**：当任务站点属于北森（`*.zhiye.com`）或 Moka（`app.mokahr.com/<org>`）时，确认的 `mapping` 与 `preference` 默认同时写入当前租户与平台通配作用域（`https://*.zhiye.com` 或 `https://app.mokahr.com/*`），后续投递同平台其他公司时自动生效，且单租户规则优先级高于平台默认规则。普通独立域名之间严格按 `origin` 隔离。

### `resume <task> --stdin`

新版任务结果中，`reason` 给出中文说明，`reasonCode` 标明原因。

| 原因码                                    | 处理方式                                                    |
| ----------------------------------------- | ----------------------------------------------------------- |
| `field_unrecognized`、`field_ambiguous`   | 确认网页标签指向的档案字段，或提供本次任务的答案            |
| `record_unbound`                          | 核对该行应使用哪条经历                                      |
| `value_missing`、`value_conflict`         | 在绑定的档案条目中补充事实或核对冲突值                      |
| `date_precision`、`value_invalid`         | 按网页需要的日期精度或格式核实答案                          |
| `option_incompatible`                     | 核对选项、可选数量和当前值                                  |
| `control_unavailable`、`control_rejected` | 检查控件能否操作、是否通过网页校验                          |
| `attachment_required`、`attachment_error` | 选择已登记的附件（或绑定默认简历/证件照）并核对网页上传结果 |

从最新的 `gaps` 取字段 ID，可选取其中已确定的部分作答。对有选项的字段，`optionsStatus: "complete"` 表示候选列表完整（CLI 会校验答案必须在 `options` 内），`"partial"` 表示只读到部分候选，`"unavailable"` 表示未能读取候选。`manual: true` 的字段在浏览器手动处理（或经授权通过 CDP 操作）后运行普通 `resume`。

有缺项时，`fill`、`resume` 和 `status` 的结果包含 `sectionContexts`。例如，要查看某个缺项所属的整行（含同一条记录的已填值）：

```bash
wangshen gaps "<TASK>" --context | jq --arg id "<FIELD_ID>" '
  .sectionContexts[] | .section as $section | .rows[]
  | select(any(.fields[]; .id == $id))
  | {section: $section, index, fields}'
```

批量提交示例：

```json
{
  "answers": [
    { "id": "<意向城市字段ID>", "value": "广东省/广州市" },
    {
      "id": "<教育开始时间字段ID>",
      "scope": "fact",
      "value": "2021-09",
      "source": "<PASSAGE_ID>"
    },
    {
      "id": "<获奖时间字段ID>",
      "scope": "fact",
      "value": "2024-11-18",
      "confirmation": "我确认这项奖的获奖日期是2024-11-18。"
    },
    {
      "id": "<多文件附件字段ID>",
      "value": ["/abs/path/transcript.pdf", "/abs/path/certificate.pdf"]
    }
  ]
}
```

- **默认附件自动挂载**：通过 `attachment add <path> --default resume|photo` 或 `attachment default <resume|photo> <path>` 配置后（或仅登记了唯一匹配的简历/照片文件时），网页中空白的简历附件栏与证件照栏会在 `fill` / `resume` 期间自动上传，不会覆盖已有附件，也不会误触通用「附件」栏。
- **原子事务**：批量写入仅支持 `task` 和 `fact`，每个字段 ID 只能出现一次；任一条校验失败会回滚整批答案与档案写入。

### 补行、更正和回存

家庭、校园经历及 Moka 各多行区块可能缺少整条记录。读取 `recordDifferences`，当候选项状态为 `missing` 且 `canAdd` 为真时，指定记录补行：

```json
{ "addRows": [{ "section": "家庭情况", "recordId": "<材料记录ID>" }] }
```

已经核对且本岗位可省略的记录，通过相同结构的 `skipRows` 指定。

更正已有值时，从 `fields` 输出取 `revision` 和 `access: "editable"` 的字段：

```json
{
  "revision": "<快照版本>",
  "edits": [{ "id": "<字段ID>", "expectedOldValue": "16", "newValue": "13" }]
}
```

`answers`、`addRows`、`skipRows`、`edits` 均可单独或组合发送。`facts suggest` 汇总可归属到档案条目的通用字段，经授权后通过 `facts accept <task> --stdin`（`{"ids":["<建议ID>"]}`）回存入库。

### `review <task> [--live | --stdin]`

不传参数时离线比对本地档案与已保存表单草稿；传 `--live` 时从当前活跃窗口实时读取最终预览页并比对；传 `--stdin` 时使用手工抄录的预览结构作单次比对（来源标为 `manual`）：

```json
{
  "url": "https://example.zhiye.com/form?jobAdId=123",
  "sections": [
    {
      "section": "求职意向",
      "rows": [
        {
          "index": 0,
          "fields": [{ "label": "期望月薪（元）", "value": "10000" }]
        }
      ]
    }
  ]
}
```

返回结果重点关注 `differences`（例如毕业日被官网改为月初、同步历史简历时清空学位）以及 `status: "incomplete"` 时各字段下的 `issues`。

## 4. `jobs` 查询选项

可用于 `jobs recommend` 与 `jobs search <keyword>`：

| 选项                | 类型                | 说明                                                                                  |
| ------------------- | ------------------- | ------------------------------------------------------------------------------------- |
| `--page <N>`        | 正整数（默认 `1`）  | 起始页码                                                                              |
| `--page-size <N>`   | 正整数（默认 `50`） | 每个职悟空上游结果页条数                                                              |
| `--city <CODE>`     | 字符串（可重复）    | 城市代码，来自 `jobs filters` 的 `cities[].code`                                      |
| `--job-type <CODE>` | 字符串（可重复）    | 岗位类别代码，来自 `jobs filters` 的 `jobTypes[].code`                                |
| `--auto-apply`      | 布尔开关            | 仅筛选支持自动代填的岗位                                                              |
| `--exclude-applied` | 布尔开关            | 隐藏当前结果中已在本地确认投递的岗位，隐藏数见 `excludedAppliedCount`                 |
| `--check-live`      | 布尔开关            | 并发探活北森岗位状态，过滤已停止招聘或 404 的失效岗位，过滤数见 `filteredClosedCount` |
| `--platform beisen` | 固定值 `beisen`     | 筛选北森岗位（职悟空平台标识为北森或链接属于 `*.zhiye.com`）                          |
| `--platform moka`   | 固定值 `moka`       | 筛选岗位来源或申请链接属于 `https://app.mokahr.com` 的岗位                            |
| `--scan-pages <N>`  | 正整数（默认 `5`）  | 配合 `--platform beisen` 或 `--platform moka` 使用，指定从 `--page` 起连续扫描的页数  |

## 5. 环境变量

| 变量                      | 默认值                   | 用途                                                                                               |
| ------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------- |
| `WANGSHEN_HOME`            | `~/.local/share/wangshen` | 数据目录（`materials.sqlite`、`browser/`、`browser/DevToolsActivePort`、`zhiwukong-session.json`） |
| `WANGSHEN_HEADLESS`        | 未设置（可见窗口）       | 设为 `1` 时启用无头模式（测试或 `jobs login` 终端扫码）                                            |
| `WANGSHEN_CHROMIUM`        | Playwright Chromium      | 指定自定义 Chromium 可执行文件路径                                                                 |
| `WANGSHEN_LOCALE`          | `zh-CN`                  | 浏览器语言区域                                                                                     |
| `WANGSHEN_TIMEZONE`        | `Asia/Shanghai`          | 浏览器时区                                                                                         |
| `WANGSHEN_MAX_SKILL_ROWS`  | `8`                      | 北森/通用表单「技能」多行区块自动新增行数的最大上限                                                |
| `WANGSHEN_SMS_PHONE`       | 未设置                   | 北森短信登录手机号                                                                                 |
| `WANGSHEN_SMS_WEBHOOK_URL` | 未设置                   | 短信查询接口完整地址，例如 `https://sms.example.com/api/codes`                                    |
| `QUERY_TOKEN`             | 未设置                   | 查询接口的 Bearer 令牌                                                                             |
| `WANGSHEN_OTP_COMMAND`     | 未设置                   | 本机短信取码程序绝对路径（不经 shell 展开），60 秒内输出 4–8 位数字                                |
| `WANGSHEN_OTP_ORIGIN`      | 未设置                   | 允许自动取码的登录页精确 origin（含协议、主机、非默认端口）                                        |
| `CAPSOLVER_API_KEY`       | 未设置                   | 可选 CapSolver API Key，用于登录页及提交阶段自动求解 GeeTest 验证码                                |

**`WANGSHEN_OTP_COMMAND` 本机取码协议**：当同时配置 `WANGSHEN_OTP_COMMAND`（绝对路径）与 `WANGSHEN_OTP_ORIGIN` 且当前登录页 `origin` 精确一致时，CLI 点击获取验证码后直接执行该程序（不经 shell 展开），通过 `stdin` 传入 `{"origin":"https://careers.example.com","since":"2026-11-25T03:00:00.000Z"}`，程序须在 60 秒内向 `stdout` 输出 4–8 位数字验证码；超时或触发未解滑块时自动回退至可见窗口人工接管。

## 6. 平台行为与常见错误排查

- **多平台与控件**：支持原生 HTML、ARIA、Element、Ant Design、iView 及部分 `sd-*` 组件；内置北森 Phoenix（含单选/多选 `.phoenix-select--multi` Tag 回读、复选框弹窗、省市末级匹配、日期「至今」）、Moka、飞书、Hotjob、字节专用规则。北森表单支持按档案条数自动扩展教育、工作、项目、获奖、技能等区块（并在租户达到静默行数上限时自动停增）。
- **前置探活**：对 `*.zhiye.com` 岗位详情链接，`fill` / `jobs fill` 会在启动浏览器前请求 `/api/JobAd/GetJobAdInfo` 与重定向状态，遇到 `Status !== 1`（已停止招聘）或 `/404` 下线时直接返回关闭状态，不拉起浏览器。
- **内置终审提交（`submit`）与回执判定**：`wangshen submit <task> [--force] [--close]` 仅在必填项清零且任务处于 `ready_for_review` / `needs_review`（或显式传入 `--force`）时执行；自动处理北森与 Moka 的预览页切换、Cookie 横幅、「我知道了」提示框、真实性/隐私承诺复选框与二次确认弹窗，并等待 `submission-monitor` 确认官方回执。北森提交流程为 `SaveConfirm` 预检查 → 可选提交阶段 GeeTest 校验 → 正式投递接口 `Save`（仅当岗位 ID 匹配且响应满足 `Code === 200 && Data.IsSuccess === true`，或页面新出现明确成功提示时才登记 `application`，`SaveConfirm` 不会误判为已投递）。若检测到手写签名画布或未配置 `CAPSOLVER_API_KEY` 的验证码，会立即报错交由人工处理。
- **主文档限制**：当前仅扫描主文档，不穿透跨域 iframe。
- **常见错误 JSON（`stderr`）**：
  - `事实需要来源原文支持` / `确认原话需要包含字段值`：`scope: "fact"` 必须且只能提供 `source` 或 `confirmation` 之一，且原文/原话须原样包含 `value`。
  - `缺项未绑定到明确的档案条目，请使用 task 答案或核对记录`：该缺项未关联到对应 `records` 记录，无法用 `scope: "fact"` 写入档案，请改用默认 `task` 答案或先核对/建立档案条目。
  - `批量答案仅支持 task 或 fact`：`resume --stdin` 不接受 `mapping` / `preference`，请改用单条 `resolve`。
  - `任务仍有未填完的必填项` / `任务窗口已关闭，请先运行 wangshen resume 打开窗口后再提交`：`submit` 前需先补齐必填项并保持任务窗口开启。
  - `任务页面包含手写签名控件` / `页面弹出人机验证且未配置 CAPSOLVER_API_KEY`：触发人工红线，请在可见浏览器窗口完成后恢复。
  - `职悟空登录已失效，请运行 wangshen jobs login 后重试`：重新运行 `wangshen jobs login` 扫码。
  - `浏览器无法启动或页面操作中断`：检查 Chromium 安装、`WANGSHEN_CHROMIUM` 或桌面显示环境（无头环境需设 `WANGSHEN_HEADLESS=1`）。
