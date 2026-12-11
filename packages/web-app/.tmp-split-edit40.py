import io
p = 'C:/xzf/ai/open-octopus/packages/web-app/components/cockpit/chat/CockpitPopWindows.tsx'
s = io.open(p, encoding='utf-8').read()

key = 'cockpit-win-reel-${win.id}'
i = s.index(key)
assert s.count(key) == 1, s.count(key)
# 从「放映按钮块的结尾」到「) : (」之间插入 fragment + 出坞按钮
tail = "            {slot.reel ? '⤡ 回分屏' : '⛶ 放映'}\n          </button>\n        ) : ("
j = s.index(tail, i)
new_tail = """            {slot.reel ? '⤡ 回分屏' : '⛶ 放映'}
          </button>
          {/* 2026-12-09 第 5 轮：坞内也能出一格 —— 它进窗口条，剩下的格自动前移，
              版式跟着窗数降级（3 格 → 2 格）。 */}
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
s = s[:j] + new_tail + s[j + len(tail):]

# 打开 fragment
head = """        {slot.inDock ? (
          <button
            type="button"
            className="ck12-comms-act"
            aria-label={slot.reel ? '回到分屏' : '这一格全屏'}"""
assert s.count(head) == 1
s = s.replace(head, """        {slot.inDock ? (
          <>
          <button
            type="button"
            className="ck12-comms-act"
            aria-label={slot.reel ? '回到分屏' : '这一格全屏'}""")

io.open(p, 'w', encoding='utf-8').write(s)
print('ok')
