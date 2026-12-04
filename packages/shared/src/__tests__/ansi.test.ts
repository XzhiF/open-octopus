import { describe, it, expect } from 'vitest'
import { stripAnsi, sanitizeLogText } from '../ansi'

const ESC = String.fromCharCode(0x1b)
const BEL = String.fromCharCode(0x07)

describe('stripAnsi / sanitizeLogText', () => {
  it('去掉 CSI 颜色序列，保留正文与多字节字符', () => {
    const raw = `${ESC}[1m${ESC}[46m RUN ${ESC}[49m${ESC}[22m ✓ src/__tests__/a.test.ts ${ESC}[32m生命周期${ESC}[39m`
    expect(stripAnsi(raw)).toBe(' RUN  ✓ src/__tests__/a.test.ts 生命周期')
  })

  it('去掉 OSC（终端标题）与单字符转义', () => {
    expect(stripAnsi(`${ESC}]0;title${BEL}visible`)).toBe('visible')
    expect(stripAnsi(`a${ESC}Mb`)).toBe('ab')
  })

  it('CRLF / 单独 CR 归一为 LF，清掉其余控制字符', () => {
    expect(sanitizeLogText(`a${ESC}[32m\r\nb\rc${BEL}d`)).toBe('a\nb\ncd')
  })

  it('真实后台日志里的残缺多字节序列不再带控制符', () => {
    const raw = `${ESC}[31m�?${ESC}[39m workspace-explorer-dock.test.tsx ${ESC}[2m(26 tests)${ESC}[22m\r\n`
    expect(sanitizeLogText(raw)).toBe('�? workspace-explorer-dock.test.tsx (26 tests)\n')
  })

  it('无控制序列时原样返回', () => {
    expect(sanitizeLogText('Tests 42 passed\n')).toBe('Tests 42 passed\n')
  })
})
