import { describe, it, expect } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import { FocusStackProvider, useFocusLayer } from '../focus-stack-provider'

function Box({ id }: { id: string }) {
  const { z, raise } = useFocusLayer(id)
  return (
    <div data-testid={id} data-z={z} style={{ zIndex: z }} onPointerDown={raise}>
      {id}
    </div>
  )
}

const zOf = (el: HTMLElement) => Number(el.getAttribute('data-z'))

describe('FocusStackProvider · 谁最后点击谁在最上', () => {
  it('挂载顺序即层级：后挂载的在上面', () => {
    const { getByTestId } = render(
      <FocusStackProvider>
        <Box id="a" />
        <Box id="b" />
        <Box id="c" />
      </FocusStackProvider>,
    )
    expect(zOf(getByTestId('c'))).toBeGreaterThan(zOf(getByTestId('b')))
    expect(zOf(getByTestId('b'))).toBeGreaterThan(zOf(getByTestId('a')))
  })

  it('点谁谁最上（反复点任意一扇都能正确抬升）', () => {
    const { getByTestId } = render(
      <FocusStackProvider>
        <Box id="a" />
        <Box id="b" />
        <Box id="c" />
      </FocusStackProvider>,
    )
    fireEvent.pointerDown(getByTestId('a'))
    expect(zOf(getByTestId('a'))).toBeGreaterThan(zOf(getByTestId('c')))

    fireEvent.pointerDown(getByTestId('b'))
    expect(zOf(getByTestId('b'))).toBeGreaterThan(zOf(getByTestId('a')))

    fireEvent.pointerDown(getByTestId('a'))
    expect(zOf(getByTestId('a'))).toBeGreaterThan(zOf(getByTestId('b')))
  })

  it('任一时刻只有一扇窗是最大值（不存在并列最高）', () => {
    const { getByTestId } = render(
      <FocusStackProvider>
        <Box id="a" />
        <Box id="b" />
        <Box id="c" />
      </FocusStackProvider>,
    )
    for (const target of ['b', 'c', 'a', 'c']) {
      fireEvent.pointerDown(getByTestId(target))
      const zs = ['a', 'b', 'c'].map((id) => zOf(getByTestId(id)))
      const max = Math.max(...zs)
      expect(zs.filter((z) => z === max)).toHaveLength(1)
      expect(zOf(getByTestId(target))).toBe(max)
    }
  })

  it('卸载后不留空洞：剩下的仍严格有序', () => {
    function App({ show }: { show: boolean }) {
      return (
        <FocusStackProvider>
          <Box id="a" />
          {show ? <Box id="b" /> : null}
          <Box id="c" />
        </FocusStackProvider>
      )
    }
    const { getByTestId, rerender } = render(<App show />)
    rerender(<App show={false} />)
    expect(zOf(getByTestId('c'))).toBeGreaterThan(zOf(getByTestId('a')))
  })
})
