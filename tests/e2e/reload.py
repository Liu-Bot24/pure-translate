"""Reload the extension only in a fresh, isolated profile with a loopback site.
Run python -B tests/e2e/reload.py .output/chrome-mv3.
"""
from pathlib import Path
import sys
from threading import Event

import run_e2e as e
from local_browser import local_browser
from social_input import wait_for
from visibility import point


def exercise(ext, pending):
    name = 'pending edit' if pending else 'translated article'
    started,release,finished=Event(),Event(),Event()

    class Model(e.Model):
        def do_POST(self):
            if not pending or started.is_set():
                return super().do_POST()
            started.set()
            try:
                # The server must still be waiting when the replacement
                # worker takes over, even if loading the browser UI is slow.
                if release.wait(15):
                    super().do_POST()
            except ConnectionError:
                pass  # A reload may close this test-only connection.
            finally:
                finished.set()

    with local_browser(ext,Model) as env:
        env.settings(floatingButton=True, selectionMode='button', inputLang='en', targetLang='zh-CN',
                     translateTitle=False, displayMode='bilingual', smartContext={'enabled':False}, rules=[])
        errors=[]
        e.PAGES['/before-reload']='''<!doctype html><main><p id=text>Volunteers repaired the footpaths.</p>
            <textarea id=write>公园今天重新开放。</textarea><pt-overlay id=site>Native site element</pt-overlay></main>'''
        ident=env.ext_id
        controls=env.context.new_page()
        controls.set_default_timeout(4800)
        controls.goto('chrome://extensions/')
        row=controls.locator('extensions-item[id="'+ident+'"]')
        row.wait_for(state='visible')
        if not controls.evaluate("async()=> (await chrome.developerPrivate.getProfileConfiguration()).inDeveloperMode"):
            controls.locator('extensions-toolbar #devMode').click()
        reload_button=row.locator('#dev-reload-button')
        reload_button.wait_for(state='visible')
        p=env.open('/before-reload')
        p.on('pageerror',lambda error:errors.append(str(error)[:90]))
        # Inactive pages skip the focus check which triggered the original exception.
        focus=env.context.new_cdp_session(p)
        focus.send('Emulation.setFocusEmulationEnabled',{'enabled':True})
        assert wait_for(p,lambda:point(p,'.ball'))
        if pending:
            p.locator('#write').focus()
            p.keyboard.press('Alt+Backquote')
            assert wait_for(p,started.is_set) and p.locator('pt-overlay .toast').count()==1
        else:
            env.set_active(p,True)
            p.locator('#text pttranslation').wait_for(state='visible',timeout=3300)
        p.evaluate("""()=>{
          window.balls=()=>[...document.querySelectorAll('pt-overlay')].filter(h=>h.shadowRoot?.querySelector('.ball'))
          window.oldControls=balls()
          window.siteElement=site
        }""")
        assert p.evaluate('document.hasFocus() && oldControls.length===1')
        try:
            reload_button.click()
            assert wait_for(p,lambda:p.evaluate('balls().some(h=>!oldControls.includes(h))'),7200)
            assert not finished.is_set()
        finally:
            release.set()
        if pending:
            assert finished.wait(2)
        p.wait_for_timeout(850)
        e.check(name+' removes only the previous UI',p.evaluate("""oldControls.every(h=>!h.isConnected)
          && balls().length===1 && siteElement.isConnected && siteElement.textContent==='Native site element'"""))
        e.check(name+' restores original text and leaves typed content alone',
                p.locator('#text').inner_text()=='Volunteers repaired the footpaths.' and
                p.locator('#write').input_value()=='公园今天重新开放。' and not p.locator('pt-overlay .toast').count())
        settings=env.context.new_page()
        settings.goto('chrome-extension://'+ident+'/options.html')
        assert settings.evaluate("chrome.runtime.id") == ident
        env.options=settings
        e.check(name+' keeps the selected language and display mode',env.stored('inputLang')=='en'
                and env.stored('displayMode')=='bilingual')
        env.message({'type':'clearCache'})
        p.bring_to_front()
        mark=len(e.requests_log)
        xy=point(p,'.ball')
        assert xy
        p.mouse.click(*xy)
        e.check(name+' one action submits the article once',wait_for(p,lambda:p.locator('#text pttranslation').count()==1
                and '译:' in p.locator('#text').text_content(),3600) and
                [s for r in e.translate_requests(mark) for s in r['texts']]==['Volunteers repaired the footpaths.'])
        p.mouse.click(*xy)
        e.check(name+' can restore from the same button',wait_for(p,lambda:not p.locator('#text pttranslation').count()))
        e.check(name+' no stale listeners or errors',not errors and p.evaluate('balls().length===1'),repr(errors[:2]))
        p.close()


def during_fullscreen(ext):
    # Only this throwaway browser profile has the unpacked test extension.
    with local_browser(ext) as env:
        env.settings(displayMode='translationOnly',smartContext={'enabled':False},
                     translateTitle=False,rules=[],range='all')
        e.mock_replies.update({'Library news':'图书馆消息','Open settings':'打开设置'})
        e.PAGES['/reload-inner']='<!doctype html><p id=story>Library news</p>'
        other=env.base.replace('127.0.0.1','localhost')
        e.PAGES['/screen-reload']=f'''<!doctype html><main><p id=story>Library news</p>
            <iframe width=500 height=150 src="/reload-inner"></iframe>
            <iframe width=500 height=150 src="{other}/reload-inner"></iframe>
            <div role=dialog><nav><button>Open settings</button></nav></div></main>'''
        p=env.open('/screen-reload')
        env.set_active(p,True)
        assert wait_for(p,lambda:env.state(p)['separate']==1 and p.locator('#story').inner_text()=='图书馆消息',4000)
        assert len(p.frames)==3 and wait_for(p,lambda:all(
            f.locator('#story').inner_text()=='图书馆消息' for f in p.frames[1:]),3300)
        p.evaluate('document.documentElement.requestFullscreen()')
        p.wait_for_timeout(380)
        assert p.evaluate('!!document.fullscreenElement')
        env.options.evaluate('()=>{setTimeout(()=>chrome.runtime.reload(),60)}')
        p.wait_for_timeout(3890)
        e.check('the ephemeral extension worker was reloaded while in fullscreen',
                env.worker not in env.context.service_workers and p.evaluate('!!document.fullscreenElement'))
        p.evaluate('document.exitFullscreen()')
        e.check('after exit the retired instance leaves no old text, masks or reader styles',
                wait_for(p,lambda:p.evaluate("""story.innerText==='Library news' &&
                 !document.querySelector('style#pure-translate-style') &&
                 [...CSS.highlights].every(([k,v])=>!k.startsWith('pt-label-') || !v.size)"""),3300))


        for i,child in enumerate(p.frames[1:]):
            e.check(('same-origin' if not i else 'cross-origin')+' frame sheds retired translations on fullscreen exit',
                    wait_for(p,lambda:child.evaluate("""story.innerText==='Library news' &&
                      !document.querySelector('style#pure-translate-style')"""),2600))


def disabled_child(ext):
    with local_browser(ext) as env:
        env.settings(floatingButton=True,selectionMode='button',inputLang='en',smartContext={'enabled':False},rules=[])
        name=env.ext_id
        c=env.context.new_page()
        c.goto('chrome://extensions/')
        c.set_default_timeout(3800)
        row=c.locator('extensions-item[id="'+name+'"]')
        row.wait_for(state='visible')
        box=row.locator('#enableToggle')
        e.PAGES['/frame-host']='<!doctype html><iframe src="/frame-body" height=220 width=510></iframe>'
        e.PAGES['/frame-body']='<!doctype html><p id=words>Orange flowers and lemon trees</p><textarea id=message>Other words</textarea>'
        p=env.open('/frame-host'); p.wait_for_timeout(430)
        errors=[]
        p.on('pageerror',lambda ex:errors.append('invalidated' if 'Extension context invalidated' in str(ex) else 'other'))
        frame=p.frame_locator('iframe')
        words=frame.locator('#words');words.dblclick(position={'x':17,'y':8},delay=55)
        p.wait_for_timeout(440)
        visible=frame.locator('pt-overlay .bar .translate').is_visible()
        p.keyboard.press('Escape')
        assert box.evaluate('el=>el.checked===true')
        box.click()
        assert wait_for(c,lambda:box.count()==1 and box.evaluate('el=>!el.checked'))
        p.bring_to_front();p.wait_for_timeout(3320)
        before=len(errors)
        words.dblclick(position={'x':17,'y':8},delay=45)
        p.wait_for_timeout(540)
        after=len(errors)
        remaining=frame.locator("pt-overlay .bar").count()
        frame.locator('#message').focus()
        p.keyboard.press('Alt+Backquote');p.wait_for_timeout(280)
        e.check('a disabled idle frame cannot leave behind a selection button',visible and remaining==0)
        e.check('a disabled idle frame no longer intercepts key input',not errors and not after and not before and
                                        frame.locator('pt-overlay .toast').count()==0)


if __name__=='__main__':
    disabled_child(Path(e.EXT))
    during_fullscreen(Path(e.EXT))
    for pending in (False,True):
        exercise(Path(e.EXT),pending)
    print(f'{sum(e.results)}/{len(e.results)} passed')
    sys.exit(0 if all(e.results) else 1)
