"""Isolated, local-only image, frame and streaming permission checks."""
from http.server import BaseHTTPRequestHandler
from pathlib import Path
import json
import sys
import threading
import time

import run_e2e as e
from local_browser import local_browser
from social_input import wait_for


class Simulated(BaseHTTPRequestHandler):
    events = []
    release = threading.Event()
    kind = 'success'

    def log_message(self, *_):
        pass

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        content = request['messages'][-1]['content']
        pictures = [x['image_url']['url'] for x in content if x['type']=='image_url'] if isinstance(content,list) else []
        info = pictures[0].split(',',1) if pictures else None
        self.events.append((request.get('stream',False),info[0] if info else '',len(info[1]) if info else 0))
        status=200
        if self.kind in ('retry','held-retry') and request.get('stream'):
            if self.kind=='held-retry':
                self.release.wait(8)
            else:
                time.sleep(.55)
            result=b'streams are not supported'
            status=400
        elif self.kind=='broken':
            result=b'data: {"choices":[{"delta":{"content":"Incomplete response"}}]}\n\n'
        elif self.kind in ('echo','denied-http'):
            if self.kind=='denied-http':
                status=401
            result=json.dumps({'error':{'code':401,'message':'Internal diagnostic: short-echo 3yzQ2 rejected'}}).encode()
        elif self.kind=='denied':
            result=b'data: {"error":{"message":"denied local-credential-marker","code":401}}\n\n'
        else:
            reply='Safe picture result' if pictures else '["Safe public result"]'
            result=json.dumps({'choices':[{'message':{'content':reply}}]}).encode()
        self.send_response(status)
        self.send_header('Content-Type','text/event-stream' if result.startswith(b'data:') else 'application/json')
        self.send_header('Content-Length',str(len(result)))
        self.end_headers()
        try:
            self.wfile.write(result)
        except (BrokenPipeError,ConnectionResetError):
            pass


def configure(env,kind='success'):
    Simulated.events.clear()
    Simulated.kind=kind
    providers=env.settings_dict()['providers']
    providers[0].update(apiKeys=['local-credential-marker'],rpm=0)
    env.settings(providers=providers, imageEngine='model:mock/m1', targetLang='zh-CN',
                 smartContext={'enabled':False},translateTitle=False,rules=[])
    env.message({'type':'clearCache'})


def menu(env,p,src,frame=0):
    env.worker.evaluate("""([src,tab,frameId])=>chrome.contextMenus.onClicked.dispatch(
        {menuItemId:'pure-translate-image',srcUrl:src,frameId},tab)""",[src,env.tab(p),frame])


def image(page,index):
    return page.evaluate("""idx=>{
      const c=document.createElement('canvas')
      c.width=42+idx;c.height=15
      const x=c.getContext('2d')
      x.fillText('Test',2,12)
      return c.toDataURL()
    }""",index)


def frames(env):
    configure(env)
    e.PAGES['/image-child']='<!doctype html><main>Picture inside a frame.</main>'
    e.PAGES['/picture-parent']='''<!doctype html><main><section id=area translate=no>
        <iframe width=540 height=240 src=/image-child></iframe></section></main>'''
    p=env.open('/picture-parent')
    try:
        child=next(f for f in p.frames if f.url.endswith('/image-child'))
        frame=env.options.evaluate("""async tabId=>{
            const parts=await chrome.scripting.executeScript({target:{tabId,allFrames:true},func:()=>location.pathname})
            return parts.find(e=>e.result==='/image-child').frameId
        }""",env.tab(p)['id'])
        assert frame>0
        menu(env,p,image(p,1),frame)
        p.wait_for_timeout(820)
        e.check("an excluded parent prevents image dispatch and preview",not Simulated.events and not child.locator('pt-overlay .card').count())
        p.evaluate("area.removeAttribute('translate')")
        p.wait_for_timeout(350)
        before=len(Simulated.events)
        menu(env,p,image(p,2),frame)
        e.check("a permitted child can translate a picture",wait_for(p,lambda:len(Simulated.events)==before+1 and
                child.locator('pt-overlay .card .output').all_text_contents()==['Safe picture result'],3300))
        configure(env,'retry')
        menu(env,p,image(p,3),frame)
        e.check("permitted image starts normally",wait_for(p,lambda:bool(Simulated.events),2400))
        p.evaluate("area.setAttribute('translate','no')")
        p.wait_for_timeout(1300)
        e.check("revoking frame permission prevents a non-streaming fallback",len(Simulated.events)==1)
    finally:
        p.close()


def actual_image(env):
    configure(env)
    e.PAGES['/image-main']='''<!doctype html><body><div translate=no id=box><img id=photo width=180 height=80></div>
      <script>document.addEventListener("contextmenu",e=>e.preventDefault())</script></body>'''
    p=env.open('/image-main')
    try:
        src=image(p,8)
        p.evaluate('s=>photo.src=s',src)
        p.locator('#photo').click(button='right')
        menu(env,p,src)
        p.wait_for_timeout(560)
        e.check("an explicitly excluded image stays local",not Simulated.events and not p.locator('pt-overlay .card').count())
        p.evaluate("box.removeAttribute('translate')")
        p.locator('#photo').click(button='right')
        before=len(Simulated.events)
        src=p.evaluate("""async()=>{
          const c=document.createElement('canvas');c.width=77;c.height=28
          return new Promise(resolve=>c.toBlob(b=>{photo.src=URL.createObjectURL(b);resolve(photo.src)}))
        }""")
        p.locator('#photo').click(button='right')
        menu(env,p,src)
        e.check("a legitimate blob picture still works",wait_for(p,lambda:len(Simulated.events)==before+1 and
                p.locator('pt-overlay .card .output').all_text_contents()==['Safe picture result'],2500))
        p.evaluate("URL.revokeObjectURL(photo.src)")
    finally:
        p.close()


def disable_image(env):
    configure(env,'held-retry')
    Simulated.release.clear()
    e.PAGES['/image-off']='''<!doctype html><main><img id=photo width=160 height=80>
      <textarea id=words>Sample text for a separate selection.</textarea></main>
      <script>document.addEventListener("contextmenu",e=>e.preventDefault())</script>'''
    p=env.open('/image-off')
    try:
        src=image(p,47)
        p.evaluate('s=>photo.src=s',src)
        p.locator('#photo').click(button='right')
        menu(env,p,src)
        assert wait_for(p,lambda:bool(Simulated.events),2800)
        assert Simulated.events[0][0] and Simulated.events[0][2]>0
        env.patch(imageEngine='')
        assert env.stored('imageEngine')==''
        closed=wait_for(p,lambda:not p.locator('.card').count())
        Simulated.release.set()
        p.wait_for_timeout(740)
        e.check('switching off images retires the card and prevents the fallback',
                closed and len(Simulated.events)==1)
        menu(env,p,src)
        p.wait_for_timeout(380)
        e.check('a stale menu cannot re-open a disabled image',len(Simulated.events)==1 and not p.locator('.card').count())
        Simulated.kind='success'
        env.patch(imageEngine='model:mock/m1')
        p.wait_for_timeout(240)
        menu(env,p,src)
        output=p.locator('.card .output')
        e.check('after re-enabling, a fresh image action works',
                wait_for(p,lambda:output.all_text_contents()==['Safe picture result'],2800))
        env.patch(imageEngine='')
        e.check('a completed image card is retired as well',wait_for(p,lambda:not p.locator('.card').count()))
        env.patch(imageEngine='model:mock/m1',selectionMode='off')
        p.wait_for_timeout(240)
        p.evaluate('words.focus(); words.select()')
        env.command('translate-selection',p)
        ready=wait_for(p,lambda:output.all_text_contents()==['Safe public result'],2600)
        env.patch(imageEngine='')
        p.wait_for_timeout(260)
        e.check('switching off images leaves text cards alone',
                ready and output.all_text_contents()==['Safe public result'])
    finally:
        Simulated.release.set()
        p.close()


def failover(env):
    for mode in ['retry','denied']:
        configure(env,mode)
        e.PAGES['/page-'+mode]=f'<!doctype html><main><p id=source>Mountain travel guidelines for {mode}.</p></main>'
        p=env.open('/page-'+mode)
        try:
            env.set_active(p,True)
            e.check(mode+' initial request reached the local server',wait_for(p,lambda:bool(Simulated.events),2400))
            if mode=='retry':
                p.evaluate("source.setAttribute('translate','no')")
                p.wait_for_timeout(1300)
                e.check('a withdrawn paragraph is not sent a second time',len(Simulated.events)==1 and
                        not p.locator('#source pttranslation').count())
            else:
                error=p.locator('#source pterror')
                e.check('error text never exposes echoed authentication',wait_for(p,lambda: error.count()==1,2300)
                        and 'local-credential-marker' not in p.locator('body').inner_html())
                Simulated.kind='success'
                if error.count():
                    error.click(timeout=1700)
                e.check('retry after an error is clickable and works',
                        wait_for(p,lambda:'Safe public result' in p.locator('#source').text_content(),2600))
            env.set_active(p,False)
        finally:
            p.close()


def component_images(env):
    # Exercise the real contextmenu target before simulating the menu item.
    cases=[('normal','open','','', True),
           ('document','open','document.documentElement.setAttribute("translate","no")','',True),
           ('body','closed','document.body.className="notranslate"','',True),
           ('outer','closed','','translate=no',False),
           ('local','closed','img.setAttribute("translate","no")','',False),
           ('explicit','closed','','class=blocked',False),
           ('hidden','closed','','aria-hidden=true',False),
           ('inside','closed','img.className="blocked"','',False),
           ('closed','closed','','',True)]
    for n,(label,mode,prepare,attr,allow) in enumerate(cases):
        configure(env)
        env.patch(rules=[dict(id='no',name='private',enabled=True,matches=['127.0.0.1'],
                        exclude='.blocked',include='',css='',action='inherit',overrides={})])
        path='/picture-'+label
        e.PAGES[path]=f'''<!doctype html><main><section {attr}><x-card id=pic></x-card></section></main>
          <script>const img=document.createElement('img');img.width=160;img.height=85;
          pic.attachShadow({{mode:"{mode}"}}).append(img);
          img.addEventListener('contextmenu',e=>{{e.preventDefault();window.clicked=true}})
          {prepare}</script>'''
        p=env.open(path)
        try:
            src=image(p,n+50)
            p.evaluate('s=>img.src=s',src)
            p.wait_for_timeout(235)
            p.mouse.click(40,42,button='right')
            assert p.evaluate('window.clicked')
            menu(env,p,src)
            if allow:
                e.check('direct image request works '+label,wait_for(p,lambda:len(Simulated.events)==1 and
                        p.locator('pt-overlay .card .output').all_text_contents()==['Safe picture result'],1750))
            else:
                p.wait_for_timeout(515)
                e.check('blocked image cannot be read or previewed '+label,not Simulated.events and
                        not p.locator('pt-overlay .card').count())
        finally:
            p.close()


def errors_stay_private(env):
    for kind in ('echo','denied-http'):
        configure(env,kind)
        providers=env.settings_dict()['providers']
        providers[0]['apiKeys']=['3yzQ2']
        env.patch(providers=providers)
        e.PAGES['/echo-'+kind]='<!doctype html><main><p>Public text about an autumn drive.</p></main>'
        page=env.open('/echo-'+kind)
        try:
            env.set_active(page,True)
            error=page.locator('pterror')
            assert wait_for(page,lambda:error.count()==1,3400)
            note=error.get_attribute('title') or ''
            e.check(kind+' hides short authentication and untrusted diagnostics from the site',
                    '401' in note and all(v not in page.locator('body').inner_html() for v in ['3yzQ2','short-echo']))
        finally:
            page.close()


def incomplete_picture(env):
    configure(env,'broken')
    p=env.open('/image-main')
    try:
        src=image(p,44)
        menu(env,p,src)
        error=p.locator('pt-overlay .card .error')
        e.check('an interrupted image stream cannot become a translation',wait_for(p,lambda:error.count()==1,7400)
                and 'Incomplete response' not in p.locator('pt-overlay .card').inner_text())
        before=len(Simulated.events)
        Simulated.kind='success'
        if error.count():
            error.click(timeout=1700)
        e.check('manual retry skips an incomplete result and requests the image again',
                wait_for(p,lambda:len(Simulated.events)==before+1 and
                         p.locator('pt-overlay .card .output').all_text_contents()==['Safe picture result'],2600))
    finally:
        p.close()


def bounded_image(env):
    configure(env)
    p=env.open('/image-main')
    try:
        src=p.evaluate("""()=>{
          const c=document.createElement('canvas')
          c.width=c.height=1580
          const ctx=c.getContext('2d'),pixels=ctx.createImageData(c.width,c.height)
          let x=447
          for(let i=0;i<pixels.data.length;i++){
             x^=x<<13;x^=x>>>17;x^=x<<5;pixels.data[i]=x&255
          }
          ctx.putImageData(pixels,0,0)
          return c.toDataURL()
        }""")
        assert len(src)>6*1024*1024
        menu(env,p,src)
        e.check('a large transparent PNG is sent within the image byte limit',
                wait_for(p,lambda:bool(Simulated.events),8000) and Simulated.events[0][2]<=4*((4194304+2)//3)
                and Simulated.events[0][1]=='data:image/jpeg;base64')
        e.check('large image translation returns',wait_for(p,lambda:p.locator('pt-overlay .card .output').all_text_contents()==['Safe picture result']))
    finally:
        p.close()


def explicit_image_sources(env):
    # Trusted Chromium contextmenu target, followed by the local browser
    # callback fixture. Browsers need not expose image actions on every surface.
    for i,kind in enumerate(['map','map-hidden','map-denied','input','canvas','player','normal','canvas-denied','input-changed']):
        configure(env)
        if kind.endswith('denied'):
            env.patch(rules=[dict(id='deny',enabled=True,name='site',matches=['127.0.0.1'],
                                 action='inherit',exclude='.skipme',include='',css='',overrides={})])
        html='<img id=photo width=180 height=100>'
        expected='IMG'
        if kind.startswith('map'):
            expected='AREA'
            hidden='translate=no' if kind=='map-hidden' else ''
            html=f'''<img id=photo width=180 height=100 usemap="#plan" {hidden}>
              <map name=plan><area class=skipme shape=rect coords="0,0,150,90" href="#local"></map>'''
        elif kind.startswith('canvas'):
            expected='CANVAS'
            html='<canvas id=photo class=skipme width=180 height=100></canvas>'
        elif kind.startswith('input'):
            expected='INPUT'
            html='<form><input type=image id=photo width=180 height=100></form>'
        elif kind=='player':
            html='''<div style="width:360px;height:180px;position:relative"><video width=360 height=180></video>
              <img id=photo width=180 height=100 style="position:absolute;top:0;left:0"></div>'''
        path='/surface-'+kind
        e.PAGES[path]='<!doctype html><main>'+html+'''</main><script>
            document.addEventListener('contextmenu',e=>{e.preventDefault();window.seen=e.target.tagName})
            </script>'''
        p=env.open(path)
        try:
            if expected=='CANVAS':
                src=p.evaluate("""()=>{const ctx=photo.getContext('2d');ctx.fillStyle='blue'
                    ctx.fillRect(0,0,180,100);return photo.toDataURL()}""")
            else:
                src=image(p,i*7+5)
                p.evaluate("src=>photo.src=src",src)
            p.wait_for_timeout(265)
            p.mouse.click(55,42,button='right')
            assert p.evaluate("window.seen")==expected
            if kind=='input-changed':
                p.evaluate("photo.type='password'")
            menu(env,p,src)
            allowed=kind in ('map','input','canvas','normal')
            if allowed:
                e.check('explicit image from '+kind,wait_for(p,lambda:
                        p.locator('pt-overlay .card .output').all_text_contents()==['Safe picture result']) and
                        len(Simulated.events)==1)
            else:
                p.wait_for_timeout(610)
                e.check('image is protected in '+kind,not Simulated.events and not p.locator('pt-overlay .card').count())
        finally:
            p.close()


if __name__=='__main__':
    with local_browser(Path(e.EXT),Simulated) as env:
        frames(env)
        actual_image(env)
        disable_image(env)
        failover(env)
        component_images(env)
        explicit_image_sources(env)
        errors_stay_private(env)
        incomplete_picture(env)
        bounded_image(env)
    print(f'{sum(e.results)}/{len(e.results)} 通过')
    sys.exit(0 if all(e.results) else 1)
