<div align="center">

# Pure Translate

![Stars](https://img.shields.io/github/stars/Liu-Bot24/pure-translate?style=flat&label=Stars&cache=1.1.8) ![Forks](https://img.shields.io/github/forks/Liu-Bot24/pure-translate?style=flat&label=Forks&cache=1.1.8) ![Views 14d](https://github-stats.liu-qi.cn/api/badge/Liu-Bot24/pure-translate/views14d.svg?v=4) ![Clones 14d](https://github-stats.liu-qi.cn/api/badge/Liu-Bot24/pure-translate/clones14d.svg?v=4) ![Downloads](https://img.shields.io/github/downloads/Liu-Bot24/pure-translate/total?style=flat&label=Downloads&cache=1.1.8) ![Release](https://img.shields.io/github/v/release/Liu-Bot24/pure-translate?style=flat&label=Release&cache=1.1.8)

![Pure Translate](assets/promotional/pure-translate-1200x510-en.png)

**[Install from the Chrome Web Store](https://chromewebstore.google.com/detail/nldmjhlkjldmfbmimnmkgiaeefkcndjh)**

Languages: [简体中文](README.md) · [English](README-en.md)

</div>

## About

**Web translation, pure and simple.**

A lean alternative to Immersive Translate for Chrome and Edge, devoted to the page you're reading.

No video or PDF translation, and no accounts. Free out of the box, and ready for your own models.

## Screenshots

<p align="center">
  <img src="docs/images/bilingual-en.png" alt="Bilingual page" width="65%">
  <img src="docs/images/popup-en.png" alt="Toolbar popup" width="32.3%">
</p>

<p align="center">
  <img src="docs/images/styles-en.png" alt="Appearance" width="98%">
</p>

## Features

### Translate anywhere

- **Whole pages**: press `Alt+A` or use the context menu, then press again for the original.
- **Retry failed paragraphs.** Retry uses the current translator. Choose **Switch model** beside a failed paragraph to retry just that paragraph. In the popup, **Switch model** retries the failures shown in the progress row individually. The selected model gets no page title, summary or preceding paragraphs. Your default translator stays the same.
- **Bilingual view**: read both languages or only the translation, switching with `Alt+W`.
- **Selections**: select text and press `Alt+S` to translate its paragraph. In translation-only mode, a card shows the result until you clear the selection.
- **Input fields**. Choose a language under **Typed text** in the extension popup, then press `` Alt+` `` (`` Option+` `` on Mac). You can customize the shortcut. In rich text editors, place the cursor in the paragraph to translate. If you edit the text or move to another field while waiting, the earlier result will not overwrite your changes.
- **Hover**: hold a key to translate the paragraph under the pointer.
- **Images**. Right-click an image and choose Translate image to see its translated text. The initial model is Bilibili Index-Translate-9B. Change it or turn it off in General settings.
- **Selection popup and floating button** can be enabled separately. Even with immediate translation enabled, selecting text in a field or editor shows a button. Click it to translate only the selection.

### Read without distraction

- **Menu translations** appear over the original controls, with both languages together in bilingual mode. Hover or focus a narrow item to see its translation. To include navigation outside the main content, choose **General → Scope → Whole page**.
- **Layout kept.** Translation-only mode preserves links, emphasis, inline code and small icons where possible. When a model drops emphasis in ordinary prose, look for the translation right below the paragraph. If text would be clipped or a link cannot be matched safely, you can read the translation separately in the popup and locate the original.
- **Translate as you read**. On long pages, text near the screen is translated first. The extension checks for newly visible text and headings as you expand sections, scroll through a feed or close a dialog.
- **Clear of video**: players are detected, and nothing floats over fullscreen.
- **Appearance**: 11 styles with adjustable color, size and CSS.
- **Light and dark themes**: follow the system or choose one.

### Choose your models

- **Ready to use**. New installations default to Bilibili Index-Translate-2B for text, with no API key or local proxy required. Pick 9B, 35B-A3B, Google or Microsoft under Translator in the popup. Upgrades keep your current choice.
- **Free translation pool**. Google and Microsoft still back each other up. Use Providers & models to switch Index models on or off and set the default. Image translation has its own model choice. See the [privacy policy](PRIVACY.md#english).
- **Many APIs**: OpenAI-compatible, Anthropic-compatible, DeepL and DeepLX.
- **Model pools**: failover or round robin across several models.
- **Several API keys**: can take turns, and a failing key gives way to the next.
- **A model for each task**: pages, selections, input, images and page reading each use their own.

### Translate more accurately

- **Writing styles**: 11 built in for technical, academic, legal, medical and more, plus your own.
- **Smart context** lets AI models use an excerpt of eligible text, preceding paragraphs or the paragraph around a selection. Turn it off to omit this extra text.

### Tailor every site

- **Automatic translation**: start by site or page language.
- **Site rules**: set the model, language, style, appearance and scope for each site.

### See what you use

- **Translation cache**: repeated content appears without spending your quota again.
- **Usage statistics**: calls, tokens and estimated cost by date, task and model.

### English and Chinese interface

- **Follows your browser**: English or Chinese from first use.
- **Switch any time**: choose a language in More settings, effective at once.

## Friends

- [LINUX DO](https://linux.do/) — A community of idealists
