# Privacy Policy / 隐私政策

Pure Translate (纯净翻译) browser extension · Effective 2026-12-23

[English](#english) · [简体中文](#简体中文)

## English

Pure Translate has one purpose: translating web text at your request. The developer runs no server for it and receives none of the data described here. There are no ads, analytics or tracking.

### What the extension handles and why

- **Website content.** The extension sends the text you ask to translate. Translating a paragraph sends that paragraph. The tab title is sent separately only if title translation is enabled. With smart context enabled (the default for AI models), the model may also receive an excerpt of eligible text (4,000 characters by default), preceding paragraphs, or the paragraph around a selection. Turning it off excludes this additional context.
- **Personal communications.** Email and chat text in the translation area can be sent. Page translation skips editable text. In a field or editor, the selection popup sends only the selected words after you request translation. The input shortcut sends the whole plain field or the paragraph at the cursor in a rich editor. Password fields, masked inputs and fields marked for one-time codes or payment cards are skipped. Ordinary text can still contain private information. Exclude sensitive areas before translating.
- **Authentication information.** API keys and custom request headers you enter, used only to call the service they belong to.
- **Web history.** The current page address, used on your device to apply site rules, label cached page context and show the current page's request count. The extension does not send page addresses to translation services.

### When data is sent and who receives it

Text is sent at your request or when your settings trigger a translation, including site or language rules, immediate selection translation or the hover shortcut. These automatic features are off by default. Language detection runs on your device. Requests go directly from your browser to:

- Google ([privacy policy](https://policies.google.com/privacy)) and Microsoft ([privacy statement](https://privacy.microsoft.com/privacystatement)), the built-in services. If one fails, the other may be used.
- Any service you configure and select: an OpenAI-compatible or Anthropic-compatible API, DeepL, DeepLX, or the models in a pool you create. Testing a service or fetching its model list also sends a request to that service.

These services also receive ordinary connection information such as your IP address, and handle data under their own terms. Built-in endpoints use HTTPS. An endpoint you enter uses the protocol you enter, so use HTTPS unless it is on your own device or trusted network. There are no other recipients.

### What is stored on your device

- Settings, and the request count for the current page during the browser session.
- API keys and custom headers, in extension storage that websites cannot access. They are not separately encrypted, so anyone with access to your browser profile may be able to read them.
- A cache of up to 50,000 translations and 2,000 page context notes, until it is trimmed or you clear it.
- Usage counts for up to 400 days. They contain no translated text or page addresses.
- A backup file only when you export one. API keys are left out unless you choose to include them.

You can clear the cache and delete services in Settings. Uninstalling the extension removes its stored data. Exported files remain where you saved them.

### Limited Use

Pure Translate's use of information it receives complies with the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), including the Limited Use requirements. Data is used only to provide or improve translation in this extension. It is not sold, not used or transferred for advertising, creditworthiness or lending, not transferred except as needed to provide translation as described above, and not read by the developer or any other person on the developer's behalf.

### Changes and contact

Changes will be published on this page with a new effective date. Material changes in data handling will be disclosed before they apply. Questions: https://github.com/Liu-Bot24/pure-translate/issues

## 简体中文

生效日期：2026 年 12 月 23 日

纯净翻译只有一个用途：按你的要求翻译网页文字。开发者没有为它运行服务器，也不会收到下述数据。没有广告、统计或追踪。

### 处理哪些数据，用来做什么

- **网站内容**包括请求翻译的文字。翻译整段时会发送所在段落。仅在开启标题翻译时单独发送标签页标题。智能上下文对大模型默认开启，模型还可能收到允许翻译的正文节选（默认 4,000 字符）、前文或选中文字所在段落。关闭后不附带这些内容。
- **个人通讯**包括翻译范围内的邮件和聊天正文。网页翻译跳过可编辑内容。在输入框或编辑区主动使用划词浮窗时只发送选中的文字。使用输入框翻译快捷键时会发送普通输入框的全部文字，或富文本编辑器中光标所在的段落。扩展跳过密码框、遮蔽文字的字段，以及标明用于一次性验证码或银行卡的字段。普通文字也可能包含私人信息，翻译前请用网站规则排除敏感区域。
- **身份验证信息：** 你填写的 API Key 和自定义请求头，只用于调用它们所属的服务。
- **网络记录：** 当前页面网址，只在本机用于匹配网站规则、标识页面上下文缓存和显示当前页请求次数。插件不会把网址发给翻译服务。

### 何时发送，发给谁

当你主动翻译或触发已设置的网站规则、语言规则、选中后直接翻译或悬停快捷键时，扩展才会发送文字。这些自动触发方式默认关闭。语言识别在本机完成。请求从你的浏览器直接发给：

- 内置服务 Google（[隐私权政策](https://policies.google.com/privacy)）和微软（[隐私声明](https://privacy.microsoft.com/privacystatement)），其中一个失败时可能改用另一个。
- 你配置并选用的服务：OpenAI 兼容或 Anthropic 兼容接口、DeepL、DeepLX，或你创建的模型池中的模型。测试服务或获取模型列表时，也会向该服务发送请求。

这些服务还会收到 IP 地址等常规连接信息，并按各自条款处理。内置接口使用 HTTPS。自定义接口沿用你填写的协议，除非位于本机或可信网络，否则请使用 HTTPS。没有其他接收方。

### 本机保存什么

- 设置，以及浏览器本次运行期间当前页面的请求次数。
- API Key 和自定义请求头，保存在网页无法访问的扩展存储中。它们没有另行加密，能访问你浏览器资料的人可能读到。
- 最多 50,000 条译文和 2,000 条页面上下文缓存，直到自动精简或你手动清除。
- 最长 400 天的用量计数，不含文字和网址。
- 只有你主动导出时才生成备份文件，默认不含 API Key。

你可以在设置里清除缓存、删除服务。卸载会删除扩展保存的数据，已导出的文件仍留在原处。

### 有限使用声明

纯净翻译对所获信息的使用遵守 [Chrome 应用商店用户数据政策](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)，包括“有限使用”要求。数据只用于提供或改进本扩展的翻译功能，不出售，不用于或转移用于广告、信用评估或放贷，除上述翻译所需外不转移给他人，开发者及代表开发者的任何人都不会阅读这些数据。

### 变更与联系

变更会发布在本页并更新生效日期。数据处理方式有重大变化时，会在生效前告知。问题反馈：https://github.com/Liu-Bot24/pure-translate/issues
