"""An individually translated paragraph in a frame must enable tab-wide controls at any shadow depth."""
import sys
from local_browser import local_browser
from run_e2e import PAGES


def check(env):
    env.settings(smartContext={"enabled": False}, displayMode="bilingual")
    for depth in [0, 1, 3]:
        PAGES["/frame-prop"] = '<iframe src="/inside-prop" width="620" height="400"></iframe>'
        PAGES["/inside-prop"] = '<html lang="en"><title>Inner</title><div id="mount"></div></html>'
        page = env.open("/frame-prop")
        frame = page.frames[1]
        frame.wait_for_selector("#mount", state="attached")
        frame.evaluate("""depth => {
          let root = document.querySelector('#mount');
          for (let i=0; i<depth; i++) root = root.attachShadow({mode:'open'}).appendChild(document.createElement('div'));
          const p = root.appendChild(document.createElement('p')); p.tabIndex=0;
          p.textContent='An actual sentence at shadow depth ' + depth; p.focus(); window.focus();
          const r = document.createRange(); r.selectNodeContents(p.firstChild);
          const s = p.getRootNode().getSelection(); s.removeAllRanges(); s.addRange(r);
        }""", depth)
        env.command("translate-selection", page)
        frame.locator("pt-translation").get_by_text("译:", exact=False).wait_for()
        assert env.state(page)["translated"] == 1, ("popup count", depth)
        env.command("cycle-display", page)
        env.options.wait_for_function("async () => (await chrome.storage.local.get('settings')).settings.displayMode === 'translationOnly'")
        env.patch(displayMode="bilingual")
        page.close()
    print("3 shadow/frame depths passed popup and keyboard checks")


if __name__ == "__main__":
    with local_browser(sys.argv[1] if len(sys.argv) > 1 else ".output/chrome-mv3") as env:
        check(env)
