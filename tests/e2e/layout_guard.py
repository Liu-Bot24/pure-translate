"""Check fallback against layout regressions, not only against missing translations."""
import run_e2e as e

PAGE = """<!doctype html><meta charset="utf-8"><html lang="en">
<style>
  main{font:20px/28px sans-serif;width:320px}
  .min{width:min-content}
  .clip{width:145px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .limit{width:145px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:1;overflow:hidden}
  #wrapper{height:28px;overflow:hidden;width:145px}
  #narrow{width:150px}
  #resize{width:310px;white-space:nowrap;overflow:hidden}
  #panel{width:310px;white-space:nowrap;overflow:hidden}
  @media(max-width:600px){#resize{width:130px}}
</style><body><main>
<p id="tiny" class="min">Internationalization</p>
<p id="cut" class="clip">Latest news</p>
<p id="limited" class="limit">Local news</p>
<div id="wrapper"><div id="inside">Other news</div></div>
<p id="narrow">A normal narrow paragraph should still allow natural line breaks.</p>
<p id="resize">Top stories</p>
<p id="panel">New stories</p>
<p id="ok">Good morning</p>
</main></body></html>"""


def group_layout_guard(env):
    e.PAGES["/layout-guard"] = PAGE
    env.settings(displayMode="translationOnly", smartContext={"enabled": False}, translateTitle=False)
    page = env.open("/layout-guard", 1050, 900)
    page.evaluate("window.original=document.querySelector('main').cloneNode(true)")
    mark = len(e.requests_log)
    env.set_active(page, True)
    page.wait_for_function("document.getElementById('ok').textContent.includes('早上好')")
    page.wait_for_timeout(400)
    e.check("正常的窄段落可以自然折行", page.locator("#narrow").text_content() == LONG and page.locator("#narrow").is_visible())
    for key in ["tiny", "cut", "limited", "inside"]:
        e.check(f"出现单字竖列或新增裁切时恢复原文 #{key}", page.evaluate(
            "id=>document.getElementById(id).isEqualNode(original.querySelector('#'+id))", key))
    e.check("视口变窄前显示行内译文", page.locator("#resize").text_content() == '新闻头条今日重点新闻')
    page.eval_on_selector("#panel", "p=>p.style.width='125px'")
    page.wait_for_timeout(420)
    e.check("网页在窗口宽度不变时压窄容器也能撤销",page.locator("#panel").text_content() == 'New stories')
    page.set_viewport_size({"width": 500, "height": 900})
    page.wait_for_timeout(550)
    e.check("缩放后新增裁切会撤销", page.locator("#resize").text_content() == 'Top stories')
    popup = env.popup(page)
    popup.locator("#open-reader").click(timeout=4000)
    popup.wait_for_selector(".reading-item", timeout=4000)
    rows = popup.locator(".reading-item")
    e.check("弹窗按网页顺序单独列出 6 段译文", rows.count() == 6 and
            rows.first.locator(".reading-source").text_content() == "Internationalization" and
            rows.first.locator(".reading-text").text_content() == LONG)
    popup.locator("#close-reader").click()
    popup.locator("#open-reader").click()
    page.evaluate("document.body.style.minHeight='3000px'; window.scrollTo(0,1600)")
    page.wait_for_function("window.scrollY > 1000")
    popup.locator(".reading-item button").first.click()
    page.wait_for_function("window.scrollY < 20", timeout=3000)
    e.check("定位回到正确的原段", page.locator("#tiny").bounding_box()["y"] < 50)
    if not popup.is_closed():
        popup.close()
    page.bring_to_front()
    before = len(e.translate_requests(mark))
    page.eval_on_selector("#panel", "p=>p.removeAttribute('style')")
    page.wait_for_timeout(520)
    e.check("扩宽后恢复能放下的译文，仍狭窄的段落保持原文",
            page.locator("#panel").text_content() == REPLIES["New stories"]
            and page.locator("#resize").text_content() == 'Top stories')
    env.patch(displayMode="bilingual")
    page.wait_for_selector("#ok pttranslation", timeout=4000)
    env.patch(displayMode="translationOnly")
    page.wait_for_function("document.getElementById('ok').textContent==='早上好'")
    page.wait_for_timeout(450)
    e.check("切换与排版保护未产生额外请求", before==len(e.translate_requests(mark)))
    env.set_active(page, False)
    page.wait_for_function("document.querySelector('main').isEqualNode(original)", timeout=4000)
    e.check("撤销后不留展示标记或独立译文", not env.state(page).get('separate'))
    page.close()


LONG = "模型上半年在全球的使用趋势与变化"
REPLIES = {**dict.fromkeys(["Internationalization", "Latest news", "Local news", "Other news",
                            "A normal narrow paragraph should still allow natural line breaks."], LONG),
           "Top stories": "新闻头条今日重点新闻", "New stories": "今日头条焦点最新消息", "Good morning": "早上好"}
