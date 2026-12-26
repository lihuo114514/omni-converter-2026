# 第三方组件与许可提示

全能转换王2026纯净绿色版本体以 MIT 许可发布（见 `LICENSE`）。安装包还包含以下第三方组件；它们各自保留原作者的权利，并适用各自的许可条款。

| 组件 | 版本 | 用途 | 许可 |
| --- | --- | --- | --- |
| Electron | 45.8.2 | 桌面应用运行时 | MIT |
| Chromium / Node.js | 随 Electron 分发 | 渲染引擎 / 主进程运行时 | BSD 风格等（见 Electron 随附的 LICENSE 与 LICENSES.chromium.html） |
| NeteaseCloudMusicApi | 4.34.1 | 网易云接口调用 | MIT，全文见 `licenses/NeteaseCloudMusicApi-LICENSE.txt` |
| node-taglib-sharp | 6.0.3 | FLAC / MP3 标签与封面读写 | LGPL-2.1-or-later，全文见 `licenses/node-taglib-sharp-LICENSE.txt` |
| React / React DOM | 19.3.1 | 界面框架（打包进入渲染脚本） | MIT |
| lucide-react | 1.96.x | 界面图标 | ISC |
| Vite | 8.4.6 | 构建工具（不随安装包分发） | MIT |

## NCM 解密算法

软件对 NCM 容器的解析、XOR 掩码计算及元数据解码是独立的 JavaScript 实现，格式与算法参考了开源项目 **taurusxin/ncmdump 1.5.1**（MIT 许可）：

<https://github.com/taurusxin/ncmdump>

`resources/bin/` 中的 ncmdump 1.5.1 程序仅用于本机对照验证，不包含在安装包内。

## LGPL 组件提示

`node-taglib-sharp` 以 LGPL-2.1-or-later 授权，在本应用中作为独立、可替换的 npm 依赖放在应用归档内。你可以获取其完整对应源码：<https://github.com/benrr101/node-taglib-sharp>。如需替换该库，可在解包后的 `resources/app.asar.unpacked` 或源码工程中替换 `node_modules/node-taglib-sharp` 后重新打包。相关许可全文已随附于安装目录的 `licenses` 文件夹。

## 版权与使用范围

本软件与网易云音乐官方无关，「网易云音乐」为其权利人商标。请仅转换与下载你有权使用的音乐文件；因使用本软件产生的任何版权或平台规则问题由使用者自行承担。

## ffmpeg

本软件附带未修改的 ffmpeg 6.1.1 可执行文件（ffmpeg-static 5.3.0，Windows 构建来自 gyan.dev essentials，GPL v3 构建），仅在本机用于音频剪切和从视频提取音频。源码与许可：https://ffmpeg.org/ 。完整许可文本随 ffmpeg 项目分发；本机的二进制位于安装目录的 resources/ffmpeg/ffmpeg.exe。音频处理完全在本机进行。


## electron-updater

自动检查 GitHub Releases 更新使用 electron-updater（MIT）。

