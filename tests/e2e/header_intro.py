"""Regression for introductory copy inside a page header, with local fixtures only."""
import sys
from pathlib import Path

import run_e2e as e
from local_browser import local_browser
from normal_content import reading


def run(env, mode):
    e.mock_replies.update({
        'Discover the hills\n<g1>at sunrise.</g1>':'译:探索群山\n<g1>日出时分。</g1>',
        'Garden paths are open. <g1>Early visitors</g1> can start on the south side.':
            '译:园内小径已开放。<g1>早来的访客</g1>可以从南边出发。',
    })
    env.settings(range='main', displayMode=mode, translateTitle=False, smartContext={'enabled':False},
                 rules=[{'id':'safe','name':'safe','matches':['127.0.0.1'],'action':'inherit','overrides':{},
                         'include':'','exclude':'.private','enabled':True}])
    path='/intro-'+mode
    e.PAGES[path]="""<!doctype html><html lang=en><style>
    body{font:16px sans-serif}header{display:block}h1,p{margin:3px}h1{font-size:18px}h1 span{color:#555}
    </style><body><nav>OutsideNavigation</nav>
    <header class="wall-hero">
      <nav>HeroNavigation</nav><div><button id=tile>DecorativePreview</button></div>
      <div class="copy">
        <h1 id=title>Discover the hills<br><span>at sunrise.</span></h1>
        <p id=lead>Garden paths are open. <b>Early visitors</b> can start on the south side.</p>
        <div><a href="#gallery" id=link>GalleryControls</a></div>
        <p>OtherHeaderDetails</p><div id=account>AccountPanel</div>
      </div>
    </header>
    <header><div><h1>BrandTitle</h1><p>AccountStatus</p></div></header>
    <header class="hero"><h1><a href="/">LinkedLogo</a></h1><p>LoginDetails</p></header>
    <header class="hero"><nav><h1>NavigationTitle</h1><p>NavigationDescription</p></nav></header>
    <header class="hero"><div translate=no><h1>ProtectedTitle</h1><p>ProtectedSummary</p></div></header>
    <header class="hero"><h1>UnpairedTitle</h1><button>SignIn</button></header>
    <header class="hero"><div hidden><h1>HiddenTitle</h1><p>HiddenSummary</p></div></header>
    <header class="hero private"><h1>ExcludedTitle</h1><p>ExcludedSummary</p></header>
    <header class="hero"><h1>MenuHeading</h1><p><button>AccountAction</button></p></header>
    <header class="hero" role="button"><h1>HeaderAction</h1><p>ControlDetail</p></header>
    <div role="menuitem"><header class="hero"><h1>WrapperAction</h1><p>ControlDetail</p></header></div>
    <header class="hero"><h1>FirstHeading</h1><p>FirstSummary</p><h1>SecondHeading</h1></header>
    <header class="superhero"><h1>WrongToken</h1><p>WrongDescription</p></header>
    <main><p id=body>Here comes the regular article about gardens.</p>
      <article><header class=hero><h1 id=regular>Weekend visitor guide</h1><p>Read more about the gardens.</p></header></article>
    </main>
    <footer><h1>FooterTitle</h1><p>FooterDetails</p></footer></body></html>"""
    page=env.open(path,1460,1520)
    old=page.locator('header').first.inner_html()
    page.evaluate("""() => {window.original=document.querySelector('#link');window.hits=0;
        original.addEventListener('click',e=>{e.preventDefault(); window.hits++})}""")
    mark=len(e.requests_log)
    env.set_active(page,True)
    page.wait_for_timeout(980)
    sent=' '.join(s for q in e.translate_requests(mark) for s in q['texts'])
    e.check(mode+' main content control','regular article' in sent)
    e.check(mode+' existing article headers keep ordinary typography',
            'Weekend visitor guide' in sent and not page.locator('article [data-pt-intro]').count())
    for key,phrase in [('title','Discover the hills'),('lead','Garden paths')]:
        e.check(mode+' '+key+' sent and shown',phrase in sent and '译:' in page.locator('#'+key).inner_text())
    forbidden=['Navigation','Decorative','GalleryControls','OtherHeader','Account','Brand','LinkedLogo','Login',
               'Protected','Unpaired','SignIn','Hidden','Excluded','MenuHeading','Footer',
               'HeaderAction','WrapperAction','ControlDetail','FirstHeading','SecondHeading','FirstSummary','Wrong']
    e.check(mode+' no unrelated header text or opt-outs',not any(token in sent for token in forbidden))
    page.locator('#link').click()
    e.check(mode+' link preserved',page.evaluate("original===document.querySelector('#link') && hits===1"))
    page.evaluate("""() => {let badge=document.createElement('div');badge.id='badge';badge.textContent='PrivateSibling';
       document.querySelector('.copy').appendChild(badge)}""")
    page.wait_for_timeout(410)
    e.check(mode+' late sibling kept out',not any('PrivateSibling' in s for q in e.translate_requests(mark) for s in q['texts']))
    page.locator('#badge').evaluate('n=>n.remove()')
    env.set_active(page,False)
    page.wait_for_timeout(360)
    e.check(mode+' original restored',page.locator('header').first.inner_html()==old)
    page.close()


def constrained(env, mode):
    env.settings(range='main',displayMode=mode,translateTitle=False,smartContext={'enabled':False},rules=[])
    path='/limited-intro-'+mode
    e.mock_replies.update({'Mountain trail\n<g1>at sunset</g1>':'山间步道\n<g1>晚霞时分</g1>',
                           'Visit our mountain garden any weekend.':'周末欢迎到山间花园看看。'})
    e.PAGES[path]="""<!doctype html><html lang=en><style>
    *{margin:0}body{font:16px/1.35 sans-serif}.hero{height:380px;position:relative;overflow:hidden;width:540px}
    .copy{position:absolute;top:50%;transform:translateY(-50%);width:510px}
    h1{font:60px/1 sans-serif}h1 span{color:#888}p{margin:10px 0;}a{display:block;padding:8px}
    @media(max-width:650px){.hero{height:208px}}
    </style><body><header class=hero><div class=copy>
    <h1>Mountain trail<br><span>at sunset</span></h1><p>Visit our mountain garden any weekend.</p>
    <a id=action href="#visit">Plan a visit</a></div></header></body></html>"""
    page=env.open(path,1024,760)
    old=page.locator('header').inner_html()
    page.evaluate("""() => {window.actionLink=document.querySelector('a');window.presses=0;
        actionLink.addEventListener('click',e=>{e.preventDefault();window.presses++})}""")
    def visible():
        return page.evaluate("""()=>{
        const hero=document.querySelector('header').getBoundingClientRect(),
              copy=document.querySelector('.copy').getBoundingClientRect(), b=actionLink.getBoundingClientRect();
        return copy.top>=hero.top-1 && copy.bottom<=hero.bottom+1 && actionLink===document.querySelector('a')
            && actionLink.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2));
        }""")
    env.set_active(page,True)
    page.wait_for_timeout(920)
    header=page.locator('h1').inner_text()
    e.check(mode+' large display title and copy fit the clipped header',
            '晚霞时分' in header and '周末欢迎' in page.locator('p').inner_text() and visible())
    page.set_viewport_size({'width':590,'height':760})
    page.wait_for_timeout(610)
    e.check(mode+' clipped controls remain visible after resize',visible())
    if mode=='bilingual':
        e.check('overflowing translations remain available in the reader',
                any(row['reason']=='layout' and '晚霞' in row['translation'] for row in reading(env,page)))
    if visible():
        page.locator('a').click(timeout=1500)
    e.check(mode+' original action works',page.evaluate('window.presses===1'))
    env.set_active(page,False)
    page.wait_for_timeout(300)
    e.check(mode+' constrained intro restored',page.locator('header').inner_html()==old)
    page.close()


def damaged_reply(env):
    env.settings(range='main',displayMode='translationOnly',translateTitle=False,smartContext={'enabled':False},rules=[])
    e.PAGES['/intro-malformed']='''<!doctype html><html lang=en><body>
      <header id="page-hero"><div><h1>Walking through<br><span>the old gardens</span></h1>
      <p>The garden opens on Sunday.</p><a href="#tour">Reserve your place</a></div></header></body></html>'''
    # A single line cannot be mapped reliably to the original two text nodes.
    e.mock_replies['Walking through\nthe old gardens']='游览古老的花园'
    page=env.open('/intro-malformed')
    heading=page.locator('h1')
    old=heading.inner_html()
    env.set_active(page,True)
    page.wait_for_timeout(940)
    e.check('missing line break never merges or moves heading text',
            heading.inner_html()==old and any(row['reason']=='structure' and row['translation']=='游览古老的花园'
                                              for row in reading(env,page)))
    env.set_active(page,False)
    page.close()


def group_header_intro(env):
    for mode in ['bilingual','translationOnly']:
        # This suite uses only an isolated test profile. Verify actual requests in both modes.
        env.message({'type':'clearCache'})
        run(env,mode)
        constrained(env,mode)
    damaged_reply(env)


if __name__=='__main__':
    with local_browser(Path(e.EXT)) as env:
        group_header_intro(env)
    print(f'{sum(e.results)}/{len(e.results)} 通过')
    sys.exit(0 if all(e.results) else 1)
