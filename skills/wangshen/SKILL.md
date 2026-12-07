---
name: wangshen
description: >-
  Use this skill when the user wants to manage a local campus-recruiting profile from resumes,
  discover and filter campus/internship jobs on Zhiwukong (including Beisen `*.zhiye.com` and Moka `app.mokahr.com` roles),
  or automate filling and submitting online recruiting application forms (网申) via the `wangshen` CLI (OpenWangShen).
  Trigger for requests such as 校招网申、自动填表、投递简历、简历建档、更新个人档案、职悟空找岗位、筛选北森或Moka岗位、查看缺项、
  or operating any `wangshen` command.
---

# OpenWangShen CLI 工作流

通过本地 `wangshen` CLI 完成「简历建档 → 岗位检索与探活 → 浏览器自动填表 → 复核与终审提交」全流程。所有命令的业务结果均以 JSON 输出到 `stdout`，提示信息、二维码和错误 JSON 输出到 `stderr`（退出码 `1`）。

> 需要完整命令参数、内置 `schema` 字段键、JSON 载荷模板、环境变量与平台边界时，查阅 [CLI 参考手册](./references/cli-reference.md)。若工作区存在 `AGENTS.md` 或 `AGENTS.local.md`，一并读取并遵守其中的授权与个人求职口径。

## 1. 解析并验证 CLI 入口

先确定当前会话使用的可执行方式并复用，不要猜测未列出的子命令：

1. 检查 `command -v wangshen` 是否可用。
2. 若未全局 `npm link`，在仓库根目录确认 `dist/cli.mjs` 存在（修改源码后运行 `npm run build` 更新构建产物），使用 `wangshen` 或 `node dist/cli.mjs` 作为命令前缀。
3. 运行 `<CLI> --help` 验证输出 JSON 包含 `commands` 数组。

## 2. 必须遵守的原则

- **事实必有出处，严禁编造**：写入 `records apply` 的提取字段必须绑定 `material show` 返回的 `passage` ID，且 `value` 必须原样出现在该片段中。补填缺项时，**默认仅用于本轮任务**（省略 `scope`）；仅当判断该事实跨岗位可复用、且有含该值的材料片段 `source` 或用户确认原话 `confirmation`（二选一）时，才使用 `scope: "fact"` 同步写入档案库。
- **保留冲突与日期精度**：多份材料出现不同值时不要擅自覆盖，`records show` 会在 `conflicts` 中标出，需向用户确认后用 `confirmation` 解决。网站要求年月日而简历仅有年月时，不要凭空补日，询问用户确认。
- **尊重人工边界，默认不代为最终提交（除非工作区 `AGENTS.local.md` / `AGENTS.md` 或用户明确授权）**：
  - 到达 `ready_for_review`（或核对完 `needs_review` 差异）时，先核对可选缺项、行记录差异与 `review` / `review --live` 结果；未获代投授权时请用户在保留的浏览器窗口亲自核对提交。
  - **已获授权代投时优先使用内置 `submit` 命令**：当工作区 `AGENTS.local.md` 或用户已明确授权代为完成提交，核对无误后直接运行 `wangshen submit "<TASK>" [--close]`（会自动完成预览跳转、清理常见 Cookie 遮罩与「我知道了」提示、勾选常规承诺框、联动 CapSolver 处理提交阶段 GeeTest v4 并等待官方回执）；仅当遇到特殊自定义页面阻塞时，再通过本地 CDP（读取 `$WANGSHEN_HOME/browser/DevToolsActivePort`）兜底介入。
  - 缺项包含 `"manual": true` 时，`resolve` 与 `resume --stdin` 均会拒绝写回；涉及手写签名（`submit` 亦会自动拦截画布签名）、实名核身等红线项时引导用户在浏览器手动完成后 `resume`，若属已获授权的普通页面控件可通过本地 CDP 介入处理后再 `resume`。
  - `login_required` 或未配置密钥的人机验证时，引导用户在浏览器中完成再 `resume`（严禁破解或手动绕过验证码）。
- **单浏览器档案互斥**：同一 `WANGSHEN_HOME` 下一次只运行一个活跃窗口任务；切换申请其他岗位前必须先 `close`（或 `submit --close`）释放浏览器锁。
- **附件白名单与默认挂载**：仅对用户明确允许或工作区 `AGENTS.local.md` 预授权目录内的文件执行 `attachment add <path>`。可通过 `--default resume|photo` 或 `attachment default <resume|photo> <path>` 绑定默认简历和证件照，使空白的「简历附件 / 证件照」上传栏自动挂载，无需每轮重复传参；手动指定附件答案时只支持 `task`（单文件传绝对路径字符串，`multiple: true` 控件可传绝对路径数组）。

## 3. 核心工作流

### 流程 A：从简历建立与维护个人档案

适用于用户首次提供简历（PDF / MD / TXT）、补交新材料、更正信息或删除经历。

1. **索引材料并读取原文片段**：
   ```bash
   wangshen material add ./简历.pdf
   wangshen material show "<SOURCE_ID>"
   ```
   校验：确认返回 `passages > 0`，并按顺序读取每条片段的 `id`、`page` 与 `body`。
2. **查看标准结构与已有记录**（补交或更新前必须先查，避免重复建档）：
   ```bash
   wangshen records schema
   wangshen records list
   ```
   若已存在对应经历，运行 `wangshen records show "<RECORD_ID>"` 确认现有字段和 ID。
3. **整批幂等写入**：
   - 新增经历：提供内置 `kind`（`person` / `employment` / `education` / `project` / `award` / `skill` / `certificate` / `family` / `campus` / `语言能力`，或自定义中文区块名）与带 `passage` 的 `fields`；结束日期「至今」可用 `"至今"` 或 `{"ongoing": true}`。
   - 补充已有经历：携带已有 `id`，只提交新增或变更字段。
   - 重试同一批请求时复用相同的 `requestId` 和内容（修改内容必须换新 `requestId`）。
   ```bash
   wangshen records apply --stdin <<'JSON'
   {"requestId":"resume-v1-batch-1","records":[{"kind":"employment","fields":{"organization":{"value":"示例公司","passage":"<PASSAGE_ID>"},"employment_type":{"value":"实习","passage":"<PASSAGE_ID>"},"start_date":{"value":"2025-07","passage":"<PASSAGE_ID>"},"end_date":{"value":{"ongoing":true},"passage":"<PASSAGE_ID>"}}}]}
   JSON
   ```
4. **用户更正与归档**：
   - 用户明确纠错：换新的 `requestId`，将确认原话放入 `confirmation`（不能与 `passage` 同传）。
   - 归档废弃记录：`wangshen records delete "<RECORD_ID>"`。
5. **校验写入结果**：对返回的每个条目 ID 运行 `wangshen records show "<RECORD_ID>"`，确认 `fields` 完整且 `conflicts` 为空（若有 `conflicts`，逐项询问用户后用 `confirmation` 解决）。

### 流程 B：职悟空岗位检索、筛选与停招探活

适用于搜索/推荐校招与实习岗位、筛选北森或 Moka 网申岗位并过滤已停招失效链接。

1. **登录态检查与扫码**：直接执行查询或 `jobs filters`；若报错提示需要先登录或会话失效，启动登录并告知用户扫码：
   ```bash
   wangshen jobs login
   ```
   默认打开可见 Chromium 窗口供微信扫码；无显示环境时加 `WANGSHEN_HEADLESS=1` 在 stderr 输出终端二维码。
2. **查询筛选代码与检索岗位**：
   ```bash
   wangshen jobs filters
   wangshen jobs recommend --page 1 --page-size 20
   wangshen jobs search "后端" --page 1 --city "<CITY_CODE>" --auto-apply
   wangshen jobs search "AI应用" --platform beisen --exclude-applied --check-live --scan-pages 5
   wangshen jobs search "Agent" --platform moka --exclude-applied --scan-pages 5
   ```
   - `--city` 和 `--job-type` 可重复传入多个代码。
   - `--exclude-applied` 隐藏本地已确认投递的岗位；`--check-live` 在检索阶段并发探活北森岗位链接，自动剔除已停招或 404 的失效岗位（返回 `filteredClosedCount`）。
   - `--platform beisen|moka` 返回 `matchedCount`、`upstreamTotalCount` 与 `nextPage`；继续翻页时将 `nextPage` 传给 `--page`（`nextPage` 为 `null` 表示已到末页）。
3. **获取详情与启动填表**：
   ```bash
   wangshen jobs detail "<JOB_ID>" "<SOURCE_TYPE>"
   wangshen jobs fill "<JOB_ID>" "<SOURCE_TYPE>"
   ```
   优先用 `jobs fill` 保存岗位身份便于去重与对账；也可直接将已知链接传给 `wangshen fill "<URL>"`。对北森岗位链接，`fill` 会在启动浏览器前执行毫秒级前置探活，若官网已停止招聘或 404 会直接返回关闭状态，避免空跑浏览器和短信登录。

### 流程 C：网申自动填表、缺项沉淀与终审提交

1. **配置默认附件并启动任务**：
   ```bash
   wangshen attachment add ./resume.pdf --default resume
   wangshen attachment add ./avatar.jpg --default photo
   wangshen attachment list
   wangshen fill "<APPLICATION_URL>"
   ```
   记录返回的 `id` 作为 `<TASK>`。空白的简历附件与证件照栏会自动上传已绑定的默认文件（或唯一匹配文件）。
2. **根据 `state` 推进循环**（每次变更后用 `wangshen status "<TASK>"` 或 `resume` 返回值确认最新状态）：
   - **`applied` / `quota_blocked`**：已投递或官网明确限投的任务移出重试队列。通过 `wangshen tasks list [TASK ...]` 批量检查。旧任务漏记限投且有明确官网提示时，可用 `wangshen applications quota "<TASK>" "<实际原因>"` 补记。
   - **`needs_input`（存在缺项或资料冲突）**：
     1. **核对缺项及其所在记录**：运行 `wangshen gaps "<TASK>" --context`（或读取 `fill` / `resume` 返回的 `gaps` 与 `sectionContexts`），结合同行已填字段核对。
        - 选择题 `optionsStatus` 为 `complete` 时必须按 `options` 中的精确值作答；为 `partial` 或 `unavailable` 时切勿盲猜，按需通过 CDP 查看完整下拉候选后再填。
        - 技能区块既支持自动多行扩展（默认最多 `WANGSHEN_MAX_SKILL_ROWS=8` 行，自动绑定已预填行），也支持将具体技能名作为字段 Label（如 `PyTorch`）自动反查档案中的熟练度。
     2. **区分通用事实与单次任务答案**：
        - **岗位/公司特定信息（省略 `scope` 或 `"scope": "task"`）**：意向城市、期望薪资、最快到岗时间、招聘渠道、定制问答及额外证明附件（`type: "file"` 仅支持 `task`）。
        - **跨岗位客观事实（`"scope": "fact"`）**：已绑定到明确档案条目的通用属性，附带含原样 `value` 的材料片段 `source` 或确认原话 `confirmation`（二选一）。
     3. **批量写入并继续填表（`resume --stdin`）**：
        ```bash
        wangshen resume "<TASK>" --stdin <<'JSON'
        {"answers":[
          {"id":"<本次意向城市的字段ID>","value":"广东省/广州市"},
          {"id":"<学习形式的字段ID>","value":"全国普通高等院校全日制","scope":"fact","confirmation":"我的本科学习形式是全国普通高等院校全日制。"},
          {"id":"<多附件字段ID>","value":["/absolute/path/transcript.pdf","/absolute/path/certificate.pdf"]}
        ]}
        JSON
        ```
     4. **平台级映射与偏好学习（单条 `resolve`）**：`resume --stdin` 仅支持 `task` 与 `fact`。若需学习字段别名映射（`scope: "mapping"`）或本人确认的通用问答偏好（`scope: "preference"`, `confirmed: true`），执行 `wangshen resolve "<TASK>" "<FIELD_ID>" --stdin` 后再 `wangshen resume "<TASK>"`。在北森（`*.zhiye.com`）与 Moka（`app.mokahr.com`）上确认的 `mapping` 和 `preference` **默认跨同平台所有企业租户自动共享**（仅限单企业特殊覆盖时传 `"shared": false`）。
   - **缺失多行记录补全（`recordDifferences`）**：检查家庭、校园经历及 Moka 各多行区块的 `recordDifferences`。当候选状态为 `missing` 且 `canAdd` 为真时，通过 `resume --stdin` 发送 `{"addRows":[{"section":"家庭情况","recordId":"<记录ID>"}]}` 自动补行；本岗可省略的冗余项用相同结构的 `skipRows` 跳过。
   - **更正已填字段（`edits`）**：运行 `wangshen fields "<TASK>" [--section "<区块>"]` 获取 `revision` 与字段当前值，通过 `resume --stdin` 发送 `{"revision":"<版本>","edits":[{"id":"<字段ID>","expectedOldValue":"<旧值>","newValue":"<新值>"}]}` 并核对 `editResults`。
   - **`login_required`（需要登录或验证码）**：提示用户在保留窗口中完成登录或验证后运行 `wangshen resume "<TASK>"`。
   - **`needs_review` / `ready_for_review`（复核与终审提交）**：
     - 先核对 `reason`、`review`（进入预览页后可运行 `wangshen review "<TASK>" --live`），确认关键经历、毕业时间与学历未被官网篡改。
     - 未获代投授权时交由用户在窗口亲自核对提交；若工作区 `AGENTS.local.md` 或用户已明确授权代投，运行：
       ```bash
       wangshen submit "<TASK>" --close
       ```
       （如需提交后保留窗口排查，省略 `--close`，核验完 `status` 后再执行 `wangshen close "<TASK>"`；若非必填误报阻塞且已人工核实页面完整，可加 `--force`）。
3. **收尾对账与事实回存**：
   - 检查返回或 `wangshen status "<TASK>"` 中的 `application`（如 `beisen_api` / `site_receipt`）；若页面已显示成功但未捕获回执，先用 `wangshen applications recheck "<TASK>"` 对账官网投递历史，确认无误后再视情况使用 `confirm`。
   - 运行 `wangshen facts suggest "<TASK>"` 检查本轮可沉淀的 `ready` 项，经授权后通过 `wangshen facts accept "<TASK>" --stdin`（`{"ids":["<建议ID>"]}`）回存入库。
