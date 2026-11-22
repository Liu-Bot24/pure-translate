# Privacy Policy / 隐私政策

Pure Translate (纯净翻译) browser extension · Effective 2026-11-23

[English](#english) · [简体中文](#简体中文)

## English

Pure Translate has one purpose: translating web text at your request. The developer runs no server for it and receives none of the data described here. There are no ads, analytics or tracking.

### What the extension handles and why

- **Website content.** Text you translate on a page, text you select or hover over, and the page title. AI models also receive nearby paragraphs. Smart context, on by default for AI models, also sends the page description and an excerpt of the page (4,000 characters by default) to keep terms consistent.
- **Personal communications.** If you translate an email, a chat or text you are writing in an input box, that text is processed like other text. Password fields are not translated.
- **Authentication information.** API keys and custom request headers you enter, used only to call the service they belong to.
- **Web history.** The current page address, used on your device to apply site rules, label cached page context and show the current page's request count. The extension does not send page addresses to translation services.

### When data is sent and who receives it

Text is sent when you translate, or automatically when site or language rules you set apply. Automatic translation is off until you set such a rule. Language detection runs on your device. Requests go directly from your browser to:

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

生效日期：2026 年 11 月 23 日

纯净翻译只有一个用途：按你的要求翻译网页文字。开发者没有为它运行服务器，也不会收到下述数据。没有广告、统计或追踪。

### 处理哪些数据，用来做什么

- **网站内容：** 你翻译的网页文字、选中或悬停的文字，以及页面标题。大模型还会收到相邻段落。智能上下文对大模型默认开启，会另外发送页面描述和一段正文（默认 4,000 字符），用于保持术语一致。
- **个人通讯：** 如果你翻译邮件、聊天或输入框里正在写的内容，这些文字会按同样方式处理。不翻译密码框。
- **身份验证信息：** 你填写的 API Key 和自定义请求头，只用于调用它们所属的服务。
- **网络记录：** 当前页面网址，只在本机用于匹配网站规则、标识页面上下文缓存和显示当前页请求次数。插件不会把网址发给翻译服务。

### 何时发送，发给谁

只有你主动翻译，或你设置的网站、语言自动翻译规则生效时才发送文字。设置规则之前不会自动翻译。语言识别在本机完成。请求从你的浏览器直接发给：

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
