# Wuji Translate / 无机翻译

[简体中文](README.md) | **English**

[Website](https://wuji-craft.github.io/wuji-translate/en/) · [Chrome Web Store](https://chromewebstore.google.com/detail/%E6%97%A0%E6%9C%BA%E7%BF%BB%E8%AF%91-ai-%E5%8F%8C%E8%AF%AD%E7%BF%BB%E8%AF%91-%EF%BD%9C%E7%BD%91%E9%A1%B5%E7%BF%BB%E8%AF%91%EF%BD%9C%E5%88%92%E8%AF%8D%E7%BF%BB%E8%AF%91%EF%BD%9C%E6%AE%B5/dkhjojjghngllbjjajmhpmofdiebedfn?hl=en) · [Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/%E6%97%A0%E6%9C%BA%E7%BF%BB%E8%AF%91-ai-%E5%8F%8C%E8%AF%AD%E7%BF%BB%E8%AF%91-%EF%BD%9C%E7%BD%91%E9%A1%B5%E7%BF%BB%E8%AF%91%EF%BD%9C%E5%88%92%E8%AF%8D%E7%BF%BB%E8%AF%91/mpploanclpoempcbbaacflcpmmeppjac) · [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/wuji-translate-ai-translator/) · [Privacy Policy](https://wuji-craft.github.io/wuji-translate/privacy/en/) · [Issues](https://github.com/wuji-craft/wuji-translate/issues)

Wuji Translate is a free, open-source (GPL-3.0) AI browser translation extension powered by large language models. No sign-up, no subscription, no markup: just bring your own LLM API key. It uses page context to produce natural translations, with full-page bilingual display. The extension does not bundle any free machine-translation engine. Paired with a Flash-tier model, it cost around ¥1.07 CNY per 1M tokens in testing (for reference only).

## Getting Started

### Install the Extension

| Browser | Store |
| ------- | ----- |
| Chrome  | [Chrome Web Store](https://chromewebstore.google.com/detail/%E6%97%A0%E6%9C%BA%E7%BF%BB%E8%AF%91-ai-%E5%8F%8C%E8%AF%AD%E7%BF%BB%E8%AF%91-%EF%BD%9C%E7%BD%91%E9%A1%B5%E7%BF%BB%E8%AF%91%EF%BD%9C%E5%88%92%E8%AF%8D%E7%BF%BB%E8%AF%91%EF%BD%9C%E6%AE%B5/dkhjojjghngllbjjajmhpmofdiebedfn?hl=en) |
| Edge    | [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/%E6%97%A0%E6%9C%BA%E7%BF%BB%E8%AF%91-ai-%E5%8F%8C%E8%AF%AD%E7%BF%BB%E8%AF%91-%EF%BD%9C%E7%BD%91%E9%A1%B5%E7%BF%BB%E8%AF%91%EF%BD%9C%E5%88%92%E8%AF%8D%E7%BF%BB%E8%AF%91/mpploanclpoempcbbaacflcpmmeppjac) |
| Firefox | [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/wuji-translate-ai-translator/) (requires Firefox 140 or later) |

You can also [build and load it from source](#install-from-source).

### Quick Start

1. After installing, open the extension popup or settings page and go to "Translation engine".
2. Pick a built-in provider and enter your API key, or configure a custom OpenAI-compatible endpoint.
3. Choose your target language and start translating. The default shortcut `Alt+A` translates the current page in one step.

### Supported Model Providers

- **Built-in presets**: DeepSeek (DeepSeek V4.1 Flash), OpenAI (GPT-4o mini), Zhipu (GLM-4 Flash), Qwen (Qwen Flash), and Kimi (Kimi K2.6).
- **Custom endpoints**: any OpenAI-compatible API. Enter the endpoint URL and model name. Remote endpoints must use HTTPS; local and LAN addresses (such as Ollama) are also supported.
- **Pricing**: the extension is free and needs no Wuji Translate account. API usage is billed by your chosen provider based on actual usage.

### Features

- **Full-page translation**. Choose between bilingual and translation-only modes while keeping the original page layout. Navigation bars and menus are specially handled so they don't wrap or break, which makes reading technical documentation comfortable.
- **On-demand paragraph translation**. When enabled, hover over a paragraph and click the translation button that appears to see the translation next to the original. When reading long articles or technical docs, translate only the part you're stuck on, saving time and tokens.
- **Selection translation**. Select a word, phrase, or sentence and click the button that appears to get a translation or definition based on the page context, with text-to-speech pronunciation.
- **Input box translation**. When writing a comment, issue, or email, write in your native language first, then press Space three times in a row or use a custom shortcut to replace it with the target language.
- **Bilingual video subtitles**. Translate existing video captions and display the original and translation in sync with playback. Switch between bilingual, translation-only, and original-only modes, adjust font size and subtitle style, and drag subtitles to reposition them.
- **Custom glossary**. Set fixed translations for product names, abbreviations, or technical terms, for example always translating "pull request" as "合并请求". Matching terms are automatically passed to the model, helping long texts stay consistent.
- **Multilingual support**. Translate between 120+ languages with automatic source-language detection. The extension interface is available in Simplified Chinese and English.

### Direct Model Requests, Local Data

Translation requests go straight from your browser to the AI model endpoint you configured, without passing through any Wuji Translate relay server. Your API key, settings, glossaries, site rules, and translation cache are stored in your browser's local storage.

When you revisit content that has already been translated, the local cache is reused, saving a model request and its token usage. You can view and clear the cache on the settings page.

When you translate, the text to be translated and necessary context are sent to the provider you configured. See the [Privacy Policy](https://wuji-craft.github.io/wuji-translate/privacy/en/) for details.

## For Developers

The project is built with WXT, Vue 3, and TypeScript, and uses Manifest V3. Use Node.js 22.18.0; dependency versions follow `package-lock.json`.

### Install from Source

Clone this repository and run `npm ci` in the directory that contains `package.json`. Then choose the build command for your browser.

| Browser | Build command                     | Output directory       |
| ------- | --------------------------------- | ---------------------- |
| Chrome  | `npm run build`                   | `.output/chrome-mv3/`  |
| Edge    | `npm run build -- --browser edge` | `.output/edge-mv3/`    |
| Firefox | `npm run build:firefox`           | `.output/firefox-mv3/` |

For Chrome and Edge, open `chrome://extensions` or `edge://extensions`, enable Developer mode, click "Load unpacked", and select the matching output directory.

On Firefox 140 or later, open `about:debugging#/runtime/this-firefox`, click "Load Temporary Add-on", and select the `manifest.json` in the Firefox output directory. Temporary add-ons are removed when Firefox restarts. See the [Firefox temporary installation docs](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/).

### Development, Type Checking, and Packaging

- Run `npm run dev` (Chrome) or `npm run dev:firefox` (Firefox) for development. Automatic browser launch is disabled, so load the generated extension manually.
- Run `npm run compile` before committing to type-check TypeScript and Vue files.
- Package with `npm run zip` (Chrome), `npm run zip -- --browser edge` (Edge), or `npm run zip:firefox` (Firefox). Follow each store's process for review or signing before release.

### Project Structure

- `entrypoints/`: extension popup, settings page, background script, and content scripts.
- `features/`: feature modules, including full-page translation, paragraph translation, selection, input box translation, video subtitle translation, glossary, site rules, shortcuts, and cache.
- `services/`: model requests, settings storage, glossary matching, and translation cache.
- `shared/`: types, language catalog, and utilities shared across modules.
- `data/`: built-in model provider configuration and glossary data.
- `public/_locales/`: Simplified Chinese and English strings. When adding strings, keep message keys identical in both locale directories.

### Contributing

Feel free to report problems via [Issues](https://github.com/wuji-craft/wuji-translate/issues) or submit a Pull Request. Please include your browser version, reproduction steps, and actual results, and remove API keys and other private information before posting.

### License

This project is licensed under the [GNU General Public License v3.0](LICENSE) (SPDX: `GPL-3.0-only`). You may use, modify, and distribute it commercially. When distributing this project or modified versions covered by the license, you must provide the corresponding source code and keep the license and copyright notices. Third-party dependencies and assets are subject to their own licenses.
