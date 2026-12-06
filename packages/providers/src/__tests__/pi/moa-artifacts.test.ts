import { afterEach, describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { scanArtifacts, slugifyModel, sumUsage } from '../../pi/moa/artifacts'

const tmpDirs: string[] = []

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moa-artifacts-'))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('scanArtifacts', () => {
  it('recursively lists non-hidden files under artifacts/', () => {
    const dir = makeDir()
    fs.mkdirSync(path.join(dir, 'artifacts', 'sub'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'artifacts', 'report.md'), '# hi')
    fs.writeFileSync(path.join(dir, 'artifacts', 'sub', 'extra.html'), '<p>x</p>')
    fs.writeFileSync(path.join(dir, 'artifacts', '.hidden'), 'x')
    fs.writeFileSync(path.join(dir, 'outside.md'), 'not an artifact')

    const files = scanArtifacts(dir)
    expect(files.map((f) => path.basename(f.path))).toEqual(['report.md', 'extra.html'])
    expect(files.every((f) => f.path.startsWith(path.join(dir, 'artifacts')))).toBe(true)
  })

  it('returns [] when artifacts/ is missing or empty', () => {
    const dir = makeDir()
    expect(scanArtifacts(dir)).toEqual([])
    fs.mkdirSync(path.join(dir, 'artifacts'))
    expect(scanArtifacts(dir)).toEqual([])
  })
})

describe('slugifyModel', () => {
  it('drops the provider prefix and sanitizes the rest', () => {
    expect(slugifyModel('miyuanai/ZHIPU/GLM-5.3-Flash')).toBe('zhipu-glm-5.3-flash')
    expect(slugifyModel('miyuanai/qwen3.8-flash')).toBe('qwen3.8-flash')
  })
})

describe('sumUsage', () => {
  it('sums message-level and top-level usage shapes', () => {
    const usage = sumUsage([
      { message: { role: 'assistant', usage: { input: 10, output: 2, cacheRead: 1, cacheWrite: 3 } } },
      { role: 'assistant', usage: { input_tokens: 5, output_tokens: 4 } },
      { message: { role: 'user' } },
    ])
    expect(usage).toEqual({ input: 15, output: 6, cacheRead: 1, cacheWrite: 3 })
  })
})
