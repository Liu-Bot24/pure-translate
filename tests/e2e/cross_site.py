"""Cross-feature tests for social feeds, forms, players and custom elements.

All navigation is intercepted. Test content and model replies are synthetic.
"""
import run_e2e as e
from social_input import open_fixture, wait_for
from visibility import GATES, VISIBLE, point, select_word


def config(env, **settings):
    env.settings(floatingButton=True, range='all', uiLanguage='zh', smartContext={'enabled':False},
                 translateTitle=False, **{'selectionMode':'button','displayMode':'bilingual',**settings})
    env.message({'type':'clearCache'})


def local(env, host, body):
    return open_fixture(env,'https://'+host+'/test/isolated/',
                        '<style>body{font:18px/1.5 Arial;margin:64px}textarea{font:inherit;display:block}</style>'+body)


def sent(mark):
    return [s for r in e.translate_requests(mark) for s in r['texts']]


def player(env):
    config(env, floatingButtonTop=.95)
    p=local(env,'www.tiktok.com','''<p id=copy>Butterflies fly south in autumn.</p>
        <div id=wrap style="position:fixed;right:0;bottom:0;width:430px;height:420px"></div>''')
    try:
        p.set_viewport_size({'width':700,'height':252})
        e.check('edge control stays on screen after a resize',wait_for(p,lambda: point(p,'.ball') and point(p,'.ball')[1]<=234))
        p.set_viewport_size({'width':950,'height':800})
        p.evaluate("""()=>{wrap.attachShadow({mode:'open'}).innerHTML=
          '<div id=layer style="position:absolute;inset:0;z-index:2">Video controls</div>'+
          '<video style="position:absolute;inset:0;width:100%;height:100%"></video>'
          window.dispatchEvent(new Event('scroll'))}""")
        e.check('a video inside an open component is protected even behind its own controls',
                wait_for(p,lambda:not point(p,'.ball'),2300))
        p.evaluate("wrap.style.right='200px';window.dispatchEvent(new Event('scroll'))")
        e.check('a nearby video does not suppress an unrelated edge control',wait_for(p,lambda:point(p,'.ball')))
        for what in ['button','card']:
            p.mouse.click(24,24)
            e.check(what+' selected a visible caption',select_word(p))
            query='.bar .translate'
            at=point(p,query)
            if what=='card' and at:
                p.mouse.click(*at)
                query='.card'
            e.check(what+' visible before fullscreen',wait_for(p,lambda:point(p,query)))
            p.evaluate('document.documentElement.requestFullscreen()')
            p.wait_for_function('!!document.fullscreenElement',timeout=2800)
            e.check(what+' immediately hidden in fullscreen',not point(p,query) and not point(p,'.ball'))
            p.evaluate('document.exitFullscreen()')
            e.check(what+' does not reappear on exit',wait_for(p,lambda: point(p,'.ball') and not point(p,query)))
    finally:
        p.close()


def fields(env):
    config(env,inputLang='zh-CN')
    first,second='Consider the first draft.','Try another reply.'
    e.mock_replies.update({first:'第一份草稿。',second:'另一条回复。'})
    p=local(env,'www.instagram.com',f'<textarea id=a>{first}</textarea><textarea id=b>{second}</textarea>')
    try:
        mark=len(e.requests_log)
        e.delays['translate']=.68
        p.locator('#a').focus()
        p.keyboard.press('Alt+Backquote')
        e.check('first editor starts a translation',wait_for(p,lambda: first in sent(mark)))
        p.locator('#b').focus()
        p.keyboard.press('Alt+Backquote')
        e.check('a second editor works before the first answer returns',
                wait_for(p,lambda:p.locator('#b').input_value()=='另一条回复。',3100))
        p.wait_for_timeout(750)
        e.check('late replies do not overwrite the other editor or leave a spinner',
                p.locator('#a').input_value()==first and sent(mark)==[first,second] and not p.locator('pt-overlay .toast').count())
        p.locator('#a').focus()
        p.locator('#a').fill('Yet another draft.')
        before=len(e.requests_log)
        p.keyboard.press('Alt+Backquote')
        wait_for(p,lambda:sent(before))
        p.keyboard.press('Escape')
        p.wait_for_timeout(970)
        e.check('Escape cancels the pending edit without inserting text',p.locator('#a').input_value()=='Yet another draft.')
    finally:
        e.delays['translate']=0
        p.close()


def hover(env):
    config(env,paragraphKey='Alt',paragraphHoldMs=250)
    p=local(env,'forum.example','''<style>body,p{margin:0}p{font:18px/1.6 Arial;height:51px}</style>
        <p>Translate the uppermost item first.</p><p id=copy>Butterflies fly south in autumn.</p>
        <p id=next>Another paragraph on hover.</p>''')
    try:
        mark=len(e.requests_log)
        p.keyboard.down('Alt')
        p.wait_for_timeout(600)
        p.keyboard.up('Alt')
        e.check('a key before pointer movement is not a request for the top-left text',not sent(mark))
        e.check('selected a word before holding the hover key',select_word(p))
        mark=len(e.requests_log)
        p.keyboard.down('Alt')
        p.wait_for_timeout(420)
        p.mouse.move(32,76)
        p.wait_for_timeout(580)
        p.keyboard.up('Alt')
        e.check('a pointer move does not bypass selection suppression',not sent(mark))
        p.mouse.click(22,179)
        p.locator('#next').hover()
        p.keyboard.down('Alt')
        try:
            e.check('ordinary hover still translates',wait_for(p,lambda:'Another paragraph on hover.' in sent(mark)))
        finally:
            p.keyboard.up('Alt')
    finally:
        p.close()


def selection_paths(env):
    examples = [
        ('www.reddit.com', '<shreddit-post><template shadowrootmode=open><p id=copy>Butterflies on the coast</p></template></shreddit-post>'),
        ('www.reddit.com', '<div contenteditable=true translate=no id=copy>Butterflies in a draft</div>'),
        ('x.com', '<p id=copy>Butterflies in a public bio</p>'),
        ('x.com', '<textarea id=copy>Butterflies in the reply</textarea>'),
        ('www.instagram.com', '<div contenteditable=true class=notranslate id=copy>Butterflies in a comment</div>'),
        ('www.tiktok.com', '<div id=copy>Butterflies in the description</div>'),
    ]
    for idx,(host,markup) in enumerate(examples):
        config(env)
        p=local(env,host,'<article>'+markup+'</article>')
        try:
            mark=len(e.requests_log)
            loc=p.locator('#copy')
            loc.dblclick(position={'x':28,'y':12},delay=30)
            available=wait_for(p,lambda:point(p,'.bar .translate'))
            e.check(host+' '+str(idx)+' has an explicit, clickable selection action before dispatch',
                    bool(available and not sent(mark)))
            if available:
                p.mouse.click(*point(p,'.bar .translate'))
            e.check(host+' '+str(idx)+' sends only the selected word',
                    bool(available and wait_for(p,lambda:sent(mark)==['Butterflies'])))
        finally:
            p.close()

    # A native site filter may be relaxed only on a direct action. It must
    # never turn a draft or excluded element into an automatic request.
    for host,html in [
        ('x.com','<p id=copy>Butterflies outside posts</p>'),
        ('www.instagram.com','<div id=copy class=notranslate contenteditable=true>Butterflies unpublished</div>'),
        ('x.com','<textarea id=copy>Butterflies in a draft</textarea>')]:
        config(env,selectionMode='auto')
        p=local(env,host,html)
        try:
            mark=len(e.requests_log)
            p.locator('#copy').dblclick(position={'x':23,'y':11})
            p.wait_for_timeout(850)
            e.check(host+' automatic selection never extends the scope',not sent(mark))
        finally:
            p.close()

    restricted = ['<section translate=no><textarea id=copy>NeverSendThis</textarea></section>',
                  '<textarea id=copy autocomplete="one-time-code">NeverSendThis</textarea>',
                  '<div translate=no contenteditable=true><span translate=no id=copy>NeverSendThis</span></div>',
                  '<div class=blocked><textarea id=copy>NeverSendThis</textarea></div>',
                  '<shreddit-post><template shadowrootmode=open><p id=copy translate=no>NeverSendThis</p></template></shreddit-post>']
    for idx,html in enumerate(restricted):
        rule={'name':'sample','id':'r','enabled':True,'matches':['x.com'],'action':'inherit','overrides':{},
              'include':'.region','exclude':'.blocked','css':''}
        config(env,rules=[rule])
        p=local(env,'x.com','<main class=region>'+html+'</main><p id=outside>Outside the explicit include</p>')
        try:
            mark=len(e.requests_log)
            for sel in ('#copy','#outside'):
                p.locator(sel).dblclick(position={'x':22,'y':9})
                p.wait_for_timeout(180)
                e.check('restricted selection '+str(idx)+' '+sel,not point(p,'.bar .translate') and not sent(mark))
        finally:
            p.close()


def popup_and_styles(env):
    rule={'id':'r','name':'test','enabled':True,'matches':['www.reddit.com'],'action':'inherit',
          'include':'','exclude':'','css':'','hideFloating':True,'overrides':{}}
    config(env,rules=[rule])
    p=local(env,'www.reddit.com','<p id=copy>Butterflies fly south in autumn.</p>')
    try:
        popup=env.popup(p)
        switch=popup.locator('[aria-label="在此网站显示悬浮球"]')
        e.check('a rule for the entire site cannot be silently overridden by the popup',
                not point(p,'.ball') and not switch.is_checked() and switch.is_disabled() and
                '网站规则' in switch.locator('xpath=ancestor::div[contains(@class,"pop-row")]').inner_text())
        popup.close()
        env.patch(rules=[])
        e.check('removing the rule makes the edge control reachable',wait_for(p,lambda:point(p,'.ball')))
        p.add_style_tag(content='html :not(:defined):not(.ready){visibility:hidden!important;transform:scale(0);clip-path:inset(100%);z-index:-1}')
        p.evaluate("""()=>{for (const el of document.querySelectorAll('pt-overlay'))
            el.style.setProperty('--theme-accent','blue')}""")
        e.check('a theme variable and page transforms never displace the ball',bool(point(p,'.ball')))
        e.check('selection under a page transform survives',select_word(p) and bool(point(p,'.bar .translate')))
        p.evaluate("""()=>{for(const el of document.querySelectorAll('pt-overlay'))el.hidden=true}""")
        e.check('explicit hidden takes priority over output styling',not point(p,'.ball') and not point(p,'.bar .translate'))
        p.evaluate("""()=>{for(const el of document.querySelectorAll('pt-overlay'))el.hidden=false}""")
        e.check('unhiding the same controls restores their hit targets',bool(point(p,'.ball') and point(p,'.bar .translate')))
    finally:
        p.close()


def manual_edits(env):
    for host,method in [('x.com','key'),('www.reddit.com','menu')]:
        config(env)
        p=local(env,host,'<div contenteditable=true class=notranslate id=write>Butterflies near the river</div>')
        try:
            e.mock_replies['Butterflies']='蝴蝶'
            mark=len(e.requests_log)
            p.locator('#write').dblclick(position={'x':19,'y':9},delay=45)
            p.wait_for_timeout(260)
            if method=='key':
                env.command('translate-selection',p)
            else:
                env.menu_click('pure-translate-selection',p,'Butterflies')
            change=p.locator('pt-overlay .card .replace')
            e.check(method+' preserves the rest of a manual draft',
                    wait_for(p,lambda:change.count()==1 and change.is_enabled() and
                             p.locator('pt-overlay .card .output').text_content()=='蝴蝶') and sent(mark)==['Butterflies'])
            if change.count():
                change.click()
                e.check('replacement leaves adjacent content in place',p.locator('#write').inner_text().replace(' ','')=='蝴蝶neartheriver')
                p.keyboard.press('Control+z')
                e.check('the editor can undo a selection replacement',p.locator('#write').inner_text()=='Butterflies near the river')
        finally:
            p.close()


def scrolling(env):
    from normal_content import reading
    config(env, displayMode='translationOnly', preloadPx=1600)
    entries=[f'Please take the morning ferry at station {i}.' for i in range(26)]
    replies=[f'请在 {i} 号站搭乘早班船。' for i in range(len(entries))]
    e.mock_replies.update(dict(zip(entries,replies)))
    p=local(env,'www.tiktok.com','''<style>p{margin:0;padding:5px;line-height:24px}
      .app{width:525px;height:210px;overflow:hidden}.pane{height:100%;overflow-y:auto}
      #short{height:36px}#cut{height:165px;font:16px/24px Arial;width:135px}
      #tiny{height:28px;width:126px;white-space:nowrap;overflow:hidden}</style>
      <main><div class=app><div id=pane class=pane>'''+''.join('<p>'+s+'</p>' for s in entries)+'''
      </div></div><div class=app id=short><div class=pane id=cut>A short announcement</div></div>
      <div id=tiny>Latest updates</div></main>''')
    try:
        e.mock_replies['A short announcement']='滚动区域本身有大半被外层遮住，不能豁免裁切检查。'
        e.mock_replies['Latest updates']='新航线将于下月初正式开通。'
        mark=len(e.requests_log)
        env.set_active(p,True)
        for i in (0,175,355,545,720):
            p.evaluate("pos=>pane.scrollTop=pos",i)
            p.wait_for_timeout(520)
        for w in (1024,979):
            p.set_viewport_size({'width':w,'height':800})
            p.wait_for_timeout(370)
        separate={r['source'] for r in reading(env,p) if r['reason']=='layout'}
        e.check('scrolling and resize do not discard reachable translations',
                not (set(entries)&separate) and p.locator('#pane p').all_text_contents()==replies)
        e.check('a genuinely clipped inner panel and a narrow label remain protected',
                {'A short announcement','Latest updates'}<=separate)
        p.evaluate("tiny.style.width='510px'")
        e.check('a larger box can show the same result without another request',
                wait_for(p,lambda:p.locator('#tiny').text_content()==e.mock_replies['Latest updates']) and
                sent(mark).count('Latest updates')==1)
        env.set_active(p,False)
        e.check('all original paragraphs return',wait_for(p,lambda:p.locator('#pane p').all_text_contents()==entries))
    finally:
        p.close()


def feeds(env):
    config(env)
    p=local(env,'www.reddit.com','''<style>x-ad,x-mount{display:block;height:1px}x-mount{height:36px}
      #drawer .inside{display:none}#drawer.ready .inside{display:contents}</style>
      <section id=drawer><div><div><div><section class=inside><p>Explore the town square.</p>
      <p translate=no>NeverExpandThis</p></section></div></div></div></section>
      <section id=wc></section><p>Read the local guide.</p>'''+('<x-ad></x-ad>'*265)+'''
      <div id=last></div>
      <script>const sr=wc.attachShadow({mode:'open'})
      sr.innerHTML='<style>.folded{display:none}:host(.open) .folded{display:contents}</style>'+
        '<div class=folded><p>Weekend routes in town.</p></div>'</script>''')
    try:
        mark=len(e.requests_log)
        env.set_active(p,True)
        p.wait_for_timeout(1480)
        e.check('collapsed components stay private before reveal',sent(mark)==['Read the local guide.'])
        p.evaluate("""drawer.className='ready';wc.className='open';last.innerHTML='<x-mount id=city></x-mount>'""")
        p.wait_for_timeout(340)
        p.evaluate("city.attachShadow({mode:'open'}).innerHTML='<p>Traffic on the river.</p>'")
        p.wait_for_timeout(1770)
        data=sent(mark)
        for source in ('Explore the town square.','Weekend routes in town.','Traffic on the river.'):
            e.check('lazy mount or deep disclosure '+source,data.count(source)==1)
        e.check('revealing does not release excluded descendants','NeverExpandThis' not in data)
    finally:
        p.close()


def recycled_media(env):
    config(env)
    p=local(env,'www.instagram.com','''<main><p>Current travel schedule.</p>
      <article id=item><div id=player><video style="display:none;width:360px;height:180px"></video>
      <div>Watch another episode</div></div><div><span>Discover the best places to watch the sunset at the beach.</span></div></article>
      <article id=second><div><video style="display:none;width:360px;height:180px"></video>
      <div>Next chapter</div></div><div>Enjoy an early tour with museum staff by the lake.</div></article></main>''')
    try:
        mark=len(e.requests_log)
        env.set_active(p,True)
        p.wait_for_timeout(680)
        p.evaluate("""player.querySelector('video').style.display='block'
        second.innerHTML='<p>Reused article about morning walks.</p>'""")
        p.wait_for_timeout(1120)
        data=sent(mark)
        e.check('a social article keeps its separate text after a hidden video loads',
                'Discover the best places to watch the sunset at the beach.' in data)
        e.check('a recycled media card can display a later text post',
                'Reused article about morning walks.' in data)
        e.check('player controls never become prose',
                not {'Next chapter','Watch another episode'}.intersection(data))
    finally:
        p.close()


def player_placeholders(env):
    config(env,targetLang='fr',preloadPx=2900)
    p=local(env,'www.tiktok.com','''<main><p>Test daily notes.</p>
        <article style="position:relative"><div><video style="display:none"></video></div>
       <div style="position:absolute;inset:0">These subtitles belong to the player, not the article.</div></article>
        <article><div><video style="display:none"></video></div>
       <div style="cursor:pointer">Continue watching this video from the last chapter.</div></article>
        <article><div><video hidden></video></div>
       <div>Watch again from here at 00:23.</div></article>
        <article><div><video hidden></video></div>
       <div><a href="#">Play this part again and go to next.</a></div></article>
        <article><div><video style="display:none"></video></div>
       <div>이번주에일어난놀라운일들을소개합니다.</div></article>
        <article><div><video style="display:none"></video></div>
       <div>Explore the mountain trails with the local volunteers.</div></article>
        <article><div><video style="display:none"></video></div>
       <div><span>河滨公园今天向游客开放了。</span></div></article>
        <article><div><video width=350 height=180></video></div>
       <div>We travelled across this small country in March.</div></article>
        </main>''')
    try:
        for loaded in (False,True):
            if loaded:
                p.evaluate("""document.querySelectorAll('video').forEach(v=>{
                    v.hidden=false;v.style='display:block;width:350px;height:180px'
                })""")
                env.message({'type':'clearCache'})
            mark=len(e.requests_log)
            env.set_active(p,True)
            p.wait_for_timeout(1170)
            data=sent(mark)
            stage='loaded' if loaded else 'placeholder'
            for phrase in ['These subtitles','Continue watching','Watch again','Play this part']:
                e.check(stage+' protects '+phrase,not any(phrase in t for t in data))
            for phrase in ['Explore the mountain','We travelled','이번주에','河滨公园']:
                e.check(stage+' allows independent post text '+phrase,any(phrase in t for t in data))
            env.set_active(p,False)
            p.wait_for_timeout(230)
    finally:
        p.close()


def captions_and_slides(env):
    from normal_content import reading
    config(env,selectionMode='button',preloadPx=2200)
    page=local(env,'social.example','''<main>
       <article style="width:600px"><div><video style="display:block;width:240px;height:135px"></video></div>
       <div id=copy>Stream starts at 8:00 tonight with guests.</div></article>
       <article style="cursor:pointer;width:600px"><div><video width=240 height=135></video></div>
       <div id=story>Explore the mountain trails with local guides today.</div></article>
       <article><div><video hidden></video></div>
       <div><span>Discover adventures with a <a href="/journey">local guide</a> today.</span></div></article>
       <article><div><video width=250 height=70></video></div><div>Remaining 1:20 / 4:30</div></article>
       <article><div><video hidden></video></div>
       <div><a href="/play">Click here to play the next episode.</a></div></article>
       </main>''')
    try:
        for el in ('copy','story'):
            page.locator('#'+el).dblclick(position={'x':19,'y':11})
            e.check('selection is available in '+el,wait_for(page,lambda:bool(point(page,'.bar .translate'))))
            page.mouse.click(10,10)
        marked='Discover adventures with a <g1>local guide</g1> today.'
        e.mock_replies[marked]='请跟随<g1>本地向导</g1>探索。'
        mark=len(e.requests_log)
        env.set_active(page,True)
        labels=page.locator('#copy pttranslation,#story pttranslation')
        e.check('time of day and inherited pointer do not make captions into controls',
                wait_for(page,lambda:labels.count()==2 and all('译:' in t for t in labels.all_text_contents())))
        e.check('inline links are allowed in independent prose, not a standalone action',
                wait_for(page,lambda:page.locator('pttranslation a').all_text_contents()==['本地向导']) and
                sent(mark).count(marked)==1 and not any('next episode' in s or 'Remaining' in s for s in sent(mark)))
    finally:
        page.close()

    for mode in ('translationOnly','bilingual'):
        config(env,displayMode=mode,preloadPx=2200)
        page=local(env,'forum.example','''<style>
        #panel{width:365px;height:135px;overflow:hidden}
        #rail{width:350px;height:114px;overflow:auto}
        .slide{width:344px;flex:0 0 344px}
        #row{display:flex;width:max-content}p{margin:0}
        #cut{width:130px;overflow:hidden}#tooWide{width:350px;overflow:auto}
        </style><main><div id=panel><div id=rail><div id=row>
        <div class=slide><p id=one>Station information for Monday.</p></div>
        <div class=slide><p id=two>Station information for Tuesday.</p></div>
        <div class=slide><p id=three>Station information for Wednesday.</p></div>
        </div></div></div>
        <div id=cut><div id=tooWide><div style="width:800px"><p>One more station.</p></div></div></div></main>''')
        try:
            days=['Monday','Tuesday','Wednesday']
            e.mock_replies.update({'Station information for '+day+'.':'译文：'+day for day in days})
            e.mock_replies['One more station.']='这是一条无法通过滚动完整看到的很长的站点信息。'
            env.set_active(page,True)
            page.wait_for_timeout(1120)
            for i,item in enumerate(['one','two','three']):
                page.evaluate('i=>rail.scrollLeft=i*344',i)
                el=page.locator('#'+item)
                e.check(mode+' reachable slide '+item+' keeps translation in place',
                        wait_for(page,lambda:'译文：'+days[i] in el.inner_text()))
            if mode=='translationOnly':
                e.check('a clipped scrollport still protects its text',
                        page.locator('#cut p').inner_text()=='One more station.' and
                        any('One more station.' in x['source'] for x in reading(env,page)))
        finally:
            page.close()


def language_labels(env):
    config(env, targetLang='en')
    p=local(env,'forum.example','''<p>Buen viaje</p><div lang=es><span id=south></span></div>
        <span id=north lang=en></span><p lang=es>Otro destino</p><script>
        document.body.lang='en'
        south.attachShadow({mode:'open'}).innerHTML='<p>Más noticias</p>'
        north.attachShadow({mode:'open'}).innerHTML='<p>English text</p>'
        </script>''')
    try:
        mark=len(e.requests_log)
        env.set_active(p,True)
        p.wait_for_timeout(830)
        e.check('site-wide language does not suppress unrelated short text','Buen viaje' in sent(mark))
        e.check('shadow paragraphs respect a local language label',
                'Más noticias' in sent(mark) and 'English text' not in sent(mark))
    finally:
        p.close()


def group_cross_site(env):
    player(env)
    fields(env)
    hover(env)
    selection_paths(env)
    manual_edits(env)
    popup_and_styles(env)
    scrolling(env)
    feeds(env)
    recycled_media(env)
    player_placeholders(env)
    captions_and_slides(env)
    language_labels(env)
