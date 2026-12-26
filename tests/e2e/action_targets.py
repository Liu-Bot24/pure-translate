"""Native and delegated actions must still receive the original trusted click, exactly once."""
import run_e2e as e
from menu_labels import box, find, fits, projected
from social_input import open_fixture, wait_for


PAGE = """<!doctype html><html lang=en><meta charset=utf-8>
<style>
 body { font:16px/1.4 Arial }
 .row { display:block; width:330px; height:44px; font:inherit; box-sizing:border-box;
   margin:4px; padding:4px 12px; border:1px solid #888; text-align:left; line-height:32px }
 #outside span { display:inline-block }
 #wide span { display:block }
</style>
<main>
  <div role=dialog>
    <h2 id=title>Choose a route</h2>
    <div id=actions>
      <button id=bus class=row>Take the morning bus</button>
      <button id=boat class=row><span data-method=ferry>Continue by ferry</span></button>
      <button id=wide class=row><span data-method=tram>Choose the forest tram</span></button>
      <div><a id=train class=row href="#wrong">Choose the city train</a></div>
      <div role=button tabindex=0 class=row id=alternate>Other ways to travel</div>
    </div>
    <p id=mixed>Visit <a href="#unhandled" id=river>the riverside</a> this weekend.</p>
  </div>
  <form id=order>
    <input name=note value="Unsent draft" type=text>
    <button class=row id=send name=mode value=go>Confirm this route</button>
    <button class=row type=button disabled id=locked>Reserved seats</button>
  </form>
  <button class=row type=submit form=order id=again name=mode value=edit>Change the date</button>
  <div><a class=row id=more href="#" role=button>View more options</a></div>
  <div><button class=row id=details aria-controls=info>Show weekend tickets</button></div>
  <p id=info>Read the <a href="#guide">guide</a> before setting out.</p>
  <button id=outside><span>Plan a walk</span></button>
</main>
<script>
 window.calls=[];window.edits=0
 const watched=[actions,order,again,more,details];
 window.intact=()=>watched.every(n=>document.getElementById(n.id)===n)
 const mo=new MutationObserver(rs=>edits+=rs.length)
 for(const n of watched)mo.observe(n,{subtree:true,childList:true,attributes:true,characterData:true})
 const hit=(event,id)=>{event.preventDefault();calls.push(event.isTrusted?id:'untrusted')}
 bus.addEventListener('click',ev=>{if(bus.textContent==='Take the morning bus')hit(ev,'bus')})
 actions.addEventListener('click',ev=>{
   if(ev.target.dataset.method==='ferry')hit(ev,'boat')
   if(ev.target.dataset.method==='tram')hit(ev,'wide')
 })
 for(const node of [train,river,more])node.addEventListener('click',ev=>hit(ev,node.id))
 alternate.addEventListener('click',ev=>{if(ev.target===alternate)hit(ev,'alternate')})
 details.addEventListener('click',ev=>{if(details.innerText==='Show weekend tickets')hit(ev,'details')})
 order.addEventListener('submit',ev=>{
   const data=new FormData(order,ev.submitter)
   hit(ev,data.get('mode')+' '+data.get('note'))
 })
 outside.addEventListener('click',ev=>{if(ev.target===outside.firstChild)hit(ev,'outside')})
</script></html>"""

WORDS = {
    'Use a different route': '换条路线', 'Choose a route': '选择路线', 'Take the morning bus': '搭早班车', 'Continue by ferry': '改乘轮渡',
    'Other ways to travel': '其他出行方式', 'Choose the city train': '选择市郊火车', 'Choose the forest tram': '选林间电车',
    'Visit <g1>the riverside</g1> this weekend.': '这个周末去<g1>河边</g1>。',
    'Confirm this route': '确认路线', 'Change the date': '更改日期', 'Reserved seats': '预留座位',
    'Show weekend tickets': '查看周末车票', 'View more options': '更多选项', 'Plan a walk': '计划散步',
    'Read the <g1>guide</g1> before setting out.': '出发前阅读<g1>指南</g1>。',
}
TARGETS = {'bus':'搭早班车', 'boat':'改乘轮渡', 'wide':'选林间电车', 'train':'选择市郊火车', 'alternate':'其他出行方式',
           'send':'确认路线', 'again':'更改日期', 'more':'更多选项', 'details':'查看周末车票'}


def activate(env, page, mode):
    labels = projected(env, page)
    page.evaluate("calls.length=0")
    for key, words in TARGETS.items():
        if key=='boat' and mode=='bilingual':
            # The inner span is only a single line tall. A translation beside it
            # would hit the button, not the span that carries the command.
            page.mouse.move(620,400)
            page.locator('#boat').focus()
            def passive_hint():
                tip = find(projected(env,page), words)
                return tip and tip['kind']=='hint' and tip['pointer']=='none'
            e.check('a narrow delegated label shows a keyboard hint, never a false target',
                    not find(labels, words) and wait_for(page, passive_hint))
            page.locator('#boat span').click()
            continue
        label = find(labels, words)
        visible = (label and label['kind']=='inline' and label['pointer']=='none' and
                   label['host']=='true' and fits(label, box(page, '#'+key+(' span' if key=='wide' else ''))))
        e.check(mode+' shows a passive translation on '+key, bool(visible))
        if visible:
            page.mouse.click(label['x']+label['w']/2, label['y']+label['h']/2)
        else:
            page.locator('#boat span' if key=='boat' else '#'+key).click()
    page.locator('#river').click()
    page.locator('#bus').press('Enter')
    page.locator('#train').press('Enter')
    page.locator('#send').press('Space')
    page.locator('#outside pt-translation' if mode=='bilingual' else '#outside span').first.evaluate(
        """el=>{const r=el.getBoundingClientRect(); window.xy=[r.left+r.width/2,r.top+r.height/2]}""")
    page.mouse.click(*page.evaluate('xy'))
    disabled = box(page, '#locked')
    page.mouse.click(disabled['x']+16, disabled['y']+12)
    calls = page.evaluate('calls')
    e.check(mode+' pointer and keyboard reach native actions exactly once with the right submitter',
            calls==['bus','boat','wide','train','alternate','go Unsent draft','edit Unsent draft',
                    'more','details','river','bus','train','go Unsent draft','outside'], calls)
    e.check(mode+' no altered labels, fake destinations or duplicate focus targets', page.evaluate("""()=>
        intact() && edits===0 && !location.hash && document.querySelectorAll('#actions a').length===1 &&
        mixed.querySelectorAll('a').length===1 && !more.parentElement.querySelector('pt-translation a')"""))
    e.check(mode+' adjacent headings, prose, ordinary links and buttons still translate',
            page.evaluate("""mode=>title.textContent.includes('选择路线') && mixed.textContent.includes('河边') &&
                info.textContent.includes('指南') && outside.textContent.includes('计划散步') &&
                (mode!=='bilingual' || info.querySelector('pt-translation a')?.hash==='#guide')""", mode))


def route_checks(env):
    # The URL is matched locally. Every other request from the tab is aborted.
    body = """<main lang=en>
      <button id=route>Take the morning bus</button>
      <div><a href="#missing" id=rail>Choose the city train</a></div>
      <p id=copy>Choose a route</p></main>
      <script>window.seen=[];for(const b of [route,rail]){
        const name=b.textContent
        b.addEventListener('click',ev=>{ev.preventDefault();if(name===b.textContent&&ev.isTrusted)seen.push(b.id)})
      }</script>"""
    for path, protect in [('github.com/sessions/sudo',True),('accounts.github.com/login/step',True),
                          ('github.com/sessions/sudor',False),('github.com.example.org/sessions/sudo',False)]:
        page = open_fixture(env, 'https://'+path, body)
        try:
            env.set_active(page,True)
            page.wait_for_function("copy.textContent.includes('选择路线') && !document.querySelector('pt-spinner')",timeout=5200)
            if protect:
                page.locator('#route').click()
                page.locator('#rail').press('Enter')
                e.check('standalone confirmation actions retain their original targets on '+path,
                        page.evaluate("seen.join(',')==='route,rail' && !location.hash && document.links.length===1") and
                        wait_for(page,lambda: env.state(page)['separate']==2))
            else:
                e.check('nearby routes still use regular translations on '+path, page.evaluate(
                    "route.textContent.includes('搭早班车') && document.querySelector('pt-translation a')?.hash==='#missing'"))
        finally:
            page.close()


def command_changes(env):
    e.PAGES['/command-changes'] = """<!doctype html><html lang=en><main>
      <div><button id=route>Take the morning bus</button></div>
      <div><a id=option href="/guide">Choose the city train</a></div>
      <p id=summary>Choose a route</p>
      <div role=dialog><p id=normal>Read the <a href="/guide">guide</a> before setting out.</p>
        <article><button id=articleAction>Plan a walk</button></article>
        <div role=complementary><button id=sideAction>Continue by ferry</button>
          <button id=sideCommand aria-controls=summary>Show weekend tickets</button>
          <section role=alertdialog><button id=inside>Use a different route</button></section>
        </div>
      </div>
      <script>window.original=route.firstChild;window.rail=option</script></main>"""
    page = env.open('/command-changes')
    try:
        env.set_active(page,True)
        normal = """() => route.textContent.includes('搭早班车') && original===route.firstChild &&
          option===rail && option.parentElement.querySelector('pt-translation a')?.pathname==='/guide'"""
        page.wait_for_function(normal,timeout=5200)
        e.check('a genuine prose link inside a dialog keeps its destination',
                page.evaluate("normal.querySelector('pt-translation a')?.pathname==='/guide'"))
        e.check('a dialog does not turn separate article or sidebar labels into menu commands',
                wait_for(page,lambda: page.evaluate("""articleAction.textContent.includes('计划散步') &&
                      sideAction.textContent.includes('改乘轮渡')""")))
        e.check('explicit actions and a nested dialog still keep their original controls',
                page.evaluate("""sideCommand.textContent==='Show weekend tickets' &&
                                 inside.textContent==='Use a different route'""") and
                wait_for(page, lambda: env.state(page)['separate']==2))
        mark = len(e.requests_log)
        page.evaluate("""route.setAttribute('aria-controls','summary');option.setAttribute('data-action','toggle');
                     normal.querySelector('a').setAttribute('data-action','open')""")
        e.check('a mounted control can acquire a command without changing its text',
                wait_for(page, lambda: page.evaluate("""route.textContent==='Take the morning bus' &&
                    original===route.firstChild && option===rail && option.parentElement.querySelectorAll('a').length===1""")))
        e.check('an inline action has no second focusable target even if its href never changed',
                wait_for(page,lambda: page.evaluate("normal.querySelectorAll('a').length===1 && normal.textContent.includes('指南')")))
        page.evaluate("""route.removeAttribute('aria-controls');option.removeAttribute('data-action');
                     normal.querySelector('a').removeAttribute('data-action')""")
        page.wait_for_function(normal,timeout=5200)
        e.check('removing the command restores all links without new requests',
                wait_for(page,lambda: page.evaluate("normal.querySelector('pt-translation a')?.pathname==='/guide'"))
                and not e.translate_requests(mark))
    finally:
        page.close()


def group_action_targets(env):
    e.PAGES['/action-targets'] = PAGE
    e.mock_replies.update(WORDS)
    env.settings(displayMode='bilingual',range='all',rules=[],translateTitle=False,smartContext={'enabled':False})
    route_checks(env)
    command_changes(env)
    page = env.open('/action-targets', 1030, 940)
    mark = len(e.requests_log)
    try:
        e.delays['translate'] = .35
        env.set_active(page, True)
        e.check('loading does not insert controls or alter their child order',
                wait_for(page,lambda: bool(e.translate_requests(mark)),3500) and page.evaluate('edits===0'))
        page.wait_for_function("title.textContent.includes('选择路线') && !document.querySelector('pt-spinner')",timeout=8000)
        e.check('form input stays local', all('Unsent draft' not in s for r in e.translate_requests(mark) for s in r['texts']))
        for mode in ('bilingual','translationOnly'):
            if mode=='translationOnly':
                env.patch(displayMode=mode)
                page.wait_for_function("!document.querySelector('#title pt-translation')",timeout=4500)
            wait_for(page, lambda: len(projected(env,page))>=len(TARGETS)-(mode=='bilingual'),1500)
            activate(env, page, mode)
        page.evaluate("""() => {
            const b = document.createElement('button')
            b.id='replacement';b.className='row';b.textContent='Use a different route'
            b.onclick=ev=>{if(b.textContent==='Use a different route')calls.push(ev.isTrusted?'new':'fake')}
            bus.replaceWith(b)
        }""")
        e.check('replacing a control retires its old label',
                wait_for(page,lambda: find(projected(env,page),'换条路线') and not find(projected(env,page),'搭早班车'),3600))
        page.locator('#replacement').click()
        env.set_active(page, False)
        e.check('restoring the page keeps the replacement and releases every caption',
                wait_for(page,lambda: not projected(env,page)) and
                page.evaluate("calls.at(-1)==='new' && !document.getElementById('bus') && replacement.textContent==='Use a different route'"))
    finally:
        e.delays['translate']=0
        page.close()
