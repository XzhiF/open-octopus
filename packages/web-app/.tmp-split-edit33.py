import io

def patch(path, pairs):
    s = io.open(path, encoding='utf-8').read()
    for old, new in pairs:
        assert s.count(old) == 1, '%s: expect 1 got %d for %r' % (path, s.count(old), old[:70])
        s = s.replace(old, new)
    io.open(path, 'w', encoding='utf-8').write(s)
    print('ok', path)

base = 'C:/xzf/ai/open-octopus/packages/web-app/'

# ── 1) WINDOWS 后面那个「⛶ 分屏 / ⤡ 分屏中」小胶囊删掉（多余）──────────────
patch(base + 'components/cockpit/chat/CockpitWinBar.tsx', [
    ("""          {dot && <i className={`ck12-winbar-dot is-${dot}`} aria-hidden="true" data-testid="cockpit-winbar-dot" />}
          <i className="ck12-winbar-splitswitch" aria-hidden="true">{split.on ? '⤡ 分屏中' : '⛶ 分屏'}</i>
        </button>""",
     """          {dot && <i className={`ck12-winbar-dot is-${dot}`} aria-hidden="true" data-testid="cockpit-winbar-dot" />}
        </button>"""),
    ("""//     版式选项也住在这里（顶部坞条已退役）；WINDOWS 按钮 = 分屏开关（点它开 / 关），
//     原来的「点 chip 收起 / 展开」仍然作废。""",
     """//     版式选项也住在这里（顶部坞条已退役）；WINDOWS 按钮 = 分屏开关（点它开 / 关），
//     按钮上只留 WINDOWS + 状态点（2026-12-09 第 5 轮：后面的「分屏」小字多余）。
//     原来的「点 chip 收起 / 展开」仍然作废。"""),
])

# ── 2) 分屏设置：pinned（用户手选过版式）+ 智能版式（窗数决定格数）──────────
patch(base + 'components/cockpit/state/cockpit-state.ts', [
    ("""  /** 当前版式。 */""",
     """  /** 版式是不是用户手选的（false = 跟随窗数自动切：2→2v / 3→3l / 4→4g）。 */
  pinned: boolean
  /** 当前版式。 */"""),
])
