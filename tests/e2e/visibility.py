"""Browser checks for pages that hide unregistered custom elements during startup."""
import run_e2e as e
from social_input import open_fixture, wait_for


# The first selector models a site with its own exceptions for components
# that can be displayed before they finish loading.
GATES = {
    "except": ":not(:defined):not(site-ready,site-title,site-nav,site-list,site-item){visibility:hidden}",
    "display": ":not(:defined){display:none!important}",
    "fade": "html :not(:defined){opacity:0!important;pointer-events:none!important}",
    "content": ":not(:defined){content-visibility:hidden!important;visibility:hidden!important}",
}
BODY = """<main><p id=copy>Butterflies fly south in autumn.</p>
<p id=aside>Explore the forest this weekend.</p>
<div id=originals>
 <site-panel><p>PrivatePendingLabel</p></site-panel>
 <pt-overlay>PrivateOverlayLabel</pt-overlay>
 <pt-translation>PrivateOriginalLabel</pt-translation>
 <pt-error>PrivateErrorLabel</pt-error><pt-spinner>PrivateSpinnerLabel</pt-spinner>
</div>
<p hidden>PrivateHiddenLabel</p><p inert>PrivateInertLabel</p>
<p aria-hidden=true>PrivateAriaLabel</p><p translate=no>PrivateOptOutLabel</p>
<div class=notranslate>PrivateExcludedLabel</div>
<p style="display:none">PrivateDisplayLabel</p>
<p style="visibility:hidden">PrivateVisibilityLabel</p>
<p style="opacity:0">PrivateOpacityLabel</p>
<p style="content-visibility:hidden">PrivateContentLabel</p>
<details><summary>Event details</summary><p>PrivateClosedLabel</p></details>
</main>"""
WORDS = {"Butterflies fly south in autumn.": "蝴蝶在秋天向南飞。", "Butterflies": "蝴蝶",
         "Explore the forest this weekend.": "本周末探索森林。", "Event details": "活动详情"}
STYLE = "body{margin:50px;font:18px/1.6 Arial}#copy{max-width:500px}"
# checkVisibility alone cannot tell if the user can actually hit the button.
PROBE = """q=>{
 for(const host of document.querySelectorAll('pt-overlay')){
   const root=host.shadowRoot, b=root?.querySelector(q)
   if(!b)continue
   const r=b.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2
   const upper=document.elementFromPoint(x,y),inner=root.elementFromPoint(x,y)
   if(r.width && r.height && upper===host && inner && b.contains(inner) &&
      b.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return [x,y]
 }
 return null
}"""
VISIBLE = """el=>el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) &&
  !!el.getBoundingClientRect().width && !!el.getBoundingClientRect().height"""


def point(p, query):
    return p.evaluate(PROBE, query)


def configure(env, **settings):
    env.settings(floatingButton=True, selectionMode='button', range='all', rules=[], uiLanguage='zh',
                 smartContext={'enabled': False}, translateTitle=False, displayMode='bilingual', **settings)
    e.mock_replies.update(WORDS)
    env.message({'type':'clearCache'})


def fixture(env, case, css, body=BODY):
    p = open_fixture(env, 'https://visibility.test/check/'+case,
                     '<style>'+STYLE+'</style><style id=site>'+css+'</style>'+body)
    p.set_viewport_size({'width':1080,'height':850})
    return p


def select_word(p):
    rect = p.locator('#copy').bounding_box()
    p.mouse.dblclick(rect['x']+31, rect['y']+12, delay=35)
    p.wait_for_timeout(360)
    return p.evaluate("getSelection().toString().trim()==='Butterflies'")


def originals_hidden(p):
    return p.evaluate("""()=>{
        const root=document.getElementById('originals')
        return root.isEqualNode(window.previous) && [...root.children].every(el=>
           !el.matches(':defined') && !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))
    }""")


def startup(env, case, css):
    configure(env)
    p = fixture(env, case, css)
    try:
        mark = len(e.requests_log)
        p.evaluate("window.previous=originals.cloneNode(true)")
        e.check(case+" selects a public word", select_word(p))
        ball, bar = point(p, '.ball'), point(p, '.bar .translate')
        e.check(case+" both selectors stay visible and clickable", bool(ball and bar))
        e.check(case+" no translation before request", not e.translate_requests(mark))
        if bar:
            p.mouse.click(*bar)
        e.check(case+" translated card remains readable",
                bool(bar and wait_for(p,lambda: point(p,'.card') and
                    p.locator('pt-overlay .card .output').inner_text().strip()=='蝴蝶')))
        p.keyboard.press('Escape')
        p.mouse.click(12,12)
        ball = point(p,'.ball')
        if ball:
            p.mouse.click(*ball)
        else:
            env.set_active(p,True)
        line = p.locator('#copy pttranslation')
        e.check(case+" bilingual text actually paints",
                wait_for(p,lambda: line.count()==1 and line.text_content()=='蝴蝶在秋天向南飞。' and line.evaluate(VISIBLE)))
        e.check(case+" the original page's own tags are unchanged and hidden", originals_hidden(p))
        e.check(case+" no excluded content was sent",
                not any('Private' in s for r in e.translate_requests(mark) for s in r['texts']))
        env.set_active(p,False)
        e.check(case+" restore removes only extension output",
                wait_for(p,lambda: not line.count()) and originals_hidden(p))
    finally:
        p.close()


def changes(env):
    configure(env)
    p = fixture(env,'changes','',"""<div id=outer><p id=copy>Butterflies fly south in autumn.</p></div>
        <div><button id=button><span>Choose the path</span></button></div>
        <p id=link>Check <a href=#route>the map</a> first.</p><div id=route></div>
        <section id=component><template shadowrootmode=open>
          <style>:not(:defined){visibility:hidden!important;opacity:0!important}</style>
          <p id=inside>Explore the forest this weekend.</p>
        </template></section>""")
    try:
        e.mock_replies.update({'Choose the path':'选择路线','Check <g1>the map</g1> first.':'先查看<g1>地图</g1>。'})
        p.evaluate("""() => {
            window.presses=[]
            button.addEventListener('click',ev=>presses.push(ev.target===button.firstChild && ev.isTrusted))
        }""")
        env.set_active(p,True)
        line = p.locator('#copy pttranslation')
        # A spinner has a visible wrapper long before the result arrives.
        p.wait_for_function("""copy.textContent.includes('蝴蝶在秋天向南飞。') &&
            button.textContent.includes('选择路线') && link.textContent.includes('地图') &&
            component.shadowRoot.textContent.includes('本周末探索森林。')""", timeout=5500)
        inner = p.locator('#inside pttranslation')
        e.check('a site shadow tree can hide pending tags independently',
                wait_for(p,lambda: inner.count()==1 and inner.evaluate(VISIBLE)))
        mark=len(e.requests_log)
        p.evaluate("site.textContent=':not(:defined){display:none!important;visibility:hidden!important;opacity:0!important;pointer-events:none!important}'")
        e.check('late page styles preserve already painted translations',line.evaluate(VISIBLE))
        e.check('late page styles preserve floating actions',bool(point(p,'.ball')))
        button = p.locator('#button pttranslation')
        button.wait_for(state='attached',timeout=2000)
        rect = button.bounding_box()
        if rect:
            p.mouse.click(rect['x']+rect['width']/2,rect['y']+rect['height']/2)
        e.check('delegated button handles a click on its translated label once',p.evaluate("presses.length===1 && presses[0]"))
        target = p.locator('#link pttranslation a')
        e.check('inline links in a sentence retain the destination and pointer interaction',
                target.count()==1 and target.evaluate("a=>a.hash==='#route' && getComputedStyle(a).pointerEvents!=='none'") and target.evaluate(VISIBLE))
        for prop,value in [('visibility','hidden'),('display','none'),('opacity','0'),('contentVisibility','hidden')]:
            p.evaluate("([k,v])=>outer.style[k]=v",[prop,value])
            e.check('a hidden ancestor still conceals the translation '+prop,
                    not line.count() or not line.evaluate(VISIBLE))
            p.evaluate("k=>outer.style[k]=''",prop)
            e.check('reopening restores the ordinary translation '+prop,
                    wait_for(p,lambda: line.count()==1 and line.evaluate(VISIBLE)))
        p.evaluate("document.documentElement.style.visibility='hidden'")
        e.check('neither the ball nor translated text reveals a hidden document',
                not point(p,'.ball') and (not line.count() or not line.evaluate(VISIBLE)))
        p.evaluate("document.documentElement.style.visibility=''")
        p.evaluate("site.textContent=''")
        env.patch(displayStyle='faded')
        e.check('faded text retains its original opacity',
                wait_for(p,lambda: line.count()==1 and line.evaluate("el=>getComputedStyle(el).opacity==='0.68'")))
        for rule in ('visibility:hidden','display:none','opacity:0','content-visibility:hidden'):
            env.patch(customCss='pt-translation{'+rule+'}')
            e.check('explicit user CSS is respected '+rule,
                    wait_for(p,lambda: line.count()==1 and not line.evaluate(VISIBLE)))
            env.patch(customCss='')
            e.check('resetting user CSS restores normal text '+rule,
                    wait_for(p,lambda: line.count()==1 and line.evaluate(VISIBLE)))
        # The settings UI still documents the public, hyphenated CSS selector.
        css = """@media (min-width:1px){#copy pt-translation[data-pt-style="faded"] {
           color:rgb(3, 28, 77);--sample:"pt-translation";}}
           .pt-translation{display:none} [data-caption="pt-translation"]{opacity:0}"""
        env.patch(customCss=css)
        e.check('legacy nested CSS selectors apply without changing strings or classes',
                wait_for(p,lambda: line.evaluate("""el=>getComputedStyle(el).color==='rgb(3, 28, 77)' &&
                    getComputedStyle(el).getPropertyValue('--sample').trim()==='"pt-translation"'""")) and
                line.evaluate(VISIBLE) and env.stored('customCss')==css)
        e.check('styling a result never initiates new translation requests', not e.translate_requests(mark))
        env.set_active(p,False)
        e.check('no output remains in document or shadow trees', wait_for(p,lambda: not p.locator('pttranslation').count()))
    finally:
        p.close()


def boundaries(env):
    configure(env)
    p = fixture(env,'boundaries',GATES['except'], """
        <button id=fs onclick="document.documentElement.requestFullscreen()">Expand screen</button>
        <p id=copy>Butterflies fly south in autumn.</p>
        <video id=film style="display:none;position:fixed;right:0;top:53vh;width:275px;height:180px"></video>""")
    try:
        e.check('initial ball has a live target',bool(point(p,'.ball')))
        p.evaluate("film.style.display='block';window.dispatchEvent(new Event('scroll'))")
        e.check('the ball stays out of a video',wait_for(p,lambda: not point(p,'.ball')))
        p.evaluate("film.style.display='none';window.dispatchEvent(new Event('scroll'))")
        e.check('the ball returns after the video leaves',wait_for(p,lambda: bool(point(p,'.ball'))))
        p.locator('#fs').click()
        p.wait_for_function('!!document.fullscreenElement',timeout=3000)
        e.check('fullscreen still suppresses the ball',wait_for(p,lambda: not point(p,'.ball')))
        e.check('fullscreen still suppresses selection UI',select_word(p) and not point(p,'.bar .translate'))
        p.evaluate('document.exitFullscreen()')
        e.check('the ball returns on exit',wait_for(p,lambda: bool(point(p,'.ball'))))
        env.patch(floatingHiddenSites=['visibility.test'])
        e.check('per-site ball opt-out still works',wait_for(p,lambda: not point(p,'.ball')))
        p.mouse.click(10,10)
        e.check('hiding only the ball leaves the selection button usable',select_word(p) and bool(point(p,'.bar .translate')))
        env.patch(selectionMode='off')
        e.check('selection opt-out also respected',wait_for(p,lambda: not point(p,'.bar .translate')))
    finally:
        p.close()


def child_cascade(env):
    configure(env)
    page = fixture(env, 'collapsed', GATES['except'] + """
      .covered>*{visibility:hidden}
      .fold>*{display:none}
      .spoiler>*{opacity:0}
      .slide{opacity:0}
    ""","""<main><p id=chapter><span>Butterflies fly south in autumn.</span></p>
      <p id=other>Explore the forest this weekend.</p></main>""")
    try:
        env.set_active(page, True)
        page.wait_for_function("chapter.textContent.includes('蝴蝶在秋天向南飞。')",timeout=5000)
        output = page.locator('#chapter pttranslation')
        e.check('translated content paints before a fold',output.evaluate(VISIBLE))
        for name in ('covered','fold','spoiler'):
            page.evaluate('name=>chapter.className=name',name)
            e.check('hiding the children hides the source and translation '+name,
                    not page.locator('#chapter span').evaluate(VISIBLE) and
                    (not output.count() or not output.evaluate(VISIBLE)))
            page.evaluate("chapter.className=''")
            e.check('unfolding restores both sets of text '+name,
                    wait_for(page,lambda: output.count()==1 and output.evaluate(VISIBLE)))
        env.patch(displayMode='translationOnly',displayStyle='faded')
        page.wait_for_function("getComputedStyle(other).opacity==='0.68' && other.textContent==='本周末探索森林。'",timeout=3600)
        page.evaluate("other.className='slide'")
        e.check('a hidden slide stays transparent with faded in-place translation',not page.locator('#other').evaluate(VISIBLE))
        page.evaluate("other.className=''")
        e.check('the normal faded style returns when the slide is shown',page.evaluate("getComputedStyle(other).opacity==='0.68'"))
        env.set_active(page,False)
    finally:
        page.close()


def text_mask(env):
    for mode in ('bilingual','translationOnly'):
        configure(env,translationColor='#196428')
        env.patch(displayMode=mode)
        page=fixture(env,'paint-'+mode,"""
          .mask{color:transparent}
          .nofill{-webkit-text-fill-color:transparent}
          .gradient{background:linear-gradient(red,blue) text;-webkit-text-fill-color:transparent}
          .mask span{color:black}
          .ink{color:transparent;-webkit-text-fill-color:#222}
          .outline{-webkit-text-fill-color:transparent;-webkit-text-stroke:1px black}
          .filtered{filter:opacity(0)}
        ""","""<main>
          <p id=hide class=mask>SecretInvisibleWords</p>
          <p id=second class=nofill>SecretEmptyFill</p>
          <h2 class=gradient><span>Read the visible heading now.</span></h2>
          <p class=mask><span>Public child with real text.</span></p>
          <p class=outline>Read the outlined text.</p>
          <p class=ink>Regular visible ink.</p>
          <p class=filtered>SecretFilteredWords</p>
          <section id=outer><p id=orig>Initially visible, later invisible.</p></section>
          <p id=colorful style="color:#a09070">Author with custom color.</p></main>""")
        try:
            mark=len(e.requests_log)
            env.set_active(page,True)
            page.wait_for_timeout(1050)
            data=[s for q in e.translate_requests(mark) for s in q['texts']]
            e.check(mode+' invisible text is neither sent nor repainted',not any('Secret' in t for t in data) and
                    page.locator('#hide').text_content()=='SecretInvisibleWords' and
                    page.locator('#second').text_content()=='SecretEmptyFill')
            for term in ('Read the visible heading now.','Public child with real text.',
                         'Read the outlined text.','Regular visible ink.','Initially visible, later invisible.'):
                e.check(mode+' visible text remains eligible '+term,term in data)
            def color(selector):
                return page.evaluate("""sel=>{
                  const el=document.querySelector(sel)
                  const ctx=document.createElement('canvas').getContext('2d')
                  ctx.fillStyle=getComputedStyle(el.querySelector('pttranslation')||el).webkitTextFillColor
                  ctx.fillRect(0,0,1,1)
                  return Array.from(ctx.getImageData(0,0,1,1).data)
                }""",selector)
            e.check(mode+' original and custom foreground colors',color('#orig')==color('#colorful')==[25,100,40,255])
            for host in ('orig','outer'):
                for mask in ('mask','nofill'):
                    page.evaluate("([el,mask])=>document.getElementById(el).className=mask",[host,mask])
                    e.check(mode+' respects a live glyph mask '+host+' '+mask,color('#orig')[-1]==0)
                    page.evaluate("id=>document.getElementById(id).className=''",host)
                    e.check(mode+' recovers the requested color '+host+' '+mask,color('#orig')==[25,100,40,255])
            page.evaluate("hide.className='';second.style.webkitTextFillColor='black'")
            e.check(mode+' ordinary text is translated once unmasked',wait_for(page,lambda:
                    page.evaluate("hide.textContent.includes('译:') && second.textContent.includes('译:')"),2700))
        finally:
            page.close()


def group_visibility(env):
    for case,css in GATES.items():
        startup(env, case, css)
    changes(env)
    boundaries(env)
    child_cascade(env)
    text_mask(env)
