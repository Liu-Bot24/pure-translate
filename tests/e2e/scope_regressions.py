"""User action, site rules and component boundaries on local fixtures."""
import run_e2e as e
from cross_site import config, local, sent
from social_input import wait_for
from visibility import point


def hash_rules(env):
    rule=dict(id='hash',name='hash',matches=['127.0.0.1/inbox#private'],enabled=True,
              include='',exclude='.restricted',css='',action='inherit',overrides={},noCache=True)
    config(env,rules=[rule])
    e.PAGES['/inbox']='<!doctype html><html lang=en><main><p>Public section today.</p><section id=box class=restricted></section></main></html>'
    for direct in (False,True):
        env.message({'type':'clearCache'})
        p=env.open('/inbox#private' if direct else '/inbox')
        try:
            mark=len(e.requests_log)
            env.set_active(p,True)
            assert wait_for(p,lambda:bool(sent(mark)))
            if not direct:
                p.evaluate("location.hash='private'")
                p.wait_for_timeout(195)
            p.evaluate("box.innerHTML='<p>Private section of the calendar.</p>'")
            p.wait_for_timeout(1020)
            e.check('hash rule applies on '+('initial load' if direct else 'same-document navigation'),
                    'Private section of the calendar.' not in sent(mark) and not p.locator('#box pttranslation').count())
            p.evaluate("location.hash='public'")
            e.check('leaving a restricted route restores the eligible paragraph',
                    wait_for(p,lambda:p.locator('#box pttranslation').count()==1,3600))
            p.evaluate("location.hash='private'")
            e.check('reentering the restricted route restores original text',
                    wait_for(p,lambda:not p.locator('#box pttranslation').count() and
                             p.locator('#box').inner_text()=='Private section of the calendar.',2500))
        finally:
            p.close()


def manual_drafts(env):
    for host,field in [('x.com','<textarea id=copy>Butterflies in a reply</textarea>'),
        ('www.instagram.com','<div contenteditable=true class=notranslate id=copy>Butterflies in a draft</div>'),
        ('www.reddit.com','<div contenteditable=true translate=no id=copy>Butterflies at the lake</div>')]:
        config(env,selectionMode='auto')
        p=local(env,host,field)
        try:
            mark=len(e.requests_log)
            p.locator('#copy').dblclick(position={'x':23,'y':11},delay=35)
            p.wait_for_timeout(635)
            bar=point(p,'.bar .translate')
            e.check(host+' auto never sends a draft but leaves a clickable action',bool(bar) and not sent(mark))
            if bar:
                p.mouse.click(*bar)
                e.check(host+' explicit click sends just the selected draft word',wait_for(p,lambda:sent(mark)==['Butterflies']))
        finally:
            p.close()


def embedded_action(env):
    body='<iframe style="width:500px;height:160px" srcdoc="<p id=words>Flowers near the lake</p><textarea id=write>今天是好天气</textarea>"></iframe>'
    for label,outer,rule,allow in [('ordinary','',None,True),('no','translate=no',None,False),
            ('explicit','',dict(include='.chosen',exclude=''),False),
            ('excluded','class=blocked',dict(include='',exclude='.blocked'),False)]:
        rules=[] if not rule else [dict(id='rule',name='scope',matches=['x.com'],enabled=True,
                    action='inherit',overrides={},css='',**rule)]
        config(env,inputLang='en',rules=rules)
        p=local(env,'x.com','<main><section '+outer+'>'+body+'</section></main>')
        try:
            frame=p.frame_locator('iframe')
            mark=len(e.requests_log)
            frame.locator('#words').dblclick(position={'x':20,'y':8},delay=35)
            p.wait_for_timeout(490)
            button=frame.locator('pt-overlay .bar .translate')
            if button.is_visible():
                button.click()
            p.wait_for_timeout(450)
            p.keyboard.press('Escape')
            frame.locator('#write').focus()
            p.keyboard.press('Alt+Backquote')
            p.wait_for_timeout(600)
            e.check('iframe explicit scope '+label,sent(mark)==(['Flowers','今天是好天气'] if allow else []))
        finally:
            p.close()
    config(env,selectionMode='auto')
    p=local(env,'x.com',body)
    try:
        mark=len(e.requests_log)
        p.frame_locator('iframe').locator('#words').dblclick(position={'x':20,'y':8},delay=35)
        p.wait_for_timeout(880)
        e.check('automatic frame selection cannot borrow a manual scope',not sent(mark))
    finally:
        p.close()


def child_route(env):
    rule=dict(id='hash',name='hash',matches=['127.0.0.1/fhash#private'],enabled=True,include='',
              exclude='.restricted',css='',action='inherit',overrides={})
    config(env,displayMode='bilingual',rules=[rule])
    e.PAGES['/fhash']='''<!doctype html><html lang=en><main><p>Outer public text surface.</p>
        <iframe src="/finside" width=640 height=250></iframe></main></html>'''
    e.PAGES['/finside']='''<!doctype html><html lang=en><main><p>Frame visible text.</p>
        <p class=restricted>Frame restricted text.</p></main></html>'''
    page=env.open('/fhash')
    try:
        page.wait_for_timeout(400)
        env.set_active(page,True)
        child=page.frames[1]
        translations=child.locator('pttranslation')
        assert wait_for(page,lambda:translations.count()==2 and all(translations.all_text_contents()))
        page.evaluate("location.hash='private'")
        e.check('a parent anchor change retracts previously translated restricted frame text',
                wait_for(page,lambda:translations.count()==1 and not child.locator('.restricted pttranslation').count()))
        mark=len(e.requests_log)
        child.evaluate("""()=>{
            const el=document.createElement('p');el.className='restricted'
            el.textContent='New private phrase.';document.querySelector('main').appendChild(el)
        }""")
        page.wait_for_timeout(700)
        e.check('no extra frame request while restricted',
                translations.count()==1 and not any('private phrase' in t for t in sent(mark)))
        page.evaluate("location.hash='public'")
        e.check('a new allowed route restores the frame without another edit',
                wait_for(page,lambda:translations.count()==3 and all(translations.all_text_contents())))
    finally:
        page.close()


def auto_stop_frames(env):
    def rule(action,url):
        return dict(id=action,name=action,action=action,matches=['127.0.0.1'+url],enabled=True,
                    include='',exclude='',css='',overrides={})
    for i,hold in enumerate(('badge','badge','stop')):
        home=f'/automatic-{i}'
        child=f'/automatic-child-{i}'
        destination=home+'#stop' if i==0 else f'/stop-{i}'
        config(env,rules=[rule('never',destination),rule('always',home)])
        e.PAGES[home]=f'<!doctype html><html lang=en><main><p>A public announcement.</p><iframe width=600 height=245 src="{child}"></iframe></main></html>'
        e.PAGES[child]=f'<!doctype html><main><p>Ordinary child paragraph {i}.</p></main>'
        page=env.open(home)
        try:
            inner=next(f for f in page.frames if f.url.endswith(child))
            assert wait_for(page,lambda:'译:' in inner.locator('p').first.inner_text(),4800)
            tab=env.tab(page)['id']
            # Delay only the targeted tab. An in-flight frame must not use
            # either a pending badge update or a delayed stop as permission.
            env.worker.evaluate("""([id,hold])=>{
                const a=chrome.action,t=chrome.tabs, badge=a.setBadgeText, send=t.sendMessage
                const wait=()=>new Promise(r=>setTimeout(r,600))
                self.held=0
                a.setBadgeText=async opt=>{
                  if(hold==='badge' && opt.tabId===id && !opt.text){held++;await wait()}
                  return badge.call(a,opt)
                }
                t.sendMessage=async (tab,msg,...args)=>{
                  if(hold==='stop' && tab===id && msg.type==='setState' && !msg.active){held++;await wait()}
                  return send.call(t,tab,msg,...args)
                }
                self.undoHold=()=>{a.setBadgeText=badge;t.sendMessage=send;delete self.undoHold;delete self.held}
            }""",[tab,hold])
            mark=len(e.requests_log)
            marker=f'New restricted child paragraph {i}.'
            page.evaluate("""([url,marker])=>{
                history.pushState({},'',url)
                const doc=document.querySelector('iframe').contentDocument
                doc.querySelector('main').appendChild(doc.createElement('p')).textContent=marker
            }""",[destination,marker])
            page.wait_for_timeout(1140)
            e.check(f'auto stops at {destination} before a slow {hold} can leak a frame request',
                    env.worker.evaluate('self.held>0') and not env.state(page)['active'] and
                    not inner.locator('pttranslation').count() and marker not in sent(mark))
            env.set_active(page,True)
            e.check('a deliberate manual start still works on '+destination,
                    wait_for(page,lambda:marker in sent(mark) and '译:' in inner.locator('p').last.inner_text(),3200))
        finally:
            env.worker.evaluate('self.undoHold?.()')
            page.close()


def point_outside_post(env):
    cases=[('post','data-testid=tweetText',{},True), ('deliberate','',{},True),
           ('excluded','class=blocked',{'exclude':'.blocked'},False),
           ('user limit','',{'include':'.chosen'},False), ('protected','translate=no',{},False),
           ('blank space','',{},False), ('shadow','',{},True)]
    for name,outer,rule,allowed in cases:
        rules=[] if not rule else [dict(id='test',name='scope',matches=['x.com'],enabled=True,
            include=rule.get('include',''),exclude=rule.get('exclude',''),css='',action='inherit',overrides={})]
        env.settings(selectionMode='off',displayMode='bilingual',paragraphKey='Shift',paragraphHoldMs=350,
                     range='all',rules=rules,translateTitle=False,
                     smartContext={'enabled':True,'maxChars':4000,'neighbours':2})
        env.message({'type':'clearCache'})
        text='The event takes place on Friday '+name+'.'
        body='<div '+outer+'><p id=copy>'+text+'</p></div>'
        if name=='shadow':
            body='<x-wrap><template shadowrootmode=open>'+body+'</template></x-wrap>'
        p=local(env,'x.com','<title>PrivateHeader</title><main><p id=other>NearbyPrivateWords never leave.</p>'+body+'</main>')
        try:
            b=p.locator('#copy').bounding_box()
            mark=len(e.requests_log)
            p.mouse.move(b['x']+(b['width']-22 if name=='blank space' else 16),b['y']+10)
            p.keyboard.down('Shift')
            p.wait_for_timeout(930)
            if name=='deliberate':
                separate=p.locator('#other').bounding_box()
                p.mouse.move(separate['x']+12,separate['y']+11)
                p.wait_for_timeout(360)
            p.keyboard.up('Shift')
            p.wait_for_timeout(240)
            e.check('intentional point '+name+' respects user boundaries',
                    sent(mark)==([text] if allowed else []) and
                    p.locator('#copy pttranslation').count()==int(allowed))
            if name in ('deliberate','shadow'):
                p.locator('#copy').evaluate("el=>el.append(document.createElement('i'))")
                p.wait_for_timeout(560)
                e.check(name+' unrelated sibling changes preserve an exact hover target',
                        p.locator('#copy pttranslation').count()==1)
                p.locator('#copy').evaluate("el=>el.textContent='New text after the site reused the same node.'")
                p.wait_for_timeout(630)
                e.check('outside hover carries no neighbours and is not reused by a sweep or rescan',
                        sent(mark)==[text] and len(e.requests_log[mark:])==1 and
                        all('Private' not in q['system'] for q in e.translate_requests(mark)))
        finally:
            p.close()


def point_reuse(env):
    source,new='Two public tickets remain.','All tickets have been sold.'
    old,answer='剩余两张票。','票已售罄。'
    e.mock_replies.update({source:old,new:answer})
    try:
        for mode,change in [('bilingual','edit'),('translationOnly','edit'),
                            ('bilingual','replace'),('bilingual','append')]:
            config(env,displayMode=mode,selectionMode='off',paragraphKey='Shift',paragraphHoldMs=350,rules=[])
            p=local(env,'x.com',f'<main><p data-testid=tweetText>Public feed paragraph.</p>'
                    f'<p id=label>{source}</p><p>Private adjacent phrase.</p></main>')
            try:
                env.set_active(p,True)
                assert wait_for(p,lambda:'译:' in p.locator('[data-testid]').first.inner_text(),3200)
                mark=len(e.requests_log)
                label=p.locator('#label')
                def hover():
                    bb=label.bounding_box()
                    p.mouse.move(bb['x']+14,bb['y']+12)
                    p.keyboard.down('Shift')
                    p.wait_for_timeout(570)
                    p.keyboard.up('Shift')
                hover()
                assert wait_for(p,lambda:old in label.inner_text(),2400)
                label.evaluate("el=>el.append(document.createElement('i'))")
                p.wait_for_timeout(320)
                e.check(mode+' keeps a valid point across an empty sibling',old in label.inner_text())
                label.evaluate("""(el,[change,text])=>{
                  if(change==='edit')el.firstChild.data=text
                  if(change==='replace')el.firstChild.replaceWith(el.firstChild.cloneNode(true))
                  if(change==='append')el.firstChild.after(' '+text)
                }""",[change,new])
                expected=new if change=='edit' else source if change=='replace' else source+' '+new
                p.wait_for_timeout(670)
                e.check(mode+' retires stale point on '+change+' without authorizing new text',
                        label.inner_text().strip()==expected and sent(mark)==[source] and
                        not p.locator('#label[data-pt-render],#label pttranslation').count())
                if change=='edit':
                    hover()
                    e.check(mode+' can explicitly translate the new state',
                            wait_for(p,lambda:answer in label.inner_text(),2000) and sent(mark)==[source,new])
                    env.set_active(p,False)
                    e.check(mode+' restores only the latest source',wait_for(p,lambda:label.inner_text()==new))
            finally:
                p.close()
    finally:
        e.mock_replies.pop(source,None)
        e.mock_replies.pop(new,None)


def group_scope(env):
    hash_rules(env)
    child_route(env)
    auto_stop_frames(env)
    manual_drafts(env)
    embedded_action(env)
    point_outside_post(env)
    point_reuse(env)
