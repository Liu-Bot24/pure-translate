"""A part of the page leaving by itself must not suppress unrelated translations.
Only loopback pages and deterministic replies are used.
"""
import sys
from pathlib import Path

import run_e2e as e
from cross_site import config, local, sent
from local_browser import local_browser
from normal_content import reading
from reader_layout import start
from social_input import wait_for


def cards(env, mode):
    config(env, displayMode=mode, selectionMode='off', rules=[])
    e.mock_replies.clear()
    answer = '阅读展览开放时间和入场须知。'
    e.mock_replies['Read the <g1>full article.</g1>'] = answer
    css = """<style>.card{font:16px/26px Arial;width:253px;height:66px;overflow:clip}
    p{font:16px/26px Arial;margin:0;padding:0}
    button{display:block;font:16px/32px Arial;border:0;margin-top:5px;padding:0 12px}
    .scroll{overflow:auto}.open{height:auto;overflow:visible}.soft{overflow:hidden}</style>"""
    paragraph = '<div><p>Read the <b>full article.</b></p></div>'
    button = '<button translate=no>查看详情</button>'

    def box(content, kind=''):
        return f'<div class="card {kind}">{content}</div>'

    def shadow(slots, children):
        return '<x-card><template shadowrootmode=open>'+css+box(slots)+'</template>'+children+'</x-card>'

    ordinary = paragraph+button
    cases = {
        'plain':box(ordinary),
        'soft':box(ordinary, 'soft'),
        'projected':shadow('<slot></slot>', ordinary),
        'twoSlots':shadow('<slot></slot><slot name=action></slot>', paragraph+button.replace('<button','<button slot=action')),
        'inner':shadow(paragraph+'<slot></slot>', button),
        'action':shadow('<slot></slot>'+button, paragraph),
        'hidden':box(paragraph+'<div hidden>'+'<span></span>'*82+'</div>'+button),
        'many':box(paragraph+'<div style="display:none">'+'<span></span>'*120+'</div>'+button),
        'siblings':box(paragraph+'<span hidden></span>'*125+button+'<span hidden></span>'),
        'manyCss':box(paragraph+'<span style="display:none"></span>'*120+button),
        'stationary':box(paragraph+button.replace('<button', '<button style="transform:translateX(3px)"')),
        'scroll':box(ordinary, 'scroll'),
        'open':box(ordinary, 'open'),
    }
    html = '<main style="display:grid;grid-template-columns:repeat(3,286px);gap:24px">'
    p = local(env,'cards.example',css+html+''.join(
        f'<section id="{name}">{markup}</section>' for name,markup in cases.items())+'</main>')
    try:
        p.set_viewport_size({'width':1080,'height':730})
        p.evaluate("""()=>{
          window.rows=[...document.querySelectorAll('section')].map(host=>{
            const root=host.querySelector('x-card')?.shadowRoot || host;
            const btn=root.querySelector('button')||host.querySelector('button');
            const row={btn, box:root.querySelector('.card'), hits:0};
            btn.onclick=()=>row.hits++;
            return row
          });
          window.sample=()=>rows.map(({btn,box,hits})=>{
            const r=btn.getBoundingClientRect(),b=box.getBoundingClientRect();
            return {x:r.left+r.width/2,y:r.top+r.height/2,hits,
              fits:r.bottom<=b.bottom+1&&r.top>=b.top-1,connected:btn.isConnected}
          })
        }""")

        def actions():
            before = p.evaluate('sample()')
            for pos in before:
                p.mouse.click(pos['x'],pos['y'])
            return {key: a['fits'] and a['connected'] and z['hits']==a['hits']+1
                    for key,a,z in zip(cases,before,p.evaluate('sample()'))}

        assert all(actions().values())
        start(env,p,len(cases))
        n=len(e.requests_log)
        after=actions()
        for name in cases:
            if name != 'scroll':
                e.check(mode+' original card action fits and still fires '+name, after[name])
        entries = reading(env,p)
        e.check(mode+' only fixed cards require a complete separate translation',
                len(entries)==len(cases)-2 and all(row['translation']==answer for row in entries))
        e.check(mode+' unlimited and scrollable controls keep inline text',
                all(answer in p.locator('#'+s+' p').inner_text() for s in ('scroll','open')))
        p.evaluate('rows.forEach(({box})=>{if(box.classList.contains("scroll"))box.scrollTop=box.scrollHeight})')
        e.check(mode+' scrolling reaches the real button',actions()['scroll'] and not sent(n))
        env.set_active(p,False)
        p.wait_for_timeout(420)
        e.check(mode+' all original actions restored with the same identity', all(actions().values()))
    finally:
        p.close()


def feed(env, mode):
    config(env,displayMode=mode,selectionMode='off',rules=[])
    e.mock_replies.clear()
    html = """<style>body{margin:0}#app{width:280px;overflow:hidden;font:17px/24px Arial}
      p{margin:0;font:18px/24px Arial}button{height:28px;display:block}</style>
      <main id=app><header translate=no><button>Close navigation</button></header>"""
    for i in range(12):
        src='Library meeting '+chr(65+i)
        e.mock_replies[src]='本周图书馆最新的开放安排和活动时间'+chr(65+i)
        html+=f'<section><p>{src}</p></section>'
    p=local(env,'feed.example',html+'<div id=pad translate=no></div></main>')
    try:
        p.set_viewport_size({'width':1090,'height':1180})
        start(env,p,12)
        n=len(e.requests_log)
        def inline():
            return not reading(env,p) and all(t in line for t,line in zip(
                e.mock_replies.values(),p.locator('#app p').all_inner_texts()))
        assert inline()
        for stage, change in [
            ('toolbar leaves',"document.querySelector('header').style.transform='translateY(-100%)'"),
            ('outer shell grows',"pad.style.height='46px'"),
            ('toolbar returns',"document.querySelector('header').style.transform='none'"),
        ]:
            p.evaluate(change)
            p.wait_for_timeout(650)
            e.check(mode+' twelve unaffected paragraphs stay inline when '+stage, inline())
        e.check(mode+' scrolling and resizing never cost a new request',not sent(n))
    finally:
        p.close()


def carousel(env):
    config(env,displayMode='bilingual',selectionMode='off',rules=[])
    e.mock_replies.clear()
    e.mock_replies.update({'Library hours':'本周图书馆最新的开放安排','Opening hours':'本周活动室最新的开放安排',
                           'Dining hours':'本周会客厅最新的开放安排'})
    html="""<style>body{margin:0}main{display:flex;gap:20px}
      section{width:280px;height:140px;overflow:hidden}
      #free{overflow:visible}
      p{font:18px/24px Arial;margin:0}
      button{display:block;padding:0 8px;border:0;font:16px/26px Arial;margin:0}
      .move{transform:translateY(-310px)}</style>
      <main><section id=box><button translate=no>Previous event</button><p>Library hours</p></section>
      <section id=ref><button translate=no>Next event</button><p>Opening hours</p></section>
      <section id=free><button translate=no>Other event</button><p>Dining hours</p></section></main>"""
    p=local(env,'carousel.example',html)
    try:
        p.set_viewport_size({'width':1390,'height':620})
        start(env,p,3)
        n=len(e.requests_log)
        assert p.locator('p pttranslation').count()==3 and not reading(env,p)
        for event in ['resize','font','return']:
            if event=='resize':
                p.evaluate("document.querySelectorAll('#box button,#free button').forEach(b=>b.className='move')")
                p.set_viewport_size({'width':1180,'height':695})
            if event=='font':
                p.evaluate("document.fonts.dispatchEvent(new Event('loadingdone'))")
            if event=='return':
                p.evaluate("document.querySelectorAll('button').forEach(b=>b.className='')")
            p.wait_for_timeout(590)
            e.check('unrelated movement preserves all three translations after '+event,
                    p.locator('p pttranslation').count()==3 and not reading(env,p))
        for motion in ('position:relative;top:-300px','translate:0 -220px'):
            p.evaluate("""style=>{
              const button=box.querySelector('button'); button.style.cssText=style
              document.fonts.dispatchEvent(new Event('loadingdone'))
            }""",motion)
            p.wait_for_timeout(550)
            e.check('independent carousel movement via '+motion,
                    p.locator('p pttranslation').count()==3 and not reading(env,p))
            p.evaluate("box.querySelector('button').removeAttribute('style')")
        # Moving the original itself over a clipping edge really does lose
        # text. Returning inside it should recover even at the same size.
        p.evaluate("""()=>{
          box.querySelector('button').style.marginTop='-50px'
          document.fonts.dispatchEvent(new Event('loadingdone'))
        }""")
        e.check('real temporary loss of space keeps the full text readable',
                wait_for(p,lambda:any(row['source']=='Library hours' for row in reading(env,p))))
        p.wait_for_timeout(250)
        p.evaluate("box.querySelector('button').removeAttribute('style')")
        e.check('the restored original re-enters its clip at unchanged dimensions',
                wait_for(p,lambda:p.locator('p pttranslation').count()==3 and not reading(env,p)))
        e.check('carousel checks leave the page alone',not sent(n) and p.evaluate(
            "document.querySelectorAll('button').length===3 && box.querySelector('button').textContent==='Previous event'"))
    finally:
        p.close()


def author_css(env):
    config(env,displayMode='bilingual',selectionMode='off',rules=[],fontScale=100)
    e.mock_replies.clear()
    e.mock_replies['Library hours']='本周图书馆最新的开放安排'
    html="""<style>body{margin:0}section{width:310px;height:83px;overflow:hidden;margin:4px;font:18px/24px Arial}
      p{margin:0;padding:8px 0 0}button{display:block;border:0;font:16px/26px Arial;padding:0 12px}
      #authored p>*{display:block}#strong p>*{display:block!important}</style><main>"""
    for name in ['normal','authored','strong']:
        html+=f'<section id={name}><p>Library hours</p><button translate=no>Next event</button></section>'
    p=local(env,'layout.example',html+'</main>')
    try:
        def reachable():
            return p.evaluate("""()=>[...document.querySelectorAll('section')].map(a=>{
              const button=a.querySelector('button'),box=a.getBoundingClientRect(),r=button.getBoundingClientRect()
              return r.bottom<=box.bottom+1 && document.elementFromPoint(r.left+8,r.top+r.height/2)===button
            })""")
        start(env,p,3)
        assert all(reachable()) and p.locator('pttranslation').count()==3
        n=len(e.requests_log)
        env.patch(fontScale=150)
        p.wait_for_timeout(860)
        for name, ok in zip(['normal','authored','strong'],reachable()):
            e.check('larger font keeps the original button clickable under '+name+' styles',ok)
        env.patch(fontScale=100)
        p.wait_for_timeout(740)
        e.check('reducing font restores translations after CSS override without new requests',
                all(reachable()) and p.locator('pttranslation').count()==3 and not sent(n))
    finally:
        p.close()


def repeated_expansion(env):
    config(env,displayMode='bilingual',selectionMode='off',rules=[])
    e.mock_replies.clear()
    e.mock_replies['Read more about the park.']='查看公园本周最新的开放时间和入园通知。'
    page = """<style>p{font:16px/26px Arial;margin:0}
      main{display:grid;grid-template-columns:repeat(6,195px);gap:9px}
      section{overflow:hidden;width:185px;height:90px}main.open section{height:212px}
      button{font:14px/28px Arial;padding:0 14px;margin:0;border:0;display:block}</style>
      <main id=grid>""" + (
        '<section><p>Read more about the park.</p><button translate=no>Details</button></section>'*30
      )+'</main><div style="height:4000px"></div>'
    p=local(env,'cards.example',page)
    try:
        p.set_viewport_size({'width':1400,'height':1310})
        p.evaluate("""()=>{
          window.writes=0; window.snapshot=grid.cloneNode(true)
          new MutationObserver(list=>writes+=list.length).observe(grid,
            {subtree:true,attributes:true,childList:true,characterData:true})
          window.fits=()=>[...grid.children].every(c=>
            c.querySelector('button').getBoundingClientRect().bottom<=c.getBoundingClientRect().bottom+1)
        }""")
        start(env,p,30)
        assert len(reading(env,p))==30
        mark=len(e.requests_log)
        baseline=p.evaluate('writes')
        for pos in [3000,0]:
            p.evaluate('y=>scrollTo(0,y)',pos)
            p.wait_for_timeout(390)
        e.check('scrolling alone does not rewrite rejected paragraphs',p.evaluate('writes')==baseline)
        for i in range(4):
            p.evaluate("grid.classList.toggle('open')")
            expanded = i%2==0
            e.check('repeated card transition '+str(i),wait_for(p,lambda:
                    p.locator('pttranslation').count()==(30 if expanded else 0) and
                    len(reading(env,p))==(0 if expanded else 30) and p.evaluate('fits()')))
        p.wait_for_timeout(410)
        baseline=p.evaluate('writes')
        p.wait_for_timeout(740)
        e.check('settled cards do not loop or ask the model again',
                p.evaluate('writes')==baseline and not sent(mark))
        env.set_active(p,False)
        e.check('repeated transitions restore original content',wait_for(p,lambda:
                p.evaluate("grid.innerHTML===snapshot.innerHTML")))
    finally:
        p.close()


if __name__=='__main__':
    with local_browser(Path(sys.argv[1])) as browser:
        for display in ('bilingual','translationOnly'):
            cards(browser,display)
            feed(browser,display)
        carousel(browser)
        author_css(browser)
        repeated_expansion(browser)
    print(f'{sum(e.results)}/{len(e.results)} passed')
    sys.exit(0 if all(e.results) else 1)
