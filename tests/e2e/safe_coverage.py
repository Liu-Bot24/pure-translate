"""Rendering, scope and event invariants for newly covered text. Only synthetic local pages."""

import sys
from pathlib import Path

import run_e2e as e
from local_browser import local_browser
from normal_content import configure, reading, sent, stop


def delayed(env):
    configure(env)
    e.PAGES["/later-visible"] = """<!doctype html><style>
      .folded{display:none} .shown{display:contents}</style>
      <main><p id=ready>Working example</p>
      <div id=group class=folded><p id=panel>Panel overview</p>
        <button id=launch>Launch tool</button><p translate=no>Private illustration</p>
        <div contenteditable=true>Unfinished story</div></div>
      <div id=other style="display:none"><p>Daily summary</p></div>
      <div id=hidden hidden style="display:contents"><p>Hidden sample</p></div>
      <div id=disabled translate=no><div id=concealed style="display:none">Keep silent</div></div>
      <div id=late></div><div id=pointer></div>
      <div translate=no><div id=optout></div></div><input id=untouched placeholder="Look up something"></main>
      <script>window.actions=[]; launch.addEventListener('click',()=>actions.push(launch.textContent));</script>"""
    e.mock_replies.update(
        {
            "Working example": "可用示例",
            "Panel overview": "面板概览",
            "Daily summary": "每日摘要",
            "Launch tool": "启动工具",
            "Fresh summary": "最新摘要",
            "Open details": "展开详情",
            "Delay note": "延迟说明",
            "Another note": "另一段说明",
            "Hover article": "悬停文章",
            "Hidden sample": "隐藏示例",
        }
    )
    mark = len(e.requests_log)
    page = env.open("/later-visible", 1260, 1100)
    env.set_active(page, True)
    page.wait_for_function("ready.textContent==='可用示例'", timeout=6000)
    page.wait_for_timeout(300)
    e.check("初始隐藏内容不送出，原有正文照常翻译", sent(mark) == ["Working example"])
    page.evaluate("""()=>{
        window.changes=0
        const watch=n=>new MutationObserver(records=>changes+=records.length).observe(n,{subtree:true,childList:true,attributes:true,characterData:true})
        watch(launch);
        group.className='shown';other.style.display='contents';concealed.style.display='contents';
        for(const name of ['late','pointer','optout']) {
          const root=document.getElementById(name).attachShadow({mode:'open'});
          if(name=='late')root.innerHTML='<button id="btn">Open details</button><p>Delay note</p>';
          else if(name=='pointer')root.innerHTML='<p>Hover article</p>';
          else root.innerHTML='<button>Protected item</button>';
        }
        const btn=late.shadowRoot.querySelector('button');watch(btn);
        btn.onclick=()=>actions.push(btn.textContent);
    }""")
    page.locator("#late button").focus()
    page.locator("#optout button").focus()
    page.locator("#pointer p").hover()
    page.wait_for_timeout(1500)
    e.check(
        "隐藏容器改为 display:contents 后发现正文",
        page.evaluate("panel.textContent==='面板概览' && other.textContent==='每日摘要'"),
    )
    e.check(
        "开放组件延迟挂载后可以通过聚焦和悬停发现",
        page.evaluate("""late.shadowRoot.querySelector('p').textContent==='延迟说明'
      && pointer.shadowRoot.querySelector('p').textContent==='悬停文章'"""),
    )
    page.locator("#launch").click()
    page.locator("#late button").click()
    e.check(
        "新增区域不短暂改写依赖文字的操作控件",
        page.evaluate("!changes && actions.join('|')==='Launch tool|Open details'"),
    )
    rows = reading(env, page)
    e.check("新增区域的交互标签可在单独查看中阅读", {"启动工具", "展开详情"} <= {r["translation"] for r in rows})
    e.check(
        "新增区域仍跳过编辑区、禁译区、隐藏内容与搜索提示",
        not {
            "Keep silent",
            "Protected item",
            "Private illustration",
            "Unfinished story",
            "Hidden sample",
            "Look up something",
        }.intersection(sent(mark)),
    )
    page.evaluate("""()=>{late.shadowRoot.querySelector('p').firstChild.data='Another note';
      group.className='folded';panel.firstChild.data='Fresh summary'}""")
    page.wait_for_timeout(830)
    e.check(
        "已发现的开放组件后续改变可以更新",
        page.evaluate("late.shadowRoot.querySelector('p').textContent==='另一段说明'"),
    )
    e.check("重新隐藏时不发更新", "Fresh summary" not in sent(mark))
    page.evaluate("group.className='shown'")
    page.wait_for_timeout(950)
    e.check(
        "重新打开时显示网页的新内容，仅请求一次",
        page.locator("#panel").text_content() == "最新摘要" and sent(mark).count("Fresh summary") == 1,
    )
    stop(env, page)
    e.check(
        "停止后恢复网页最新内容和操作",
        page.evaluate("""panel.textContent==='Fresh summary' &&
      late.shadowRoot.querySelector('p').textContent==='Another note' &&
      !changes && !document.querySelector('pt-translation,[data-pt-render]')"""),
    )
    mark = len(e.requests_log)
    page.evaluate(
        "group.className='folded';late.shadowRoot.querySelector('p').textContent='Should stay unchanged'"
    )
    page.locator("#late button").focus()
    page.evaluate("group.className='shown'")
    page.wait_for_timeout(600)
    e.check("停止后不因显示和焦点变化重新启动", not sent(mark))
    page.close()


def fixed_edges(env):
    configure(env)
    e.PAGES["/kept-edges"] = """<!doctype html><main>
      <table><tr><td id=first><span>🇫🇮</span> Finland</td><td id=lost><span>🇳🇴</span> Norway</td></tr>
      <tr><td id=swap><span>🇲🇽</span> Mexico</td><td id=twice><span>🇪🇸</span> Spain</td></tr></table>
      <p id=arrow>Annual visits <span>⤢</span></p><p id=icon><span>📍</span> Location</p>
      <p id=bad>Annual costs $12.45 <span>⤢</span></p><p id=middle>Read <span>→</span> this</p>
      <p id=heading>New replies <span>42</span></p>
      <p id=extra>Previous replies <span>19</span></p>
      <p id=amount>Cost $<span>22</span></p>
      <p id=separate>Some <span>words</span></p>
      <p id=cmd role=button>Execute <span>→</span></p>
      <button id=act>Continue reading <span>→</span></button>
      <a id=link href="#end"><span>🇳🇿</span> New Zealand</a>
      <p id=empty></p><p id=end>End of examples</p></main>
      <script>
      empty.append('Daily view',' ',Object.assign(document.createElement('span'),{textContent:'⤢'}));
      window.presses=[]; for (const el of [cmd,act,link]) el.addEventListener('click',ev=>{ev.preventDefault();presses.push(el.textContent)})
      </script>"""
    e.mock_replies.update(
        {
            "🇫🇮 Finland": "🇫🇮 芬兰",
            "🇳🇴 Norway": "挪威",
            "🇲🇽 Mexico": "🇮🇹 意大利",
            "🇪🇸 Spain": "🇪🇸 🇪🇸 西班牙",
            "Annual visits ⤢": "年度访问量 ⤢",
            "📍 Location": "📍 位置",
            "Annual costs $12.45 ⤢": "年度开支 $1245 ⤢",
            "Read → this": "阅读它 →",
            "New replies 42": "新回复42",
            "New replies 15": "新回复15",
            "Previous replies 19": "旧回复119",
            "Cost $22": "费用 $22",
            "Some words": "有些文字",
            "Continue reading →": "继续阅读 →",
            "Execute →": "执行 →",
            "🇳🇿 New Zealand": "🇳🇿 新西兰",
            "Daily view ⤢": "每日查看 ⤢",
            "End of examples": "演示结束",
        }
    )
    t = env.open("/kept-edges", 1280, 1080)
    t.evaluate("""()=>{window.old=document.querySelector('main').cloneNode(true);
      window.sites=[...document.querySelectorAll('span')].map(n=>[n,n.firstChild,n.textContent]);
      window.written=0;
      for(const [s] of sites) new MutationObserver(rs=>written+=rs.length).observe(s,{subtree:true,childList:true,characterData:true});
    }""")
    env.set_active(t, True)
    t.wait_for_function("end.textContent==='演示结束'", timeout=5500)
    t.wait_for_timeout(420)
    e.check(
        "独立国旗、图标和箭头原样保留，正文能原位翻译",
        t.evaluate("""first.textContent==='🇫🇮 芬兰' &&
      arrow.textContent==='年度访问量 ⤢' && icon.textContent==='📍 位置'"""),
    )
    e.check("明确的独立整数计数保留原值和原间距", t.evaluate("heading.textContent==='新回复 42'"))
    e.check(
        "国旗被删、换、重复或数字漂移时不显示错误结果",
        t.evaluate("""[lost,swap,twice,bad,extra]
         .every(n=>n.isEqualNode(old.querySelector('#'+n.id)))""")
        and not any(
            r["translation"] in {"🇮🇹 意大利", "🇪🇸 🇪🇸 西班牙", "年度开支 $1245 ⤢", "旧回复119"}
            for r in reading(env, t)
        ),
    )
    e.check(
        "不推测金额、普通拆词、中间图标、相邻空格归属",
        t.evaluate("""[amount,middle,separate,empty]
         .every(n=>n.isEqualNode(old.querySelector('#'+n.id)))"""),
    )
    for selector in ("#cmd", "#act", "#link"):
        t.locator(selector).click()
    e.check(
        "按原文字分派的控件、链接及原事件未改变",
        t.evaluate("""presses.join('|')==='Execute →|Continue reading →|🇳🇿 New Zealand'
        && [cmd,act,link].every(n=>n.isEqualNode(old.querySelector('#'+n.id)))"""),
    )
    e.check(
        "没有重新创建或改写独立符号与计数节点",
        t.evaluate("!written && sites.every(([s,n,v])=>s.isConnected && n===s.firstChild && n.data===v)"),
    )
    immediate = t.evaluate("""()=>{heading.lastChild.firstChild.data='15';return heading.textContent}""")
    t.wait_for_timeout(760)
    e.check(
        "计数更新当下以及重扫后都没有旧数字",
        immediate.endswith("15")
        and "42" not in immediate
        and t.locator("#heading").text_content().endswith("15")
        and "42" not in t.locator("#heading").text_content(),
    )
    stop(env, t)
    e.check(
        "还原时以网页后来写入的计数为准，保留其他所有节点",
        t.evaluate("""()=>{
       old.querySelector('#heading span').textContent='15';return old.isEqualNode(document.querySelector('main')) &&
         sites.every(([s,n])=>s.isConnected && n===s.firstChild)}"""),
    )
    t.close()


def short_actions(env):
    e.PAGES["/labels"] = """<!doctype html><html lang=zh><main>
       <button id=toggle>开</button><button id=short>否</button><button id=signin>登录/注册</button>
       <button id=imp>Import/Export</button><button id=reg>sign-up</button>
       <div role=menu><div role=menuitem>是</div></div>
       <p>开</p><button id=ignore>张</button><button>A/B</button><button>foo-bar</button><button>docs/map</button>
       <span translate=no><button>关</button></span><input placeholder="搜">
       <p id=ready>示例结束</p></main>
       <script>window.results=[]; for(const b of document.querySelectorAll('button')) b.onclick=()=>results.push(b.textContent);</script></html>"""
    translations = {
        "开": "オン",
        "否": "いいえ",
        "登录/注册": "ログイン／登録",
        "Import/Export": "取り込みと書き出し",
        "sign-up": "登録する",
        "是": "はい",
    }
    e.mock_replies.update(translations)
    e.mock_replies["示例结束"] = "例の終わり"
    for scope, minimum in (("main", 0), ("all", 0), ("all", 2)):
        env.settings(
            targetLang="ja",
            displayMode="translationOnly",
            range=scope,
            rules=[],
            translateTitle=False,
            smartContext={"enabled": False},
            minChars=minimum,
        )
        t = env.open("/labels")
        mark = len(e.requests_log)
        t.evaluate("""()=>{window.edits=0; for(const b of document.querySelectorAll('button,[role=menuitem]'))
          new MutationObserver(rs=>edits+=rs.length).observe(b,{childList:true,characterData:true,subtree:true,attributes:true});}""")
        env.set_active(t, True)
        t.wait_for_function("ready.textContent==='例の終わり'", timeout=5200)
        t.wait_for_timeout(410)
        protected = {x for x in translations if scope == "all" and len(x) >= minimum}
        found = {r["source"] for r in reading(env, t)}
        e.check(
            f"{scope}/{minimum} 只在整个页面模式单独提供短操作词并遵守最短长度",
            found == protected and not (set(sent(mark)) - protected - {"示例结束"}),
            str(sorted(found)),
        )
        t.locator("#toggle").click()
        t.locator("#signin").click()
        e.check(
            f"{scope}/{minimum} 操作绑定与节点内容不变，未改输入提示",
            t.evaluate(
                "!edits && results.join('|')==='开|登录/注册' && document.querySelector('input').placeholder==='搜'"
            ),
        )
        stop(env, t)
        t.close()


if __name__ == "__main__":
    with local_browser(Path(e.EXT)) as env:
        delayed(env)
        fixed_edges(env)
        short_actions(env)
    print(f"{sum(e.results)}/{len(e.results)} 通过")
    sys.exit(0 if all(e.results) else 1)
