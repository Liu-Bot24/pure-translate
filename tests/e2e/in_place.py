"""Exercise the extension on source Text objects held by a page, including competing edits."""
import run_e2e as e

PAGE = """<!DOCTYPE html><html lang="en"><meta charset="utf-8">
<style>
 main>* { margin:0; font:20px/1.4 sans-serif }
 .ch { max-width:47ch }
 #em { width:26em }
 #lh { max-width:14lh }
 #height { height:2em; overflow:hidden }
</style>
<main>
 <div id="measure" class="ch">Review the changing use of models around the world.</div>
 <h2 id="title" class="ch">Explore the changing use of models around the world.</h2>
 <p id="em">Discover a new coastal walk with friends.</p>
 <div id="lh">A different measure based on the line height.</div>
 <p id="height">Latest news from the harbour.</p>
 <p id="normalize" class="ch">A sentence that the page normalizes on its own.</p>
 <p id="updated">The website will replace this sentence.</p>
 <p id="same">The website will also write the exact same value.</p>
 <p id="selected">Keep the existing selection on this page.</p>
 <p id="empty">The website will erase this text.</p>
</main></html>"""


def group_in_place(env):
    print("== 仅译文原位更新")
    e.PAGES["/in-place"] = PAGE
    env.settings(smartContext={"enabled": False}, displayMode="translationOnly", translateTitle=False)
    page = env.open("/in-place", 1200, 1600)
    page.evaluate("""() => {
        window.sources = [...document.querySelectorAll('main > *')].map(el =>
            ({el, node:el.firstChild, text:el.textContent, w:el.offsetWidth, h:el.offsetHeight}));
        const r = document.createRange();
        r.setStart(selected.firstChild, 5); r.setEnd(selected.firstChild, 8);
        getSelection().removeAllRanges(); getSelection().addRange(r);
    }""")
    mark = len(e.requests_log)
    env.set_active(page, True)
    page.wait_for_function("measure.textContent.includes('译:') && !document.querySelector('ptspinner')", timeout=7000)
    e.check("自动渲染不打断已有选区", page.evaluate("getSelection().toString() === 'the'"))
    page.evaluate("getSelection().removeAllRanges()")
    page.wait_for_function("selected.textContent.includes('译:')", timeout=5000)
    e.check("不新增译文标签，保留每一个独立的文本节点和原字号", page.evaluate("""() =>
        sources.every(({el,node,text})=> el.firstChild===node && el.childNodes.length===1 &&
            node.data==='译:'+text.slice(0,12).trimEnd() && getComputedStyle(el).fontSize==='20px')"""))
    e.check("ch / em / lh 与固定高度容器保持原尺寸", page.evaluate("""() =>
        sources.every(({el,w,h}) => el.offsetWidth===w && el.offsetHeight>0 && el.offsetHeight<=h &&
          (el.id!=='height' || el.offsetHeight===h))"""))
    e.check("选区与标题可访问名称只含一份译文", page.evaluate("""() => {
        const r=document.createRange(); r.selectNodeContents(measure);
        getSelection().addRange(r); const selected=getSelection().toString();
        getSelection().removeAllRanges(); return selected===measure.firstChild.data && selected.startsWith('译:');
    }""") and page.get_by_role("heading", name="译:Explore the", exact=True).count() == 1)
    requests = len(e.translate_requests(mark))
    env.patch(displayMode="bilingual")
    page.wait_for_selector("#measure pttranslation", timeout=5000)
    e.check("切换双语复用原文节点，完整显示原文和译文", page.evaluate("""() =>
        sources.every(({el,node,text})=>el.firstChild===node && node.data===text &&
            el.querySelector('pttranslation')?.textContent==='译:'+text.slice(0,12))"""))
    page.wait_for_timeout(220)
    e.check("固定高度且同行有空间时，译文在可见范围内，原节点和高度不变", page.evaluate("""()=>{
        const {el,node,text,h}=sources.find(x=>x.el.id==='height');
        const t=el.querySelector('pttranslation');
        if(!t||el.firstChild!==node||node.data!==text||el.offsetHeight!==h)return false;
        const box=el.getBoundingClientRect(), r=new Range();r.selectNodeContents(t);
        const a=r.getBoundingClientRect();r.selectNodeContents(node);const b=r.getBoundingClientRect();
        return a.width>0&&a.height>0&&a.left>=b.right-1&&a.right<=box.right+1&&a.top>=box.top-1&&a.bottom<=box.bottom+1;
    }"""))
    env.patch(displayMode="translationOnly")
    page.wait_for_function("measure.firstChild.data.includes('译:') && !document.querySelector('pttranslation')", timeout=5000)
    e.check("仅切换模式没有额外请求", requests == len(e.translate_requests(mark)))
    page.evaluate("""() => {
        document.getElementById('normalize').normalize();
        updated.firstChild.data='An updated announcement from the staff.';
        empty.firstChild.data='';
        window.sameValue=same.firstChild.data; same.firstChild.data=sameValue;
    }""")
    page.wait_for_function("updated.firstChild.data.startsWith('译:An updated')", timeout=7000)
    env.set_active(page, False)
    page.wait_for_function("measure.firstChild.data.startsWith('Review')", timeout=5000)
    e.check("网页整理文本后原文仍能还原", page.evaluate("""() => sources.every(({el,node,text}) =>
        ['updated','empty','same'].includes(el.id) || (el.firstChild===node && node.data===text))"""))
    e.check("网页改字、清空和同值重写优先", page.evaluate("""() =>
        updated.textContent==='An updated announcement from the staff.' && empty.textContent==='' &&
        same.textContent===sameValue"""))
    page.close()
    check_styles(env)


def check_styles(env):
    e.PAGES['/styles'] = """<!doctype html><html lang=en><style>
      body{font:20px/28px sans-serif}#heading{font-size:24px;max-width:47ch}
      </style><main>
      <p id="plain">A paragraph about a walk over the mountain.</p>
      <h2 id="heading">A heading about a walk over the mountain.</h2>
      <label><input type="checkbox"> Tick to confirm</label>
      </main></html>"""
    env.settings(displayMode='translationOnly',smartContext={'enabled':False},translateTitle=False)
    page=env.open('/styles')
    page.evaluate("""() => {
        window.pristine=document.querySelector('main').cloneNode(true);
        window.originalWidth=heading.offsetWidth;
        // rgb() and relative color(srgb ...) can mean the same RGBA.
        window.rgba=value=>{
          const ctx=document.createElement('canvas').getContext('2d')
          ctx.fillStyle=value
          ctx.fillRect(0,0,1,1)
          return Array.from(ctx.getImageData(0,0,1,1).data).join(',')
        };
    }""")
    env.set_active(page,True)
    page.wait_for_function("plain.firstChild.data.startsWith('译:')")
    mark=len(e.requests_log)
    checks = {
        'bold': "s.fontWeight==='600'", 'italic': "s.fontStyle==='italic'",
        'highlight': "s.backgroundColor.includes('250, 204')",
        'card': "s.backgroundColor.includes('127, 127')", 'border': "s.boxShadow.includes('inset')",
        'faded': "s.opacity==='0.68'", 'underline': "s.textDecoration.includes('underline')",
        'dashed': "s.textDecoration.includes('dashed')", 'wavy': "s.textDecoration.includes('wavy')",
        'blur': "s.filter.includes('blur')", 'plain': "s.filter==='none' && !plain.hasAttribute('data-pt-render')",
    }
    for style, assertion in checks.items():
        env.patch(displayStyle=style)
        page.wait_for_function("() => { const s=getComputedStyle(plain); return "+assertion+" }",timeout=3000)
        e.check(f"原位样式 {style} 始终显示同一份文字", page.evaluate("plain.childNodes.length===1 && plain.firstChild.data.startsWith('译:')"))
    for scale in [125,150,80,100]:
        env.patch(fontScale=scale, translationColor='#112233')
        page.wait_for_function(f"getComputedStyle(plain).fontSize==='{scale//5}px'",timeout=3000)
        e.check(f"字号 {scale}% 不累乘或改变限宽",page.evaluate("""heading.offsetWidth===originalWidth &&
            rgba(getComputedStyle(plain).color)==='17,34,51,255' &&
            rgba(getComputedStyle(plain).webkitTextFillColor)==='17,34,51,255' &&
            getComputedStyle(heading).fontSize==='24px'"""))
    e.check("部分文字着色不修改复选框",page.evaluate("""CSS.highlights.has('pure-translate-fragment') &&
        rgba(getComputedStyle(document.querySelector('input')).color)!=='17,34,51,255'"""))
    env.patch(translationColor='', customCss='pt-translation{color:rgb(1, 29, 60);display:none}')
    page.wait_for_function("getComputedStyle(plain).color==='rgb(1, 29, 60)'",timeout=3000)
    e.check("兼容自定义颜色，不把隐藏规则套在网页容器上",page.locator('#plain').is_visible())
    e.check("切换样式不重复翻译", not e.translate_requests(mark))
    env.set_active(page,False)
    page.wait_for_function("!document.querySelector('[data-pt-render]')",timeout=4000)
    e.check("撤销后清除文字样式和高亮",page.evaluate("""!CSS.highlights.has('pure-translate-fragment') &&
        pristine.isEqualNode(document.querySelector('main'))"""))
    page.close()
    env.settings()
