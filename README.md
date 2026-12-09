# dsh-composer-lists

**English** · Ordered/unordered list editing for the DeepSeek Harness (DSH) message composer: automatic numbering and renumbering across six marker styles, marker-aware caret moves, level promotion/demotion, a natural blank-line flow (exit a list, then keep pressing Shift+Enter to add blank lines one by one), and a one-click AI prompt-polish button that rewrites your draft into structured lists via the host's model — fully undoable. The caret stays on your line while lists renumber, and renumbering never fights undo.

**中文** · DSH 聊天输入框的列表编排插件。输入框工具行保留 ✨（AI 优化提示词，可在设置中隐藏）和 ⚙（设置）两个小图标，其余全部走快捷键。

## 界面 / Screenshots

**AI 优化提示词**：点 ✨，当前默认模型把草稿改写成「任务目标 + 有序步骤 + 约束」的结构化列表，可一键撤销。
**AI prompt polish**: tap ✨ and the host's default model rewrites the draft into structured lists — undoable in one click.

<img src="https://raw.githubusercontent.com/wangjianghu/dsh-composer-lists/main/screenshots/demo-ai-polish.gif" alt="AI prompt polish turns a one-line draft into structured lists" width="100%">

**自动续号与层级**：Shift+Enter 续号，Tab 把一项降一级，标记随层级切换。
**Auto numbering and levels**: Shift+Enter continues the list; Tab demotes an item and its marker follows the level.

<img src="https://raw.githubusercontent.com/wangjianghu/dsh-composer-lists/main/screenshots/demo-list-levels.gif" alt="Auto numbering and Tab demotion in the composer" width="100%">

| ⚙ 设置 / Settings | 快捷键页签 / Shortcuts tab |
|---|---|
| <img src="https://raw.githubusercontent.com/wangjianghu/dsh-composer-lists/main/screenshots/settings-popover.png" alt="Settings popover" width="260"> | <img src="https://raw.githubusercontent.com/wangjianghu/dsh-composer-lists/main/screenshots/shortcuts-tab.png" alt="Shortcuts tab" width="260"> |

## What it does (English summary)

| Gesture | Behaviour |
|---|---|
| **Shift+Enter** | New line inside a list with the next marker (`1.`→`2.`, `a.`→`b.`, `①`→`②`); on an empty item it exits the list, leaving one blank line with the caret on the line below; keep pressing to add one blank line per press |
| **Backspace** right after a marker | Level 2+ → promote one level; level 1 → delete the marker; empty item → remove the line |
| **Tab / Shift+Tab** | Demote / promote one level; the whole block restyles and renumbers, and the caret stays on its line |
| **⌘⇧8 / ⌘⇧7** | Toggle a bullet / ordered list on the current line or selection; press again to remove |
| **← / →** | Hop over the marker prefix in one step |
| **⌘/Ctrl+Z** | Auto-renumbering never fights undo: deleting a middle item renumbers at once and keeps the caret, and undo restores what you had |
| **Inside a fenced code block** | Code blocks (`` ``` `` or `~~~`) are left alone: auto-renumbering never rewrites a line inside a block, even one that looks like `10. item`, and while the caret or either end of the selection rests in a block, Shift+Enter, Backspace, Tab / Shift+Tab and ⌘⇧7 / ⌘⇧8 are handed back to the composer (auto-renumbering on or off); a block indented to the item above it belongs to that item, so its list keeps numbering below it |
| **A key another handler has already prevented** | Left alone: a keydown that arrives already `preventDefault`-ed is another handler's (the DSH host convention), so the plugin neither edits the draft nor calls `preventDefault` / `stopPropagation` again — for every key in this table |
| ✨ button | AI prompt polish: the host's default model rewrites the draft into structured lists (goal + ordered steps + constraints); undoable, 90 s hard timeout, Esc cancels |

It only ever drives its own DSH composer — never another editor on the page. The sections below are in Chinese.

## 行为（遵循 DSH 原生按键）

| 手势 | 行为 |
|---|---|
| Enter | 发送（原生，不改动） |
| ⌘/Ctrl+Enter | 加速发送（原生，不改动） |
| **Shift+Enter** | 列表行内换行并自动续号（沿用当前行样式：`1.`→`2.`、`a.`→`b.`、`①`→`②`），光标落在新行标记右侧；列表中段续号时，后面各行随之顺延的编号在同一次按键里完成，光标不会跳走。空列表项上按 = 退出列表并空出 1 行，光标落在空行的下一行；之后继续按每按多空一行（光标逐行下移）；仅当全稿只有这一个空列表项时清空整稿。光标被用户主动移回列表行行尾（点击/方向键）再按则恢复续号 |
| **Backspace** | 光标紧跟标记后：**二级及更深 → 升一级**（当前行去掉一级缩进、标记换上级样式并接续编号，光标定位到新标记右侧，如 `b. `→`2. `）；一级 → 整个标记一步删掉；空列表项 → 删整行并入上一行行尾 |
| **Tab / Shift+Tab** | 仅列表行：降 / 升一级层级，所在块自动按新层级重排样式与编号（`1.`→Tab→`a.`→Tab→`①`；无序符号同样随层级切换），**光标始终留在当前行**；多行选中批量 |
| **⌘⇧8 / ⌘⇧7** | 当前行或选中行：加无序 / 有序标记；再按取消；可反复循环；折叠光标保持在原字符位置（有序编号延续上下文并连后续行一起重排，并入同一次编辑，不触发二次重排挪动光标） |
| **← / →** | 标记前缀（缩进+编号/符号+空格）作为一步跨过：标记右侧按 ← 一次到行首，行首按 → 一次到标记右侧 |
| **⌘/Ctrl+Z 撤销** | 自动重排不跟撤销作对：删除列表中间某项后编号立即顺延、光标停在原行；按撤销回到的是你删之前的样子，重做则重新顺延 |

只在 DSH 输入框内生效：页面上其它可编辑区域（别的编辑器、行内输入框）里的按键不会被接管，也不会改动输入框草稿。

**围栏代码块内不做任何编排。** `` ``` `` 或 `~~~` 围栏代码块（任意缩进都算；闭合围栏须同字符且不短于开启围栏，其后只能跟空格、制表符和一个行尾回车；未闭合则一直到文末）里的每一行——连同两条围栏线本身——都不算列表内容：自动重排不改写代码块里的任何一行，哪怕它长得像 `10. xxx`；光标或选区任一端落在代码块内时，Shift+Enter、Backspace、Tab / Shift+Tab、⌘⇧7 / ⌘⇧8 一律不接管，交给输入框原生行为（自动重排开关开、关都一样）。选区终点恰好停在代码块某一行的行首也算落在代码块内——替换这个选区会吞掉上方的换行。代码块前后的列表照常重排。代码块是否属于上方的列表项，看它的缩进有没有到达该项「排好序之后」的内容位置——按插件实际写出的那一行算：标记被改写时，标记后的第一个空格或制表符换成一个空格、其余照旧；标记不变时就是原行的位置（制表符按 4 列停靠点计）：到达了就属于该项，它的下方仍按同一个列表续号，不会因为中间夹了代码块而从 1 重排；没到达（与列表同级或更浅）就像空行一样结束这个列表，其下的列表重新从 1 编号。紧挨着的几个代码块各算各的，只有列表项才拥有它上方 / 下方紧邻的那个代码块——选区停在普通文本行上时，不会隔着代码块去动另一头的列表。选区两端都在代码块外、只是跨过了整个代码块时，只改其中的列表行，代码块原样保留。方向键、Home、⌘⇧B 属于光标移动或富文本，不算列表编排，在代码块内保持原样。

**别的处理器已接管的键不插手。** 一个按键到达本插件时若已被别的处理器 `preventDefault`（DSH 宿主的约定：preventDefault = 这个键已被接管），本插件直接让路：不编辑草稿，也不再调用 `preventDefault` / `stopPropagation`，上表所有按键一视同仁。

## AI 优化提示词（✨ 按钮，可隐藏）

一个按钮三种状态：**✨ 闪烁星图标**（点击优化，当前草稿发送给 Host 侧的 `POST /composer-lists/optimize`，由当前默认模型改写为「任务目标 + 有序步骤 + 无序约束」的结构化列表并替换输入框内容）→ **优化中**（图标脉动、按钮禁用）→ **↩ 撤销图标**（点击一键恢复优化前原文；手动编辑过优化结果后撤销自动退场，不会吞掉你的修改）。草稿为空、发送锁定或含引用 chip 时按钮禁用/跳过。⚙ 设置里可关闭「显示提示词优化按钮」。

稳定性保障：优化请求 **90 秒硬超时**，超时自动取消并解锁输入框；优化进行中按 **Esc 可立即中止**（焦点已落到页面上时同样有效）；连点只发一个请求；切换会话或停用插件会立即中止进行中的优化并解锁输入框，飞行途中草稿若被外部改动，改写结果会被丢弃而不是覆盖。Host 侧检测到浏览器断连或模型卡流（120 秒无输出）时，取消的是 **provider 请求本身**，不会留下僵尸请求；模型输出被截断或异常结束时按失败处理，不会拿半截结果替换整稿。

已知取舍：一次手势若包含「后面各行顺延」的两处编辑，就是两步撤销（宿主按每次编辑记一步），撤销时会先回到一个中间状态；最终都能回到操作前。

## 层级样式（默认，⚙ 中可自定义）

| 层级 | 有序 | 无序 |
|---|---|---|
| 一级 | `1. 2. 3.` | `-` |
| 二级 | `a. b. c.` | `*` |
| 三级 | `① ② ③` | `+` |
| 四级 | `(1) (2) (3)` | `•` |
| 五级 | `α. β. γ.` | `○` |
| 六级 | `1. 2. 3.` | `▪` |

每层有序样式可选：阿拉伯 `1.`、字母 `a.`、希腊 `α.`、括号 `(1)`、圆圈 `①`；无序符号可选 `- * + • ○ ▪ –`；缩进宽度 2/4/8 空格；另有「有序编号自动重排」和「显示提示词优化按钮」开关。设置存浏览器 localStorage（键 `dsh.composerLists.settings`），即时生效。⚙ 弹层底部一行是 GitHub 链接（[github.com/wangjianghu/dsh-composer-lists](https://github.com/wangjianghu/dsh-composer-lists)）和「★ 觉得好用？点个 Star」：可以提问题，觉得好用也欢迎点个 Star。

手写 `a.` `α.` `(3)` `①` 同样被识别为有序列表并参与自动重排（重排归一为层级样式；续号沿用当前行样式）。手改编号（如把 `2.` 改成 `7.`）不会被打断；之后任何内容编辑、粘贴整行列表项或删除整行都会即时重排。

字母样式的有序列表每个列表最多认 26 项（a–z），这是解析器的既有限制：第 27 项起编号会写成 `aa.` `ab.` …，这些行插件不再当作列表项（与 v1.4.2 相同）。含代码块的草稿里，无论自动重排、Shift+Enter、Tab（含选区 Tab）、升一级还是切换列表类型，这些标记都会完整写出并原样保留；此后它们对插件是普通文本，其后的项另起一个列表。没有代码块的草稿走旧路径，第 27 项的标记会被截掉——与 v1.4.2 相同，未作改动。

## 实现说明

- 客户端所有编辑经会话槽位 props 的 `inputActions.insertText / setDraft`。
- 编辑前从编辑器 DOM 重建 detect 投影（文本 span 递归取文本、`contenteditable="false"` 的原子 chip 计 1 个 U+FFFC、空段落的占位 `<br>` 计空串）并与 `InputState.draft` 比对；含引用 chip / 命令 chip / 引用块时键盘编排自动停用。
- 光标与撤销：宿主的 `insertText` 总把光标放到插入文本末尾，且每次调用是独立的一步撤销。因此每个手势都按「先改光标右侧的行、最后落光标所在的那次编辑」的顺序应用，自动重排也折进同一组编辑；自动重排不响应撤销（Cmd/Ctrl+Z、编辑菜单「撤销」），重做时才重新收敛。
- 作用域：按键监听挂在 document 捕获阶段，只认领自己所在 composer（宿主 InputBar 卡片）内的可编辑区；同一输入框即使被重复注册也只有一个实例生效。事件到达时若已被别的处理器 `preventDefault`，立即返回——宿主把 preventDefault 当作「这个键已被接管」（`dsh-client-shortcuts` 据此跳过派发），本插件遵循同一约定，不编辑、不再 preventDefault。
- 围栏代码块：`fenceMap` 对整份草稿逐行配对围栏（CommonMark 4.5：`` ``` `` 或 `~~~` 三个及以上、任意缩进，反引号围栏的 info string 不能含反引号，闭合围栏须同字符、不短于开启围栏且其后只有空格、制表符和一个行尾回车——不换行空格之类的 Unicode 空白不算，未闭合到文末），给每个代码块一个编号——紧挨着的两个块编号不同，不会并成一块。围栏内的行（含围栏线）在 `listModel` 里一律不是列表项，重排、切换、缩进都不改写它们。每个代码块按自己首行围栏的列单独判定：不浅于上方「仍然打开的最浅列表项」内容列的属于该项（CommonMark 5.2），列表跨过它继续，前后各块逐一判定；与列表同级或更浅的代码块则像空行一样结束这个列表。围栏缩进按显示列算，制表符停靠在 4 的倍数列；拿来比较的内容列按哪一行算，见下一条。光标（或选区任一端）在围栏内时，Shift+Enter、Backspace、Tab、⌘⇧7/8 的纯决策直接返回「不接管」，键盘层因此零次编辑、不调用 preventDefault；选区终点紧跟在换行之后时，下一行也计入判定。
- 一次扫描定归属：代码块属于上面的列表项，当且仅当它的缩进不小于该项「排好序之后」的内容列；判归属用的是这一行按写入规则写出之后的内容列——标记会被改写时，就是写出的那一行的内容位置（标记后的第一个空格 / 制表符换成一个空格，其余照旧）；标记不变时，就是原行的内容列。所以同一份草稿里两种情况都可能是对的：`1.\tb` 的标记不变，制表符保留，内容列是 4，缩进 3 列的代码块不属于它，尾部自成 `1.` / `2.`；把开头的 `1.` 手改成 `9.`，重排时标记被改写成 `1. b`，制表符换成空格，内容列是 3，代码块属于它，尾部续成 `2.` / `3.`。走到每个列表项时，它的序号、它将被写成的标记、标记后的间距会变成什么，都已确定，所以 `listModel` 从上到下扫一遍就够了：走到列表项时定下它的序号和内容列，走到每个代码块的首行时定下它属不属于上面的列表项——所有依赖都自上而下，没有第二轮、没有轮数上限，耗时与草稿长度成正比（8000 行、2000 个首尾相接的代码块约 2–3ms）。`renumberLines` 再按这次扫描的结果写标记：两项及以上的列表规范化，单项原样保留；唯一的例外是「下方的代码块不再属于它、因此变成单项」的项，它保留规范化后的标记。因为判定与写出用的是同一行，对结果再排一次不会有任何改动，已收敛的草稿经任何手势后仍然收敛。验证规模（数字可复现）：套件内自带 1 万份随机草稿、45,927 个手势；另用一个不随插件发布的本地审查脚本 `sweep.cjs`（同一套比对，可换种子与规模）按种子 777 / 314159 / 271828 各跑 2 万 / 2 万 / 3 万份（每份最长 16 / 24 / 40 行），共 131,187 + 114,806 + 150,904 个手势；独立复核时换种子 987654 / 31337 再跑 2 万 / 8 千份（最长 16 / 40 行），共 132,190 + 40,417 个手势，结果相同。草稿都含标记后的制表符、多空格和随机打乱的各级样式；四次运行里参照实现不一致、排一次不稳定、手势后不收敛均为 0。没有代码块的草稿走原来的快路径，结果与之前逐字相同。Tab / 升一级改的是缩进，重排又改写标记，两者都移动内容位置：手势的范围取「移动前」与「移动后」两次扫描所得列表范围的并集，尾部并入或脱离列表都在这一次手势里排好。编号变宽也会反过来限制列表：并入后编号到两位数（`10.`）的那一项，它下面的代码块就不再属于它，列表在那里结束、下一个列表从 1 开始。
- Host 半（index.js）：`inject: ['llm']`，软注入 `webServer` 注册优化路由，模型取 `agentDefaultModel.currentSelection()`（缺省回退第一个 provider），`ctx.llm.stream` 流式拼接文本并传入取消信号；输入限 64KB，请求体限 256KB，跨域 Origin 按完整 host 精确比对拒绝。这些调用不声明任何工具；`toolChoice: 'none'` 仅作为向前兼容的提示传入（当前 DSH 的适配器未声明该选项，实际生效的是「不声明工具 + 模型仍调用工具时带禁工具提示重试一次」）。
- 触发菜单（`/`、`@` 补全）打开时，可被接管的键（Enter/Backspace/Tab/方向键/Home 及 ⌘⇧组合）不拦截；IME 组词期间不处理按键；普通字符键不做任何 DOM 遍历。
- 测试：`node test-pure.cjs`（纯函数回归 + 三套确定性混沌：计划边界、重排幂等、字符守恒、编辑集合收敛、围栏代码逐行保持、「已收敛的草稿经任一手势后仍一次收敛」——哪些行是代码由测试里另写的一个参照分类器判定，重排结果再与一个独立写的参照实现逐份比对——600 份混合草稿，外加 1 万份含制表符、各级样式随机打乱的草稿，每份还从已收敛状态出发做一轮手势，都不拿插件自己的实现当标准；种子固定，另有两个只在本地审查时使用、不随插件发布的脚本：`compare.cjs`（新旧实现逐函数、逐按键对比，没有代码块的草稿须零差异）与 `sweep.cjs`（同一套随机对比，可换种子与规模））；`node test-runtime.cjs`（真实 Runtime 组件的按键序列：草稿 / 光标 / 每键编辑次数、撤销与重做、作用域、围栏代码块、已被接管的按键、优化流程的中止与解锁）；`node test-host.cjs`（Host 路由：信任栏、重试、取消信号、截断输出）。
- 性能：`node bench-pure.cjs`。纯层实测（同机对照，含围栏判定）重排 0.018ms@50 行 / 0.16ms@500 行 / 0.63ms@2000 行，Tab 整个手势 0.03ms@50 行；普通打字键不再遍历 DOM。

## 安装

**A. 从插件市场安装**：在 DSH「插件 → 发现」里添加收录本插件的索引源，搜索 composer lists 后安装。

**B. 从 npm 安装（推荐）**：

```bash
dsh plugin --profile desktop add dsh-composer-lists
```

**C. 从 GitHub 安装**：

```bash
dsh plugin --profile desktop add "git+https://github.com/wangjianghu/dsh-composer-lists.git"
```

把 `desktop` 换成你实际使用的 profile 名。在 DSH 工作区内，也可以让 Agent 用 `plugin_manager install_bundle` 安装本仓库目录。

从 1.3.x 或 1.4.0 升级需要完全退出并重启 DSH（Host 半的改动只在重启后生效）；1.4.1 → 1.4.2 只改了设置弹层（客户端半），升级后在插件页把本插件停用再启用一次即可同步到页面；1.4.2 → 1.4.3 同样只改了客户端，刷新页面（或在插件页把本插件停用再启用一次）即可，不需要重启 DSH。

**English** · From 1.3.x or 1.4.0, quit and restart DSH completely (Host-side changes only load after a restart). 1.4.1 → 1.4.2 and 1.4.2 → 1.4.3 are client-only: refresh the page, or disable and re-enable the plugin once on the plugin page — no DSH restart needed.

本地开发：克隆后改代码，用 `set_plugin` 停用→启用一次即同步到页面（Host 半改动需重启 DSH）；`node --check client.js index.js && node test-pure.cjs && node test-runtime.cjs && node test-host.cjs` 全绿再提交。
