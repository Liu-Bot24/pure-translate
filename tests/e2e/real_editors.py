"""Optional real editor checks in isolated Chromium, without a site account.

Run: python -B tests/e2e/real_editors.py .output/chrome-mv3 <fixture-directory>
The directory is outside the extension with the following npm test dependencies,
installed separately with --ignore-scripts (the test never installs anything):
react@18.3.1 react-dom@18.3.1 draft-js@0.11.7 esbuild@0.27.2
prosemirror-view@1.41.4 prosemirror-model@1.25.4 prosemirror-state@1.4.4
prosemirror-keymap@1.2.3 prosemirror-history@1.5.0 prosemirror-schema-basic@1.2.4
lexical@0.40.0 @lexical/rich-text@0.40.0 @lexical/history@0.40.0
"""
import subprocess
import sys
from pathlib import Path

import run_e2e as e
from local_browser import local_browser
from social_input import open_fixture, wait_for


EDITORS = [('Draft','https://x.com/compose/post'), ('Lexical','https://www.reddit.com/comment/'),
           ('ProseMirror','https://www.instagram.com/direct/')]
BUILD = """
const {outputFiles}=require('esbuild').buildSync({
  stdin:{contents:require('fs').readFileSync(0,'utf8'),resolveDir:process.cwd()},
  write:false,bundle:true,format:'iife',define:{'process.env.NODE_ENV':'"production"',global:'globalThis'}
})
process.stdout.write(outputFiles[0].contents)
"""


def scenario(env, script, kind, url, mode, index):
    label=f'{kind} {mode}'
    manual=mode in ('partial','whole','prior-selected','shadow-selected')
    word=('Butterflies' if manual else '公园有三条新步道')+str(index)
    reply=('蝴蝶' if manual else 'Three more trails in the park ')+str(index)
    prefix='@Guest' if mode=='mention' else ''
    suffix=' near the river' if mode=='partial' else ''
    lines=['First independent note',prefix+word+suffix,'Other note below']
    expected=[lines[0],prefix+reply+suffix,lines[2]]
    e.mock_replies[word]=reply
    page=open_fixture(env,url,'<style>#mount{width:650px;margin:50px;white-space:pre-wrap}</style><form><div id=mount></div></form>')
    errors=[]
    page.on('pageerror',lambda err:errors.append(str(err)))
    try:
        if mode=='shadow-selected':
            page.evaluate("""()=>{
              const host=document.createElement('x-editor')
              const mount=document.getElementById('mount')
              mount.before(host)
              host.attachShadow({mode:'open'}).append(mount)
            }""")
        page.add_script_tag(content=script)
        page.evaluate("([k,l])=>start(k,l)",[kind,lines])
        page.wait_for_function("""()=>window.report &&
            (document.querySelector('x-editor')?.shadowRoot??document).querySelector('[contenteditable=true]')""")
        page.wait_for_timeout(310)
        assert page.evaluate('[report(),dom()]')==[lines,lines]
        assert page.evaluate("t=>place(t,3)",word+suffix)
        page.wait_for_timeout(170)
        if mode in ('prior','prior-selected','shadow-selected'):
            page.keyboard.press('q')
            word=word[:3]+'q'+word[3:]
            lines[1]=word
            e.mock_replies[word]=reply
            assert wait_for(page,lambda:page.evaluate('report()')==lines)
        mark=len(e.requests_log)
        if manual:
            page.evaluate("""n=>{
                const s=(document.querySelector('x-editor')?.shadowRoot??document).getSelection()
                s.setBaseAndExtent(s.anchorNode,0,s.anchorNode,n)
            }""",len(word))
            page.wait_for_timeout(160)
            env.command('translate-selection',page)
            change=page.locator('pt-overlay .card .replace')
            if wait_for(page,lambda:change.count()==1 and change.is_enabled()
                        and page.locator('pt-overlay .card .output').text_content()==reply,2150):
                change.click()
        else:
            page.keyboard.press('Alt+Backquote')
        wait_for(page,lambda:page.evaluate('report()')==expected,1650)
        page.wait_for_timeout(275)
        sent=[s for q in e.translate_requests(mark) for s in q['texts']]
        e.check(label+' sends only the intended text',sent==[word])
        actual=page.evaluate('[report(),dom(),window.sent||false]')
        e.check(label+' updates both the draft and visible text, without submitting',actual==[expected,expected,False])
        if mode=='mention':
            e.check(label+' keeps the non-editable mention',page.locator('[data-mention][contenteditable=false]').all_text_contents()==['@Guest'])
        if mode=='typing':
            page.keyboard.insert_text('!')
            page.wait_for_timeout(275)
            typed=[expected[0],expected[1]+'!',expected[2]]
            e.check(label+' continues typing at the new caret',page.evaluate('[report(),dom()]')==[typed,typed])
        else:
            page.keyboard.press('Control+z')
            page.wait_for_timeout(310)
            e.check(label+' undo restores the visible draft and the editor model',page.evaluate('[report(),dom()]')==[lines,lines])
        e.check(label+' runs without editor exceptions',not errors)
    finally:
        page.close()


if __name__=='__main__':
    fixture=Path(sys.argv[2]).resolve()
    script=subprocess.check_output(['node','-e',BUILD],cwd=fixture,
                                   input=Path(__file__).with_name('editor_fixture.js').read_bytes()).decode('utf-8')
    with local_browser(Path(e.EXT)) as env:
        env.settings(inputLang='en',selectionMode='off',targetLang='zh-CN',translateTitle=False,smartContext={'enabled':False},rules=[])
        for i,(name,site) in enumerate(EDITORS):
            extra={'Draft':['mention'],'ProseMirror':['shadow-selected']}.get(name,[])
            for j,case in enumerate(['shortcut','typing','partial','whole','prior','prior-selected']+extra):
                env.patch(inputLang='' if case in ('prior-selected','shadow-selected') else 'en')
                scenario(env,script,name,site,case,i*10+j)
    print(f'{sum(e.results)}/{len(e.results)} passed')
    sys.exit(0 if all(e.results) else 1)
