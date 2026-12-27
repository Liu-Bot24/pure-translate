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


def paragraph_emphasis(env):
    from normal_content import reading
    from social_input import wait_for
    # The final stop may land on either side of an otherwise intact emphasis.
    cases=[
      ('inside','Read the <strong>full story.</strong>','Read the <g1>full story.</g1>','请阅读<g1>完整故事</g1>。'),
      ('outside','Open the <em>new album</em>!','Open the <g1>new album</g1>!','打开<g1>新相册！</g1>'),
      ('intact','Study this <b>short poem.</b>','Study this <g1>short poem.</g1>','请看<g1>这首短诗。</g1>'),
      ('plain','Bring your <strong>field guide.</strong>','Bring your <g1>field guide.</g1>','请带上野外指南。'),
      ('link','Read the <a href="#keep">rules.</a>','Read the <g1>rules.</g1>','请阅读<g1>规则</g1>。'),
      ('command','Select the <b tabindex="0">right file.</b>','Select the <g1>right file.</g1>','请选择<g1>正确文件</g1>。'),
      ('marked','Check your <b>return date.</b>','Check your <g1>return date.</g1>','请检查<g1>日期</g2>。'),
      ('amount','Save money on <strong>20 tickets.</strong>','Save money on <g1>20 tickets.</g1>','节省两张票的钱。'),
      ('amountShift','There are <b>25 tickets.</b>','There are <g1>25 tickets.</g1>','还剩<g1>50 张票</g1>。')]
    e.PAGES['/emphasis']='<!doctype html><main><article>'+''.join(f'<p id="{k}">{body}</p>' for k,body,_,_ in cases)+'</article></main>'
    e.mock_replies.update({key:reply for _,_,key,reply in cases})
    env.settings(displayMode='translationOnly',translateTitle=False,smartContext={'enabled':False})
    p=env.open('/emphasis')
    try:
        p.evaluate("""()=>{window.snapshot=document.querySelector('article').cloneNode(true)
          window.savedNodes=Array.from(document.querySelectorAll('article p')).map(p=>[p.firstChild,p.querySelector('*')])
        }""")
        env.set_active(p,True)
        assert wait_for(p,lambda:env.state(p)['done']==len(cases)-2 and env.state(p)['failed']==2,5000)
        p.wait_for_timeout(510)
        e.check('sentence period stays with the original emphasis',p.locator('#inside').inner_text()=='请阅读完整故事。'
                and p.locator('#inside strong').text_content()=='完整故事。')
        e.check('exclamation returns to the original trailing text node',p.locator('#outside').inner_text()=='打开新相册！'
                and p.locator('#outside em').text_content()=='新相册')
        e.check('already matching emphasis is left alone',p.locator('#intact b').text_content()=='这首短诗。')
        e.check('unmarked prose is readable in the paragraph and retains the original emphasis',
                p.locator('#plain pttranslation').all_text_contents()==['请带上野外指南。'] and
                p.locator('#plain strong').text_content()=='field guide.')
        entries=reading(env,p)
        e.check('links, controls, malformed tags and changed amounts stay protected',
                all(p.locator('#'+k).inner_html()==body for k,body,_,_ in cases[4:]) and
                {r['source'] for r in entries}=={'Read the rules.', 'Select the right file.', 'Check your return date.'}
                and len(entries)==3 and bool(env.state(p)['lastError']), str(len(entries)))
        mark=len(e.requests_log)
        env.patch(displayMode='bilingual')
        e.check('bilingual renders once',wait_for(p,lambda:p.locator('#inside pttranslation').count()==1 and
                p.locator('#plain pttranslation').count()==1))
        env.patch(displayMode='translationOnly')
        e.check('switching back avoids repeated requests',wait_for(p,lambda:p.locator('#inside').inner_text()=='请阅读完整故事。')
                and not e.translate_requests(mark))
        env.set_active(p,False)
        e.check('original paragraph and node identities restored',
                wait_for(p,lambda:p.evaluate("""()=>document.querySelector('article').isEqualNode(snapshot) &&
                Array.from(document.querySelectorAll('article p')).every((n,i)=>
                  n.firstChild===savedNodes[i][0] && n.querySelector('*')===savedNodes[i][1])""")))
    finally:
        p.close()
        for _,_,key,_ in cases:
            e.mock_replies.pop(key,None)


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
    page.wait_for_function("document.getElementById('footer').textContent.includes('译:') && !document.querySelector('ptspinner')", timeout=6000)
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
    page.wait_for_selector("#action pttranslation",timeout=4000)
    e.check("双语中的链接使用新目标",page.locator("#action pttranslation a").get_attribute('href')=='#other')
    e.check("链接只换地址不额外请求", not e.translate_requests(mark))
    env.patch(displayMode='translationOnly')
    page.wait_for_function("!document.querySelector('#action pttranslation')",timeout=4500)
    env.set_active(page,False)
    page.wait_for_function("document.getElementById('footer').textContent==='End of the document.'",timeout=5000)
    e.check("富文本完整还原且未替换原链接",page.evaluate("""() =>
        document.querySelector('main').isEqualNode(snapshot) && link===document.querySelector('#original')"""))
    page.close()
    paragraph_emphasis(env)
