"""Time a toolbar toggle to visible first translation, with a primed local cache and fresh page DOMs."""
import json
import statistics
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "e2e"))
from local_browser import local_browser
from run_e2e import PAGES, requests_log


def main(ext):
    PAGES["/first"] = '<html lang="en"><title>Local article</title><main>' + ''.join(
        f'<p id="p{i}">Here is a sentence about the local harbour number {i}.</p>' for i in range(500)) + '</main></html>'
    with local_browser(ext) as env:
        env.settings(smartContext={"enabled": False}, translateTitle=False, preloadPx=0)
        samples = []
        for i in range(10):
            page = env.open("/first")
            tab = env.tab(page)
            env.options.wait_for_function("id => chrome.tabs.sendMessage(id,{type:'getState'},{frameId:0}).then(Boolean,()=>false)", arg=tab["id"])
            before = len(requests_log)
            page.evaluate("""() => {
              window.first = null;
              const p = document.querySelector('#p0');
              const observer = new MutationObserver(() => {
                if (!p.querySelector('pt-translation')?.textContent.includes('译:')) return;
                window.first = performance.now() - window.started;
                observer.disconnect();
              });
              observer.observe(p,{subtree:true,childList:true,characterData:true});
              window.started = performance.now();
            }""")
            env.message({"type":"setTabState","tabId":tab["id"],"active":True})
            page.wait_for_function("window.first !== null")
            if i:
                assert before == len(requests_log), "measured iteration contacted the local model"
                samples.append(page.evaluate("window.first"))
            page.close()
        print(json.dumps({"paragraphs":500,"ms":samples,"median_ms":statistics.median(samples),"measured_model_calls":0}))


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv)>1 else ".output/chrome-mv3")
