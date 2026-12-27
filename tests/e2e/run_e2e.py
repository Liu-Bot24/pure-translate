"""Browser checks for what unit tests cannot see: the extension loaded into a real Chromium.

Usage: python tests/e2e/run_e2e.py [extension dir] [group ...]
Groups: ui, fullscreen, frames, context, cost, spa, keys, requests, guard, large, usage, language, turned, hold, controls, aria, layout, inplace, layout-guard, rich, ownership, normal, social-input, header-intro, elements, actions, visibility, cross-site, scope, paint.
No group runs all of them.
The extension dir defaults to .output/chrome-mv3 (run `pnpm build` first).

Two local servers are started: the test pages, and a stand-in for an OpenAI-compatible
model that records every request. Nothing leaves this machine.
"""
import json
import os
import re
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
ARGS = sys.argv[1:]
EXT = os.path.abspath(ARGS[0]) if ARGS and os.path.isdir(ARGS[0]) else os.path.join(ROOT, ".output", "chrome-mv3")
GROUPS = [a for a in ARGS if not os.path.isdir(a)] or [
    "ui", "fullscreen", "frames", "context", "spa", "cost", "keys", "requests", "guard", "large", "usage",
    "language", "turned", "hold", "controls", "aria", "layout", "inplace", "layout-guard", "rich", "ownership", "normal",
    "social-input", "header-intro", "elements", "actions", "visibility", "cross-site", "scope", "paint",
]  # cost revisits a page spa wants unread

# Pages a model is asked to read need about 1000 characters that want translating: three
# paragraphs of some 400 each.
ASTRO = ["The telescope gathers faint light from distant galaxies and focuses it onto a sensitive detector. "
         "Each night the observers open the dome only after the wind has dropped, because even a gentle gust shakes the long tube. "
         "The detector is cooled far below freezing so that its own warmth does not drown the weak signal arriving from deep space.",
         "Astronomers compare the spectrum of each star with laboratory measurements to learn what it is made of. "
         "Dark lines at fixed places reveal hydrogen, helium and heavier elements that were forged inside older generations of stars. "
         "A small shift of the whole pattern towards red or blue also tells them how quickly the star is moving away or closer.",
         "A long exposure reveals thousands of galaxies in a patch of sky smaller than a grain of sand held at arm's length. "
         "Some of them are so far away that their light set out before the Sun and the planets had even formed from their cloud. "
         "Counting and measuring them helps cosmologists estimate how fast the universe has been expanding over billions of years. "
         "Every new survey adds faint smudges that no earlier instrument could separate from the dark background."]
COOK = ["This recipe starts with onions cooked slowly in butter until they turn soft and golden brown. "
        "Use a wide heavy pan so that the heat spreads evenly and nothing catches on the bottom while you are busy with the stock. "
        "When the onions smell sweet, pour in the rice and keep stirring until every grain is coated and looks slightly glassy.",
        "Add the stock a ladle at a time and stir the rice until each addition has been absorbed. "
        "Keep the stock hot in a second pot on the next burner, because cold liquid stops the cooking and makes the grains turn hard. "
        "After about eighteen minutes the rice should be tender but still have a little bite left right in the very middle.",
        "Season the dish at the end, because the cheese already brings a good amount of salt. "
        "Take the pan off the heat, beat in a knob of cold butter and the grated cheese, then cover it and let it rest for two minutes. "
        "The texture should be loose enough to spread slowly across a warm plate rather than standing up in a firm heap. "
        "Leftovers can be shaped into small cakes the next day and fried until both sides are crisp and brown."]
# The site that swaps pages has sentences of its own: ones another group translated would come
# from the cache, and a page that needs nothing from a model is not read.
SKY = ["The planetarium dome is forty metres wide and shows the night sky as it looked from this valley a thousand years ago. "
       "Visitors lie back in soft chairs while the projector slowly turns the stars around the pole, faster than any real night. "
       "A guide points out the patterns that farmers once used to decide when to sow their barley and when to bring in the sheep.",
       "Beneath the dome a small museum keeps the brass instruments that the first observers carried up the hill on mules. "
       "Their notebooks lie open in glass cases, full of careful sketches of comets, eclipses and a bright new star that faded. "
       "Some pages are stained with candle wax, a reminder that they worked through long cold nights without any electric light.",
       "On clear evenings the old telescope in the tower is opened to the public for an hour after the last show has ended. "
       "Children queue on the spiral stairs to see the rings of Saturn, which always look smaller and sharper than they expect. "
       "Many of them come back years later as students, and a few have gone on to work at the great mountain observatories."]
COOK_LATE = "Serve the recipe at once on warm plates, with a little more grated cheese on top."
# Long enough for a model to be asked to read it, and nothing in it needs translating into Chinese.
ZH_LONG = ["这一页的正文从头到尾都是中文，篇幅也足够长，长到智能上下文愿意去读它。可是这里没有任何一段文字需要翻译成中文，所以读它只会白白花掉一次模型调用。",
           "第二段继续用中文写：翻译开着的时候，扩展会先看每一段是不是已经是目标语言，是的话就直接跳过，不会把它发给任何翻译服务，也不应该为它去读整个页面。",
           "第三段还是中文。一个页面如果没有哪怕一段需要翻译，那么为它生成摘要和术语表就没有任何人会用到，这正是这里要确认不再发生的事情。"]
COST = ["Engineers measured the bridge cables every winter to learn how the steel aged in the salty wind. "
        "They climbed the towers on calm mornings, clipped to safety lines, and tapped each strand to listen for a duller note. "
        "Over twenty years the readings showed that the coating mattered far more than the thickness of the wires themselves.",
        "The survey boat mapped the estuary floor with sonar while gulls followed the slow white wake. "
        "Shifting sandbanks had moved the deep channel almost a hundred metres to the east since the charts were last drawn up. "
        "The harbour office now publishes a fresh map every spring so that pilots can plan their approach to the busy quay.",
        "A retired lighthouse keeper still logs the tides each morning in a ledger older than the pier. "
        "His handwriting fills page after page with heights, times and short remarks about the weather and passing ships. "
        "Historians have started to copy the ledger because it records storms that the official archives somehow never kept. "
        "The local school borrows a few pages each autumn to show pupils how the coast has changed in one lifetime."]

SPA = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>loading</title></head><body>
<button id="go">go</button><button id="goc">goc</button><button id="fs">fs</button><main id="main"></main>
<script>
document.getElementById('fs').addEventListener('click', () => document.getElementById('main').requestFullscreen());
const PAGES = { '/spa/a': { title: 'Astronomy notes', paras: %s }, '/spa/b': { title: 'Cooking page', paras: %s }, '/spa/c': { title: '中文页面', paras: %s } };
document.getElementById('goc').addEventListener('click', () => { history.pushState({}, '', '/spa/c'); render(); });
function render() {
  const page = PAGES[location.pathname];
  document.title = page.title;
  const main = document.getElementById('main');
  main.replaceChildren(...page.paras.map((text) => Object.assign(document.createElement('p'), { textContent: text })));
}
document.getElementById('go').addEventListener('click', () => { history.pushState({}, '', '/spa/b'); render(); });
window.addLate = () => document.getElementById('main').append(Object.assign(document.createElement('p'), { textContent: %s }));
render();
</script></body></html>""" % (json.dumps(SKY), json.dumps(COOK), json.dumps(ZH_LONG), json.dumps(COOK_LATE))

LONG = " ".join(ASTRO) * 6  # more than 1000 characters of prose
GUARD = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Guard</title>
<style>.wrap{width:640px;position:relative}.wrap video{display:block;width:640px;height:360px;background:#000}</style></head><body>
<div id="app">
  <video id="hidden-root" style="display:none"></video>
  <p id="body-text">%s</p>
  <div id="shadow-host"></div>
  <article id="long-article"><div class="media"><video id="hidden-article" style="display:none"></video></div><p id="article-text">%s</p></article>
  <section id="short-card"><div class="holder"><video id="late" style="display:none"></video></div><p id="card-text">%s</p></section>
  <div class="wrap" id="player"><video id="visible"></video><div id="overlay">Play this video now and enjoy the show tonight</div></div>
  <div id="post"><p id="post-text">%s</p><video id="in-post" style="display:block;width:640px;height:360px;background:#000"></video></div>
  <div id="cplayer" style="width:640px"><div class="inner"><video id="clate" style="display:none"></video></div><div id="captions" style="height:140px">Caption line one for the viewers at home. Caption line two follows right here.</div></div>
  <div id="tplayer" style="width:640px"><video style="display:block;width:640px;height:360px;background:#000"></video><div id="transcript"><div id="transcript-text">%s</div></div></div>
  <div class="wrap" id="pa"><video id="mv"></video><div id="pa-ctl">Pause the show and rewind ten seconds</div></div>
  <div id="pb" style="width:640px"><div id="pb-ctl">Resume the show and skip ahead thirty seconds</div></div>
  <div id="tiny" style="width:300px"><div class="frame" style="width:32px;height:32px"><video style="display:block;width:32px;height:32px;background:#000"></video><p>Live</p></div><div id="tiny-ctl">Mute this little preview and open the big player instead</div></div>
  <div class="video-js" id="vjs" style="width:640px;height:120px"></div>
  <p id="wander">This paragraph is moved into the player right after its translation was requested.</p>
  <button id="fs">fullscreen</button>
</div>
<script>
document.getElementById('shadow-host').attachShadow({ mode: 'open' }).innerHTML =
  '<div class="shell" style="width:640px"><video style="display:block;width:640px;height:360px;background:#000"></video>' +
  '<div id="shadow-caption">Skip the intro and jump straight to the best part of the show</div></div>' +
  '<p id="shadow-prose">A paragraph in the same shadow tree, outside the player, is ordinary text and gets translated.</p>';
window.moveIntoPlayer = () => document.getElementById('vjs').append(document.getElementById('wander'));
window.showCaptioned =() => { const v = document.getElementById('clate'); v.style.cssText = 'display:block;width:640px;height:360px;background:#000'; document.getElementById('app').append(document.createElement('span')); };
window.moveVideo = () => document.getElementById('pb').prepend(document.getElementById('mv'));
document.getElementById('fs').addEventListener('click', () => document.getElementById('player').requestFullscreen());
window.addParagraph = (id) => document.getElementById('app').append(Object.assign(document.createElement('p'), { id, textContent: 'Another paragraph arrives on the page while the video is being watched in fullscreen.' }));
window.showLate =() => { const v = document.getElementById('late'); v.style.cssText = 'display:block;width:640px;height:360px;background:#000'; v.parentElement.style.width = '640px'; document.getElementById('app').append(document.createElement('span')); };
</script></body></html>""" % (ASTRO[0], LONG, COOK[0], LONG, LONG)

READ = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Reading page</title></head><body>
<main><p id="p1">%s</p><p id="p2">%s</p><p id="p3">%s</p></main>
<input id="field" value="">
<div id="stage" style="width:200px;height:100px;background:#222"></div>
<button id="fs">fs</button>
<script>document.getElementById('fs').addEventListener('click', () => document.getElementById('stage').requestFullscreen());</script>
</body></html>""" % tuple(ASTRO)

ZH = """<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>中文页面</title></head><body>
<main><p>这个页面上的文字本来就是中文，翻译它没有任何意义，所以每一段都应该被跳过。</p>
<p>第二段同样是中文，用来确认弹窗会说明这里没有需要翻译的内容，而不是只显示一个进度。</p>
<p id="mixed">使用 TypeScript 和 React 开发 Chrome extension 的 content script</p></main></body></html>"""

FRAMES = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Frames</title></head><body>
<p id="top-text">%s</p>
<div id="box"><iframe id="inner" src="/inner" style="width:700px;height:200px"></iframe></div>
<button id="fsbox">fs</button>
<script>document.getElementById('fsbox').addEventListener('click', () => document.getElementById('box').requestFullscreen());</script>
</body></html>""" % "The ferry leaves the island at seven and returns in the late afternoon, weather permitting."

INNER = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Inner</title></head><body>
<p id="inner-text">%s</p></body></html>""" % "Passengers with bicycles board first and wait on the lower deck until the ramp is raised."

# Sentences of their own: one another group has translated would be answered from the cache.
FEED_TEXTS = ("The harbour pilot boards each tanker well before it reaches the narrow channel at dawn.",
              "Bakers in the old quarter still knead the sourdough by hand long before the first tram.",
              "The loaves then rest under linen cloths until the stone oven has reached its full heat.")
FEED = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Feed</title></head><body>
<article id="a"><p id="a1">%s</p></article>
<div style="height:4000px"></div>
<article id="b"><p id="b1">%s</p><div style="height:4000px"></div><p id="b2">%s</p></article>
</body></html>""" % FEED_TEXTS

ZH_PAGE = """<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>中文长页面</title></head><body>
<main>%s</main></body></html>""" % "".join(f"<p>{text}</p>" for text in ZH_LONG)

COST_PAGE = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Harbour notes</title></head><body>
<main>%s</main></body></html>""" % "".join(f"<p>{text}</p>" for text in COST)

# The foreground assertion below expects a context request. Use more than
# 1,000 uncached characters, so the test actually exercises that path.
HIDDEN = ["Night trains still cross the viaduct twice a week, carrying freight that the motorway cannot take. "
          "A small depot beside the old station holds enough supplies to keep the town running when roads close in winter. "
          "The crew checks the wagons one last time before the engine climbs out of the valley and disappears among the trees.",
          "The signalman keeps a paper timetable pinned beside the levers although the screens have long replaced it. "
          "It shows where the passenger train once stopped to collect letters from the villages along the river. "
          "On the back someone has written the names of every driver who worked the route during its first ten years.",
          "On foggy mornings the whole valley hears the horn well before the locomotive comes round the bend. "
          "The sound travels across the water and echoes off a line of stone houses at the foot of the hill. "
          "When the last carriage reaches the tunnel the station keeper walks along the platform to turn off the lamps. "
          "Only the red light above the track stays on until the morning shift arrives."]
HIDDEN_PAGE = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Viaduct</title></head><body>
<main>%s</main></body></html>""" % "".join(f"<p>{text}</p>" for text in HIDDEN)

BANK = "The bank was steep and muddy after a week of rain."
# Too short for a model to be asked to read: the sentence is translated with nothing known of a page.
BANK_ALONE = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Note</title></head><body><p id="bank">%s</p></body></html>""" % BANK
RIVER = ["Walkers on the riverbank path are asked to keep dogs on a lead while the swans are nesting. "
         "The birds return to the same reed beds every year and will leave a nest for good if they are disturbed too often. "
         "Wardens put up small signs at both gates in March and take them down again once the cygnets can swim well. "
         "Anglers are also asked to keep away from the marked stretch until the end of June, when the young birds have grown. "
         "Anyone who finds an injured swan should call the wardens rather than try to lift the bird themselves.",
         "Volunteers rebuilt the footbridge last spring with oak beams cut from the estate woodland nearby. "
         "The old crossing had rotted from below, and the parish could not afford the steel design the council first proposed. "
         "Over six weekends the group sawed, shaped and bolted the timber by hand, with a retired carpenter checking each joint. "
         "A small plaque on the handrail now lists everyone who helped, from schoolchildren to a ninety year old blacksmith. "
         "The parish hopes to repair the stepping stones further upstream in the same way once the summer floods have passed."]
BANK_PAGE = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>River walk</title></head><body>
<main><p id="bank">%s</p>%s</main></body></html>""" % (BANK, "".join(f"<p>{text}</p>" for text in RIVER))

KEYS_PAGE = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Keys</title></head><body>
<p>The orchard keeps forty kinds of apple, some of them planted by monks more than three centuries ago.</p></body></html>"""

# Sentences of their own, short enough that the page is not read: every request is a translation.
QUEUE = ["The night bus stops at the hospital gate every twenty minutes until the morning shift begins.",
         "A small bakery beside the station opens at five and sells out of rye bread before the first train.",
         "The museum lends telescopes to schools for a month at a time, with a booklet of easy targets.",
         "Fishermen mend their nets on the quay on Sundays and sell what is left of the catch from crates.",
         "The old mill wheel turns again since volunteers cleared the channel that feeds it from the hills."]
QUEUE_PAGE = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Queue</title></head><body>
<main>%s</main></body></html>""" % "".join(f"<p>{text}</p>" for text in QUEUE)

# Sentences of their own, short enough that the page is not read.
USAGE = ["The lock keeper lifts the gates by hand when the electric motor fails in a storm.",
         "Every boat that passes is written into a thick ledger kept in a drawer by the stove.",
         "In winter the canal freezes along the banks and the barges wait for a thaw in the basin."]
USAGE_PAGE = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Canal</title></head><body>
<main>%s</main></body></html>""" % "".join(f"<p>{text}</p>" for text in USAGE)

LARGE_PAGE = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Long</title>
<style>#later{display:none} #later.open{display:block} #box{height:300px;overflow:auto}</style></head><body>
<main id="main"></main><script>
const main = document.getElementById('main');
const para = (text, id) => Object.assign(document.createElement('p'), { textContent: text, id: id || '' });
for (let i = 0; i < 2500; i++) main.append(para('Entry ' + i + ' of the long logbook tells how the crew repaired the sails that day.', 'e' + i));
const box = Object.assign(document.createElement('div'), { id: 'box' });
for (let i = 0; i < 300; i++) box.append(para('Note ' + i + ' in the scrolling panel lists what the cook bought at the market.', 'n' + i));
const later = Object.assign(document.createElement('div'), { id: 'later' });
later.append(para('A folded appendix explains how the distances in this logbook were measured at sea.', 'folded'));
main.append(box, later, para('The very last line of the logbook thanks everyone who sailed on this ship.', 'last'));
</script></body></html>"""

# A search result the way Google lays it out: the whole result turned over, and its title and address turned
# back, which puts the title below the address.
TURNED_PAGE = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Results</title><style>
.b8lM7{display:flex} .V9tjod,.V9tjod .LC20lb,.V9tjod .ESMNde{transform:scaleY(-1)} .LC20lb{display:inline-block}
#spun{display:inline-block;rotate:180deg} #moved{display:inline-block;transform:translateY(-1px)}</style></head><body>
<div class="b8lM7"><span class="V9tjod"><a href="#r"><h3 class="LC20lb" id="title">The lighthouse keepers of the northern coast</h3><br>
<div class="ESMNde"><cite>https://lighthouse.test</cite></div></a></span></div>
<p id="snippet">Keepers lived in the tower all winter and wrote down every ship that passed in the night.</p>
<p id="mixed">The ferry leaves at noon, <span id="spun">turned around</span> and <span id="moved">nudged up</span>, every single day.</p>
</body></html>"""

HOLD_PAGE = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Harbour log</title></head><body>
<main><p id="h1">The harbour master keeps a careful log of every ship that enters the bay before dawn.</p>
<p id="h2">Please read the <a id="hl" href="/hold-followed">full report about the northern lighthouse keepers</a> before the meeting starts.</p>
<p id="h3">Fishing boats return to the quay every evening with their nets full of silver herring.</p></main>
<div id="editor" contenteditable="true"><p id="ed">Hello everyone, this is my reply about the harbour.</p></div>
<textarea id="field" rows="4" cols="60">Hello everyone, this reply sits in a plain text field.</textarea></body></html>"""
PAGES = {"/hold": HOLD_PAGE, "/turned": TURNED_PAGE, "/large": LARGE_PAGE, "/usage": USAGE_PAGE, "/keys": KEYS_PAGE, "/queue": QUEUE_PAGE, "/guard": GUARD, "/read": READ, "/zh": ZH, "/frames": FRAMES, "/inner": INNER, "/feed": FEED, "/zhlong": ZH_PAGE, "/cost": COST_PAGE,
         "/hidden": HIDDEN_PAGE, "/bank": BANK_ALONE, "/river": BANK_PAGE}

requests_log = []
delays = {"reading": 0.0, "translate": 0.0}


class Site(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        path = self.path.split("?")[0]
        body = (PAGES.get(path) or SPA).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class Model(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.end_headers()

    def credentials(self):
        return {"auth": self.headers.get("Authorization"), "header": self.headers.get("X-E2E")}

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        system, user = data["messages"][0]["content"], data["messages"][1]["content"]
        if system.startswith("You prepare briefs"):
            kind = "COOK" if "recipe" in user else "ASTRO"
            requests_log.append({"type": "reading", "kind": kind, "at": time.time(), **self.credentials()})
            time.sleep(delays["reading"])
            terms = [{"source": "bank", "target": "河岸"}] if "riverbank" in user else []
            content = json.dumps({"summary": f"SUMMARY-{kind}", "domain": kind.lower(), "terms": terms})
        else:
            texts = json.loads(user)
            requests_log.append({"type": "translate", "texts": texts, "system": system, "at": time.time(), **self.credentials()})
            time.sleep(delays["translate"])
            content = json.dumps([mock_replies.get(t, "译:" + t[:12]) for t in texts], ensure_ascii=False)
        # Token counts the way a real service reports them: four characters a token, roughly.
        usage = {"prompt_tokens": (len(system) + len(user)) // 4, "completion_tokens": max(1, len(content) // 4)}
        body = json.dumps({"choices": [{"message": {"content": content}}], "usage": usage}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def serve(handler):
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server.server_address[1]


results = []
mock_replies = {}


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(("PASS  " if ok else "FAIL  ") + name + (f"  [{detail}]" if detail else ""), flush=True)


def translated(page, selector):
    return page.evaluate("(s) => !!document.querySelector(s)?.querySelector('pttranslation')", selector)


def count(page, selector="pttranslation"):
    return page.evaluate("(s) => document.querySelectorAll(s).length", selector)


def translate_requests(since=0):
    return [r for r in requests_log[since:] if r["type"] == "translate"]


class Env:
    """The browser with the extension loaded, plus the ways a test acts as the user."""

    def __init__(self, context, worker, options, base, model):
        self.context, self.worker, self.options, self.base, self.model = context, worker, options, base, model
        self.ext_id = worker.url.split("/")[2]

    def settings(self, **patch):
        self.options.evaluate("(s) => chrome.storage.local.set({ settings: s })", self.settings_dict(**patch))

    def settings_dict(self, **patch):
        settings = {
            "version": 3, "targetLang": "zh-CN", "pageEngine": "provider:mock", "translateTitle": True, "inputLang": "en",
            "providers": [{"id": "mock", "name": "mock", "kind": "openai", "enabled": True, "baseUrl": f"http://127.0.0.1:{self.model}/v1",
                           "apiKeys": [], "models": [{"id": "m1", "label": "", "enabled": True, "custom": True, "temperature": None,
                                                      "maxTokens": None, "reasoning": "", "body": ""}], "defaultModel": "m1"}],
            "rules": [{"id": "r1", "name": "b", "enabled": True, "matches": ["127.0.0.1/spa/b"], "action": "inherit",
                       "overrides": {"displayStyle": "card"}, "include": "", "exclude": "", "css": "", "hideFloating": False}],
        }
        settings.update(patch)
        return settings

    def patch(self, **patch):
        self.options.evaluate(
            "async (p) => { const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, ...p } }); }",
            patch)

    def stored(self, key):
        return self.options.evaluate("async (k) => (await chrome.storage.local.get('settings')).settings[k]", key)

    def open(self, path, width=None, height=None):
        page = self.context.new_page()
        if width:
            page.set_viewport_size({"width": width, "height": height})
        page.goto(self.base + path)
        page.bring_to_front()
        return page

    def tab(self, page):
        return self.options.evaluate(
            "async (url) => { const t = (await chrome.tabs.query({})).find((t) => t.url && t.url.startsWith(url)); return { id: t.id, url: t.url }; }",
            page.url.split("#")[0])

    def message(self, message):
        return self.options.evaluate("(m) => chrome.runtime.sendMessage(m)", message)

    def set_active(self, page, active):
        return self.message({"type": "setTabState", "tabId": self.tab(page)["id"], "active": active})

    def state(self, page):
        return self.message({"type": "getTabState", "tabId": self.tab(page)["id"]})

    def command(self, name, page):
        """A keyboard shortcut, delivered the way the browser delivers it."""
        self.worker.evaluate("([name, tab]) => chrome.commands.onCommand.dispatch(name, tab)", [name, self.tab(page)])

    def menu_click(self, item, page, selection=None, frame_id=0):
        info = {"menuItemId": item, "frameId": frame_id}
        if selection is not None:
            info["selectionText"] = selection
        self.worker.evaluate("([info, tab]) => chrome.contextMenus.onClicked.dispatch(info, tab)", [info, self.tab(page)])

    def watch_menus(self):
        """Chrome cannot be asked what a menu item says, so every write to one is recorded."""
        self.worker.evaluate("""() => {
            if (self.__menus) return;
            self.__menus = {};
            const { create, update, removeAll } = chrome.contextMenus;
            chrome.contextMenus.create = (props, ...rest) => { self.__menus[props.id] = { ...props }; return create.call(chrome.contextMenus, props, ...rest); };
            chrome.contextMenus.update = (id, props, ...rest) => { self.__menus[id] = { ...self.__menus[id], ...props }; return update.call(chrome.contextMenus, id, props, ...rest); };
            chrome.contextMenus.removeAll = (...rest) => { self.__menus = {}; return removeAll.call(chrome.contextMenus, ...rest); };
        }""")

    def menu(self, item):
        return self.worker.evaluate("(id) => self.__menus[id] ?? null", item)

    def popup(self, page):
        """The toolbar popup for a tab, opened as a page so it can be clicked."""
        popup = self.context.new_page()
        popup.add_init_script("""(() => { const tab = %s; const query = chrome.tabs.query.bind(chrome.tabs);
            chrome.tabs.query = (info) => (info && info.active ? Promise.resolve([tab]) : query(info)); })()""" % json.dumps(self.tab(page)))
        popup.goto(f"chrome-extension://{self.ext_id}/popup.html")
        popup.wait_for_selector("#toggle")
        return popup


def select(target, selector):
    target.evaluate("""(s) => { window.focus(); const range = document.createRange(); range.selectNodeContents(document.querySelector(s).firstChild);
        const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); }""", selector)


def group_ui(env):
    print("== 交互: 翻译开关和显示方式")
    env.settings(contextMenu={"page": True, "selection": True, "display": True})
    env.watch_menus()
    page = env.open("/read")
    mark = len(requests_log)

    popup = env.popup(page)
    popup.click("text=/^[仅只]显示译文$/")
    popup.wait_for_timeout(600)
    page.bring_to_front()
    page.wait_for_timeout(600)
    check("弹窗里选显示方式: 没翻译的页面不开始翻译", count(page) == 0 and not requests_log[mark:], f"译文={count(page)}, 请求={len(requests_log[mark:])}")
    check("弹窗里选显示方式: 选择被记下", env.stored("displayMode") == "translationOnly")
    env.patch(displayMode="bilingual")

    env.command("cycle-display", page)
    page.wait_for_timeout(1500)
    check("快捷键切换显示方式: 没翻译的页面不开始翻译", count(page) == 0 and not requests_log[mark:], f"译文={count(page)}, 请求={len(requests_log[mark:])}")
    env.menu_click("pure-translate-display", page)
    page.wait_for_timeout(1500)
    check("右键菜单切换显示方式: 没翻译的页面不开始翻译", count(page) == 0 and not requests_log[mark:], f"译文={count(page)}, 请求={len(requests_log[mark:])}")
    if env.state(page)["active"]:
        env.set_active(page, False)
        page.wait_for_timeout(800)
    env.patch(displayMode="bilingual")

    # A slow reading of the page must not look like nothing happened.
    delays["reading"] = 3.0
    popup.bring_to_front()
    popup.click("#toggle")
    page.bring_to_front()
    page.wait_for_timeout(1200)
    check("点了翻译而模型还在读页面: 看得见的段落马上显示等待标记", count(page, "pttranslation ptspinner") >= 3,
          f"等待标记={count(page, 'pttranslation ptspinner')}")
    delays["reading"] = 0.0
    page.wait_for_function("document.querySelectorAll('pttranslation').length >= 3 && !document.querySelector('ptspinner')", timeout=20000)
    popup.bring_to_front()
    popup.wait_for_timeout(700)
    check("翻译后: 弹窗的主按钮变成显示原文", popup.inner_text("#toggle").split()[0] == "显示原文", popup.inner_text("#toggle"))
    page.bring_to_front()
    page.wait_for_timeout(600)
    check("翻译后: 菜单写的是显示原文", (env.menu("pure-translate-toggle") or {}).get("title") == "显示原文", str(env.menu("pure-translate-toggle")))

    mark = len(requests_log)
    env.command("cycle-display", page)
    page.wait_for_function("""['p1','p2','p3'].every(id => {
        const p = document.getElementById(id);
        return p.childNodes.length === 1 && p.firstChild.data?.startsWith('译:');
    })""", timeout=5000)
    check("快捷键切换显示方式: 已翻译的页面换成仅译文, 不重新请求", not translate_requests(mark), f"请求={len(translate_requests(mark))}")
    env.command("cycle-display", page)
    page.wait_for_timeout(1500)
    check("再按一次: 回到双语对照, 页面仍是翻译状态", count(page) >= 3 and count(page, "[data-pt-only]") == 0 and env.state(page)["active"],
          f"译文={count(page)}, 仅译文标记={count(page, '[data-pt-only]')}, 翻译中={env.state(page)['active']}")
    if not env.state(page)["active"]:
        env.set_active(page, True)
        page.wait_for_function("document.querySelectorAll('pttranslation').length >= 3", timeout=20000)
    env.patch(displayMode="bilingual")

    # Rebuilding the menus (any change to them) must not lose what the page item says.
    env.patch(contextMenu={"page": True, "selection": True, "display": False})
    page.wait_for_timeout(1200)
    check("菜单重建后: 翻译中的页面仍写着显示原文", (env.menu("pure-translate-toggle") or {}).get("title") == "显示原文", str(env.menu("pure-translate-toggle")))

    select(page, "#p1")
    page.wait_for_timeout(600)
    check("选中已翻译的段落: 菜单写的是还原这一段", (env.menu("pure-translate-selection") or {}).get("title") == "还原这一段", str(env.menu("pure-translate-selection")))
    other = env.open("/read?other")
    select(other, "#p2")
    other.wait_for_timeout(900)
    check("换到没翻译的标签页选中文字: 菜单写的是翻译这一段", (env.menu("pure-translate-selection") or {}).get("title") == "翻译这一段", str(env.menu("pure-translate-selection")))
    check("换到没翻译的标签页: 整页那一项写的是翻译此页面", (env.menu("pure-translate-toggle") or {}).get("title") == "翻译此页面", str(env.menu("pure-translate-toggle")))

    # One paragraph translated by itself can be put back without translating the page.
    env.command("translate-selection", other)
    other.wait_for_function("!!document.querySelector('#p2 pttranslation') && !document.querySelector('ptspinner')", timeout=20000)
    check("只翻译选中的一段: 其他段落不动", count(other) == 1, f"译文={count(other)}")
    popup2 = env.popup(other)
    popup2.wait_for_timeout(600)
    has_restore = popup2.locator("#restore").count() == 1
    check("只翻译了一段时: 弹窗给出还原入口", has_restore)
    if has_restore:
        popup2.click("#restore")
        other.bring_to_front()
        other.wait_for_function("document.querySelectorAll('pttranslation').length === 0", timeout=5000)
        check("点还原: 那一段回到原文", count(other) == 0)
    popup2.close()
    other.close()

    page.bring_to_front()
    env.set_active(page, False)
    page.wait_for_function("document.querySelectorAll('pttranslation').length === 0", timeout=10000)

    # Holding the hover key while typing is typing, not asking for a translation.
    env.patch(paragraphKey="Shift")
    page.wait_for_timeout(500)
    box = page.locator("#p1").bounding_box()
    page.mouse.move(box["x"] + 40, box["y"] + 8)
    page.focus("#field")
    page.keyboard.down("Shift")
    page.wait_for_timeout(700)
    page.keyboard.up("Shift")
    page.wait_for_timeout(800)
    check("在输入框里打字时按住悬停键: 不翻译鼠标下的段落", count(page) == 0, f"译文={count(page)}")
    page.evaluate("document.activeElement.blur()")
    page.keyboard.down("Shift")
    page.wait_for_timeout(700)
    page.keyboard.up("Shift")
    page.wait_for_function("document.querySelectorAll('pttranslation').length === 1", timeout=10000)
    check("不在输入框里时按住悬停键: 翻译鼠标下的段落", translated(page, "#p1"))
    env.patch(paragraphKey="off")
    popup.close()
    page.close()

    zh = env.open("/zh")
    mark = len(requests_log)
    env.set_active(zh, True)
    zh.wait_for_timeout(2500)
    sent = [t for r in translate_requests(mark) for t in r["texts"] if "TypeScript" in t]
    check("中文句子里夹着英文术语: 不当成外语送去翻译", not sent and not translated(zh, "#mixed"), f"送去翻译={len(sent)}")
    check("中文页面: 页面语言认成中文", env.state(zh)["language"].startswith("zh"), env.state(zh)["language"])
    popup3 = env.popup(zh)
    popup3.wait_for_timeout(1200)
    text = popup3.inner_text(".pop-body")
    check("页面本来就是目标语言: 弹窗说明没有需要翻译的内容", "当前内容无需翻译" in text, text.replace("\n", " | ")[:120])
    popup3.close()
    env.set_active(zh, False)
    zh.close()
    check_auto_switch(env)


def check_auto_switch(env):
    """The switch says what happens when the site is opened; the big button says what happens now."""
    env.settings()
    page = env.open("/read")

    def flip():
        popup = env.popup(page)
        popup.wait_for_timeout(800)
        popup.click(".switch:has(input[aria-label='自动翻译'])")
        popup.wait_for_timeout(1200)
        shown = popup.is_checked("input[aria-label='自动翻译']")
        popup.close()
        page.bring_to_front()
        page.wait_for_timeout(1500)
        return shown

    def reopen():
        page.reload()
        page.bring_to_front()
        page.wait_for_timeout(2500)

    mark = len(requests_log)
    shown = flip()
    check("自动翻译开关: 打开后不动眼前的页面", shown and not env.state(page)["active"] and count(page) == 0 and not requests_log[mark:])
    reopen()
    check("自动翻译开关: 再打开网站时自动翻译", env.state(page)["active"] is True)
    shown = flip()
    check("自动翻译开关: 关掉后不动眼前的译文", not shown and env.state(page)["active"] is True and count(page) > 0)
    reopen()
    check("自动翻译开关: 关掉后再打开不翻译", env.state(page)["active"] is False and count(page) == 0)

    env.patch(autoLangs=["en"])
    reopen()
    popup = env.popup(page)
    popup.wait_for_timeout(1000)
    by_language = popup.is_checked("input[aria-label='自动翻译']")
    popup.close()
    page.bring_to_front()
    check("自动翻译开关: 按语言会翻译的网站显示为开", by_language and env.state(page)["active"] is True)
    flip()
    reopen()
    check("自动翻译开关: 能把按语言翻译的网站关掉", env.state(page)["active"] is False and count(page) == 0)
    page.close()
    env.settings()


def group_fullscreen(env):
    print("== 全屏期间不改动页面")
    env.settings()
    page = env.open("/read")
    env.set_active(page, True)
    page.wait_for_function("document.querySelectorAll('pttranslation').length >= 3 && !document.querySelector('ptspinner')", timeout=20000)
    # The title is taken once it has stood for a moment.
    page.wait_for_function("document.title.startsWith('译:')", timeout=10000)
    page.evaluate("document.querySelectorAll('pttranslation').forEach((el) => { el.__kept = true; })")
    page.click("#fs")
    page.wait_for_function("!!document.fullscreenElement", timeout=5000)

    env.patch(targetLang="ja")  # anything that decides the translation restarts it
    page.wait_for_timeout(1500)
    kept = page.evaluate("[...document.querySelectorAll('pttranslation')].filter((el) => el.__kept).length")
    check("全屏期间改了设置: 页面上的译文原样不动", kept >= 3 and page.evaluate("!!document.querySelector('#pure-translate-style')"), f"原样保留的译文={kept}")
    env.set_active(page, False)
    page.wait_for_timeout(1500)
    kept = page.evaluate("[...document.querySelectorAll('pttranslation')].filter((el) => el.__kept).length")
    check("全屏期间关闭翻译: 页面上的译文原样不动", kept >= 3, f"原样保留的译文={kept}")
    check("全屏期间关闭翻译: 标题不被改写", page.title().startswith("译:"), page.title())
    check("全屏期间关闭翻译: 状态已是关闭", env.state(page)["active"] is False)
    page.evaluate("document.exitFullscreen()")
    page.wait_for_function("!document.fullscreenElement", timeout=5000)
    page.wait_for_function("document.querySelectorAll('pttranslation').length === 0", timeout=10000)
    check("退出全屏后: 译文移除, 标题还原", count(page) == 0 and page.title() == "Reading page", page.title())
    env.patch(targetLang="zh-CN")

    page.click("#fs")
    page.wait_for_function("!!document.fullscreenElement", timeout=5000)
    mark = len(requests_log)
    env.set_active(page, True)
    page.wait_for_timeout(1500)
    check("全屏期间开启翻译: 页面上什么都不加", count(page) == 0 and not page.evaluate("!!document.querySelector('#pure-translate-style')"),
          f"译文={count(page)}, 样式={page.evaluate('!!document.querySelector(`#pure-translate-style`)')}")

    def type_and(text, keys):
        page.evaluate("(t) => { const f = document.getElementById('field'); f.value = t; f.focus(); f.setSelectionRange(t.length, t.length); }", text)
        for key in keys:
            page.keyboard.press(key)
        page.wait_for_timeout(1500)
        return page.evaluate("document.getElementById('field').value")

    def backquote(text):
        return type_and(text, ["Alt+Backquote"])

    value = backquote("全屏的时候不要改我的字")
    check("全屏期间按 Alt+`: 输入框内容不被替换, 也没打出字符", value == "全屏的时候不要改我的字", value)
    page.evaluate("document.exitFullscreen()")
    page.wait_for_function("!document.fullscreenElement", timeout=5000)
    page.wait_for_function("document.querySelectorAll('pttranslation').length >= 3", timeout=20000)
    check("退出全屏后: 全屏时要的翻译补上", count(page) >= 3)
    value = backquote("不在全屏的时候照常替换")
    check("按 Alt+`: 输入框内容换成译文, 没打出反引号", value.startswith("译:") and "`" not in value, value)
    page.evaluate("""() => {
      const box = document.createElement('div'); box.id = 'editor'; box.contentEditable = 'true';
      box.innerHTML = '<p>前半句在这里，后半句也在这里。</p><p>签名</p>';
      document.body.append(box); box.focus();
      getSelection().collapse(box.firstChild.firstChild, 6);
    }""")
    page.keyboard.press("Alt+Backquote")
    page.wait_for_timeout(1500)
    edited = page.evaluate("[...document.querySelectorAll('#editor p')].map((p) => p.textContent)")
    page.evaluate("document.getElementById('editor').remove()")
    check("富文本里光标在段中按 Alt+`: 整段换成译文, 下一段不动",
          edited == ["译:" + "前半句在这里，后半句也在这里。"[:12], "签名"], repr(edited))
    page.evaluate("window.__pageKeys = 0; window.addEventListener('keydown', (e) => { if (e.code === 'Backquote') { window.__pageKeys++; window.__foundPrevented = e.defaultPrevented; window.__lastKey = e; } })")
    mark = len(requests_log)
    value = backquote("")
    check("空输入框里按 Alt+`: 网页自己仍收到这个键, 不发请求", page.evaluate("window.__pageKeys") == 1 and len(requests_log) == mark,
          f"网页收到={page.evaluate('window.__pageKeys')}, 请求={len(requests_log) - mark}")
    check("空输入框里按 Alt+`: 网页收到时没被取消, 也没打出字符",
          value == "" and page.evaluate("window.__foundPrevented === false"), repr(value))
    page.evaluate("document.getElementById('field').value = ''; document.getElementById('field').focus()")
    page.keyboard.down("Alt")
    page.keyboard.down("Backquote")
    page.keyboard.down("Backquote")
    check("空输入框里按住不放: 重复的按键也归网页", page.evaluate("window.__foundPrevented === false"))
    page.keyboard.up("Backquote")
    page.keyboard.up("Alt")
    page.evaluate("window.__pageKeys = 1")
    backquote("拿去翻译的时候网页不再收到")
    check("拿去翻译时: 网页不再收到这个键", page.evaluate("window.__pageKeys") == 1, f"网页收到={page.evaluate('window.__pageKeys')}")
    page.evaluate("document.getElementById('field').readOnly = true")
    mark = len(requests_log)
    value = backquote("只读的框不改")
    page.evaluate("document.getElementById('field').readOnly = false")
    check("只读输入框里按 Alt+`: 不替换, 不发请求", value == "只读的框不改" and len(requests_log) == mark, f"{value!r}, 请求={len(requests_log) - mark}")
    reader = env.context.new_page()
    reader.goto(f"chrome-extension://{env.ext_id}/options.html#context")
    reader.wait_for_selector("#contextEngine", state="attached")
    offered = reader.eval_on_selector_all("#contextEngine option", "(all) => all.map((o) => o.value)")
    check("读取页面的模型: 只列大模型, 不列机器翻译", "model:mock/m1" in offered and "provider:google" not in offered and "provider:microsoft" not in offered, repr(offered))
    reader.close()
    options = env.context.new_page()
    options.goto(f"chrome-extension://{env.ext_id}/options.html#interaction")

    def choose(keys):
        options.bring_to_front()
        options.click("#editInputShortcut")
        options.keyboard.press(keys)
        options.wait_for_timeout(600)
        return options.inner_text("#inputShortcutHint")

    hint = choose("Shift+KeyQ")
    check("改快捷键: 会打出字的组合不收, 并说明原因", "F1–F12" in hint and env.stored("inputShortcut") in (None, "Alt+Backquote"), hint)
    options.keyboard.press("Escape")
    options.wait_for_timeout(300)
    check("改快捷键: 按 Esc 取消, 原来的不变", options.inner_text("#editInputShortcut") == "修改" and env.stored("inputShortcut") in (None, "Alt+Backquote"))
    hint = choose("Control+KeyZ")
    check("改快捷键: 编辑文字用的键不收", "编辑文字" in hint and env.stored("inputShortcut") != "Ctrl+KeyZ", hint)
    options.keyboard.press("Escape")
    choose("Alt+Digit1")
    check("改快捷键: 录下新的组合并保存", env.stored("inputShortcut") == "Alt+Digit1", env.stored("inputShortcut"))
    page.bring_to_front()
    value = backquote("改过以后原来的键不管")
    check("改了快捷键: 原来的 Alt+` 不再翻译", not value.startswith("译:"), value)
    value = type_and("改过以后按新的键翻译", ["Alt+Digit1"])
    check("改了快捷键: 按新的键换成译文, 不用刷新网页", value.startswith("译:"), value)
    options.bring_to_front()
    options.click("#resetInputShortcut")
    options.wait_for_timeout(600)
    check("改快捷键: 能恢复默认", env.stored("inputShortcut") == "Alt+Backquote", env.stored("inputShortcut"))
    options.close()
    page.bring_to_front()
    value = backquote("恢复默认以后照常替换")
    check("恢复默认后: Alt+` 照常换成译文", value.startswith("译:"), value)
    popup = env.popup(page)
    check("弹窗: 快捷键总表平时不显示", not popup.is_visible("#shortcuts"))
    popup.hover("#editShortcuts")
    popup.wait_for_timeout(300)
    shown = popup.inner_text("#shortcuts")
    check("弹窗: 每个快捷键都写着做什么", all(does in shown for does in ("翻译 / 还原选中的段落", "切换双语对照", "翻译输入框"))
          and ("翻译此页面" in shown or "显示原文" in shown), repr(shown))
    check("弹窗: 有输入框翻译的语言, 并写着它的快捷键", popup.input_value("#inputLang") == "en" and popup.inner_text("#inputKey") in ("Alt+`", "⌥`"), repr(shown))
    popup.select_option("#inputLang", "ja")
    popup.wait_for_timeout(500)
    check("弹窗: 改输入框翻译的语言, 设置里跟着变", env.stored("inputLang") == "ja", env.stored("inputLang"))
    popup.select_option("#inputLang", "")
    popup.wait_for_timeout(500)
    check("弹窗: 选关闭后快捷键处写明未开启", env.stored("inputLang") == "" and "未开启" in popup.text_content("#shortcuts") and popup.locator("#inputKey").count() == 0)
    with env.context.expect_page() as opened:
        popup.click("#editShortcuts")
    opened.value.wait_for_selector("#editInputShortcut", timeout=5000)
    check("弹窗: 修改快捷键打开设置里的快捷键一页", opened.value.url.endswith("#interaction"), opened.value.url)
    opened.value.close()
    if not popup.is_closed():
        popup.close()
    env.patch(inputLang="en")
    page.bring_to_front()
    env.set_active(page, False)
    page.wait_for_function("document.querySelectorAll('pttranslation').length === 0", timeout=10000)

    # Several requests made during fullscreen are carried out as one on the way out.
    tab_id = env.tab(page)["id"]
    page.evaluate("document.activeElement.blur()")  # the field still had the keyboard
    select(page, "#p1")
    env.command("translate-selection", page)
    page.wait_for_function("!!document.querySelector('#p1 pttranslation') && !document.querySelector('ptspinner')", timeout=20000)
    page.click("#fs")
    page.wait_for_function("!!document.fullscreenElement", timeout=5000)
    env.message({"type": "restoreTab", "tabId": tab_id})
    env.set_active(page, True)
    page.evaluate("""() => { window.__removed = 0;
        new MutationObserver((records) => records.forEach((r) => r.removedNodes.forEach((n) => { if (n.localName === 'pttranslation') window.__removed++; })))
            .observe(document.body, { childList: true, subtree: true }); }""")
    page.evaluate("document.exitFullscreen()")
    page.wait_for_function("!document.fullscreenElement", timeout=5000)
    page.wait_for_function("document.querySelectorAll('pttranslation').length >= 3 && !document.querySelector('ptspinner')", timeout=20000)
    page.wait_for_timeout(2500)
    removed = page.evaluate("window.__removed")
    check("全屏中先还原再开启: 退出后还原一次、开启一次, 不反复启停", removed == 1 and count(page) >= 3, f"被移除的译文节点={removed}, 译文={count(page)}")

    page.click("#fs")
    page.wait_for_function("!!document.fullscreenElement", timeout=5000)
    env.message({"type": "restoreTab", "tabId": tab_id})
    env.set_active(page, True)
    env.message({"type": "restoreTab", "tabId": tab_id})
    page.wait_for_timeout(500)
    page.evaluate("document.exitFullscreen()")
    page.wait_for_function("!document.fullscreenElement", timeout=5000)
    page.wait_for_timeout(2500)
    check("全屏中还原、开启、再还原: 退出后页面是原文", count(page) == 0 and env.state(page)["active"] is False, f"译文={count(page)}")
    if env.state(page)["active"]:
        env.set_active(page, False)
    env.set_active(page, False)
    page.wait_for_function("document.querySelectorAll('pttranslation').length === 0", timeout=10000)
    page.close()


def group_frames(env):
    print("== 快捷键只作用于焦点所在的 frame")
    env.settings()
    page = env.open("/frames")
    inner = page.frame_locator("#inner")
    page.wait_for_function("document.getElementById('inner').contentDocument?.getElementById('inner-text')", timeout=10000)
    frame = [f for f in page.frames if f.url.endswith("/inner")][0]
    select(page, "#top-text")  # an older selection left in the outer page
    page.wait_for_timeout(300)
    page.evaluate("document.getElementById('inner').focus()")
    select(frame, "#inner-text")
    page.wait_for_timeout(500)
    check("准备: 焦点在内层 frame, 外层仍留着选区",
          page.evaluate("document.hasFocus() && document.activeElement.id === 'inner' && !getSelection().isCollapsed") and frame.evaluate("document.hasFocus()"))
    env.command("translate-selection", page)
    frame.wait_for_function("!!document.querySelector('#inner-text pttranslation')", timeout=20000)
    page.wait_for_timeout(1500)
    check("在内层 frame 里按快捷键: 内层选中的段落被翻译", inner.locator("#inner-text pttranslation").count() == 1)
    check("在内层 frame 里按快捷键: 外层留着的选区不跟着翻译", not translated(page, "#top-text"), f"外层译文={count(page)}")

    # A translation that exists only inside a frame is still one the tab's entries know of.
    env.command("cycle-display", page)
    page.wait_for_timeout(1200)
    check("只有 frame 里有译文: 快捷键照样能切换显示方式", env.stored("displayMode") == "translationOnly", str(env.stored("displayMode")))
    env.patch(displayMode="bilingual")
    popup = env.popup(page)
    popup.wait_for_timeout(700)
    has_restore = popup.locator("#restore").count() == 1
    check("只有 frame 里有译文: 弹窗给出还原入口", has_restore)
    if has_restore:
        popup.click("#restore")
        page.bring_to_front()
        frame.wait_for_function("document.querySelectorAll('pttranslation').length === 0", timeout=5000)
        check("点还原: frame 里那一段回到原文", frame.evaluate("document.querySelectorAll('pttranslation').length") == 0)
    popup.close()

    # A frame cannot see that the page around it went fullscreen; it has to be told.
    page.bring_to_front()
    page.click("#fsbox")
    page.wait_for_function("!!document.fullscreenElement", timeout=5000)
    page.wait_for_timeout(500)
    env.set_active(page, True)
    page.wait_for_timeout(2000)
    untouched = frame.evaluate("document.querySelectorAll('pttranslation').length === 0 && !document.querySelector('#pure-translate-style')")
    check("外层容器全屏时开启翻译: 里面的 frame 也什么都不加", untouched,
          f"frame 里译文={frame.evaluate('document.querySelectorAll(`pttranslation`).length')}")
    page.evaluate("document.exitFullscreen()")
    page.wait_for_function("!document.fullscreenElement", timeout=5000)
    frame.wait_for_function("!!document.querySelector('#inner-text pttranslation')", timeout=20000)
    page.wait_for_function("!!document.querySelector('#top-text pttranslation')", timeout=20000)
    check("退出全屏后: 外层和 frame 都补上翻译", translated(page, "#top-text") and frame.evaluate("!!document.querySelector('#inner-text pttranslation')"))
    env.set_active(page, False)
    page.close()


def group_context(env):
    print("== 前文参考取的是页面上排在前面的段落")
    env.settings()
    page = env.open("/feed")
    mark = len(requests_log)
    env.set_active(page, True)
    page.wait_for_function("!!document.querySelector('#a1 pttranslation') && !document.querySelector('ptspinner')", timeout=20000)

    def request_for(snippet):
        return next((r for r in translate_requests(mark) if any(snippet in t for t in r["texts"])), None)

    page.evaluate("document.getElementById('b1').scrollIntoView()")
    page.wait_for_function("!!document.querySelector('#b1 pttranslation') && !document.querySelector('ptspinner')", timeout=20000)
    first = request_for("Bakers in the old quarter")
    check("另一条帖子的第一段: 不把上一条不相干的帖子当前文", bool(first) and "harbour pilot" not in first["system"],
          "带了上一条帖子" if first and "harbour pilot" in first["system"] else "")
    page.evaluate("document.getElementById('b2').scrollIntoView()")
    page.wait_for_function("!!document.querySelector('#b2 pttranslation') && !document.querySelector('ptspinner')", timeout=20000)
    second = request_for("The loaves then rest")
    check("同一条帖子的下一段: 前文是它前面那一段", bool(second) and "Bakers in the old quarter" in second["system"] and "harbour pilot" not in second["system"])
    env.set_active(page, False)
    page.close()


def group_cost(env):
    print("== 花钱的请求只在真正要用的时候才发")
    env.settings()
    readings = lambda since: [r for r in requests_log[since:] if r["type"] == "reading"]
    done = "document.querySelectorAll('pttranslation').length >= 3 && !document.querySelector('ptspinner')"

    mark = len(requests_log)
    page = env.open("/cost")
    page.wait_for_timeout(2500)
    popup = env.popup(page)
    popup.click("text=/^[仅只]显示译文$/")
    popup.wait_for_timeout(500)
    popup.close()
    env.patch(displayMode="bilingual")
    page.bring_to_front()
    page.wait_for_timeout(800)
    check("没开翻译的页面: 不发任何请求", not requests_log[mark:], f"请求={len(requests_log[mark:])}")

    mark = len(requests_log)
    zh = env.open("/zhlong")
    env.set_active(zh, True)
    zh.wait_for_timeout(3500)
    check("开了翻译但整页已是目标语言: 不读页面", not readings(mark), f"读页面={len(readings(mark))}")
    check("开了翻译但整页已是目标语言: 标题也不送去翻译", not translate_requests(mark), f"翻译请求={[r['texts'] for r in translate_requests(mark)]}")
    env.set_active(zh, False)
    zh.close()

    mark = len(requests_log)
    page.bring_to_front()
    env.set_active(page, True)
    page.wait_for_function(done, timeout=20000)
    # The title settles one second after the paragraphs. Compare the popup
    # to a complete log, not a snapshot taken just before the title request.
    page.wait_for_function("document.title.startsWith('译:')", timeout=8000)
    read = readings(mark)
    sent = [r for r in translate_requests(mark) if any(t in COST for t in r["texts"])]  # the title goes by itself
    check("有段落要翻译: 读一次页面, 而且在第一批段落送出之前", len(read) == 1 and bool(sent) and read[0]["at"] <= sent[0]["at"],
          f"读页面={len(read)}, 段落请求={len(sent)}")
    check("有段落要翻译: 段落请求带着这次读到的摘要", bool(sent) and all("SUMMARY-" in r["system"] for r in sent))
    spent = requests_log[mark:]
    check("本页标题只单独翻译一次",
          sum(r.get("texts") == ["Harbour notes"] for r in spent) == 1)
    popup = env.popup(page)
    popup.wait_for_timeout(700)
    usage = popup.inner_text("#usage") if popup.locator("#usage").count() else ""
    expected = f"本页请求 {len(spent)} 次（含读页面 {len(read)} 次）"
    check("弹窗: 写着本页发了几次请求、其中读页面几次", usage.startswith(expected), f"{usage!r}, 应为 {expected!r}")
    popup.close()
    page.bring_to_front()

    mark = len(requests_log)
    env.set_active(page, False)
    page.wait_for_function("document.querySelectorAll('pttranslation').length === 0", timeout=10000)
    env.set_active(page, True)
    page.wait_for_function(done, timeout=20000)
    page.wait_for_timeout(800)
    check("关掉再开: 译文和摘要都从缓存来, 不发请求", not requests_log[mark:], f"请求={[r['type'] for r in requests_log[mark:]]}")

    mark = len(requests_log)
    page.reload()
    env.set_active(page, True)
    page.wait_for_function(done, timeout=20000)
    page.wait_for_timeout(800)
    check("刷新后再翻译同一页: 不发请求", not requests_log[mark:], f"请求={[r['type'] for r in requests_log[mark:]]}")
    env.set_active(page, False)
    page.close()

    spa = env.open("/spa/a")
    env.set_active(spa, True)
    spa.wait_for_function("document.querySelectorAll('pttranslation').length >= 3", timeout=20000)
    spa.wait_for_timeout(1500)
    mark = len(requests_log)
    spa.click("#goc")
    spa.wait_for_timeout(4000)
    check("翻译开着, 站内换到不需要翻译的页面: 不读页面, 也不翻译标题", not requests_log[mark:], f"请求={[r['type'] for r in requests_log[mark:]]}")
    env.set_active(spa, False)
    spa.close()

    # Nothing is spent on a tab nobody is looking at.
    hidden = env.open("/hidden")
    front = env.open("/zh")
    mark = len(requests_log)
    really_hidden = hidden.evaluate("document.hidden")  # a headless browser calls every tab visible
    env.set_active(hidden, True)
    front.wait_for_timeout(3000)
    if really_hidden:
        check("翻译开在后台的标签页上: 不发任何请求", not requests_log[mark:], f"请求={[r['type'] for r in requests_log[mark:]]}")
    else:
        print("SKIP  翻译开在后台的标签页上: 不发任何请求  [这个浏览器把后台标签页也算作可见, 测不了]", flush=True)
    front.close()
    hidden.bring_to_front()
    hidden.wait_for_function(done, timeout=20000)
    if really_hidden:
        check("标签页回到前台: 这才读页面并翻译", len(readings(mark)) == 1 and bool(translate_requests(mark)))
    env.set_active(hidden, False)
    hidden.close()

    # What the cache answered before the page was read is looked at again once its terms are known.
    alone = env.open("/bank")
    env.set_active(alone, True)
    alone.wait_for_function("!!document.querySelector('#bank pttranslation') && !document.querySelector('ptspinner')", timeout=20000)
    env.set_active(alone, False)
    alone.close()
    mark = len(requests_log)
    river = env.open("/river")
    env.set_active(river, True)
    river.wait_for_function(done, timeout=20000)
    river.wait_for_timeout(2500)
    again = [r for r in translate_requests(mark) if BANK in r["texts"]]
    check("缓存里不带术语的旧译文: 读完页面、知道术语后按术语重翻", len(again) == 1 and "bank → 河岸" in again[0]["system"],
          f"重翻请求={len(again)}")
    check("没碰到术语的段落: 只翻一次", all(sum(text in r["texts"] for r in translate_requests(mark)) == 1 for text in RIVER))
    # The page was read while a translation from the cache was already showing on it. It is
    # still the same page the next time, and is not read again.
    mark = len(requests_log)
    river.reload()
    env.set_active(river, True)
    river.wait_for_function(done, timeout=20000)
    river.wait_for_timeout(1500)
    check("读页面时页面上已有译文: 下次打开仍认得是同一页, 不再读也不再翻", not requests_log[mark:], f"请求={[r['type'] for r in requests_log[mark:]]}")
    env.set_active(river, False)
    river.close()

    # Translation switched on by a rule ends where the site swaps to a page whose rule says never.
    env.settings(alwaysSites=["127.0.0.1"], rules=[{"id": "n", "name": "n", "enabled": True, "matches": ["127.0.0.1/spa/b"], "action": "never",
                                                    "overrides": {}, "include": "", "exclude": "", "css": "", "hideFloating": False}])
    auto = env.open("/spa/a")
    auto.wait_for_function("document.querySelectorAll('pttranslation').length >= 3", timeout=20000)
    auto.click("#go")
    auto.wait_for_function("location.pathname === '/spa/b'")
    auto.wait_for_timeout(3000)
    check("规则自动开启的翻译, 站内换到规则为从不翻译的页面: 停下", count(auto) == 0 and env.state(auto)["active"] is False,
          f"译文={count(auto)}, 翻译中={env.state(auto)['active']}")
    auto.close()
    env.settings()


def secrets_db(page):
    """What the extension's own database holds, read the way the settings page reads it."""
    return page.evaluate("""() => new Promise((resolve, reject) => {
        const open = indexedDB.open('pure-translate-secrets');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => { const all = open.result.transaction('providers').objectStore('providers').getAll();
            all.onsuccess = () => { open.result.close(); resolve(JSON.stringify(all.result)); }; };
    })""")


def readable(page):
    """Everything in the storage the script in a web page reads its settings from."""
    return page.evaluate("async () => JSON.stringify(await chrome.storage.local.get(null))")


def group_keys(env):
    print("== API Key 和请求头不进网页读得到的存储")
    key, header = "sk-e2e-kept-apart", "kept-apart-header"

    def with_key(providers, keys, headers):
        return [dict(p, apiKeys=keys, headers=headers) if p["id"] == "mock" else p for p in providers]

    def sent_with_key(on, path):
        mark = len(requests_log)
        page = on.open(path)
        on.set_active(page, True)
        page.wait_for_function("!!document.querySelector('pttranslation') && !document.querySelector('ptspinner')", timeout=20000)
        on.set_active(page, False)
        page.close()
        sent = requests_log[mark:]
        return bool(sent) and all(r["auth"] == f"Bearer {key}" and r["header"] == header for r in sent)

    env.settings()
    env.message({"type": "saveSettings", "patch": {"providers": with_key(env.stored("providers"), [key], f"X-E2E: {header}")}})
    stored = readable(env.options)
    check("在设置页保存 Key: 网页能读到的扩展存储里没有 Key 和请求头", key not in stored and header not in stored)
    check("在设置页保存 Key: Key 和请求头在扩展自己的数据库里", key in secrets_db(env.options) and header in secrets_db(env.options))
    env.options.goto(f"chrome-extension://{env.ext_id}/options.html#providers")
    env.options.reload()  # only the hash changed, maybe before the page started listening for that
    env.options.wait_for_function("(k) => document.querySelector(\"input[aria-label='API Key 1']\")?.value === k", arg=key, timeout=15000)
    check("设置页: 仍看得到这个 Key", env.options.input_value("input[aria-label='API Key 1']") == key)
    check("翻译时: 后台带着这个 Key 和请求头去请求", sent_with_key(env, "/keys"))
    env.message({"type": "saveSettings", "patch": {"providers": with_key(env.stored("providers"), [], "")}})
    check("删掉 Key: 数据库里也没有了", key not in secrets_db(env.options))
    env.settings()

    # An earlier version kept them with the settings. The next start, in a profile of its own,
    # moves them out.
    profile = tempfile.mkdtemp(prefix="pt-e2e-old-")
    old = launch(env.playwright, profile, env.base, env.model)
    old.options.evaluate("(s) => chrome.storage.local.set({ settings: s })", old.settings_dict(
        providers=with_key(old.settings_dict()["providers"], [key], f"X-E2E: {header}")))
    check("准备: 旧版本把 Key 存在设置里", key in readable(old.options))
    old.context.close()
    old = launch(env.playwright, profile, env.base, env.model)
    old.options.wait_for_timeout(1500)
    stored = readable(old.options)
    check("更新后第一次启动: Key 和请求头搬出了网页读得到的存储", key not in stored and header not in stored)
    check("更新后第一次启动: 搬进了扩展自己的数据库", key in secrets_db(old.options) and header in secrets_db(old.options))
    check("更新后第一次启动: 翻译照样带着这个 Key", sent_with_key(old, "/keys?again"))
    old.context.close()


def group_requests(env):
    print("== 关掉翻译时排队的请求不再发出, 弹窗记着花了多少")
    env.settings()
    # One paragraph per request, one request at a time, each answered slowly: the rest wait in line.
    env.options.evaluate("""async () => { const { settings } = await chrome.storage.local.get('settings');
        settings.providers = settings.providers.map((p) => p.id === 'mock' ? { ...p, concurrency: 1, maxItems: 1 } : p);
        await chrome.storage.local.set({ settings }); }""")
    page = env.open("/queue")
    delays["translate"] = 1.5
    mark = len(requests_log)
    env.set_active(page, True)
    page.wait_for_timeout(700)
    env.set_active(page, False)
    page.wait_for_timeout(5000)
    delays["translate"] = 0.0
    sent = translate_requests(mark)
    check("翻译刚开就关掉: 还在排队的请求不再发出", 1 <= len(sent) <= 2, f"发出的请求={len(sent)}, 段落={len(QUEUE)}")
    check("翻译刚开就关掉: 页面上没有留下等待标记", count(page) == 0, f"译文={count(page)}")

    env.set_active(page, True)
    page.wait_for_function("document.querySelectorAll('pttranslation').length >= 5 && !document.querySelector('ptspinner')", timeout=30000)
    page.wait_for_timeout(1500)  # the title waits a moment
    spent = len(requests_log[mark:])
    popup = env.popup(page)
    popup.wait_for_timeout(700)
    usage = popup.inner_text("#usage") if popup.locator("#usage").count() else ""
    check("再打开翻译: 弹窗写着这一页一共发了几次请求", usage.startswith(f"本页请求 {spent} 次"), f"{usage!r}, 实际={spent}")
    popup.click("#toggle")
    popup.wait_for_timeout(1000)
    after = popup.inner_text("#usage") if popup.locator("#usage").count() else ""
    check("在弹窗里点显示原文: 花费那一行还在", after.startswith(f"本页请求 {spent} 次"), repr(after))
    popup.close()
    page.bring_to_front()
    page.wait_for_function("document.querySelectorAll('pttranslation').length === 0", timeout=10000)

    page.bring_to_front()
    page.reload()
    mark = len(requests_log)
    env.set_active(page, True)
    page.wait_for_function("document.querySelectorAll('pttranslation').length >= 5 && !document.querySelector('ptspinner')", timeout=30000)
    page.wait_for_timeout(1500)
    popup = env.popup(page)
    popup.wait_for_timeout(700)
    usage = popup.inner_text("#usage") if popup.locator("#usage").count() else ""
    check("刷新后再翻译: 一次请求也没发, 弹窗写着缓存给出的段数", not requests_log[mark:] and usage.startswith("本页请求 0 次 · 复用 "),
          f"{usage!r}, 请求={len(requests_log[mark:])}")
    popup.close()
    env.set_active(page, False)
    page.close()
    env.settings()


def group_spa(env):
    print("== 站内跳转")
    env.settings()
    page = env.open("/spa/a")
    mark0 = len(requests_log)
    env.set_active(page, True)
    page.wait_for_function("document.querySelectorAll('pttranslation').length >= 3", timeout=20000)
    page.wait_for_function("document.title.startsWith('译:')", timeout=10000)
    check("A 页: 读了一次页面, 读到的是 A", [r["kind"] for r in requests_log[mark0:] if r["type"] == "reading"] == ["ASTRO"])
    check("A 页: 译文样式是默认的", page.evaluate("document.querySelector('pttranslation').getAttribute('data-pt-style')") == "plain")
    mark = len(requests_log)

    page.click("#go")  # another page, without a load
    page.wait_for_function("document.querySelectorAll('pttranslation').length >= 3 && location.pathname === '/spa/b'", timeout=20000)
    page.wait_for_timeout(3500)
    page.evaluate("window.addLate()")
    page.wait_for_function("document.querySelectorAll('pttranslation').length >= 4", timeout=20000)
    page.wait_for_timeout(500)
    after = requests_log[mark:]
    b_requests = [r for r in after if r["type"] == "translate" and any("recipe" in t or "rice" in t or "Season" in t or "Cooking" in t for t in r["texts"])]
    leaked = [r["texts"][0][:30] for r in b_requests if "SUMMARY-ASTRO" in r["system"]]
    check("B 页: 没有任何请求带着 A 页的摘要", not leaked, f"带旧摘要的请求数={len(leaked)}/{len(b_requests)}")
    check("B 页: 重新读了页面, 读到的是 B", [r["kind"] for r in after if r["type"] == "reading"] == ["COOK"],
          f"读页面={[r['kind'] for r in after if r['type'] == 'reading']}")
    late = [r for r in b_requests if COOK_LATE in r["texts"]]
    check("B 页: 稍后出现的段落带的是 B 页的摘要", bool(late) and "SUMMARY-COOK" in late[0]["system"])
    check("B 页: 换页后的第一批段落也等到读完 B 页才送出", bool(b_requests) and all("SUMMARY-COOK" in r["system"] for r in b_requests if "Cooking page" not in r["texts"]),
          f"没带摘要的请求数={sum('SUMMARY-COOK' not in r['system'] for r in b_requests if 'Cooking page' not in r['texts'])}/{len(b_requests)}")
    check("B 页: 用上了 B 页的网站规则(卡片样式)", page.evaluate("document.querySelector('#main pttranslation').getAttribute('data-pt-style')") == "card",
          page.evaluate("document.querySelector('#main pttranslation').getAttribute('data-pt-style')"))
    check("B 页: 标题换成了 B 页标题的译文", page.title().startswith("译:Cooking"), page.title())
    env.set_active(page, False)
    page.wait_for_function("document.querySelectorAll('pttranslation').length === 0", timeout=10000)
    check("关闭翻译: 标题回到 B 页自己的标题", page.title() == "Cooking page", page.title())
    page.close()  # tabs are found by address; an old one at the same address would be picked

    page2 = env.open("/spa/a")
    env.set_active(page2, True)
    page2.wait_for_function("document.title.startsWith('译:')", timeout=20000)
    page2.click("#go")
    page2.wait_for_function("location.pathname === '/spa/b'")
    env.set_active(page2, False)  # right after the swap
    page2.wait_for_timeout(800)
    check("跳转后马上关闭翻译: 不把 A 页标题写回 B 页", page2.title() == "Cooking page", page2.title())
    page2.close()

    page3 = env.open("/spa/a")
    env.set_active(page3, True)
    page3.wait_for_function("document.title.startsWith('译:')", timeout=20000)
    page3.click("#go")
    page3.wait_for_timeout(500)
    page3.click("#fs")
    page3.wait_for_function("!!document.fullscreenElement", timeout=5000)
    page3.wait_for_timeout(2500)
    check("跳转后进入全屏: 全屏期间标题不被改写", page3.title() == "Cooking page", page3.title())
    page3.evaluate("document.exitFullscreen()")
    page3.wait_for_function("document.title.startsWith('译:Cooking')", timeout=10000)
    check("退出全屏后: 标题补上译文", page3.title().startswith("译:Cooking"), page3.title())
    page3.close()


def group_guard(env):
    print("== 视频保护")
    env.settings()
    page = env.open("/guard", 1000, 4000)
    env.set_active(page, True)
    page.wait_for_timeout(4000)
    check("隐藏视频挂在页面根部: 正文照样翻译", translated(page, "#body-text"))
    check("隐藏视频在长文章里: 文章正文照样翻译", translated(page, "#article-text"))
    in_shadow = lambda sel: page.evaluate(
        "(s) => document.getElementById('shadow-host').shadowRoot.querySelector(s).querySelectorAll('pttranslation').length", sel)
    check("播放器整个在 Shadow DOM 里: 它的控件文字不翻译", in_shadow(".shell") == 0, f"播放器内译文数={in_shadow('.shell')}")
    check("同一个 Shadow DOM 里播放器外面的段落: 照样翻译", in_shadow("#shadow-prose") == 1)
    check("看得见的播放器: 里面的文字不翻译", not translated(page, "#overlay") and
          page.evaluate("document.querySelector('#player').querySelectorAll('pttranslation').length") == 0)
    before = translated(page, "#card-text")
    page.evaluate("window.showLate()")
    page.wait_for_timeout(3000)
    check("短卡片里的视频排好版后: 卡片文字补上翻译", translated(page, "#card-text"), f"排版前是否已翻译={before}")
    check("短卡片里的视频排好版后: 视频容器里没有译文",
          page.evaluate("document.querySelector('#short-card .holder').querySelectorAll('pttranslation').length") == 0)
    check("视频直接放在长正文里: 正文照样翻译", translated(page, "#post-text"))

    inside = lambda sel: page.evaluate("(s) => document.querySelector(s).querySelectorAll('pttranslation').length", sel)
    check("带字幕面板的播放器(视频未排版): 字幕面板不翻译", inside("#cplayer") == 0)
    page.evaluate("window.showCaptioned()")
    page.wait_for_timeout(2500)
    check("带字幕面板的播放器(视频排好版后): 字幕面板仍不翻译", inside("#cplayer") == 0, f"播放器内译文数={inside('#cplayer')}")
    check("带长转录的播放器: 转录不翻译", inside("#tplayer") == 0, f"播放器内译文数={inside('#tplayer')}")
    moved_before = inside("#pb")
    page.evaluate("window.moveVideo()")
    page.wait_for_timeout(2500)
    check("视频被挪进另一个容器后: 新容器里的译文被清掉", inside("#pb") == 0, f"挪动前译文数={moved_before}, 挪动后={inside('#pb')}")
    check("很小的播放器(内框里有一行状态文字): 外壳的控件文字不翻译", inside("#tiny") == 0, f"播放器内译文数={inside('#tiny')}")
    page.evaluate("window.moveIntoPlayer()")
    page.wait_for_timeout(2500)
    check("段落被网页挪进已知播放器后: 播放器里没有译文", inside("#vjs") == 0, f"播放器内译文数={inside('#vjs')}")

    page.click("#fs")
    page.wait_for_function("document.fullscreenElement && document.fullscreenElement.id === 'player'", timeout=5000)
    before_count = count(page)
    page.evaluate("window.addParagraph('during-fs')")
    page.wait_for_timeout(2500)
    check("全屏期间: 仍在全屏, 全屏元素里没有译文",
          page.evaluate("document.fullscreenElement?.id === 'player' && document.fullscreenElement.querySelectorAll('pttranslation').length === 0"))
    check("全屏期间: 页面上没有新增任何译文", count(page) == before_count)
    page.evaluate("document.exitFullscreen()")
    page.wait_for_function("!document.fullscreenElement", timeout=5000)
    page.wait_for_timeout(2500)
    check("退出全屏后: 全屏期间出现的段落补上翻译", translated(page, "#during-fs"))
    check("退出全屏后: 播放器里仍然没有译文", page.evaluate("document.querySelector('#player').querySelectorAll('pttranslation').length") == 0)
    env.set_active(page, False)
    page.wait_for_function("document.querySelectorAll('pttranslation').length === 0", timeout=10000)
    page.close()


def usage_page(env):
    page = env.context.new_page()
    page.goto(f"chrome-extension://{env.ext_id}/options.html#usage")
    page.wait_for_selector(".usage-tiles")
    return page


def tile(page, label):
    return page.evaluate("""(label) => { const t = [...document.querySelectorAll('.usage-tile')].find((el) => el.querySelector('.usage-tile-label').textContent === label);
        return t ? { value: t.querySelector('.usage-tile-value').textContent, sub: t.querySelector('.usage-tile-sub').textContent } : null; }""", label)


def group_usage(env):
    print("== 用量统计")
    env.settings()
    env.message({"type": "clearUsage"})
    env.options.evaluate("""async () => { const { settings } = await chrome.storage.local.get('settings');
        settings.providers = settings.providers.map((p) => p.id === 'mock' ? { ...p, currency: 'CNY',
          models: p.models.map((m) => ({ ...m, inputPrice: 1, outputPrice: 4 })) } : p);
        await chrome.storage.local.set({ settings }); }""")
    page = env.open("/usage")
    mark = len(requests_log)
    env.set_active(page, True)
    page.wait_for_function("document.querySelectorAll('pttranslation').length >= 3 && !document.querySelector('ptspinner')", timeout=20000)
    page.wait_for_timeout(1500)  # the title waits a moment
    sent = requests_log[mark:]
    page.evaluate("document.querySelectorAll('pttranslation').forEach((el) => { el.__kept = true; })")
    env.options.evaluate("""async () => { const { settings } = await chrome.storage.local.get('settings');
        settings.providers = settings.providers.map((p) => p.id === 'mock' ? { ...p, models: p.models.map((m) => ({ ...m, outputPrice: 5 })) } : p);
        await chrome.storage.local.set({ settings }); }""")
    page.wait_for_timeout(1500)
    kept = page.evaluate("[...document.querySelectorAll('pttranslation')].filter((el) => el.__kept).length")
    check("改模型单价: 页面上已有的译文原样留着, 没有重新翻译", kept >= 3 and len(requests_log) - mark == len(sent), f"留下的译文={kept}")
    env.set_active(page, False)

    stats = usage_page(env)
    calls = tile(stats, "调用")
    check("翻译一页后: 调用次数等于实际发出的请求数", calls and calls["value"] == str(len(sent)), f"{calls}, 实际={len(sent)}")
    tokens = tile(stats, "Token")
    check("翻译一页后: 记下了接口返回的 Token", tokens and tokens["value"] not in ("0", ""), str(tokens))
    cost = tile(stats, "费用")
    check("填了人民币单价: 费用按人民币估算", cost and cost["value"].startswith("¥"), str(cost))
    rows = stats.evaluate("[...document.querySelectorAll('.usage-table tbody tr')].map((tr) => [...tr.cells].map((td) => td.textContent))")
    check("明细: 网页翻译这一行用的是 m1, 次数对得上", any(r[0] == "网页翻译" and r[1] == "m1" and r[3] == str(len(sent)) for r in rows), str(rows))
    check("图表: 每日柱状图画出来了", stats.locator(".usage-chart svg path").count() >= 1)
    stats.close()

    page.bring_to_front()
    page.reload()
    mark = len(requests_log)
    env.set_active(page, True)
    page.wait_for_function("document.querySelectorAll('pttranslation').length >= 3 && !document.querySelector('ptspinner')", timeout=20000)
    page.wait_for_timeout(1500)
    env.set_active(page, False)
    stats = usage_page(env)
    cached = tile(stats, "复用译文")
    again = tile(stats, "调用")
    check("刷新后再翻译: 缓存一栏记下了缓存给出的段数, 调用次数不变",
          cached and cached["value"] != "0 段" and again["value"] == str(len(sent)) and not requests_log[mark:], f"{cached}, {again}")
    stats.on("dialog", lambda dialog: dialog.accept())
    stats.click("#clearUsage")
    stats.wait_for_timeout(800)
    check("清空统计: 调用次数回到 0", tile(stats, "调用")["value"] == "0")
    stats.close()
    page.close()
    env.settings()


OTHER_SCRIPTS = re.compile("简体中文|繁體中文|日本語|语言")
HAN = re.compile("[\u3400-\u9fff]+")


def shown_text(page):
    """Everything a page says, with what it says on hovering and to a screen reader."""
    return page.evaluate("""() => [document.body.innerText, ...[...document.querySelectorAll('[title],[placeholder],[aria-label],[data-tip],option')]
        .flatMap((el) => [el.title, el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.getAttribute('data-tip'), el.tagName === 'OPTION' ? el.textContent : ''])].join('\\n')""")


def overlay_text(page):
    return page.evaluate("""() => [...document.querySelectorAll('pt-overlay')]
        .flatMap((host) => [...host.shadowRoot.querySelectorAll('button, .ball')].flatMap((el) => [el.textContent, el.title])).join('\\n')""")


def choose_language(options, label):
    options.bring_to_front()
    options.goto(options.url.split("#")[0] + "#general")
    options.locator("#uiLanguage button", has_text=label).click()
    options.wait_for_timeout(900)


def card_open(page):
    return page.evaluate("() => [...document.querySelectorAll('pt-overlay')].some((h) => !!h.shadowRoot.querySelector('.card'))")


def close_card(page):
    page.keyboard.press("Escape")
    page.wait_for_timeout(200)


def selected_point(page, selector):
    """Selects the element's text and gives the middle of its first line."""
    select(page, selector)
    box = page.evaluate("""() => { const r = getSelection().getRangeAt(0).getClientRects()[0]; return { x: r.left + Math.min(r.width / 2, 60), y: r.top + r.height / 2 }; }""")
    page.mouse.move(box["x"], box["y"])
    return box


def press(page, ms, modifier=None):
    if modifier:
        page.keyboard.down(modifier)
    page.mouse.down()
    page.wait_for_timeout(ms)
    open_while_held = card_open(page)
    page.mouse.up()
    if modifier:
        page.keyboard.up(modifier)
    page.wait_for_timeout(300)
    return open_while_held


def group_hold(env):
    print("== 划词浮窗: 选中后按住鼠标左键")
    env.settings(smartContext={"enabled": False}, selectionMode="hold", selectionHoldMs=500)
    page = env.open("/hold")
    page.wait_for_timeout(800)

    selected_point(page, "#h1")
    check("短按选中的文字: 不出浮窗", not press(page, 250) and not card_open(page))

    selected_point(page, "#h1")
    held = press(page, 900)
    check("按住选中的文字 0.5 秒: 还按着时浮窗已出现", held)
    check("松手后: 浮窗还在", card_open(page))
    page.wait_for_function("() => [...document.querySelectorAll('pt-overlay')].some((h) => /\\S/.test(h.shadowRoot.querySelector('.card .output')?.textContent || ''))", timeout=10000)
    check("浮窗里有译文", True)
    close_card(page)

    url = page.url
    selected_point(page, "#hl")
    held = press(page, 900)
    page.wait_for_timeout(500)
    check("在链接里的选中文字上长按: 出浮窗, 松手不跳转", held and page.url == url, page.url)
    close_card(page)
    selected_point(page, "#hl")
    press(page, 150)
    page.wait_for_timeout(800)
    check("对照: 同一处短按照常跳转", page.url != url, page.url)
    page.goto(env.base + "/hold")
    page.wait_for_timeout(800)

    box = selected_point(page, "#h1")
    page.mouse.down()
    for step in range(1, 7):
        page.mouse.move(box["x"] + step * 6, box["y"] + step)
        page.wait_for_timeout(30)
    page.wait_for_timeout(900)
    dragged = card_open(page)
    page.mouse.up()
    page.wait_for_timeout(300)
    check("按住后拖动: 不出浮窗", not dragged and not card_open(page))
    close_card(page)

    page.evaluate("getSelection().removeAllRanges()")
    box = page.evaluate("""() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('#h3').firstChild); const b = r.getClientRects()[0]; getSelection().removeAllRanges(); return { x: b.left + 30, y: b.top + b.height / 2 }; }""")
    page.mouse.click(box["x"], box["y"])
    page.mouse.down(click_count=2)
    page.wait_for_timeout(900)
    double = card_open(page)
    page.mouse.up(click_count=2)
    page.wait_for_timeout(300)
    check("双击选词时第二下按住: 不出浮窗", not double and not card_open(page))
    close_card(page)

    selected_point(page, "#h1")
    check("按住 Ctrl 再长按: 不出浮窗", not press(page, 900, "Control") and not card_open(page))
    close_card(page)

    # Reply boxes and text fields: the card shows there for the other ways too, with Replace.
    replace = "() => [...document.querySelectorAll('pt-overlay')].some((h) => !!h.shadowRoot.querySelector('.card .replace'))"
    page.focus("#editor")
    selected_point(page, "#ed")
    held = press(page, 900)
    check("回帖框(可编辑区)里按住选中的文字: 出浮窗, 带替换", held and page.evaluate(replace))
    close_card(page)
    field = page.locator("#field").bounding_box()
    page.evaluate("() => { const f = document.querySelector('#field'); f.focus(); f.setSelectionRange(0, 14); }")
    page.mouse.move(field["x"] + 20, field["y"] + 12)
    held = press(page, 900)
    check("输入框里按住选中的文字: 出浮窗, 带替换", held and page.evaluate(replace))
    close_card(page)
    page.evaluate("() => { const f = document.querySelector('#field'); f.focus(); f.setSelectionRange(0, 14); }")
    page.mouse.move(field["x"] + field["width"] - 20, field["y"] + field["height"] - 12)
    check("输入框里按住没选中的地方: 不出浮窗", not press(page, 900) and not card_open(page))
    close_card(page)
    page.evaluate("() => { document.activeElement.blur(); getSelection().removeAllRanges(); }")

    env.patch(selectionHoldMs=1500)
    page.wait_for_timeout(500)
    selected_point(page, "#h1")
    page.mouse.down()
    page.wait_for_timeout(900)
    early = card_open(page)
    page.wait_for_timeout(1000)
    late = card_open(page)
    page.mouse.up()
    check("时长改成 1.5 秒: 0.9 秒时还没出, 1.9 秒时出现", not early and late, f"0.9s={early} 1.9s={late}")
    close_card(page)

    env.patch(selectionMode="button")
    page.wait_for_timeout(500)
    selected_point(page, "#h1")
    check("改回显示译按钮: 长按不出浮窗", not press(page, 900) and not card_open(page))
    page.evaluate("getSelection().removeAllRanges()")
    page.close()

    # The hover key waits as long as it is set to.
    env.patch(selectionMode="off", paragraphKey="Shift", paragraphHoldMs=1200)
    page = env.open("/hold")
    page.wait_for_timeout(800)
    box = page.locator("#h3").bounding_box()
    page.mouse.move(box["x"] + 30, box["y"] + 8)
    page.keyboard.down("Shift")
    page.wait_for_timeout(700)
    page.keyboard.up("Shift")
    page.wait_for_timeout(1500)
    check("悬停键时长 1.2 秒: 按住 0.7 秒不翻译", count(page) == 0, f"译文={count(page)}")
    page.keyboard.down("Shift")
    page.wait_for_timeout(1600)
    page.keyboard.up("Shift")
    page.wait_for_function("document.querySelectorAll('pttranslation').length === 1", timeout=10000)
    check("悬停键时长 1.2 秒: 按住 1.6 秒翻译", translated(page, "#h3"))
    env.patch(paragraphKey="off")
    page.close()

    env.settings(smartContext={"enabled": False})  # nothing about holding stored: the defaults show
    options = env.options
    options.bring_to_front()
    options.goto(options.url.split("#")[0] + "#interaction")
    options.wait_for_timeout(800)
    labels = options.evaluate("() => [...document.querySelectorAll('#selectionMode option')].map((o) => o.textContent)")
    check("下拉选项顺序: 按住鼠标左键在显示译按钮和直接翻译之间", labels[:3] == ["选中后显示“译”按钮", "选中后按住鼠标左键", "选中后直接翻译"], str(labels))
    fields = lambda: options.locator(".field-label", has_text="按住时长").count()
    hidden_before = fields()
    options.select_option("#selectionMode", "hold")
    options.wait_for_timeout(600)
    shown = fields()
    check("选按住鼠标左键: 下面多出按住时长", hidden_before == 0 and shown == 1, f"{hidden_before}->{shown}")
    field = options.locator(".field", has=options.locator(".field-label", has_text="按住时长")).locator("input")
    check("按住时长默认显示 0.5", field.input_value() == "0.5", field.input_value())
    field.fill("0.2")
    field.press("Enter")
    options.wait_for_timeout(600)
    check("填 0.2 秒: 按最短 0.5 秒保存", env.stored("selectionHoldMs") == 500 and field.input_value() == "0.5", f"{env.stored('selectionHoldMs')} {field.input_value()}")
    field.fill("0.8")
    field.press("Enter")
    options.wait_for_timeout(600)
    check("填 0.8 秒: 保存为 800 毫秒", env.stored("selectionHoldMs") == 800, str(env.stored("selectionHoldMs")))
    options.select_option("#paragraphKey", "Alt")
    options.wait_for_timeout(600)
    check("悬停翻译选了按键: 也多出按住时长", fields() == 2, str(fields()))
    second = options.locator(".field", has=options.locator(".field-label", has_text="按住时长")).nth(1).locator("input")
    second.fill("0.1")
    second.press("Enter")
    options.wait_for_timeout(600)
    check("悬停时长填 0.1 秒: 按最短 0.3 秒保存", env.stored("paragraphHoldMs") == 300, str(env.stored("paragraphHoldMs")))
    env.patch(selectionMode="off", paragraphKey="off")


def group_language(env):
    print("== 语言: 跟随浏览器、随时切换")
    chinese = launch(env.playwright, tempfile.mkdtemp(prefix="pt-e2e-zh-"), env.base, env.model, "zh-CN")
    chinese.options.wait_for_selector("#nav-general")
    check("中文浏览器首次使用: 界面是中文",
          chinese.options.inner_text("#nav-general") == "常用设置" and chinese.options.evaluate("document.documentElement.lang") == "zh-CN")
    check("中文浏览器: 扩展名是纯净翻译", chinese.options.evaluate("chrome.i18n.getMessage('extName')").startswith("纯净翻译"))
    check("中文浏览器首次使用: 翻译成简体中文", chinese.options.input_value("#targetLang") == "zh-CN")
    check("中文浏览器: 工具栏提示是纯净翻译", chinese.options.evaluate("chrome.action.getTitle({})") == "纯净翻译")
    chinese.context.close()

    profile = tempfile.mkdtemp(prefix="pt-e2e-en-")
    english = launch(env.playwright, profile, env.base, env.model, "en-US")
    options = english.options
    options.wait_for_selector("#nav-general")
    check("英文浏览器首次使用: 界面是英文",
          options.inner_text("#nav-general") == "General" and options.evaluate("document.documentElement.lang") == "en-US")
    check("英文浏览器: 扩展名是 Pure Translate", options.evaluate("chrome.i18n.getMessage('extName')").startswith("Pure Translate"))
    check("英文浏览器首次使用: 翻译成英文", options.input_value("#targetLang") == "en")
    check("英文浏览器: 工具栏提示是 Pure Translate", options.evaluate("chrome.action.getTitle({})") == "Pure Translate")
    link = options.locator(".author-link")
    check("设置页署名: 指向工具页, 在新标签页打开",
          link.inner_text() == "Created by @liuqi" and link.get_attribute("href") == "https://blog.liu-qi.cn/tools/" and link.get_attribute("target") == "_blank")

    left = {}
    for page_id in options.evaluate("[...document.querySelectorAll('button.nav')].map((el) => el.id.slice(4))"):
        options.click(f"#nav-{page_id}")
        options.wait_for_timeout(400)
        found = HAN.findall(OTHER_SCRIPTS.sub("", shown_text(options)))
        if found:
            left[page_id] = sorted(set(found))
    check("英文设置页: 每一页都没有漏掉的中文", not left, str(left))

    english.settings(providers=english.settings_dict()["providers"], floatingButton=True, contextMenu={"page": True, "selection": True, "display": True})
    english.watch_menus()
    page = english.open("/read")
    english.set_active(page, True)
    page.wait_for_function("document.querySelectorAll('pttranslation').length >= 3 && !document.querySelector('ptspinner')", timeout=20000)
    page.wait_for_timeout(1500)
    title = lambda item: (english.menu(f"pure-translate-{item}") or {}).get("title")
    check("英文: 右键菜单写的是英文", title("toggle") == "Show original", str(title("toggle")))
    check("英文: 悬浮球菜单是英文", "Open settings" in overlay_text(page) and "Show original (drag to move)" in overlay_text(page), overlay_text(page))
    popup = english.popup(page)
    popup.wait_for_timeout(700)
    found = HAN.findall(OTHER_SCRIPTS.sub("", shown_text(popup)))
    check("英文弹窗: 没有漏掉的中文", not found and "Show original" in popup.inner_text("#toggle"), str(found))
    check("弹窗标题: 图标和名称是同一个链接, 排在一行, 没有署名", popup.evaluate("""() => { const a = document.querySelector('.pop-head a.name'),
        i = a.querySelector('img').getBoundingClientRect(), n = a.querySelector('span').getBoundingClientRect();
        return !document.querySelector('.author-link') && a.href === 'https://blog.liu-qi.cn/tools/' && a.target === '_blank'
            && n.left >= i.right && n.top < i.bottom && n.bottom > i.top; }"""))

    mark, before = len(requests_log), count(page)
    choose_language(options, "简体中文")
    check("切到中文: 设置页立即变成中文", options.inner_text("#nav-general") == "常用设置" and options.evaluate("document.documentElement.lang") == "zh-CN")
    check("切到中文: 打开着的弹窗跟着变", "显示原文" in popup.inner_text("#toggle"))
    page.bring_to_front()
    page.wait_for_timeout(1200)
    check("切到中文: 右键菜单跟着变", title("toggle") == "显示原文" and title("display") == "切换双语对照 / 仅显示译文", str(title("toggle")))
    check("切到中文: 网页上的悬浮球跟着变", "打开设置" in overlay_text(page) and "Open settings" not in overlay_text(page), overlay_text(page))
    check("切换语言: 不重新翻译, 译文原样保留", not requests_log[mark:] and count(page) == before, f"{requests_log[mark:]}, {count(page)}/{before}")
    page.bring_to_front()
    page.evaluate("""() => { const open = document.createElement('button'); open.id = 'to-fullscreen'; open.textContent = '.';
        open.style.cssText = 'position:fixed;left:0;top:0;z-index:9'; open.onclick = () => document.documentElement.requestFullscreen();
        document.body.append(open); }""")
    page.click("#to-fullscreen")
    page.wait_for_function("!!document.fullscreenElement", timeout=5000)
    page.wait_for_timeout(700)
    page.evaluate("""() => { window.__wrote = [];
        for (const host of document.querySelectorAll('pt-overlay')) new MutationObserver((records) => { for (const r of records)
            if (r.type === 'childList' || r.attributeName === 'title') window.__wrote.push(r.type + ' ' + r.target.className); })
            .observe(host.shadowRoot, { subtree: true, childList: true, attributes: true }); }""")
    english.patch(uiLanguage="en")
    page.wait_for_timeout(1000)
    wrote = page.evaluate("window.__wrote")
    check("全屏期间切换语言: 网页上一个字也不改", not wrote, str(wrote[:4]))
    page.evaluate("document.exitFullscreen()")
    page.wait_for_timeout(1000)
    check("退出全屏: 悬浮球换成新语言", "Open settings" in overlay_text(page), overlay_text(page))

    english.patch(providers=options.evaluate("""async () => { const { settings } = await chrome.storage.local.get('settings');
        return [{ id: 'google', name: 'Google 翻译', kind: 'google', enabled: true }, ...settings.providers.filter((p) => p.id !== 'google')]; }"""))
    options.bring_to_front()
    options.click("#nav-providers")
    options.locator(".list-item", has_text="Google Translate").click()
    options.fill("#providerName", "Google Translate ")
    options.press("#providerName", "Tab")
    options.wait_for_timeout(800)
    saved = [p["name"] for p in english.stored("providers") if p["id"] == "google"]
    check("英文界面: 显示用的译名不会被存成自定义名称", saved == ["Google 翻译"], str(saved))
    english.patch(uiLanguage="zh")
    options.wait_for_timeout(800)
    english.context.close()

    again = launch(env.playwright, profile, env.base, env.model, "en-US")
    again.options.wait_for_selector("#nav-general")
    check("选过中文: 英文浏览器重开后仍是中文", again.options.inner_text("#nav-general") == "常用设置")

    choose_language(again.options, "跟随浏览器")
    check("改回跟随浏览器: 英文浏览器里回到英文", again.options.inner_text("#nav-general") == "General")

    settings_page = again.options
    settings_page.click("#nav-appearance")
    wrapped = []
    for language in ("en", "zh"):
        for scale in (100, 160):
            again.patch(uiLanguage=language, fontScale=scale)
            settings_page.wait_for_timeout(700)
            for width in (761, 1000, 1080, 1280, 1320, 1440, 1600, 1920, 2560, 3400):
                settings_page.set_viewport_size({"width": width, "height": 900})
                settings_page.wait_for_timeout(60)
                if settings_page.evaluate("""() => [...document.querySelectorAll('.style-tile pttranslation')].some((el) => {
                        const range = document.createRange(); range.selectNodeContents(el);
                        const rects = [...range.getClientRects()].filter((r) => r.width > 1);
                        return Math.max(...rects.map((r) => r.top)) >= Math.min(...rects.map((r) => r.bottom)) - 3; })"""):
                    wrapped.append(f"{language}/{scale}%/{width}")
    check("译文样式: 中英文样例在各种窗口宽度和译文大小下都不换行", not wrapped, str(wrapped[:12]))
    again.context.close()


def group_large(env):
    print("== 很长的页面")
    env.settings()
    page = env.open("/large", 1000, 800)
    env.set_active(page, True)
    page.wait_for_timeout(4000)
    check("很长的页面: 先只翻译视口附近", translated(page, "#e0") and not translated(page, "#e1500"))
    page.evaluate("document.getElementById('e1500').scrollIntoView()")
    page.wait_for_timeout(2500)
    check("很长的页面: 跳到中间, 眼前的段落被翻译", translated(page, "#e1500"))
    page.evaluate("document.getElementById('box').scrollIntoView(); document.getElementById('box').scrollTop = 1e6")
    page.wait_for_timeout(2500)
    check("很长的页面: 内层滚动区滚到底, 段落被翻译", translated(page, "#n299"))
    page.evaluate("scrollTo(0, 1e7)")
    page.wait_for_timeout(2000)
    page.evaluate("document.getElementById('later').className = 'open'; document.getElementById('folded').scrollIntoView()")
    page.wait_for_timeout(4000)
    check("很长的页面: 只改样式展开的内容被翻译", translated(page, "#folded"))
    check("很长的页面: 最后一段被翻译", translated(page, "#last"))
    env.set_active(page, False)
    page.wait_for_timeout(1500)
    check("很长的页面: 显示原文后不留译文", count(page) == 0)
    page.close()


def group_turned(env):
    print("== 翻转的元素")
    # Turned over an odd number of times between the translation and the page: shown upside down or mirrored.
    upside_down = """() => {
      const title = document.querySelector('#title');
      const outputs = [...document.querySelectorAll('pttranslation')];
      if (title.firstChild.data?.startsWith('译:')) outputs.push(title);
      return outputs.map((el) => {
        let turns = 0;
        for (let n = el; n; n = n.parentElement) {
            const style = getComputedStyle(n);
            const m = new DOMMatrix(style.transform === 'none' ? undefined : style.transform);
            if (m.d < 0) turns++;
            if (style.rotate !== 'none') turns++;
        }
        return [el === title ? title.id : el.parentElement.id || el.parentElement.localName, turns % 2 === 1];
      });
    }"""
    for mode in ["bilingual", "translationOnly"]:
        env.settings(alwaysSites=["127.0.0.1"], displayMode=mode)
        page = env.open("/turned", 1000, 800)
        page.wait_for_timeout(2500)
        shown = page.evaluate(upside_down)
        title = [flipped for parent, flipped in shown if parent == "title"]
        check(f"翻转的元素({mode}): 谷歌结果标题的译文正着显示", title == [False], shown)
        check(f"翻转的元素({mode}): 只是挪了位置的行内块仍和句子一起翻译",
              page.evaluate("() => !document.querySelector('#moved pttranslation') && !document.querySelector('#moved').textContent.includes('译:') && document.querySelector('#mixed').textContent.includes('译:')"))
        page.close()


def launch(playwright, profile, base, model, language="zh-CN"):
    """A browser with the extension loaded, on the given profile, and its settings page open."""
    context = playwright.chromium.launch_persistent_context(
        profile, channel="chromium", headless=True,
        args=[f"--disable-extensions-except={EXT}", f"--load-extension={EXT}", f"--lang={language}",
              "--no-proxy-server", "--disable-sync", "--disable-background-networking",
              "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost"])
    worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
    options = context.new_page()
    options.goto(f"chrome-extension://{worker.url.split('/')[2]}/options.html")
    env = Env(context, worker, options, base, model)
    env.playwright = playwright
    return env


def main():
    # Imported groups must share the same page registry, model log and check results.
    sys.modules.setdefault("run_e2e", sys.modules[__name__])
    from controls_review import group_controls_review
    from action_targets import group_action_targets
    from visibility import group_visibility
    from cross_site import group_cross_site
    from scope_regressions import group_scope
    from paint_protection import group_paint
    from aria_review import group_aria_review
    from layout_review import group_layout_review
    from in_place import group_in_place
    from layout_guard import group_layout_guard, REPLIES
    from rich_text import group_rich, REPLIES as RICH_REPLIES
    from ownership import group_ownership
    from normal_content import group_normal_content
    from social_input import group_social_input
    from header_intro import group_header_intro
    from element_coverage import group_elements

    site, model = serve(Site), serve(Model)
    runners = {"ui": group_ui, "fullscreen": group_fullscreen, "frames": group_frames, "context": group_context, "cost": group_cost,
               "spa": group_spa, "hold": group_hold, "keys": group_keys, "requests": group_requests, "guard": group_guard, "large": group_large, "usage": group_usage, "language": group_language, "turned": group_turned}
    runners["controls"] = group_controls_review
    runners["actions"] = group_action_targets
    runners["visibility"] = group_visibility
    runners["cross-site"] = group_cross_site
    runners["scope"] = group_scope
    runners["paint"] = group_paint
    runners["aria"] = group_aria_review
    runners["layout"] = group_layout_review
    runners["inplace"] = group_in_place
    runners["layout-guard"] = group_layout_guard
    runners["rich"] = group_rich
    runners["ownership"] = group_ownership
    runners["normal"] = group_normal_content
    runners["social-input"] = group_social_input
    runners["header-intro"] = group_header_intro
    runners["elements"] = group_elements
    with sync_playwright() as p:
        env = launch(p, tempfile.mkdtemp(prefix="pt-e2e-"), f"http://127.0.0.1:{site}", model)
        context, options = env.context, env.options
        for name in GROUPS:
            mock_replies.clear()
            if name == "layout-guard":
                mock_replies.update(REPLIES)
            if name == "rich":
                mock_replies.update(RICH_REPLIES)
            try:
                runners[name](env)
            except Exception as error:  # a broken step is a failed check, and the other groups still run
                check(f"{name}: 这一组没有跑完", False, str(error).splitlines()[0][:200])
                for page in context.pages:
                    if page is not options:
                        page.close()
        context.close()
    print(f"\n{sum(results)}/{len(results)} 通过")
    sys.exit(0 if all(results) else 1)


if __name__ == "__main__":
    main()
