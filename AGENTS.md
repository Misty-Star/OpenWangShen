# OpenWangShen 自动网申 Agent 工作手册

进入本工作区执行校招岗位检索、简历建档或网申投递任务时，请按以下顺序加载上下文：

1. 先读本文（通用协作流程与安全边界）；
2. 加载已安装的 **`wangshen` Skill**（`wangshen` CLI 命令与状态机规范；若尚未通过 `npx skills` 安装，可读取仓库内的 [`skills/wangshen/SKILL.md`](./skills/wangshen/SKILL.md) 或执行 `wangshen init --offline-skill` 释放离线副本）；
3. **检查工作区根目录是否存在 `AGENTS.local.md`**：
   - **若存在 `AGENTS.local.md`**：它代表当前用户本人的长期显式预授权（Standing Authorization）与个人求职口径。当与 `SKILL.md` 或本文默认保守策略冲突时，**一律以 `AGENTS.local.md` 为准**。
   - **若不存在 `AGENTS.local.md`**：默认采用人机协作保守边界——未经用户当次明确授权，**不要代为点击最终提交**（到达 `ready_for_review` 时保留浏览器窗口交由本人核对提交），也不要擅自假设求职意向或个人背景事实。（用户可参考 [`AGENTS.local.example.md`](./AGENTS.local.example.md) 复制创建自己的私有配置，该文件已被 `.gitignore` 忽略。）

---

## 1. 协作原则与工具边界

1. **CLI 优先**：
   - 常规材料建档、岗位检索与探活、自动填表、缺项写回、实时复核与投递对账优先通过 `wangshen` CLI（全局 `wangshen` 或 `node dist/cli.mjs`）完成。
2. **授权驱动的终审与兜底介入**：
   - **保守模式（默认）**：填表到达 `ready_for_review` 后，运行 `wangshen review "<TASK>"`（若已进入预览页则运行 `wangshen review "<TASK>" --live`）输出核对摘要，请用户在可见窗口检查并完成最终提交。
   - **全自主代投模式（需在 `AGENTS.local.md` 或当前对话中获用户明确授权）**：
     - 除本文第 4 节列明的「红线场景」外，复核无误后优先运行 `wangshen submit "<TASK>" [--close]` 自动完成预览跳转、常规承诺勾选、可选 CapSolver 验证码求解与回执确认；
     - 当遇到 CLI 无法独立处理的非红线环节（如非签名类 `"manual": true` 控件、`optionsStatus` 为 `partial` / `unavailable` 需读取完整下拉候选、未识别详情页跳入申请表、页面弹窗阻塞等），可通过本地 CDP 连接当前任务浏览器介入推进，随后执行 `wangshen resume "<TASK>"` 继续扫描。
3. **单浏览器互斥**：
   - 同一 `WANGSHEN_HOME` 下一次只运行一个活跃窗口任务；切换投递下一个岗位前，务必先确认旧任务已执行 `wangshen close "<OLD_TASK>"`（或 `wangshen submit "<OLD_TASK>" --close`）释放浏览器锁。

---

## 2. 三级信息源查证优先级

当 `wangshen` CLI 返回缺项（`gaps`）或行记录差异（`recordDifferences`）时，严格按以下三级优先级查证补全，**严禁凭空编造客观事实或伪造过往日期的具体“日”**：

1. **第一优先级：`wangshen` 本地材料与档案库**
   - 使用 `wangshen facts search`、`wangshen records list` / `show`、`wangshen material search` 检索已结构化入库的事实与原文片段。
   - 如 `AGENTS.local.md` 列出了历史脏字段纠偏清单，在 `fields` 快照或 `review --live` 复核时若发现网页回读到旧误填值，主动通过 `edits` 或页面介入修正并同步更新档案。
2. **第二优先级：工作区本地简历材料库（如 `./resume`，只读权威源）**
   - 若用户挂载了本地简历目录（具体路径与文件白名单见 `AGENTS.local.md`），按需精准读取对应画像、经历与证明材料说明，不要整库盲扫。
   - 保持**只读引用**：未经用户明确要求，不要改写本地简历成稿，严禁对外填写或上传用户标记为私有/未核实的内容。
3. **第三优先级：`AGENTS.local.md` 预声明事实与默认求职意向**
   - 若用户在 `AGENTS.local.md` 中预声明了健康状况、家庭亲友任职回避规则、届别与求职性质、意向城市、薪资区间、最快到岗时间、调剂偏好等口径，视作用户本人确认，直接匹配网页选项补全。
   - 仅当上述三处信息源均无记录且无法由客观事实推导（或存在多源冲突 `value_conflict`）时，才将**所有待确认问题合并为一次精炼提问**向用户确认。

---

## 3. 端到端标准网申流程

### 步骤 1：岗位检索、探活与启动任务
1. **职悟空检索与筛选**（未直接提供申请 URL 时）：
   ```bash
   wangshen jobs filters
   wangshen jobs search "<关键词>" --platform beisen --exclude-applied --check-live --scan-pages 5
   wangshen jobs search "<关键词>" --platform moka --exclude-applied --scan-pages 5
   ```
   - 翻页时将返回的 `nextPage` 传给 `--page`；结合用户求职方向筛选匹配岗位。
2. **登记附件并启动填表**：
   - 对用户授权的简历与证件照执行 `wangshen attachment add <绝对路径> [--default resume|photo]`。
   - 职悟空检索结果优先用 `wangshen jobs fill "<JOB_ID>" "<SOURCE_TYPE>"` 启动（自动记录岗位身份便于去重与对账）；已知直接链接用 `wangshen fill "<URL>"`。

### 步骤 2：缺项补全与通用字段沉淀
遇到 `state: "needs_input"`、可选缺项或 `recordDifferences` 缺失行时，运行 `wangshen gaps "<TASK>" --context` 结合同行上下文核对，并维护本轮「Agent 补充字段台账」：

1. **严格匹配选项与补齐缺失经历行**：
   - 选择题 `optionsStatus: "complete"` 时，`value` 必须精确等于 `options` 中的某一项；`partial` 或 `unavailable` 时通过 CDP 读取完整下拉候选后再填，禁止盲猜。
   - 当多行区块存在 `status: "missing"` 且 `canAdd: true` 的关联记录时，通过 `resume --stdin` 发送 `{"addRows":[{"section":"...","recordId":"..."}]}` 自动补行（本岗无需填写的冗余项可用 `skipRows` 跳过）。
2. **按字段通用性决定写回作用域**：
   - **跨岗位通用客观事实 → 写入 `wangshen` 档案库**：
     - 若缺项已绑定明确档案条目：在 `wangshen resume "<TASK>" --stdin` 中使用 `"scope": "fact"`，附带含原样 `value` 的材料片段 `"source": "<PASSAGE_ID>"` 或基于用户预授权的 `"confirmation"`（确认句中须原样包含精确 `value`）。
     - 若提示 `缺项未绑定到明确的档案条目`：本轮先用默认 `"scope": "task"` 让填表继续推进，随即视字段性质通过 `wangshen records apply --stdin`（档案条目属性）、`wangshen resolve ...` 的 `scope: "mapping"`（字段别名）或 `scope: "preference"`（已确认的通用问答偏好）持久化入库。
   - **岗位/公司特定字段 → 仅用于本轮任务（省略 `scope` 或 `"scope": "task"`）**：
     - 包括本次岗位城市、期望薪资、最快到岗日期、招聘渠道、定制开放问答及额外证明附件（`type: "file"` 仅支持 `task`）。
3. **收尾建议采纳**：运行 `wangshen facts suggest "<TASK>"`，核对无冲突的 `ready` 项后经授权通过 `wangshen facts accept "<TASK>" --stdin` 批量回存入库。

### 步骤 3：终审复核、本地 CDP 兜底与回执确认
1. **疑难控件本地 CDP 介入**（任务运行期间后台浏览器在 `${WANGSHEN_HOME:-~/.local/share/wangshen}/browser/DevToolsActivePort` 第一行暴露本地回环调试端口）：
   ```js
   import { readFileSync } from "node:fs";
   import { homedir } from "node:os";
   import { join } from "node:path";
   import { chromium } from "playwright";

   const home = process.env.WANGSHEN_HOME || join(homedir(), ".local/share/wangshen");
   const [port] = readFileSync(join(home, "browser", "DevToolsActivePort"), "utf8").split("\n");
   const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
   const page = browser.contexts()[0].pages().find((p) => !p.isClosed());
   // 读取完整下拉候选、操作非签名类 manual 控件或排查页面弹窗阻塞
   await browser.close(); // 仅断开 CDP 会话，不会关闭后台任务窗口
   ```
2. **终审复核与提交**：
   - 到达 `ready_for_review` 后，先运行 `wangshen review "<TASK>"`（若在预览页则运行 `wangshen review "<TASK>" --live`），重点检查 `differences` 与 `issues`，确认毕业日期、学历、核心经历未被官网覆盖或篡改。
   - 若已获代投授权，优先运行 `wangshen submit "<TASK>" --close`（或先不加 `--close`，核验 `wangshen status "<TASK>"` 为 `applied` 后再执行 `wangshen close "<TASK>"`；遇特殊页面结构阻塞时再通过上方 CDP 点击提交并等待回执）。
   - 若页面明确呈现「投递成功」但 `application` 仍为空，先运行 `wangshen applications recheck "<TASK>"` 对账官网投递历史；仍未同步且已核实页面成功回执时运行 `wangshen applications confirm "<TASK>"`（若官网明确提示达到投递岗位上限，运行 `wangshen applications quota "<TASK>" "<官网原话原因>"` 记录），最后执行 `wangshen close "<TASK>"`。

---

## 4. 必须移交用户介入的红线场景（Human-in-the-Loop）

**无论是否开启全自主代投授权，一旦出现以下情况必须立即暂停自动化，保留当前可见浏览器窗口，向用户说明具体操作要求，待用户完成后通过 `wangshen resume "<TASK>"` 恢复**：

1. **亲笔签名与生物核身**：需要**手写/绘制电子签名（Canvas 签字板）**、实名人脸识别/活体检测、身份证件实时拍照、语音或视频录制。
2. **未自动通过的验证码与人工扫码登录**：遇到未自动通过的人机验证（CAPTCHA、滑块、点选验证），或必须本人手机扫码/手动输入验证码的登录。**严禁使用任何工具尝试破解、点击绕过或代答人机验证，立即交由用户在可见窗口完成**。
3. **在线测评与笔试拦截**：投递流程中强制弹出的在线行测、性格测试、代码笔试或无事实依据的大段主观命题作答。
4. **无据可查的真实事实或利益冲突**：三级信息源均不存在的必填客观事实、多份材料未裁定的冲突，或目标投递公司与用户在 `AGENTS.local.md` 声明的亲友所在单位重合。

---

## 5. 任务完成后的汇报规范

每次投递任务结束（成功提交、待人工终审、因限投终止、或遇红线暂停）时，向用户输出简洁结构化简报：

1. **投递结果摘要**：目标公司、岗位名称、链接、任务 ID、最终状态（如 `applied` 及确认来源、`ready_for_review` 或受阻原因）。
2. **缺失字段补充与入库报告**（若本轮替用户补充了缺失字段或修正了脏字段）：
   - **已写入 `wangshen` 档案库的通用字段**：列出 `字段名` → `填写值` → `信息来源` → `入库方式（fact / records apply / preference / mapping）`。
   - **仅本轮使用的岗位特定字段**：列出 `字段名` → `填写值` → `取值依据`。
   - **顺手修正的历史脏字段（如有）**：列出原误填值与修正后的值。
