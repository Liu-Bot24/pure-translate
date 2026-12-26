"""Element discovery regressions. Chromium, an isolated profile and loopback replies only."""
from pathlib import Path
import sys

import run_e2e as e
from local_browser import local_browser
from normal_content import reading


def start(env, mode, path, html, scope='main', include=''):
    env.settings(displayMode=mode, range=scope, translateTitle=False, smartContext={'enabled':False},
                 rules=[{'id':'scope', 'name':'test', 'enabled':True, 'action':'inherit', 'overrides':{},
                         'matches':['127.0.0.1'], 'include':include, 'exclude':'.excluded'}])
    env.message({'type':'clearCache'})
    e.PAGES[path] = '<!doctype html><html lang="en"><meta charset="utf-8"><body>' + html
    page = env.open(path, 1280, 1200)
    mark = len(e.requests_log)
    env.set_active(page, True)
    return page, mark


def sent(mark):
    return [s for req in e.translate_requests(mark) for s in req['texts']]


def wait_for(page, predicate, timeout=1600):
    for _ in range(timeout // 50):
        if predicate():
            return True
        page.wait_for_timeout(50)
    return predicate()


def stop(env, page):
    env.set_active(page, False)
    page.wait_for_timeout(220)


def reveal(env, mode):
    prompts = ['Forest opening', 'Rain timetable', 'New route', 'Guide update', 'Trail times', 'Morning ferry']
    for i, text in enumerate(prompts):
        e.mock_replies[text] = '已显示第' + str(i) + '项'
    page, mark = start(env, mode, '/reveals', """
        <style>
        .fold .inside{content-visibility:hidden}
        .sr-only,.visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}
        @media (min-width:1100px){#r5{visibility:hidden}}
        </style>
        <p id=base>Public control paragraph</p>
        <p id=r0 style="content-visibility:hidden">Forest opening</p>
        <div id=holder class=fold><p class=inside id=r1>Rain timetable</p></div>
        <p id=r2 class=sr-only>New route</p>
        <p id=r3 class=visually-hidden>Guide update</p>
        <p id=r4 aria-hidden=TRUE>Trail times</p>
        <p id=r5>Morning ferry</p>
        <p class=sr-only id=stay>KeepForAssistiveTechnology</p>
        <p aria-hidden=true id=concealed>NeverReadHidden</p>
        <p style="content-visibility:hidden">NeverReadConcealed</p>
        <div class=excluded><p id=private class=sr-only>NeverReadExcluded</p></div>
        <div translate=no><p class=sr-only id=no>NeverReadOptOut</p></div>
        <section hidden><p id=inner class=sr-only>NeverReadNested</p></section>
    """)
    try:
        wait_for(page, lambda:'译:' in page.locator('#base').inner_text())
        page.wait_for_timeout(230)
        e.check(mode+' no hidden requests on load',sent(mark)==['Public control paragraph'])
        page.evaluate("""()=>{
          r0.style.contentVisibility='visible';holder.classList.remove('fold');
          for(const id of ['r2','r3','private','no','inner']) document.getElementById(id).className='normal';
          r4.setAttribute('aria-hidden','false');
          stay.classList.add('normal');concealed.setAttribute('aria-hidden','True')
        }""")
        page.set_viewport_size({'width':1000,'height':1200})
        wait_for(page,lambda:page.evaluate("Array.from(document.querySelectorAll('[id^=r]')).every(el=>el.textContent.includes('已显示'))"))
        for i, text in enumerate(prompts):
            e.check(mode+' visible after reveal '+text, sent(mark).count(text)==1 and
                    e.mock_replies[text] in page.locator('#r'+str(i)).inner_text())
        page.evaluate("""()=>{r2.className='sr-only';r4.setAttribute('aria-hidden','TrUe')}""")
        page.wait_for_timeout(320)
        e.check(mode+' re-hidden paragraphs return to original text',
                page.locator('#r2').text_content()==prompts[2] and page.locator('#r4').text_content()==prompts[4])
        e.check(mode+' exclusions and still hidden regions stay local',
                not any(t.startswith(('NeverRead','KeepFor')) for t in sent(mark)))
        stop(env,page)
        e.check(mode+' restore after reveals',
                all(page.locator('#r'+str(i)).text_content()==text for i,text in enumerate(prompts)))
    finally:
        page.close()


def slots(env, mode):
    phrases = ['River crossing','Hilltop view','Valley trail','Seasonal path','Winter train']
    for text in phrases:
        e.mock_replies[text] = '译文' + str(phrases.index(text))
    page, mark = start(env,mode,'/distribution',"""
        <style>x-sign{display:block}p{margin:3px}</style>
        <p>Ordinary trail guide</p>
        <x-sign id=a><template shadowrootmode=open><slot name=old></slot></template>
          <p id=p0 slot=next>River crossing</p></x-sign>
        <x-sign id=b><template shadowrootmode=open>
          <slot name=show></slot><div translate=no><slot name=private></slot></div>
        </template><p id=p1 slot=other>Hilltop view</p></x-sign>
        <x-sign id=c><template shadowrootmode=open><div></div></template>
          <p id=p2 slot=show>Valley trail</p></x-sign>
        <x-sign id=d><template shadowrootmode=open><slot name=city><p id=p3>Seasonal path</p></slot></template>
          <p slot=city>Alternate city trail</p></x-sign>
        <x-sign id=f><template shadowrootmode=open><slot name=rail></slot></template>
          <p id=p4 slot=rail>Winter train</p></x-sign>
        <x-sign id=j><template shadowrootmode=open><div><slot></slot></div></template>
          <p id=p5>Hiking in May</p></x-sign>
        <x-sign id=k><template shadowrootmode=open><div><slot></slot></div></template>
          <p id=p6>Autumn walks</p></x-sign>
        <x-sign id=g><template shadowrootmode=open>
          <div translate=no><slot name=one></slot></div><div aria-hidden=true><slot name=two></slot></div>
          <div class=excluded><slot name=three></slot></div><slot translate=no name=four></slot>
          <nav><slot name=five></slot></nav></template>
          <p>NeverSendOne</p><p>NeverSendTwo</p><p>NeverSendThree</p><p>NeverSendFour</p><p>NeverSendFive</p></x-sign>
    """)
    try:
        wait_for(page,lambda:'译文4' in page.locator('#p4').text_content())
        e.check(mode+' unassigned and fallback text stays local',
                phrases[4] in sent(mark) and not set(sent(mark)).intersection(phrases[:4]))
        page.evaluate("""()=>{
          a.shadowRoot.querySelector('slot').name='next';p1.slot='show';
          c.shadowRoot.querySelector('div').innerHTML='<slot name=show></slot>';
          d.querySelector('p').remove();
          for(const [i,n] of [...g.children].entries()) n.slot=['one','two','three','four','five'][i];
        }""")
        wait_for(page,lambda:all(t in sent(mark) for t in phrases))
        page.wait_for_timeout(320)
        for i,text in enumerate(phrases[:4]):
            e.check(mode+' moved slot '+str(i), sent(mark).count(text)==1 and
                    e.mock_replies[text] in page.locator('#p'+str(i)).inner_text())
        e.check(mode+' protected slot destinations stay local',not any('NeverSend' in t for t in sent(mark)))
        page.evaluate("""()=>{p1.slot='private';p4.slot='orphan';
            j.shadowRoot.querySelector('div').remove();
            k.shadowRoot.querySelector('div').setAttribute('translate','no');
            const replacement=document.createElement('p');replacement.slot='city';
            replacement.textContent='Second city trail';d.append(replacement)}""")
        page.wait_for_timeout(660)
        e.check(mode+' reprojected, orphaned and replaced originals restored',
                all(page.locator('#p'+str(i)).text_content()==phrases[i] for i in (1,3,4)))
        e.check(mode+' removed slot restores its projected source',page.locator('#p5').text_content()=='Hiking in May')
        e.check(mode+' disabled slot parent restores its projected source',page.locator('#p6').text_content()=='Autumn walks')
        page.evaluate("""()=>{j.shadowRoot.append(document.createElement('slot'));
            k.shadowRoot.querySelector('div').removeAttribute('translate')}""")
        wait_for(page,lambda:all('译:' in page.locator('#p'+str(i)).text_content() for i in (5,6)))
        e.check(mode+' slot can reopen without resending', all('译:' in page.locator('#p'+str(i)).text_content()
                for i in (5,6)) and sent(mark).count('Hiking in May')==sent(mark).count('Autumn walks')==1)
        e.check(mode+' changing assignments causes no duplicate requests', all(sent(mark).count(t)<=1 for t in phrases))
        stop(env,page)
        e.check(mode+' slot text and assignments preserved after restore',
                all(page.locator('#p'+str(i)).text_content()==text for i,text in enumerate(phrases))
                and page.evaluate("p1.slot==='private' && p4.slot==='orphan'"))
    finally:
        page.close()


def headings(env, mode):
    samples = [
        ('class="hero" role=banner', '<h1>Spring in Venice</h1><p>Follow us along the canals.</p>'),
        ('class="page-hero"', '<div role=heading aria-level=1>Forest cabins</div><p>Spend a night among the trees.</p>'),
        ('', '<hgroup><h1>Summer classes</h1><p>Practice drawing outdoors.</p></hgroup>'),
        ('', '<section class=hero><h1>Open the calendar</h1><p>Find an event this week.</p></section>'),
        ('class="hero"', '<h1>River ferry service</h1><div class=hero-subtitle>Explore the other shore.</div>'),
        ('class=jumbotron', '<h1>Climb the hill</h1><p>Enjoy a panoramic city view.</p>'),
    ]
    forbidden = [
        '<header><h1>AccountHome</h1><p>AccountPrivate</p></header>',
        '<header role=navigation class=hero><h1>NavigationHeader</h1><p>AccountTools</p></header>',
        '<header role=banner class=hero tabindex=0><h1>FocusableBrand</h1><p>FocusableCopy</p></header>',
        '<header class=hero><div role=heading aria-level=2>SecondaryMenu</div><p>SecondaryPanel</p></header>',
        '<header class=hero><h1>DashboardNotice</h1><div class=subtitle><a href="/">ProfilePanel</a></div></header>',
        '<header class=hero><h1>PrivateSummary</h1><div class=description><div>ProfileSummary</div></div></header>',
        '<header><hgroup><h1><button>ProfileName</button></h1><p>ProfileDescription</p></hgroup></header>',
        '<header class=hero><h1 class=excluded>HiddenHeading</h1><p>RestrictedPartner</p></header>',
        '<header class=hero><h1>GeneralAccount</h1><div>Unrelated details</div></header>',
        '<header class=hero><h1>MixedAccount</h1><p role=button>AnotherPanel</p></header>',
        '<header class=hero><h1>ProfileOwner</h1><p contenteditable>PrivateDraft</p></header>',
    ]
    markup = ''.join(f'<header id="case{i}" {attrs}>{html}<nav>MenuOutsideScope</nav></header>'
                     for i,(attrs,html) in enumerate(samples))
    page,mark=start(env,mode,'/header-pairs', """
      <style>*{margin:0;font:16px/20px sans-serif}header{display:block}</style>
      <p>Start of the article</p>"""+markup+''.join(forbidden)+"""
      <header id=late class=hero><h1>Later headline</h1></header>
      <header id=activate><h1>Changing seasons</h1><p>Enjoy the autumn colours.</p></header>
      <header id=fresh class=hero></header>
      <script>window.initialPairs=Array.from(document.querySelectorAll('body>header'),el=>el.innerText)</script>
    """)
    try:
        initial=page.evaluate('window.initialPairs')
        wait_for(page,lambda:'译:' in page.locator('body>p').inner_text())
        page.wait_for_timeout(400)
        for i in range(len(samples)):
            el=page.locator('#case'+str(i))
            e.check(mode+' semantic header '+str(i),el.inner_text().count('译:')==2)
        e.check(mode+' no menu, unsafe pair, or unpaired requests',
                set(sent(mark)) <= {'Start of the article'} | {s for i in range(len(samples))
                   for s in initial[i].splitlines() if s not in ('MenuOutsideScope','')})
        page.evaluate("""()=>{late.insertAdjacentHTML('beforeend','<p>Later paragraph</p>');
          activate.classList.add('hero');
          fresh.innerHTML='<div><h1>New collection</h1><p>Fresh arrivals</p></div>'}""")
        page.wait_for_timeout(850)
        for tag in ('late','activate','fresh'):
            e.check(mode+' late header '+tag,page.locator('#'+tag).inner_text().count('译:')==2)
        page.evaluate("""()=>{activate.classList.remove('hero');late.querySelector('p').setAttribute('role','button')}""")
        page.wait_for_timeout(500)
        e.check(mode+' header which becomes a control loses its translation',
                '译:' not in page.locator('#late').inner_text() and '译:' not in page.locator('#activate').inner_text())
        stop(env,page)
        e.check(mode+' original headings restored',page.locator('body>header').all_inner_texts()[:len(samples)]==initial[:len(samples)])
    finally:
        page.close()


def letter_titles(env,mode):
    def wraps(word):
        return ''.join('<span>'+ch+'</span>' for ch in word)
    samples=[
        ('Open hours!', '<h2>'+wraps('Open hours!')+'</h2>'),
        ("What's new?", '<h2>'+wraps("What's new?")+'</h2>'),
        ('Fresh snow', '<div role=heading aria-level=2>'+wraps('Fresh snow')+'</div>'),
        ('Art studio', '<h2><span>'+wraps('Art')+'</span> <span>'+wraps('studio')+'</span></h2>'),
        ('Year 2042', '<h2>'+wraps('Year 2042')+'</h2>'),
        ('Cascade', '<h2 class=flexChars>'+wraps('Cascade')+'</h2>'),
        ('Orchard', '<h3 class=gridChars>'+wraps('Orchard')+'</h3>'),
        ('Annual\nreports', '<h2>'+wraps('Annual')+'<br>'+wraps('reports')+'</h2>'),
        ('Cafe\u0301 lamps', '<h2>'+wraps('Cafe\u0301 lamps')+'</h2>'),
        ('Sunshine', '<h2 class=ink>'+wraps('Sunshine')+'</h2>'),
        ('Starlight', '<h2><a href="#news">'+wraps('Starlight')+'</a></h2>'),
        ('Paddling', '<a href="#lake"><h3>'+wraps('Paddling')+'</h3></a>'),
    ]
    for i,(source,_) in enumerate(samples):
        e.mock_replies[source]='展览标题'+str(i)
    html="""<style>section span{display:inline-block}h1,h2,h3,div{font:18px/26px sans-serif;margin:2px}
      .flexChars span{display:inline-flex}.gridChars span{display:inline-grid}.ink span{color:teal}
      .extra span{margin-left:4px}</style>"""
    html+=''.join('<section id=g'+str(i)+'>'+m+'</section>' for i,(_,m) in enumerate(samples))
    html+='<section><h2 class=extra>'+wraps('Albums')+'</h2><div>'+wraps('Layout')+'</div></section>'
    html+='<section><h2>'+wraps('Hill')+'<span hidden>ConcealedHeading</span>'
    html+='<span translate=no>OptOutHeading</span><span class=excluded>ExcludedHeading</span>'+wraps('tops')+'</h2></section>'
    html+="""<script>window.origins=Array.from(document.querySelectorAll('section[id]'),el=>el.innerHTML);
      window.links=Array.from(document.links);window.hits=0;
      links.forEach(el=>el.addEventListener('click',e=>{hits++;e.preventDefault()}))</script>"""
    page, mark=start(env, mode,'/letter-titles',html)
    try:
        page.wait_for_timeout(970)
        entries=reading(env,page)
        originals=page.evaluate("window.origins")
        for i,(source,markup) in enumerate(samples):
            host=page.locator('#g'+str(i))
            value=e.mock_replies[source]
            visible=value in host.inner_text()
            protected=any(row['translation']==value and row['source']==source for row in entries)
            e.check(mode+' intact heading '+str(i),sent(mark).count(source)==1 and
                    (visible or (mode=='translationOnly' and protected and host.inner_html()==originals[i])))
        e.check(mode+' explicit spacing and ordinary layout preserved',
                'A l b u m s' in sent(mark) and 'L a y o u t' in sent(mark))
        e.check(mode+' split text never forwards protected content',
                not any('Heading' in t for t in sent(mark)))
        page.evaluate('links.forEach(el=>el.click())')
        e.check(mode+' original heading links still work once',
                page.evaluate("hits===2 && links[0].hash==='#news' && links[1].hash==='#lake' && links.every(a=>a.isConnected)"))
        stop(env,page)
        e.check(mode+' letter spans and their original text restored',
                all(page.locator('#g'+str(i)).inner_html()==m for i,m in enumerate(originals)))
    finally:
        page.close()


def components(env,mode):
    page,mark=start(env,mode,'/late-components',"""
        <style>post-preview,feed-card, private-card,secret-card,closed-card,stopped-card{display:block}
        p{margin:4px}</style>
        <p id=base>Public baseline</p>
        <section><post-preview></post-preview></section>
        <section><news-item></news-item></section>
        <section><div id=mount></div></section>
        <section id=anonymous><div></div></section>
        <section><event-card>  </event-card></section>
        <section><feed-card></feed-card></section>
        <section translate=no><private-card></private-card></section>
        <section class=excluded><secret-card></secret-card></section>
        <section><closed-card></closed-card></section>
        <section><stopped-card></stopped-card></section>
    """)
    try:
        wait_for(page,lambda:'译:' in page.locator('#base').inner_text())
        page.wait_for_timeout(280)
        page.evaluate("""()=>{
          const show=(selector,copy,mode='open')=>{document.querySelector(selector).attachShadow({mode}).innerHTML=copy};
          show('post-preview','<p>New edition available</p><p translate=no>PrivateNotice</p>');
          customElements.define('news-item',class extends HTMLElement{
            connectedCallback(){this.attachShadow({mode:'open'}).innerHTML='<h2>Late headline</h2>'}
          });
          show('#mount','<p>Afternoon walk</p><input placeholder="NeverReadHint">');
          show('#anonymous div','<p>Weekend buses</p>');
          show('event-card','<p>Evening address</p>');
          show('feed-card','<div contenteditable=true>PrivateDraft</div><span hidden>HiddenNotice</span><p>Field report</p>');
          show('private-card','<p>PrivateStory</p>');show('secret-card','<p>ExcludedStory</p>');
          show('closed-card','<p>PrivateClosedComponent</p>','closed');
        }""")
        pairs=[('post-preview p:first-of-type','New edition available'),('news-item h2','Late headline'),
               ('#mount p','Afternoon walk'),('feed-card p','Field report'),
               ('#anonymous p','Weekend buses'),('event-card p','Evening address')]
        wait_for(page,lambda:all('译:' in page.locator(s).text_content() for s,_ in pairs))
        for selector,text in pairs:
            e.check(mode+' open component '+selector, sent(mark).count(text)==1 and
                    '译:' in page.locator(selector).inner_text())
        page.evaluate("""()=>{
          const root=document.querySelector('post-preview').shadowRoot;
          const heading=document.createElement('h3');heading.textContent='New headline after refresh';
          root.querySelector('p').replaceWith(heading);
          document.querySelector('feed-card').style.width='80%';
        }""")
        page.wait_for_timeout(700)
        e.check(mode+' newly watched component follows replacement and ignores size churn',
                '译:' in page.locator('post-preview h3').inner_text() and sent(mark).count('Field report')==1)
        e.check(mode+' editor, closed root and exclusions stay private',
                not any(t.startswith(('Private','Hidden','NeverRead','Excluded')) for t in sent(mark)))
        stop(env,page)
        page.evaluate("""()=>document.querySelector('stopped-card').attachShadow({mode:'open'}).innerHTML=
          '<p>After disabling translation</p>'""")
        page.wait_for_timeout(410)
        e.check(mode+' late component resources released on restore',
                'After disabling translation' not in sent(mark) and page.locator('pt-translation').count()==0 and
                page.locator('post-preview h3').text_content()=='New headline after refresh' and
                page.locator('feed-card p').text_content()=='Field report')
    finally:
        page.close()


def css_visibility(env,mode):
    visible=['Garden notice','Public schedule','Visible through gradient','Public caption','Next weather update']
    for i,text in enumerate(visible):
        e.mock_replies[text]='译文第'+str(i)+'项'
    page,mark=start(env,mode,'/css-concealment',"""
      <style>
        .tiny{position:absolute;clip:rect(0,0,0,0);width:1px;height:1px;overflow:hidden}
        .cut{clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
        .tint{color:transparent;background-clip:text;background-image:linear-gradient(blue,red)}
      </style>
      <p id=ok>Garden notice</p>
      <div class=tiny>DoNotSendAbsolute</div><p class=cut>DoNotSendInset</p>
      <div id=both class="sr-only cut">DoNotSendSecondMask</div>
      <p>Starting point <span class=tiny>DoNotSendInline</span> the visitor centre.</p>
      <p style="clip:rect(0,0,0,0);position:static">Public schedule</p>
      <p class=tint>Visible through gradient</p>
      <p id=group style="font-size:0">DoNotSendZero<span style="font-size:20px">Public caption</span></p>
      <div id=future style="font-size:0">Next weather update</div>
      <div id=unmask class=tiny>New museum hours</div>
    """)
    try:
        wait_for(page,lambda:'译文' in page.locator('#ok').inner_text())
        page.wait_for_timeout(200)
        e.check(mode+' fully clipped and zero-sized source not requested',
                not any('DoNotSend' in t for t in sent(mark)) and visible[-1] not in sent(mark)
                and 'New museum hours' not in sent(mark))
        e.check(mode+' nonapplicable clip, visible descendant and gradient remain eligible',
                all(text in sent(mark) for text in visible[:4]))
        e.check(mode+' visible child retains a readable translation under a zero-size parent',
                page.locator('#group').evaluate("""el=>{
                    const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
                    while(walker.nextNode()) if(walker.currentNode.data.includes('译文')){
                      const r=new Range();r.selectNodeContents(walker.currentNode);
                      return r.getBoundingClientRect().height>6 && r.getBoundingClientRect().width>8;
                    }
                    return false
                }"""))
        page.evaluate("""()=>{both.classList.remove('sr-only');future.style.fontSize='17px';unmask.className=''}""")
        page.wait_for_timeout(780)
        e.check(mode+' remove only one mask stays private',not any('DoNotSendSecondMask' in t for t in sent(mark)))
        e.check(mode+' restored font size and unclipped text now translate',
                all(sent(mark).count(t)==1 for t in (visible[-1],'New museum hours')))
        stop(env,page)
        e.check(mode+' restore unchanged zero-size parent and visible child',
                page.locator('#group').text_content()=='DoNotSendZeroPublic caption' and
                page.locator('#group').evaluate("el=>el.style.fontSize==='0px'"))
    finally:
        page.close()


def clipped_output(env, mode):
    if mode!='bilingual':
        return  # translation-only clipping is covered by group_layout_guard
    long='整个下午都能参观花园里的多个温室和展厅。'
    for text in ('Village gardens','Glass gallery','Wind and sunshine around the harbour','Light rain','Evening tour'):
        e.mock_replies[text]=long
    page,mark=start(env,mode,'/clip-bilingual',"""
        <style>
          main{font:16px/22px Arial}p{margin:0}
          .cut{height:24px;overflow:hidden;width:210px}
          #clamped{width:158px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
          #room{overflow:hidden;width:680px;height:90px}
          #wide{overflow:hidden;width:650px;height:32px}
        </style>
        <main>
          <p id=lost class=cut>Village gardens</p>
          <div class=cut><p id=wrapped>Glass gallery</p></div>
          <p id=clamped>Wind and sunshine around the harbour</p>
          <p id=room>Light rain</p>
          <p id=wide>Evening tour</p>
          <a href="#details" id=original>Read the guide</a>
        </main>
        <script>window.baseline=document.querySelector('main').cloneNode(true);
            window.clicks=0;original.addEventListener('click',e=>{e.preventDefault();clicks++})</script>
    """)
    try:
        wait_for(page,lambda:long in page.locator('#room').inner_text())
        page.wait_for_timeout(340)
        visible={r['source'] for r in reading(env,page) if r['translation']==long and r['reason']=='layout'}
        for selector,text in [('#lost','Village gardens'),('#wrapped','Glass gallery'),
                ('#clamped','Wind and sunshine around the harbour')]:
            e.check('clipped translation available without changing '+selector,
                    text in visible and sent(mark).count(text)==1 and page.locator(selector).inner_html()==text)
        e.check('overflow hidden with enough room still shows translations',
                not visible.intersection(['Light rain','Evening tour']) and all(
                    long in page.locator('#'+key).inner_text() for key in ['room','wide']))
        page.locator('#wide').evaluate("n=>n.style.width='115px'")
        page.wait_for_timeout(465)
        e.check('a newly clipped bilingual result moves without a second request',
                page.locator('#wide').text_content()=='Evening tour' and sent(mark).count('Evening tour')==1 and
                any(row['source']=='Evening tour' and row['translation']==long for row in reading(env,page)))
        page.locator('#wide').evaluate("n=>n.removeAttribute('style')")
        page.locator('#original').click(timeout=2000)
        e.check('nearby link still works once',page.evaluate('window.clicks===1'))
        stop(env,page)
        e.check('restore complete card structure',page.evaluate("document.querySelector('main').isEqualNode(baseline)"))
    finally:
        page.close()


def site_rules(env,mode):
    from social_input import open_fixture

    for host in ('forum.invalid','x.com'):
        include='.article, #daily, [data-section="report"], .headline.safe'
        rules=[] if host=='x.com' else [{'id':'dynamic','name':'dynamic','matches':[host],
                  'action':'inherit','enabled':True,'include':include,'exclude':'.excluded, [data-region="private"]','overrides':{}}]
        env.message({'type':'clearCache'})
        env.settings(range='main',displayMode=mode,translateTitle=False,smartContext={'enabled':False},rules=rules)
        if host=='x.com':
            initial='data-testid=tweetText'
            variants=[('',"n.dataset.testid='tweetText'","n.removeAttribute('data-testid')"),
                      ('dir=auto',"n.className='text-body whitespace-pre-wrap'","n.className='text-body'"),
                      ('class="text-body whitespace-pre-wrap"',"n.dir='auto'","n.dir='ltr'")]
        else:
            initial='class=article'
            variants=[('',"n.className='article'","n.className='other'"),
                      ('',"n.id='daily'","n.removeAttribute('id')"),
                      ('',"n.dataset.section='report'","n.dataset.section='calendar'"),
                      ('class="headline"',"n.classList.add('safe')","n.classList.remove('safe')"),
                      ('class="article excluded"',"n.classList.remove('excluded')","n.classList.add('excluded')"),
                      ('class=article data-region=private',"n.dataset.region='public'","n.dataset.region='private'")]
        names=['Window garden '+str(i) for i in range(len(variants))]
        for i,text in enumerate(names):
            e.mock_replies[text]='天台花园'+str(i)
        html=f'<div {initial}><p>Always visible to the reader</p></div>'
        html+=''.join(f'<div data-row="{i}" {attrs}><p>{names[i]}</p></div>'
                      for i,(attrs,_,_) in enumerate(variants))
        html+=f'''<p>NeverSendUnrelated</p>
          <div {initial}><p translate=no>NeverSendHidden</p><div contenteditable=true>NeverSendDraft</div></div>'''
        p=open_fixture(env,'https://'+host+'/updates',html)
        try:
            mark=len(e.requests_log)
            env.set_active(p,True)
            wait_for(p,lambda:bool(sent(mark)))
            p.wait_for_timeout(170)
            e.check(mode+' '+host+' initial include scope',sent(mark)==['Always visible to the reader'])
            rows=p.locator('div[data-row]').all()
            for el,(_,enable,_) in zip(rows,variants):
                el.evaluate('n=>{'+enable+'}')
            wait_for(p,lambda:all('天台花园' in n.inner_text() for n in rows))
            for i,el in enumerate(rows):
                e.check(mode+' '+host+' enter scope '+str(i),sent(mark).count(names[i])==1 and
                        e.mock_replies[names[i]] in el.inner_text())
            for el,(_,_,disable) in zip(rows,variants):
                el.evaluate('n=>{'+disable+'}')
            p.wait_for_timeout(550)
            e.check(mode+' '+host+' leaving scope restores all originals',
                    all(el.text_content()==n for el,n in zip(rows,names)))
            p.evaluate("""()=>{for (const el of document.querySelectorAll('[data-row]')){
                el.querySelector('p').textContent='NeverSendLate';el.classList.add('elsewhere')}}""")
            p.wait_for_timeout(430)
            e.check(mode+' '+host+' unrelated, revoked and private text stay local',
                    not any('NeverSend' in s for s in sent(mark)))
            stop(env,p)
        finally:
            p.close()


def changed_wrapper(env,mode):
    page,mark=start(env,mode,'/changing-wrapper',"""
      <style>
        .folded .copy {display:none}
        .expanded .copy {display:contents}
      </style>
      <p>Introductory paragraph</p>
      <section id=toggle class=folded><span class=copy>Spring market hours</span></section>
      <section id=inside class=folded><div class=copy><p>Autumn concert guide</p></div></section>
      <section id=secret translate=no class=folded><span class=copy>PrivateNever</span></section>
      <section id=quiet class=folded><span class=copy>PrivateClosed</span></section>
      <section id=boundary class=folded><span class="copy excluded">PrivateExcluded</span></section>
    """)
    try:
        phrases=['Spring market hours','Autumn concert guide']
        wait_for(page,lambda:bool(sent(mark)))
        page.wait_for_timeout(180)
        e.check(mode+' folded nodes not requested',sent(mark)==['Introductory paragraph'])
        def switch(value):
            page.evaluate("""v=>{for(const el of document.querySelectorAll('section:not(#quiet)'))el.className=v}""",value)
            page.wait_for_timeout(630)
        switch('expanded')
        e.check(mode+' parent class reveals boxless text and paragraphs',
                all(sent(mark).count(t)==1 for t in phrases) and all('译:' in page.locator('#'+s).inner_text() for s in ('toggle','inside')))
        switch('folded')
        e.check(mode+' hidden again leaves no visible sibling translation',
                not any('译:' in page.locator('#'+s).inner_text() for s in ('toggle','inside')))
        switch('expanded')
        e.check(mode+' reveal again uses cached result and respects exclusions',
                all('译:' in page.locator('#'+s).inner_text() for s in ('toggle','inside')) and
                all(sent(mark).count(t)==1 for t in phrases) and not any('Private' in t for t in sent(mark)))
        stop(env,page)
        e.check(mode+' original text inside wrappers restored',
                [page.locator('#'+s).inner_text() for s in ('toggle','inside')]==phrases)
    finally:
        page.close()


def article_and_labels(env,mode):
    page,mark=start(env,mode,'/article-semantics',"""
      <style>p,h1,h2,article,div,li,blockquote,section{margin:0;font:16px/22px Arial}</style>
      <div role=article><header><h1>Spring photography</h1><p>Learn about natural lighting.</p>
        <nav><a href="#account">NeverReadAccount</a></nav><button>NeverReadTools</button></header>
        <p>Article opening</p><footer>NeverReadSignature</footer></div>
      <section role=article><header><h2>Summer crafts</h2><p>Build a summer lantern.</p></header></section>
      <div role=article><header><h2><a href="#user">NeverReadAuthor</a></h2><p>NeverReadUpdated</p></header></div>
      <div role=article><header><h2>NeverReadStats</h2><p class=excluded>NeverReadProfile</p></header></div>
      <figure><figcaption>Riverside view</figcaption></figure>
      <table><caption>Visiting hours</caption><tbody><tr><th>Destination</th><td>Lake town</td></tr></tbody></table>
      <dl><dt>Time needed</dt><dd>Half a day</dd></dl>
      <details><summary>How to get there</summary><p>NeverReadClosed</p></details>
      <fieldset><legend>Schedule preference</legend><label><input type=checkbox id=choice>Morning departures</label></fieldset>
      <article><blockquote>Our first visit</blockquote><time>Next Monday</time></article>
      <div><input placeholder="NeverReadHint" value="NeverReadValue" title="NeverReadTitle"></div>
      <div translate=no>NeverReadExcluded</div>
      <script>window.oldInput=choice;window.ticks=0;choice.addEventListener('change',()=>ticks++)</script>
    """)
    try:
        wait_for(page,lambda:'Next Monday' in sent(mark))
        page.wait_for_timeout(330)
        for name in ['Spring photography','Learn about natural lighting.','Summer crafts','Build a summer lantern.']:
            e.check(mode+' non-interactive article header '+name,sent(mark).count(name)==1)
        ordinary=['Article opening','Riverside view','Visiting hours','Destination','Lake town','Time needed',
                  'Half a day','How to get there','Schedule preference','Morning departures','Our first visit','Next Monday']
        for name in ordinary:
            e.check(mode+' ordinary semantics '+name,sent(mark).count(name)==1)
        e.check(mode+' no navigation, hidden, private or attribute requests',not any('NeverRead' in s for s in sent(mark)))
        page.locator('#choice').click(timeout=2000)
        e.check(mode+' original checkbox still works once',page.evaluate('oldInput===choice && choice.checked && ticks===1'))
        stop(env,page)
        e.check(mode+' user choice retained on restore',page.evaluate('oldInput===choice && choice.checked && ticks===1'))
    finally:
        page.close()


def glyph_rows(env,mode):
    def glyphs(word):
        return ''.join('<span>'+v+'</span>' for v in word)
    html="""<style>h2{display:flex;flex-wrap:wrap;font:24px/32px sans-serif;margin:8px;width:420px}
      #locked{flex-wrap:nowrap;width:130px}#reverse{flex-direction:row-reverse}#ordered span:first-child{order:2}
      @media(max-width:680px){#openrow{flex-wrap:nowrap}}</style>"""
    for key,word in [('openrow','Harmony'),('locked','Lakeside'),('reverse','Reverse'),('ordered','Rearrange')]:
        html+=f'<h2 id={key}>'+glyphs(word)+'</h2>'
    html+='<h2 id=separate><span>Early flights</span> <span>Ticket desk</span></h2>'
    html+='<h2 id=blocked>'+glyphs('Map')+'<span translate="no">LocalOnly</span></h2>'
    html+='<h2 id=buttons><button>One</button><button>Two</button></h2>'
    html+="""<script>window.keep=[...openrow.children];
      window.oldPositions=keep.map(el=>el.getBoundingClientRect().left);
      window.lockedBefore=locked.innerHTML;</script>"""
    e.mock_replies.update({'Harmony':'和谐共处','Lakeside':'湖畔','Harmons':'新的标题'})
    page, mark=start(env,mode,'/glyph-rows',html)
    try:
        page.wait_for_timeout(850)
        cards=reading(env,page)
        e.check(mode+' read flex letters in order once',sent(mark).count('Harmony')==1 and sent(mark).count('Lakeside')==1)
        e.check(mode+' fixed flex row stays intact, its text is in the reader',page.evaluate('locked.innerHTML===lockedBefore')
                and any(r['translation']=='湖畔' for r in cards))
        e.check(mode+' do not join reordered, private or unrelated layout items',
                not {'Rearrange','Reverse','Early flights Ticket desk','OneTwo'}.intersection(sent(mark))
                and not any('LocalOnly' in t for t in sent(mark))
                and {'Early flights','Ticket desk','One','Two'}<=set(sent(mark)))
        if mode=='bilingual':
            e.check('wrapping flex title uses a line below without displacing original letters',page.evaluate("""()=>{
                const t=openrow.querySelector('pt-translation');
                return t?.textContent==='和谐共处' && t.getBoundingClientRect().top>=keep[0].getBoundingClientRect().bottom-1
                    && keep.every((el,i)=>el===openrow.children[i] && Math.abs(el.getBoundingClientRect().left-oldPositions[i])<1)
                }"""))
        else:
            e.check('unmappable letters stay intact with a readable translation',any(r['translation']=='和谐共处' for r in cards))
        page.set_viewport_size({'width':600,'height':780})
        page.wait_for_timeout(500)
        e.check(mode+' switching to nowrap does not crowd the row',
                page.locator('#openrow').text_content()=='Harmony' and
                any(r['translation']=='和谐共处' for r in reading(env,page)))
        page.evaluate("keep[6].firstChild.data='s'")
        page.wait_for_timeout(700)
        e.check(mode+' website update to a single glyph refreshes the full title',
                sent(mark).count('Harmons')==1 and any(r['translation']=='新的标题' for r in reading(env,page)))
        stop(env,page)
        e.check(mode+' preserve page edits and letter ownership',
                page.evaluate("openrow.textContent==='Harmons' && keep.every((n,i)=>n===openrow.children[i])"))
    finally:
        page.close()


def visible_runs(env,mode):
    letters=''.join(f'<span>{c}</span>' for c in 'Harbour')
    sentence='Follow the <g1>river trail</g1> past the mill.'
    e.mock_replies.update({sentence:'沿着<g1>河畔小道</g1>路过磨坊。','Harbour':'港口','First action':'操作一','Second action':'操作二'})
    page,mark=start(env,mode,'/visible-runs',f"""
      <style>.tiny{{font-size:0}}.tiny span,.tiny a{{display:inline-block;font-size:18px}}</style>
      <p class=tiny id=story><span>Follow the </span><a href="#map">river trail</a><span> past the mill.</span></p>
      <h2 class=tiny id=word>{letters}</h2>
      <div class=tiny id=bar>HiddenRunProbe<button>First action</button><button>Second action</button></div>
      <script>window.link=story.querySelector('a');window.clicked=0;link.addEventListener('click',e=>{{e.preventDefault();clicked++}});
        window.original=[story.innerHTML,word.innerHTML,bar.innerHTML]</script>""")
    try:
        wait_for(page,lambda:sentence in sent(mark) and 'Harbour' in sent(mark))
        for current in (mode,'translationOnly' if mode=='bilingual' else 'bilingual'):
            if current!=mode:
                env.patch(displayMode=current)
            page.wait_for_timeout(480)
            label=mode+' to '+current
            if current=='bilingual':
                e.check(label+' whole readable sentence and title on zero-sized wrappers',
                  page.evaluate("""()=>[story,word].every((el,i)=>{
                    const t=el.querySelector('pt-translation')
                    if(!t || t.textContent!==['沿着河畔小道路过磨坊。','港口'][i] || getComputedStyle(el).fontSize!=='0px')return false
                    const walker=document.createTreeWalker(t,NodeFilter.SHOW_TEXT)
                    while(walker.nextNode()){
                      const r=new Range();r.selectNodeContents(walker.currentNode)
                      if(r.getBoundingClientRect().height<8)return false
                    }
                    return true
                  })"""))
            else:
                e.check(label+' keep original link and separate unalignable letters',
                        page.locator('#story').text_content()=='沿着河畔小道路过磨坊。' and
                        page.locator('#word').text_content()=='Harbour' and
                        any(row['translation']=='港口' for row in reading(env,page)))
            e.check(label+' never split sentences or join commands or reveal direct hidden words',
                    sent(mark).count(sentence)==1 and sent(mark).count('Harbour')==1 and
                    all('HiddenRunProbe' not in s and 'First action Second action' not in s and
                        s not in ('Follow the','river trail','past the mill.') for s in sent(mark)))
        page.locator('#story a').first.click(timeout=1500)
        stop(env,page)
        e.check(mode+' restored original markup and live link',
                page.evaluate("clicked===1 && link===story.querySelector('a') && [story,word,bar].every((el,i)=>el.innerHTML===original[i])"))
    finally:
        page.close()


def glyph_actions(env,mode):
    def wrap(word, tag='span'):
        return ''.join(f'<{tag}>{ch}</{tag}>' for ch in word)
    e.PAGES['/letter-actions']=f"""<!doctype html><html lang=en><style>
      .row{{display:flex;flex-wrap:wrap;font:24px/34px Arial;width:460px;margin:10px}}
      #labels{{gap:12px}} #blocks div{{display:inline-block}}
      </style><body>
      <h2 class=row id=word>{wrap('Harbour')}</h2>
      <h2 class=row id=nextword>{wrap('Station')}</h2>
      <div class=row id=other role=heading aria-level=2>{wrap('Mountain')}</div>
      <h2><a href="#lake" id=link class=row>{wrap('Sunlight')}</a></h2>
      <h2 id=blocks>{wrap('Riverside','div')}</h2>
      <h2 class=row id=labels>{wrap('MTWTF')}</h2>
      <h2 class=row id=private>{wrap('Lake')}<span hidden>PrivateText</span></h2>
      <script>window.parts=[...word.children];window.before=word.innerHTML;window.original=link.outerHTML</script>"""
    translations={'Harbour':'港口','Mountain':'山峰','Sunlight':'阳光','Riverside':'河畔','Station':'车站'}
    e.mock_replies.update(translations)
    env.settings(range='main',displayMode=mode,selectionMode='off',paragraphKey='Shift',paragraphHoldMs=240,
                 translateTitle=False,smartContext={'enabled':False},rules=[],
                 contextMenu={'page':True,'selection':True,'display':True})
    env.watch_menus()
    env.message({'type':'clearCache'})
    page=env.open('/letter-actions',1090,920)
    def choose():
        page.evaluate("""()=>getSelection().setBaseAndExtent(parts[0].firstChild,0,parts.at(-1).firstChild,1)""")
        page.wait_for_timeout(260)
    def command():
        env.command('translate-selection',page)
        page.wait_for_timeout(280)
        page.evaluate("getSelection().removeAllRanges()")
        page.wait_for_timeout(430)
    try:
        page.wait_for_timeout(270)
        mark=len(e.requests_log)
        def translated(which, value):
            el=page.locator(which)
            if mode=='bilingual':
                return value in el.text_content()
            return value not in el.text_content() and any(c['translation']==value for c in reading(env,page))
        choose()
        command()
        e.check(mode+' letter heading selection reads one word, not one entry per letter',
                sent(mark)==['Harbour'] and translated('#word','港口'))
        choose()
        e.check(mode+' letter heading selection offers restoring the paragraph',
                (env.menu('pure-translate-selection') or {}).get('title')=='还原这一段')
        command()
        e.check(mode+' shortcut restores the selected letter heading',
                page.evaluate('word.innerHTML===before') and not translated('#word','港口'))
        # A selection fallback popup must not cover the next hover target.
        page.mouse.click(850,730)
        page.locator('#nextword span').nth(2).hover(position={'x':3,'y':8},timeout=1500)
        page.keyboard.down('Shift')
        page.wait_for_timeout(780)
        page.keyboard.up('Shift')
        e.check(mode+' hover reads the whole letter heading',
                sent(mark).count('Station')==1 and translated('#nextword','车站'))
        env.set_active(page,False)
        page.wait_for_timeout(350)
        env.set_active(page,True)
        page.wait_for_timeout(850)
        e.check(mode+' semantic heading and animated boxes read as words',
                all(sent(mark).count(k)==1 for k in translations) and not any(len(t)==1 for t in sent(mark)))
        e.check(mode+' no merging independent badges or disclosing hidden names',
                all(t!='MTWTF' and 'PrivateText' not in t for t in sent(mark)))
        e.check(mode+' linked glyphs are readable without changing the click area',
                page.evaluate("link.outerHTML===original") and any(c['translation']=='阳光' for c in reading(env,page)))
        if mode=='bilingual':
            e.check('role heading shows its translation underneath',page.locator('#other').text_content()=='Mountain山峰')
            choose()
            command()
            e.check('full page individual restore leaves the other heading translated',
                    page.evaluate("word.innerHTML===before && other.textContent==='Mountain山峰'"))
        stop(env,page)
        e.check(mode+' original letters remain the same elements',page.evaluate(
            "word.innerHTML===before && parts.every((n,i)=>n===word.children[i])"))
    finally:
        page.close()


def existing_overflow(env,mode):
    if mode!='bilingual':
        return
    pieces={
        'Verify <x1/> after editing.':'编辑后核对<x1/>。',
        'New <x1/> instructions':'<x1/>这是故意写得非常长而不换行的一段说明，不能只看到开头。',
        'A very long original sentence that already overflows its box and has even more words.':'这行译文虽然短一些但也放不下。',
        'News for quiet afternoons.':'午后新闻。',
        'Choosing an evening journey.':'选晚班车。',
        'A short evening walk.':'附近公园里适合傍晚散步的几条路线。',
        'Please enjoy the collection of river birds.':'河岸鸟类图鉴。',
    }
    e.mock_replies.update(pieces)
    page,mark=start(env,mode,'/existing-overflow',"""
        <style>p{margin:0;font:16px/24px Arial}.card{overflow:hidden;width:350px;margin:12px}
        .wide{overflow-x:hidden;overflow-y:visible;width:235px}code,#more,#more pt-translation,#long pt-translation{white-space:nowrap}
        .one{height:27px}.short{width:168px}</style><main>
        <div class="card wide"><p id=wide>Verify <code>this_identifier_is_already_far_wider_than_the_container</code> after editing.</p></div>
        <div class="card wide"><p id=more>New <code>flag</code> instructions</p></div>
        <div class="card short"><p id=long style="white-space:nowrap">A very long original sentence that already overflows its box and has even more words.</p></div>
        <div class=card><p id=slide style="">News for quiet afternoons.</p></div>
        <div class="card one"><div><p id=outer>Choosing an evening journey.</p></div></div>
        <div class="card one short"><section><div><p id=small>A short evening walk.</p></div></section></div>
        <div class=card><p id=indent style="margin-left:-4px">Please enjoy the collection of river birds.</p></div>
        </main><script>window.before=document.querySelector('main').cloneNode(true)</script>""")
    try:
        page.wait_for_timeout(840)
        e.check('existing overflowing code does not remove the surrounding translation',
                page.locator('#wide pt-translation').count()==1 and page.evaluate("""()=>{
                  const t=wide.querySelector('pt-translation'), b=wide.parentElement.getBoundingClientRect()
                  return t.textContent.includes('编辑后核对') && t.querySelector('code').textContent===wide.querySelector('code').textContent &&
                   [t.firstChild,t.lastChild].every(n=>{const r=new Range();r.selectNodeContents(n);
                     const box=r.getBoundingClientRect();return box.left>=b.left-1 && box.right<=b.right+1})
                }"""))
        rows={r['source'] for r in reading(env,page) if r['reason']=='layout'}
        e.check('new horizontal overflow is still protected','New flag instructions' in rows and
                not page.locator('#more pt-translation').count())
        e.check('a shorter translation that still clips its words must not be lost',
                page.evaluate("""available=>{const t=document.querySelector('#long pt-translation');if(!t)return available;
                  const range=new Range();range.selectNodeContents(t)
                  return range.getBoundingClientRect().right<=t.closest('.card').getBoundingClientRect().right+1}""",
                  'A very long original sentence that already overflows its box and has even more words.' in rows))
        e.check('slight existing indent still renders the translated prose',
                '河岸鸟类图鉴。' in page.locator('#indent').inner_text())
        e.check('fit a second language inside a nested card when space permits',
                page.evaluate("""()=>{const t=outer.querySelector('pt-translation');if(!t)return false
                   const b=outer.closest('.card').getBoundingClientRect(),r=new Range();r.selectNodeContents(t)
                   const rect=r.getBoundingClientRect();return rect.height>5 && rect.bottom<=b.bottom+1 && rect.right<=b.right+1}"""))
        e.check('nested card that cannot fit remains available separately',
                'A short evening walk.' in rows and page.locator('#small').text_content()=='A short evening walk.')
        for axis in ['X','Y']:
            page.evaluate("axis=>slide.style.transform='translate'+axis+'(-460px)'",axis)
            page.set_viewport_size({'width':1040,'height':980})
            page.wait_for_timeout(480)
            page.evaluate("slide.style.transform=''")
            page.set_viewport_size({'width':1200,'height':1100})
            page.wait_for_timeout(560)
            e.check('offstage '+axis+' slide keeps translation on return',
                    page.locator('#slide').text_content()=='News for quiet afternoons.午后新闻。' and
                    sent(mark).count('News for quiet afternoons.')==1)
        stop(env,page)
        e.check('restore previously overflowing and nested contents',page.evaluate(
            "document.querySelector('main').isEqualNode(before)"))
    finally:
        page.close()


def article_headers(env, mode):
    pairs={'Quiet rivers this autumn':'秋日河畔','Morning walks in the park':'清晨公园漫步',
           'Cycling this weekend':'周末骑行','Follow the signs.':'请沿路标行进。',
           'River travel by rail':'沿河铁路','A guide to shore birds.':'水鸟指南。',
           'Evening in the garden':'花园傍晚','Visiting hours in July':'七月开放时间'}
    e.mock_replies.update(pairs)
    page,mark=start(env,mode,'/article-headers',"""
      <style>p,h1,h2{margin:3px}.part{display:block}</style>
      <div role=feed><div role=article><header id=feed>
        <h2>Quiet rivers this autumn</h2><p>Morning walks in the park</p>
      </header></div></div>
      <section role=region><div role=article><header><h2>Cycling this weekend</h2><p>Follow the signs.</p></header></div></section>
      <div role=feed><div role=article><header><h2>PrivateTitle</h2><p contenteditable>PrivateDraft</p></header></div></div>
      <div role=feed><div role=article><header><h2><a href="#a">PrivateProfile</a></h2><p>PrivateAlias</p></header></div></div>
      <div role=toolbar><div role=article><header><h2>PrivateTools</h2><p>PrivateActions</p></header></div></div>
      <div role=feed><div role=article><div role=menu><header><h2>PrivateMenu</h2><p>PrivateMenuDetails</p></header></div></div></div>
      <div role=navigation><div role=feed><div role=article><header><h2>PrivateNav</h2><p>PrivateSettings</p></header></div></div></div>
      <header class=hero id=heroArea><h1><span id=inside class=part>River travel by rail</span></h1>
        <p id=lead><span id=subline class=part>A guide to shore birds.</span></p></header>
      <header id=ordinary><h1>Evening in the garden</h1><p>Visiting hours in July</p></header>
      <script>window.panel=ordinary;window.original=heroArea.cloneNode(true)</script>
    """)
    try:
        page.wait_for_timeout(610)
        e.check(mode+' paired article headings in feed and region',
                all(sent(mark).count(k)==1 for k in list(pairs)[:4]))
        e.check(mode+' nested heading and lead translated',
                '沿河铁路' in page.locator('#inside').inner_text() and '水鸟指南。' in page.locator('#subline').inner_text())
        if mode=='bilingual':
            e.check('nested article parts retain layout safeguards',
                    page.locator('#heroArea pt-translation[data-pt-intro]').count()==2)
        page.evaluate("""()=>{lead.setAttribute('role','button');panel.id='hero';feed.parentElement.parentElement.setAttribute('role','toolbar')}""")
        page.wait_for_timeout(640)
        e.check(mode+' nested heading and lead stop translating together',
                page.locator('#inside').text_content()=='River travel by rail' and
                page.locator('#subline').text_content()=='A guide to shore birds.')
        e.check(mode+' entering an interactive container restores the article',
                '秋日河畔' not in page.locator('#feed').text_content())
        e.check(mode+' delayed hero id activates matching introduction',
                '花园傍晚' in page.locator('#hero').text_content())
        page.evaluate("""()=>{lead.removeAttribute('role');panel.id='ordinary';feed.parentElement.parentElement.setAttribute('role','feed')}""")
        page.wait_for_timeout(730)
        e.check(mode+' paired nested sections and feed can return without sending twice',
                '沿河铁路' in page.locator('#inside').inner_text() and '秋日河畔' in page.locator('#feed').inner_text()
                and '花园傍晚' not in page.locator('#ordinary').text_content() and all(sent(mark).count(k)==1 for k in pairs))
        e.check(mode+' protected roles and links never read',not any('Private' in t for t in sent(mark)))
        stop(env,page)
        e.check(mode+' article markup restored',page.evaluate("heroArea.isEqualNode(original)"))
    finally:
        page.close()


def live_selectors(env,mode):
    variants=[('[lang=es]', 'lang','es'), ('[aria-expanded=true]','aria-expanded','true'),
              ('[aria-current]', 'aria-current','page'), ('[itemprop=articleBody]','itemprop','articleBody'),
              ('[class~="notice"]','class','one notice'), ('[class^="topic-"]','class','topic-one'),
              ('[class$="-article"]','class','local-article'), ('[class*=content]','class','flex-content'),
              ('[class="summary"]','class','summary'), ('[class*="Blurb" i]','class','blurb')]
    phrases=['News from the '+word+' district.' for word in
             ('river','west','garden','east','station','south','museum','library','lake','north')]
    selector=','.join(item[0] for item in variants)
    for flip in [False,True]:
        env.settings(displayMode=mode,range='main',translateTitle=False,smartContext={'enabled':False},
            rules=[{'id':'selectors','name':'test','enabled':True,'action':'inherit','matches':['127.0.0.1'],
                    'overrides':{},'include':'#ready,'+selector if not flip else '',
                    'exclude':selector if flip else ''}])
        env.message({'type':'clearCache'})
        e.PAGES['/select-rules']='<!doctype html><html lang=en><p id=ready>Local control case</p>'+''.join(
            f'<section><div><p>{phrase}</p><p translate=no>ProtectedMarker</p></div></section>' for phrase in phrases)
        page=env.open('/select-rules',1130,1400)
        try:
            mark=len(e.requests_log)
            env.set_active(page,True)
            wait_for(page,lambda:'Local control case' in sent(mark))
            page.wait_for_timeout(400)
            def status():
                return page.evaluate("""()=>[...document.querySelectorAll('section p:first-child')].map(el=>el.innerText.includes('译:'))""")
            label=mode+(' exclude' if flip else ' include')
            e.check(label+' initial rule',status()==[flip]*len(variants))
            page.evaluate("""attrs=>document.querySelectorAll('section div').forEach((el,i)=>
                el.setAttribute(attrs[i][1],attrs[i][2]))""",variants)
            page.wait_for_timeout(810)
            observed=status()
            e.check(label+' react to individual class and semantic attribute changes',
                    observed==[not flip]*len(variants),','.join(variants[i][0] for i,v in enumerate(observed) if v==flip))
            page.evaluate("""attrs=>document.querySelectorAll('section div').forEach((el,i)=>
                el.removeAttribute(attrs[i][1]))""",variants)
            page.wait_for_timeout(820)
            e.check(label+' clean rollback, no unrelated content or duplicates',
                status()==[flip]*len(variants) and all(sent(mark).count(text)==1 for text in phrases)
                and not any('ProtectedMarker' in item for item in sent(mark)))
            stop(env,page)
        finally:
            page.close()


def projected_content(env,mode):
    words=['Ferries across the river','Early birds by the water','The small harbour nearby',
           'Traffic from the valley','Guides in your language','Walks through the garden',
           'Shops near the station','Travel late on Sundays']
    for i,phrase in enumerate(words):
        e.mock_replies[phrase]='已译投影第'+str(i)+'项'
    page,mark=start(env,mode,'/reproject',"""
      <style>
        x-card,x-deck,x-pass{display:block}.panel .copy{display:none}
        .panel.expanded .copy,.panel[data-state=open] .copy{display:contents}
      </style>
      <p>Ordinary light content</p>
      <x-card id=first><template shadowrootmode=open><slot style="display:none"></slot></template>
        <p id=p0>Ferries across the river</p></x-card>
      <x-card id=second><template shadowrootmode=open><slot style="visibility:hidden"></slot></template>
        <p id=p1>Early birds by the water</p></x-card>
      <x-card id=third><template shadowrootmode=open><slot style="display:block;opacity:0"></slot></template>
        <p id=p2>The small harbour nearby</p><p translate=no>StayLocalMarker</p></x-card>
      <x-deck id=leaving><template shadowrootmode=open><x-pass><template shadowrootmode=open>
        <div translate=no><slot></slot></div></template><slot></slot></x-pass></template>
        <p id=p3>Traffic from the valley</p></x-deck>
      <x-deck id=entering><template shadowrootmode=open><x-pass><template shadowrootmode=open>
        <div><slot></slot></div></template><slot></slot></x-pass></template>
        <p id=p4>Guides in your language</p></x-deck>
      <section id=deep class=panel><div><span class=copy id=p5>Walks through the garden</span></div></section>
      <section id=simple class=panel><span class=copy id=p6>Shops near the station</span></section>
      <section id=deny class=panel><div><span class="copy excluded">StayLocalExcluded</span></div></section>
      <x-card id=static><template shadowrootmode=open><slot style="display:block;opacity:0"></slot></template>
        <p id=p7>Travel late on Sundays</p></x-card>
      <script>window.nested=deck=>deck.shadowRoot.querySelector('x-pass').shadowRoot.querySelector('div')</script>
    """)
    try:
        page.wait_for_timeout(540)
        e.check(mode+' projected text only sent where visible',
                set(sent(mark))=={'Ordinary light content',words[4]})
        page.evaluate("""()=>{for(const host of [first,second,third])host.shadowRoot.querySelector('slot').removeAttribute('style')
           nested(leaving).removeAttribute('translate');nested(entering).setAttribute('translate','no');
           deep.classList.add('expanded');simple.dataset.state='open';deny.classList.add('expanded')}""")
        page.wait_for_timeout(1080)
        for i in [0,1,2,3,5,6]:
            e.check(mode+' reveal projected or boxless content '+str(i),sent(mark).count(words[i])==1 and
                    e.mock_replies[words[i]] in page.locator('#p'+str(i)).text_content())
        e.check(mode+' nested newly protected source restored',page.locator('#p4').text_content()==words[4])
        page.evaluate("""()=>{nested(leaving).setAttribute('translate','no');nested(entering).removeAttribute('translate')}""")
        page.wait_for_timeout(620)
        e.check(mode+' nested swaps stay safe without duplicate requests',
            page.locator('#p3').text_content()==words[3] and e.mock_replies[words[4]] in page.locator('#p4').text_content()
            and all(sent(mark).count(v)<=1 for v in words))
        e.check(mode+' unrevealed, excluded and opted out words stay local',
            words[7] not in sent(mark) and not any('StayLocal' in t for t in sent(mark)))
        stop(env,page)
        e.check(mode+' restore projected content',all(page.locator('#p'+str(i)).text_content()==v for i,v in enumerate(words)))
    finally:
        page.close()


def delayed_cards(env,mode):
    e.mock_replies.update({'Late evening lights':'夜晚灯火','Weather for the coast':'海岸天气',
        'The next story':'下篇文章','Market opens early':'市场提前开放','Bus departure':'公交出发时间'})
    page,mark=start(env,mode,'/delayed-cards',"""
      <style>article-card,story-card,menu-card,aside-card,notice-card{display:block}
        story-card,aside-card{width:480px;height:105px}</style>
      <p>Station information</p><article-card id=late></article-card>
      <story-card id=fixed></story-card><aside-card id=existing><span>Preparing a preview</span></aside-card>
      <menu-card id=menu></menu-card><notice-card id=solo></notice-card>
      <section translate=no><story-card id=secret></story-card></section>
      <story-card id=closed></story-card>
      <script>window.clicks=0;window.shell=existing.firstChild</script>""")
    try:
        wait_for(page,lambda:'Station information' in sent(mark))
        page.wait_for_timeout(260)
        page.evaluate("""()=>{
          const card=(host,html,mode='open')=>host.attachShadow({mode}).innerHTML=html;
          card(late,'<h2><a href="#news">Late evening lights</a></h2><p>Market opens early</p>');
          window.anchor=late.shadowRoot.querySelector('a');
          anchor.addEventListener('click',ev=>{ev.preventDefault();window.clicks++})
          card(fixed,'<p>Weather for the coast</p><p hidden>PrivateDetails</p>')
          card(existing,'<h2>The next story</h2>')
          card(menu,'<div role=menu><h2><a href="#open">Close the window</a></h2><p>Choose your action</p></div>')
          card(solo,'<h2><a href="#cmd">Bus departure</a></h2>')
          window.labels=[menu,solo].map(host=>host.shadowRoot.querySelector('h2').innerHTML);
          card(secret,'<p>PrivateSection</p>');card(document.getElementById('closed'),'<p>PrivateClosed</p>','closed')
        }""")
        wait_for(page,lambda:all(t in sent(mark) for t in ('Weather for the coast','The next story')),2200)
        page.wait_for_timeout(370)
        e.check(mode+' hydrated article heading and paragraph both readable',
            '夜晚灯火' in page.locator('#late h2').inner_text() and '市场提前开放' in page.locator('#late p').inner_text())
        e.check(mode+' discover early fixed-size and placeholder-based hydration',
            '海岸天气' in page.locator('#fixed p').first.inner_text() and '下篇文章' in page.locator('#existing h2').inner_text())
        e.check(mode+' no writes to late menu or isolated command, no access to protected or closed roots',
            page.evaluate("[menu,solo].every((host,i)=>host.shadowRoot.querySelector('h2').innerHTML===labels[i])")
            and not any('Private' in t for t in sent(mark)))
        e.check(mode+' no second link bypasses the site click handler',
                page.locator('#late h2 a').count()==1 and not page.locator('#late h2 pt-translation a').count())
        page.locator('#late h2 a').first.click(timeout=1500)
        e.check(mode+' original anchor still handles exactly one click',
            page.evaluate("window.clicks===1 && anchor===late.shadowRoot.querySelector('a') && anchor.getAttribute('href')==='#news'"))
        stop(env,page)
        e.check(mode+' restore late article, heading link and placeholder',
            page.evaluate("anchor.textContent==='Late evening lights' && anchor===late.shadowRoot.querySelector('a') && existing.firstChild===shell && shell.textContent==='Preparing a preview'"))
    finally:
        page.close()


def adjacent_labels(env,mode):
    labels={'Tour cards':'参观卡','Local workshops':'地方讲习班','Community museums':'社区博物馆',
        'Show times':'表演时间','Ticket prices':'票价','Dawn':'拂晓'}
    e.mock_replies.update(labels)
    page,mark=start(env,mode,'/separate-labels',"""
        <style>.items{font-size:0}.items span,.items a{display:inline-block;font-size:18px}
          h2{display:flex;flex-wrap:wrap;font:24px/1.5 Arial;gap:.04em}#large{gap:15px}</style>
        <p class=items id=group><a href="#tours">Tour cards</a><a href="#workshops">Local workshops</a></p>
        <p class=items id=single><a href="#museums">Community museums</a></p>
        <p class=items id=prices><span>Show times</span><span>Ticket prices</span></p>
        <h2 id=small><span>D</span><span>a</span><span>w</span><span>n</span></h2>
        <h2 id=large><span>M</span><span>T</span><span>W</span><span>T</span><span>F</span></h2>
        <script>window.actions=[];window.links=[...group.children,single.firstChild];
        links.forEach(el=>el.addEventListener('click',e=>{e.preventDefault();actions.push(el.hash)}))</script>""")
    try:
        page.wait_for_timeout(670)
        e.check(mode+' keep separate labels, standalone links and letter spacing',
                all(sent(mark).count(k)==1 for k in labels) and 'MTWTF' not in sent(mark)
                and not any('Tour cards' in t and 'Local workshops' in t for t in sent(mark)))
        e.check(mode+' no adjacent link duplicated or reassigned',
                page.locator('a').count()==3 and page.evaluate(
                    "links.every((n,i)=>n.innerText.includes(['参观卡','地方讲习班','社区博物馆'][i]))"))
        for selector in ['#group a[href="#tours"]','#group a[href="#workshops"]','#single a[href="#museums"]']:
            page.locator(selector).first.click(timeout=1450)
        stop(env,page)
        e.check(mode+' three original handlers fire once, old labels restored',page.evaluate(
            "actions.join(',')==='#tours,#workshops,#museums' && links.map(a=>a.innerText).join(',')==='Tour cards,Local workshops,Community museums'"))
    finally:
        page.close()


def changing_groups(env,mode):
    e.mock_replies.update({'Travel by':'乘坐','train today':'今日列车','Travel by train today':'今天乘火车',
        'Read the':'阅读','trail guide':'路线指南','Read the trail guide':'阅读路线指南',
        'Fire':'火焰','Firm':'公司','ewood':'木料','Check this':'查看','route map':'路线图',
        'Check this route map':'查看路线图'})
    page,mark=start(env,mode,'/changing-groups',"""
      <style>main>p{font-size:0}main span{display:inline-block;font:16px/1.35 Arial}
        h2{display:flex;flex-wrap:wrap}</style><main>
      <p id=joining><span id=j>Travel by</span><span>train today</span></p>
      <p id=leaving><span id=l>Read the </span><span>trail guide</span></p>
      <h2 id=word><span>F</span><span>i</span><span>r</span><span id=w>e</span></h2>
      <p id=sealed translate=no><span id=local>HiddenProbe</span><span>UnsentProbe</span></p>
      </main>""")
    def cards():
        return {r['translation'] for r in reading(env,page)}
    def row(which):
        return page.locator('#'+which).text_content()
    try:
        page.wait_for_timeout(740)
        e.check(mode+' initial word boundaries',sent(mark).count('Read the trail guide')==1 and
            sent(mark).count('Travel by')==sent(mark).count('train today')==sent(mark).count('Fire')==1)
        page.evaluate("""()=>{j.firstChild.data='Travel by ';l.firstChild.data='Read the';
          w.firstChild.data='ewood';local.firstChild.data='HiddenProbe '}""")
        page.wait_for_timeout(830)
        if mode=='bilingual':
            e.check(mode+' labels join without stale children',row('joining')=='Travel by train today今天乘火车')
            e.check(mode+' split sentence retires its old translation',row('leaving')=='Read the阅读trail guide路线指南')
        else:
            e.check(mode+' labels join without mixed translation',
                    row('joining')=='Travel by train today' and '今天乘火车' in cards())
            e.check(mode+' both separate parts translated',
                    row('leaving')=='阅读路线指南' and '阅读路线指南' not in cards())
        page.evaluate("""()=>{j.firstChild.data='Travel by';l.firstChild.data='Read the ';w.firstChild.data='m'}""")
        page.wait_for_timeout(850)
        if mode=='bilingual':
            e.check(mode+' split and joined outputs restore without duplication',
                row('joining')=='Travel by乘坐train today今日列车' and row('leaving')=='Read the trail guide阅读路线指南'
                and row('word')=='Firm公司')
        else:
            e.check(mode+' restoring boundaries keeps reader synchronized',
                row('joining')=='乘坐今日列车' and row('leaving')=='Read the trail guide' and row('word')=='Firm'
                and {'阅读路线指南','公司'} <= cards() and '今天乘火车' not in cards())
        e.check(mode+' rejoining asks only for new words', all(sent(mark).count(t)==1 for t in
            ['Travel by','train today','Travel by train today','Read the','trail guide','Read the trail guide','Firm'])
            and not any('Probe' in t for t in sent(mark)))
        e.delays['translate']=.5
        page.evaluate("""()=>{const p=document.createElement('p');p.id='pending';
            p.innerHTML='<span>Check this </span><span>route map</span>';document.querySelector('main').append(p)}""")
        assert wait_for(page,lambda:'Check this route map' in sent(mark))
        page.evaluate("pending.firstChild.firstChild.data='Check this'")
        page.wait_for_timeout(1450)
        e.check(mode+' late joined response cannot replace independent labels',
                row('pending')==('Check this查看route map路线图' if mode=='bilingual' else '查看路线图')
                and '查看路线图' not in cards())
        stop(env,page)
        e.check(mode+' keep site edits after restore',row('joining')=='Travel bytrain today'
                and row('leaving')=='Read the trail guide' and row('word')=='Firm'
                and row('sealed')=='HiddenProbe UnsentProbe' and row('pending')=='Check thisroute map')
    finally:
        e.delays['translate']=0
        page.close()


def reopened_headers(env, mode):
    words={'The evening ferry':'晚班渡轮','Explore the local market.':'逛逛本地集市。',
           'A summer weekend':'夏日周末','Walk along the bay.':'沿着海湾散步。',
           'A nearby village':'附近的村庄','Meet the neighbours.':'认识邻居。'}
    e.mock_replies.update(words)
    page,mark=start(env,mode,'/reopen-header',"""
      <header id=one class=hero><h1>The evening ferry</h1><p>Explore the local market.</p>
        <nav>PrivateNavigation</nav></header>
      <header id=two class=hero><h1><span style="display:block">A summer weekend</span></h1>
        <p><span style="display:block">Walk along the bay.</span></p></header>
      <header id=three class=hero><h1>A nearby village</h1><p>Meet the neighbours.</p></header>
      <main><p>Central station timetable</p></main>
      <script>window.heads=[one,two,three];window.copies=heads.map(h=>h.cloneNode(true))</script>""")
    try:
        def shown():
            return all(t in page.locator('body').inner_text() for t in words.values())
        e.check(mode+' introductions initially shown',wait_for(page,shown))
        for cycle in range(2):
            page.evaluate("""()=>{one.setAttribute('aria-hidden','true');two.setAttribute('aria-hidden','TRUE');
                three.setAttribute('inert','')}""")
            page.wait_for_timeout(570)
            e.check(mode+' dismiss background text when dialog opens '+str(cycle),
                    not any(t in page.locator('body').text_content() for t in words.values()))
            page.evaluate("""()=>{one.removeAttribute('aria-hidden');two.setAttribute('aria-hidden','false');
                three.removeAttribute('inert')}""")
            e.check(mode+' same heading nodes return after closing dialog '+str(cycle), wait_for(page,shown))
        e.check(mode+' restoring introductions uses cache without reading nav',
                all(sent(mark).count(k)==1 for k in words) and 'PrivateNavigation' not in sent(mark))
        stop(env,page)
        page.evaluate("two.removeAttribute('aria-hidden')")
        e.check(mode+' all restored headers keep their original structure',
                page.evaluate("heads.every((el,i)=>el.isEqualNode(copies[i]))"))
    finally:
        page.close()


def sibling_actions(env,mode):
    sentence='Walk down <g1>the beach</g1> before sunset.'
    parts=['Walk down','the beach','before sunset.']
    e.mock_replies.update({sentence:'日落前沿着<g1>海滩</g1>散步。',parts[0]:'走过',parts[1]:'海滩',parts[2]:'日落之前。'})
    html='<span>Walk down </span><a href="#sand">the beach</a><span> before sunset.</span>'
    page,mark=start(env,mode,'/sibling-actions',f"""
      <style>p{{font-size:0}}p span,p a,p button{{display:inline-block;font:18px/1.5 Arial}}</style>
      <p id=first>{html}</p><p id=second>{html}<button id=edit>Update route</button></p>
      <script>window.anchors=[first,second].map(el=>el.querySelector('a'));window.calls=0;
        anchors.forEach(a=>a.addEventListener('click',ev=>{{ev.preventDefault();calls++}}))</script>""")
    try:
        page.wait_for_timeout(690)
        def correct(label,joined,split,current):
            if current=='bilingual':
                e.check(mode+' '+label+' joined exactly once',
                    joined.locator('pt-translation').count()==1 and joined.locator('pt-translation').first.text_content()=='日落前沿着海滩散步。')
                e.check(mode+' '+label+' all separate parts translated once',
                    split.locator(':scope > span > pt-translation,:scope > a > pt-translation').all_text_contents()==['走过','海滩','日落之前。']
                    and not split.locator(':scope > pt-translation').count())
            else:
                e.check(mode+' '+label+' joined as one and separate parts updated',
                    joined.text_content()=='日落前沿着海滩散步。' and
                    [s.strip() for s in split.locator(':scope > span,:scope > a').all_text_contents()]==['走过','海滩','日落之前。'])
        first=page.locator('#first')
        second=page.locator('#second')
        correct('initial',first,second,mode)
        page.evaluate('first.append(edit)')
        page.wait_for_timeout(780)
        correct('moved',second,first,mode)
        other='translationOnly' if mode=='bilingual' else 'bilingual'
        env.patch(displayMode=other)
        page.wait_for_timeout(590)
        correct('toggle',second,first,other)
        page.evaluate('second.append(edit)')
        page.wait_for_timeout(730)
        correct('reverse',first,second,other)
        e.check(mode+' moving a control does not resend any text',
                all(sent(mark).count(k)==1 for k in [sentence,*parts]))
        for item in [first,second]:
            item.locator('a').first.click(timeout=1600)
        stop(env,page)
        e.check(mode+' sibling changes preserve link identities and clicks',
                page.evaluate("""()=>calls===2 && [first,second].every((el,i)=>el.querySelector('a')===anchors[i] &&
                  el.textContent.startsWith('Walk down the beach before sunset.')) && edit.parentNode===second"""))
    finally:
        page.close()


def scrolling_text(env,mode):
    if mode!='bilingual':
        return
    phrases=['An early ferry crosses the lake on weekday mornings.',
             'The late ferry takes visitors home after sunset.',
             'More information about our winter ferry service.',
             'A long update about the new transport schedule.']
    for i,phrase in enumerate(phrases):
        e.mock_replies[phrase]='渡轮服务的新时刻表已经公布，欢迎查看详细的行程安排。'+('甲乙丙丁'[i])
    page,mark=start(env,mode,'/scrolling-labels',"""
      <style>.frame{overflow:hidden;height:48px;width:230px;margin:10px}
        .scroll{font:16px/23px Arial;overflow-y:auto;height:48px}
        #direct{overflow-y:scroll}#outside{height:170px}#fixed{overflow:hidden}</style>
      <div class=frame><div><div class=scroll id=inner>An early ferry crosses the lake on weekday mornings.</div></div></div>
      <div class=frame><div class=scroll id=direct>The late ferry takes visitors home after sunset.</div></div>
      <div class=frame><div><div class=scroll id=fixed>More information about our winter ferry service.</div></div></div>
      <div class=frame><div><div class=scroll id=outside>A long update about the new transport schedule.</div></div></div>""")
    try:
        page.wait_for_timeout(880)
        separate={r['source'] for r in reading(env,page) if r['reason']=='layout'}
        for i,selector in enumerate(['#inner','#direct']):
            reachable=page.locator(selector).evaluate("""async el=>{
              const t=el.querySelector('pt-translation')
              if(!t||el.scrollHeight<=el.clientHeight)return false
              el.scrollTop=el.scrollHeight
              await new Promise(resolve=>requestAnimationFrame(resolve))
              const r=new Range();r.selectNodeContents(t)
              const box=el.closest('.frame').getBoundingClientRect()
              return r.getBoundingClientRect().bottom<=box.bottom+2 && el.scrollTop>0
            }""")
            e.check('nested bilingual text remains scrollable in '+selector,reachable and phrases[i] not in separate)
        e.check('keep actual fixed clipping and oversized scrollports protected',
                set(phrases[2:])<=separate and all(sent(mark).count(t)==1 for t in phrases))
        stop(env,page)
        e.check('scrolling text restores cleanly',all(page.locator(key).text_content()==original
                for key,original in zip(['#inner','#direct','#fixed','#outside'],phrases)))
    finally:
        page.close()


def component_batches(env,mode):
    e.mock_replies.update({'Updated shore schedule':'海岸新时刻表','Visitor map available':'现有访客地图',
                           'Evening news bulletin':'晚间新闻','Weekend at the station':'车站的周末'})
    # A completed light-DOM component must eventually stop taking a place
    # reserved for unresolved placeholders, even without changing size.
    shell='<x-light><span hidden>PrivateLoading</span></x-light>'
    page,mark=start(env,mode,'/hydrated-batch',"""
      <style>x-light{display:block;height:1px}x-summary{display:block;width:400px;height:92px}</style>
      <p>Station schedule updated</p>"""+shell*35+"""<section id=next></section>""")
    try:
        # Complete only after the one-shot discovery check, with no resize.
        page.wait_for_timeout(1640)
        page.evaluate("""()=>customElements.define('x-light',class extends HTMLElement{
          connectedCallback(){this.append(document.createElement('i'))}
        })""")
        page.wait_for_timeout(350)
        page.evaluate("""()=>document.getElementById('next').innerHTML=
            '<x-summary><span hidden>PrivatePending</span></x-summary>'""")
        page.wait_for_timeout(460)
        page.evaluate("""()=>document.querySelector('x-summary').attachShadow({mode:'open'}).innerHTML=
            '<p>Updated shore schedule</p><p translate=no>PrivateRoute</p>'""")
        e.check(mode+' completed components release the placeholder budget',
                wait_for(page,lambda:page.locator('x-summary p').first.text_content()=='海岸新时刻表'
                    if mode=='translationOnly' else '海岸新时刻表' in page.locator('x-summary p').first.text_content(),2400)
                and sent(mark).count('Updated shore schedule')==1 and not any('Private' in v for v in sent(mark)))
        stop(env,page)
    finally:
        page.close()

    page,mark=start(env,mode,'/later-batch',"""
      <style>x-panel,x-shore{display:block;width:460px;height:88px}</style>
      <p>Regular map control</p><x-panel id=early></x-panel><section id=stage></section>""")
    try:
        wait_for(page,lambda:'Regular map control' in sent(mark))
        page.wait_for_timeout(625)
        page.evaluate("""()=>stage.innerHTML='<x-panel id=late></x-panel><x-shore><span hidden>PrivateHidden</span></x-shore>'""")
        page.wait_for_timeout(340)
        page.evaluate("""()=>customElements.define('x-shore',class extends HTMLElement{})""")
        page.wait_for_timeout(595)
        page.evaluate("""()=>{
          late.attachShadow({mode:'open'}).innerHTML='<p>Visitor map available</p>';
          document.querySelector('x-shore').attachShadow({mode:'open'}).innerHTML='<p>Evening news bulletin</p>'
        }""")
        wait_for(page,lambda:all(v in sent(mark) for v in ['Visitor map available','Evening news bulletin']),2230)
        page.wait_for_timeout(265)
        e.check(mode+' mounts arriving near a previous timer still get one check',
                sent(mark).count('Visitor map available')==1 and '现有访客地图' in page.locator('#late p').inner_text())
        e.check(mode+' await a defined component still building its shadow root',
                sent(mark).count('Evening news bulletin')==1 and not any('Private' in v for v in sent(mark)))
        page.evaluate("""()=>stage.insertAdjacentHTML('beforeend','<x-panel id=afterStop></x-panel>')""")
        page.wait_for_timeout(190)
        stop(env,page)
        page.evaluate("""()=>afterStop.attachShadow({mode:'open'}).innerHTML='<p>Weekend at the station</p>'""")
        page.wait_for_timeout(1260)
        e.check(mode+' stop cancels any pending discovery', 'Weekend at the station' not in sent(mark)
                and not page.locator('pt-translation').count())
    finally:
        page.close()


def group_elements(env):
    for mode in ('bilingual','translationOnly'):
        visible_runs(env, mode)
        glyph_actions(env, mode)
        existing_overflow(env, mode)
        article_headers(env, mode)
        live_selectors(env, mode)
        projected_content(env, mode)
        delayed_cards(env, mode)
        adjacent_labels(env, mode)
        changing_groups(env, mode)
        reopened_headers(env, mode)
        sibling_actions(env, mode)
        scrolling_text(env, mode)
        component_batches(env, mode)
        reveal(env, mode)
        glyph_rows(env, mode)
        article_and_labels(env, mode)
        changed_wrapper(env, mode)
        site_rules(env, mode)
        clipped_output(env, mode)
        css_visibility(env, mode)
        components(env, mode)
        letter_titles(env, mode)
        headings(env, mode)
        slots(env, mode)


if __name__=='__main__':
    with local_browser(Path(e.EXT)) as env:
        group_elements(env)
    print(f'{sum(e.results)}/{len(e.results)} 通过')
    sys.exit(0 if all(e.results) else 1)
