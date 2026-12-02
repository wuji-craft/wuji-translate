# 无机翻译 / Wuji Translate

**简体中文** | [English](README_EN.md)

[官网](https://wuji-craft.github.io/wuji-translate/) · [Chrome 商店](https://chromewebstore.google.com/detail/%E6%97%A0%E6%9C%BA%E7%BF%BB%E8%AF%91-ai-%E5%8F%8C%E8%AF%AD%E7%BF%BB%E8%AF%91-%EF%BD%9C%E7%BD%91%E9%A1%B5%E7%BF%BB%E8%AF%91%EF%BD%9C%E5%88%92%E8%AF%8D%E7%BF%BB%E8%AF%91%EF%BD%9C%E6%AE%B5/dkhjojjghngllbjjajmhpmofdiebedfn?hl=zh-CN) · [Edge 加载项](https://microsoftedge.microsoft.com/addons/detail/%E6%97%A0%E6%9C%BA%E7%BF%BB%E8%AF%91-ai-%E5%8F%8C%E8%AF%AD%E7%BF%BB%E8%AF%91-%EF%BD%9C%E7%BD%91%E9%A1%B5%E7%BF%BB%E8%AF%91%EF%BD%9C%E5%88%92%E8%AF%8D%E7%BF%BB%E8%AF%91/mpploanclpoempcbbaacflcpmmeppjac) · [Firefox 附加组件](https://addons.mozilla.org/zh-CN/firefox/addon/wuji-translate-ai-translator/) · [隐私政策](https://wuji-craft.github.io/wuji-translate/privacy/) · [问题反馈](https://github.com/wuji-craft/wuji-translate/issues)

无机翻译是一款开源免费的 AI 大模型浏览器翻译扩展（GPL-3.0）。无需登录注册，没有订阅和加价，配置自己的大模型 API Key 即可使用。它会结合上下文生成译文，全文双语对照。插件不集成免费的机器翻译，搭配 Flash 模型，实测每 100 万 Token 花费约 1.07 元（仅供参考）。

## 使用步骤



### 安装扩展


| 浏览器     | 商店安装                                                                                                                                                                                                                                                                                        |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chrome  | [Chrome 应用商店](https://chromewebstore.google.com/detail/%E6%97%A0%E6%9C%BA%E7%BF%BB%E8%AF%91-ai-%E5%8F%8C%E8%AF%AD%E7%BF%BB%E8%AF%91-%EF%BD%9C%E7%BD%91%E9%A1%B5%E7%BF%BB%E8%AF%91%EF%BD%9C%E5%88%92%E8%AF%8D%E7%BF%BB%E8%AF%91%EF%BD%9C%E6%AE%B5/dkhjojjghngllbjjajmhpmofdiebedfn?hl=zh-CN) |
| Edge    | [Microsoft Edge 加载项](https://microsoftedge.microsoft.com/addons/detail/%E6%97%A0%E6%9C%BA%E7%BF%BB%E8%AF%91-ai-%E5%8F%8C%E8%AF%AD%E7%BF%BB%E8%AF%91-%EF%BD%9C%E7%BD%91%E9%A1%B5%E7%BF%BB%E8%AF%91%EF%BD%9C%E5%88%92%E8%AF%8D%E7%BF%BB%E8%AF%91/mpploanclpoempcbbaacflcpmmeppjac)            |
| Firefox | [Firefox 附加组件](https://addons.mozilla.org/zh-CN/firefox/addon/wuji-translate-ai-translator/)（需要 Firefox 140 及以上版本）                                                                                                                                                                          |


也可以[自行编译并从源码加载](#从源码安装)。

### 快速开始

1. 安装后打开扩展弹窗或设置页，进入「翻译引擎」。
2. 选择内置服务商并填入 API Key，或配置自定义的 OpenAI 兼容接口。
3. 选好目标语言，即可翻译。默认快捷键 `Alt+A` 可一键翻译当前页面。



### 支持的模型服务

- **内置预设**：DeepSeek（DeepSeek V4.1 Flash）、OpenAI（GPT-4o mini）、智谱（GLM-4 Flash）、千问（Qwen Flash）、Kimi（Kimi K2.6）。
- **自定义接口**：支持任意 OpenAI 兼容接口，填入接口地址和模型名即可。远端服务需使用 HTTPS，本机和局域网地址（例如 Ollama）也可以使用。
- **费用**：扩展免费，无需注册无机翻译账号。API 调用费用由你使用的服务商按实际用量收取。



### 功能

- **网页全文翻译**。支持「双语对照」和「仅译文」两种模式，保留网页原有排版（针对网页导航、菜单栏优化，不折行、不错乱，阅读技术文档无比舒适）。
- **段落按需翻译**。开启后，把鼠标停在想翻译的段落上，点一下出现的翻译按钮，就能在原段落旁查看译文。看长文或技术文档时，只翻卡住的那一段，更省时间和 Token。
- **划词翻译**。选中单词、短语或句子，点击浮出的按钮，即可结合网页上下文查看翻译或释义，并支持发音朗读。
- **输入框翻译**。写评论、Issue 或邮件时，先用母语写好，再连按三下空格或使用自定义快捷键，一键替换为目标语言。
- **视频双语字幕翻译**。获取视频已有字幕并翻译，在画面中同步显示原文与译文。支持切换双语、仅译文和仅原文，调整字号、字幕样式，并拖动字幕改变位置。
- **自定义术语库**。给产品名、缩写或专业术语设定固定译法，例如把 “pull request” 统一译成“合并请求”。翻译时会自动匹配术语并提供给模型，帮助长文保持译法一致。
- **多语言支持**。支持 120 多种翻译语言，可自动检测源语言。扩展自身提供简体中文和英文界面。



### 直连模型，数据留在本地

翻译请求从浏览器直接发往你配置的 AI 模型接口，不经过无机翻译的中转服务器。API Key、设置、术语库、网站规则和译文缓存保存在当前浏览器的本地存储中。

再次遇到已经翻译过的内容时，会命中本地缓存直接复用译文，省下一次模型请求及其 Token 用量。你可以在设置页查看并清理缓存。

发起翻译时，待翻译文本和必要上下文会发送给你配置的服务商。更多信息见[隐私政策](https://wuji-craft.github.io/wuji-translate/privacy/)。

## 如果你是开发者

项目基于 WXT、Vue 3 和 TypeScript，使用 Manifest V3。请使用 Node.js 22.18.0，依赖版本以 `package-lock.json` 为准。

### 从源码安装

克隆本仓库，在包含 `package.json` 的目录执行 `npm ci`。随后选择对应浏览器的构建命令。


| 浏览器     | 构建命令                              | 产物目录                   |
| ------- | --------------------------------- | ---------------------- |
| Chrome  | `npm run build`                   | `.output/chrome-mv3/`  |
| Edge    | `npm run build -- --browser edge` | `.output/edge-mv3/`    |
| Firefox | `npm run build:firefox`           | `.output/firefox-mv3/` |


Chrome 和 Edge 分别打开 `chrome://extensions` 和 `edge://extensions`，开启开发者模式，选择「加载已解压的扩展程序」，再选择对应的产物目录。

Firefox 140 及以上版本可以打开 `about:debugging#/runtime/this-firefox`，选择「临时载入附加组件」，再选择 Firefox 产物目录中的 `manifest.json`。临时加载会在重启 Firefox 后失效。详见 [Firefox 临时安装文档](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/)。

### 开发、检查与打包

- 开发模式使用 `npm run dev`（Chrome）或 `npm run dev:firefox`（Firefox）。浏览器自动启动已关闭，可以手动加载生成的扩展。
- 提交前运行 `npm run compile` 检查 TypeScript 和 Vue 类型。
- 打包使用 `npm run zip`（Chrome）、`npm run zip -- --browser edge`（Edge）或 `npm run zip:firefox`（Firefox）。发布前按对应商店的流程提交审核或签名。



### 代码结构

- `entrypoints/`：扩展弹窗、设置页、后台及网页内容脚本。
- `features/`：各功能模块，包括整页翻译、段落翻译、划词、输入框翻译、视频字幕翻译、术语库、网站规则、快捷键和缓存。
- `services/`：模型请求、设置存储、术语匹配和译文缓存。
- `shared/`：多个模块共用的类型、语言目录和工具函数。
- `data/`：内置模型服务商配置和术语库数据。
- `public/_locales/`：简体中文和英文文案。新增文案时，请保持两个语言目录的消息键一致。



### 参与贡献

欢迎通过 [Issues](https://github.com/wuji-craft/wuji-translate/issues) 反馈问题，也欢迎提交 Pull Request。反馈时请附上浏览器版本、复现步骤和实际结果，发出前请移除 API Key 和其他私人信息。

### 许可证

本项目采用 [GNU General Public License v3.0](LICENSE)，SPDX 标识为 `GPL-3.0-only`。允许使用、修改和商业分发。分发本项目或受许可证约束的修改版时，需按许可证要求提供相应源码并保留许可及版权声明。第三方依赖及素材遵循各自的许可证。