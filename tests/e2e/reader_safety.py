"""Offline regression checks for protected text, projection, and reader fallbacks."""
from pathlib import Path
import sys

import run_e2e as e
from cross_site import config, local, sent
from local_browser import local_browser
from menu_labels import projected
from normal_content import reading
from social_input import wait_for


def start(env, p):
    mark = len(e.requests_log)
    env.set_active(p, True)
    assert wait_for(p, lambda: env.state(p)['done'] > 0, 4800)
    p.wait_for_timeout(600)
    return sent(mark)


def inputs(env, mode, scope):
    config(env, displayMode=mode, selectionMode='off', rules=[])
    env.patch(range=scope)
    p = local(env, 'fields.example', """
    <main>
      <input type=search value="NativeProbe"><textarea>PrivateMemo</textarea>
      <div contenteditable=true>EditorialProbe</div>
      <div role="textbox">TextboxProbe</div>
      <div role=searchbox tabindex=0 id=query></div>
      <div role="SEARCHBOX textbox"><span>NestedProbe</span></div>
      <div role=spinbutton tabindex=0>QuantityProbe</div>
      <div role=combobox tabindex=0 aria-autocomplete=list>AutocompleteProbe</div>
      <div role=combobox aria-expanded=false><button>Choose a country</button></div>
      <div role=combobox aria-readonly=true><span>Search countries</span></div>
      <div role=combobox><div role=listbox><span role=option>Local parks</span></div></div>
      <div role=combobox tabindex=0 id=clearable><span></span><button>Clear search</button></div>
      <div role=combobox tabindex=0 id=suggest><span></span><div role=listbox hidden>Results</div></div>
      <div id=original>Read latest updates.</div>
      <x-query><template shadowrootmode=open><div role=searchbox><slot></slot></div></template>
        <span>ProjectedProbe</span></x-query>
    </main><script>query.onkeydown = ev => {
      if(ev.key.length===1){query.textContent+=ev.key;ev.preventDefault()}
    }
    for(const field of [clearable,suggest]) field.onkeydown=ev=>{
      if(ev.key.length===1){field.firstElementChild.textContent+=ev.key;ev.preventDefault()}
    }</script>""")
    try:
        for selector in ('#clearable','#suggest'):
            p.locator(selector).press_sequentially('WidgetProbe phrase',delay=2)
        p.locator('#query').press_sequentially('Sample flower query', delay=3)
        p.locator('#original').click()
        e.mock_replies.update({'Read latest updates.': '阅读最新消息。', 'Choose a country': '选择国家'})
        requests = start(env, p)
        label = mode + '/' + scope
        e.check(label + ' search drafts and textbox-like widgets are not page prose',
                not any('Probe' in t or 'PrivateMemo' in t or 'flower query' in t for t in requests)
                and p.locator('#query').text_content() == 'Sample flower query')
        e.check(label + ' clear buttons and suggestion lists do not expose a draft',
                all(p.locator(selector+' span').inner_text()=='WidgetProbe phrase' for selector in ('#clearable','#suggest'))
                and not any('WidgetProbe' in t for t in requests) and 'WidgetProbe' not in str(reading(env,p)))
        e.check(label + ' keep normal prose, read-only choices and select-only combobox actions',
                {'Read latest updates.', 'Choose a country','Search countries','Local parks'} <= set(requests))
        p.evaluate("original.setAttribute('role','searchbox')")
        e.check(label + ' acquiring a search role withdraws old translations',
                wait_for(p, lambda: p.locator('#original').text_content() == 'Read latest updates.'))
    finally:
        p.close()


def prose(env):
    config(env, displayMode='translationOnly', selectionMode='off', rules=[])
    cases = [
        ('regular', 'Read the <strong>full article.</strong>', 'Read the <g1>full article.</g1>',
         '请阅读<g1>完整文章</g1>。', '请阅读完整文章。'),
        ('css', 'Explore <b class="key">the park.</b>', 'Explore <g1>the park.</g1>',
         '探索<g1>公园</g1> 。', '探索公园。'),
        ('safe', 'Find the <em>harbour.</em>', 'Find the <g1>harbour.</g1>', '找到港口。', '找到港口。'),
        ('command', 'Read <strong tabindex=0>the timetable.</strong>', 'Read <g1>the timetable.</g1>',
         '阅读<g1>时刻表</g1>。', None),
        ('interactive', 'Try the <em onclick="void 0">live demo.</em>', 'Try the <g1>live demo.</g1>',
         '体验演示。', None),
        ('jump', 'See this <a href="#visit">new guide.</a>', 'See this <g1>new guide.</g1>',
         '查看<g1>新指南</g1>。', None),
        ('title', 'Visit the <strong>museum.</strong>', 'Visit the <g1>museum.</g1>',
         '参观<g1>博物馆</g1>，了解历史。', None),
    ]
    e.mock_replies.update({src: dst for _, _, src, dst, _ in cases})
    html = '<main role="main"><article role="article">' + ''.join(
        f'<p id="{name}">{body}</p>' for name, body, *_ in cases) + '</article></main>'
    p = local(env, 'prose.example', html)
    try:
        p.evaluate('window.copy=document.querySelector("main").cloneNode(true)')
        requests = start(env, p)
        assert set(requests) == {src for _, _, src, _, _ in cases}
        items = {r['source'] for r in reading(env, p)}
        for name, _, _, _, expected in cases:
            node = p.locator('#' + name)
            if expected:
                e.check('passive prose stays readable ' + name, expected in node.inner_text()
                        and node.evaluate('n=>copy.querySelector("#"+n.id).textContent') not in items)
            else:
                e.check('no guessing command/link or extra clause ' + name, node.inner_text() in items
                        and node.evaluate('n=>n.isEqualNode(copy.querySelector("#"+n.id))'))
        env.set_active(p, False)
        e.check('prose restores without losing emphasis or links',
                wait_for(p, lambda: p.evaluate('copy.isEqualNode(document.querySelector("main"))')))
    finally:
        p.close()


def integrity(env):
    config(env, displayMode='translationOnly', selectionMode='off', rules=[])
    e.mock_replies.update({
        'There are <g1>26 tickets.</g1>': '还剩<g1>50 张票</g1>。',
        'There are <g1>28 seats.</g1>': '还有<g1>82 个座位。</g1>',
        'We have <g1>27 passes.</g1>': '有57张通票。',
        'Run <x1/> before continuing.': '请先运行，再继续。',
        'Use <x1/> for silence.': '请用<x1/>和<x1/>静音。',
        'Press <x1/> to proceed.': '按<x9/>继续。',
        'Run <x1/> again.': '再次运行<x1/>。',
        'Let <x1/> hold.': '假设<x1/>成立，继续推导。',
        'Use <g1> tag here.': '在这里使用 <g1> 标记。',
        'Discount 50%': '折扣为50％',
        'Balance $90': '余额 $900',
    })
    p = local(env, 'numbers.example', """
    <main><p>There are <b>26 tickets.</b></p><p>There are <b>28 seats.</b></p>
      <p>We have <b>27 passes.</b></p>
      <p id=retry>Run <code>npm test</code> before continuing.</p>
      <p>Use <code>--quiet</code> for silence.</p>
      <p>Press <code>Enter</code> to proceed.</p>
      <p id=ok>Run <code>check<span hidden>HiddenToken</span></code> again.</p>
      <p style="width:80px;white-space:nowrap;overflow:hidden">Let <math><mi>x</mi><mo>+</mo><mi>y</mi></math> hold.</p>
      <p id=literal>Use &lt;g1&gt; tag here.</p><p>Discount <!-- -->50%</p>
      <p>Balance <!-- -->$90</p></main>""")
    try:
        requests = start(env, p)
        e.check('verbatim tokens do not enter the translation request',
                all(w not in str(requests) for w in ('npm test', 'HiddenToken', '--quiet', 'Enter')))
        for mode in ['translationOnly', 'bilingual']:
            if mode == 'bilingual':
                env.patch(displayMode=mode)
                p.wait_for_timeout(650)
            entries = reading(env, p)
            text = p.locator('main').inner_text() + '\n' + '\n'.join(r['translation'] for r in entries)
            e.check(mode + ' no incorrect marked count or multiplied amount',
                    all(word not in text for word in ('50 张票', '82 个座位', '57张', '900')))
            e.check(mode + ' do not present missing, duplicated or invented code as complete',
                    all(word not in text for word in ('请先运行，再继续。', '--quiet和--quiet', '按继续。', '按<x9/>')))
            e.check(mode + ' safe code remains usable, hidden words stay hidden',
                    '再次运行check。' in text and 'HiddenToken' not in str(entries) + text)
            e.check(mode + ' equivalent full-width percent accepted', '折扣为50％' in text)
            e.check(mode + ' literal token stays literal', '在这里使用 <g1> 标记。' in text)
            formula = [r for r in entries if r['source'].startswith('Let ')]
            e.check(mode + ' formula reader does not silently join the two sides',
                    bool(formula) and all(r['source'].split() != ['Let','hold.'] and
                        r['translation'].replace(' ', '') != '假设成立，继续推导。' for r in formula))
        e.mock_replies['Run <x1/> before continuing.'] = '先运行<x1/>再继续。'
        mark=len(e.requests_log)
        p.locator('#retry pterror').click(timeout=2200)
        e.check('explicit retry can recover an omitted placeholder without replaying a cached error',
                wait_for(p, lambda:'先运行npm test再继续。' in p.locator('#retry').inner_text(),3800)
                and sent(mark)==['Run <x1/> before continuing.'])
        env.set_active(p,False)
        assert wait_for(p,lambda:not p.locator('#retry pttranslation').count())
        mark=len(e.requests_log)
        env.set_active(p,True)
        e.check('a corrected same-model retry replaces the rejected result across sessions',
                wait_for(p, lambda:'先运行npm test再继续。' in p.locator('#retry').inner_text(),3800)
                and 'Run <x1/> before continuing.' not in sent(mark))
    finally:
        p.close()


def commands(env,mode):
    config(env, displayMode=mode, selectionMode='off', rules=[])
    e.mock_replies.update({
        'Read first': '请先阅读', 'View details': '查看详情',
        '<g1>Read first</g1><g2>View details</g2>': '<g1>请先阅读</g1><g2>查看详情</g2>',
        'Please <g1>open settings</g1> now.': '请<g1>打开设置</g1>确认。',
        'Visit <g1>the park</g1> today.': '今天去<g1>公园</g1>吧。',
        'See <g1>details</g1> now.': '查看<g1>详情</g1>吧。',
        'Click <g1>confirm</g1> here.': '点击<g1>确认</g1>继续。',
        'Use <x1/> to change.': '使用<x1/>更改。',
        'Use <g1>this map</g1> here.': '看<g1>地图</g1>与<g1>其他地方</g1>。',
        'Save draft': '保存草稿',
    })
    p=local(env,'controls.example',"""
    <main><x-shell style="display:block" id=panel><template shadowrootmode=open>
    <div role=dialog><h2><slot name=title></slot></h2><button><slot name=action></slot></button></div>
    </template><strong slot=title>Read first</strong><b slot=action>View details</b></x-shell>
    <p id=command>Please <a href="#" data-action="settings">open settings</a> now.</p>
    <p id=regular>Visit <a href="#park">the park</a> today.</p>
    <p id=focus>See <strong tabindex="0" accesskey=d>details</strong> now.</p>
    <p id=script>Click <a href="javascript:void(0)">confirm</a> here.</p>
    <p>Use <code><span role=button tabindex=0>toggle</span></code> to change.</p>
    <p>Use <a href="#test">this map</a> here.</p>
    <div role=dialog>Press <span role=BUTTON>Save draft</span> now.</div></main>""")
    try:
        p.evaluate("""()=>{
          window.hits=0;window.original=document.querySelector("main").cloneNode(true)
          document.querySelector('#command a').addEventListener('click',e=>{
            e.preventDefault(); if(e.currentTarget.textContent==='open settings') hits++
          })
          panel.shadowRoot.querySelector('button').onclick=()=>{
            const a=panel.shadowRoot.querySelector('[name=action]').assignedNodes()
            if(a.length===1&&a[0].textContent==='View details') hits++
          }
        }""")
        requests=start(env,p)
        e.check(mode+' split text by assigned slot and case-insensitive controls',
                {'Read first','View details','Save draft'}<=set(requests))
        p.locator('#command a').first.click(timeout=2100)
        p.locator('#panel button').click(timeout=2100)
        e.check(mode+' explicit commands and shadow actions keep their original text',
                p.evaluate('window.hits===2'))
        e.check(mode+' normal link remains usable',
                p.locator('#regular a').first.get_attribute('href')=='#park' and
                '公园' in p.locator('#regular').inner_text())
        if mode=='bilingual':
            e.check('no cloned keyboard targets, script links or duplicate destinations',
                    not p.locator('pttranslation :is([tabindex],[accesskey],[role=button i],a[href^="javascript:" i])').count()
                    and p.locator('pttranslation a[href="#test"]').count()<=1
                    and p.locator('#regular pttranslation a[href="#park"]').count()==1)
        env.set_active(p,False)
        e.check(mode+' restore sources and shadow slots',
                wait_for(p,lambda:p.evaluate('original.isEqualNode(document.querySelector("main"))')))
    finally:
        p.close()


def menu(env):
    config(env, displayMode='translationOnly', selectionMode='off', rules=[])
    e.mock_replies.update({'Open <g1>settings</g1>':'打开<g1>设置</g1>', 'Next':'查看下一篇内容',
                           'View docs':'查看详情','See guide':'查看指南'})
    p=local(env,'commands.example',"""
      <style>button{font:18px/26px Arial;width:232px;height:44px;display:block;margin:8px}
        #icon>span::before{content:'★';color:red;display:inline-block;margin-right:4px}
        svg{width:16px;height:16px}</style>
      <div role=dialog><nav><button id=one>Open <strong>settings</strong></button>
        <button id=icon><span>Next</span></button></nav></div>
      <main><button id=plain><svg aria-hidden=true></svg>View docs</button><button>See guide</button></main>
    """)
    try:
        p.mouse.move(750,600)
        start(env,p)
        labels=projected(env,p)
        e.check('no half-translated command',not any(r['text'] in ('打开','设置') for r in labels)
                and any(r['translation']=='打开设置' for r in reading(env,p)))
        p.locator('#one').hover()
        e.check('complete label on hover or in place',
                wait_for(p,lambda:any(r['text']=='打开设置' for r in projected(env,p))))
        left=p.locator('#icon span').bounding_box()['x']
        e.check('preserve nested generated icon',not any(r['text']=='查看下一篇内容'
                and r['x'] < left+14 for r in projected(env,p)))
        env.patch(displayMode='bilingual',displayStyle='blur')
        p.wait_for_timeout(600)
        p.evaluate("()=>{window.hit=false;plain.onclick=e=>window.hit=e.target===plain}")
        p.locator('#plain').hover(position={'x':12,'y':18})
        label=p.locator('#plain pttranslation')
        e.check('hovering a button with icon reveals the translated text',
                label.evaluate('n=>getComputedStyle(n).filter')=='none')
        r=label.bounding_box()
        p.mouse.click(r['x']+r['width']/2,r['y']+r['height']/2)
        e.check('button with icon keeps the native click target',p.evaluate('window.hit'))
    finally:
        p.close()



def group_hints(env):
    config(env,displayMode='translationOnly',selectionMode='off',rules=[])
    e.mock_replies.clear()
    e.mock_replies.update({
        'Use <x1/> to begin':'请按<x1/>开始操作',
        'Calculate <x1/> now':'立刻计算<x1/>',
        'Use <x1/> with <g2>care</g2>':'谨慎使用<x1/><g2>命令</g2>',
        '<g1>Launch <g2>settings</g2></g1> <g3>Save <g4>files</g4></g3>':
            '<g1>Change <g2>preferences</g2></g1> <g3>Export <g4>your documents</g4></g3>',
        'Open settings':'打开设置',
        '<g1>Delete account</g1> <g2>Keep account</g2>':'删除账户 保留账户',
        '<g1>Export data</g1> <g2>Erase data</g2>':'<g2>删除数据</g2> <g1>导出数据</g1>',
    })
    p=local(env,'menus.example',"""
      <style>button{font:16px/21px Arial;display:block;width:142px;height:34px;margin:9px}
         a{display:inline-block;white-space:nowrap;padding:6px}</style>
      <div role=dialog><nav>
        <button id=key>Use <code>F1<span hidden>HiddenCode</span></code> to begin</button>
        <button id=math>Calculate <math><mi>Y</mi></math> now</button>
        <button id=run>Use <code>cmd</code> with <b>care</b></button>
        <div><a id=edit href="#">Launch <strong>settings</strong></a> <a id=save href="#">Save <b>files</b></a></div>
        <button id=okay>Open settings</button>
        <div><a id=delete href="#">Delete account</a> <a id=keep href="#">Keep account</a></div>
        <div><a id=export href="#">Export data</a> <a id=erase href="#">Erase data</a></div>
      </nav></div>""")
    try:
        p.mouse.move(800,550)
        n=start(env,p)
        e.check('hints never send local commands or hidden words','HiddenCode' not in str(n) and
                all('cmd' not in s and 'F1' not in s for s in n))
        for selector,expected in [('key','请按F1开始操作'),('math','立刻计算[公式]'),('run','谨慎使用cmd命令'),
                                  ('edit','Change preferences'),('save','Export your documents')]:
            p.locator('#'+selector).hover(timeout=2100)
            e.check('complete hint belongs to just this command '+selector,
                    wait_for(p,lambda:[r['text'] for r in projected(env,p) if r['kind']=='hint']==[expected],1700))
        for selector in ['delete','keep','export','erase']:
            p.locator('#'+selector).hover(timeout=2300)
            p.wait_for_timeout(185)
            e.check('unassigned neighboring commands never share a hint on '+selector,
                    not any(r['kind']=='hint' or '账户' in r['text'] or '数据' in r['text'] for r in projected(env,p)))
        e.check('unaligned commands still have their complete comparison in the reader',
                {'删除账户 保留账户','删除数据 导出数据'}<={r['translation'] for r in reading(env,p)})
        p.locator('#key').hover()
        p.evaluate("document.querySelector('code').style.visibility='hidden'")
        e.check('local key disappears from an open hint when hidden by the page',wait_for(p,
                lambda:all('F1' not in r['text'] for r in projected(env,p)) and 'F1' not in str(reading(env,p))))
        assert any(r['text']=='打开设置' and r['kind']=='inline' for r in projected(env,p))
        p.evaluate("document.documentElement.style.transform='translateX(10px)'")
        p.locator('#okay').hover(timeout=2000)
        e.check('failed final placement keeps a readable hover hint without a mask',wait_for(p,
                lambda:[(r['text'],r['kind']) for r in projected(env,p)]==[('打开设置','hint')],2000))
        p.keyboard.press('Escape')
        e.check('Escape dismisses the replacement hint',wait_for(p,lambda:not projected(env,p)))
    finally:
        p.close()


def formatting_and_links(env):
    config(env,displayMode='translationOnly',selectionMode='off',rules=[])
    marks=['\u200b','\u200c','\u200d','\u200e','\u200f','\u00ad','']
    html=''
    for i,mark in enumerate(marks):
        e.mock_replies[f'Read <g1>the article</g1>{mark}<g2>later</g2> please.']='<g1>请阅读</g1><g2>这篇文章</g2>。'
        html+=f'<p>Read <a href="#ok">the article</a>{mark}<i>later</i> please.</p>'
    p=local(env,'reader.example',html)
    try:
        start(env,p)
        entries=reading(env,p)
        e.check('zero-width format runs do not exclude a visible paragraph',
                len(entries)==len(marks) and all(r['translation']=='请阅读这篇文章。' for r in entries))
        p.evaluate("document.querySelectorAll('a').forEach(a=>a.style.visibility='hidden')")
        e.check('a hidden word still invalidates the whole formatted paragraph',not reading(env,p))
    finally:
        p.close()

    config(env,displayMode='bilingual',selectionMode='off',rules=[],displayStyle='blur')
    e.mock_replies.update({
        'Read <g1>the guide</g1> please.':'请<g1>阅读<g1>这份指南</g1></g1>。',
        'See <g1>maps</g1> and <g2>more</g2>.':'看<g1>地图<g2>与详情</g2></g1>。',
        'Save changes':'保存更改','View docs':'查看指南',
    })
    p=local(env,'controls.example',"""<style>button,[role]{display:block;width:340px;padding:10px}
      button span{display:block}</style><main>
        <p id=dup>Read <a href="#test">the guide</a> please.</p>
        <p id=mixed>See <a href="#one">maps</a> and <a href="#two">more</a>.</p>
        <button id=first><span>Save changes</span></button><div id=second role="BUTTON">View docs</div>
      </main>""")
    try:
        start(env,p)
        e.check('a malformed nested link cannot create nested click targets',
                not p.locator('pttranslation a a').count() and
                p.locator('#dup pttranslation a').count()<=1 and
                '请阅读这份指南。' in p.locator('#dup').inner_text() and
                '看地图与详情。' in p.locator('#mixed').inner_text())
        for key in ('first','second'):
            row=p.locator('#'+key)
            row.hover(position={'x':6,'y':5})
            e.check('hover over original action reveals only a passive blurred caption '+key,
                    wait_for(p,lambda:row.locator('pttranslation').evaluate(
                        "n=>getComputedStyle(n).filter==='none'&&getComputedStyle(n).pointerEvents==='none'"),1200))
    finally:
        p.close()


def localized_markup(env):
    # A paragraph is not a split balance just because an unrelated link
    # or emphasis is present. Preserve legitimate date, unit and script changes.
    pairs = [
        ('The date is <b>2026-12-28</b>.','发布日期是<g1>2026年12月28日</g1>。'),
        ('Updates arrived on <b>Dec 28, 2026</b>.','更新发布于<g1>2026年12月28日</g1>。'),
        ('Read <b>1,000 pages</b> now.','阅读<g1>1000页</g1>吧。'),
        ('Wait for <b>3 days</b> please.','请等<g1>三天</g1>再来。'),
        ('Review 3 days of <b>changes</b> now.','查看最近三天的<g1>更新</g1>吧。'),
        ('Prices fell <b>4%</b> in 2025.','2025年价格下跌<g1>4％</g1>。'),
        ('There were <b>2 million</b> people.','参加者有<g1>200万</g1>人。'),
        ('During <b>2020-2025</b> we grew.','在<g1>2020年至2025年</g1>我们实现了增长。'),
        ('Visitors leave at <b>3:00 PM</b> today.','访客今天<g1>15:00</g1>离场。'),
        ('Our budget is <b>$10 million</b> now.','我们的预算现为<g1>1000万美元</g1>。'),
        ('We recorded <b>1,000 visits</b> yesterday.','昨天有<g1>1 000次访问</g1>。'),
        ('Cost is <b>12.50 dollars</b> now.','目前为<g1>12.5 美元</g1>。'),
        ('Visit at <b>3 pm</b> please.','请于<g1>15:00</g1>参观。'),
        ('Read at <b>12:50</b> here.','在这里<g1>12点50分</g1>阅读。'),
        ('Due on <b>28 December 2026</b> now.','日期为<g1>2026年12月28日</g1>公布。'),
        ('Members from <b>3 countries in 2026</b> attended.','成员来自<g1>2026年三个国家</g1>参加。'),
        ('Discount is <b>45%</b> today.','折扣为<g1>百分之四十五</g1>。'),
    ]
    rejected = [
        ('Save <b>20%</b> today.','今天省下<g1>20</g1>。'),
        ('From <b>3 countries in 2026</b> here.','成员来自<g1>2036年三个国家</g1>参加。'),
        ('The fee is <b>$10</b> today.','现价为<g1>€10</g1>。'),
        ('Value was <b>-25</b> yesterday.','昨天为<g1>25</g1>。'),
    ]
    config(env,displayMode='translationOnly',selectionMode='off',rules=[])
    e.mock_replies.update({a.replace('<b>','<g1>').replace('</b>','</g1>'):b for a,b in pairs+rejected})
    p=local(env,'localization.example','<article>'+''.join(f'<p>{s}</p>' for s,_ in pairs+rejected)+'</article>')
    try:
        start(env,p)
        for i,(original,reply) in enumerate(pairs+rejected):
            expected = (reply if i<len(pairs) else original).replace('<b>','').replace('</b>','').replace('<g1>','').replace('</g1>','')
            e.check('marked number comparison '+str(i),p.locator('article p').nth(i).inner_text()==expected)
    finally:
        p.close()
    config(env,displayMode='translationOnly',selectionMode='off',rules=[])
    e.mock_replies['Between <g1>2020-2025</g1> we grew.']='<g1>2020年至2025年</g1>我们实现了增长。'
    p=local(env,'localization.example','<p>Between <b>2020-2025</b> we grew.</p>')
    try:
        start(env,p)
        e.check('localization crossing a formatting boundary remains readable without a false numeric warning',
                not env.state(p)['lastError'] and
                any('2020年至2025年我们实现了增长。' in r['translation'] for r in reading(env,p)))
    finally:
        p.close()


def run(env):
    for mode in ('translationOnly','bilingual'):
        for scope in ('main','all'):
            inputs(env,mode,scope)
        commands(env,mode)
    prose(env)
    integrity(env)
    localized_markup(env)
    group_hints(env)
    formatting_and_links(env)
    menu(env)


if __name__ == '__main__':
    with local_browser(Path(sys.argv[1])) as browser:
        run(browser)
    print(f'{sum(e.results)}/{len(e.results)}')
    sys.exit(0 if all(e.results) else 1)
