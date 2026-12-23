"""Negative browser checks: preserve the page even if a translation is unusable.

Run python -B tests/e2e/normal_content.py .output/chrome-mv3 with a built extension.
All account, amount and document examples are synthetic and served over loopback.
"""
import sys
from pathlib import Path

import run_e2e as e
from local_browser import local_browser


def configure(env, mode='translationOnly', scope='main'):
    env.settings(displayMode=mode, displayStyle='border', range=scope,
                 translateTitle=False, smartContext={'enabled': False}, rules=[])


def sent(mark):
    return [s for req in e.translate_requests(mark) for s in req['texts']]


def reading(env, page):
    return env.options.evaluate("""async id=>(await chrome.scripting.executeScript({
        target:{tabId:id}, func:()=>window.__pureTranslateContext.readingEntries()
        }))[0].result""", env.tab(page)['id'])


def stop(env, page):
    env.set_active(page, False)
    page.wait_for_timeout(460)


def balances(env):
    e.PAGES['/amount-safety'] = """<!doctype html><html lang=en><meta charset=utf-8>
      <main><p id=amount>Balance <!-- -->$123.45</p><p id=sentence>Delete<!-- --> account</p>
      <p id=swap>Price <span>: 19.00</span></p>
      <div id=bill>Cost $12.30 <span>⤢</span></div>
      <button id=dupe>Unread <span>12</span></button><button id=bad>Tasks <span>16</span></button>
      <p id=pieces>New <span>York</span></p><p id=normal>Safe <a href="#guide">help</a> here.</p>
      <div id=gap></div><div id=clean></div>
      <div id=sentinel>Ready for review</div></main>
      <script>gap.append('Short title',' ');clean.append('Merged title',' ')</script></html>"""
    configure(env)
    e.mock_replies.update({
        'Balance $123.45':'余额123.45美元', 'Balance $20':'余额20美元',
        'Delete account':'Remove user profile', 'Price : 19.00':'价格：91.00',
        'Cost $12.30 ⤢':'费用 $1230 ⤢', 'Unread 12':'未读 12 12', 'Tasks 16':'任务 116',
        'New York':'纽约', 'Safe <g1>help</g1> here.':'这里有安全的<g1>帮助</g1>。',
        'Short title':'短标题', 'Merged title':'合并标题', 'Ready for review':'已就绪',
    })
    t=env.open('/amount-safety')
    t.evaluate("""() => {
       window.old=document.querySelector('main').cloneNode(true);
       window.a=normal.querySelector('a'); window.clicks=0;
       a.onclick=ev=>{ev.preventDefault();clicks++}
    }""")
    env.set_active(t, True)
    t.wait_for_function("sentinel.innerText==='已就绪'", timeout=5000)
    t.wait_for_timeout(370)
    e.check('正常正文与行内链接仍能翻译', t.evaluate(
        "a===normal.querySelector('a') && a.textContent==='帮助' && a.hash==='#guide'"))
    t.locator('#normal a').click()
    e.check('点击目标与监听器保留',t.evaluate("clicks===1"))
    e.check('不把不确定的语序按字数分摊到动态文本',t.evaluate(
        "amount.innerText==='Balance $123.45' && sentence.innerText==='Delete account'"))
    e.check('金额、重复计数和相似尾数不覆盖原文',t.evaluate("""()=>
        [swap,bill,dupe,bad].every(el=>el.isEqualNode(old.querySelector('#'+el.id)))"""))
    e.check('两个不同样式或语义片段不猜出一个拆分位置',t.locator('#pieces').inner_text()=='New York')
    e.check('不把失真的数字伪装成单独可读的译文',
            not any(r['translation'] in ('费用 $1230 ⤢','未读 12 12','任务 116','价格：91.00') for r in reading(env,t)))
    immediate=t.evaluate("""()=> {
      amount.lastChild.data='$20'; sentence.lastChild.data=' guest';
      clean.normalize();
      gap.firstChild.data+=' ';gap.lastChild.remove();window.claim=gap.textContent;
      return [amount.textContent,sentence.textContent];
    }""")
    e.check('网页改单一字段的同一轮就没有新旧金额或半句混拼',immediate==['Balance $20','Delete guest'])
    t.wait_for_timeout(850)
    e.check('重扫后无旧金额残留','123' not in t.locator('#amount').inner_text())
    stop(env,t)
    e.check('关闭后网页最新数据优先，主动合并空格不被回写',t.evaluate("""()=>
       amount.innerText==='Balance $20' && sentence.innerText==='Delete guest' &&
       gap.textContent===claim && clean.textContent==='Merged title ' &&
       !document.querySelector('[data-pt-render],pt-translation')"""))
    t.close()


def action_checks(env, mode, area):
    e.PAGES['/actions-safety'] = """<!doctype html><html lang=en><meta charset=utf-8>
    <style>.rail{display:flex;width:166px;margin:10px 0}.rail button{width:76px;height:32px;
        flex:none;white-space:nowrap;overflow:visible;font:15px Arial}
      .strip{display:flex;width:166px;overflow:hidden}.strip>button{white-space:nowrap;flex:none}
      #find:not([placeholder="Search"]){display:none}
      #fixed{width:70px;overflow:hidden;white-space:nowrap}
    </style><body>
    <div role=dialog><nav>
      <div class=rail><button id=sm>Now</button><button id=near>Edit</button></div>
      <div class=strip id=strip><button>Next</button><button id=last>Run</button></div>
      <button id=fixed>Label</button>
      <button id=plain onclick="window.tapped=this.textContent==='Close tab'">Close tab</button>
      <div id=tray><button id=act>Delete post</button></div>
      <a href="#member" id=memberLink>Account</a>
      <form id=order><button type=submit name=mode value=go id=submit>Confirm</button>
        <input type=text name=data value="sample form value"></form>
      <input type=search placeholder="Search" id=find>
      <input type=search placeholder="Previous lookup: test sample">
      <div role=search><input type=text placeholder="Secondary delivery location"></div>
      <input type=search placeholder="Invisible hint" aria-hidden=true>
    </nav></div><main><p id=anchor>Useful paragraph</p></main>
    <script>
      window.result={};window.originalButton=act;
      tray.addEventListener('click',ev=>result.delegated=ev.target.innerText==='Delete post');
      order.addEventListener('submit',ev=>{
        ev.preventDefault();result.sent=Object.fromEntries(new FormData(ev.target,ev.submitter))
      });
      memberLink.addEventListener('click',ev=>{ev.preventDefault();result.destination=ev.currentTarget.hash});
    </script></body></html>"""
    configure(env,mode,area)
    e.mock_replies.update({
        'Now':'这是比旁边的按钮宽很多的特别长的操作名称','Edit':'编辑','Next':'继续到下一个操作并提交你的选择',
        'Run':'执行','Label':'这是很长的内容而且不能被截断','Close tab':'关闭选项卡','Delete post':'删除文章',
        'Account':'账户','Confirm':'确认','Search':'搜索','Useful paragraph':'实用正文',
    })
    t=env.open('/actions-safety',1100,950)
    mark=len(e.requests_log)
    t.evaluate("""()=>{window.original=document.querySelector('nav').cloneNode(true);
      window.effects=0;new MutationObserver(rs=>effects+=rs.length)
      .observe(document.querySelector('nav'),{childList:true,attributes:true,subtree:true,characterData:true});}""")
    env.set_active(t,True)
    t.wait_for_function("anchor.textContent.includes('实用正文')",timeout=5500)
    t.wait_for_timeout(420)
    label=f'{mode}/{area}'
    e.check(label+' 不向翻译请求填入搜索提示或输入值',
            not any(s in sent(mark) for s in ['Search','Previous lookup: test sample','Secondary delivery location','Invisible hint','sample form value']))
    e.check(label+' 搜索框不因属性选择器失效而消失',t.evaluate("findField=>!!findField.offsetWidth && findField.placeholder==='Search'",t.locator('#find').element_handle()))
    e.check(label+' 不挤走相邻按钮、制造遮挡或截断',t.evaluate("""() => {
       let r=new Range();r.selectNodeContents(sm);
       return r.getBoundingClientRect().right<=near.getBoundingClientRect().left+1 &&
          last.getBoundingClientRect().right<=strip.getBoundingClientRect().right+1 &&
          fixed.scrollWidth<=fixed.clientWidth+1;
    }"""))
    for s in ['#plain','#act','#memberLink','#submit']:
        t.locator(s).click(timeout=3000)
    e.check(label+' 使用按钮文案分派事件的网页仍可操作',
            t.evaluate('tapped && result.delegated && originalButton===act'))
    e.check(label+' 链接和表单的真实点击与提交值无变化',
            t.evaluate("result.destination==='#member' && result.sent.mode==='go' && result.sent.data==='sample form value'"))
    e.check(label+' 页面无短暂的等待标记或菜单改写',t.evaluate("!effects && original.isEqualNode(document.querySelector('nav'))"))
    if area=='main':
        e.check(label+' 不扩大默认出站范围','Close tab' not in sent(mark))
    else:
        e.check(label+' 选择整个页面时在阅读区提供可定位的菜单译文',
                any(r['source']=='Close tab' and r['translation']=='关闭选项卡' for r in reading(env,t)))
    stop(env,t)
    e.check(label+' 撤销后与页面原始 DOM 相同',t.evaluate("original.isEqualNode(document.querySelector('nav'))"))
    t.close()

def dynamic(env):
    configure(env, 'bilingual')
    e.PAGES['/state-safety']="""<!doctype html><main>
      <p id=roleTest>Read <span role=button>details</span> now</p>
      <div id=block><button id=op>Clear form</button></div>
      <div id=restricted></div><div id=fade style="opacity:0"><button>Reveal after</button></div>
      <p id=another>Next paragraph</p><div id=formField contenteditable=true>Local draft</div></main>"""
    e.mock_replies.update({'Read':'读','details':'详情','now':'现在','Read details now':'现在阅读详情',
                           'Clear form':'清除表单','Reveal after':'显示后','Next paragraph':'下一段'})
    mark=len(e.requests_log)
    t=env.open('/state-safety')
    t.evaluate('window.n=roleTest.querySelector("span")')
    env.set_active(t,True)
    t.wait_for_timeout(800)
    e.check('隐藏或编辑中的文字不发送',not set(sent(mark)).intersection(['Reveal after','Local draft']))
    t.evaluate("""()=>{n.removeAttribute('role');block.classList.add('notranslate'); fade.style.opacity='1'}""")
    t.wait_for_timeout(1100)
    e.check('按钮恢复行内后只留下一个完整句子译文',t.evaluate("""()=>roleTest.querySelectorAll("pt-translation").length===1 &&
        !n.querySelector("pt-translation") && roleTest.querySelector("pt-translation").textContent==='现在阅读详情'"""))
    e.check('网页首次加入禁译类时回退原文',t.evaluate("op.textContent==='Clear form'"))
    e.check('真正显示后补译',t.evaluate("fade.textContent.includes('显示后')"))
    t.evaluate("""()=>{n.setAttribute('role','button');block.classList.remove('notranslate')}""")
    t.wait_for_timeout(940)
    e.check('恢复按钮后各个译文只出现一次',t.evaluate("""()=> roleTest.querySelectorAll('pt-translation').length===3 &&
        n.querySelectorAll('pt-translation').length===1 && op.textContent.includes('清除表单')"""))
    t.evaluate("""()=>{restricted.setAttribute('translate','no');restricted.append(op);op.firstChild.data='Private replacement'}""")
    t.wait_for_timeout(900)
    e.check('已连接节点移入禁译区后不发送新文字、不残留旧译文',
            'Private replacement' not in sent(mark) and t.locator('#op').text_content()=='Private replacement')
    stop(env,t)
    e.check('角色往返后还原当前原文',t.locator('#roleTest').text_content()=='Read details now')
    t.close()


def directory(env):
    configure(env)
    e.PAGES['/nav-safety']="""<!doctype html><main><style>nav a{display:block}</style>
    <nav><a href="#mix">MIX <span aria-hidden=true>▪</span> audio</a>
    <a href="#agree">I <span aria-hidden=true>♥</span> science</a></nav>
    <nav id=toc><a id=one href="#one">I<!-- --> <span aria-hidden=true></span> <!-- -->Introduction</a>
    <a id=two href="#two">II<!-- --> <span aria-hidden=true></span> <!-- -->Examples</a></nav>
    <p id=banner><span>Conference 2026</span><span>: your highlights</span></p>
    <p id=badlinks>Try <a href="#a">first</a> then <a href="#b">second</a>.</p>
    <div id=ok>Ordinary words</div></main>"""
    e.mock_replies.update({'MIX audio':'混合音频','audio':'音频','science':'科学','I science':'我爱科学',
                           'Introduction':'引言','Examples':'示例','Conference 2026: your highlights':'会议 2026：你的亮点',
                           'Try <g1>first</g1> then <g2>second</g2>.':'先试<g2>次要</g2>再试<g1>主要</g1>。',
                           'Ordinary words':'普通文字'})
    t=env.open('/nav-safety')
    mark=len(e.requests_log)
    t.evaluate("""()=>{window.orig=document.querySelector('main').cloneNode(true);
              window.links=Array.from(document.querySelectorAll('a'))}""")
    env.set_active(t,True)
    t.wait_for_timeout(1100)
    e.check('普通单词和英文代词不能被误作序号',{'MIX audio','I science'}<=set(sent(mark)))
    e.check('真正的连续目录编号和链接保留，章节标题原位显示',
            t.evaluate("one.innerText.endsWith('引言') && two.innerText.endsWith('示例') && one.firstChild.data==='I'"))
    e.check('明确的标题分隔符保留',t.locator('#banner').inner_text()=='会议 2026：你的亮点')
    e.check('链接换序不改变操作对象及文字对应',t.evaluate("""()=>
         links.every((a,i)=>a===document.querySelectorAll('a')[i]) &&
         orig.querySelector('#badlinks').isEqualNode(badlinks)"""))
    stop(env,t)
    e.check('目录和页面结构完整还原',t.evaluate("orig.isEqualNode(document.querySelector('main'))"))
    t.close()


def late_response(env):
    rows=''.join(f'<p>Row {i} brings an ordinary note about sailing to the shelter of the harbour.</p>' for i in range(330))
    e.PAGES['/late-permission']="""<!doctype html><main>
        <p id=slow>Old heading</p><div id=guard><p>Earlier on the page</p></div>
        <section id=privacy><button>Protected after dispatch</button></section>
        <div id=chain><button>Close the old menu</button></div>""" + rows + """
        <section id=ending><p>WaitForScopeBeforeSend</p></section>
        <section id=covered><p>PendingDraftToEditor</p></section>
        <section id=tail><p>Last legitimate paragraph</p></section></main>"""
    e.mock_replies.clear()
    e.mock_replies.update({'Old heading':'旧标题','New heading':'新标题','Earlier on the page':'旧内容',
        'Protected after dispatch':'已隐藏','Close the old menu':'已禁译','Last legitimate paragraph':'末段'})
    env.settings(displayMode='translationOnly', translateTitle=False, smartContext={'enabled':False},
                 preloadPx=18000, rules=[])
    t=env.open('/late-permission',1400,1700)
    mark=len(e.requests_log)
    e.delays['translate']=1
    try:
        env.set_active(t,True)
        for _ in range(60):
            if sent(mark):
                break
            t.wait_for_timeout(50)
        pending={'WaitForScopeBeforeSend','PendingDraftToEditor'}
        e.check('改变范围前已启动翻译，尾段尚未发出', 'Old heading' in sent(mark) and not pending.intersection(sent(mark)))
        t.evaluate("""() => {
            slow.firstChild.data='New heading';
            guard.classList.add('notranslate');
            privacy.setAttribute('aria-hidden','true');
            chain.setAttribute('translate','no');
            ending.setAttribute('translate','no');covered.contentEditable='true';
        }""")
        t.wait_for_timeout(450)
    finally:
        e.delays['translate']=0
    t.wait_for_function("tail.innerText==='末段' && slow.innerText==='新标题'",timeout=8000)
    t.wait_for_timeout(460)
    e.check('等待发送时改为禁译或编辑区，实际请求排除这两段',
            not pending.intersection(sent(mark)) and 'Last legitimate paragraph' in sent(mark))
    e.check('先前请求迟到也不再绘制禁译或隐藏区域', t.evaluate("""()=>
        guard.textContent==='Earlier on the page' && privacy.textContent==='Protected after dispatch' &&
        chain.textContent==='Close the old menu' && ending.textContent==='WaitForScopeBeforeSend'"""))
    stop(env,t)
    e.check('停止时保留网页后来的标题',t.locator('#slow').text_content()=='New heading')
    t.close()


def localized_sentences(env, mode):
    # Valid translations frequently move units, change punctuation or spell
    # out percentages. A guard designed for split fragments must not reject them.
    pairs=[
        ('It costs $12.50','价格为 12.50 美元'),
        ('The total is $9.99.','合计 9.99 美元。'),
        ('The price is €12.','价格是 12 欧元。'),
        ('Your discount is 50%.','折扣为50％。'),
        ('Pay $1,000 now','立即支付 1,000 美元'),
        ('Tickets cost $15 each','每张票 15 美元'),
        ('Saving 30%','节省百分之三十'),
        ('Version 1.2 was released in 2026','2026年发布了1.2版'),
        ('Prices fell 4% in 2025','2025年价格下降了4%'),
        ('Year over year 12% growth','同比增长12%')]
    e.mock_replies.clear()
    e.mock_replies.update(pairs)
    e.PAGES['/local-amounts']='<!doctype html><main>'+''.join('<p>'+a+'</p>' for a,_ in pairs)+'</main>'
    configure(env, mode)
    t=env.open('/local-amounts')
    env.set_active(t,True)
    t.wait_for_timeout(1100)
    e.check(mode+' 常规货币、日期、百分比本地化均保留',
            all(b in value for (_,b),value in zip(pairs,t.locator('main p').all_text_contents(),strict=True)))
    stop(env,t)
    e.check(mode+' 十条本地化文本准确恢复',t.locator('main p').all_text_contents()==[a for a,_ in pairs])
    t.close()


def group_normal_content(env):
    print('== 正常内容、操作和请求范围')
    for fn in [balances, dynamic, directory]:
        e.mock_replies.clear()
        fn(env)
    late_response(env)
    for mode in ['translationOnly','bilingual']:
        localized_sentences(env, mode)
        for area in ['main','all']:
            e.mock_replies.clear()
            action_checks(env,mode,area)
    env.settings()


if __name__ == '__main__':
    with local_browser(Path(e.EXT)) as env:
        group_normal_content(env)
    print(f'{sum(e.results)}/{len(e.results)} 通过')
    sys.exit(0 if all(e.results) else 1)
