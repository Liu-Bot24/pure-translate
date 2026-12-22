"""Exercise controls and their neighbouring icons in both display modes."""
import run_e2e


SVG = '<svg aria-hidden="true" width="16" height="16"><path d="M0 0H16V16H0Z"/></svg>'
LETTERS = ''.join(f'<span>{letter}</span>' for letter in 'Voyage')
PAGE = f"""<!doctype html><html lang="en"><meta charset="utf-8"><title>Preferences</title>
<style>
  body {{ font: 16px/1.5 sans-serif }}
  button {{ font: inherit }}
  #save {{ width: 7em }}
  input {{ appearance: none; width: 1.25em; height: 1.25em; border: 2px solid; vertical-align: middle }}
  input:checked {{ background: green }}
  i {{ display: inline-block; font-family: "Material Icons", sans-serif }}
  #sentence a {{ display: inline-flex }}
  .letters span {{ display: inline-block }}
  #spaced span {{ margin-right: 4px }}
</style>
<nav><a id="direct" href="#home">Home address</a><a href="#docs">More help</a></nav>
<main>
  <div id="actions"><button id="save">Save</button><button id="cancel">Cancel</button></div>
  <div><label id="plain"><input type="checkbox">Remember me</label>
    <label id="nested">I accept <span><input type="checkbox"></span> these terms</label></div>
  <div id="choices"><button>Yes/No</button><span role="tab">On/Off</span><button style="display:flex"><span>7-day</span></button></div>
  <h1 class="letters">{LETTERS}</h1>
  <h2 class="letters" id="spaced">{LETTERS}</h2>
  <div id="skip"><button>src/main.ts</button><button>auto-changelog</button><p>Yes/No</p>
    <select><option>Newest</option><option value="old">Oldest</option></select></div>
  <p id="sentence"><a href="#shop">Buy</a> a ticket for the next boat.</p>
  <p id="route">{SVG}Route planner<i>east</i></p>
  <p id="basket"><span>{SVG}</span>Review basket<span><i>east</i></span></p>
  <p id="late">Later delivery</p>
  <p id="image">Local notice</p>
  <button id="with-image"><img width="16" height="16" alt=""> Print</button>
  <p id="dynamic">Before <span>Click here</span> after</p>
  <p id="anchor">Please confirm the delivery address.</p>
</main></html>"""


def group_controls_review(env):
    print("== 交互控件与行内图标")
    check = run_e2e.check
    run_e2e.PAGES["/controls-review"] = PAGE
    env.settings(smartContext={"enabled": False}, translateTitle=False, displayMode="bilingual")
    page = env.open("/controls-review", 1000, 850)
    page.evaluate("""() => {
        window.original = document.querySelector('main').cloneNode(true);
        window.clicks = [];
        for (const b of document.querySelectorAll('#actions button'))
            b.addEventListener('click', () => clicks.push(b.id));
    }""")
    sizes = """() => ['#save','#plain input','#nested input'].map(s => {
        const el = document.querySelector(s), r = el.getBoundingClientRect();
        return [r.width, ...(el.tagName === 'INPUT' ? [r.height, getComputedStyle(el).borderLeftWidth] : [])];
    })"""
    initial = page.evaluate(sizes)
    mark = len(run_e2e.requests_log)
    env.set_active(page, True)
    page.wait_for_function("""() => document.querySelector('#anchor pt-translation')?.textContent
        && !document.querySelector('pt-spinner')""", timeout=8000)
    sent = [t for r in run_e2e.translate_requests(mark) for t in r["texts"]]
    check("双语时相邻按钮分别翻译，各自保留原文",
          all(word in sent for word in ("Save", "Cancel")) and page.evaluate("""() =>
              [...document.querySelectorAll('#actions button')].every(b =>
                b.firstChild.nodeType === Node.TEXT_NODE && b.firstChild.data.trim() &&
                b.querySelectorAll('pt-translation').length === 1)"""), sent)
    check("斜杠标签仅在交互项中放行，路径、包名、正文与原生下拉不改写",
          run_e2e.count(page, "#choices button pt-translation, #choices [role=tab] pt-translation") == 3
          and not run_e2e.translated(page, "#skip")
          and not any(word in text for word in ("src/main.ts", "auto-changelog", "Newest", "Oldest") for text in sent))
    check("句中 inline-flex 链接保留在完整句子的请求内",
          any("Buy" in t and "next boat" in t for t in sent)
          and run_e2e.count(page, "#sentence > pt-translation") == 1
          and not run_e2e.translated(page, "#sentence > a"))
    check("逐字标题合并为单词，显式留有间距的字母仍独立", "Voyage" in sent and "V o y a g e" in sent)

    def check_controls(mode):
        actual = page.evaluate(sizes)
        check(f"{mode}时 7em 按钮宽度与复选框尺寸、边框不变", actual == initial, str(actual))
        check(f"{mode}时没有错误提示或等待标记", not run_e2e.count(page, "pt-error, pt-spinner"))
        check(f"{mode}时嵌套复选框仍在两段译文之间",
              page.eval_on_selector("#nested", """label => {
                  const fragments = label.querySelectorAll('pt-translation');
                  const [first, last] = fragments.length ? fragments : [...label.childNodes].filter(
                      n => n.nodeType===Node.TEXT_NODE && n.data.includes('译:')).map(n=>{
                          const r=document.createRange(); r.selectNodeContents(n); return r;
                      });
                  const box = label.querySelector('input').getBoundingClientRect();
                  return !!last && first.getBoundingClientRect().right <= box.left + 1 &&
                      box.right <= last.getBoundingClientRect().left + 1;
              }"""))
        for selector in ("#save", "#cancel"):
            page.click(selector, timeout=1500)
        check(f"{mode}时两个按钮仍分别响应点击", page.evaluate("clicks.splice(0)") == ["save", "cancel"])
        for label in ("#plain", "#nested"):
            field = page.locator(label + " input")
            before = field.is_checked()
            field.click(timeout=1500)
            clicked = field.is_checked() != before
            output = page.locator(label + " pt-translation").first
            if output.is_visible():
                output.click(timeout=1500)
            else:
                pos = page.eval_on_selector(label, """label => {
                    const text=[...label.childNodes].find(n=>n.nodeType===Node.TEXT_NODE && n.data.includes('译:'));
                    const r=document.createRange(); r.selectNodeContents(text);
                    const box=r.getBoundingClientRect();
                    return [box.left+box.width/2,box.top+box.height/2];
                }""")
                page.mouse.click(*pos)
            check(f"{mode}时 {label} 的复选框和标签译文均可点击切换", clicked and field.is_checked() == before)

    check_controls("双语")
    env.patch(displayMode="translationOnly")
    page.wait_for_function("document.querySelector('#anchor').firstChild.data.startsWith('译:')", timeout=4000)
    check_controls("仅译文")
    check("裸文本按钮的译文不改变委托点击目标",
          page.locator("#save").evaluate("""t => {
              const range=document.createRange(); range.selectNodeContents(t);
              const r = range.getClientRects()[0];
              return t.textContent==='译:Save' && document.elementFromPoint(r.left + r.width/2, r.top + r.height/2) === t;
          }"""))
    page.mouse.move(950, 20)
    env.patch(displayStyle="blur")
    page.wait_for_function("getComputedStyle(document.querySelector('#save')).filter.includes('blur')", timeout=4000)
    page.hover("#save")
    page.wait_for_function("getComputedStyle(document.querySelector('#save')).filter === 'none'", timeout=3000)
    check("保留按钮点击目标时悬停仍可看清模糊译文", page.locator("#save").is_visible())
    env.patch(displayStyle="plain")
    page.wait_for_selector('#save[data-pt-render]', state='detached', timeout=4000)
    page.evaluate("""() => {
        const button = document.querySelector('#save').cloneNode(true);
        button.id = 'copy';
        button.firstChild.data = 'Delete';
        document.querySelector('#actions').appendChild(button);
    }""")
    page.wait_for_function("document.querySelector('#copy').textContent === '译:Delete'", timeout=5000)
    check("复制按钮后改字只显示新操作", page.locator('#copy').text_content() == '译:Delete')
    page.locator('#copy').evaluate('b => b.remove()')
    check("含图片的按钮只显示一个图标", page.locator("#with-image img:visible").count() == 1)
    page.evaluate("""() => document.querySelector('#dynamic span').insertAdjacentHTML(
        'beforeend', '<button>Back</button>')""")
    page.wait_for_function("document.querySelector('#dynamic button').textContent==='译:Back'", timeout=5000)
    check("动态加入按钮后撤销外层旧译文并重新分段",
          not run_e2e.count(page, "#dynamic[data-pt-only]") and
          page.eval_on_selector('#dynamic', "el => [el.firstChild,el.lastChild].every(n=>n.data?.includes('译:'))") and
          page.locator("#dynamic button").is_visible())
    page.evaluate("""() => {
        document.querySelector('#dynamic button').remove();
        document.querySelector('main').insertAdjacentHTML('beforeend', '<p id="sentinel">Finished editing</p>');
    }""")
    page.wait_for_function("document.querySelector('#sentinel').firstChild.data.startsWith('译:')", timeout=5000)
    check("移除按钮后合回一段，清除失效的内层译文并保留无法逐一映射的原文",
          page.locator('#dynamic').text_content() == 'Before Click here after' and env.state(page)['separate'] > 0)
    page.evaluate("document.querySelector('#sentinel').remove()")
    page.evaluate("""svg => {
        for (const root of [document.querySelector('main'), original]) {
            root.querySelector('#late').insertAdjacentHTML('afterbegin', svg);
            root.insertAdjacentHTML('beforeend', '<p id="added">The menu has been updated.</p>');
        }
    }""", SVG)
    # The other paragraph in this mutation batch signals that the same-text rescan ran.
    page.wait_for_function("document.querySelector('#added').firstChild.data.startsWith('译:')", timeout=5000)
    for selector in ("#route", "#basket", "#late"):
        ordered = page.eval_on_selector(selector, """p => {
            const shown = s => [...p.querySelectorAll(s)].filter(el => {
                const r = el.getBoundingClientRect();
                return r.width > 0 && r.height > 0;
            });
            const [svg] = shown('svg'), [icon] = shown('i');
            const text=[...p.childNodes].find(n=>n.nodeType===3 && n.data.includes('译:'));
            if (!text || shown('svg').length !== 1 || shown('i').length !== (p.id === 'late' ? 0 : 1)) return false;
            const r=document.createRange();r.selectNodeContents(text);
            const box = r.getBoundingClientRect();
            return svg.getBoundingClientRect().right <= box.left + 1 &&
                (!icon || icon.getBoundingClientRect().left >= box.right - 1);
        }""")
        check(f"仅译文时 {selector} 的前后图标可见，顺序正确且不重复", ordered)
    # An image added after translation requires a new placeholder mapping even for identical words.
    run_e2e.mock_replies["<x1/>Local notice"] = "<x1/>译:Local notice"
    page.evaluate("""() => {
        const image = document.createElement('img');
        image.width = image.height = 16;
        window.image = image;
        document.querySelector('#image').prepend(image);
    }""")
    page.wait_for_timeout(500)
    page.wait_for_function("document.querySelector('#image').textContent==='译:Local notice'",timeout=5000)
    check("同文加图后只展示一份原始图标", page.locator("#image img:visible").count() == 1 and
          page.evaluate("window.image===document.querySelector('#image img')"))
    page.evaluate("document.querySelector('#image > img').remove()")
    page.wait_for_timeout(500)
    page.wait_for_function("""() => document.querySelector('#image').firstChild.data?.startsWith('译:') &&
        !document.querySelector('#image img')""", timeout=5000)
    check("同文移除图片不保留旧占位", not run_e2e.count(page, "#image img, #image pt-error"))
    env.patch(displayMode="bilingual")
    page.wait_for_selector("#anchor pt-translation", timeout=4000)
    check("切回双语仍有独立按钮译文", run_e2e.count(page, "#actions button pt-translation") == 2)
    check("智能正文不自动翻译导航", not run_e2e.translated(page, "nav"))
    # Programmatic selections don't move focus away from the checkbox we just clicked.
    page.focus("#direct")
    run_e2e.select(page, "#direct")
    env.command("translate-selection", page)
    page.wait_for_function("!!document.querySelector('#direct pt-translation')?.textContent", timeout=5000)
    check("手动选中的行内导航链接可原位翻译，不扩展到相邻链接", run_e2e.count(page, "nav pt-translation") == 1)
    env.set_active(page, False)
    page.wait_for_selector("pt-translation", state="detached", timeout=4000)
    check("还原后原始结构、属性及页面后来添加的图标和文字均保留",
          page.evaluate("original.isEqualNode(document.querySelector('main'))"))
    page.close()
