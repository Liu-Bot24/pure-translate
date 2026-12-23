"""Page-only handling of punctuation errors, with an isolated profile and loopback model."""
import json
import sys
from collections import Counter
from pathlib import Path

import run_e2e as e
from local_browser import local_browser
from normal_content import configure, stop

calls = Counter()
source = 'The shuttle departs from the northern station.'
normal = 'The ticket office opens in the morning.'
refused = 'Visitors can leave luggage near the entrance.'
unwrapped = 'This garden is open on Sundays.'
display = '班车从北站出发，沿途停靠。'
ordinary = '售票处早上开门。'
later = '下一班车从北站出发。'


class PunctuationModel(e.Model):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        texts = json.loads(body['messages'][1]['content'])
        if len(texts) > 1:
            content = 'invalid batch'
        else:
            text = texts[0]
            calls[text] += 1
            content = {
                source: '[“' + display + '”]' if calls[source] <= 2 else json.dumps([later]),
                normal: json.dumps([ordinary]),
                refused: '[“抱歉，我无法提供翻译。”]',
                unwrapped: '这里是额外说明。',
            }.get(text, 'invalid')
        data = json.dumps({'choices': [{'message': {'content': content}}]}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def verify(env, mode):
    calls.clear()
    configure(env, mode)
    e.PAGES['/format'] = f"""<!doctype html><html lang=en><meta charset=utf-8>
        <main><p id=one>{source}</p><p id=two>{normal}</p><p id=three>{refused}</p>
        <p id=four>{unwrapped}</p><p translate=no>Filtered example</p></main>"""
    page = env.open('/format')
    check = lambda label, passed: e.check(mode + ' ' + label, passed)
    page.evaluate("window.saved = document.querySelector('main').cloneNode(true)")
    env.set_active(page, True)
    page.wait_for_function("!document.querySelector('pt-spinner') && document.body.innerText.includes('售票处')", timeout=10000)
    page.wait_for_timeout(420)
    state = env.state(page)
    text = page.locator('#one').inner_text()
    check('外层弯引号被识别，正文标点保留', display in text and '[“' not in text)
    check('遵守当前显示方式', (source in text) == (mode == 'bilingual'))
    check('正常结果仍可见', ordinary in page.locator('#two').inner_text())
    check('拒答与裸文本未写到网页上', page.evaluate("""()=>
        !document.body.innerText.includes('抱歉') && !document.body.innerText.includes('额外说明')"""))
    check('仅两条不可靠的结果报错', state['failed'] == 2 and state['translated'] == 2)
    check('原有重试次数不变，禁译段落未发送', dict(calls) == {source: 2, normal: 1, refused: 2, unwrapped: 2})
    # Add a new occurrence after the first request has ended. It must not reuse
    # the display-only result, even from the page's own cache.
    page.evaluate("""([a,b]) => {
        for (const [id, value] of [['repeat',a], ['cached',b]]) {
            const p = document.createElement('p'); p.id=id; p.textContent=value;
            document.querySelector('main').append(p);
        }
    }""", [source, normal])
    page.wait_for_function("document.querySelector('#cached').innerText.includes('售票处')", timeout=10000)
    page.wait_for_timeout(750)
    check('新位置会重新获取临时译文，正常译文继续复用',
          later in page.locator('#repeat').inner_text() and calls[source] == 3 and calls[normal] == 1)
    stop(env, page)
    check('关闭翻译后原文和结构还原', page.evaluate("""()=>{
        document.querySelector('#repeat').remove(); document.querySelector('#cached').remove();
        return document.querySelector('main').isEqualNode(window.saved);
    }"""))
    page.close()


if __name__ == '__main__':
    for mode in ('translationOnly', 'bilingual'):
        with local_browser(Path(e.EXT), PunctuationModel) as env:
            verify(env, mode)
    print(f'{sum(e.results)}/{len(e.results)} 通过')
    sys.exit(0 if all(e.results) else 1)
