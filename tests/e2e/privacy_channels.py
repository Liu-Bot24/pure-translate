"""Verify data minimization at the local model endpoint with synthetic markers.

python -B tests/e2e/privacy_channels.py .output/chrome-mv3
The test server records only marker names, never user text or credentials.
"""

import json
import re
import sys
import threading
import time
from pathlib import Path

import run_e2e as e
from local_browser import local_browser

calls = []
release = threading.Event()
release.set()


class Recorder(e.Model):
    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        system, user = [message["content"] for message in data["messages"][:2]]
        reading = system.startswith("You prepare briefs")

        def tags(value):
            return set(re.findall(r"[A-Z][A-Za-z0-9]+Probe", value))

        calls.append(("read" if reading else "translate", tags(user), tags(system)))
        release.wait(6)
        summary = "FirstSummaryProbe" if "FirstAccountProbe" in user else "Ordinary reading"
        answer = (
            {"summary": summary, "terms": [], "domain": "general"}
            if reading
            else ["测试文本" for _ in json.loads(user)]
        )
        raw = json.dumps({"choices": [{"message": {"content": json.dumps(answer)}}]}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


def found(mark):
    return set().union(*(user | system for _, user, system in calls[mark:]))


def configure(env, smart=False, include="", exclude="", **overrides):
    rules = (
        []
        if not include and not exclude
        else [
            {
                "id": "case",
                "name": "scope",
                "enabled": True,
                "action": "inherit",
                "matches": ["127.0.0.1"],
                "overrides": {},
                "include": include,
                "exclude": exclude,
                "css": "",
                "hideFloating": False,
            }
        ]
    )
    env.settings(
        displayMode="translationOnly",
        smartContext={"enabled": smart, "maxChars": 4000, "neighbours": 2},
        rules=rules,
        translateTitle=False,
        **overrides,
    )


def wait_for(page, test, seconds=5):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if test():
            return True
        page.wait_for_timeout(60)
    return test()


def pick(page, target):
    page.eval_on_selector(
        target,
        """el => {
        const range=new Range(); range.selectNodeContents(el.firstChild);
        getSelection().removeAllRanges(); getSelection().addRange(range);
    }""",
    )


def queue_checks(env, size):
    configure(env, providers=[dict(env.settings_dict()["providers"][0], concurrency=1, maxItems=size)])
    names = ["First", "Other", "Late", "Eligible", "Final"]
    names = [name + str(size) + "Probe" for name in names]
    path = "/queued" + str(size)
    e.PAGES[path] = (
        "<!doctype html><title>ExtraTitleProbe</title><main>"
        + "".join(f'<p id="p{i}">{word}</p>' for i, word in enumerate(names))
        + "</main>"
    )
    page = env.open(path)
    mark = len(calls)
    release.clear()
    try:
        env.set_active(page, True)
        assert wait_for(page, lambda: names[0] in found(mark))
        page.wait_for_timeout(280)
        e.check(f"并发 1，批量 {size}，第二批尚在限速队列", len(calls) - mark == 1 and names[2] not in found(mark))
        page.evaluate("p2.setAttribute('translate','no')")
        page.wait_for_timeout(520)
    finally:
        release.set()
    wait_for(page, lambda: names[-1] in found(mark))
    page.wait_for_timeout(950)
    result = found(mark)
    e.check(f"批量 {size}，后台实际发出前撤回已禁译段落", names[2] not in result)
    e.check(
        f"批量 {size}，同批及后续允许的段落仍能翻译",
        set(names) - {names[2]} <= result and page.locator("#p3").text_content() == "测试文本",
    )
    e.check(f"批量 {size}，智能上下文和标题均关闭时不夹带网页标题", "ExtraTitleProbe" not in result)
    e.check(
        f"批量 {size}，停止前不重复发送已完成的段落",
        all(sum(word in words for _, words, _ in calls[mark:]) <= 1 for word in names),
    )
    env.set_active(page, False)
    page.close()


def selections(env):
    configure(env, include=".allowed", exclude=".blocked", selectionMode="auto")
    cases = [
        (
            "public",
            (
                "<p><span id=pick>WordProbe</span> NearbyProbe <i hidden>HiddenProbe</i> "
                "<i class=blocked>ExcludedProbe</i> <span translate=no>OptOutProbe</span></p>"
            ),
            {"WordProbe"},
        ),
        ("editor", "<div contenteditable=true><p><span id=pick>ChosenProbe</span> DraftProbe</p></div>", set()),
        ("blocked", "<div class=blocked><p id=pick>ForbiddenProbe</p></div>", set()),
        ("changed", "<p><span id=pick>RevokedProbe</span></p>", set()),
        ("synthetic", "<p><span id=pick>ArtificialProbe</span></p>", set()),
        ("otp", "<input autocomplete=one-time-code value=OneTimeProbe id=pick>", set()),
        ("field", "<input id=pick value=InputProbe>", set()),
        ("password", "<input id=pick type=password value=PasswordProbe>", set()),
    ]
    for name, html, expected in cases:
        mark = len(calls)
        path = "/auto-" + name
        e.PAGES[path] = "<!doctype html><title>PrivateTitleProbe</title><main class=allowed>" + html + "</main>"
        t = env.open(path)
        t.wait_for_timeout(270)
        if name in ("field", "password", "otp"):
            t.locator("#pick").focus()
            t.keyboard.press("Control+a")
        else:
            if name == "editor":
                t.locator("[contenteditable]").focus()
            pick(t, "#pick")
            if name == "synthetic":
                t.evaluate("window.dispatchEvent(new MouseEvent('mouseup',{button:0,bubbles:true}))")
            else:
                t.keyboard.press("Shift")
            if name == "changed":
                t.wait_for_timeout(120)
                t.locator("#pick").evaluate("n=>n.setAttribute('translate','no')")
        t.wait_for_timeout(850)
        e.check(f"自动划词边界 {name}", found(mark) == expected, ",".join(sorted(found(mark))))
        t.close()


def explicit(env):
    configure(env, smart=True, include=".chosen", exclude=".avoid", selectionMode="off")
    e.PAGES["/manual"] = """<!doctype html><title>OtherTitleProbe</title><main class=chosen>
        <div contenteditable=true><p id=editable><span id=part>SelectedDraftProbe</span> RestOfDraftProbe</p></div>
        <input id=one autocomplete=one-time-code value=CodeProbe>
        <input id=plain value="SelectedInputProbe UnselectedProbe">
        <input id=mixed type=password value=SecureProbe>
        <section class=avoid><p id=ignored>IgnoreThisProbe</p></section>
        <div id=notrans translate=no><p id=other>BlockedTextProbe</p></div>
        <p id=keep>AllowedParagraphProbe</p></main>"""
    t = env.open("/manual")
    t.wait_for_timeout(280)
    for key, allowed in [
        ("part", {"SelectedDraftProbe"}),
        ("plain", {"SelectedInputProbe"}),
        ("one", set()),
        ("mixed", set()),
        ("ignored", set()),
        ("other", set()),
        ("keep", {"AllowedParagraphProbe"}),
    ]:
        t.keyboard.press("Escape")
        mark = len(calls)
        if key in ("plain", "one", "mixed"):
            t.locator("#" + key).focus()
            t.locator("#" + key).evaluate("n=>n.setSelectionRange(0,n.value.split(' ')[0].length)")
        else:
            t.evaluate("document.activeElement?.blur()")
            if key == "part":
                t.locator("[contenteditable]").focus()
            pick(t, "#" + key)
        env.command("translate-selection", t)
        t.wait_for_timeout(750)
        e.check("明确请求的选区及周边 " + key, found(mark) == allowed, ",".join(sorted(found(mark))))
    t.close()


def inputs_and_menus(env):
    configure(env, smart=True, exclude=".blocked", selectionMode="auto")
    e.PAGES["/editing"] = """<!doctype html><title>EditingTitleProbe</title><main>
      <input id=otp autocomplete="section-new one-time-code" value=OtpFieldProbe>
      <input id=cc autocomplete="billing cc-number" value=CardFieldProbe>
      <input id=masked style="-webkit-text-security:disc" value=MaskFieldProbe>
      <input id=private autocomplete=current-password value=SecretFieldProbe>
      <input id=blocked class=blocked value=HiddenFieldProbe>
      <input id=pass type=password value=PassFieldProbe>
      <input id=zero style="font-size:0" value=InvisibleFieldProbe>
      <input id=clearink style="color:transparent" value=ClearFieldProbe>
      <textarea id=clearfill style="-webkit-text-fill-color:transparent">EmptyFillProbe</textarea>
      <div id=filtered contenteditable=true style="filter:opacity(0)">FullyFilteredProbe</div>
      <textarea id=cut style="position:absolute;clip:rect(0,0,0,0)">ClippedFieldProbe</textarea>
      <div id=part contenteditable=true>DraftStartProbe<span style="font-size:0">HiddenRunProbe</span>DraftEndProbe</div>
      <input id=good value=OrdinaryFieldProbe>
      <input id=delayed value=DelayedFieldProbe>
      <div contenteditable=true id=mixed>OrdinaryProbe<span hidden>ConcealedPartProbe</span>FinalPartProbe</div>
      <div contenteditable=true id=editor>EditorProbe</div>
      <div id=never translate=no>SuppressedMenuProbe</div>
      <p>OtherBodyProbe</p></main>"""
    t = env.open("/editing")
    t.wait_for_timeout(280)
    for key in ["otp", "cc", "masked", "private", "blocked", "pass", "mixed", "zero", "cut", "part",
                "clearink", "clearfill", "filtered"]:
        mark = len(calls)
        t.locator("#" + key).focus()
        t.keyboard.press("End")
        t.keyboard.press("Alt+Backquote")
        t.wait_for_timeout(280)
        e.check(f"输入翻译跳过受保护字段或混合段落 {key}", found(mark) == set())
    mark = len(calls)
    t.locator("#good").focus()
    t.evaluate("""good.dispatchEvent(new KeyboardEvent('keydown',
        {key:String.fromCharCode(96),code:'Backquote',bubbles:true,altKey:true,cancelable:true}))""")
    t.wait_for_timeout(380)
    e.check("网页脚本派发的快捷键不能翻译输入框", not found(mark))
    t.keyboard.press("Alt+Backquote")
    changed = wait_for(t, lambda: t.locator("#good").input_value() == "测试文本")
    e.check("真实快捷键仍能翻译普通输入框，未附网址标题及正文", changed and found(mark) == {"OrdinaryFieldProbe"})
    mark = len(calls)
    t.locator("#editor").focus()
    t.keyboard.press("Control+a")
    t.wait_for_timeout(600)
    e.check(
        "编辑器全选只出现手动翻译按钮", not found(mark) and t.locator("pt-overlay .bar .translate").count() == 1
    )
    t.evaluate(
        """()=>{ for(const h of document.querySelectorAll('pt-overlay')) h.shadowRoot.querySelector('.bar .translate')?.click() }"""
    )
    t.wait_for_timeout(370)
    e.check("页面触发浮窗按钮不能代替手动点击", not found(mark))
    if t.locator("pt-overlay .bar .translate").count():
        t.locator("pt-overlay .bar .translate").click()
    wait_for(t, lambda: "EditorProbe" in found(mark), 1.4)
    e.check("主动点击按钮仍可翻译所选编辑区文字", found(mark) == {"EditorProbe"})
    t.keyboard.press("Escape")
    t.evaluate("document.activeElement?.blur();getSelection().removeAllRanges()")
    mark = len(calls)
    env.menu_click("pure-translate-selection", t, "StaleMenuProbe")
    t.wait_for_timeout(370)
    pick(t, "#never")
    env.menu_click("pure-translate-selection", t, "SuppressedMenuProbe")
    t.wait_for_timeout(410)
    e.check("右键菜单不能用旧字符串绕过当前选区或禁译属性", not found(mark))
    t.close()


def context_boundaries(env):
    configure(env, smart=True, skipLangs=["de"])
    name = "/disclosure"
    template = """<!doctype html><title>TitleProbe</title>
    <meta name=description content=MetaProbe><style>x-item{display:block}</style><main>
    <p id=ok>OpeningProbe</p>
    <p lang=de>SkippedLangProbe</p>
    <p style="content-visibility:hidden">ConcealedCssProbe</p>
    <p style="position:absolute;clip:rect(1px,1px,1px,1px)">EmptyClipProbe</p>
    <div style="clip-path:inset(50%)">InsetConcealProbe</div>
    <p style="font-size:0">NoVisibleFontProbe<span style="font-size:16px">VisibleFontProbe</span></p>
    <x-item><template shadowrootmode=open><slot style="font-size:0"></slot></template>ConcealedSlotTextProbe</x-item>
    <x-item><template shadowrootmode=open><div style="font-size:0"><slot></slot></div></template>ConcealedWrapProbe</x-item>
    <x-item style="font-size:0"><template shadowrootmode=open><slot style="font-size:18px"></slot></template>RestoredSlotFontProbe</x-item>
    <x-item><template shadowrootmode=open><slot style="font-size:0"></slot></template>
        ConcealedSiblingProbe <span style="font-size:17px">VisibleProjectedChildProbe</span>
    </x-item>
    <p style="display:block" hidden>OverriddenHiddenProbe</p>
    <div role=TEXTBOX>RoleCaseProbe</div>
    <div id=sh><span slot=first>SlotHiddenProbe</span><span slot=second>SlotDraftProbe</span>
        <span slot=third>SlotCodeProbe</span><span slot=fourth>SlotSafeProbe</span></div>
    <script>sh.attachShadow({mode:'open'}).innerHTML=
      '<slot name=first style="display:none"></slot><div contenteditable=true><slot name=second></slot></div>'+
      '<pre><slot name=third></slot></pre><p><slot name=fourth></slot></p>';</script>"""
    body = "".join(f"<p>{i} {line}</p>" for i, line in enumerate(e.ASTRO * 2))
    e.PAGES[name] = template + body + "</main>"
    page = env.open(name, 1360, 2000)
    mark = len(calls)
    env.set_active(page, True)
    page.wait_for_timeout(2100)
    seen = found(mark)
    permitted = {"OpeningProbe", "SlotSafeProbe", "VisibleFontProbe", "RestoredSlotFontProbe", "VisibleProjectedChildProbe"}
    e.check("投影文字依据插槽的实际字号，保留自行恢复字号的子元素",
            {"RestoredSlotFontProbe","VisibleProjectedChildProbe"} <= seen and
            not {"ConcealedSlotTextProbe","ConcealedWrapProbe","ConcealedSiblingProbe"}.intersection(seen))
    e.check(
        "读页和正文会处理普通文字、可见插槽",
        permitted <= seen and any(kind == "read" for kind, *_ in calls[mark:]),
    )
    e.check(
        "读页、正文和前文排除隐藏、跳过语言、嵌套插槽及元数据",
        not (seen - permitted),
        ",".join(sorted(seen - permitted)),
    )
    env.set_active(page, False)
    page.close()
    for field in ["include", "exclude"]:
        configure(env, smart=True, **{field: ":unknown-invalid-scope"})
        private = "/invalid-" + field
        e.PAGES[private] = (
            "<!doctype html><title>MaskedTitleProbe</title><main><p>InvalidRuleProbe</p>" + body + "</main>"
        )
        t = env.open(private)
        mark = len(calls)
        env.set_active(t, True)
        t.wait_for_timeout(650)
        e.check("无法解析的已存范围不扩大读取区域 " + field, not calls[mark:])
        t.close()


def cached_excerpts(env):
    configure(env, smart=True)
    name = "/same-address"
    common = "<!doctype html><main>" + "".join(f"<p>{line}</p>" for line in e.ASTRO[:4])
    # Same address, same opening, different ending inside the actual excerpt.
    for suffix in ("First", "Second"):
        e.PAGES[name] = (
            common
            + "".join(f"<p>{suffix}AccountProbe {i} {line}</p>" for i, line in enumerate(e.ASTRO * 2))
            + "</main>"
        )
        t = env.open(name, 1430, 2100)
        mark = len(calls)
        env.set_active(t, True)
        t.wait_for_timeout(1700)
        read_tags = set().union(*(u for k, u, _ in calls[mark:] if k == "read"))
        seen = found(mark)
        expected = suffix + "AccountProbe"
        e.check(
            "同地址相同前缀仅复用同一份允许的摘录 " + suffix,
            expected in read_tags
            and ("FirstSummaryProbe" in seen if suffix == "First" else "FirstSummaryProbe" not in seen),
        )
        t.close()


def surrounding(env):
    configure(env, smart=True, selectionMode="auto")
    e.PAGES["/words"] = """<!doctype html><title>PrivateNameProbe</title><main><p>
    <span id=word>AllowedWordProbe</span> <b>SurroundingProbe</b>
    <span hidden>SecretHintProbe</span><span translate=no>BlockedHintProbe</span>
    <span contenteditable=true>DraftHintProbe</span><code>CodeHintProbe</code>
    </p></main>"""
    t = env.open("/words")
    mark = len(calls)
    t.wait_for_timeout(250)
    pick(t, "#word")
    t.keyboard.press("Shift")
    wait_for(t, lambda: "AllowedWordProbe" in found(mark), 1.7)
    e.check(
        "智能划词保留允许的语境，排除代码、草稿、隐藏和禁译段落",
        found(mark) == {"AllowedWordProbe", "SurroundingProbe"},
        ",".join(sorted(found(mark))),
    )
    t.close()


def changed_rules(env):
    # No page translation is running, so automatic selection and the input
    # shortcut must pick up the new path's rules without relying on a scan.
    rules = [
        {
            "id": "path",
            "name": "sensitive",
            "enabled": True,
            "action": "inherit",
            "matches": ["127.0.0.1/restricted"],
            "overrides": {},
            "include": "",
            "exclude": ".restricted",
            "css": "",
            "hideFloating": False,
        }
    ]
    env.settings(
        displayMode="translationOnly",
        translateTitle=False,
        selectionMode="auto",
        rules=rules,
        smartContext={"enabled": False},
    )
    e.PAGES["/from"] = """<!doctype html><main><div class=restricted>
    <input id=wait value=PathInputProbe><p id=word>PathWordProbe</p></div>
    <p id=open>PathOutsideProbe</p></main>"""
    t = env.open("/from")
    t.wait_for_timeout(300)
    mark = len(calls)
    t.evaluate("history.pushState({},'', '/restricted')")
    pick(t, "#word")
    t.keyboard.press("Shift")
    t.wait_for_timeout(830)
    t.keyboard.press("Escape")
    t.locator("#wait").focus()
    t.keyboard.press("Alt+Backquote")
    t.wait_for_timeout(450)
    e.check("未开全页翻译就换路由，划词与输入也服从新规则", not found(mark), ",".join(sorted(found(mark))))
    t.evaluate("document.activeElement?.blur()")
    pick(t, "#open")
    t.keyboard.press("Shift")
    wait_for(t, lambda: "PathOutsideProbe" in found(mark), 1.5)
    e.check("新路由排除区外的普通选区照常翻译", "PathOutsideProbe" in found(mark))
    t.close()


def late_actions(env):
    provider = dict(env.settings_dict()["providers"][0], concurrency=1, maxItems=1)
    configure(env, providers=[provider], selectionMode="auto")
    e.PAGES["/later"] = """<!doctype html><main>
       <p id=busy>HoldPageProbe</p><p id=selection>AutoLateProbe</p>
       <input id=field value=LateInputProbe>
       <input id=field2 value=SecondFieldProbe></main>"""
    t = env.open("/later")
    t.wait_for_timeout(300)
    mark = len(calls)
    release.clear()
    try:
        pick(t, "#busy")
        env.command("translate-selection", t)
        assert wait_for(t, lambda: "HoldPageProbe" in found(mark))
        t.evaluate("getSelection().removeAllRanges()")
        t.keyboard.press("Escape")
        pick(t, "#selection")
        t.keyboard.press("Shift")
        t.wait_for_timeout(780)
        t.locator("#selection").evaluate("n=>n.setAttribute('translate','no')")
        t.locator("#field").focus()
        t.keyboard.press("Alt+Backquote")
        t.wait_for_timeout(400)
        t.locator("#field").evaluate("n=>n.setAttribute('autocomplete','one-time-code')")
        e.check(
            "划词和输入翻译确实在等待首个网络请求",
            len(calls) == mark + 1
            and t.locator("pt-overlay .card").count() == 1
            and t.locator("pt-overlay .toast").count() == 1,
        )
    finally:
        release.set()
    t.wait_for_timeout(980)
    e.check(
        "后台排队后改变权限，不再发送选区及输入框",
        found(mark) == {"HoldPageProbe"} and t.locator("#field").input_value() == "LateInputProbe",
        ",".join(sorted(found(mark))),
    )
    t.keyboard.press("Escape")
    t.locator("#field2").focus()
    t.keyboard.press("Alt+Backquote")
    e.check(
        "取消旧请求不阻塞新的普通输入翻译",
        wait_for(t, lambda: t.locator("#field2").input_value() == "测试文本", 2),
    )
    t.close()


def revoke_context(env):
    configure(env, smart=True, providers=[dict(env.settings_dict()["providers"][0], concurrency=1, maxItems=3)])
    e.PAGES["/drop"] = (
        """<!doctype html><main><p id=intro>FirstAccountProbe</p>"""
        + "".join(f"<p>Remaining{i}Probe {line}</p>" for i, line in enumerate(e.ASTRO * 2))
        + "</main>"
    )
    t = env.open("/drop", 1260, 2140)
    mark = len(calls)
    release.clear()
    try:
        env.set_active(t, True)
        assert wait_for(t, lambda: any(k == "read" and "FirstAccountProbe" in u for k, u, _ in calls[mark:]))
        t.evaluate("intro.setAttribute('translate','no')")
        t.wait_for_timeout(500)
    finally:
        release.set()
    wait_for(t, lambda: any(k == "translate" for k, *_ in calls[mark:]))
    t.wait_for_timeout(1300)
    after = set().union(*(u | s for k, u, s in calls[mark:] if k == "translate"))
    e.check(
        "摘要返回前撤回原文，后续批次不携带旧摘要、原文或前文",
        "FirstAccountProbe" not in after and "FirstSummaryProbe" not in after,
    )
    e.check("撤回摘要后其余正文继续完成", "Remaining0Probe" in after and len(after) >= 5)
    t.close()


def embedded(env):
    port = e.serve(e.Site)
    other = f"http://127.0.0.1:{port}"
    configure(env, smart=True, exclude=".skip")
    cases = {
        "Allowed": "",
        "Excluded": "class=skip",
        "Faded": 'style="opacity:0"',
        "Aria": "aria-hidden=true",
        "Hidden": 'hidden style="display:block"',
        "OptOut": "translate=no",
        "Draft": "contenteditable=true",
        "Inert": "inert",
    }
    for origin, base in [("Local", ""), ("Other", other)]:
        name = "/outer-" + origin
        e.PAGES[name] = (
            "<!doctype html><main>"
            + "".join(
                f'<div {attrs}><iframe width=528 height=150 src="{base}/{tag}{origin}"></iframe></div>'
                for tag, attrs in cases.items()
            )
            + "</main>"
        )
        for tag in cases:
            e.PAGES["/" + tag + origin] = f"<!doctype html><main><p>{tag}{origin}FrameProbe</p></main>"
        mark = len(calls)
        t = env.open(name, 1294, 1650)
        t.wait_for_timeout(350)
        env.set_active(t, True)
        t.wait_for_timeout(1800)
        allowed = {"Allowed" + origin + "FrameProbe"}
        seen = found(mark)
        e.check(
            "允许的内嵌页面仍有译文 " + origin,
            allowed <= seen and t.frames[1].locator("p").text_content() == "测试文本",
        )
        e.check("受保护的外层会阻止内嵌页面发送 " + origin, not (seen - allowed), ",".join(sorted(seen - allowed)))
        e.check(
            "受保护的框架不插入重试或等待提示 " + origin,
            all(frame.locator("pttranslation").count() == 0 for frame in t.frames[2:]),
        )
        t.close()
    e.PAGES["/tree"] = f"""<!doctype html><main>
      <iframe width=540 height=340 src="{other}/middle"></iframe>
      <div translate=no><iframe width=540 height=340 src="{other}/blocked-middle"></iframe></div></main>"""
    for name in ("middle", "blocked-middle"):
        tag = "Deep" if name == "middle" else "BlockedDeep"
        e.PAGES["/" + name] = f"""<!doctype html><iframe width=480 height=125 src="{env.base}/{tag}"></iframe>
          <section class=skip><iframe width=480 height=125 src="{env.base}/skip-{tag}"></iframe></section>"""
        e.PAGES["/" + tag] = f"<!doctype html><main><p>{tag}Probe</p></main>"
        e.PAGES["/skip-" + tag] = f"<!doctype html><main><p>Ignored{tag}Probe</p></main>"
    mark = len(calls)
    t = env.open("/tree", 1366, 1536)
    t.wait_for_timeout(500)
    env.set_active(t, True)
    t.wait_for_timeout(1900)
    e.check(
        "多层跨来源内嵌页面必须通过每一层祖先检查", found(mark) == {"DeepProbe"}, ",".join(sorted(found(mark)))
    )
    t.close()


def document_controls(env):
    for tag, attr in [("html", "translate=no"), ("body", "class=notranslate")]:
        key = tag.capitalize()
        env.settings(
            alwaysSites=["127.0.0.1"],
            selectionMode="auto",
            rules=[],
            translateTitle=True,
            displayMode="translationOnly",
            smartContext={"enabled": True, "maxChars": 4000, "neighbours": 2},
        )
        name = "/root-" + tag
        e.PAGES[name] = (
            f"<!doctype html><{tag} {attr}><title>GlobalTitleProbe</title><main>"
            f"<p id=word>{key}DocumentProbe</p><p translate=no>OptOutSectionProbe</p>"
            + "".join(f"<p>{key} {i} {line}</p>" for i, line in enumerate(e.ASTRO * 2))
            + "</main>"
        )
        mark = len(calls)
        t = env.open(name, 1340, 1700)
        t.wait_for_timeout(550)
        pick(t, "#word")
        t.keyboard.press("Shift")
        t.wait_for_timeout(900)
        e.check(f"{tag} 整页禁译时不自动读页、翻译或发送选区", len(calls) == mark)
        t.keyboard.press("Escape")
        t.evaluate("getSelection().removeAllRanges()")
        mark = len(calls)
        env.set_active(t, True)
        t.wait_for_timeout(1450)
        e.check(
            f"{tag} 明确要求翻译时只处理允许的正文，不附前文、摘要、标题或嵌套禁译区",
            found(mark) == {key + "DocumentProbe"} and all(k == "translate" and not s for k, _, s in calls[mark:]),
        )
        t.close()
    env.settings(translateTitle=True, rules=[], smartContext={"enabled": False})
    e.PAGES["/private-heading"] = (
        "<!doctype html><title translate=no>HiddenTabProbe</title><main><p>BodyHeadingProbe</p></main>"
    )
    mark = len(calls)
    t = env.open("/private-heading")
    env.set_active(t, True)
    t.wait_for_timeout(1500)
    e.check("启用标签页标题翻译也跳过明确禁译的标题", found(mark) == {"BodyHeadingProbe"})
    t.close()


def language_scope(env):
    configure(env, smart=True, skipLangs=["en"], targetLang="ja", selectionMode="auto")
    english = (
        "A row of ordinary houses stands across from a small library, where each evening "
        "the staff gather to prepare new reading materials for children who live nearby. "
    )
    e.PAGES["/language-scope"] = (
        "<!doctype html><main><p id=skip>LanguagePrivateProbe "
        + english * 3
        + "</p>"
        + "".join(
            f"<p>OtherLanguage{i}Probe "
            + "自行车站旁边的清晨集市开张了，街道两边摆满了人们整理好的蔬菜和水果，游客路过时纷纷停下脚步。" * 3
            + "</p>"
            for i in range(13)
        )
        + "</main>"
    )
    t = env.open("/language-scope", 1300, 2020)
    mark = len(calls)
    env.set_active(t, True)
    t.wait_for_timeout(2200)
    seen = found(mark)
    e.check(
        "自动识别出的跳过语言不出现在正文、摘要或前文",
        t.locator("#skip").text_content().startswith("LanguagePrivateProbe")
        and "LanguagePrivateProbe" not in seen,
    )
    e.check(
        "语言筛选后仍能用符合要求的其他段落准备摘要并翻译",
        any(kind == "read" and "OtherLanguage0Probe" in terms for kind, terms, _ in calls[mark:])
        and any(kind == "translate" and "OtherLanguage0Probe" in terms for kind, terms, _ in calls[mark:]),
    )
    t.close()


def frame_withdrawal(env):
    port = e.serve(e.Site)
    for extra in (False, True):
        configure(
            env,
            smart=False,
            exclude=".strict",
            providers=[dict(env.settings_dict()["providers"][0], concurrency=1, maxItems=1)],
        )
        prefix = "Queued" if extra else "Only"
        e.PAGES["/gated"] = (
            f'<!doctype html><main><div id=host><iframe width=570 height=370 src="http://127.0.0.1:{port}/read-more"></iframe></div></main>'
        )
        label = prefix + "FrameProbe"
        e.PAGES["/read-more"] = (
            f"<!doctype html><main><p>{label}</p>"
            + ("<p>NextFrameProbe</p><p>OtherFrameProbe</p>" if extra else "")
            + "</main>"
        )
        page = env.open("/gated")
        page.wait_for_timeout(470)
        mark = len(calls)
        release.clear()
        try:
            env.set_active(page, True)
            assert wait_for(page, lambda label=label, mark=mark: label in found(mark))
            page.wait_for_timeout(510)
            page.frames[1].evaluate("""()=>{window.writes=0;new MutationObserver(rs=>writes+=rs.length)
                .observe(document.querySelector('main'),{childList:true,subtree:true,characterData:true});}""")
            page.evaluate("host.className='strict'")
            page.wait_for_timeout(280)
        finally:
            release.set()
        page.wait_for_timeout(900)
        frame = page.frames[1]
        e.check(
            f"外层在等待期间变成排除区，不写回旧译文 {prefix}",
            frame.evaluate("!writes")
            and frame.locator("p").first.text_content() == label
            and not frame.locator("pttranslation").count(),
        )
        e.check(f"外层撤回后不发后续请求 {prefix}", found(mark) == {label})
        page.close()


def frame_ranges(env):
    """The outer frame must allow a passage even if a child independently matches the selector."""
    port = e.serve(e.Site)
    for prefix, origin in [("Local", ""), ("Other", f"http://127.0.0.1:{port}")]:
        configure(env, smart=True, include=".allowed", range="main")
        path = "/embed-range-" + prefix
        pieces = []
        for name, tag, attrs in [
            ("Body", "main", "class=allowed"),
            ("Menu", "nav", "class=allowed"),
            ("Rail", "div", "class=outside"),
            ("Locked", "div", "translate=no class=allowed"),
        ]:
            key = name + prefix
            child = f"/range-{key}"
            e.PAGES[child] = (
                f'<!doctype html><main class=allowed><p id=text>Field notes for {key}ChildProbe</p>'
                f'<p class=other>{key}UnrelatedProbe</p></main>'
            )
            pieces.append(
                f'<{tag} {attrs}><p>Field notes for {key}HostProbe</p>'
                f'<iframe id={name} width=540 height=145 src="{origin}{child}"></iframe></{tag}>'
            )
        e.PAGES[path] = "<!doctype html>" + "".join(pieces)
        t = env.open(path, 1200, 1200)
        t.wait_for_timeout(320)
        mark = len(calls)
        env.set_active(t, True)
        t.wait_for_timeout(1810)
        seen = found(mark)
        e.check(prefix + " 正文嵌入内容与父页面均可翻译",
                {"Body" + prefix + part + "Probe" for part in ["Child", "Host"]} <= seen)
        for name in ["Menu", "Rail", "Locked"]:
            e.check(prefix + " 跳过受限外层内的网页及摘要 " + name,
                    not any(word.startswith(name + prefix) for word in seen))
        mark = len(calls)
        env.patch(range="all")
        t.wait_for_timeout(1650)
        e.check(prefix + " 放宽范围后导航内嵌页面恢复",
                "Menu" + prefix + "ChildProbe" in found(mark) or
                t.frame_locator("#Menu").locator("#text").inner_text() == "测试文本")
        e.check(prefix + " 整页仍然遵守只翻译指定区域",
                not any(word.startswith(("Rail" + prefix, "Locked" + prefix)) for word in found(mark)))
        env.patch(range="main")
        t.wait_for_timeout(1200)
        e.check(prefix + " 收窄范围后恢复内嵌导航原文",
                "Menu" + prefix + "ChildProbe" in t.frame_locator("#Menu").locator("#text").inner_text())
        env.set_active(t, False)
        t.close()

    # A direct request may cross the body-only preference but not the user's site selector.
    configure(env, include=".allowed", range="main", selectionMode="manual")
    e.PAGES["/picked-frame"] = """<!doctype html>
       <nav class=allowed><iframe width=500 height=160 src="/picked-menu"></iframe></nav>
       <div><iframe width=500 height=160 src="/picked-rail"></iframe></div>"""
    for part in ["Menu", "Rail"]:
        e.PAGES["/picked-" + part.lower()] = (
            f'<!doctype html><main class=allowed><p id=pick>Footnote {part}ExplicitProbe</p></main>'
        )
    t = env.open("/picked-frame", 900, 640)
    t.wait_for_timeout(420)
    for idx, label in [(1, "Menu"), (2, "Rail")]:
        mark = len(calls)
        child = t.frames[idx]
        child.locator("#pick").click()
        pick(child, "#pick")
        env.command("translate-selection", t)
        t.wait_for_timeout(880)
        e.check("主动选段可以跨导航偏好但遵守区域限定 " + label,
                found(mark) == ({"MenuExplicitProbe"} if idx == 1 else set()))
    t.close()


def mixed_selections(env):
    configure(env, selectionMode="auto", exclude=".unlisted")
    for kind, component, editable in [("Open", "open", ""), ("Closed", "closed", ""), ("Editor", "open", "contenteditable")]:
        path = "/component-" + kind
        e.PAGES[path] = f"""<!doctype html><main><p>{kind}FrontProbe</p><x-hint id=middle></x-hint>
           <p>{kind}BackProbe</p></main><script>middle.attachShadow({{mode:'{component}'}}).innerHTML=
           '<div class=unlisted translate=no {editable}>{kind}KeepProbe</div>'</script>"""
        t = env.open(path)
        t.wait_for_timeout(240)
        mark = len(calls)
        t.keyboard.press("Control+a")
        t.wait_for_timeout(860)
        e.check(kind + " 跨组件全选不夹带禁译文字",
                kind + "KeepProbe" not in found(mark))
        t.close()
    for kind, extra, permitted in [
        ("Hidden", "<i hidden>ConcealedProbe</i>", True),
        ("Code", "<code>CodePartProbe</code>", True),
        ("Icon", "<span aria-hidden=true>BadgeProbe</span>", True),
        ("Private", "<span translate=no>OptOutProbe</span>", False),
        ("Blocked", "<b class=unlisted>ExcludedProbe</b>", False),
        ("Draft", "<span contenteditable=true>EditorPartProbe</span>", False),
    ]:
        configure(env, selectionMode="auto", exclude=".unlisted")
        path = "/mixed-pick-" + kind
        e.PAGES[path] = f"""<!doctype html><main><p id=phrase>{kind}StartProbe study the trail
           {extra} before you set out {kind}EndProbe.</p></main>"""
        t = env.open(path)
        t.wait_for_timeout(240)
        mark = len(calls)
        t.evaluate("getSelection().selectAllChildren(phrase)")
        t.keyboard.press("Shift")
        t.wait_for_timeout(940)
        expected = {kind + "StartProbe", kind + "EndProbe"} if permitted else set()
        e.check(kind + " 选区只发送能读取的内容，不放行禁译、站点排除或草稿",
                found(mark) == expected and e.card_open(t) == permitted)
        t.close()
        if not permitted:
            continue
        configure(env, selectionMode="button")
        t = env.open(path)
        t.wait_for_timeout(280)
        t.evaluate("getSelection().selectAllChildren(phrase)")
        t.keyboard.press("Shift")
        t.wait_for_timeout(250)
        e.check(kind + " 划词按钮可用", t.locator("pt-overlay .bar .translate").count() == 1)
        mark = len(calls)
        env.command("translate-selection", t)
        t.wait_for_timeout(920)
        e.check(kind + " 仅译文模式有实际预览且不改选区",
                e.card_open(t) and not (found(mark) - expected)
                and t.evaluate("!getSelection().isCollapsed") and
                t.locator("pt-overlay .card").first.inner_text().find("测试文本") >= 0)
        t.close()


def shadow_editor(env):
    configure(env)
    for key, extra in [("Public", ""), ("Hidden", "<span hidden>NotShownProbe</span> last word"),
                       ("End", "<span hidden>TrailingProbe</span>"),
                       ("Mixed", "<span translate=no>KeptLocalProbe</span>")]:
        path = "/nested-input-" + key
        e.PAGES[path] = f"""<!doctype html><x-write id=host></x-write><script>
          host.attachShadow({{mode:'open'}}).innerHTML=
          '<div id=edit contenteditable=true>{key}EditorProbe{extra}</div>'</script>"""
        t = env.open(path)
        t.wait_for_timeout(270)
        box = t.locator("#edit")
        mark = len(calls)
        box.click()
        t.keyboard.press("End")
        t.keyboard.press("Alt+Backquote")
        t.wait_for_timeout(650)
        if key == "End":
            # The caret paragraph may end before this hidden suffix. Never
            # include the suffix in the translation or replace its contents.
            e.check("段尾隐藏内容不发送也不覆盖", found(mark) <= {"EndEditorProbe"}
                    and box.locator("[hidden]").text_content() == "TrailingProbe")
        else:
            e.check("开放组件内输入快捷键 " + key,
                    (box.inner_text() == "测试文本" and found(mark) == {"PublicEditorProbe"}) if not extra else
                    (key + "EditorProbe" in box.inner_text() and not found(mark)))
        if not extra:
            t.keyboard.press("Control+z")
            e.check("组件内输入译文可撤销", box.inner_text() == "PublicEditorProbe")
        t.close()


def reading_root(env):
    for name, first in [("Excluded", "<div class=skip><main>IgnoredFirstProbe</main></div>"),
                        ("Retired", "<main hidden>InvisibleFirstProbe</main>"),
                        ("Absent", "")]:
        configure(env, smart=True, exclude=".skip")
        path = "/reading-root-" + name
        article = "".join(f"<p>{name} volume {i}. Field guides for children include original stories about "
                          "the moon, the stars and the history of astronomy.</p>" for i in range(12))
        e.PAGES[path] = f"<!doctype html>{first}<article><p>{name}ArticleProbe</p>{article}</article>"
        t = env.open(path, 1130, 1300)
        mark = len(calls)
        env.set_active(t, True)
        t.wait_for_timeout(1650)
        seen = {stage for stage, user, _ in calls[mark:] if name + "ArticleProbe" in user}
        e.check("只采样允许的正文并分别核对摘要与译文 " + name,
                seen == {"read", "translate"} and found(mark) == {name + "ArticleProbe"})
        env.set_active(t, False)
        t.close()


def disclosure(env):
    configure(env, range="all")
    e.PAGES["/disclosure"] = """<!doctype html><main>
      <details id=raw><summary>Timetable</summary>Next station BareFoldProbe</details>
      <details id=wrapped><summary>Camp news</summary><div style="display:contents">Last stop BoxlessProbe</div></details>
      <details id=normal><summary>More news</summary><p>Trail information BlockFoldProbe</p></details>
      <div id=attached hidden style="display:block">Hidden by author HiddenBoxProbe</div>
      <div id=regular hidden>New entry RegularBoxProbe</div>
      <details id=unavailable><summary>Pending</summary>Not ready ClosedFoldProbe</details></main>"""
    t = env.open("/disclosure")
    mark = len(calls)
    env.set_active(t, True)
    t.wait_for_timeout(910)
    e.check("关闭时折叠及隐藏文字均不发送", not found(mark))
    for key in ["raw", "wrapped", "normal"]:
        t.locator("#" + key + " summary").click()
    t.evaluate("attached.hidden=false;regular.hidden=false")
    t.wait_for_timeout(1470)
    for key, name in [("raw", "BareFoldProbe"), ("wrapped", "BoxlessProbe"), ("normal", "BlockFoldProbe"),
                      ("attached", "HiddenBoxProbe"), ("regular", "RegularBoxProbe")]:
        e.check("展开后补译 " + key, name in found(mark) and
                "测试文本" in t.locator("#" + key).inner_text().split("\n")[-1])
    e.check("未展开部分继续保护", "ClosedFoldProbe" not in found(mark))
    t.evaluate("raw.open=false; wrapped.open=false; normal.open=false")
    t.wait_for_timeout(310)
    t.evaluate("raw.open=true; wrapped.open=true; normal.open=true")
    t.wait_for_timeout(810)
    e.check("再次开合后仍有译文", all("测试文本" in t.locator("#" + k).inner_text().split("\n")[-1]
            for k in ["raw", "wrapped", "normal"]))
    env.set_active(t, False)
    t.close()


def selection_snapshot(env):
    """A live Range can retain its exact text after the page splits the permitted Text node."""
    configure(env, selectionMode="button", exclude=".blocked")
    for name, attr in [("Plain", ""), ("Denied", "translate=no"), ("Draft", "contenteditable=true"),
                       ("Excluded", "class=blocked"), ("Hidden", "hidden"), ("Decor", "aria-hidden=true")]:
        path = "/repartition-" + name
        e.PAGES[path] = (
            f'<!doctype html><main><p id=part>Trail guide {name}LaterProbe<span> on the wall</span></p></main>'
        )
        page = env.open(path)
        page.wait_for_timeout(220)
        mark = len(calls)
        page.evaluate("getSelection().selectAllChildren(part)")
        page.keyboard.press("Shift")
        bar = page.locator("pt-overlay .bar .translate")
        bar.wait_for(timeout=1800)
        same = page.evaluate("""([name, attr])=>{
          const selection=getSelection().getRangeAt(0), before=selection.toString()
          const node=part.firstChild
          const second=node.splitText(node.data.indexOf(name))
          const wrapper=document.createElement('span')
          if (attr) {const [k,v]=attr.split('=');wrapper.setAttribute(k,v||'')}
          second.replaceWith(wrapper); wrapper.append(second)
          return before===selection.toString()
        }""", [name, attr])
        bar.click(timeout=1700)
        page.wait_for_timeout(610)
        e.check("划词浮窗出现后网页拆分节点 " + name,
                same and (found(mark) == {"PlainLaterProbe"} if not attr else len(calls) == mark))
        page.close()


def rendered_selection(env):
    configure(env, selectionMode="button")
    for key, html, expected in [
        ("case", '<span style="text-transform:uppercase">Straße am See</span>', "STRASSE AM SEE"),
        ("ignored", '<span style="user-select:none">IndexOnlyProbe</span> PublicFieldProbe', "PublicFieldProbe"),
        ("inline", 're<b>cy</b>cle <code>SkipLiteralProbe</code> after lunch', "recycle after lunch"),
    ]:
        path = "/selected-style-" + key
        e.PAGES[path] = f'<!doctype html><main><p id=part>{html}</p></main>'
        t = env.open(path)
        t.wait_for_timeout(230)
        mark = len(calls)
        t.evaluate("getSelection().selectAllChildren(part)")
        t.keyboard.press("Shift")
        t.wait_for_timeout(240)
        bar = t.locator("pt-overlay .bar .translate")
        if bar.count():
            bar.click()
        t.wait_for_timeout(460)
        card = t.locator("pt-overlay .card .source")
        e.check("划词保留浏览器可见正文与原词边界 " + key, card.count() == 1 and
                card.text_content() == expected and not (found(mark) & {"IndexOnlyProbe", "SkipLiteralProbe"}))
        t.close()


def frame_scope_updates(env):
    """Different sites on loopback can change settings in different renderer processes."""
    env.settings(range="main", displayMode="bilingual", selectionMode="off", rules=[], translateTitle=False,
                 smartContext={"enabled": False})
    child_url = f"http://localhost:{e.serve(e.Site)}/island-bulletin"
    e.PAGES["/island-owner"] = (
        '<!doctype html><main>Morning trail reports.</main>'
        f'<nav><iframe width=580 height=180 src="{child_url}"></iframe></nav>'
    )
    e.PAGES["/island-bulletin"] = """<!doctype html><main><p id=pick>IndependentBulletinProbe</p></main>
        <script>window.mounts=0;new MutationObserver(rows=>{
          for(const r of rows) for(const node of r.addedNodes) {
            if(node.localName==='pttranslation'||node.id==='pure-translate-style')mounts++
          }
        }).observe(document.documentElement,{subtree:true,childList:true})</script>"""
    t = env.open("/island-owner", 895, 540)
    t.wait_for_timeout(430)
    child = next(frame for frame in t.frames if frame.url == child_url)
    labels = child.locator("pttranslation")
    mark = len(calls)
    env.set_active(t, True)
    t.wait_for_timeout(840)
    e.check("跨站导航默认不翻译也不挂载", not labels.count() and not child.evaluate("mounts")
            and "IndependentBulletinProbe" not in found(mark))
    for n in range(2):
        env.patch(range="all")
        t.wait_for_timeout(970)
        e.check(f"放宽范围后跨站小网页补译 {n}", labels.count() == 1 and "测试文本" in labels.first.inner_text())
        mark = len(calls)
        child.evaluate("mounts=0")
        env.patch(range="main")
        t.wait_for_timeout(660)
        e.check(f"收窄范围时不闪现新标记或发送内容 {n}", not child.evaluate("mounts") and
                not labels.count() and "IndependentBulletinProbe" not in found(mark))
    env.set_active(t, False)
    t.wait_for_timeout(350)
    child.locator("#pick").click()
    pick(child, "#pick")
    env.command("translate-selection", t)
    t.wait_for_timeout(910)
    child.evaluate("getSelection().removeAllRanges()")
    t.wait_for_timeout(250)
    e.check("导航内主动翻译的段落可见", labels.count() == 1)
    answer = env.options.evaluate("""async ([tabId,topUrl])=>{
      const frames=await chrome.scripting.executeScript({target:{tabId,allFrames:true},func:()=>location.pathname})
      const inner=frames.find(e=>e.result==='/island-bulletin')
      return await chrome.tabs.sendMessage(tabId,{type:'checkDispatch',id:'expired-id',topUrl},{frameId:inner.frameId})
    }""", [env.tab(t)["id"], t.url])
    t.wait_for_timeout(300)
    e.check("迟到的失效请求被拒绝，其他段落译文保持不变",
            answer is False and labels.count() == 1 and "测试文本" in labels.first.inner_text())
    mark = len(calls)
    child.evaluate("document.querySelector('main').insertAdjacentHTML('beforeend','<p>IdleBulletinProbe</p>')")
    env.patch(range="all")
    t.wait_for_timeout(830)
    e.check("停止整页翻译后改变范围不会重新启动小网页", "IdleBulletinProbe" not in found(mark) and
            not child.locator("main p:last-child pttranslation").count())
    t.close()


def selected_lines(env):
    # Real selections can include previously inserted bilingual nodes.
    env.settings(range="all", displayMode="bilingual", smartContext={"enabled": False}, rules=[],
                 targetLang="ja", translateTitle=False, selectionMode="button")
    for key, body, expected in [
        ("multi", "<p>The northern hills</p><p>Trees near the shore</p>", "The northern hills\nTrees near the shore"),
        ("list", "<ul><li><span aria-hidden=true>• </span>Guided walk</li>"
                 "<li><span aria-hidden=true>• </span>Coffee break</li></ul>", "Guided walk\nCoffee break"),
        ("break", "A cool night<br><code>KeepLocalProbe</code><br>Birds arrive", "A cool night\nBirds arrive"),
        ("upper", '<p lang=tr style="text-transform:uppercase">izmir kış</p>', "İZMİR KIŞ"),
        ("soft", "<p>Book&shy;keeping information</p>", "Bookkeeping information"),
        ("wrapped", '<p style="width:4em;hyphens:manual">Book&shy;keeping report</p>', "Bookkeeping report"),
    ]:
        path = "/selected-lines-" + key
        e.PAGES[path] = '<!doctype html><html lang=en><meta charset=utf-8><main id=group>' + body + '</main>'
        t = env.open(path, 820, 476)
        t.wait_for_timeout(210)
        if key == "multi":
            env.set_active(t, True)
            t.wait_for_timeout(900)
            e.check("选区包含两个已显示的双语段落", t.locator("#group pttranslation").count() == 2)
        mark = len(calls)
        t.evaluate("getSelection().selectAllChildren(group)")
        t.keyboard.press("Shift")
        t.wait_for_timeout(180)
        button = t.locator("pt-overlay .bar .translate")
        if button.count():
            button.click()
        t.wait_for_timeout(530)
        source = t.locator("pt-overlay .card .source")
        e.check("选区正文与浏览器分行一致 " + key, source.count() == 1 and
                source.text_content().replace("\u00ad", "") == expected and "KeepLocalProbe" not in found(mark))
        if key == "multi":
            env.set_active(t, False)
        t.close()


def frame_selections(env):
    """An explicit selection can include site chrome, but never its hidden text."""
    for tag, css, expected in [
        ('nav', 'font-size:0', False), ('footer', 'font-size:0', False),
        ('header', 'font-size:0', False), ('header', 'font-size:17px', True),
        ('section', 'clip-path:inset(50% 0px)', False), ('section', 'clip-path:inset(0 49%)', True),
    ]:
        configure(env, range='main', selectionMode='auto')
        env.message({'type':'clearCache'})
        e.PAGES['/cross-frame'] = f"""<!doctype html><html lang=en><body>
          <p>StartMarkerProbe</p><{tag} style="{css}">FrameMarkerProbe</{tag}><p>LastMarkerProbe</p></body>"""
        page = env.open('/cross-frame')
        try:
            page.wait_for_timeout(230)
            mark = len(calls)
            page.keyboard.press('Control+a')
            page.wait_for_timeout(880)
            selected = 'FrameMarkerProbe' in page.evaluate('getSelection().toString()')
            e.check(f'全选跨过 {tag} {css}，只允许可见文本进入请求',
                    selected and ('FrameMarkerProbe' in found(mark)) == expected)
        finally:
            page.close()


def empty_clips(env):
    shapes = ['inset(50% 0)', 'inset(0 100% 0 0)', 'inset(15% 5% 85% 0)', 'inset(55% round 5px)',
              'circle(0px at 20% 35%)', 'ellipse(0% 20%)', 'polygon(0 0, 0 0, 0 0)']
    visible = ['inset(0 5%)', 'inset(0 40% 0 -10%)', 'circle(45%)', 'ellipse(30% 40%)',
               'polygon(0 0, 100% 0, 100% 100%)']
    cases = ''.join(f'<p id=mask{i} style="clip-path:{shape}">Mask{i}Probe</p>'
                    for i, shape in enumerate(shapes+visible))
    configure(env, smart=True, range='main')
    env.message({'type':'clearCache'})
    e.PAGES['/cut-out'] = """<!doctype html><html lang=en><body>
      <header class=hero><h1>CityGuideProbe</h1>
        <div class=subtitle>TourIntroProbe <span style="display:inline-block;clip-path:inset(0 50%)">ClippedIntroProbe</span></div>
      </header>""" + cases + ''.join(f'<p>{v}</p>' for v in e.ASTRO*2)
    page = env.open('/cut-out', 1100, 3100)
    try:
        mark = len(calls)
        env.set_active(page, True)
        ordinary = {f'Mask{i}Probe' for i in range(len(shapes), len(shapes)+len(visible))}
        ordinary |= {'CityGuideProbe','TourIntroProbe'}
        hidden = {f'Mask{i}Probe' for i in range(len(shapes))}
        wait_for(page, lambda: ordinary <= found(mark))
        page.wait_for_timeout(450)
        e.check('完全裁掉的内容不进入正文或智能上下文，包括新识别的页头',
                not (found(mark) & (hidden | {'ClippedIntroProbe'})) and any(k=='read' for k,_,_ in calls[mark:]))
        e.check('部分裁剪和可见导语仍会翻译', ordinary <= found(mark))
        page.evaluate("mask0.style.clipPath='none'")
        e.check('解除裁剪后正常翻译', wait_for(page,lambda:'Mask0Probe' in found(mark)))
    finally:
        env.set_active(page, False)
        page.close()


def element_combinations(env):
    """Each independently tagged shape has one visible and 16 protected variants."""
    shapes = [
        '<p {a}>{t}</p>',
        '<div><span {a}>{t}</span></div>',
        '<div role=article><header><h2 {a}>{t}</h2><p>Winter collection</p></header></div>',
        '<header class=hero role=banner><h1 {a}>{t}</h1><p>Community exhibition</p></header>',
        '<figure><figcaption {a}>{t}</figcaption></figure>',
        '<dl><dt {a}>{t}</dt></dl>',
        '<table><tr><td {a}>{t}</td></tr></table>',
        '<details open><summary>Opening days</summary><p {a}>{t}</p></details>',
        '<x-leaf><template shadowrootmode=open><p {a}>{t}</p></template></x-leaf>',
        '<x-projection><template shadowrootmode=open><div {a}><slot></slot></div></template><p>{t}</p></x-projection>',
        '<x-dynamic></x-dynamic>',
    ]
    attributes = ['', 'hidden', 'aria-hidden="TRUE"', 'inert', 'translate=no', 'class=notranslate',
                  'class=excluded', 'class=visually-hidden', 'contenteditable=true', 'role=textbox',
                  'style="display:none"', 'style="visibility:hidden"', 'style="opacity:0"',
                  'style="content-visibility:hidden"', 'style="position:absolute;clip:rect(0,0,0,0)"',
                  'style="clip-path:inset(50%)"', 'style="font-size:0"', 'style="color:transparent"',
                  'style="-webkit-text-fill-color:transparent"', 'style="filter:opacity(0)"']
    parts, late, allowed = [], [], set()
    for i, shape in enumerate(shapes):
        for j, attr in enumerate(attributes):
            tag = f'Case{i}Mask{j}Probe'
            if not attr:
                allowed.add(tag)
            words = 'Local notice ' + tag
            if shape.startswith('<x-dynamic'):
                late.append(f'<p {attr}>{words}</p>')
            parts.append('<section>' + shape.format(a=attr,t=words) + '</section>')
    # Inherit the font from the slot. A global font rule would make
    # the slotted paragraph visible even under a zero-size parent.
    heading = """<!doctype html><html lang=en><style>
      *{margin:0;padding:0}body{font:15px/18px Arial}x-leaf,x-projection,x-dynamic{display:block}
      </style><body>"""
    filler = ''.join(f'<p>Extra {i} {s}</p>' for i,s in enumerate(e.ASTRO*2))
    # Keep the header cases outside main to exercise the actual introduction filter.
    e.PAGES['/combinations'] = heading + ''.join(parts) + '<main>' + filler + '</main>'
    for mode in ('bilingual','translationOnly'):
        configure(env,smart=True,exclude='.excluded')
        env.patch(displayMode=mode)
        env.message({'type':'clearCache'})
        page = env.open('/combinations',1160,12000)
        mark = len(calls)
        env.set_active(page,True)
        page.wait_for_timeout(1300)
        page.evaluate("""texts=>document.querySelectorAll('x-dynamic').forEach((x,i)=>
            x.attachShadow({mode:'open'}).innerHTML=texts[i])""",late)
        wait_for(page,lambda:allowed <= found(mark))
        page.wait_for_timeout(410)
        actual = set().union(*(tags for k,tags,_ in calls[mark:] if k=='translate'))
        e.check(mode+' 各结构的可见对照样本均送到翻译器',allowed <= actual,
                ','.join(sorted(allowed-actual)))
        e.check(mode+' 组合测试覆盖上下文且所有受保护样本均未发出',
                any(k=='read' for k,_,_ in calls[mark:]) and not (found(mark)-allowed),
                ','.join(sorted(found(mark)-allowed)))
        env.set_active(page,False)
        page.close()


def changing_context(env):
    provider=dict(env.settings_dict()['providers'][0],concurrency=1,maxItems=1)
    for idx,block in enumerate((False,True)):
        configure(env,smart=True,providers=[provider],selectionMode='auto')
        path='/time-changing-'+str(idx)
        source='CurrentWord'+str(idx)+'Probe'
        e.PAGES[path]=f'''<!doctype html><main><p id=busy>Waiting{idx}Probe</p>
          <p id=selected>{source} <span id=clockText>OldTimeProbe</span></p></main>'''
        t=env.open(path)
        mark=len(calls)
        release.clear()
        try:
            pick(t,'#busy')
            env.command('translate-selection',t)
            assert wait_for(t,lambda:'Waiting'+str(idx)+'Probe' in found(mark))
            t.evaluate("getSelection().removeAllRanges()")
            t.keyboard.press('Escape')
            pick(t,'#selected')
            t.keyboard.press('Shift')
            assert wait_for(t,lambda:t.locator('pt-overlay .card').count()==1)
            t.wait_for_timeout(770)
            t.evaluate("clockText.textContent='NewTimeProbe'")
            if block:
                t.evaluate("selected.setAttribute('translate','no')")
            release.set()
            t.wait_for_timeout(1080)
            hits=found(mark)
            if block:
                e.check('no context retry after the selected text is excluded',
                        source not in hits and not t.locator('pt-overlay .error').count())
            else:
                e.check('a timestamp change can only send the selected word without stale context',
                        source in hits and not {'OldTimeProbe','NewTimeProbe'}.intersection(hits) and
                        t.locator('pt-overlay .card .output').all_text_contents()==['测试文本'])
        finally:
            release.set()
            t.close()


if __name__ == "__main__":
    with local_browser(Path(e.EXT), Recorder) as env:
        queue_checks(env, 1)
        queue_checks(env, 2)
        selections(env)
        explicit(env)
        inputs_and_menus(env)
        context_boundaries(env)
        cached_excerpts(env)
        surrounding(env)
        changed_rules(env)
        late_actions(env)
        changing_context(env)
        revoke_context(env)
        embedded(env)
        document_controls(env)
        language_scope(env)
        frame_withdrawal(env)
        frame_ranges(env)
        mixed_selections(env)
        shadow_editor(env)
        reading_root(env)
        disclosure(env)
        selection_snapshot(env)
        rendered_selection(env)
        frame_scope_updates(env)
        selected_lines(env)
        frame_selections(env)
        empty_clips(env)
        element_combinations(env)
    print(f"{sum(e.results)}/{len(e.results)} 通过")
    sys.exit(0 if all(e.results) else 1)
