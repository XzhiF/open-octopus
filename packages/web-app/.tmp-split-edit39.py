import io
p = 'C:/xzf/ai/open-octopus/packages/web-app/components/cockpit/chat/CockpitPopWindows.tsx'
s = io.open(p, encoding='utf-8').read()
old = """        {slot.inDock ? (
          <button
            type="button"
            className="ck12-comms-act"
            aria-label={slot.reel ? '回到分屏' : '这一格全屏'}
            title={slot.reel ? '⤡ 回分屏 · 其余格回到坞条' : '⛶ 放映 · 这一格吃满分屏坞'}
            data-testid={`cockpit-win-reel-${win.id}`}
            onClick={() => split.setFull(slot.reel ? null : win.id)}
          >
            {slot.reel ? '⤡ 回分屏' : '⛶ 放映'}
          </button>
        ) : ("""
new = """        {slot.inDock ? (
          <>
            <button
              type="button"
              className="ck12-comms-act"
              aria-label={slot.reel ? '回到分屏' : '这一格全屏'}
              title={slot.reel ? '⤡ 回分屏 · 其余格回到坞条' : '⛶ 放映 · 这一格吃满分屏坞'}
              data-testid={`cockpit-win-reel-${win.id}`}
              onClick={() => split.setFull(slot.reel ? null : win.id)}
            >
              {slot.reel ? '⤡ 回分屏' : '⛶ 放映'}
            </button>
            {/* 2026-12-09 第 5 轮：坞内也能出一格 —— 它进 WINDOWS 条，
                剩下的窗自动前移，版式跟着窗数降级（3 格→2 格）。 */}
            <button
              type="button"
              className="ck12-comms-act"
              aria-label="移出分屏（进窗口条）"
              title="⌄ 出坞 · 移出分屏，进底部窗口条；剩下的格自动前移"
              data-testid={`cockpit-win-park-${win.id}`}
              onClick={() => wins.setWindowMin(win.id, true)}
            >
              ⌄ 出坞
            </button>
          </>
        ) : ("""
assert s.count(old) == 1
s = s.replace(old, new)
io.open(p, 'w', encoding='utf-8').write(s)
print('ok park button')
