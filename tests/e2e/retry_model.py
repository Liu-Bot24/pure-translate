"""Failed page translations. Simulated replies only, with the real extension and settings UI."""
import json
import sys
import time
from pathlib import Path

import run_e2e as e
from local_browser import local_browser
from social_input import wait_for


class TranslationStub(e.Model):
    calls=[]
    readers=[]
    failing=set()
    held=0
    fail_alt=False

    def do_POST(self):
        data=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        model=data['model']
        system,user=[v['content'] for v in data['messages']][:2]
        if system.startswith('You prepare briefs'):
            self.readers.append(model)
            return self.reply(json.dumps(dict(summary='Private article summary',domain='news',terms=[])))
        texts=json.loads(user)
        self.calls.append((model,texts,system))
        fail=(model=='main' and self.failing.intersection(texts)) or (model=='other' and self.fail_alt)
        if model=='other' and self.held:
            time.sleep(self.held)
        answer='[not a translation]' if fail else json.dumps([
            ('备用译文' if model=='other' else '常规译文')+str(len(t)) for t in texts],ensure_ascii=False)
        self.reply(answer)

    def reply(self,answer):
        body=json.dumps({'choices':[{'message':{'content':answer}}]}).encode('utf8')
        self.send_response(200)
        self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError,ConnectionResetError):
            pass


def setup(env, bad, display='translationOnly'):
    TranslationStub.calls.clear()
    TranslationStub.readers.clear()
    TranslationStub.failing=set(bad)
    TranslationStub.held=0
    TranslationStub.fail_alt=False
    provider=env.settings_dict()['providers'][0]
    provider.update(name='Local models',models=[
        dict(provider['models'][0],id=id,label=label,enabled=id!='disabled')
        for id,label in [('main','Main'),('other','PrivateChoice'),('disabled','HiddenChoice')]],
        defaultModel='main',maxItems=6,rpm=0)
    env.settings(providers=[provider],pageEngine='provider:mock',displayMode=display,
                 selectionMode='off',translateTitle=False,floatingButton=True,uiLanguage='zh',
                 smartContext={'enabled':True,'neighbours':3},rules=[])
    env.message({'type':'clearCache'})


def body(env, words, path='/retry'):
    e.PAGES[path]='<!doctype html><html lang="en"><title>Private page heading</title><main>'+''.join(
        f'<p id="item{idx}">{text}</p>' for idx,text in enumerate(words))+'</main></html>'
    page=env.open(path,1200,900)
    env.set_active(page,True)
    return page


def settled(env,p,done,failed,ms=4300):
    def ok():
        s=env.state(p)
        return s['done']==done and s['failed']==failed and s['total']==done+failed
    return wait_for(p,ok,ms)


def retry_controls(env):
    bad='“Build a garden in one afternoon!” sounds great.'
    original=['A private neighbouring paragraph.',bad,'Several trees stand beside the road.']
    setup(env,[bad])
    p=body(env,original)
    popup=None
    try:
        assert settled(env,p,2,1)
        err=p.locator('#item1 pterror')
        mark=len(TranslationStub.calls)
        err.click()
        assert wait_for(p,lambda:len(TranslationStub.calls)>mark)
        assert settled(env,p,2,1)
        e.check('ordinary retry keeps the main model and skips successful paragraphs',
                all(m=='main' and texts==[bad] for m,texts,_ in TranslationStub.calls[mark:]))
        e.check('the failed paragraph offers a model choice',p.locator('#item1 [data-pt-retry-model]').count()==1)
        popup=env.popup(p)
        e.check('the progress row has a separate model choice',popup.locator('#retry-model').count()==1)
    finally:
        if popup:popup.close()
        p.close()


def switch_by_message(env):
    source='The lighthouse is open all week.'
    prefix='Nearby words must remain on the original service.'
    setup(env,[source])
    p=body(env,[prefix,source,'There is a letter at the door.'],'/message-retry')
    try:
        assert settled(env,p,2,1)
        before=env.stored('pageEngine')
        tab=env.tab(p)['id']
        start=len(TranslationStub.calls)
        stamp=env.state(p)['failureSet']
        def send(engine,key=stamp):
            return env.message(dict(type='retryFailed',tabId=tab,engine=engine,failureSet=key))
        for wrong in ('model:mock/disabled','model:mock/not-found','model:mock/main','provider:mock','pool:invalid',''):
            send(wrong)
        send('model:mock/other','earlier')
        p.wait_for_timeout(220)
        e.check('stale, unavailable and malformed choices do not trigger requests',len(TranslationStub.calls)==start)
        send('model:mock/other')
        assert settled(env,p,3,0)
        e.check('only the failed paragraph reaches the selected model',len(TranslationStub.calls)==start+1 and
                TranslationStub.calls[-1][:2]==('other',[source]) and '备用译文' in p.locator('#item1').inner_text())
        e.check('neither nearby text nor title accompanies a one-off retry',
                prefix not in TranslationStub.calls[-1][2] and 'Private page heading' not in TranslationStub.calls[-1][2])
        e.check('retry leaves the default intact',env.stored('pageEngine')==before)
        TranslationStub.failing.clear()
        p.evaluate("""t=>{const el=document.createElement('p');el.id='fresh';el.textContent=t;document.querySelector('main').appendChild(el)}""",source)
        e.check('later text, even if identical, still uses the original model',
                wait_for(p,lambda:'常规译文' in p.locator('#fresh').inner_text(),3900) and TranslationStub.calls[-1][0]=='main')
        e.check('the single repaired instance stays repaired','备用译文' in p.locator('#item1').inner_text())
        env.set_active(p,False)
        e.check('translation off restores both copies',wait_for(p,lambda:p.locator('#item1').inner_text()==source and
                p.locator('#fresh').inner_text()==source))
    finally:p.close()


def choices_in_page(env,page):
    # An ordinary page cannot enumerate the model list. Inspect it only
    # through the test extension, then click at the actual rendered point.
    return env.options.evaluate("""async tabId=>(await chrome.scripting.executeScript({target:{tabId},func:()=>{
      for(const host of document.querySelectorAll('pt-overlay')){
        const r=chrome.dom.openOrClosedShadowRoot(host)
        if(!r || !r.querySelector('.picker'))continue
        return [...r.querySelectorAll('.picker button')].map(b=>{
          const rect=b.getBoundingClientRect()
          return [b.textContent,rect.left+rect.width/2,rect.top+rect.height/2]
        })
      }
      return []
    }}))[0].result""",env.tab(page)['id'])


def choose_other(env,page):
    assert wait_for(page,lambda:choices_in_page(env,page))
    row=next(r for r in choices_in_page(env,page) if 'PrivateChoice' in r[0])
    page.mouse.click(row[1],row[2])


def paragraph_retry(env):
    a,b='The tide comes in before sunset.','The road is closed on Sundays.'
    for mode in ('bilingual','translationOnly'):
        setup(env,[a,b],mode)
        p=body(env,['Ordinary text from the article.',a,b],'/two-errors')
        try:
            assert settled(env,p,1,2)
            choose=p.locator('#item1 [data-pt-retry-model]')
            assert wait_for(p,lambda:choose.count())
            mark=len(TranslationStub.calls)
            choose.evaluate("b=>b.click()")
            p.locator('#item1 pterror').evaluate("b=>b.click()")
            p.wait_for_timeout(160)
            e.check('scripted events do not open or retry '+mode,not choices_in_page(env,p) and len(TranslationStub.calls)==mark)
            choose.click()
            rows=choices_in_page(env,p)
            labels=[r[0] for r in rows]
            e.check('only active alternatives listed '+mode,
                    any('PrivateChoice' in label for label in labels) and
                    all('HiddenChoice' not in label and 'Local models · Main' not in label for label in labels))
            e.check('ordinary page cannot read model names '+mode,p.evaluate("""()=>
                !document.documentElement.innerHTML.includes('PrivateChoice') &&
                [...document.querySelectorAll('pt-overlay')].every(el=>!el.shadowRoot?.textContent.includes('PrivateChoice'))"""))
            p.keyboard.press('Escape')
            e.check('Escape returns focus without dispatch '+mode,choose.evaluate("b=>b===document.activeElement") and
                    not choices_in_page(env,p) and len(TranslationStub.calls)==mark)
            choose.press('Enter')
            choose_other(env,p)
            e.check('replace only the clicked failure '+mode,
                    settled(env,p,2,1) and '备用译文' in p.locator('#item1').inner_text() and
                    p.locator('#item2 pterror').count()==1 and len(TranslationStub.calls)==mark+1 and
                    TranslationStub.calls[-1][:2]==('other',[a]))
            TranslationStub.failing.clear()
            p.locator('#item2 pterror').click()
            e.check('other failure can still use ordinary retry '+mode,
                    settled(env,p,3,0) and TranslationStub.calls[-1][:2]==('main',[b]) and
                    not p.locator('[data-pt-retry-model]').count())
        finally:p.close()


def toolbar_retry(env):
    failure='“Built X from a single sentence!” sounds awesome.'
    setup(env,[failure])
    words=['The article describes a riverside walk in section '+str(i)+'.' for i in range(108)]+[failure]
    e.PAGES['/only-last']='<!doctype html><style>p{margin:0;font:14px/20px sans-serif}</style><main>'+''.join(
        f'<p id="item{i}">{text}</p>' for i,text in enumerate(words))+'</main>'
    p=env.open('/only-last',1150,3400)
    popup=None
    try:
        env.set_active(p,True)
        assert settled(env,p,108,1,12000),env.state(p)['done']
        earlier=p.locator('main p').all_text_contents()[:-1]
        before=len(TranslationStub.calls)
        popup=env.popup(p)
        popup.set_viewport_size({'width':340,'height':580})
        e.check('108 of 109, both retry actions available', '108 / 109' in popup.locator('.pop-progress').inner_text()
                and popup.locator('#retry').is_visible() and popup.locator('#retry-model').is_visible())
        popup.locator('#retry').click()
        assert wait_for(p,lambda:len(TranslationStub.calls)>before)
        assert settled(env,p,108,1)
        e.check('regular toolbar retry stays on the original service',
                all(m=='main' and texts==[failure] for m,texts,_ in TranslationStub.calls[before:]))
        mark=len(TranslationStub.calls)
        popup.locator('#retry-model').click()
        option=popup.get_by_role('menuitem',name='Local models · PrivateChoice')
        option.wait_for(timeout=2000)
        e.check('opening picker never translates',len(TranslationStub.calls)==mark)
        option.click()
        e.check('one alternate call finishes 109 of 109',settled(env,p,109,0,6500) and
                len(TranslationStub.calls)==mark+1 and TranslationStub.calls[-1][:2]==('other',[failure]))
        e.check('no context briefs for the alternate and no surrounding text in its call',
                'other' not in TranslationStub.readers and 'Private article summary' not in TranslationStub.calls[-1][2] and
                'riverside walk' not in TranslationStub.calls[-1][2])
        e.check('the first 108 results and engine selection are unchanged',
                p.locator('main p').all_text_contents()[:-1]==earlier and env.stored('pageEngine')=='provider:mock')
        e.check('progress and error UI settle after the successful retry',
                wait_for(p,lambda:not popup.locator('#retry-model,.pop-error').count() and
                         '109 / 109' in popup.locator('.pop-progress').inner_text(),3300))
    finally:
        if popup:popup.close()
        p.close()


def interrupted(env):
    word='The river rises after sunset.'
    setup(env,[word])
    TranslationStub.fail_alt=True
    page=body(env,[word],'/new-failure')
    try:
        assert settled(env,page,0,1)
        old=env.state(page)['failureSet']
        page.locator('[data-pt-retry-model]').click()
        choose_other(env,page)
        assert wait_for(page,lambda:any(m=='other' for m,_,_ in TranslationStub.calls))
        assert settled(env,page,0,1)
        before=len(TranslationStub.calls)
        env.message(dict(type='retryFailed',tabId=env.tab(page)['id'],failureSet=old,engine='model:mock/other'))
        page.wait_for_timeout(220)
        e.check('a failed substitute leaves one retryable error and rejects old commands',
                before==len(TranslationStub.calls) and page.locator('pterror').count()==1)
        TranslationStub.failing.clear()
        page.locator('pterror').press('Enter')
        e.check('ordinary retry after a failed substitute returns to the main model',
                settled(env,page,1,0) and TranslationStub.calls[-1][:2]==('main',[word]))
    finally:
        page.close()
    for action in ('stop','replace','exclude'):
        setup(env,[word])
        TranslationStub.held=.68
        page=body(env,[word],'/late-'+action)
        try:
            assert settled(env,page,0,1)
            page.locator('[data-pt-retry-model]').click()
            choose_other(env,page)
            assert wait_for(page,lambda:any(m=='other' for m,_,_ in TranslationStub.calls))
            if action=='stop':env.set_active(page,False)
            if action=='replace':page.evaluate("item0.textContent='New text from the page.'")
            if action=='exclude':page.evaluate("item0.setAttribute('translate','no')")
            page.wait_for_timeout(1230)
            e.check('discard late replacement on '+action,not page.locator('pterror').count() and
                    '备用译文' not in page.locator('#item0').inner_text() and
                    [texts for m,texts,_ in TranslationStub.calls if m=='other']==[[word]] and
                    (page.locator('#item0').inner_text()==word if action!='replace' else
                     '常规译文' in page.locator('#item0').inner_text()))
        finally:page.close()


def floating_retry(env):
    words=['Opening hours for this week.','Closing hours for next week.']
    setup(env,words)
    p=body(env,words,'/floating-retry')
    try:
        assert settled(env,p,0,2)
        mark=len(TranslationStub.calls)
        p.locator('pt-overlay .ball').hover()
        choice=p.locator('pt-overlay .retry-alt')
        choice.click(timeout=2400)
        choose_other(env,p)
        e.check('floating menu sends exactly the two failed paragraphs separately',
                settled(env,p,2,0) and
                sorted((m,texts) for m,texts,_ in TranslationStub.calls[mark:])==sorted(('other',[s]) for s in words))
        e.check('floating retry controls disappear on success',
                not choice.is_visible() and not choices_in_page(env,p))
    finally:p.close()


def keyboard_retry(env):
    word='Two tickets for the opening night.'
    setup(env,[word])
    providers=env.stored('providers')
    providers[0]['models'] += [dict(providers[0]['models'][0],id=f'candidate{i}',label='Example '+str(i)+'x'*38)
                               for i in range(16)]
    env.patch(uiLanguage='en',theme='light',providers=providers)
    p=body(env,[word],'/retry-keyboard')
    popup=None
    try:
        assert settled(env,p,0,1)
        mark=len(TranslationStub.calls)
        p.set_viewport_size({'width':320,'height':284})
        p.locator('[data-pt-retry-model]').press('Enter')
        p.keyboard.press('End')
        e.check('last model stays reachable in a short, scrollable menu',
                wait_for(p,lambda:len(choices_in_page(env,p))>=18 and 0<choices_in_page(env,p)[-1][2]<284))
        p.keyboard.press('Escape')
        popup=env.popup(p)
        # Intentionally narrower than the English popup. The browser can
        # dispatch the focus scroll after opening the model list.
        popup.set_viewport_size({'width':340,'height':520})
        popup.locator('#retry-model').click()
        popup.evaluate("document.dispatchEvent(new Event('scroll'))")
        popup.wait_for_timeout(120)
        menu=popup.locator('.picker')
        ready=menu.count()==1 and menu.is_visible()
        e.check('a delayed scroll without trigger movement leaves the menu open',ready)
        if ready:
            bb=menu.bounding_box()
            e.check('model list fits the available viewport',
                    bb['x']>=0 and bb['x']+bb['width']<=340 and bb['y']>=0 and bb['y']+bb['height']<=520)
            popup.keyboard.press('End')
            popup.keyboard.press('Home')
            e.check('keyboard navigation alone sends nothing',len(TranslationStub.calls)==mark)
            popup.keyboard.press('Enter')
            e.check('Enter uses an enabled sibling model once',settled(env,p,1,0) and
                    len(TranslationStub.calls)==mark+1 and TranslationStub.calls[-1][:2]==('other',[word]))
    finally:
        if popup:popup.close()
        p.close()


def run(env):
    retry_controls(env)
    switch_by_message(env)
    paragraph_retry(env)
    toolbar_retry(env)
    interrupted(env)
    floating_retry(env)
    keyboard_retry(env)


if __name__=='__main__':
    with local_browser(Path(e.EXT),TranslationStub) as env:run(env)
    print(f'{sum(e.results)}/{len(e.results)} passed')
    sys.exit(0 if all(e.results) else 1)
