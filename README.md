<div align="center">

# 纯净翻译

![Stars](https://img.shields.io/github/stars/Liu-Bot24/pure-translate?style=flat&label=Stars&cache=1.1.8) ![Forks](https://img.shields.io/github/forks/Liu-Bot24/pure-translate?style=flat&label=Forks&cache=1.1.8) ![Views 14d](https://github-stats.liu-qi.cn/api/badge/Liu-Bot24/pure-translate/views14d.svg?v=4) ![Clones 14d](https://github-stats.liu-qi.cn/api/badge/Liu-Bot24/pure-translate/clones14d.svg?v=4) ![Downloads](https://img.shields.io/github/downloads/Liu-Bot24/pure-translate/total?style=flat&label=Downloads&cache=1.1.8) ![Release](https://img.shields.io/github/v/release/Liu-Bot24/pure-translate?style=flat&label=Release&cache=1.1.8)

![纯净翻译](assets/promotional/pure-translate-1200x510-zh.png)

**[从 Chrome 应用商店安装](https://chromewebstore.google.com/detail/nldmjhlkjldmfbmimnmkgiaeefkcndjh)**

Languages: [简体中文](README.md) · [English](README-en.md)

</div>

## 产品介绍

**把网页翻译，做回一件纯粹的小事。**

Chrome 和 Edge 上简洁版的“沉浸式翻译”。不臃肿，只把心思花在你正在读的网页上。

不做视频和 PDF 翻译，也没有账号系统。装好就能免费用，想译得更讲究，就配上自己的模型。

## 界面预览

<p align="center">
  <img src="docs/images/bilingual-zh.png" alt="双语对照" width="67.8%">
  <img src="docs/images/popup-zh.png" alt="工具栏弹窗" width="29.5%">
</p>

<p align="center">
  <img src="docs/images/styles-zh.png" alt="译文样式" width="98%">
</p>

## 功能

### 随处翻译

- **整页翻译**：按 `Alt+A` 或在右键菜单里一键翻译，再按一次恢复原文。
- **失败重试**。点「重试」继续使用当前翻译服务。在失败段落旁点「换模型」，只用选中的模型补译这一段。扩展弹窗里的「换模型」会分别重试进度条中显示的失败段落。换模型重试不附带页面标题、摘要或前文，也不会改变默认模型。
- **双语对照**：原文译文对照，或只看译文，按 `Alt+W` 随时切换。
- **选中翻译**：选中文字按 `Alt+S`，翻译所在段落。仅显示译文时先在浮窗查看，取消选区后再原位显示。
- **输入框翻译**。在扩展弹窗的「输入框翻译」里选好目标语言，写完后按 `` Alt+` ``（Mac 用 `` Option+` ``），也可以自定义快捷键。在富文本编辑器中，把光标放在想翻译的段落里。若译文返回前你已改写这段文字或切换输入框，旧译文不会覆盖新内容。
- **悬停翻译**：按住按键，指到哪段就翻译哪段。
- **图片翻译**。右键图片选择“翻译图片”，在旁边显示译文。初始使用哔哩哔哩 Index-Translate-9B，可在“常用设置 → 图片翻译”中换模型或关闭。
- **划词浮窗和悬浮球**可单独开启。即使选择了“选中后直接翻译”，输入框和编辑区也需点击“译”才会发送所选文字。

### 阅读不打扰

- **菜单翻译**在原按钮位置显示。双语时会把两种文字排在一起，空间太窄时可悬停或用键盘聚焦查看。要翻译正文以外的菜单，在「常用设置」里将「翻译范围」设为「整个页面」。
- **保留排版**。仅显示译文时，链接、加粗、斜体、行内代码和小图标尽量留在原位。如果模型漏掉普通正文的加粗或斜体标记，译文会紧跟在原段下方。遇到空间不足或链接无法安全对应的情况，仍可在扩展弹窗中点「单独查看」阅读和定位。
- **边读边译**。长页面会先翻译视口附近的文字。展开折叠内容、滚动浏览信息流或关闭弹窗时，扩展会重新检查刚显示的正文和标题。
- **避开视频**：自动识别播放器，全屏时不出现任何浮层。
- **译文样式**：11 种样式，颜色、大小和 CSS 都能调整。
- **深浅主题**：跟随系统，也可以手动选择。

### 自由选择模型

- **开箱即用**。新安装默认使用哔哩哔哩 Index-Translate-2B，直接翻译文字，无需密钥或中转。点击扩展弹窗里的“翻译服务”，可选 9B、35B-A3B、Google 或微软。升级保留原来的选择。
- **免费翻译模型池**。Google 和微软仍可相互备用。内置哔哩哔哩的模型开关和“设为默认”在“提供商与模型”里，图片模型独立选择。详见[隐私政策](PRIVACY.md#简体中文)。
- **多种接口**：支持 OpenAI 兼容、Anthropic 兼容、DeepL 和 DeepLX。
- **模型池**：多个模型故障切换或轮流分担。
- **多个 API Key**：可以轮流使用，失效时自动换用其他 Key。
- **按功能选择**：网页、划词浮窗、输入框、图片和页面读取可以各用各的模型。

### 译得更准

- **翻译风格**：内置技术、学术、新闻、财经、法律、医学、文学等 11 种风格，也可以自己创建。
- **智能上下文**让大模型参考允许翻译的正文节选、前文或选区所在段落。关闭后不附带这些内容。

### 按网站定制

- **自动翻译**：按网站或页面语言自动开始翻译。
- **网站规则**：为不同网站设置模型、语言、风格、样式和翻译范围。

### 用量一目了然

- **译文缓存**：相同内容直接显示，不重复花费额度。
- **用量统计**：按日期、用途和模型查看调用次数、Token 和估算费用。

### 中英文界面

- **自动跟随**：首次使用时按浏览器语言显示中文或英文。
- **随时切换**：在“更多设置”里切换，立即生效。

## 友情链接

- [LINUX DO](https://linux.do/) — 新的理想型社区
