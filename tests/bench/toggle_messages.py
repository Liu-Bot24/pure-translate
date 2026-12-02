"""Count tab messages on the available-tab toolbar path in an installed local extension."""
import json
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "e2e"))
from local_browser import local_browser
from run_e2e import PAGES


if __name__ == "__main__":
    with local_browser(sys.argv[1] if len(sys.argv)>1 else ".output/chrome-mv3") as env:
        env.settings(smartContext={"enabled":False})
        PAGES["/toggle-bench"] = '<html lang="en"><title></title><body></body></html>'
        page = env.open("/toggle-bench")
        tab = env.tab(page)
        ready = env.options.evaluate("""async id => {
          for(let i=0;i<30;i++){
            try { if(await chrome.tabs.sendMessage(id,{type:'getState'},{frameId:0})) return true; } catch {}
            await new Promise(resolve=>setTimeout(resolve,50));
          }
          return false;
        }""", tab["id"])
        assert ready, "content script did not register"
        env.worker.evaluate("""() => {
          const send=chrome.tabs.sendMessage.bind(chrome.tabs);
          self.calls=[];
          chrome.tabs.sendMessage=(id,m,...rest)=>{ self.calls.push(m.type+(m.withLanguage?' +language':'')); return send(id,m,...rest); };
        }""")
        counts=[]
        for i in range(8):
            active = i % 2 == 0
            env.worker.evaluate("self.calls=[]")
            response=env.message({"type":"setTabState","active":active,"tabId":tab["id"]})
            assert response["available"] and response["active"] == active
            calls=env.worker.evaluate("self.calls.filter(s=>s==='getState'||s==='getState +language'||s==='setState')")
            assert "setState" in calls
            counts.append(len(calls))
        print(json.dumps({"state_messages_per_toggle":counts}))
