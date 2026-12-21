# freeui 缺口组件

PRD U-2 要求 freeui 缺少的组件先补进 freeui，再在本系统使用。
这个目录里的组件是 freeui 目前没有、而 M0 页面必须用到的基础组件，先在这里按 freeui 的写法
（只用 shadcn 主题变量、`cn`、无第三方依赖）实现最小版本，之后逐个补进 freeui，再换成
`npx shadcn add @freeui/<name>` 安装的版本并删掉这里的文件。

| 组件 | 用在 | freeui 里最接近的 |
| --- | --- | --- |
| Button | 所有操作按钮 | shine-button / async-button（都有动效，缺普通按钮） |
| StatusBadge | 项目、事实状态（颜色加文字，U-4） | 无 |
| TextField / TextArea / Select / SelectField | 表单、项目切换、任务状态 | animated-input（浮动标签，缺多行和下拉） |
| Dialog | 新建项目、编辑事实、作废原因 | 无 |
| Card | 项目卡片、分区 | spotlight-card / tilt-card（都有动效） |
| EmptyState | 无数据时的空状态和下一步（U-8） | 无 |
