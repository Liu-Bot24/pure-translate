"""Offline social composers. Real extension, browser shortcuts and loopback model.
Run python -B tests/e2e/social_input.py .output/chrome-mv3.
"""
import sys
from pathlib import Path

import run_e2e as e
from local_browser import local_browser


DRAFT = """<div class="DraftEditor-root"><div id="write" class="notranslate public-DraftEditor-content"
 role="textbox" aria-multiline="true" data-testid="tweetTextarea_0" contenteditable="true">
 <div data-contents="true"><div data-block="true"><div class="public-DraftStyleDefault-block">
 <span data-offset-key="ab-0-0"><span data-text="true">{text}</span></span></div></div></div></div></div>"""
RICH = '<div id=write role=textbox contenteditable=true {attrs}><p><span data-lexical-text=true>{text}</span></p><p>OtherParagraph</p></div>'
PLAIN = '<textarea id=write>{text}</textarea>'
SCRIPT = """<script>
window.eventsSeen=0;
document.addEventListener("input",e=>{if(e.composedPath()[0].id==="write")eventsSeen++});
</script>"""


def open_fixture(env, url, body):
    page = env.context.new_page()
    page.set_default_timeout(3500)
    def reply(route):
        if route.request.url == url:
            route.fulfill(content_type='text/html; charset=utf-8', body='<!doctype html><meta charset=utf-8>'+body+SCRIPT)
        else:
            route.abort()
    page.route('**/*', reply)
    page.goto(url)
    page.wait_for_timeout(215)
    return page


def focus(field):
    field.focus()
    field.evaluate("""el=>{
        if(el.value!==undefined){el.setSelectionRange(el.value.length,el.value.length);return}
        const leaf=el.querySelector('[data-text],[data-lexical-text]') || el.querySelector('p') || el;
        const walker=document.createTreeWalker(leaf,NodeFilter.SHOW_TEXT);
        const text=walker.nextNode();
        getSelection().collapse(text,Math.min(4,text.length));
    }""")


def wait_for(page, fn, ms=1600):
    for _ in range(ms//40):
        if fn():
            return True
        page.wait_for_timeout(40)
    return fn()


def run(env):
    env.settings(inputLang='en', translateTitle=False, smartContext={'enabled':False}, rules=[])
    cases = [
        ('x.com','compose/post',DRAFT),
        ('twitter.com','thread/reply',PLAIN),
        ('x.com','home','<input id=write value="{text}">'),
        ('www.reddit.com','submit','<shreddit-composer><template shadowrootmode=open>'+RICH.replace('{attrs}','data-lexical-editor=true')+'</template></shreddit-composer>'),
        ('www.reddit.com','comments/item',RICH.replace('{attrs}','class=ProseMirror translate=no')),
        ('www.instagram.com','comment',PLAIN),
        ('www.instagram.com','direct',RICH.replace('{attrs}','class=notranslate')),
        ('chat.invalid','post','<div contenteditable="plaintext-only" role=textbox id=write>{text}</div>'),
        ('forum.invalid','reply',DRAFT),
        ('forum.invalid','global','<body translate=no>'+PLAIN),
    ]
    for n,(host,path,markup) in enumerate(cases):
        text='公园里的新步道今天开放'+str(n)
        translated='The new park trail is open today '+str(n)
        e.mock_replies[text]=translated
        page=open_fixture(env,'https://'+host+'/'+path,markup.format(text=text))
        try:
            box=page.locator('#write')
            focus(box)
            mark=len(e.requests_log)
            page.keyboard.press('Alt+Backquote')
            value=lambda:box.evaluate('el => el.value ?? el.innerText')
            ready=wait_for(page,lambda:translated in value())
            sent=[s for q in e.translate_requests(mark) for s in q['texts']]
            e.check(path+' sends only the active paragraph', sent==[text], 'calls='+str(len(sent)))
            e.check(path+' inserts the response',ready and page.evaluate('eventsSeen')>0)
            if 'OtherParagraph' in markup:
                e.check(path+' leaves following paragraph alone',box.locator('p').last.inner_text()=='OtherParagraph')
            if ready:
                page.keyboard.insert_text('!')
                e.check(path+' continues at the end of the new text',translated+'!' in value())
        finally:
            page.close()


def check_boundaries(env):
    # Explicit input has its own scope. A page translator must never read drafts.
    rule = {'id':'r','enabled':True,'name':'forum','matches':['x.com'],'action':'inherit','overrides':{},
            'include':'.chosen','exclude':'.private','css':''}
    env.settings(inputLang='en', smartContext={'enabled':False}, translateTitle=False, rules=[rule])
    protected = [
        '<section><textarea>OutsideRule</textarea></section>',
        '<section class="chosen private"><textarea>ExcludedText</textarea></section>',
        '<section class=chosen translate=no><textarea>OuterNoTranslate</textarea></section>',
        '<section class="chosen notranslate"><input value=ProtectedContainer></section>',
        '<section class=chosen><input type=password value=NeverPassword></section>',
        '<section class=chosen><input autocomplete=one-time-code value=NeverOtp></section>',
        '<section class=chosen><input autocomplete="billing cc-number" value=NeverCredit></section>',
        '<section class=chosen><input style="-webkit-text-security:disc" value=MaskedField></section>',
        '<section class=chosen><textarea readonly>ReadOnly</textarea></section>',
        '<section class=chosen><textarea aria-readonly=true>MarkedReadOnly</textarea></section>',
        '<section class=chosen><div contenteditable=true aria-disabled=true>MarkedDisabled</div></section>',
        '<section class=chosen><div contenteditable=true class=notranslate>Visible<span hidden>Hidden</span>More</div></section>',
        '<section class=chosen><div contenteditable=true translate=no>Before<span translate=no>Nested</span>After</div></section>',
        '<section class=chosen><div contenteditable=true class=notranslate>A<span class=private>Blocked</span>more</div></section>',
    ]
    markup=''.join(protected)+'<section class=chosen><textarea id=positive>明确允许的文字</textarea></section>'
    page=open_fixture(env,'https://x.com/messages/protected',markup)
    mark=len(e.requests_log)
    for item in page.locator('input,textarea:not(#positive),[contenteditable=true]').all():
        focus(item)
        page.keyboard.press('Alt+Backquote')
    page.wait_for_timeout(420)
    e.check('field protections and user include/exclude selectors stay in force',not e.requests_log[mark:])
    box=page.locator('#positive')
    focus(box)
    box.dispatch_event('keydown',{'code':'Backquote','key':'\x60','altKey':True,'bubbles':True})
    page.wait_for_timeout(190)
    e.check('synthetic shortcut cannot read a draft',not e.requests_log[mark:])
    page.keyboard.press('Alt+Backquote')
    e.check('positive control inside the user-selected scope',wait_for(page,lambda:box.input_value().startswith('译:')))
    page.close()
    env.settings(inputLang='en',smartContext={'enabled':False},translateTitle=False,rules=[])
    page=open_fixture(env,'https://x.com/compose/reply','<div data-testid=tweetText>Read this post today</div>'+DRAFT.format(text='UnsentPrivateDraft'))
    mark=len(e.requests_log)
    env.set_active(page,True)
    wait_for(page, lambda: bool(e.translate_requests(mark)))
    page.wait_for_timeout(180)
    sent=[s for q in e.translate_requests(mark) for s in q['texts']]
    e.check('page mode sends the public post only',sent==['Read this post today'])
    env.set_active(page,False)
    page.close()
    env.settings(inputLang='', rules=[])
    page=open_fixture(env,'https://x.com/compose/disabled',DRAFT.format(text='DisabledDraft'))
    focus(page.locator('#write'))
    mark=len(e.requests_log)
    page.keyboard.press('Alt+Backquote')
    page.wait_for_timeout(250)
    e.check('the shortcut stays off when disabled',not e.requests_log[mark:])
    page.close()


def late_changes(env):
    env.settings(inputLang='en',smartContext={'enabled':False},translateTitle=False,rules=[])
    for step in ('edit','blur','protect','mask','detach','field-opt-out','document-opt-out'):
        text='这个草稿仍在修改'+step
        markup=DRAFT.replace('notranslate ','') if step=='field-opt-out' else DRAFT
        page=open_fixture(env,'https://x.com/edit/'+step,
                          '<section id=holder>'+markup.format(text=text)+'</section><textarea id=elsewhere>untouched</textarea>')
        field=page.locator('#write')
        focus(field)
        mark=len(e.requests_log)
        e.delays['translate']=0.42
        try:
            page.keyboard.press('Alt+Backquote')
            reached=wait_for(page,lambda: bool(e.translate_requests(mark)))
            if step=='edit':
                page.keyboard.insert_text('!')
            elif step=='blur':
                page.locator('#elsewhere').focus()
            elif step=='protect':
                page.locator('#holder').evaluate("s=>s.setAttribute('translate','no')")
            elif step=='mask':
                field.evaluate("s=>s.style.setProperty('-webkit-text-security','disc')")
            elif step=='detach':
                field.evaluate("s=>s.replaceWith(s.cloneNode(true))")
            elif step=='field-opt-out':
                field.evaluate("s=>s.setAttribute('translate','no')")
            elif step=='document-opt-out':
                page.evaluate("document.body.classList.add('notranslate')")
            wanted=field.text_content()
            page.wait_for_timeout(590)
            e.check('ignore a late answer after '+step,
                    reached and field.text_content()==wanted and page.locator('#elsewhere').input_value()=='untouched')
        finally:
            e.delays['translate']=0
            page.close()


def controlled_editor(env):
    # A controlled editor can undo native DOM mutations unless it receives
    # the replacement range first. It can also cancel or replace the edit.
    env.settings(inputLang='en',smartContext={'enabled':False},translateTitle=False,rules=[])
    for action in ('accept','cancel','edit','blur','protect','opt-out'):
        text='窗前的风铃响了'+action
        translated='The wind chime rang '+action
        e.mock_replies[text]=translated
        editor=RICH.format(attrs='data-lexical-editor=true class=notranslate',text=text)
        markup='<x-editor><template shadowrootmode=open>'+editor+'</template></x-editor><textarea id=other>other</textarea>'
        page=open_fixture(env,'https://www.reddit.com/compose/'+action,markup)
        box=page.locator('#write')
        box.evaluate("""(el,action)=>{
            const text=el.querySelector('span').firstChild;
            window.attempts=0; window.correct=false; window.nativeWrites=0;
            el.addEventListener('input',()=>nativeWrites++);
            el.addEventListener('beforeinput',e=>{
                attempts++;
                const [r]=e.getTargetRanges();
                window.correct=e.inputType==='insertText' && e.cancelable && r?.startContainer===text
                    && r.endContainer===text && r.startOffset===0 && r.endOffset===text.length;
                if(action==='accept' || action==='cancel') e.preventDefault();
                if(action==='accept')text.data=e.data;
                if(action==='edit')text.data='Replacement by site';
                if(action==='blur')document.querySelector('#other').focus();
                if(action==='protect')el.setAttribute('inert','');
                if(action==='opt-out')el.setAttribute('translate','no');
            });
        }""",action)
        focus(box)
        page.keyboard.press('Alt+Backquote')
        seen=wait_for(page,lambda:page.evaluate('window.attempts>0'),950)
        page.wait_for_timeout(100)
        wanted={'accept':translated,'edit':'Replacement by site'}.get(action,text)
        e.check('controlled '+action+' receives the exact range once',
                seen and page.evaluate('attempts===1 && correct && nativeWrites===0'))
        e.check('controlled '+action+' no overwrite or duplicate',
                box.locator('p').all_text_contents()==[wanted,'OtherParagraph'] and page.locator('#other').input_value()=='other')
        page.close()


def mixed_objects(env):
    env.settings(inputLang='en',smartContext={'enabled':False},translateTitle=False,rules=[])
    for n,(token,can_edit) in enumerate((('<a href="#guest">@Guest</a>', True),
                                        ('<img alt="attachment" width=16 height=16>', True),
                                        ('<span aria-readonly=true>TagTitle</span>', False),
                                        ('<span contenteditable=false>@Contact</span>', True),
                                        ('<span data-lexical-decorator=true>Widget</span>', False),
                                        ('<span role=button>Action</span>', False))):
        source='今天有新消息'+str(n)
        reply='News today '+str(n)
        e.mock_replies[source]=reply
        markup=('<div class=notranslate contenteditable=true id=write><p>Before'+token+
                '<span data-text=true>'+source+'</span>'+token+'After</p></div>')
        page=open_fixture(env,'https://x.com/compose/objects',markup)
        box=page.locator('#write')
        focus(box)
        assert box.evaluate("el=>el.querySelector('[data-text]').contains(getSelection().anchorNode)")
        old=box.inner_html()
        page.evaluate("""() => {window.objects=[...document.querySelectorAll('#write p>*:not([data-text])')];
            window.savedObjects=objects.map(n=>n.outerHTML)}""")
        mark=len(e.requests_log)
        page.keyboard.press('Alt+Backquote')
        if can_edit:
            ready=wait_for(page,lambda:reply in box.inner_text(),1100)
        else:
            page.wait_for_timeout(400)
            ready=old==box.inner_html()
        sent=[s for q in e.translate_requests(mark) for s in q['texts']]
        e.check('embedded object '+str(n)+' limits the request',sent==([source] if can_edit else []))
        e.check('embedded object '+str(n)+' and neighbouring text survive',ready and page.evaluate(
            """objects.length===2 && objects.every((n,i)=>n.isConnected && n.outerHTML===savedObjects[i])
                && write.textContent.startsWith('Before') && write.textContent.endsWith('After')"""))
        page.close()

    source='一段等待回复的文字'
    page=open_fixture(env,'https://x.com/compose/attached',
                      '<div class=notranslate id=write contenteditable=true><p><span data-text>'+source+'</span></p></div>')
    box=page.locator('#write')
    focus(box)
    mark=len(e.requests_log)
    e.delays['translate']=0.45
    try:
        page.keyboard.press('Alt+Backquote')
        reached=wait_for(page,lambda:bool(e.translate_requests(mark)))
        box.evaluate("""n=>{
          const tail=n.querySelector('[data-text]').firstChild.splitText(3);
          tail.before(document.createElement('img'));
        }""")
        page.wait_for_timeout(640)
        e.check('late attachment revokes a pending replacement even with identical text',
                reached and box.text_content()==source and box.locator('img').count()==1)
    finally:
        e.delays['translate']=0
        page.close()


def draft_transactions(env):
    env.settings(inputLang='en',smartContext={'enabled':False},translateTitle=False,rules=[])
    for n,action in enumerate(('accept','reject','focus','change','move','plain','protected')):
        source='这里今天有新消息'+str(n)
        reply='This is the latest news '+str(n)
        e.mock_replies[source]=reply
        markup=DRAFT.replace('>\n <','><').format(text=source)
        page=open_fixture(env,'https://x.com/compose/transaction',markup+'<input id=other value=Other>')
        try:
            box=page.locator('#write')
            box.evaluate("""(el,action)=>{
              window.events=[]; window.selectionText=''
              document.addEventListener('selectionchange',()=>{
                if(getSelection().isCollapsed)return
                selectionText=getSelection().toString()
                if(action==='protected')el.closest('.DraftEditor-root').setAttribute('translate','no')
              })
              el.addEventListener('textInput',e=>{
                events.push([e.data,selectionText,getSelection().toString(),e.cancelable])
                if(action==='accept'||action==='reject')e.preventDefault()
                const t=el.querySelector('[data-text]').firstChild
                if(action==='accept')t.data=e.data
                if(action==='focus')other.focus()
                if(action==='change')t.data='Edited by page'
                if(action==='move')getSelection().collapse(t,2)
              })
            }""",action)
            focus(box)
            page.keyboard.press('Alt+Backquote')
            wait_for(page,lambda:page.evaluate('events.length || selectionText.length || eventsSeen'),1050)
            page.wait_for_timeout(135)
            expected={'accept':reply,'plain':reply,'change':'Edited by page'}.get(action,source)
            expected_events=[] if action=='protected' else [[reply,source,source,True]]
            e.check('Draft '+action+' sees only the synchronized paragraph',
                    page.evaluate('events')==expected_events and page.evaluate('eventsSeen')==(1 if action=='plain' else 0))
            e.check('Draft '+action+' preserves page control, focus and neighbours',
                    box.inner_text().strip()==expected and page.locator('#other').input_value()=='Other')
            if action in ('protected','reject','move'):
                e.check('Draft '+action+' leaves a caret instead of a selected paragraph',
                        page.evaluate("getSelection().isCollapsed && getSelection().focusOffset")==
                        (2 if action=='move' else 4))
        finally:
            page.close()


def guarded_replacements(env):
    env.settings(inputLang='en',selectionMode='off',smartContext={'enabled':False},rules=[])
    for kind,attrs in [('slate','data-slate-editor=true data-slate-node=value'),
                       ('tiny','class="mce-content-body mce-edit-focus"')]:
        for act in ('veto','protect','move'):
            word='拒绝写回待译段落'+kind+act
            page=open_fixture(env,'https://forum.example/editor',
                              RICH.format(text=word,attrs=attrs)+'<textarea id=other>untouched</textarea>')
            try:
                box=page.locator('#write')
                focus(box)
                page.evaluate("""act=>{
                    window.edits=0
                    write.addEventListener('beforeinput',event=>{
                        edits++
                        if(act==='veto')event.preventDefault()
                        if(act==='protect')write.inert=true
                        if(act==='move')other.focus()
                    })
                }""",act)
                page.keyboard.press('Alt+Backquote')
                invoked=wait_for(page,lambda:page.evaluate('edits===1'))
                page.wait_for_timeout(135)
                e.check(kind+' '+act+' leaves protected content and other fields untouched',
                        invoked and page.evaluate('edits===1 && !eventsSeen && other.value==="untouched"') and
                        box.locator('p').all_text_contents()==[word,'OtherParagraph'])
                if act=='veto':
                    e.check(kind+' rejected replacement does not select the entire draft',
                            page.evaluate('getSelection().isCollapsed'))
            finally:
                page.close()

    for act in ('blur','typing','compose','escape'):
        word='编辑器等待期间的草稿'+act
        markup='<div class=ql-container>'+RICH.format(text=word,attrs='class=ql-editor')+'</div><textarea id=other></textarea>'
        page=open_fixture(env,'https://forum.example/compose',markup)
        try:
            box=page.locator('#write')
            focus(box)
            page.keyboard.press('q')
            before=box.locator('p').all_text_contents()
            mark=len(e.requests_log)
            page.keyboard.press('Alt+Backquote')
            started=wait_for(page,lambda:bool(e.translate_requests(mark)),600)
            if act=='blur':
                page.locator('#other').focus()
                focus(box)
            elif act=='typing':
                page.keyboard.press('y')
                before=box.locator('p').all_text_contents()
            elif act=='compose':
                box.evaluate("el=>el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))")
            else:
                page.keyboard.press('Escape')
            page.wait_for_timeout(1100)
            e.check('history wait cancels on '+act,
                    started and box.locator('p').all_text_contents()==before and not page.locator('#other').input_value())
        finally:
            page.close()


def selection_objects(env):
    env.settings(inputLang='en',selectionMode='off',smartContext={'enabled':False},rules=[])
    source,reply='hello world','世界你好'
    e.mock_replies[source]=reply
    try:
        for label,attrs,initial,late in [
                ('plain image','','','<img alt=attachment>'),
                ('editor image','class=notranslate','','<img alt=attachment>'),
                ('existing object','class=notranslate','<img alt=attachment>',''),
                ('button','','','<button type=button aria-label=Remove></button>'),
                ('mention','','','<span contenteditable=false aria-label=Mention></span>'),
                ('boundary replaced','','','rebuild'),
                ('entire link','','',''),
                ('formatted with adjacent image','','',''),
                ('inside link','','','')]:
            content='<b id=first>hello</b>'+initial+'<span id=last> world</span>'
            if label=='inside link':
                content='<a href="/keep">A '+content+'!</a>'
            elif label=='entire link':
                content='<a href="/keep">'+content+'</a>'
            prefix,suffix=('A ','!') if label=='inside link' else ('','')
            page=open_fixture(env,'https://forum.example/draft',
                f'<form><div id=write contenteditable=true role=textbox {attrs}>'
                f'<p>Before</p><p id=line><img id=outside>{content}</p><p>After</p></div></form>')
            try:
                page.evaluate("""()=>{
                    write.focus()
                    getSelection().setBaseAndExtent(first.firstChild,0,last.firstChild,6)
                }""")
                env.command('translate-selection',page)
                card=page.locator('pt-overlay .card')
                ready=wait_for(page,lambda:card.locator('.output').all_text_contents()==[reply],2400)
                edit=card.locator('.replace')
                if late=='rebuild':
                    page.evaluate("last.replaceWith(last.cloneNode(true))")
                elif late:
                    page.evaluate("html=>last.insertAdjacentHTML('beforebegin',html)",late)
                before=page.locator('#write').inner_html()
                if edit.count() and edit.is_enabled():
                    edit.click()
                page.wait_for_timeout(180)
                if initial or late or label=='entire link':
                    e.check(label+' does not consume a non-text object or a moved boundary',
                            ready and page.locator('#write').inner_html()==before and not page.evaluate('eventsSeen'))
                    if late!='rebuild':
                        e.check(label+' keeps translation for copying only',
                                card.locator('.output').all_text_contents()==[reply] and not edit.count())
                else:
                    e.check(label+' supports replacement without consuming adjacent objects',
                            ready and page.locator('#write p').all_text_contents()==['Before',prefix+reply+suffix,'After']
                            and page.locator('#outside').count()==1 and
                            (label!='inside link' or page.locator('a[href="/keep"]').all_text_contents()==[prefix+reply+suffix]))
                    page.keyboard.press('Control+z')
                    e.check(label+' can undo',wait_for(page,lambda:page.locator('#line').text_content()==prefix+source+suffix)
                            and page.locator('#outside').count()==1)
            finally:
                page.close()
    finally:
        e.mock_replies.pop(source,None)


def group_social_input(env):
    run(env)
    check_boundaries(env)
    late_changes(env)
    controlled_editor(env)
    guarded_replacements(env)
    draft_transactions(env)
    mixed_objects(env)
    selection_objects(env)


if __name__ == '__main__':
    with local_browser(Path(e.EXT)) as env:
        group_social_input(env)
    print(f'{sum(e.results)}/{len(e.results)} 通过')
    sys.exit(0 if all(e.results) else 1)
