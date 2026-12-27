"""Replay UI properties on built MV3 packages, optionally on a repair and its parent.

python tests/e2e/ui_history.py [--history] [commit ...]
All historical source, build products and browser profiles stay inside this worktree.
"""
import argparse
import io
import subprocess
import tempfile
import zipfile
from contextlib import contextmanager
from pathlib import Path

from local_browser import local_browser

ROOT = Path(__file__).resolve().parents[2]


@contextmanager
def package_at(rev,extension=None):
    if not rev:
        yield extension or ROOT / ".output/chrome-mv3"
        return
    with tempfile.TemporaryDirectory(dir=ROOT / ".output") as tmp:
        folder = Path(tmp)
        archive = subprocess.check_output(["git", "archive", "--format=zip", rev, "src", "public",
                                           "package.json", "wxt.config.ts", "tsconfig.json"], cwd=ROOT)
        with zipfile.ZipFile(io.BytesIO(archive)) as z:
            z.extractall(folder)
        subprocess.run(["node", "node_modules/wxt/bin/wxt.mjs", "build", str(folder), "--level", "silent"],
                       cwd=ROOT, check=True, capture_output=True, timeout=60)
        extension = folder / ".output/chrome-mv3"
        assert extension.is_dir(), "no historical package"
        yield extension


def icons(env):
    for size in (16,32,48,96,128):
        bounds = env.options.evaluate("""async n => {
          const image = new Image(); image.src='/icon/'+n+'.png'; await image.decode();
          const canvas=document.createElement('canvas'); canvas.width=canvas.height=n;
          const ctx=canvas.getContext('2d'); ctx.drawImage(image,0,0);
          const rgba=ctx.getImageData(0,0,n,n).data;
          const xs=[],ys=[];
          for(let i=0;i<n*n;i++) if(rgba[4*i+3]>=128){ xs.push(i%n);ys.push(Math.floor(i/n)); }
          return [Math.min(...xs),Math.min(...ys), Math.max(...xs)+1,Math.max(...ys)+1];
        }""", size)
        assert bounds == [0,0,size,size], (size,bounds)


def popup(env):
    p=env.context.new_page()
    p.add_init_script("""(() => {
      const detected=sessionStorage.getItem('fixture-language') || 'en';
      chrome.tabs.query=async()=>[{id:1,url:'http://127.0.0.1/'}];
      const send=chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage=(m,...args)=>{
        if(m.type!=='getTabState') return send(m,...args);
        requestAnimationFrame(()=>requestAnimationFrame(()=>document.documentElement.dataset.fixtureReady='true'));
        return Promise.resolve({available:true,active:false,language:detected,context:'none',translated:0,total:0,done:0,failed:0,
          usage:{requests:0,reads:0,reused:0}});
      };
    })()""")
    p.goto(f"chrome-extension://{env.ext_id}/popup.html")
    p.locator("#toggle").wait_for()
    return p


def popup_title(env):
    p=popup(env)
    for lang, title in [('en','Pure Translate'),('zh','纯净翻译'),('en','Pure Translate')]:
        env.patch(uiLanguage=lang)
        p.wait_for_timeout(200)
        assert p.title()==title,(lang,p.title())
    p.close()


def detected_labels(env, neutral=False):
    p=popup(env)
    for ui in ['en','zh']:
        env.patch(uiLanguage=ui)
        for code in (['zh','zh-tw'] if neutral else ['zh-tw','zh-hant','zh-hk','zh-cn']):
            p.evaluate("c=>sessionStorage.setItem('fixture-language',c)",code)
            p.reload()
            p.locator("html[data-fixture-ready]").wait_for(state="attached",timeout=5000)
            label=p.locator(".detected").inner_text()
            expected=('Chinese' if ui=='en' else '中文') if code=='zh' else ('简体中文' if code=='zh-cn' else '繁體中文')
            assert label==expected,(ui,code,label,expected)
    p.close()


def backup(env, mode):
    # Freeze the form's last render. The separate extension page writes a newer storage record.
    form=env.context.new_page()
    form.add_init_script("""(() => {
      chrome.storage.onChanged.addListener=()=>{};
      const original=URL.createObjectURL.bind(URL);
      URL.createObjectURL=blob=>{
        window.captured=blob.text().then(JSON.parse);
        document.documentElement.dataset.backupReady='true';
        return original(blob);
      };
      HTMLAnchorElement.prototype.click=function(){ if(!this.download) throw Error('unexpected link'); };
    })()""")
    for old,new in [('en','ja'),('de','fr'),('zh-TW','en')]:
        initial=env.settings_dict(targetLang=old,theme='light')
        if mode=='presence': initial.pop('targetLang')
        env.options.evaluate("s=>chrome.storage.local.set({settings:s})",initial)
        form.goto(f"chrome-extension://{env.ext_id}/options.html#advanced")
        form.reload()
        form.locator("#exportSettings").wait_for()
        if mode!='presence':
            env.options.evaluate("s=>chrome.storage.local.set({settings:s})",{**initial,'targetLang':new,'theme':'dark'})
        form.click("#exportSettings")
        form.locator("html[data-backup-ready]").wait_for(state="attached",timeout=5000)
        captured=form.evaluate("window.captured")
        if mode=='presence': assert 'targetLang' not in captured, captured.get('targetLang')
        elif mode=='target': assert captured['targetLang']==new,(old,new,captured['targetLang'])
        else: assert (captured['targetLang'],captured['theme'])==(new,'dark'),(captured['targetLang'],captured['theme'])
    form.close()


def appearance(env):
    p=env.options
    p.click("#nav-appearance")
    for lang in ['en','zh']:
        for scale in [100,160]:
            env.patch(uiLanguage=lang,fontScale=scale)
            p.wait_for_timeout(150)
            for width in [761,1000,1080,1280,1320,1440,1600,1920,2560,3400]:
                p.set_viewport_size({'width':width,'height':900})
                good=p.evaluate("""() => {
                  const samples=[...document.querySelectorAll('.style-tile :is(pt-translation,pttranslation)')];
                  return samples.length>0 && samples.every(el=>{
                    const r=document.createRange(); r.selectNodeContents(el);
                    const boxes=[...r.getClientRects()].filter(b=>b.width>1);
                    return boxes.length && Math.max(...boxes.map(b=>b.top))<Math.min(...boxes.map(b=>b.bottom))-3;
                  });
                }""")
                assert good,(lang,scale,width)


CASES={'5ee27a6':icons,'869a493':popup_title,'a0540cd':lambda e:detected_labels(e),
       '7a70a1b':lambda e:detected_labels(e,True),'a0b72bd':lambda e:backup(e,'presence'),
       'ecb5afc':lambda e:backup(e,'target'),'f3c048a':lambda e:backup(e,'snapshot'),'94c2d50':appearance}


def check(ref,commit,extension=None):
    with package_at(ref,extension) as ext, local_browser(ext) as env:
        env.settings()
        try:
            CASES[commit](env)
        except AssertionError as e:
            return False,str(e)
        return True,''


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    source=parser.add_mutually_exclusive_group()
    source.add_argument('--history',action='store_true')
    source.add_argument('--extension',type=Path)
    parser.add_argument('commits',nargs='*')
    args=parser.parse_args()
    failed=False
    for commit in args.commits or CASES:
        revisions=[(commit+'^',False),(commit,True)] if args.history else [(None,True)]
        for ref,expected in revisions:
            try:
                passed,detail=check(ref,commit,args.extension)
                print(commit,ref or 'worktree','PASS' if passed else 'FAIL',detail,flush=True)
                failed |= passed!=expected
            except Exception as e:
                print(commit,ref or 'worktree','ERROR',str(e)[:420],flush=True)
                failed=True
    raise SystemExit(int(failed))
