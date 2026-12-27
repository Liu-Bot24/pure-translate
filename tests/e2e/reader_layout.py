"""Clipped cards, dynamic sizing and mode transitions in an isolated browser."""
from pathlib import Path
import sys

import run_e2e as e
from cross_site import config, local, sent
from local_browser import local_browser
from normal_content import reading
from social_input import wait_for

LONG = '阅读完整文章，了解最新的展览时间、入场流程以及周末的参观安排。'


def start(env, p, count):
    mark = len(e.requests_log)
    env.set_active(p,True)
    assert wait_for(p, lambda:env.state(p)['done'] >= count, 5100), env.state(p)
    p.wait_for_timeout(660)
    return mark


def separate(env, p):
    return {r['source'] for r in reading(env, p) if r['reason']=='layout'}


def cards(env, mode, rich):
    config(env,displayMode=mode,selectionMode='off',rules=[])
    label = mode+(' unmarked' if rich else ' simple')
    source = 'Read the full article.'
    payload = 'Read the <g1>full article.</g1>' if rich else source
    e.mock_replies[payload] = LONG
    contents = 'Read the <strong>full article.</strong>' if rich else source
    html = """<style>.card{box-sizing:border-box;width:318px;font:17px/28px Arial;height:70px;overflow:hidden;margin:10px}
      p{margin:0}button{display:block;font:15px/28px Arial;padding:2px 16px;margin:8px 0 0;border:0}
      #scroll{overflow:auto}#grow{height:auto}#tight{height:28px}
    </style>"""
    for kind in ['fixed','scroll','grow','tight']:
        html+=f'<div id={kind} class=card><section><p>{contents}</p></section>'
        html+=('<span hidden></span>' if kind=='tight' else '<button translate=no>Details</button>')+'</div>'
    p=local(env,'card.example','<main>'+html+'</main>')
    try:
        p.evaluate("""()=>{
          window.clicks=0;window.btn=fixed.querySelector('button');btn.onclick=()=>clicks++
          window.old=document.querySelector('main').cloneNode(true)
        }""")
        mark=start(env,p,4)
        assert payload in sent(mark)
        entries=reading(env,p)
        e.check(label+' fixed card and nested clipped card keep full text in reader',
                len(entries)==2 and all(r['source']==source and r['translation']==LONG for r in entries)
                and p.locator('#fixed p').inner_text()==source and p.locator('#tight p').inner_text()==source)
        pos=p.locator('#fixed button').bounding_box()
        p.mouse.click(pos['x']+pos['width']/2,pos['y']+pos['height']/2)
        e.check(label+' original next action remains visible and receives the click',p.evaluate('clicks===1'))
        e.check(label+' naturally growing and independently scrollable cards retain their translations',
                all(LONG in p.locator('#'+k+' p').inner_text() for k in ('scroll','grow')))
        e.check(label+' scrollable action remains reachable',p.evaluate("""()=>{
          const sc=document.querySelector('#scroll');sc.scrollTop=sc.scrollHeight
          const b=sc.querySelector('button'),r=b.getBoundingClientRect()
          return document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===b
        }"""))
        after=len(e.requests_log)
        p.evaluate("fixed.style.height='280px'")
        e.check(label+' outer box growth alone restores in place',
                wait_for(p,lambda:LONG in p.locator('#fixed p').inner_text() and len(reading(env,p))==1,2300))
        p.evaluate("fixed.removeAttribute('style')")
        e.check(label+' shrinking it again protects the same button without a request',
                wait_for(p,lambda:len(reading(env,p))==2) and not sent(after))
        env.set_active(p,False)
        e.check(label+' restore same nodes and markup',wait_for(p,lambda:p.evaluate(
            "btn===fixed.querySelector('button') && old.isEqualNode(document.querySelector('main'))")))
    finally:
        p.close()


def components(env,mode):
    config(env,displayMode=mode,selectionMode='off',rules=[])
    css = '<style>.box{display:block;width:164px;height:30px;overflow:hidden;font:17px/30px Arial}p{margin:0}</style>'
    body = """<main>
    <x-a class=box id=bare><template shadowrootmode=open>Weather report</template></x-a>
    <x-b class=box id=component><template shadowrootmode=open><div>Weather forecast</div></template></x-b>
    <x-c style="display:block" id=slotted><template shadowrootmode=open>
      <div style="width:164px;height:30px;overflow:hidden"><slot></slot></div>
    </template><p>Village gardens</p></x-c>
    <div class=box><p>Night markets</p></div>
    <div class=box id=growing>Local news</div>
    </main>"""
    phrases=['Weather report','Weather forecast','Village gardens','Night markets','Local news']
    e.mock_replies.update(dict.fromkeys(phrases,LONG))
    p=local(env,'component.example',css+body)
    try:
        start(env,p,len(phrases))
        e.check(mode+' clipping inside a component, on the host and around a slot', separate(env,p)==set(phrases))
        before=len(e.requests_log)
        p.evaluate('document.documentElement.requestFullscreen()')
        p.wait_for_timeout(220)
        p.evaluate("""()=>{
          for(let el of [bare,component,slotted.shadowRoot.querySelector('div'),growing])el.style.height='245px'
        }""")
        p.wait_for_timeout(330)
        e.check(mode+' full screen does not surface reader items',not reading(env,p))
        p.evaluate('document.exitFullscreen()')
        e.check(mode+' recover expanded hosts and slots after fullscreen',
                wait_for(p,lambda:separate(env,p)=={'Night markets'},2200) and not sent(before))
    finally:
        p.close()


def headers(env):
    config(env,displayMode='bilingual',selectionMode='off',rules=[])
    env.patch(range='main')
    e.mock_replies.update({'Visit the hills':LONG,'The wild flowers are in bloom.':LONG})
    p=local(env,'intro.example',"""
      <style>h1{height:40px;font:32px/38px Arial}p{height:28px;font:18px/26px Arial}
        h1,p{overflow:hidden;width:320px;margin:4px 0}.hero{width:340px}</style>
      <header class=hero><div><h1>Visit the hills</h1><p>The wild flowers are in bloom.</p></div></header>
    """)
    try:
        start(env,p,2)
        e.check('hero checks its translated heading and lead as well as the group',
                separate(env,p)=={'Visit the hills','The wild flowers are in bloom.'})
    finally:
        p.close()


def columns(env):
    e.mock_replies.update({'Volunteers':'志愿者团队','Location':'地理位置'})
    for first in ['bilingual','translationOnly']:
        config(env,displayMode=first,selectionMode='off',rules=[])
        p=local(env,'columns.example',"""
          <style>p{font:20px/28px Arial;margin:0;width:min-content;max-width:95px}
            p>*{display:block;margin:.2em 0}</style>
          <p>Volunteers</p><p>Location</p>""")
        try:
            start(env,p,2)
            if first=='bilingual':
                assert p.locator('pttranslation').count()==2
                env.patch(displayMode='translationOnly')
                p.wait_for_timeout(700)
            e.check(first+' only-mode rejects newly created one-character columns',
                    separate(env,p)=={'Volunteers','Location'}
                    and p.evaluate("[...document.querySelectorAll('p')].every(p=>p.clientHeight<60)"))
        finally:
            p.close()


def edges(env):
    for mode in ['bilingual','translationOnly']:
        config(env,displayMode=mode,selectionMode='off',rules=[])
        e.mock_replies.update({'Travel information':LONG,'Market news':LONG,'Other news':LONG,
                               'Morning forecast':'天气','Route map':'线路图'})
        p=local(env,'clips.example',"""
          <style>p{font:18px/28px Arial;margin:0}.pane{width:180px;overflow:hidden}
          .rail{overflow:auto;white-space:nowrap}.rail *{white-space:nowrap!important}
          .wrap{width:285px;position:relative;height:170px}.box{width:186px;height:28px;overflow:hidden}
          .abs{position:absolute;left:0;top:8px;width:186px;margin:0;font:18px/28px Arial}</style>
          <div class=pane><p id=horizontal class=rail>Travel information</p></div>
          <div class=wrap><div class=box><p id=outside class=abs>Market news</p></div></div>
          <div class=wrap><div class=box style="position:relative"><p class=abs>Other news</p></div></div>
          <div class=pane><p style="margin-left:-4px">Morning forecast</p></div>
          <div class=pane><p id=ordinary>Route map</p></div>""")
        try:
            start(env,p,5)
            rows=separate(env,p)
            e.check(mode+' independently reachable horizontal text is not rejected',
                    LONG in p.locator('#horizontal').inner_text() and p.evaluate("""()=>{
                        horizontal.scrollLeft=horizontal.scrollWidth
                        return horizontal.scrollLeft>0
                    }"""))
            e.check(mode+' absolute panel escapes a static box but not a real clipping parent',
                    'Market news' not in rows and LONG in p.locator('#outside').inner_text()
                    and 'Other news' in rows)
            e.check(mode+' preserve negative-indent guard and normal short words',
                    (mode=='bilingual' or 'Morning forecast' in rows) and '线路图' in p.locator('#ordinary').inner_text())
        finally:
            p.close()


def appearance(env):
    config(env,displayMode='translationOnly',selectionMode='off',displayStyle='card',rules=[])
    e.mock_replies['Visit the station for an updated timetable.']='简明出行指南'
    p=local(env,'cards.example',"""<style>.rail{width:124px;overflow:hidden;height:29px}
        p{margin:0;font:18px/28px Arial}</style>
        <div class=rail><p id=brief>Visit the station for an updated timetable.</p></div>
        <div class=rail><p id=pinned style="font:18px/28px Arial">Visit the station for an updated timetable.</p></div>""")
    try:
        start(env,p,1)
        e.check('first remove decoration if text fits on its own',
                p.locator('#brief').inner_text()=='简明出行指南' and not reading(env,p))
        env.patch(displayStyle='italic')
        e.check('switching to a lighter style retries decoration once',
                wait_for(p, lambda:p.evaluate("getComputedStyle(brief).fontStyle==='italic'")))
        e.check('respect the site’s explicitly pinned inline style',
                p.evaluate("getComputedStyle(pinned).fontStyle==='normal' && pinned.innerText==='简明出行指南'"))
    finally:
        p.close()

    config(env,displayMode='bilingual',selectionMode='off',rules=[])
    e.mock_replies.update({'Harmony':'和谐世界','Academy':'学院','Sunlight':'阳光'})
    def letters(word):
        return ''.join('<span>'+c+'</span>' for c in word)
    p=local(env,'letters.example','''<style>.row{display:flex;flex-wrap:wrap;width:320px;font:20px/28px Arial}
        @media(max-width:680px){.row{flex-wrap:nowrap}}</style>
        <h2 class=row id=plain>'''+letters('Harmony')+'</h2><h2><span id=inner class=row>'+letters('Academy')+
        '</span></h2><h2><a href="#sun" class=row id=link>'+letters('Sunlight')+'</a></h2>')
    try:
        start(env,p,3)
        e.check('plain wrapping title and passive nested spans can take a separate line',
                all(p.locator('#'+k+' pttranslation').count()==1 for k in ['plain','inner']))
        e.check('not a new click target inside a linked title',
                not p.locator('#link pttranslation').count() and any(r['translation']=='阳光' for r in reading(env,p)))
        mark=len(e.requests_log)
        p.set_viewport_size({'width':560,'height':695})
        e.check('nowrap width protects glyph groups',
                wait_for(p,lambda:{'Harmony','Academy'}<=separate(env,p)))
        p.set_viewport_size({'width':1120,'height':695})
        e.check('restore wrap even when host width is unchanged',wait_for(p,lambda:
                p.locator('pttranslation').count()==2) and not sent(mark))
    finally:
        p.close()


def changing_cards(env):
    # Check actual hit targets. A translation may fit inside a clipped box
    # and still displace only the button at the bottom.
    fits="""()=>{const r=btn.getBoundingClientRect()
      return r.bottom<=box.getBoundingClientRect().bottom+1 &&
        document.elementFromPoint(r.left+7,r.bottom-2)===btn}"""
    for case in ('retry','scale','window','font','shell','growth','release','late'):
        config(env,displayMode='bilingual',selectionMode='off',rules=[],fontScale=100)
        slow = case in ('release','late','shell')
        source = 'Start <code>work</code> today.' if case=='retry' else 'Library hours'
        key = 'Start <x1/> today.' if case=='retry' else source
        answer = '这里有本周图书馆最新开放安排'
        if case=='scale': answer='查看所有图书馆最新开放安排'
        e.mock_replies.clear()
        e.mock_replies[key] = '开始执行今日的工作任务。' if case=='retry' else answer
        e.delays['translate']=.78 if slow else 0
        width,height,pad={'scale':('310px',83,8),'window':('min(340px,92vw)',94,8),
                          'font':('310px',93,8),'shell':('260px',490,0)}.get(case,('240px',60,0))
        overflow={'release':'overflow:visible','shell':'overflow-x:hidden'}.get(case,'overflow:hidden')
        toolbar='<div><button id=nav translate=no>News</button></div>' if case=='shell' else ''
        button='<button id=btn translate=no>Details</button>'
        html=f"""<style>html body{{margin:0}}#box{{width:{width};height:{height}px;{overflow}}}
          p{{font:18px/24px Arial;margin:0;padding-top:{pad}px}}
          button{{display:block;padding:0 14px;border:0;font:16px/26px Arial;margin:0}}</style>
          <section id=box>{toolbar}<p id=src>{source}</p>{'' if case=='late' else button}</section>"""
        p=local(env,'cards.example',html)
        try:
            n=len(e.requests_log)
            env.set_active(p,True)
            assert wait_for(p,lambda:sent(n),3600)
            if slow:
                if case=='release':p.evaluate("box.style.overflow='visible'")
                if case=='late':p.evaluate("s=>box.insertAdjacentHTML('beforeend',s)",button)
                if case=='shell':p.evaluate("nav.style.transform='translateX(-500px)'")
            assert wait_for(p,lambda:env.state(p)['done']+env.state(p)['failed']>0,3900)
            p.wait_for_timeout(420)
            before=len(e.requests_log)
            if case=='retry':
                e.check('an in-page error does not hide the card action',p.evaluate(fits))
                e.mock_replies[key]='今天开始工作<x1/>。'
                pop=env.popup(p)
                pop.locator('#retry').click(timeout=2900)
                assert wait_for(pop,lambda:not env.state(p)['failed'] and env.state(p)['done']==1,3800)
                pop.close()
            elif case in ('scale','window','font'):
                e.check('both the translation and action fit before '+case,p.evaluate(fits) and not reading(env,p))
                if case=='scale':env.patch(fontScale=150)
                if case=='window':p.set_viewport_size({'width':183,'height':600})
                if case=='font':p.evaluate("src.style.width='168px';document.fonts.dispatchEvent(new Event('loadingdone'))")
            elif case=='growth':
                assert reading(env,p)
                p.evaluate("""async()=>{for(let i=61;i<=136;i++){
                    box.style.height=i+'px';await new Promise(requestAnimationFrame)
                }}""")
            p.wait_for_timeout(630)
            if case in ('shell','growth','release'):
                e.check('reachable inline translation after '+case,
                        answer in p.locator('#src').inner_text() and not reading(env,p))
            else:
                e.check('button remains fully clickable and text available after '+case,
                        p.evaluate(fits) and (reading(env,p) or p.locator('#src pttranslation').count()))
            e.check('no background requests after '+case,
                    sent(before)==([key] if case=='retry' else []))
        finally:
            e.delays['translate']=0
            p.close()


def containing_blocks(env):
    config(env,displayMode='translationOnly',selectionMode='off',rules=[])
    blocks=['transform:translateZ(0)','filter:blur(0)','contain:paint','contain:layout',
            'backdrop-filter:blur(0)','will-change:transform','perspective:1000px']
    html="""<style>section{position:relative;height:110px}
        .box{overflow:hidden;width:128px;height:31px}
        p{font:17px/24px Arial;position:absolute;left:0;top:0;width:126px;margin:0}</style>"""
    for k,mode in enumerate(blocks):
        word='Travel guide '+chr(65+k)
        e.mock_replies[word]=LONG
        html+=f'<section><div class=box style="{mode}"><p>{word}</p></div></section>'
    p=local(env,'card.example',html)
    try:
        start(env,p,len(blocks))
        entries=separate(env,p)
        for k,mode in enumerate(blocks):
            e.check('absolute content remains protected inside '+mode,'Travel guide '+chr(65+k) in entries)
    finally:
        p.close()


def run(env):
    for mode in ['translationOnly','bilingual']:
        cards(env,mode,False)
        components(env,mode)
    cards(env,'translationOnly',True)
    headers(env)
    columns(env)
    edges(env)
    appearance(env)
    changing_cards(env)
    containing_blocks(env)


if __name__=='__main__':
    with local_browser(Path(sys.argv[1])) as browser:
        run(browser)
    print(f'{sum(e.results)}/{len(e.results)}')
    sys.exit(0 if all(e.results) else 1)
