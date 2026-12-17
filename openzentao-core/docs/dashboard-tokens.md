# 项目看板视觉 Token 方案

Gemini 网页版（界面标示 Neon）设计，Codex 按现有页面校核。本项目使用的设计约定，实际数值统一维护在 [看板样式](../dashboard/style.css)。以项目 Markdown 为唯一业务来源，不增加必填项。

## 阅读顺序与组件映射

浅灰底、白色内容面、钴蓝交互。首屏先确认项目与来源，再看本轮和下一步，最后定位风险与对应行。1450 × 850 下以首章约在 y=340 为排版目标，长内容可撑高。两章的小项目按内容自然收拢。

| 位置 | 采用的变量（省略 --）与行为 |
| --- | --- |
| .board-header | topbar-height 为最小高度，标题 text-xl / lh-tight / fw-semibold，阶段和日期 text-xs / ink-secondary。显露打开项目和原件，次要操作收拢。 |
| .sidebar / .toc-item-link | nav-bg、nav-border。13px 章节名与等宽编号。悬停 nav-item-hover，当前项白底、600 字重、3px nav-item-active-bar 并标 aria-current。 |
| 来源 | 自动重读显示实心点及上次成功读取时间，区分文档更新时间。本地文件用空心点和“本地快照 · 刷新返回默认项目”。重读失败沿用现有陈旧提示，保留最后有效数据。 |
| .brief-layout / #iteration | 白底、radius-lg、shadow-xs。环用 ring-track 和 ring-start → ring-end，中心 text-kpi、等宽数字，旁边写“本轮 4/6”与名称。用 CSS 替换 SVG 固定色。无迭代或分母为零时隐藏整个环，简报填满。 |
| #board-summary | 保留最近完成、正在推进、下一步三行，标签 text-sm，正文 text-base / lh-normal。仅从明确填写的阻塞、待决策项生成 danger、warn 提示，带文字，禁止把一般缺失等同阻塞。 |
| .filter-bar | 搜索与多选分两行。吸顶使用 bg-sticky、8px 模糊及 shadow-xs，不支持模糊则用不透明画布色。sticky-bar-height 仅作初值，锚点用实际吸顶总高度加 16px，含窄屏顶部目录。 |
| .filter-chip | 28px 起。默认透明底，选中 accent-soft 底和 accent 字，显示勾号和 aria-pressed。多选保留已选项的可见性。 |
| .data-table | 白底，表头 text-sm / 600，正文 text-base / 400，单行 lh-snug、多行 lh-normal。40px 为行高下限。日期、短编号不折行，长中文与长标识可折行，多列表仅表内横滚。 |
| .status-badge | 每行仅 8px 圆点配原状态文字。圆点取 st-键，文字取 ink-primary，摘要可配同键的 -text、-bg、-border。替换现有固定颜色覆盖规则。不认识的状态保留名称并用 other。 |

键名顺序为 verified 已验证、done 已实现、partial 部分实现、verify 待验证、decide 待决策、mock 仅模拟、closed 未开放、missing 缺失、forbid 明确禁止、other 其他。颜色仅辅助辨认，筛选和进度继续使用已有业务规则。

主按钮依次用 accent、accent-hover、accent-pressed，前景 ink-on-accent。普通控件用 bg-hover、bg-pressed。必要边界用 border-strong，细线仅装饰。键盘焦点用 2px focus-ring 外描边并留 focus-offset，禁用用 disabled-bg、ink-disabled 和 disabled-border，避免整组降透明度。动效分别用于悬停、面板和环。减弱动效时取消平滑滚动和入场动画。

## 校核与验收

按 sRGB 相对亮度计算。普通文字在白、画布、浅灰、悬停及导航底的最低对比度为 5.01∶1，选中筛选文字 5.12∶1，主按钮白字最低 5.65∶1。10 类状态文字在白底、悬停、按下行最低 5.71∶1，圆点最低 3.02∶1。焦点和必要边界在白、画布、浅灰底最低 3.72∶1。进度渐变端点对轨道最低 4.09∶1。校核后调深了必要边界和 done、verify、mock 圆点。未对禁用色、装饰线或实际叠色作整页无障碍认证。

宽度超过 1024px 时使用 254px 侧栏，941–1024px 使用 212px 侧栏。实测 821px 下完整侧栏令简报折行过多，因此 641–940px 使用 52px 编号栏，640px 及以下使用顶部目录。

回归时在 1450、1024、820、640 宽度复查导航、长中文、键盘焦点和跳转遮挡。分别试大项目、两章示例、无迭代与未知状态。确认 30 秒内能说清本轮范围、阻塞、待决策和下一步，且能区分自动重读与本地快照。
