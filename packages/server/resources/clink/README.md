# 随包 Clink（Windows cmd 增强）

来源：<https://github.com/chrisant996/clink> 官方 release `v1.9.37.7ac257`（zip 包内原样提取 x64 文件）。

| 文件 | 用途 |
|---|---|
| `clink_x64.exe` / `clink_dll_x64.dll` | Clink 注入器与核心 DLL（x64） |
| `run-clink.cmd` | 我们的包装脚本：`chcp 65001` 后 `clink --quiet inject`；`cmd.exe /K <脚本>` 启动 |
| `default_settings` / `default_inputrc` | Clink 内置默认设置；追加了 `autosuggest.enable = true`、`autosuggest.inline = true`、`clink.autoupdate = off` |
| `clink.lua` / `clink.bat` | 原包附带文件（当前不使用 `clink.bat` 启动） |
| `LICENSE` | Clink 的 GPL-3.0 许可证，随文件一同分发 |

服务端 `resolveTerminalShell("cmd")` 在 Windows 上检测到 `run-clink.cmd + clink_${arch}.exe + clink_dll_${arch}.dll`
即使用 Clink 启动 cmd；缺失或设置 `OCTOPUS_TERMINAL_NO_CLINK=1` 时回退 stock `cmd /K chcp 65001>nul`。
桌面端打包时由 `packages/desktop/scripts/prepare-resources.mjs` 复制到 `resources/extras/clink`。
