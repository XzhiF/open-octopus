// 临时 E2E 配置（不入库）：@playwright/test 1.60 需要的 chromium-1223 未安装，
// 复用本机已有的 chromium-1254 可执行文件跑同一套用例。
import base from './playwright.config'

const exe = 'C:/Users/EDY/AppData/Local/ms-playwright/chromium-1254/chrome-win64/chrome.exe'

export default {
  ...base,
  projects: (base.projects ?? []).map((project) => ({
    ...project,
    use: { ...project.use, launchOptions: { executablePath: exe } },
  })),
}
