"""Exercise real links and formatting with exact, reordered, missing and invalid model tags."""
import run_e2e as e

PAGE = """<!doctype html><html lang="en"><meta charset="utf-8">
<style>main>* {font:20px/28px sans-serif;max-width:47ch;margin:8px 0} a{color:blue}</style>
<main>
 <p id="action">Read <a id="original" href="#doc">chapter one</a> before continuing.</p>
 <div id="nested">Start <b>with <i>fresh</i> fruit</b> today.</div>
 <h2 id="envelope"><strong>Island guide</strong></h2>
 <div id="code">Use <code>npm test</code> for testing.</div>
 <p id="break">First line<br>Second line</p>
 <p id="swapped">Try <a href="#a">marina</a> then <a href="#b">pier</a> today.</p>
 <p id="missing">Open <a href="#c">city map</a> now.</p>
 <p id="unexpected">Go <b>west</b> today.</p>
 <p id="extra">Travel <i>south</i> first.</p>
 <p id="adjacent"></p>
 <p id="footer">End of the document.</p>
</main><script>document.getElementById('adjacent').append('This is ','split text.');</script></html>"""

REPLIES = {
    "Read <g1>chapter one</g1> before continuing.": "请先阅读<g1>第一章</g1>再继续。",
    "Start <g1>with <g2>fresh</g2> fruit</g1> today.": "今天<g1>从<g2>新鲜</g2>水果</g1>开始。",
    "Island guide": "海岛指南",
    "Use <x1/> for testing.": "使用<x1/>进行测试。",
    "First line\nSecond line": "第一行\n第二行",
    "Try <g1>marina</g1> then <g2>pier</g2> today.": "今日到<g2>码头</g2>和<g1>游艇港</g1>游玩。",
    "Open <g1>city map</g1> now.": "立即打开城市地图。",
    "Go <g1>west</g1> today.": "去<g1>西边</g1><g1>东边</g1>。",
    "Travel <g1>south</g1> first.": "先去<g1>南方</g2>旅行。",
    "This is split text.": "拆开的文字。",
}


def group_rich(env):
    print("== 富文本回填与操作保护")
    e.PAGES['/rich'] = PAGE
    env.settings(displayMode='translationOnly', translateTitle=False, smartContext={'enabled': False})
    page = env.open('/rich', 1200, 1100)
    page.evaluate("""() => {
        window.snapshot = document.querySelector('main').cloneNode(true);
        window.link = document.getElementById('original');
        window.hits = 0;
        link.addEventListener('click',ev=>{ev.preventDefault();hits++});
    }""")
    env.set_active(page, True)
    page.wait_for_function("document.getElementById('footer').textContent.includes('译:') && !document.querySelector('pt-spinner')", timeout=6000)
    page.wait_for_timeout(350)
    e.check("只改文字，保留链接身份、地址和唯一点击目标", page.evaluate("""() =>
        document.querySelectorAll('#action a').length===1 && document.querySelector('#action a')===link &&
        link.textContent==='第一章' && link.getAttribute('href')==='#doc' &&
        document.getElementById('action').textContent==='请先阅读第一章再继续。'"""))
    for key, text in [('nested', '今天从新鲜水果开始。'), ('envelope', '海岛指南'), ('code', '使用npm test进行测试。')]:
        e.check(f"保留样式和原子内容 #{key}", page.locator('#'+key).text_content()==text)
    e.check("保留显式换行", page.locator('#break').inner_text()=="第一行\n第二行")
    for key in ('swapped', 'missing', 'unexpected', 'extra', 'adjacent'):
        e.check(f"不安全的映射保留网页原文 #{key}", page.evaluate(
            "id=>document.getElementById(id).isEqualNode(snapshot.querySelector('#'+id))",key))
    if page.locator('#action a').count()==1:
        page.locator('#action a').click(timeout=2500)
    e.check("原绑定事件只响应一次",page.evaluate("hits===1"))
    e.check("无法对应的段落进入独立译文列表", env.state(page)['separate']==5, str(env.state(page)['separate']))
    mark = len(e.requests_log)
    page.evaluate("link.setAttribute('href','#other');snapshot.querySelector('a').setAttribute('href','#other')")
    page.wait_for_timeout(550)
    e.check("链接只改目标时原位译文与新目标兼容", page.evaluate(
        "link===document.querySelector('#action a') && link.textContent==='第一章' && link.hash==='#other'"))
    env.patch(displayMode='bilingual')
    page.wait_for_selector("#action pt-translation",timeout=4000)
    e.check("双语中的链接使用新目标",page.locator("#action pt-translation a").get_attribute('href')=='#other')
    e.check("链接只换地址不额外请求", not e.translate_requests(mark))
    env.patch(displayMode='translationOnly')
    page.wait_for_function("!document.querySelector('#action pt-translation')",timeout=4500)
    env.set_active(page,False)
    page.wait_for_function("document.getElementById('footer').textContent==='End of the document.'",timeout=5000)
    e.check("富文本完整还原且未替换原链接",page.evaluate("""() =>
        document.querySelector('main').isEqualNode(snapshot) && link===document.querySelector('#original')"""))
    page.close()
