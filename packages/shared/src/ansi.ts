/**
 * 后台作业日志是子进程的原始 stdout/stderr：带颜色的工具（vitest / maven /
 * pnpm…）会把 ANSI 控制序列写进日志，直接塞 <pre> 就是用户眼里的乱码。
 * 在数据出口统一剥离（被 Windows `| more` 换成 '?' 的字符无法还原）。
 *
 * 控制字符用 char code 拼装，避免源码里出现不可见字符。
 */

const ESC = String.fromCharCode(0x1b)
const BEL = String.fromCharCode(0x07)
const BACKSLASH = String.fromCharCode(0x5c)

// CSI（ESC [ … 终止符）| OSC（ESC ] … BEL / ESC \）| 其余单字符转义。
const ANSI_SEQUENCE = new RegExp(
  ESC +
    '(?:' +
    '\\[[0-?]*[ -/]*[@-~]' +
    '|\\][^' + BEL + ESC + ']*(?:' + BEL + '|' + ESC + BACKSLASH + BACKSLASH + ')?' +
    '|[@-Z' + BACKSLASH + BACKSLASH + '-_]' +
    ')',
  'g',
)

/** 去掉 ANSI 控制序列（颜色 / 光标 / 终端标题等）。 */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_SEQUENCE, '')
}

function isLogControl(ch: string): boolean {
  const code = ch.charCodeAt(0)
  if (code === 0x0a || code === 0x09) return false
  return code < 0x20 || (code >= 0x7f && code <= 0x9f)
}

/** 日志尾可读化：去 ANSI，CRLF / 单独 CR 归一为 LF，再清掉其余控制字符。 */
export function sanitizeLogText(text: string): string {
  let out = ''
  for (const ch of stripAnsi(text).replace(/\r\n?/g, '\n')) {
    if (!isLogControl(ch)) out += ch
  }
  return out
}
