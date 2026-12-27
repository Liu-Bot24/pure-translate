"""Check rendered text, its placeholders and the underlying requests, together."""
from normal_content import reading
from cross_site import config,local,sent
from social_input import wait_for
import run_e2e as e


def token_visibility(env):
    rule=dict(id='user',name='hidden',matches=['forum.example'],enabled=True,action='inherit',
              include='',exclude='.excluded',css='',overrides={})
    for mode in ('bilingual','translationOnly'):
        config(env,displayMode=mode,rules=[rule])
        page=local(env,'forum.example','''<style>#private,#secret{display:none}
        #narrow{width:76px;height:22px;overflow:hidden;white-space:nowrap}
        .clear{color:transparent}.shadow{color:transparent;text-shadow:0 0 0 #222}
        .combo{filter:brightness(.9) opacity(0)}
        </style><main>
        <p id=inline>Read this command now <code>run<span id=private>PrivateToken</span><span class=combo>PrivateFilter</span><span class=clear>PrivateClear</span><span aria-hidden=true>PrivateAria</span><span class=excluded>PrivateExcluded</span><i>here</i></code> today.</p>
        <p id=narrow>Apply <code>go<span id=secret>PrivateReader</span></code> now.</p>
        <p id=normal>Read this carefully <code>show</code> today.</p>
        <p id=iso class=combo>PrivateCombo</p>
        <p style="filter:opacity(.5)">Visibly dimmed text remains ordinary prose.</p>
        <h2 class=shadow>Weekly newsletters</h2>
        <x-title><template shadowrootmode=open>
            <h2 style="background:linear-gradient(red,blue) text;-webkit-text-fill-color:transparent"><slot></slot></h2>
        </template><span>Visible heading from a slot.</span></x-title>
        <x-title><template shadowrootmode=open><h2 class=clear style="color:transparent"><slot></slot></h2></template>
        <span>PrivateSlot</span></x-title>
        <p class=clear>PrivateBare</p></main>''')
        e.mock_replies.update({'Read this command now <x1/> today.':'请执行 <x1/> 。',
            'Read this carefully <x1/> today.':'请查看 <x1/> 。',
            'Apply <x1/> now.':'请仔细阅读下面的说明后再执行 <x1/> 。'})
        try:
            mark=len(e.requests_log)
            env.set_active(page,True)
            page.wait_for_timeout(1800)
            calls=sent(mark)
            e.check(mode+' no hidden phrases in translation requests',not any('Private' in t for t in calls))
            e.check(mode+' clear shadow, slotted gradient and partial opacity are readable',
                    all(word in calls for word in ['Weekly newsletters','Visible heading from a slot.',
                        'Visibly dimmed text remains ordinary prose.']))
            e.check(mode+' code contents stay represented by placeholders',
                     'Read this command now <x1/> today.' in calls and not any('runhere' in s for s in calls))
            if mode=='bilingual':
                inline=page.locator('#inline pttranslation')
                e.check('copied code keeps visible words and omits protected descendants',
                        inline.count()==1 and 'Private' not in inline.text_content() and 'runhere' in inline.text_content())
                e.check('ordinary readable code stays in the copy',page.locator('#normal pttranslation code').all_text_contents()==['show'])
            else:
                entries=[r for r in reading(env,page) if 'Apply' in r['source']]
                e.check('separate reading never discloses protected placeholder text',
                        bool(entries) and 'go' in entries[0]['source'] and not any('Private' in str(r) for r in entries))
            env.set_active(page,False)
            e.check(mode+' original and its protected nodes remain owned by the site',
                    wait_for(page,lambda:page.locator('#inline pttranslation').count()==0) and
                    page.locator('#private').text_content()=='PrivateToken' and not page.locator('#private').is_visible())
        finally:
            page.close()


def dynamic_paint(env):
    for mode in ('translationOnly','bilingual'):
        config(env,displayMode=mode,translationColor='#ee1122',displayStyle='blur',fontScale=125)
        page=local(env,'look.example','''<style>
        main{color:#222} #wide{color:#222} #styled{color:#3a4650} #styled b{font-weight:bold}
        #bilingual>*{color:#324556} #substrate{color:#708090}
        #tint{-webkit-text-fill-color:transparent} #tint span{-webkit-text-fill-color:currentColor}
        .mask{-webkit-text-fill-color:transparent}
        .grad{background:linear-gradient(red,blue) text;-webkit-text-fill-color:transparent}
        .hidePaint{color:transparent;-webkit-text-fill-color:transparent}
        .hiddenByFilter{filter:opacity(0)} .hiddenBySize{font-size:0}
        </style><main>
        <p id=wide>Comparing the usual ink on a heading.</p>
        <p id=styled>How to travel by <b>rail</b> in the summer.</p>
        <p id=bilingual>This author likes a specific color.</p>
        <p id=tint><span>Take an evening walk near the harbour.</span></p>
        <section id=wrap><p id=substrate>Afterward, the text will fade out.</p></section>
        <p id=alpha>This is the daily newsletter.</p>
        <p id=sizeBox>Contact the team this morning.</p>
        <h2 class=grad id=grade>Today's featured story.</h2></main>''')
        e.mock_replies['How to travel by <g1>rail</g1> in the summer.']='夏天如何乘坐<g1>火车</g1>旅行。'
        try:
            env.set_active(page,True)
            page.wait_for_timeout(1500)
            def ink(name):
                return page.evaluate("""name=>{
                  const box=document.getElementById(name)
                  const node=box.querySelector('pttranslation')||box.querySelector('[data-pt-render]')||box
                  const c=document.createElement('canvas').getContext('2d')
                  c.fillStyle=getComputedStyle(node).webkitTextFillColor
                  c.fillRect(0,0,1,1)
                  return [Array.from(c.getImageData(0,0,1,1).data),/译:|夏天/.test(node.textContent)]
                }""",name)
            e.check(mode+' blur and scaling are actually applied before masking',
                    page.evaluate("""()=>{
                        const t=document.querySelector('#sizeBox pttranslation')||sizeBox
                        const s=getComputedStyle(t)
                        return s.filter.includes('blur') && parseFloat(s.fontSize)>18
                    }"""))
            for target in ('wide','styled','bilingual','substrate'):
                e.check(mode+' visible translated ink on '+target,ink(target)==[[238,17,34,255],True])
            e.check(mode+' a visible span under a transparent parent stays readable',
                    ink('tint')[0][-1]==255 and ink('tint')[1])
            page.evaluate("""wrap.className='mask';alpha.className='hiddenByFilter';
                sizeBox.className='hiddenBySize';grade.className='hidePaint'""")
            page.locator('#alpha').hover()
            page.wait_for_timeout(310)
            e.check(mode+' no exposed text on hover or after resizing',
                    page.evaluate("""getComputedStyle(alpha).filter==='opacity(0)' &&
                                      getComputedStyle(sizeBox).fontSize==='0px'"""))
            e.check(mode+' changing the gradient into a mask conceals the result',ink('grade')[0][-1]==0)
            e.check(mode+' an ancestor can still mask tinted text',ink('substrate')[0][-1]==0)
            page.evaluate("wrap.className='hiddenBySize'")
            e.check(mode+' scaled text follows a parent reduced to zero size',
                    page.evaluate("getComputedStyle(substrate.querySelector('pttranslation')||substrate).fontSize==='0px'"))
            page.evaluate("wrap.className='';grade.className='grad';sizeBox.className=''")
            e.check(mode+' restored ink after the mask is lifted',
                    ink('substrate')==[[238,17,34,255],True] and ink('grade')[1])
            env.set_active(page,False)
            e.check(mode+' markers and text are released',
                    wait_for(page,lambda:page.locator('[data-pt-ink],pttranslation').count()==0) and
                    page.locator('#tint span').text_content()=='Take an evening walk near the harbour.')
        finally:
            page.close()


def tinted_pixels(page, selector):
    # A highlighted range can paint while its DOM color is transparent.
    import base64
    png=page.screenshot(clip=page.locator(selector).bounding_box())
    return page.evaluate("""async png=>{
        const b=Uint8Array.from(atob(png),v=>v.charCodeAt(0))
        const img=await createImageBitmap(new Blob([b],{type:'image/png'}))
        const c=new OffscreenCanvas(img.width,img.height).getContext('2d')
        c.drawImage(img,0,0)
        const data=c.getImageData(0,0,img.width,img.height).data
        let n=0
        for(let i=0;i<data.length;i+=4)if(data[i]>data[i+1]+55)n++
        return n
    }""",base64.b64encode(png).decode())


def partial_ink(env):
    config(env,displayMode='translationOnly',translationColor='#ee1122',displayStyle='plain',fontScale=125)
    page=local(env,'look.example','''<style>body{background:white;color:black}
        label{display:block} .noColor{color:transparent}.noFill{-webkit-text-fill-color:transparent}
        </style><main><label id=part><input type=checkbox> Tick to confirm</label></main>''')
    try:
        env.set_active(page,True)
        e.check('a translated checkbox caption is tinted',wait_for(page,lambda:
                '译:' in page.locator('#part').inner_text()) and tinted_pixels(page,'#part')>25)
        for mask in ['noColor','noFill']:
            page.evaluate('name=>part.className=name',mask)
            e.check('highlight respects '+mask,tinted_pixels(page,'#part')==0)
            page.evaluate("part.className=''")
            e.check('tint returns after '+mask,tinted_pixels(page,'#part')>25)
        page.locator('input').check()
        e.check('checkbox remains interactive',page.locator('input').is_checked())
        env.set_active(page,False)
        e.check('no leftover highlight',wait_for(page,lambda:
                page.evaluate("!CSS.highlights.has('pure-translate-fragment')")))
    finally:
        page.close()


def hover_ink(env):
    for mode in ('translationOnly','bilingual'):
        config(env,displayMode=mode,translationColor='#ee1122',displayStyle='plain')
        page=local(env,'look.example','''<style>body{background:white;color:black}
            section,section>*{display:block;width:540px;height:60px;margin:0 0 8px}
            .sensitive:hover, .sensitive:focus-within{-webkit-text-fill-color:transparent}
            .gradient{background:linear-gradient(red,blue) text;-webkit-text-fill-color:transparent}
            .sensitive:hover .gradient{background:none;color:transparent}
            </style><main>
            <section class=sensitive id=phrase><p style="color:#333">There is a meeting at noon in the hall.</p></section>
            <section class=sensitive id=choice><label><input type=checkbox> Tick to confirm</label></section>
            <section class=sensitive id=heading><h3 class=gradient>A sunny forecast today.</h3></section>
            <section class=sensitive id=normal><p>News bulletin, more reports later.</p></section>
            <section id=control><p>The weather is warm and the sky is clear.</p></section></main>''')
        try:
            page.mouse.move(0,0)
            env.set_active(page,True)
            assert wait_for(page,lambda:page.evaluate(
                "[...document.querySelectorAll('section')].every(el=>el.textContent.includes('译:'))"))
            mark=len(e.requests_log)
            for selector in ('#phrase','#choice','#heading','#normal','#control'):
                before=tinted_pixels(page,selector)
                page.locator(selector).hover()
                page.wait_for_timeout(100)
                during=tinted_pixels(page,selector)
                page.mouse.move(0,0)
                page.wait_for_timeout(100)
                after=tinted_pixels(page,selector)
                e.check(mode+' respects hover without an attribute mutation '+selector,
                        before>25 and after==before and during==(before if selector=='#control' else 0))
            page.locator('input').focus()
            page.wait_for_timeout(110)
            e.check(mode+' focus within also hides the label',tinted_pixels(page,'#choice')==0)
            page.locator('input').blur()
            page.wait_for_timeout(110)
            e.check(mode+' no new requests or stranded masks on blur',
                    tinted_pixels(page,'#choice')>25 and not sent(mark))
        finally:
            page.close()


def inherited_size_and_color(env):
    config(env,displayMode='translationOnly',displayStyle='plain',fontScale=125,translationColor='#ee1122')
    page=local(env,'reading.example','''<style>
        main{font:16px Arial} p{font-size:21px} .site{color:green}
        .spoiler{color:transparent;text-shadow:0 0 8px black}
        [data-spoiler=hidden],input:checked ~ section{-webkit-text-fill-color:transparent}
        .hide{font-size:0}
        </style><main>
        <h1 id=title>News around the world.</h1>
        <p id=line>Take a walk <span class=site>outside</span> in the park.</p>
        <p id=private>Read this text <span class=spoiler>ExcludedSecret</span> today.</p>
        <input type=checkbox id=control>
        <section id=area><p id=word>Today is the first day of the new school year.</p></section>
        </main>''')
    try:
        e.mock_replies['Take a walk <g1>outside</g1> in the park.']='在公园<g1>外面</g1>散步。'
        mark=len(e.requests_log)
        env.set_active(page,True)
        assert wait_for(page,lambda:page.evaluate("word.hasAttribute('data-pt-ink') && title.hasAttribute('data-pt-size')"))
        e.check('scale from original heading and tag-defined body size',
                page.evaluate("""getComputedStyle(title).fontSize==='40px' &&
                    Math.abs(parseFloat(getComputedStyle(word).fontSize)-26.25)<.01"""))
        e.check('inline color and hidden content remain under site control',
                not any('ExcludedSecret' in text for text in sent(mark)) and page.evaluate("""()=>{
                    const ink=selector=>getComputedStyle(document.querySelector(selector)).webkitTextFillColor
                    return ink('.site')==='rgb(0, 128, 0)' && ink('.spoiler')==='rgba(0, 0, 0, 0)'
                }"""))
        page.evaluate("word.className='hide'")
        e.check('site hide class beats scaling',page.evaluate("getComputedStyle(word).fontSize==='0px'"))
        page.evaluate("word.className=''; area.dataset.spoiler='hidden'")
        e.check('custom attribute masks a tinted source',wait_for(page,lambda:tinted_pixels(page,'#word')==0))
        page.evaluate("delete area.dataset.spoiler")
        e.check('author can reveal it again',wait_for(page,lambda:tinted_pixels(page,'#word')>25))
        page.locator('#control').check()
        e.check('a checkbox alone can hide text',wait_for(page,lambda:tinted_pixels(page,'#word')==0))
        page.locator('#control').uncheck()
        e.check('unchecking restores tinted text',wait_for(page,lambda:tinted_pixels(page,'#word')>25))
    finally:
        page.close()


def projected_tokens(env):
    for mode in ('bilingual','translationOnly'):
        config(env,displayMode=mode)
        page=local(env,'forum.example','''<style>#post.hide #shown{display:none}
        #narrow{width:86px;height:22px;overflow:hidden;white-space:nowrap}</style><main>
        <p id=post>Copy this <code>go<span id=box>UnassignedWord</span><span id=secret>ClosedWord</span><i id=shown>VisibleToken</i></code> now.</p>
        <p id=narrow>Try <code>run<span id=unshown>ClippedWord</span></code> today.</p>
        <p id=notice>Read <code>first</code> tonight.</p></main>''')
        page.evaluate("""()=>{
          for(const [id,mode] of [['box','open'],['secret','closed'],['unshown','open']]){
            document.getElementById(id).attachShadow({mode}).innerHTML='<span>Visible</span>'
          }
          const d=document.createElement('details')
          d.innerHTML='<summary>Label</summary>NonSummary'
          document.querySelector('#notice code').append(d)
        }""")
        e.mock_replies.update({'Copy this <x1/> now.':'现在复制 <x1/>。',
            'Try <x1/> today.':'今天在本机测试这段较长的译文 <x1/>。','Read <x1/> tonight.':'今晚阅读 <x1/> 。'})
        try:
            mark=len(e.requests_log)
            env.set_active(page,True)
            page.wait_for_timeout(1450)
            captions=page.locator('pttranslation').all_text_contents()
            entries=reading(env,page)
            combined=str([captions,entries,sent(mark)])
            e.check(mode+' unprojected and folded words never surface',
                    len(sent(mark))>=3 and entries and
                    all(word not in combined for word in ['UnassignedWord','ClosedWord','ClippedWord','NonSummary']))
            if mode=='bilingual':
                code=page.locator('#post pttranslation code')
                e.check('visible parts of tokens and summaries survive',
                        code.all_text_contents()==['goVisibleToken'] and any('Label' in x for x in captions))
                for action,expected in [("shown.style.display='none'",'go'),("shown.style.display=''",'goVisibleToken'),
                                        ("post.className='hide'",'go'),("post.className=''",'goVisibleToken')]:
                    page.evaluate(action)
                    e.check('copy follows '+action,wait_for(page,lambda:code.all_text_contents()==[expected]))
                e.check('style changes do not retranslate placeholders',len(sent(mark))==3)
        finally:
            page.close()


def hidden_copies(env):
    for mode in ('bilingual','translationOnly'):
        config(env,displayMode=mode)
        p=local(env,'forum.example','''<style>
          #private,.concealed #child,.concealed #direct,#cut.masked #late{display:none}
          #cut{width:90px;height:22px;overflow:hidden;white-space:nowrap}
          .katex-mathml{position:absolute;clip:rect(1px,1px,1px,1px)}
        </style><main>
          <p id=code>Read this <code>go<span id=clear>ClearSlot</span><span id=off>OffSlot</span><span id=on>ShownSlot</span></code> carefully.</p>
          <p id=cut>Copy the token <code>go<span id=reader>ReaderSlot</span><b id=late>ReaderInitially</b></code> now.</p>
          <p id=equation>Refer to <span class=katex><span class=katex-mathml>ClippedMath</span><span
            class=katex-html aria-hidden=true>x²<span id=private>HiddenMath</span></span></span> today.</p>
          <p id=native>Consider <math><mrow><mi>x</mi><mo>+</mo><mi>y</mi></mrow></math> together.</p>
          <section id=outer><p id=whole>Type this <code id=direct>JustCode</code> now.</p>
          <p id=changing>Copy the result <code>go<span id=child>OnlyInitially</span></code> now.</p></section>
        </main>''')
        p.evaluate("""()=>{
          for(const [id,css] of [['clear','opacity:0'],['off','display:none'],['on',''],['reader','opacity:0']]){
            document.getElementById(id).attachShadow({mode:'open'}).innerHTML=
              '<span style="'+css+'"><slot></slot></span>'
          }
        }""")
        replies={'Read this <x1/> carefully.':'请阅读 <x1/> 。','Refer to <x1/> today.':'请参考 <x1/> 。',
                 'Copy the token <x1/> now.':'复制很长很长的文字 <x1/> 。',
                 'Type this <x1/> now.':'请看 <x1/> 。','Consider <x1/> together.':'一起看 <x1/> 。','Copy the result <x1/> now.':'复制 <x1/> 。'}
        e.mock_replies.update(replies)
        try:
            mark=len(e.requests_log)
            env.set_active(p,True)
            assert wait_for(p,lambda:len(sent(mark))>=len(replies),3400)
            p.wait_for_timeout(720)
            entries=str(reading(env,p))
            copies=str(p.locator('pttranslation').all_text_contents())
            private=['ClearSlot','OffSlot','ReaderSlot','HiddenMath','ClippedMath']
            e.check(mode+' hidden slot and formula text never enters the copy or reader',
                    'go' in entries and all(word not in entries+copies for word in private))
            e.check(mode+' local tokens stay out of requests',sorted(sent(mark))==sorted(replies))
            assert 'ReaderInitially' in entries
            p.evaluate("cut.className='masked'")
            e.check(mode+' reader drops a newly hidden token without waiting for the page rescan',
                    'ReaderInitially' not in str(reading(env,p)))
            if mode=='bilingual':
                slot=p.locator('#code pttranslation code')
                dynamic=p.locator('#changing pttranslation code')
                whole=p.locator('#whole pttranslation')
                e.check('visible slot, KaTeX visual branch and MathML are preserved',
                        slot.all_text_contents()==['goShownSlot'] and
                        p.locator('#equation pttranslation .katex').all_text_contents()==['x²'] and
                        p.locator('#native pttranslation math').all_text_contents()==['x+y'] and
                        dynamic.all_text_contents()==['goOnlyInitially'] and 'JustCode' in whole.text_content())
                for hidden in (True,False):
                    old_visible=p.evaluate("""async hide=>{
                      outer.classList.toggle('concealed',hide)
                      document.querySelector('#on').shadowRoot.firstChild.style.opacity=hide?'0':''
                      return new Promise(resolve=>requestAnimationFrame(()=>resolve(
                        [...document.querySelectorAll('pttranslation')].some(t=>/ShownSlot|OnlyInitially|JustCode/.test(t.innerText)))))
                    }""",hidden)
                    if hidden:
                        e.check('no stale local words on the first masked frame',not old_visible)
                    e.check('copy follows the slot wrapper and an ancestor above the paragraph, hidden='+str(hidden),
                            wait_for(p,lambda:slot.all_text_contents()==(['go'] if hidden else ['goShownSlot']) and
                                     dynamic.all_text_contents()==(['go'] if hidden else ['goOnlyInitially'])))
                    e.check('a whole masked token keeps the sentence and drops the copy, hidden='+str(hidden),
                            wait_for(p,lambda:whole.count()==1 and '请看' in whole.text_content() and
                                     ('JustCode' in whole.text_content())!=hidden))
                e.check('only masking changes do not retranslate the same placeholders',len(sent(mark))==len(replies))
        finally:
            for key in replies:
                e.mock_replies.pop(key,None)
            p.close()


def transparent_heading(env):
    config(env,displayMode='bilingual',translationColor='#ee1122',displayStyle='plain')
    page=local(env,'reading.example','''<style>.group{color:transparent;-webkit-text-fill-color:transparent}
      .group>span{color:green;-webkit-text-fill-color:currentColor}
      .group>span.hidden{color:transparent;-webkit-text-fill-color:transparent}
      </style><main><h2 class=group><span>Bright morning </span><span>around the lake</span></h2></main>''')
    try:
        env.set_active(page,True)
        first='h2>span:first-child'
        last='h2>span:last-child'
        e.check('each restored phrase in a transparent heading has a visible translation',
                wait_for(page,lambda:page.locator('h2>span>pttranslation').count()==2) and
                tinted_pixels(page,first)>25 and tinted_pixels(page,last)>25)
        page.locator(first).evaluate("el=>el.className='hidden'")
        e.check('each phrase still follows its own mask',tinted_pixels(page,first)==0 and tinted_pixels(page,last)>25)
    finally:
        page.close()


def group_paint(env):
    token_visibility(env)
    dynamic_paint(env)
    partial_ink(env)
    hover_ink(env)
    inherited_size_and_color(env)
    projected_tokens(env)
    hidden_copies(env)
    transparent_heading(env)
