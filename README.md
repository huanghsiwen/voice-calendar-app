# 语历 VoiceCal — 语音智能行事历 (Web App / PWA)

透过浏览器语音辨识将口语日程转为文字，结合 **Gemini AI** 智能解析日期、时间、标题、地点与提醒，并可**自动存入 Google 行事历**（同时支援网页一键新增与 `.ics` 汇出）。

本专案采用**零依赖纯前端架构（HTML + CSS + ES Modules + PWA）**，在 Windows 上不需要安装 Node.js 或 Python 即可一键启动！

---

## 快速启动（Windows）

1. 双击专案目录中的 **`start.bat`**（或在 PowerShell 执行 `.\start.ps1`）。
2. 会自动启动本地伺服器并开启浏览器：`http://localhost:8765`。
3. 点选麦克风按钮（或按空白键 `Space`）即可开始语音输入！

> 提醒：Web Speech API、Google OAuth 登入与 PWA 需要透过 `http://localhost` 或 `https://` 开启，因此请使用 `start.bat` 启动，不要直接用 `file://` 开启 `index.html`。

---

## 核心功能

- **即时语音转文字**：使用浏览器内建 Web Speech API，支援繁體中文、简体中文、廣東話、英文、日文，并带有即时麦克风音量动态波纹。
- **Gemini AI 智能语义解析**：使用 `gemini-3.5-flash-lite` 结构化 JSON 输出，精准理解相对时间（「明天下午三点半」「这周五晚上」「30分钟后」）及单句多日程（「下周一上午十点牙医，下午两点交报告」）。
- **免 Key 本地解析备援**：即使尚未填入 Gemini API Key，仍可立即使用内建中英文时间规则解析引擎体验完整流程。
- **Google 行事历自动写入、重复日程 & 邀请与会者**：
  - 透过 Google Identity Services（OAuth 2.0）安全授权，直接调用 Google Calendar API v3 写入指定行事历。
  - 支援 **重复日程（每天／每周／每工作日／每月／每年 + 截止日）** 与 **邀请与会者 Email**（自动寄出日历邀请）。
  - 开启右上角 **「语音后自动存入」**，说完话即自动建好日程，并提供即时 **撤销（Undo）** 按钮。
  - 侧边栏同步显示 Google 行事历近期行程。
- **零设定备用方案**：每个解析好的日程皆提供 **「网页一键新增」** 与 **「下载 .ics」**，适用 Apple / Google / Outlook。
- **PWA 手机安装**：部署至静态托管服务后，可在手机浏览器点选「加到主画面」当作 App 使用。

---

## 设定 Gemini API Key 与 Google 行事历串接

开启应用后，点选右上角 **「⚙️ 设定与教学」** 即可照步骤完成：

1. **Gemini API Key（免费额度）**：前往 [Google AI Studio](https://aistudio.google.com/apikey) 建立 API Key，贴入设定并按「测试连线」。
2. **Google OAuth Client ID**：
   - 前往 [Google Cloud Console](https://console.cloud.google.com/) 建立专案并启用 **Google Calendar API**。
   - 在 **Google Auth Platform → 对象** 将您的 Gmail 加入测试使用者。
   - 建立 **网页应用程式（Web application）** 类型的 OAuth 用户端 ID，在「已授权的 JavaScript 来源」加入 `http://localhost:8765`（以及未来部署的 HTTPS 网址）。
   - 将 Client ID 贴入设定并点选「连结 Google 行事历」。

---

## 专案目录结构

```text
voice-calendar-app/
├── index.html             # 主页面与设定教学视窗
├── manifest.webmanifest   # PWA 清单
├── sw.js                  # Service Worker（PWA 离线快取）
├── start.ps1              # Windows 零依赖本地 HTTP 伺服器
├── start.bat              # 一键启动批次档
├── assets/
│   └── icon.svg           # 应用图示
├── css/
│   └── styles.css         # 响应式与深色模式样式
└── js/
    ├── app.js             # 主控制器与画面互动
    ├── speech.js          # Web Speech API + 麦克风音量监测
    ├── geminiParser.js    # Gemini API 结构化解析（含自动备援）
    ├── localParser.js     # 内建中英文自然语言时间解析器
    ├── googleCalendar.js  # Google OAuth 2.0 & Calendar API v3 串接
    ├── icsExport.js       # RFC 5545 .ics 行事历档案产生器
    └── storage.js         # localStorage 设定与历史记录管理
```

---

## 部署到手机使用（推荐）

只需将 `voice-calendar-app` 资料夹上传到任意免费静态网站托管（如 **GitHub Pages**、**Cloudflare Pages** 或 **Vercel**），取得 HTTPS 网址后：
1. 将该 HTTPS 网址加到 Google Cloud OAuth 的「已授权的 JavaScript 来源」。
2. 在手机 Chrome / Safari 开启该网址，选择「加到主画面」即可随时语音记行事历。
