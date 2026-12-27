"""Reading permission, list lifecycle, frame attribution and manual retry."""
import sys
import json
from pathlib import Path

import run_e2e as e
from cross_site import config, local, sent
from local_browser import local_browser
from normal_content import reading
from social_input import wait_for


def paragraph(word):
    e.mock_replies[f'Read the {word} <g1>chapter.</g1>']=f'请阅读{word}<g1>章节</g1>。'
    return f'<p>Read the {word} <a href="#visit">chapter.</a></p>'


def setup(env):
    config(env,displayMode='translationOnly',selectionMode='off',rules=[])
    e.mock_replies.clear()


def popup(env,p):
    pop=env.popup(p)
    pop.set_viewport_size({'width':350,'height':580})
    return pop


def open_reader(pop):
    pop.locator('#open-reader').click(timeout=3500)
    pop.locator('.reading-item').first.wait_for(timeout=3900)


def start(env,p,count=1):
    env.set_active(p,True)
    assert wait_for(p,lambda:env.state(p)['separate']==count,5200),env.state(p)
    p.wait_for_timeout(320)


def locate(env,p,key):
    return env.options.evaluate("""async ([tabId,id])=>(await chrome.scripting.executeScript({
      target:{tabId},func:id=>window.__pureTranslateContext.locateReading(id),args:[id]}))[0].result""",
        [env.tab(p)['id'], key])


def freshness(env):
    setup(env)
    p=local(env,'news.example','<style>.hiddenpane{display:none}</style><div id=box>'+paragraph('first')+'</div>')
    try:
        start(env,p)
        start_requests=len(e.requests_log)
        for action in ["box.style.display='none'","box.style.visibility='hidden'","box.style.opacity='0'",
                       "box.className='hiddenpane'","box.querySelector('a').style.display='none'"]:
            key=reading(env,p)[0]['id']
            p.evaluate(action)
            p.wait_for_timeout(550)
            e.check('hide list entry and reject stale locate after '+action,
                    not reading(env,p) and not env.state(p)['separate'] and not locate(env,p,key))
            p.evaluate("""()=>{
              box.removeAttribute('style');box.removeAttribute('class');box.querySelector('a').removeAttribute('style')
            }""")
            assert wait_for(p, lambda:len(reading(env,p))==1)
        e.check('unhide and read without translating again',not sent(start_requests))
        key=reading(env,p)[0]['id']
        p.evaluate("box.style.marginTop='2300px'")
        e.check('retained offscreen text scrolls into view',locate(env,p,key) and p.evaluate('scrollY>1000'))
        p.evaluate("box.setAttribute('translate','no')")
        e.check('opt out applies before the mutation debounce expires',not reading(env,p) and not locate(env,p,key))
        p.evaluate("box.removeAttribute('translate');box.style.marginTop='0px'")
        assert wait_for(p,lambda:len(reading(env,p))==1,2000)
        p.evaluate("box.querySelector('p').firstChild.data='A replacement '")
        e.check('same host with a different sentence invalidates old source immediately',
                all('first' not in r['source'] for r in reading(env,p)))
    finally:
        p.close()

    setup(env)
    e.mock_replies['Open settings']='打开设置'
    p=local(env,'menu.example','<div id=menu popover=manual role=menu><button role=menuitem>Open settings</button></div>')
    try:
        p.evaluate('menu.showPopover()')
        start(env,p)
        old=reading(env,p)[0]['id']
        p.evaluate('menu.hidePopover()')
        p.wait_for_timeout(460)
        e.check('closed popovers are absent from the reader',not reading(env,p) and not locate(env,p,old))
    finally:
        p.close()


def listing(env):
    setup(env)
    p=local(env,'list.example','<main>'+paragraph('first')+
            '<x-entry id=entry><template shadowrootmode=open>'+paragraph('middle')+
            '</template></x-entry><div id=last>'+paragraph('last')+'</div></main>')
    try:
        start(env,p,3)
        def order():
            return [r['source'].split()[2] for r in reading(env,p)]
        e.check('read across component tree in source order',order()==['first','middle','last'])
        p.evaluate("last.after(entry)")
        p.wait_for_timeout(790)
        e.check('reorder a mounted component',order()==['first','last','middle'])
        p.evaluate("s=>{last.before(entry);entry.shadowRoot.innerHTML=s}",paragraph('middle'))
        p.wait_for_timeout(950)
        e.check('rebuilt shadow paragraph keeps its correct position',order()==['first','middle','last'])
    finally:
        p.close()

    label='Cafe\u0301 lamps'
    e.mock_replies[label]='咖啡厅灯具'
    p=local(env,'glyph.example','<style>h2 span{display:inline-block}</style><h2>'+
            ''.join(f'<span>{c}</span>' for c in label)+'</h2>')
    try:
        env.set_active(p,True)
        e.check('combining accents may have zero width while the base glyph stays visible',
                wait_for(p,lambda:any(r['source']==label and r['translation']=='咖啡厅灯具'for r in reading(env,p)),3500))
    finally:
        p.close()

    p=local(env,'long.example','<style>p{margin:3px 0;font:15px/18px Arial}</style><main>'+
            ''.join(paragraph(chr(65+i))for i in range(20))+'</main>')
    pop=None
    try:
        start(env,p,20)
        pop=popup(env,p)
        open_reader(pop)
        last=pop.locator('.reading-item button').last
        last.scroll_into_view_if_needed()
        p.evaluate("document.querySelector('main p:last-child').remove()")
        obsolete=pop.locator('.reading-item').filter(has_text='the T chapter')
        if obsolete.count():
            obsolete.locator('button').click(timeout=2200)
        pop.wait_for_timeout(420)
        e.check('stale locate never closes on another row, feedback remains visible at the bottom',
                not pop.is_closed() and not obsolete.count() and pop.evaluate("""()=>{
                  const r=document.querySelector('[role=status]')?.getBoundingClientRect()
                  return !!r && r.top>=0 && r.bottom<=innerHeight
                }"""))
    finally:
        if pop and not pop.is_closed():pop.close()
        p.close()


def refresh(env):
    setup(env)
    e.mock_replies['There are <g1>26 tickets.</g1>']='还剩<g1>50 张票</g1>。'
    p=local(env,'count.example','<p>There are <b>26 tickets.</b></p>')
    pop=None
    try:
        env.set_active(p,True)
        assert wait_for(p,lambda:bool(env.state(p)['lastError']),3900)
        pop=popup(env,p)
        e.check('numeric guard shows one clear warning without claiming nothing needed translation',
                wait_for(pop,lambda:pop.locator('.pop-error').count()==1) and
                '无需翻译' not in pop.locator('body').inner_text() and not pop.locator('#open-reader').count())
    finally:
        if pop:pop.close()
        p.close()
    setup(env)
    p=local(env,'change.example',paragraph('library'))
    pop=None
    try:
        start(env,p)
        pop=popup(env,p)
        pop.locator('#open-reader').wait_for(timeout=2600)
        pop.wait_for_timeout(650)
        e.mock_replies['Read the library <g1>chapter.</g1>']='図書館の<g1>章。</g1>'
        pop.select_option('#targetLang','ja')
        e.check('changing the target language invalidates the old count',
                wait_for(pop, lambda:not pop.locator('#open-reader').count() and '図書館' in p.locator('p').inner_text(),3400))
    finally:
        if pop:pop.close()
        p.close()
    setup(env)
    e.mock_replies['Read details']='请阅读博物馆的完整参观说明和今日推荐内容。'
    h='<style>section{display:grid;grid-template-columns:repeat(9,1fr)}p{height:26px;overflow:hidden;width:138px;font:17px/26px Arial;margin:1px}</style>'
    p=local(env,'count.example',h+'<section>'+('<p>Read details</p>'*162)+'</section>')
    pop=None
    try:
        p.set_viewport_size({'width':1860,'height':1400})
        pop=popup(env,p)
        pop.locator('#toggle').click()
        e.check('popup follows a batch larger than one layout check',
                wait_for(pop,lambda:'162' in ''.join(pop.locator('#open-reader').all_text_contents()),4100)
                and len(reading(env,p))==162)
    finally:
        if pop: pop.close()
        p.close()


def in_progress(env):
    setup(env)
    p=local(env,'delayed.example',paragraph('manual'))
    pop=None
    e.delays['translate']=1.4
    try:
        p.evaluate('getSelection().selectAllChildren(document.querySelector("p"))')
        n=len(e.requests_log)
        env.command('translate-selection',p)
        assert wait_for(p,lambda:sent(n),3600)
        pop=popup(env,p)
        p.evaluate('getSelection().removeAllRanges()')
        e.check('inactive page keeps polling until a single selected passage arrives',
                wait_for(pop,lambda:pop.locator('#restore').count()==1 and pop.locator('#open-reader').count()==1,4650)
                and not env.state(p)['active'])
    finally:
        e.delays['translate']=0
        if pop:pop.close()
        p.close()


def frame_changes(env):
    for case in ('nested','tiny','direct','slot','shadow'):
        setup(env)
        other=env.base.replace('127.0.0.1','localhost')
        e.PAGES['/inside']='<!doctype html><main>'+paragraph('grandchild')+'</main>'
        iframe='<iframe height=163 width=480 src="/inside"></iframe>'
        change="gate.setAttribute('translate','no')"
        if case=='slot':
            body='<x-host id=host style="display:block"><template shadowrootmode=open><div id=gate><slot></slot></div></template>'+iframe+'</x-host>'
            change="host.shadowRoot.querySelector('#gate').setAttribute('translate','no')"
        elif case=='shadow':
            body='<div id=gate><x-host><template shadowrootmode=open>'+iframe+'</template></x-host></div>'
        else:
            body='<div id=gate>'+iframe+'</div>'
        if case=='tiny':
            change="gate.querySelector('iframe').height='52';"+change
        if case=='direct':
            change="gate.querySelector('iframe').setAttribute('aria-hidden','true')"
        e.PAGES['/middle']='<!doctype html><main>'+body+'</main>'
        e.PAGES['/outer']=f'<!doctype html><main><iframe height=290 width=600 src="{other}/middle"></iframe></main>'
        p=env.open('/outer' if case=='nested' else '/middle')
        try:
            p.wait_for_timeout(460)
            parent=p.frames[-2]
            inner=p.frames[-1]
            n=len(e.requests_log)
            if case=='shadow' and not parent.evaluate('window.length'):
                env.set_active(p,True)
                p.wait_for_timeout(880)
                e.check('unaddressable shadow frame stays out of requests and the reader',not sent(n) and not reading(env,p))
                continue
            start(env,p)
            n=len(e.requests_log)
            parent.evaluate(change)
            e.check('retire previously authorized document after opt-out in '+case,
                    wait_for(p,lambda:not inner.locator('#pure-translate-style').count(),2050) and
                    not env.state(p)['separate'] and not sent(n))
        finally:
            p.close()


def child_warning(env):
    setup(env)
    e.mock_replies['Tickets for <g1>19 visitors.</g1>']='仅限<g1>99位访客</g1>。'
    e.PAGES['/guarded-child']='<!doctype html><p>Tickets for <b>19 visitors.</b></p>'
    e.PAGES['/child-count']='<!doctype html><iframe width=500 height=160 src="/guarded-child"></iframe>'
    p=env.open('/child-count')
    pop=None
    try:
        env.set_active(p,True)
        assert wait_for(p,lambda:env.state(p)['failed']==1)
        pop=popup(env,p)
        e.check('child-only safety warning is visible and supersedes nothing-to-do',
                wait_for(pop,lambda:'数字或符号' in pop.locator('body').inner_text(),2150)
                and '无需翻译' not in pop.locator('body').inner_text()
                and pop.locator('#retry').count()==1 and not pop.locator('#retry-model').count())
    finally:
        if pop:pop.close()
        p.close()


def frames(env):
    other=env.base.replace('127.0.0.1','localhost')
    for top,action in [('<p>只有主文档使用中文。</p>','box.hidden=true'),('','box.style.display="none"'),
                       ('','box.setAttribute("translate","no")'),('','box.setAttribute("aria-hidden","true")')]:
        setup(env)
        e.PAGES['/reader-parent']=f'<!doctype html><main>{top}<div id=box><iframe width=560 height=183 src="{other}/chapter"></iframe></div></main>'
        e.PAGES['/chapter']='<!doctype html><main>'+paragraph('embedded')+'</main>'
        e.delays['translate']=0.45
        p=env.open('/reader-parent')
        pop=None
        try:
            p.wait_for_timeout(520)
            pop=popup(env,p)
            pop.locator('#toggle').click()
            assert wait_for(p,lambda:env.state(p)['separate']==1,4800)
            e.check('late child count appears with popup open '+action,wait_for(pop,
                    lambda:'1' in ''.join(pop.locator('#open-reader').all_text_contents()),2750)
                    and '无需翻译' not in pop.locator('body').inner_text())
            if not pop.locator('#open-reader').count():
                pop.close()
                pop=popup(env,p)
            open_reader(pop)
            n=len(e.requests_log)
            p.evaluate(action)
            p.wait_for_timeout(600)
            e.check('frame permission revalidated for count '+action,env.state(p)['separate']==0)
            if 'style.' not in action:
                e.check('withdrawing an embedded document retires its local rendering '+action,
                        wait_for(p,lambda:not p.frames[1].locator('#pure-translate-style').count(),2050))
            e.check('frame permission revalidated in an open list '+action,wait_for(pop,
                    lambda:not pop.locator('.reading-item').count(),2150))
            pop.locator('#close-reader').click()
            e.check('dismissed frame leaves no count or new requests '+action,wait_for(pop,
                    lambda:not pop.locator('#open-reader').count()) and not sent(n))
        finally:
            e.delays['translate']=0
            if pop and not pop.is_closed():pop.close()
            p.close()


def nested(env):
    setup(env)
    other=env.base.replace('127.0.0.1','localhost')
    css='<style>body{margin:0}.sc{overflow:auto;height:242px;width:690px}.spacer{height:900px}iframe{display:block;border:0}</style>'
    e.PAGES['/top-reader']='<!doctype html>'+css+paragraph('root')+f'<div class=sc><iframe src="{other}/middle-reader" width=660 height=230></iframe><div class=spacer></div></div><div class=spacer></div>'
    e.PAGES['/middle-reader']='<!doctype html>'+css+paragraph('middle')+f'<div class=sc style="width:610px;height:156px"><iframe width=560 height=136 src="{env.base}/inner-reader"></iframe><div class=spacer></div></div><div class=spacer></div>'
    e.PAGES['/inner-reader']='<!doctype html>'+css+paragraph('inner')+'<div class=spacer></div>'
    e.PAGES['/new-reader']='<!doctype html>'+css+paragraph('new')
    p=env.open('/top-reader',1100,750)
    pop=None
    try:
        p.wait_for_timeout(690)
        start(env,p,3)
        frames=p.frames
        assert len(frames)==3
        for f in frames:
            f.evaluate("()=>{scrollTo(0,730);const el=document.querySelector('.sc');if(el)el.scrollTop=610}")
        pop=popup(env,p)
        open_reader(pop)
        e.check('aggregate nested reader items exactly once',pop.locator('.reading-item').count()==3)
        pop.locator('.reading-item').filter(has_text='inner').locator('button').click(timeout=3100)
        p.wait_for_timeout(520)
        rect=frames[2].locator('p').bounding_box()
        e.check('cross-origin locator scrolls through two embedding scrollports',
                pop.is_closed() and rect is not None and 0<=rect['y']<730)
        if not pop.is_closed():pop.close()
        pop=popup(env,p)
        open_reader(pop)
        frames[1].evaluate("s=>document.querySelector('iframe').src=s",env.base+'/new-reader')
        p.wait_for_timeout(1220)
        old=pop.locator('.reading-item').filter(has_text='inner')
        if old.count():old.locator('button').click(timeout=2200)
        p.wait_for_timeout(250)
        e.check('new embedded document never inherits an obsolete locate action',
                not pop.is_closed() and not old.count())
    finally:
        if pop and not pop.is_closed():pop.close()
        p.close()


def fullscreen(env):
    setup(env)
    e.mock_replies['Open settings']='打开设置'
    body='<!doctype html><style>button{font:18px/24px Arial;width:234px;height:42px;text-align:left}</style><div role=dialog><nav><button>Open settings</button></nav></div>'
    other=env.base.replace('127.0.0.1','localhost')
    e.PAGES['/top-menu']=body+f'<iframe width=460 height=140 src="/menu-in-frame"></iframe><iframe width=460 height=140 src="{other}/menu-in-frame"></iframe>'
    e.PAGES['/menu-in-frame']=body
    p=env.open('/top-menu',1100,800)
    try:
        p.mouse.move(1000,680)
        p.wait_for_timeout(410)
        start(env,p,3)
        def masks():
            return [f.evaluate("[...CSS.highlights].filter(([k])=>k.startsWith('pt-label-')).reduce((n,[k,v])=>n+v.size,0)") for f in p.frames]
        e.check('all embedded menus start visible',masks()==[1,1,1])
        p.evaluate('document.documentElement.requestFullscreen()')
        p.wait_for_timeout(720)
        e.check('top fullscreen clears menu masks in all frames and disallows the reader',
                masks()==[0,0,0] and not reading(env,p))
        p.evaluate('document.exitFullscreen()')
        e.check('all menus return intact after fullscreen',wait_for(p,lambda:masks()==[1,1,1]))
    finally:
        p.close()


def late_controls(env):
    setup(env)
    e.mock_replies.update({'Open guide':'打开指南','Save changes':'保存更改','Read more':'了解更多'})
    p=local(env,'late.example','''<main>
      <p>Read more</p><section id=late style="display:none"><button id=b>Open guide</button></section>
      <div id=widget></div></main>''')
    try:
        env.set_active(p,True)
        assert wait_for(p,lambda:p.locator('p').inner_text()=='了解更多',3600)
        p.evaluate("""()=>{
          late.style.display='contents'
          widget.attachShadow({mode:'open'}).innerHTML='<button>Save changes</button>'
          window.hits=0
          for(const button of [b,widget.shadowRoot.querySelector('button')]){
            const name=button.textContent
            button.addEventListener('click',()=>{if(button.textContent===name) hits++})
          }
        }""")
        p.locator('#widget button').hover(timeout=2600)
        for n in range(2):
            e.check('late commands retain a copyable label, including after restart '+str(n),
                    wait_for(p,lambda:{r['source'] for r in reading(env,p)}=={'Open guide','Save changes'},3800))
            p.locator('#b').click(timeout=2400)
            p.locator('#widget button').click(timeout=2400)
            e.check('late commands keep their original command identity '+str(n),p.evaluate('hits')==2*(n+1))
            if not n:
                env.set_active(p,False)
                assert wait_for(p,lambda:not reading(env,p))
                env.set_active(p,True)
    finally:
        p.close()


class Reject(e.Model):
    fail=True
    calls=0

    def do_POST(self):
        Reject.calls+=1
        if not Reject.fail:
            return super().do_POST()
        self.rfile.read(int(self.headers['Content-Length']))
        body=json.dumps({'error':{'message':'Local synthetic rejection'}}).encode()
        self.send_response(400)
        self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def failed_child(env):
    setup(env)
    other=env.base.replace('127.0.0.1','localhost')
    e.mock_replies['Open settings']='打开设置'
    e.PAGES['/only-embedded']=f'<!doctype html><main><iframe width=560 height=165 src="{other}/fail"></iframe></main>'
    e.PAGES['/fail']='<!doctype html><div role=dialog><nav><button>Open settings</button></nav></div>'
    p=env.open('/only-embedded')
    pop=None
    try:
        p.wait_for_timeout(430)
        env.set_active(p,True)
        assert wait_for(p,lambda:Reject.calls>0,3700)
        p.wait_for_timeout(1260)
        pop=popup(env,p)
        e.check('child-only failure has ordinary retry but no implicit permission to change models',
                wait_for(pop,lambda:pop.locator('#retry').count()==1,2000) and not pop.locator('#retry-model').count())
        e.check('child failure is explained without disclosing arbitrary response details',
                pop.locator('.pop-error').count()==1 and 'Local synthetic rejection' not in pop.locator('body').inner_text())
        if pop.locator('#retry').count():
            before=Reject.calls
            Reject.fail=False
            pop.locator('#retry').click()
            e.check('child retry reaches the original provider once and restores the reader',
                    wait_for(pop,lambda:pop.locator('#open-reader').count()==1 and not pop.locator('#retry').count(),4200)
                    and Reject.calls==before+1 and env.stored('pageEngine')=='provider:mock')
    finally:
        if pop:pop.close()
        p.close()


if __name__=='__main__':
    extension=Path(sys.argv[1])
    with local_browser(extension) as browser:
        for run in [freshness, listing, refresh, in_progress, frames, frame_changes, child_warning, nested, fullscreen, late_controls]:
            run(browser)
    with local_browser(extension,Reject) as browser:
        failed_child(browser)
    print(f'{sum(e.results)}/{len(e.results)}')
    sys.exit(0 if all(e.results) else 1)
