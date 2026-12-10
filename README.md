# ManifestParity

用两次本机构建的清单和实际交付字节核对馆藏前端。每个入口有独立的引用闭包和审阅指纹。已有决定只适用于当时查到的那份证据。准入重新读取实物，整批通过后把入口和字节共同封存在 SQLite，历史地址继续读取该次发行。

## Windows 本机运行

需 Node.js 24 及以上和 npm。浏览器测试用本机 Chrome，也可通过 CHROME_PATH 指向兼容的 Edge 浏览器。依赖锁无第三方运行时包。

```powershell
npm.cmd ci --offline --no-audit --no-fund
npm.cmd run build
npm.cmd test
npm.cmd run test:browser
npm.cmd start
```

访问 http://127.0.0.1:4026/。默认状态和构建输出位于此仓的 .local/。可用 PARITY_HOME 指定本地状态目录，用 PORT 改本机端口。脚本打印独立的参照与候选构建目录所在的案卷路径。构建可指定输出父目录、候选配方与图例材料，例如 `npm.cmd run build -- .local legend-order legend-layers`（参数依次为输出父目录、候选场景、材料 profile）。

## 图例分层与覆盖顺序

图例不由单一文件决定，而由一份底稿和若干展区覆盖层按清单引用顺序共同合并：栈中靠后的层对同一键覆盖靠前的层。资产 `refs` 的声明顺序本身是证据，规范化时保留原序（不做排序去重），因此只交换两份图例附件的引用顺序、重开原对照即可看到顺序变化。

材料 profile 在新建案卷时选择：`museum`（单份底稿图例，默认，产物与历史基线字节一致）与 `legend-layers`（`samples/museum-legend.json`，底稿 `legend-base` ＋展区覆盖层 `legend-zones`）。图例类候选场景有三个：

- `legend-recut`：层文件齐全，把底稿键重切到 `-a`/`-b` 两个切片，最终合并键值与参照相同 → 判 `equivalent`，逐槽位物理差异标记为「等价已核对」，不阻断准入，无需批准即可发行。
- `legend-order`：只调换图层引用顺序；同键覆盖导致合并结果改变（如 `map` 由「港区图志」变为「图集」）→ 判 `changed`，生成一个 `subject:"legend"` 的聚合复核项，被吸收的逐槽位差异标记 `legendSubsumed`，仍走既有 decide/preview/publish 闸门。
- `legend-missing`：清单声明了 `legend-zones` 但实际层字节未送达 → 采集产生 `file-missing` fault，图例结论 `incomplete`；卡片为 broken，不能批准，预览 holds 非空且 `files` 为空，发行被 `release-held` 阻断。

对照页的「图例覆盖核对」面板展示两侧有序图层、每层键值、同键敏感键与生效键值差异。发行封存时把图例结论写入回执 body；`/api/issues/{number}/legend?entry={id}` 从封存字节按描述顺序重新合并，并与获准的候选生效键值做 canonical 交叉核对，不一致抛 `legend-mismatch`。发行页自身的 `assets/reader.js`（分层模式）按同一规则拉取并合并各层，因此真实打开的发布页图例与获准生效内容一致。

## 样本流程

1. 打开默认「馆藏冬季修订」。在「港湾图集」选择 atlas-cards 展开两侧字节证据。批准修订差异时填复核人与说明。
   「重现核对」可按原配方在独立临时目录重新构建，查找清单事实及实物差异。
2. 在「发行批次」勾选「港湾图集」和「编目案头」，填写操作人，点击「核对准入」及「确认发行」。回执中可打开真实的封存页面和校验封存摘要。发行档案也列出 /current/atlas 等固定地址。固定地址在复验所需实物后跳转到对应快照。
3. 新建「原样重建」对「缺少图集资料」或「案头资料错装」的案卷。选择受影响入口及另一入口，核对整批阻断原因。受影响范围可从闭包与实际摘要追查。
4. 从任意有效发行下载交付包，在发行档案的「核对离线交付包」选中文件。校验回执、对象摘要及入口和文件的双向归属，无需原构建目录。

入口 API 位于 /api/home、/api/cases、/api/cases/{id} 及其 graph、slot、bytes、decide、preview、publish 请求。/api/issues/{number} 提供回执，后缀 /integrity、/legend 和 /packet 分别提供封存复验、封存图例重并核对和交付包。公开的本机发行地址有 /current/{entry} 和 /issues/{number}/{path}。构建配方与文件均为仓内合成馆藏材料。

浏览器测试默认临时运行并清理本仓的 Chrome 配置目录。可保存机器可读的 CDP 实测与 Navigation/Resource Timing 数据。

```powershell
npm.cmd run test:browser -- --evidence .local/chromium-evidence.json
```

工作台通过回环提供单机流程。复核人与操作人是本地记录标签。交付包摘要校验自洽性，发行身份由交付双方确认。
