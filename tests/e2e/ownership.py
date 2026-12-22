"""Only-translation mode under page edits, selections, frame/slot movement and delayed responses."""
from pathlib import Path
import run_e2e as e


def group_ownership(env):
    print("== 仅译文生命周期")
    env.settings(displayMode="translationOnly", smartContext={"enabled": False}, translateTitle=False, selectionMode="off")
    e.PAGES["/direct-select"] = """<!doctype html><html lang=en><main>
      <p id="line">Seven buses cross the bridge every morning.</p>
      <p id="elsewhere">A second sentence beside the road.</p></main>"""
    page=env.open("/direct-select")
    page.evaluate("""() => {
      const n=document.querySelector('#line').firstChild;
      const r=new Range();r.setStart(n,6);r.setEnd(n,11);
      getSelection().removeAllRanges();getSelection().addRange(r);
    }""")
    mark=len(e.requests_log)
    env.command("translate-selection",page)
    page.wait_for_timeout(1100)
    e.check("仅译文快捷键选区仍在，已有段落译文可读",e.card_open(page)
            and page.evaluate("getSelection().toString()==='buses'") and
            page.locator(".card .output").first.text_content().startswith("译:Seven"))
    page.evaluate("getSelection().removeAllRanges()")
    page.wait_for_function("document.querySelector('#line').firstChild.data.startsWith('译:Seven')",timeout=4000)
    e.check("选区释放后原位显示一次，未翻译相邻段落",not e.card_open(page)
            and page.locator("#elsewhere").text_content().startswith("A second")
            and len(e.translate_requests(mark))==1)
    e.select(page,"#line")
    env.command("translate-selection",page)
    page.wait_for_function("document.querySelector('#line').textContent.startsWith('Seven')",timeout=4000)
    e.check("再次选中原位译文可以还原",env.state(page)["translated"]==0)
    page.close()

    # Preact really reuses the button and its Text, then removes it using its original parent.
    preact=Path('node_modules/preact/dist/preact.mjs').read_text(encoding='utf8')
    e.PAGES["/direct-live"]="""<!doctype html><html lang=en><main>
    <p id="stream">All of the original text.</p>
    <p id="reuse">An old row before scrolling.</p>
    <p id="view">Ordinary prose before moving into a player.</p>
    <p id="edit">Ordinary prose before editing.</p>
    <div class="video-js" id="player"></div><div id="dynamic"></div>
    <div id="shadow"><span slot="words">Light text inside a named slot</span></div>
    <p id="lazy">Text that is replaced during the request.</p>
    <p id="hidden" aria-hidden="true">A still hidden paragraph.</p>
    <button id="enter">Enter the full screen</button><div id="stage">123</div>
    </main><script>
    document.querySelector('#shadow').attachShadow({mode:'open'}).innerHTML=
      '<p id="inside">Deep shadow paragraph here</p><slot name="words"></slot>';
    document.querySelector('#enter').onclick=()=>document.querySelector('#stage').requestFullscreen();
    </script></html>"""
    # Supply the installed module from the local test server, with a JavaScript MIME type.
    page=env.context.new_page()
    page.route("**/preact.mjs",lambda r:r.fulfill(content_type="text/javascript",body=preact))
    page.set_viewport_size({"width":1000,"height":1250})
    page.goto(env.base+"/direct-live")
    page.bring_to_front()
    page.evaluate("""async () => {
        const {h,render} = await import('/preact.mjs');
        const app=document.querySelector('#dynamic');
        window.mountRow=(text)=>render(text?h('button',{onClick:()=>window.hits++},text):null,app);
        window.hits=0;mountRow('Board the ferry');
        window.ref=app.firstChild;
        window.shadowText=document.querySelector('#shadow').shadowRoot.querySelector('#inside');
        window.reused=document.querySelector('#reuse').firstChild;
        window.changes=[];
        new MutationObserver(rs=>{for(const r of rs)if(r.type==='childList')changes.push(r.target.id)})
          .observe(document.querySelector('main'),{childList:true,subtree:true});
    }""")
    mark=len(e.requests_log)
    e.delays["translate"]=0.75
    try:
        env.set_active(page,True)
        for _ in range(40):
            if e.translate_requests(mark):
                break
            page.wait_for_timeout(50)
        page.evaluate("""() => {
            document.querySelector('#lazy').firstChild.data='New data, after the request was sent.';
            document.querySelector('#view').parentNode.querySelector('#player').append(document.querySelector('#view'));
            document.querySelector('#edit').contentEditable='true';
        }""")
    finally:
        e.delays["translate"]=0
    page.wait_for_function("shadowText.textContent.startsWith('译:') && ref.textContent.startsWith('译:') && reused.data.startsWith('译:')",timeout=8000)
    page.wait_for_function("document.querySelector('#lazy').textContent.startsWith('译:New data')",timeout=6000)
    e.check("迟到的请求不覆盖新内容，编辑区和播放器保持原文",page.evaluate("""()=>
      document.querySelector('#view').textContent.startsWith('Ordinary prose')&&
      document.querySelector('#edit').textContent.startsWith('Ordinary prose') &&
      !document.querySelector('#player pt-translation, #edit pt-translation')"""))
    e.check("原位翻译完成前后也不临时插入节点",page.evaluate(
        "!changes.some(id=>['stream','reuse','dynamic','lazy','enter'].includes(id))"), str(page.evaluate("changes.slice(0,30)")))
    e.check("命名插槽和开放 Shadow 内原位显示",page.evaluate("""()=>{
      const assigned=document.querySelector('#shadow span');
      return assigned.assignedSlot.name==='words' && assigned.textContent.startsWith('译:Light') && shadowText.firstChild.data.startsWith('译:Deep')
    }"""))
    page.click('#dynamic button')
    page.evaluate("""() => {
      mountRow('Leave the ferry');
      reused.data='New row reusing the original node.';
      const s=document.querySelector('#stream').firstChild;
      window.mixed=s.data+' still streaming';s.appendData(' still streaming');
    }""")
    page.wait_for_function("ref.textContent.startsWith('译:Leave') && reused.data.startsWith('译:New row')",timeout=6000)
    page.click('#dynamic button')
    e.check("框架复用节点、监听器和内容正确",page.evaluate("ref===document.querySelector('#dynamic button') && hits===2"))
    page.evaluate("mountRow(null)")
    e.check("框架可以移除控件",page.evaluate("!ref.isConnected && !document.querySelector('#dynamic').textContent"))
    page.wait_for_timeout(500)
    sent=[s for r in e.translate_requests(mark) for s in r['texts']]
    e.check("网页接着译文追加的混合内容未被重复发送",not any("still streaming" in s for s in sent)
            and page.locator("#stream").text_content()==page.evaluate("mixed"))
    page.click('#enter')
    page.wait_for_function("!!document.fullscreenElement",timeout=5000)
    page.evaluate("""() => {
      window.frozen=document.querySelector('main').innerHTML;
      window.mutations=0;
      window.monitor=new MutationObserver(rs=>mutations+=rs.length);
      monitor.observe(document.querySelector('main'),{subtree:true,characterData:true,childList:true,attributes:true})
    }""")
    env.patch(displayStyle='card',fontScale=120)
    env.set_active(page,False)
    page.wait_for_timeout(600)
    e.check("全屏中切样式并停止不修改内容",page.evaluate("mutations===0 && frozen===document.querySelector('main').innerHTML"))
    page.evaluate("monitor.disconnect();document.exitFullscreen()")
    page.wait_for_function("!document.fullscreenElement && reused.data.startsWith('New row')",timeout=5000)
    e.check("退出全屏后恢复最新内容、插槽和 Shadow，清除标记",page.evaluate("""()=>
       shadowText.textContent==='Deep shadow paragraph here' && document.querySelector('#shadow span').textContent==='Light text inside a named slot' &&
       document.querySelector('#stream').textContent===mixed && !document.querySelector('pt-translation,[data-pt-render],[data-pt-size]')"""))
    page.close()
    env.settings()
