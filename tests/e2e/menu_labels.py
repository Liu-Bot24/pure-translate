"""Protected menu labels are visible without rewriting the site's controls.

Run with python -B tests/e2e/menu_labels.py .output/chrome-mv3.
"""

import sys
from pathlib import Path

import run_e2e as e
from local_browser import local_browser

PAGE = """<!doctype html><html lang="zh-CN"><meta charset=utf-8><style>
*{box-sizing:border-box}body{margin:20px;color:#222;background:#fafafa;font:16px 'Microsoft YaHei',sans-serif}
nav{width:216px;padding:8px;background:#fff;overflow:auto;border-radius:9px}
nav button,nav a{font:inherit;display:flex;align-items:center;width:100%;height:41px;gap:10px;
  color:inherit;background:none;padding:0 10px;border:0;border-radius:7px;white-space:nowrap;text-decoration:none}
nav button:hover,nav a:focus-visible{background:#456;color:white}
nav button.active{background:#e6ecfa;color:#153573}
nav span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
nav svg{flex:none;width:16px;height:16px;fill:currentColor}
#badge{margin-left:auto;padding-right:3px} #small{width:48px;height:27px;font-size:13px}
#next{width:66px;height:27px;font-size:13px}
.rail{display:flex}#panel{width:max-content}
</style><main>示例内容</main><div id=panel role=dialog aria-modal=true><nav id=list>
<button class=active id=notice><svg aria-hidden=true><circle cx=8 cy=8 r=6 /></svg><span>通知</span></button>
<button id=theme><svg aria-hidden=true><path d="M1 2h14v12H1Z"/></svg><span>外观</span></button>
<button id=apps><svg aria-hidden=true><circle cx=8 cy=8 r=5 /></svg><span>Connect Apps</span></button>
<button id=data><span>数据管理</span><span id=badge aria-hidden=true>12</span></button>
<button id=bare>使用记录</button>
<a href="#dest" id=jump>更多信息</a>
<div class=rail><button id=small>关于</button><button id=next>协助</button></div>
<input placeholder="输入搜索词" value="UnsentField" type=search>
<span hidden>HiddenWord</span><span translate=no>KeepOutWord</span>
</nav></div><div id=dest></div>
<script>
window.fired=[];window.edits=0;window.menuNodes=[...list.querySelectorAll('button,a,svg,span')];
window.old=list.cloneNode(true);
list.addEventListener('click',event=>{
 const row=event.target.closest('button,a')
 if(!row)return
 if(row.tagName==='A')event.preventDefault()
 fired.push([row.id,row.innerText.trim(),event.target.localName,row.hash||''])
})
window.mutations=new MutationObserver(rs=>edits+=rs.length);
mutations.observe(list,{subtree:true,childList:true,characterData:true,attributes:true})
</script></html>"""
WORDS = {
    "通知": "お知らせ",
    "外观": "外観",
    "Connect Apps": "アプリを接続",
    "数据管理": "データ管理",
    "使用记录": "利用履歴",
    "更多信息": "詳細情報",
    "关于": "このサービスについて",
    "协助": "支援",
    "个人资料": "プロフィール",
    "示例内容": "サンプル",
    "偏好设置": "環境設定",
}


def projected(env, t):
    # An extension-only inspection of our own isolated test profile.
    return env.options.evaluate(
        """async id=>(await chrome.scripting.executeScript({
        target:{tabId:id},func:()=>[...document.querySelectorAll('pt-overlay')].flatMap(h=>{
            const root=chrome.dom.openOrClosedShadowRoot(h)
            return [...root.querySelectorAll('[data-menu-label]')].filter(n=>n.getClientRects().length>0&&
              getComputedStyle(n).visibility==='visible').map(n=>{
              const r=n.getBoundingClientRect()
              return {text:n.textContent,kind:n.dataset.menuLabel,x:r.x,y:r.y,w:r.width,h:r.height,
                 pointer:getComputedStyle(n).pointerEvents,host:h.getAttribute('aria-hidden')}
            })
        })
    }))[0].result""",
        env.tab(t)["id"],
    )


def box(t, sel):
    return t.locator(sel).bounding_box()


def fits(row, b):
    return (
        b
        and row["x"] >= b["x"] - 1
        and row["y"] >= b["y"] - 1
        and row["x"] + row["w"] <= b["x"] + b["width"] + 1
        and row["y"] + row["h"] <= b["y"] + b["height"] + 1
    )


def find(rows, text):
    return next((r for r in rows if text in r["text"]), None)


def config(env, mode="translationOnly", scope="all"):
    env.settings(
        uiLanguage="zh",
        targetLang="ja",
        displayMode=mode,
        range=scope,
        translateTitle=False,
        smartContext={"enabled": False},
        rules=[],
    )
    e.mock_replies.update(WORDS)


def basic(env):
    config(env)
    e.PAGES["/menu-basic"] = PAGE
    mark = len(e.requests_log)
    t = env.open("/menu-basic", 940, 660)
    t.mouse.move(620, 410)
    t.wait_for_timeout(320)
    ids = ["notice", "theme", "apps", "data", "bare", "jump", "small", "next", "badge"]
    initial = {i: box(t, "#" + i) for i in ids}
    original = t.locator("#notice").screenshot(caret="initial")
    env.set_active(t, True)
    t.wait_for_timeout(1160)
    sent = [x for req in e.translate_requests(mark) for x in req["texts"]]
    e.check(
        "菜单标签已翻译，搜索框、输入值、隐藏及禁译文字没有发送",
        "通知" in sent
        and not any(x in " ".join(sent) for x in ["输入搜索词", "UnsentField", "HiddenWord", "KeepOutWord"]),
    )
    for mode in ["translationOnly", "bilingual"]:
        if mode == "bilingual":
            env.patch(displayMode=mode)
            t.wait_for_timeout(570)
        rows = projected(env, t)
        for key, title in [
            ("notice", "通知"),
            ("theme", "外观"),
            ("apps", "Connect Apps"),
            ("bare", "使用记录"),
            ("data", "数据管理"),
            ("jump", "更多信息"),
        ]:
            hit = find(rows, WORDS[title])
            e.check(f"{mode} {title} 译文在原控件内", bool(hit and fits(hit, initial[key])))
        e.check(
            f"{mode} 按钮实际可见的像素已改变", t.locator("#notice").screenshot(caret="initial") != original
        )
        e.check(
            f"{mode} 展示层不接管点击或朗读名称",
            bool(rows)
            and all(n["pointer"] == "none" and n["host"] == "true" for n in rows)
            and t.get_by_role("button", name="通知", exact=True).count() == 1,
        )
        e.check(
            f"{mode} 只有原按钮原节点，菜单未受任何改写",
            t.evaluate(
                "!edits && list.isEqualNode(old) && menuNodes.every((n,i)=>n===list.querySelectorAll('button,a,svg,span')[i])"
            ),
        )
        e.check(f"{mode} 按钮位置、尺寸与徽标不变", all(box(t, "#" + i) == initial[i] for i in ids))
        hit = find(rows, "お知らせ")
        if hit:
            t.mouse.click(hit["x"] + hit["w"] / 2, hit["y"] + hit["h"] / 2)
        else:
            t.locator("#notice").click()
        t.locator("#theme").focus()
        t.keyboard.press("Enter")
        t.locator("#jump").click()
        e.check(
            f"{mode} 点击译文、按回车、链接目标均保持原操作",
            t.evaluate(
                """JSON.stringify(fired.slice(-3).map(([id,name])=>[id,name]))===
          JSON.stringify([['notice','通知'],['theme','外观'],['jump','更多信息']]) && fired.at(-1)[3]==='#dest'"""
            ),
        )
        t.mouse.move(640, 420)
        t.locator("#small").focus()
        t.wait_for_timeout(165)
        tip = find(projected(env, t), WORDS["关于"])
        e.check(f"{mode} 窄菜单键盘聚焦可直接看到完整的长译文", bool(tip and tip["kind"] == "hint"))
        t.keyboard.press("Escape")
        t.wait_for_timeout(120)
        e.check(f"{mode} Esc 收起长译文", not find(projected(env, t), WORDS["关于"]))
        t.locator("#small").hover()
        t.wait_for_timeout(220)
        e.check(f"{mode} 窄菜单悬停直接显示完整译文", bool(find(projected(env, t), WORDS["关于"])))
        t.mouse.move(660, 340)
        t.evaluate("document.activeElement?.blur()")
        t.wait_for_timeout(160)
    e.check(
        "显示模式与交互变化不追加翻译请求",
        sent == [x for req in e.translate_requests(mark) for x in req["texts"]],
    )
    env.set_active(t, False)
    t.wait_for_timeout(440)
    e.check(
        "还原不留图层、隐藏样式或网页文字改写",
        t.locator("#notice").screenshot(caret="initial") == original
        and not projected(env, t)
        and t.evaluate("!edits && list.isEqualNode(old)"),
    )
    t.close()


def dynamic(env):
    config(env)
    e.PAGES["/motion"] = PAGE.replace("nav{width:216px", "nav{height:145px;width:216px")
    t = env.open("/motion", 730, 560)
    t.mouse.move(630, 450)
    env.set_active(t, True)
    t.wait_for_timeout(1100)
    rows = projected(env, t)
    e.check("滚动菜单只显示当前有位置的标签", bool(find(rows, "お知らせ")) and not find(rows, "利用履歴"))
    t.locator("#list").evaluate("n=>n.scrollTop=164")
    t.wait_for_timeout(115)
    scrolled = projected(env, t)
    hit = find(scrolled, "利用履歴")
    e.check(
        "滚动后对齐新位置，移出视野的标签消失",
        bool(hit and fits(hit, box(t, "#bare")) and not find(scrolled, "お知らせ")),
    )
    t.locator("#list").evaluate("n=>n.scrollTop=0")
    t.wait_for_timeout(130)
    t.evaluate("list.style.marginLeft='65px'")
    t.wait_for_timeout(95)
    hit = find(projected(env, t), "お知らせ")
    e.check("菜单平移后不会把译文留在旧位置", bool(hit and fits(hit, box(t, "#notice"))))
    t.evaluate(
        """()=>{window.cover=document.createElement('aside');cover.style='position:fixed;inset:0;background:white;z-index:5';document.body.append(cover)}"""
    )
    t.wait_for_timeout(110)
    e.check("弹出遮罩后不会把菜单文字画在遮罩上", not projected(env, t))
    t.evaluate("cover.remove()")
    t.wait_for_timeout(160)
    e.check("遮罩移除后菜单自动恢复", bool(find(projected(env, t), "お知らせ")))
    t.evaluate("notice.querySelector('span').firstChild.data='个人资料'")
    t.wait_for_timeout(85)
    e.check("网页改字立即撤掉旧译，避免错误指引", not find(projected(env, t), "お知らせ"))
    t.wait_for_timeout(790)
    e.check("网页新文字重新翻译", bool(find(projected(env, t), "プロフィール")))
    t.evaluate("theme.setAttribute('translate','no')")
    t.wait_for_timeout(95)
    e.check("进入禁译区立刻撤掉旧标签", not find(projected(env, t), "外観"))
    t.evaluate("list.hidden=true")
    t.wait_for_timeout(130)
    e.check("收起菜单不留悬空译文", not projected(env, t))
    t.evaluate("list.hidden=false")
    t.wait_for_timeout(160)
    e.check(
        "展开后仍然尊重新的禁译规则",
        bool(find(projected(env, t), "プロフィール")) and not find(projected(env, t), "外観"),
    )
    t.evaluate("""()=>{const s=getSelection();s.selectAllChildren(notice.querySelector('span'))}""")
    t.wait_for_timeout(150)
    e.check(
        "选取文字自动露出原文且不改变选区",
        not find(projected(env, t), "プロフィール") and t.evaluate("getSelection().toString()") == "个人资料",
    )
    t.evaluate("getSelection().removeAllRanges()")
    t.wait_for_timeout(130)
    e.check("取消选区重新显示译文", bool(find(projected(env, t), "プロフィール")))
    t.evaluate("panel.remove()")
    t.wait_for_timeout(180)
    e.check("菜单被移除后无残留文字", not projected(env, t))
    env.set_active(t, False)
    t.wait_for_timeout(220)
    e.check(
        "还原不会留下高亮样式或弹层",
        t.evaluate("""()=>![...CSS.highlights.keys()].some(k=>k.startsWith("pt-label-")) &&
      !document.adoptedStyleSheets.some(s=>[...s.cssRules].some(r=>r.cssText.includes('pt-label-'))) &&
      !document.querySelector('pt-overlay[aria-hidden=true]')"""),
    )
    t.close()


def containers(env):
    base = """<!doctype html><html lang=zh><style>
       body{margin:12px;font:16px system-ui} #wrap{margin:24px;padding:12px;background:#eee}
       button,[role=menuitem],[role=tab]{height:42px;width:184px;font:16px system-ui;display:flex;
         align-items:center;padding:0 14px;justify-content:flex-start;color:black;background:#fff;border:1px solid #999}
    </style>"""
    for name, opening, body in [
        ("modal", "<dialog id=wrap><nav><button id=btn>通知</button></nav></dialog>", "wrap.showModal()"),
        ("popover", "<div id=wrap popover><nav><button id=btn>通知</button></nav></div>", "wrap.showPopover()"),
        ("menu", "<div id=wrap role=menu><div id=btn role=menuitem tabindex=0>通知</div></div>", ""),
        ("tabs", "<div id=wrap role=tablist><button id=btn role=tab>通知</button></div>", ""),
        (
            "shadow",
            "<section role=dialog><section id=wrap></section></section>",
            """wrap.attachShadow({mode:'open'}).innerHTML='<nav><button id=btn style="font:16px system-ui;width:190px;height:40px">通知</button></nav>'""",
        ),
    ]:
        config(env)
        path = "/box-" + name
        e.PAGES[path] = base + opening + "<script>" + body + "</script>"
        t = env.open(path, 680, 440)
        t.mouse.move(620, 390)
        button = t.locator("#btn")
        button.focus()
        button.evaluate("""node=>{window.original=node;window.count=0;
           node.addEventListener("click",()=>{if(node.textContent==='通知' && node.innerText==='通知')count++})}""")
        before = button.screenshot(caret="initial")
        env.set_active(t, True)
        t.wait_for_timeout(970)
        for mode in ["translationOnly", "bilingual"]:
            if mode == "bilingual":
                env.patch(displayMode=mode)
                t.wait_for_timeout(515)
            rows = projected(env, t)
            hit = find(rows, "お知らせ")
            same = button.evaluate("""n=>n===original && n.innerText==='通知' && n.textContent==='通知' &&
                n.getRootNode().activeElement===n && n.childNodes.length===1""")
            e.check(
                f"{name}/{mode} 可见译文在按钮内，焦点和源文字保留",
                bool(
                    hit
                    and fits(hit, button.bounding_box())
                    and before != button.screenshot(caret="initial")
                    and same
                ),
            )
            before_click = t.evaluate("count")
            if hit:
                t.mouse.click(hit["x"] + hit["w"] / 2, hit["y"] + hit["h"] / 2)
            else:
                button.click()
            e.check(f"{name}/{mode} 点击实际文字位置触发原按钮一次", t.evaluate("count") == before_click + 1)
        env.set_active(t, False)
        t.wait_for_timeout(325)
        e.check(
            f"{name} 停止后页面和焦点正常",
            button.evaluate("n=>n===original && n.textContent==='通知' && n.getRootNode().activeElement===n")
            and not projected(env, t),
        )
        if name in ("modal", "popover"):
            t.keyboard.press("Escape")
            t.wait_for_timeout(150)
            e.check(f"{name} 原有 Esc 关闭功能保留", not button.is_visible())
        t.close()


def moving_and_clipped(env):
    config(env)
    e.PAGES["/motion-edges"] = PAGE.replace("<div id=panel", "<div id=spacer></div><div id=panel").replace(
        "<div class=rail>",
        '<button id=cut><span style="max-width:38px">个人资料</span></button><div class=rail>',
    )
    t = env.open("/motion-edges", 840, 670)
    t.mouse.move(740, 520)
    env.set_active(t, True)
    t.wait_for_timeout(920)

    def matches(label, key):
        hit = find(projected(env, t), label)
        return bool(hit and fits(hit, box(t, "#" + key)))

    t.evaluate("spacer.style.height='60px'")
    t.wait_for_timeout(190)
    e.check("同级内容撑开页面后没有错行", matches("お知らせ", "notice"))
    t.evaluate("panel.style.transition='transform 700ms linear';panel.style.transform='translateX(180px)'")
    t.wait_for_timeout(310)
    # Freeze a moving menu at its intermediate position to check the same frame.
    t.evaluate("panel.getAnimations().forEach(a=>a.pause())")
    t.wait_for_timeout(110)
    e.check("菜单动画中途暂停仍与按钮对齐", matches("お知らせ", "notice"))
    t.evaluate("panel.getAnimations().forEach(a=>a.finish());panel.style.transition='none'")
    t.wait_for_timeout(180)
    e.check("移动完成后标签对齐", matches("お知らせ", "notice"))
    t.evaluate("document.documentElement.style.zoom='1.2'")
    t.wait_for_timeout(230)
    e.check("页面整体 CSS 缩放时标签不偏移", matches("お知らせ", "notice"))
    t.evaluate("document.documentElement.style.zoom=''")
    t.wait_for_timeout(240)
    t.locator("#cut").hover()
    t.wait_for_timeout(240)
    e.check("原文字已被截断时，指向该行仍能看完整译文", bool(find(projected(env, t), "プロフィール")))
    t.mouse.move(650, 590)
    t.wait_for_timeout(150)
    t.evaluate("document.querySelector('pt-overlay[aria-hidden=true]')?.remove()")
    t.wait_for_timeout(175)
    e.check(
        "网页移除显示层后不会留下看不见的原字",
        t.evaluate("""[...CSS.highlights].every(([k,v])=>!k.startsWith('pt-label-') || !v.size)""")
        and not projected(env, t),
    )
    env.set_active(t, False)
    t.close()


def overlap_and_visibility(env):
    config(env)
    e.PAGES["/covered"] = PAGE.replace(
        "<div id=panel",
        """<style>#cover{position:fixed;left:0;top:0;width:300px;height:185px;display:none;background:#eee;z-index:3}
        #cover.front{display:block}</style><div id=cover></div><div id=panel""",
    )
    t = env.open("/covered", 860, 540)
    t.mouse.move(740, 480)
    t.wait_for_timeout(210)
    env.set_active(t, True)
    t.wait_for_timeout(800)
    t.evaluate("cover.className='front'")
    t.wait_for_timeout(150)
    rows = projected(env, t)
    e.check(
        "旁边浮层单纯改类名出现，已遮住的翻译不穿透",
        not find(rows, "お知らせ") and bool(find(rows, "利用履歴")),
    )
    t.evaluate("cover.className=''")
    t.wait_for_timeout(150)
    e.check("浮层收回，原位置恢复译文", bool(find(projected(env, t), "お知らせ")))
    t.evaluate("panel.style.opacity='0.01'")
    t.wait_for_timeout(160)
    e.check("容器几乎全透明时不暴露清晰菜单字样", not projected(env, t))
    t.evaluate(
        "panel.style.opacity='1';panel.style.transformOrigin='left top';panel.style.transform='scale(0.75)'"
    )
    t.wait_for_timeout(180)
    hit = find(projected(env, t), "お知らせ")
    e.check("缩小整个菜单后译文仍按比例在框内", bool(hit and fits(hit, box(t, "#notice")) and hit["w"] <= 53))
    t.evaluate("panel.style.transform='none';panel.style.direction='rtl'")
    t.wait_for_timeout(160)
    hit = find(projected(env, t), "お知らせ")
    e.check(
        "从右向左排版不会压到另一侧的图标",
        bool(hit and fits(hit, box(t, "#notice")) and hit["x"] + hit["w"] <= box(t, "#notice svg")["x"]),
    )
    t.locator("#small").hover()
    t.wait_for_timeout(170)
    hint = find(projected(env, t), WORDS["关于"])
    if hint:
        r = box(t, "#list")
        e.check(
            "窄控件完整提示优先靠侧面，不盖住同列操作",
            hint["x"] >= r["x"] + r["width"] or hint["x"] + hint["w"] <= r["x"],
        )
    else:
        e.check("窄控件完整提示优先靠侧面，不盖住同列操作", False)
    env.set_active(t, False)
    t.close()


def inline_actions(env):
    config(env)
    e.PAGES["/inline-actions"] = """<!doctype html><html lang=zh><style>
       body{font:16px system-ui;background:#222;color:#eee} nav{margin:20px;width:300px}
       a{padding:4px 40px;color:inherit;line-height:40px}
       nav button{font:inherit;display:flex;align-items:center;color:inherit;background:#333;height:42px;
              width:220px;gap:8px;padding:0 10px;justify-content:flex-start;border:0}
       #hot::before{content:"★";margin-right:6px} #edit{color:transparent;-webkit-text-fill-color:#eee}
       kbd{margin-left:auto;font:12px system-ui}
     </style><div role=dialog><nav id=menu>
     <a id=home href="#one">通知</a> <a id=styleTab href="#two">外观</a>
     <button id=hot>帮助</button><button id=edit>编辑</button>
     <button id=shortcut>通知 <kbd>Ctrl+M</kbd></button></nav>
     <aside><button id=normal>个人资料</button></aside></div>
     <script>window.buttons=menu.cloneNode(true);window.events=[];
     for(const link of [home,styleTab])link.addEventListener("click",e=>{events.push([link.hash,link.textContent]);e.preventDefault()})
     </script></html>"""
    e.mock_replies.update(
        {
            "<g1>通知</g1> <g2>外观</g2>": "<g1>お知らせ</g1> <g2>外観</g2>",
            "帮助": "ヘルプ",
            "编辑": "編集",
            "通知 <x1/>": "お知らせ <x1/>",
        }
    )
    t = env.open("/inline-actions", 660, 450)
    t.mouse.move(540, 380)
    mark = len(e.requests_log)
    env.set_active(t, True)
    t.wait_for_timeout(980)
    for mode in ["translationOnly", "bilingual"]:
        if mode == "bilingual":
            env.patch(displayMode=mode)
            t.wait_for_timeout(460)
        rows = projected(env, t)
        for sel, text in [
            ("#home", "お知らせ"),
            ("#styleTab", "外観"),
            ("#hot", "ヘルプ"),
            ("#edit", "編集"),
            ("#shortcut", "お知らせ"),
        ]:
            row = box(t, sel)
            hit = next((p for p in rows if p["text"] == text and fits(p, row)), None)
            e.check(mode + " 多个链接、图标及快捷键对齐 " + sel, bool(hit))
            if hit and sel in ["#home", "#styleTab"]:
                t.mouse.click(hit["x"] + hit["w"] / 2, hit["y"] + hit["h"] / 2)
        e.check(mode + " 菜单外原有按钮仍显示译文", "プロフィール" in t.locator("#normal").inner_text())
        e.check(
            mode + " 保留两个链接原来的跳转对象及名称",
            t.evaluate(
                """menu.isEqualNode(buttons) && JSON.stringify(events.slice(-2))===JSON.stringify([['#one','通知'],['#two','外观']])"""
            ),
        )
    e.check(
        "没有额外发送快捷键", not any("Ctrl+M" in x for req in e.translate_requests(mark) for x in req["texts"])
    )
    env.set_active(t, False)
    t.close()


def ownership(env):
    config(env, scope="main")
    e.PAGES["/clean"] = PAGE
    t = env.open("/clean", 840, 620)
    t.mouse.move(780, 540)
    t.wait_for_timeout(200)
    t.evaluate("""()=>{
      window.siteSheet=new CSSStyleSheet();
      siteSheet.replaceSync('::highlight(site-mark){background-color:lime}');
      document.adoptedStyleSheets.push(siteSheet);
      const r=document.createRange();r.selectNodeContents(document.querySelector('main'));
      window.siteInk=new Highlight(r); CSS.highlights.set('site-mark',siteInk)
    }""")
    mark = len(e.requests_log)
    env.set_active(t, True)
    t.wait_for_timeout(930)
    e.check(
        "默认不自动扩大外部导航发送范围",
        not projected(env, t) and not any("通知" in r["texts"] for r in e.translate_requests(mark)),
    )
    env.patch(range="all")
    t.wait_for_timeout(880)
    e.check("从正文切换到整个页面出现译文", bool(find(projected(env, t), "お知らせ")))
    e.check(
        "页面读取菜单和全文均不会读到额外日语",
        t.evaluate(
            """!document.documentElement.textContent.includes('お知らせ') &&
        !document.body.innerText.includes('お知らせ') && notice.innerText.trim()==='通知'"""
        ),
    )
    t.evaluate("document.documentElement.requestFullscreen()")
    t.wait_for_timeout(450)
    e.check(
        "全屏期间隐藏图层、解除原字遮盖",
        not projected(env, t)
        and t.evaluate(
            """!!document.fullscreenElement && [...CSS.highlights].every(([k,v])=>k==='site-mark'||!v.size)"""
        ),
    )
    t.evaluate("document.exitFullscreen()")
    t.wait_for_timeout(480)
    e.check("退出全屏后恢复显示", bool(find(projected(env, t), "お知らせ")))
    t.evaluate("CSS.highlights.clear()")
    t.locator("#notice").hover()
    t.wait_for_timeout(170)
    hit = find(projected(env, t), "お知らせ")
    e.check("页面清空高亮后不叠字，悬停仍有提示", bool(hit and hit["kind"] == "hint"))
    t.evaluate("CSS.highlights.set('site-mark',siteInk);void 0")
    t.mouse.move(780, 540)
    env.patch(range="main")
    t.wait_for_timeout(720)
    e.check("切回正文范围不再显示外围菜单译文", not projected(env, t))
    t.evaluate("document.getElementById('theme').setAttribute('aria-hidden','true')")
    for i in range(2):
        env.patch(range="all", displayMode="bilingual" if i else "translationOnly")
        t.wait_for_timeout(800)
        rows = projected(env, t)
        e.check(
            f"反复开启第 {i + 1} 次不叠加，不显示隐藏行",
            sum(r["text"] == "お知らせ" for r in rows) == 1 and not find(rows, "外観"),
        )
        env.patch(range="main")
        t.wait_for_timeout(480)
    env.set_active(t, False)
    t.wait_for_timeout(400)
    e.check(
        "停止后保留网页自己的样式和高亮",
        t.evaluate(
            """document.adoptedStyleSheets.length===1 && document.adoptedStyleSheets[0]===siteSheet &&
        CSS.highlights.size===1 && CSS.highlights.get('site-mark')===siteInk &&
        !document.querySelector('pt-overlay[aria-hidden=true]')"""
        ),
    )
    t.close()


def toolbar(env):
    config(env)
    e.PAGES["/toolbar"] = """<!doctype html><main>
      <nav aria-label="Report actions"><button id=share>Share</button></nav>
      <header><nav><button id=download>Download</button></nav></header>
      <div role=dialog><nav><button style="width:184px;height:42px" id=menu>Share</button></nav></div>
    </main>"""
    e.mock_replies.update({"Share": "共有", "Download": "ダウンロード"})
    t = env.open("/toolbar")
    env.set_active(t, True)
    t.wait_for_timeout(880)
    for mode in ["translationOnly", "bilingual"]:
        if mode == "bilingual":
            env.patch(displayMode=mode)
            t.wait_for_timeout(550)
        e.check(
            f"{mode} 文章工具栏保留原来的正常翻译",
            t.evaluate("""share.innerText.includes('共有') && download.innerText.includes('ダウンロード')"""),
        )
        bounds = box(t, "#menu")
        e.check(
            f"{mode} 同名弹窗菜单仍保护原文字并就地显示",
            t.evaluate("menu.textContent==='Share'")
            and any(row["text"] == "共有" and fits(row, bounds) for row in projected(env, t)),
        )
    env.set_active(t, False)
    t.wait_for_timeout(450)
    e.check(
        "停止后正文工具栏与同名菜单恢复",
        t.evaluate(
            "share.textContent==='Share' && download.textContent==='Download' && menu.textContent==='Share'"
        ),
    )
    t.close()


def late_motion(env):
    """No scroll, user gesture, inline style mutation or CSS transition events."""
    for mode in ("translationOnly", "bilingual"):
        config(env, mode)
        e.mock_replies["背景音乐"] = "音楽"
        path = "/independent-motion-" + mode
        e.PAGES[path] = """<!doctype html><html lang=zh><meta charset=utf-8><style>
          body{margin:30px}
          button{width:180px;height:40px;font:16px sans-serif;text-align:left}
          #shade{position:fixed;inset:0;z-index:9;pointer-events:none;background:#ddd;display:none}
          @keyframes slide{from{transform:translateX(0)}to{transform:translateX(500px)}}
        </style><div id=holder role=menu><button id=entry>背景音乐</button></div><div id=shade></div>"""
        t = env.open(path, 800, 500)
        t.mouse.move(650, 400)
        env.set_active(t, True)
        t.wait_for_timeout(850)

        def verify(key, visible=True):
            row = find(projected(env, t), "音楽")
            masked = t.evaluate("Array.from(CSS.highlights).some(([k,h])=>k.startsWith('pt-label-') && h.size>0)")
            e.check(f"{mode} {key}", bool(row and fits(row, box(t, "#entry"))) if visible else not row and not masked)

        verify("初始标签")
        t.evaluate("""entry.animate([{transform:'none'},{transform:'translateX(320px)'}],
            {duration:180,fill:'forwards'}).finished.then(()=>true)""")
        t.wait_for_timeout(220)
        verify("页面脚本启动的动画结束后标签跟随实际按钮")
        t.evaluate("entry.getAnimations().forEach(a=>a.cancel());window.dispatchEvent(new Event('resize'))")
        t.wait_for_timeout(180)
        verify("动画取消恢复")
        t.evaluate("holder.style.animation='slide 1s linear infinite alternate'")
        t.wait_for_timeout(330)
        t.evaluate("holder.getAnimations().forEach(a=>a.pause())")
        t.wait_for_timeout(180)
        verify("循环动画中途暂停仍对齐")
        t.evaluate("holder.style.animation='none'")
        t.wait_for_timeout(170)
        verify("停止移动后显示")
        t.evaluate("shade.style.display='block'")
        t.wait_for_timeout(180)
        verify("不可交互的实色遮罩不显示下层菜单", False)
        t.evaluate("shade.style.background='transparent'")
        t.wait_for_timeout(180)
        verify("纯透明层不妨碍阅读")
        t.evaluate("shade.style.background='rgba(255,255,255,0)'")
        t.wait_for_timeout(180)
        verify("无色但有 RGB 分量的背景仍然透明")
        t.evaluate("shade.style.background='rgba(10,10,10,0.01)'")
        t.wait_for_timeout(160)
        verify("近乎透明的背景与相同透明度的元素表现一致")
        t.evaluate("shade.style.background='rgb(10,10,10)';shade.style.opacity='0.01'")
        t.wait_for_timeout(160)
        verify("近乎透明的元素不会隐藏译文")
        t.evaluate("shade.style.opacity='1';shade.style.background='rgba(10,10,10,0.8)'")
        t.wait_for_timeout(160)
        verify("有明显遮挡的背景仍隐藏译文", False)
        t.evaluate("holder.style.cssText='position:relative;z-index:18';shade.style.background='#ddd'")
        t.wait_for_timeout(180)
        verify("按钮高于背景时不应隐藏译文")
        t.evaluate("holder.style.cssText=''")
        t.evaluate("shade.style.cssText='display:block;top:30px;height:2px'")
        t.wait_for_timeout(170)
        verify("仅触碰按钮边缘的装饰不影响文字")
        t.evaluate("shade.style.cssText='display:block;background:#ddd;z-index:-1'")
        t.wait_for_timeout(180)
        verify("背景图层不妨碍阅读")
        t.evaluate("shade.style.display='none'")
        t.wait_for_timeout(180)
        verify("撤去遮罩后正常显示")
        t.evaluate("""()=>{const inner=document.createElement('span');
          inner.style.display='inline-block';inner.appendChild(entry.firstChild);entry.appendChild(inner)}""")
        t.wait_for_timeout(780)
        before = find(projected(env, t), "音楽")
        t.evaluate("""entry.firstElementChild.animate([{transform:'none'},{transform:'translateX(38px)'}],
            {duration:165,fill:'forwards'}).finished.then(()=>true)""")
        t.wait_for_timeout(240)
        after = find(projected(env, t), "音楽")
        e.check(mode + " 按钮不动时跟随内部文字", bool(before and after and abs(after["x"] - before["x"] - 38) <= 1))
        env.set_active(t, False)
        t.wait_for_timeout(220)
        verify("停用后不残留", False)
        t.close()


def popup_layers(env):
    # Geometry alone can't tell whether a different top-layer surface hid the text.
    # Count foreground pixels in the browser, with no external screenshot dependency.
    import base64

    def painted(page, selector):
        snapshot = page.screenshot(clip=box(page, selector), animations="allow")
        return page.evaluate("""async png=>{
          const pixels=Uint8Array.from(atob(png),v=>v.charCodeAt(0))
          const bitmap=await createImageBitmap(new Blob([pixels],{type:'image/png'}))
          const ctx=new OffscreenCanvas(bitmap.width,bitmap.height).getContext('2d')
          ctx.drawImage(bitmap,0,0)
          const data=ctx.getImageData(0,0,bitmap.width,bitmap.height).data
          let dark=0
          // The short original ends before x=50. Only the Japanese label
          // has ink in the next 110px, irrespective of font antialiasing.
          for(let i=0;i<data.length;i+=4) {
            const x=(i/4)%bitmap.width
            const y=Math.floor((i/4)/bitmap.width)
            if(x>=54 && x<164 && y>=6 && y<36 && data[i]<190) dark++
          }
          return dark
        }""", base64.b64encode(snapshot).decode())

    config(env)
    e.mock_replies.update({"图集": "フォト一覧", "星标": "お気に入り", "日志": "イベント履歴", "主题": "配色", "历史": "閲覧履歴"})
    fixture = """<!doctype html><html lang=zh><meta charset=utf-8><style>
      button{display:flex;align-items:center;padding:0 12px;border:none;width:210px;height:42px;
        font:16px sans-serif;color:#111;background:white;box-sizing:border-box}
      dialog,[popover]{margin:0;background:white;position:fixed;inset:40px auto auto 40px;padding:12px}
      #sub{left:310px;top:110px}
    </style>"""
    e.PAGES["/popup-order"] = fixture + """<dialog id=dlg><nav><button id=go>图集</button></nav>
       <div popover=manual role=menu id=sub><button id=child role=menuitem>星标</button></div></dialog>
       <script>dlg.showModal();go.onclick=()=>sub.showPopover();window.actions=0;
       child.onclick=()=>actions++;window.openCount=0;
       document.addEventListener('toggle',e=>{if(e.target.localName==='pt-overlay')openCount++},true)</script>"""
    t = env.open("/popup-order", 880, 520)
    t.mouse.move(770, 440)
    env.set_active(t, True)
    t.wait_for_timeout(900)
    for mode in ("translationOnly", "bilingual"):
        env.patch(displayMode=mode)
        t.wait_for_timeout(290)
        t.locator("#go").click()
        t.mouse.move(770, 440)
        t.wait_for_timeout(920)
        pixels = painted(t, "#child")
        e.check(mode + " 后开二级弹层上的译文真正可见", pixels > 15 and
                bool(find(projected(env, t), "お気に入り")), str(pixels))
        events = t.evaluate("openCount")
        t.locator("#child").click()
        t.wait_for_timeout(210)
        e.check(mode + " 点击与焦点留给原网页，活动时不反复开关图层",
                t.evaluate("actions===1 && document.activeElement===child && openCount===" + str(events)))
        t.evaluate("sub.hidePopover();actions=0")
        t.wait_for_timeout(180)
    env.set_active(t, False)
    t.close()

    config(env)
    e.PAGES["/slot-order"] = fixture + """<x-side id=anchor><nav>
       <button id=first>日志</button><button>主题</button><button id=last>历史</button>
       </nav></x-side><script>anchor.attachShadow({mode:'open'}).innerHTML=
       '<dialog style="margin:48px;background:white"><div style="height:86px;overflow:auto"><slot></slot></div></dialog>';
       anchor.shadowRoot.querySelector('dialog').showModal()</script>"""
    t = env.open("/slot-order", 780, 520)
    t.mouse.move(720, 475)
    env.set_active(t, True)
    t.wait_for_timeout(980)
    for mode in ("translationOnly", "bilingual"):
        env.patch(displayMode=mode)
        t.evaluate("anchor.shadowRoot.querySelector('div').scrollTop=0")
        t.wait_for_timeout(310)
        e.check(mode + " 插槽内对话框标签实际可读", painted(t, "#first") > 15)
        t.evaluate("anchor.shadowRoot.querySelector('div').scrollTop=42")
        t.wait_for_timeout(240)
        row = find(projected(env, t), "閲覧履歴")
        e.check(mode + " 插槽外的滚动容器移动后标签被重新定位",
                bool(row and fits(row, box(t, "#last"))) and not find(projected(env, t), "イベント履歴"))
    env.set_active(t, False)
    t.close()


def tab_decorations(env):
    config(env)
    e.mock_replies.update({"星标": "お気に入り", "图集": "フォト一覧", "文件": "ドキュメント", "预览": "プレビュー", "地图": "マップ"})
    e.PAGES["/decorated-tabs"] = """<!doctype html><html lang=zh><meta charset=utf-8><style>
       button{display:flex;position:relative;align-items:center;border:0;background:white;
         padding:0 12px;width:210px;height:42px;font:16px sans-serif}
       button::after{position:absolute;content:"";height:2px;left:0;right:0;bottom:0;background:blue}
       #fade::after{opacity:0}#gone::after{display:none}
       #arr::after{content:"★";left:auto;right:10px;height:auto;background:none;bottom:10px}
       #plain::after{content:none}</style>
       <div role=tablist><button id=active role=tab>星标</button><button id=fade role=tab>图集</button>
       <button id=gone role=tab>文件</button><button id=arr role=tab>预览</button><button role=tab id=plain>地图</button></div>"""
    t = env.open("/decorated-tabs", 770, 440)
    t.mouse.move(680, 400)
    env.set_active(t, True)
    t.wait_for_timeout(970)
    for mode in ("translationOnly", "bilingual"):
        env.patch(displayMode=mode)
        t.wait_for_timeout(270)
        rows = projected(env, t)
        for key, text in [("active", "お気に入り"), ("fade", "フォト一覧"), ("gone", "ドキュメント"), ("plain", "マップ")]:
            row = find(rows, text)
            e.check(mode + " 装饰线不挡译文 " + key, bool(row and fits(row, box(t, "#" + key))))
        e.check(mode + " 实际图标仍受保护", not find(rows, "プレビュー"))
    env.set_active(t, False)
    t.close()


def shadow_selection(env):
    config(env)
    e.mock_replies["地图"] = "マップ"
    e.PAGES["/shadow-pick"] = """<!doctype html><html lang=zh><div role=dialog><div id=wrap></div></div>
      <script>wrap.attachShadow({mode:'open'}).innerHTML=
      '<nav><button id=pick style="user-select:text;width:210px;height:42px;font:16px sans-serif">地图</button></nav>'</script>"""
    t = env.open("/shadow-pick", 820, 420)
    t.mouse.move(730, 350)
    env.set_active(t, True)
    t.wait_for_timeout(940)
    for mode in ("translationOnly", "bilingual"):
        env.patch(displayMode=mode)
        t.wait_for_timeout(300)
        ready = bool(find(projected(env, t), "マップ"))
        t.evaluate("""()=>{const r=wrap.shadowRoot,b=r.querySelector('button');b.focus();r.getSelection().selectAllChildren(b)}""")
        t.wait_for_timeout(200)
        e.check(mode + " 选中组件内原文时译文退让", ready and not projected(env, t)
                and t.evaluate("wrap.shadowRoot.getSelection().toString()==='地图'"))
        t.evaluate("wrap.shadowRoot.getSelection().removeAllRanges()")
        t.wait_for_timeout(200)
        e.check(mode + " 组件内取消选择后译文回来", bool(find(projected(env, t), "マップ")))
    env.set_active(t, False)
    t.close()


def revealed_articles(env):
    text = "The library has a new shelf for school projects and family events at the back of the room."
    translated = "図書館の奥に学習用の棚があります。"
    env.settings(targetLang="ja", displayMode="translationOnly", range="all", smartContext={"enabled": False},
                 translateTitle=False, rules=[])
    e.mock_replies.update({
        text: translated,
        "Read the <g1>lake guide</g1> before going.": "出発前に<g1>湖の案内</g1>を読む。",
        "Browse reports": "報告を見る",
        "Browse events": "催しを見る",
    })
    e.PAGES["/late-article"] = f"""<!doctype html><html lang=en><style>
      main{{font:16px sans-serif;width:320px}}.folded{{display:none}}.shown{{display:contents}}
      button,#action{{display:block;width:180px;height:36px}}</style>
      <main tabindex=-1><div class=folded id=group>
      <section tabindex=0 role=tabpanel><p id=story>{text}</p></section>
      <p id=withlink>Read the <a id=manual href="#doc">lake guide</a> before going.</p>
      <button id=launchReports>Browse reports</button><a id=action href="#events">Browse events</a>
      <div tabindex=0 id=longAction style="display:flex;width:355px;height:48px;align-items:center">Edit the addresses on this list</div>
      <div tabindex=0 id=wrappedAction style="display:flex;width:355px;height:48px;align-items:center">
        <span style="display:block">Next record</span></div>
      </div></main><script>window.originalLink=manual;window.writes=0;
      for(const node of [launchReports,action])new MutationObserver(r=>writes+=r.length).observe(node,
      {{subtree:true,childList:true,attributes:true,characterData:true}})
      window.triggered=[]
      for(const node of [longAction,wrappedAction]){{
        const label=node.textContent
        node.addEventListener('click',()=>triggered.push(node.textContent===label))
      }}</script>"""
    e.mock_replies.update({"Edit the addresses on this list": "住所を変更", "Next record": "次の記録"})
    t = env.open("/late-article", 750, 470)
    t.mouse.move(700, 425)
    env.set_active(t, True)
    t.wait_for_timeout(600)
    t.evaluate("group.className='shown'")
    t.wait_for_timeout(1340)
    for mode in ("translationOnly", "bilingual"):
        env.patch(displayMode=mode)
        t.wait_for_timeout(380)
        e.check(mode + " 延迟出现的可聚焦面板里仍翻译多行正文",
                translated in t.locator("#story").text_content())
        e.check(mode + " 延迟出现的带链接句子仍整句翻译",
                "出発前に湖の案内を読む。" in t.locator("#withlink").text_content()
                and t.evaluate("originalLink===manual && manual.hash==='#doc'"))
        e.check(mode + " 延迟区域中的独立按钮和独立链接仍未改写",
                t.evaluate("writes===0 && launchReports.textContent==='Browse reports' && action.textContent==='Browse events'"))
        t.evaluate("triggered=[]")
        for row, translation in [("longAction","住所を変更"), ("wrappedAction","次の記録")]:
            label = find(projected(env,t),translation)
            t.locator("#" + row).click()
            e.check(mode + " 动态自定义控件保留原点击文案及译名 " + row,
                    bool(label and fits(label, box(t,"#" + row))) and t.evaluate("triggered.pop()===true"))
    env.set_active(t, False)
    t.close()


def stacked_tabs_and_projected_controls(env):
    config(env)
    words = {"书签": "ブックマーク", "阅读": "リーダー", "条目": "エントリー", "重新开始": "再開",
             "旅程": "旅の記録", "货物": "輸送品", "风筝": "たこ揚げ"}
    e.mock_replies.update(words)
    e.PAGES["/stacked-nav"] = """<!doctype html><html lang=zh><meta charset=utf-8>
    <style>body{margin:28px}section{position:relative;width:240px;margin:10px;display:flex}
      button{box-sizing:border-box;width:222px;height:42px;font:16px sans-serif;text-align:left;padding:0 12px;
        color:#111;background:transparent;border:0}
      aside{position:absolute;inset:0;width:222px;background:#dfeafa;z-index:0;pointer-events:none}
      #first,#second{z-index:1}#wrapped span{position:relative;z-index:1}
      #under{transform:translateX(0)}#inside{position:relative;z-index:10}
      #cover{position:fixed;z-index:5;inset:0;background:#ddd;pointer-events:none;display:none}
    </style>
    <section role=tablist><button role=tab id=first>书签</button><aside></aside></section>
    <section role=tablist style="display:grid"><button role=tab id=second>阅读</button><aside></aside></section>
    <section role=tablist><button role=tab id=wrapped><span>条目</span></button><aside></aside></section>
    <section role=tablist id=under><button role=tab id=inside>重新开始</button></section>
    <nav><x-ctrl id=custom>旅程</x-ctrl><x-ctrl id=structured><span>货物</span></x-ctrl></nav>
    <main><nav><button id=local>风筝</button></nav></main><div id=cover></div>
    <script>window.clicked=[]
    for(const h of [custom,structured]){
      h.style.display='block'
      h.attachShadow({mode:'open'}).innerHTML='<button style="padding-left:12px;text-align:left;border:none;font:16px sans-serif;height:42px;width:222px"><slot></slot></button>'
      const title=h.textContent
      h.shadowRoot.querySelector('button').addEventListener('click',()=>clicked.push(h.textContent===title))
    }</script>"""
    t = env.open("/stacked-nav", 865, 565)
    t.mouse.move(755, 495)
    env.set_active(t, True)
    t.wait_for_timeout(1120)
    for mode in ["translationOnly", "bilingual"]:
        env.patch(displayMode=mode)
        t.wait_for_timeout(350)
        rows = projected(env, t)
        for key, label in [("first", "书签"), ("second", "阅读"), ("wrapped", "条目"), ("inside", "重新开始")]:
            row = find(rows, words[label])
            e.check(mode + " 激活底纹上方标签 " + key, bool(row and fits(row, box(t, "#" + key))))
        for key, text in [("custom", "旅程"), ("structured", "货物")]:
            selector = "#" + key + " button"
            row = find(rows, words[text])
            t.locator(selector).click()
            e.check(mode + " 插槽投射按钮保留文案点击 " + key, t.evaluate("clicked.pop()===true"))
            e.check(mode + " 插槽译名仍在按钮中 " + key, bool(row and fits(row, box(t, selector))))
        e.check(mode + " 正文内的普通工具栏仍正常翻译", "たこ揚げ" in t.locator("#local").text_content())
        t.mouse.move(755, 495)
        t.evaluate("cover.style.display='block'")
        for css in ["transform:translateX(0)", "opacity:.99", "isolation:isolate", "filter:brightness(1)"]:
            t.evaluate("v=>under.style.cssText='transform:none;'+v", css)
            t.wait_for_timeout(155)
            e.check(mode + " 内层高层级标签不穿透外部遮罩 " + css, not projected(env, t))
        t.evaluate("cover.style.display='none';under.style.cssText=''")
        t.wait_for_timeout(180)
        e.check(mode + " 遮罩移除后标签恢复", bool(find(projected(env, t), "再開")))
    env.set_active(t, False)
    t.close()


if __name__ == "__main__":
    with local_browser(Path(e.EXT)) as env:
        basic(env)
        dynamic(env)
        containers(env)
        moving_and_clipped(env)
        overlap_and_visibility(env)
        inline_actions(env)
        ownership(env)
        toolbar(env)
        late_motion(env)
        popup_layers(env)
        tab_decorations(env)
        shadow_selection(env)
        revealed_articles(env)
        stacked_tabs_and_projected_controls(env)
    print(f"{sum(e.results)}/{len(e.results)} 通过")
    sys.exit(0 if all(e.results) else 1)
