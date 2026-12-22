"""Attribute-only menu updates, including paragraph boundaries around inline wrappers."""
import run_e2e


PAGE = """<!doctype html><html lang="en"><meta charset="utf-8">
<style>
  [aria-hidden=true] { opacity: 0; pointer-events: none }
  #reveal[data-state=closed] { visibility: hidden }
</style>
<nav><div id="nav" aria-hidden="true">Navigation only</div></nav>
<main>
  <div id="sentence">Before <span id="wrapper">start <span id="menu" aria-hidden="true"><span id="choice"
    style="display:block">Select item</span></span> finish</span> after</div>
  <section id="panel" aria-hidden="true"><p id="row">Hidden draft</p>
    <div id="nested" aria-hidden="true">Nested item</div></section>
  <p id="reveal" data-state="closed">Visible later</p>
  <p id="stable">Permanent text</p>
</main></html>"""


def group_aria_review(env):
    print("== aria-hidden 菜单的反复开合与周围段落")
    run_e2e.PAGES["/aria-review"] = PAGE
    for mode in ("bilingual", "translationOnly"):
        env.settings(smartContext={"enabled": False}, translateTitle=False, displayMode=mode)
        page = env.open("/aria-review")
        mark = len(run_e2e.requests_log)

        def check(name, ok):
            run_e2e.check(f"{mode}，{name}", ok)

        def settle(condition):
            page.wait_for_function(f"() => ({condition}) && !document.querySelector('pt-spinner')", timeout=8000)

        def hidden():
            return page.evaluate("""[...document.querySelectorAll('#menu,#panel,#nav')].every(el =>
                !el.textContent.includes('译:') && !el.querySelector('pt-translation'))""")

        env.set_active(page, True)
        def closed_sentence():
            if mode == 'bilingual':
                return run_e2e.count(page, "#sentence pt-translation") == 1
            return page.locator('#sentence').text_content() == 'Before start Select item finish after' and env.state(page)['separate'] == 1

        def split_sentence(selector):
            if mode == 'bilingual':
                return run_e2e.count(page, selector + " > pt-translation") == 2
            return page.eval_on_selector(selector,"el => [el.firstChild,el.lastChild].every(t=>t.data?.includes('译:'))")

        settle("document.querySelector('#stable').textContent.includes('译:')")
        check("初始隐藏的选项不翻译，周围文字连成一段", hidden() and closed_sentence())
        page.evaluate("""() => {
            document.querySelector('#nav').removeAttribute('aria-hidden');
            document.querySelector('#row').textContent = 'Edited draft';
            document.querySelector('#panel').insertAdjacentHTML('beforeend', '<p>Another draft</p>');
            document.querySelector('#reveal').dataset.state = 'open';
        }""")
        settle("document.querySelector('#reveal').textContent.includes('译:')")
        sent = [t for r in run_e2e.translate_requests(mark) for t in r["texts"]]
        check("隐藏时修改、增加文字不发请求，正文外导航仍跳过，原 visibility 监听有效",
              hidden() and not any("draft" in t or "Navigation only" in t for t in sent))

        for turn in range(2):
            if turn == 1:
                # Some menus release visibility only at the end of their opening transition.
                page.evaluate("document.querySelector('#menu').style.visibility = 'hidden'")
            page.evaluate("""() => {
                document.querySelector('#panel').removeAttribute('aria-hidden');
                document.querySelector('#menu').setAttribute('aria-hidden', 'false');
            }""")
            if turn == 1:
                settle("document.querySelector('#row').textContent.includes('译:')")
                check("动画期间选项仍不翻译", '译:' not in page.locator("#menu").text_content())
                page.evaluate("document.querySelector('#menu').removeAttribute('style')")
            settle("""document.querySelector('#row').textContent.includes('译:') &&
                document.querySelector('#choice').textContent.includes('译:')""")
            check("展开后父句拆开，行内容器和选项可见，嵌套隐藏项保持原状",
                  split_sentence("#sentence") and split_sentence("#wrapper")
                  and page.locator("#choice pt-translation" if mode == "bilingual" else "#choice").is_visible()
                  and '译:' not in page.locator("#nested").text_content())
            expected = "Edited draft" if turn == 0 else "Recent draft"
            check("展开采用当前源文本", page.locator("#row pt-translation" if mode == "bilingual" else "#row").text_content() == "译:" + expected)
            page.evaluate("""() => {
                for (const id of ['panel', 'menu']) document.getElementById(id).setAttribute('aria-hidden', 'true');
            }""")
            settle("!document.querySelector('#wrapper pt-translation, #panel pt-translation') && !document.querySelector('#row').textContent.includes('译:')")
            check("收起后恢复一段，不留选项译文", hidden() and closed_sentence())
            if turn == 0:
                page.evaluate("document.querySelector('#row').textContent = 'Recent draft'")

        env.set_active(page, False)
        settle("!document.querySelector('pt-translation') && document.querySelector('#stable').textContent==='Permanent text'")
        check("还原保留页面的新文字，清除所有折叠标记", not run_e2e.count(page, "[data-pt-only]")
              and page.locator("#row").text_content() == "Recent draft"
              and page.locator("#sentence").text_content() == "Before start Select item finish after")
        page.close()
