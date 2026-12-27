"""Optional real Slate, Quill and TinyMCE tests in the isolated browser.

Run like real_editors.py. Its separate fixture directory also needs
slate@0.118.1 slate-dom@0.116.0 slate-react@0.117.4 slate-history@0.113.1
quill@2.0.3 tinymce@7.9.1. No dependencies are installed by these tests.
"""
from pathlib import Path
import subprocess
import sys

import run_e2e as e
from cross_site import sent
from local_browser import local_browser
from real_editors import BUILD
from social_input import wait_for


def scenario(env, fixture, script, kind, mode, index):
    label=f'{kind} {mode}'
    word='今天适合去公园散步'+str(index)
    answer='A good day to walk in the park '+str(index)
    suffix='，周末见' if mode=='selected' else ''
    lines=['We saw the sunrise.',word+suffix,'Until next time.']
    changed=[lines[0],answer+suffix,lines[2]]
    page=env.open('/editors')
    page.set_default_timeout(4500)
    errors=[]
    page.on('pageerror',lambda error:errors.append(str(error)))
    try:
        if kind.startswith('Tiny'):
            root=fixture/'node_modules/tinymce'
            # Without the skin, the outer iframe is visibility:hidden. Keep
            # that as a separate negative control and load the real CSS otherwise.
            if mode!='hidden':
                def skin(route):
                    name='content.min.css' if 'content' in route.request.url else 'skin.min.css'
                    route.fulfill(path=str(root/'skins/ui/oxide'/name))
                page.route('**/test-skin/**',skin)
            for file in ['tinymce.min.js','models/dom/model.min.js','themes/silver/theme.min.js','icons/default/icons.min.js']:
                page.add_script_tag(path=str(root/file))
        if kind=='Quill':
            page.add_style_tag(path=str(fixture/'node_modules/quill/dist/quill.core.css'))
        page.add_script_tag(content=script)
        page.evaluate("([k,l,h])=>start(k,l,h)",[kind,lines,mode=='hidden'])
        page.wait_for_function("()=>window.report && visible() && visible().isContentEditable")
        page.wait_for_timeout(370)
        assert page.evaluate("[report(),plain()]")==[lines,lines]
        if kind=='TinyFrame':
            assert page.locator('iframe').first.is_visible()==(mode!='hidden')
        assert page.evaluate("([t,i])=>place(t,i)",[word+suffix,len(word) if mode=='end' else 2])
        page.wait_for_timeout(165)
        if mode in ('prior','prior-selected','trailing','during'):
            page.keyboard.press('q')
            word=word[:2]+'q'+word[2:]
            lines[1]=word
            assert wait_for(page,lambda:page.evaluate('report()')==lines)
            if mode=='trailing':
                # Let the keystroke start its own selection window. Measuring
                # the paragraph then queues a trailing selection update.
                page.wait_for_timeout(32)
        mark=len(e.requests_log)
        e.mock_replies[word]=answer
        if mode in ('selected','prior-selected'):
            page.evaluate("""n=>{
                const s=visible().ownerDocument.getSelection()
                s.setBaseAndExtent(s.anchorNode,0,s.anchorNode,n)
            }""",len(word))
            page.wait_for_timeout(150)
            env.command('translate-selection',page)
            def find_button():
                for frame in page.frames:
                    btn=frame.locator("pt-overlay .card .replace")
                    if btn.count()==1 and btn.is_enabled() and frame.locator("pt-overlay .card .output").all_text_contents()==[answer]:
                        return btn
            if wait_for(page,lambda:bool(find_button()),2100):
                find_button().click()
        else:
            if mode=='during':e.delays['translate']=.5
            page.keyboard.press('Alt+Backquote')
        if mode=='during':
            assert wait_for(page,lambda:bool(sent(mark)),1800)
            page.keyboard.press('w')
            lines[1]=word[:3]+'w'+word[3:]
            page.wait_for_timeout(845)
            e.check(label+' keeps the caret and cancels a late replacement after new input',
                    sent(mark)==[word] and page.evaluate('[report(),plain()]')==[lines,lines] and
                    not page.evaluate('!!window.sent') and not errors)
            return
        if mode=='hidden':
            page.wait_for_timeout(900)
            e.check(label+' protected frame never sends or rewrites a draft',
                    not sent(mark) and page.evaluate("[report(),plain()]")==[lines,lines])
            return
        wait_for(page,lambda:page.evaluate('report()')==changed,2100)
        page.wait_for_timeout(255)
        e.check(label+' sends only the intended text',sent(mark)==[word])
        e.check(label+' stored and visible drafts agree',page.evaluate('[report(),plain()]')==[changed,changed])
        if mode=='typing':
            page.keyboard.press('q')
            lines[1]=answer+'q'
        else:
            page.keyboard.press('Control+z')
        page.wait_for_timeout(340)
        e.check(label+' typing or undo preserves the exact draft',page.evaluate('[report(),plain()]')==[lines,lines])
        if mode=='trailing':
            page.keyboard.press('Control+z')
            lines[1]=word[:2]+word[3:]
            e.check(label+' second undo removes just the keystroke',
                    wait_for(page,lambda:page.evaluate('[report(),plain()]')==[lines,lines]))
        e.check(label+' no submit or editor exceptions',not page.evaluate('!!window.sent') and not errors)
    finally:
        if mode=='during':e.delays['translate']=0
        page.close()


if __name__=='__main__':
    fixture=Path(sys.argv[2]).resolve()
    script=subprocess.check_output(['node','-e',BUILD],cwd=fixture,
        input=Path(__file__).with_name('rich_editor_fixture.js').read_bytes()).decode('utf-8')
    e.PAGES['/editors']='''<!doctype html><html lang=en><meta charset=utf-8>
        <style>#mount{width:625px;padding:42px;white-space:pre-wrap}</style>
        <body><form><div id=mount></div><div id=tiny></div></form></body></html>'''
    with local_browser(Path(e.EXT)) as env:
        env.settings(inputLang='en',selectionMode='off',targetLang='zh-CN',translateTitle=False,
                     smartContext={'enabled':False},rules=[])
        for i,kind in enumerate(['Slate','Quill','TinyInline','TinyFrame']):
            modes=['middle','end','prior','selected','typing','prior-selected']
            if kind=='TinyFrame':
                modes.append('hidden')
            if kind=='Slate':
                modes.extend(['trailing','during'])
            for j,mode in enumerate(modes):
                env.patch(inputLang='' if mode=='prior-selected' else 'en')
                scenario(env,fixture,script,kind,mode,i*10+j)
    print(f'{sum(e.results)}/{len(e.results)} passed')
    sys.exit(0 if all(e.results) else 1)
