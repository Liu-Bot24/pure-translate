"""Check text runs, not just the single box returned for a block-level flex/grid item."""
import run_e2e


# The loopback model echoes the first 12 characters. Use a Han prefix to exercise
# real line breaks between ideographs rather than just wrapping at spaces.
PAGE = """<!doctype html><html lang="en"><meta charset="utf-8"><title>Headings</title>
<style>
  h1,h2,h3 { margin: 0 0 6px; font: 18px/1.4 sans-serif }
  h1 { display: flex }
  h2 { display: grid; grid-template-columns: 20px 1fr; gap: 6px }
  #grid-auto { grid-template-columns: auto 1fr }
  #clip { height: 24px; overflow: hidden }
  #reverse { flex-direction: row-reverse }
  #pseudo::before { content: '+' }
  #placed svg { grid-column: 2 }
  #gradient { background: linear-gradient(red, blue) text; -webkit-text-fill-color: transparent }
  a { color: blue }
</style>
<main>
  <h1 id="row">测试标题在窄屏上能否自然换行. The harbour bridge closes for repairs this week.</h1>
  <h2 id="grid"><svg width="20" height="20" aria-hidden="true"></svg>图标后的标题应当占用整行空间. Boats return to the harbour before the storm.</h2>
  <h2 id="grid-short"><svg width="20" height="20"></svg>Settings</h2>
  <h2 id="grid-auto"><svg width="20" height="20"></svg>Preferences</h2>
  <h3 id="gradient"><a href="#details">See the harbour details</a></h3>
  <h1 id="short">Welcome</h1>
  <h1 id="siblings">Available departure times today<span>Later</span></h1>
  <h1 id="clip">The entrance closes after sunset</h1>
  <h1 id="reverse">A list of upcoming maintenance dates</h1>
  <h1 id="pseudo">Additional travel details for visitors</h1>
  <h2 id="placed"><svg width="20" height="20"></svg>Dates of previous harbour closures</h2>
</main></html>"""


def group_layout_review(env):
    print("== 双语标题排版")
    check = run_e2e.check
    run_e2e.PAGES["/layout-review"] = PAGE
    env.settings(smartContext={"enabled": False}, translateTitle=False, targetLang="fr",
                 displayMode="bilingual", translationColor="#196428")
    page = env.open("/layout-review", 390, 1100)
    page.evaluate("window.original = document.querySelector('main').cloneNode(true)")
    delay = run_e2e.delays["translate"]
    try:
        run_e2e.delays["translate"] = 0.7
        env.set_active(page, True)
        page.wait_for_selector("#row pt-spinner", timeout=4000)
        check("等待翻译时不切换标题布局", page.evaluate("""() =>
            getComputedStyle(document.querySelector('#row')).flexWrap === 'nowrap' &&
            !document.querySelector('[data-pt-row]')"""))
    finally:
        run_e2e.delays["translate"] = delay
    page.wait_for_function("""() => [...document.querySelectorAll('main > *')].every(h =>
        h.querySelector(':scope > pt-translation')?.textContent) && !document.querySelector('pt-spinner')""", timeout=8000)

    def check_rows(width):
        page.set_viewport_size({"width": width, "height": 1100})
        for selector in ("#row", "#grid", "#grid-short", "#grid-auto"):
            visible = page.eval_on_selector(selector, """host => {
                const box = host.getBoundingClientRect();
                const output = host.querySelector('pt-translation');
                const source = [...host.childNodes].find(n => n.nodeType === Node.TEXT_NODE);
                const range = document.createRange();
                range.selectNodeContents(source);
                const original = range.getBoundingClientRect();
                // An auto-sized icon track can expand to fit a translation and displace the original heading.
                const icon = host.querySelector('svg');
                if (icon && Math.abs(original.left - icon.getBoundingClientRect().right - 6) > 1) return false;
                range.selectNodeContents(output);
                const lines = [...range.getClientRects()].filter(r => r.width > 1);
                return lines.length > 0 && new Set(lines.map(r => Math.round(r.top))).size <= 2 &&
                    lines.every(r => r.top >= original.bottom && r.bottom <= box.bottom + 1 &&
                        r.left >= box.left - 1 && r.right <= box.right + 1) &&
                    host.scrollWidth <= host.clientWidth + 1;
            }""")
            check(f"{width}px 宽时 {selector} 译文另起一行，文字在标题内自然折行", visible)

    check_rows(390)
    check_rows(245)
    check("Flex 短标签、多个子项、限高、逆序、伪元素及手动定位的标题保留原布局",
          page.evaluate("""() => [...document.querySelectorAll('h1:not(#row), #placed')].every(h =>
              getComputedStyle(h).flexWrap === 'nowrap' && !h.querySelector('[data-pt-row]'))"""))
    check("自定义译文色可覆盖宿主透明填充，同时保留内嵌链接色",
          page.eval_on_selector("#gradient pt-translation", """t =>
              getComputedStyle(t).webkitTextFillColor === 'rgb(25, 100, 40)' &&
              getComputedStyle(t.querySelector('a')).webkitTextFillColor === 'rgb(0, 0, 255)'"""))

    env.patch(displayMode="translationOnly")
    page.wait_for_function("document.querySelector('#row').firstChild.data.startsWith('译:')", timeout=4000)
    check("仅译文模式下无需新增行，网格中的图标与译文仍并排",
          page.eval_on_selector("#grid", """h => {
              const icon = h.querySelector('svg').getBoundingClientRect();
              const range=document.createRange();range.selectNodeContents(h.lastChild);
              const t = range.getBoundingClientRect();
              return h.lastChild.data?.startsWith('译:') && !document.querySelector('[data-pt-row]') && icon.width === 20 &&
                  t.left >= icon.right && t.top < icon.bottom && t.right <= h.getBoundingClientRect().right + 1;
          }"""))
    env.patch(displayMode="bilingual", displayStyle="card", fontScale=125)
    page.wait_for_selector('#row pt-translation[data-pt-style="card"]', timeout=4000)
    check_rows(360)
    check("页面插入新子项时立即停止强制换行", page.evaluate("""() => {
        const row = document.querySelector('#row');
        const badge = document.createElement('span');
        badge.textContent = 'Update';
        row.append(badge);
        const wrap = getComputedStyle(row).flexWrap;
        badge.remove();
        return wrap === 'nowrap';
    }"""))
    env.set_active(page, False)
    page.wait_for_selector("pt-translation", state="detached", timeout=4000)
    check("切换样式并还原后，标题的结构、属性与换行规则恢复",
          page.evaluate("""() => original.isEqualNode(document.querySelector('main')) &&
              getComputedStyle(document.querySelector('#row')).flexWrap === 'nowrap'"""))
    page.close()
    check_paragraph_width(env)


def check_paragraph_width(env):
    """A ch limit follows the font of the paragraph, not the inserted translation."""
    run_e2e.PAGES["/measure-review"] = """<!doctype html><html lang="en"><meta charset="utf-8">
    <style>
      #intro { font: 26px/1.4 sans-serif; max-width: 47ch; }
      @media (max-width: 800px) { #intro { font-size: 18px; max-width: 29ch; } }
    </style>
    <main><p id="intro">2026 全球趋势观察报告 Looks at how developers use models around the world.</p>
    <p id="normal">A regular paragraph without a width constraint.</p>
    <p id="rich" style="max-width: 440px;">More <a href="#ref">information</a> here</p></main>"""
    env.settings(smartContext={"enabled": False}, translateTitle=False, targetLang="fr",
                 displayMode="translationOnly", displayStyle="border")
    page = env.open("/measure-review", 1400, 900)
    page.evaluate("window.original = document.querySelector('main').cloneNode(true)")

    def widths():
        return page.eval_on_selector("#intro", """p => {
            const t = p.querySelector('pt-translation');
            const r = document.createRange();
            r.selectNodeContents(t || p);
            const lines = new Set([...r.getClientRects()].filter(x => x.width > 0).map(x => Math.round(x.top)));
            return [p.clientWidth, p.scrollWidth, lines.size, getComputedStyle(p).fontSize];
        }""")

    sizes = {}
    for w in (680, 1400):
        page.set_viewport_size({"width": w, "height": 900})
        sizes[w] = widths()
    env.set_active(page, True)
    page.wait_for_function("document.querySelector('#intro').firstChild.data.startsWith('译:') && !document.querySelector('pt-spinner')")
    for w in (1400, 680, 1400):
        page.set_viewport_size({"width": w, "height": 900})
        actual = widths()
        run_e2e.check(f"仅译文时 {w}px 窗口内 47ch / 29ch 段落保持原宽、没有逐字换行",
                      actual[0] == sizes[w][0] and actual[1] <= actual[0] + 1 and 1 <= actual[2] <= 2,
                      f"width/scroll/lines/font={actual}, original={sizes[w]}")
    run_e2e.check("无宽度限制的普通段落原位显示一份译文和左侧线条",
                  page.eval_on_selector("#normal", "p => p.firstChild.data.startsWith('译:A regular') && getComputedStyle(p).boxShadow!=='none'"))
    run_e2e.check("含链接的段落保留原文和链接",
                  page.eval_on_selector("#rich", "p => p.firstChild.data === 'More ' && p.querySelector('a').textContent === 'information'"))
    env.patch(displayMode="bilingual")
    page.wait_for_selector("#normal pt-translation")
    run_e2e.check("双语模式下段落原文与译文均存在",
                  page.eval_on_selector("#intro", "p => !!p.firstChild.data && !!p.querySelector('pt-translation')"))
    env.patch(displayMode="translationOnly", fontScale=125)
    page.wait_for_selector("#normal pt-translation", state="detached")
    run_e2e.check("普通正文应用 125% 字号", page.eval_on_selector("#normal","p=>getComputedStyle(p).fontSize==='20px'"))
    run_e2e.check("放大译文字号不改变原文容器宽度", widths()[0] == sizes[1400][0])
    page.evaluate("""() => {
        const source = document.querySelector('#intro');
        const clone = source.cloneNode(true);
        clone.id = 'copied';
        clone.firstChild.data = 'New label for this copy';
        document.body.appendChild(clone);
        source.firstChild.data = 'Updated content on this page';
        original.querySelector('#intro').firstChild.data = source.firstChild.data;
    }""")
    page.wait_for_function("""() => document.querySelector('#intro').textContent.startsWith('译:Updated') &&
        document.querySelector('#copied').textContent.startsWith('译:New label')""", timeout=6000)
    run_e2e.check("更新段落和改名副本都只显示一份新译文",
                  page.evaluate("[intro,copied].every(p=>p.childNodes.length===1 && p.textContent.split('译:').length===2)"))
    env.set_active(page, False)
    page.wait_for_function("document.getElementById('intro').textContent.startsWith('Updated')")
    run_e2e.check("还原后原始结构和页面后改写的文字保持不变",
                  page.evaluate("original.isEqualNode(document.querySelector('main'))") and
                  page.locator("#copied").text_content() == "New label for this copy")
    page.close()
