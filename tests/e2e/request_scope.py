"""Cross-check scope at the HTTP boundary using only local, synthetic content.

Run from the project root with python -B tests/e2e/request_scope.py .output/chrome-mv3.
The only observations kept by the mock model are which test markers it saw.
"""
import json
import sys
from pathlib import Path

import run_e2e as e
from local_browser import local_browser

TAGS = ('Editor', 'Excluded', 'NoTranslate', 'Ignored', 'Aria', 'Hidden', 'Password', 'Transparent',
        'Inert', 'Prompt', 'Typed', 'Textarea', 'Verbatim', 'Player', 'Fold', 'Allowed', 'Title',
        'Meta', 'Outside', 'Trailing', 'Shadow', 'Slotted', 'Textbox', 'ProtectedRoot')
seen = []


class Record(e.Model):
    def do_POST(self):
        messages = json.loads(self.rfile.read(int(self.headers['Content-Length'])))['messages']
        system, message = [entry['content'] for entry in messages[:2]]
        context = system.startswith('You prepare briefs')
        found = {word for word in TAGS if word + 'SampleAlpha' in system + message}
        seen.append(('context' if context else 'translate', found))
        if context:
            answer = json.dumps({'summary': 'Public article', 'domain': 'article', 'terms': []})
        else:
            answer = json.dumps(['结果' + str(len(t)) for t in json.loads(message)])
        data = json.dumps({'choices': [{'message': {'content': answer}}]}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def configure(env, include, smart):
    env.settings(displayMode='translationOnly', translateTitle=False,
                 smartContext={'enabled': smart, 'maxChars': 4000, 'neighbours': 2},
                 rules=[{'id':'local', 'name':'local', 'matches':['127.0.0.1'], 'enabled':True,
                         'action':'inherit', 'overrides':{}, 'include':include, 'exclude':'.skip', 'css':''}])


def context_check(extension, include, smart):
    e.PAGES['/boundaries'] = """<!doctype html><meta charset=utf-8><title>TitleSampleAlpha</title>
      <meta name=description content=MetaSampleAlpha><body><main>
      <p>OutsideSampleAlpha</p><section class=selected>
      <div contenteditable=true>EditorSampleAlpha</div><div role=textbox>TextboxSampleAlpha</div>
      <div class=skip>ExcludedSampleAlpha</div>
      <div class=notranslate>NoTranslateSampleAlpha</div><div translate=no>IgnoredSampleAlpha</div>
      <div aria-hidden=true>AriaSampleAlpha</div><div hidden>HiddenSampleAlpha</div>
      <input type=password value=PasswordSampleAlpha>
      <div style="opacity:0">TransparentSampleAlpha</div>
      <div inert>InertSampleAlpha</div>
      <input type=search placeholder=PromptSampleAlpha>
      <input type=text value=TypedSampleAlpha>
      <textarea>TextareaSampleAlpha</textarea>
      <pre>VerbatimSampleAlpha</pre>
      <div class=video-js>PlayerSampleAlpha</div>
      <details><summary>More</summary><p>FoldSampleAlpha</p></details>
      <div id=panel><p slot=label>SlottedSampleAlpha</p></div>
      <script>panel.attachShadow({mode:'open'}).innerHTML=
          '<div class="skip"><p>ShadowSampleAlpha</p><slot name="label"></slot></div>';</script>
      <p>AllowedSampleAlpha</p>""" + ''.join(f'<p>{i} {words}</p>' for i, words in enumerate(e.ASTRO * 2)) + """
      </section><p>TrailingSampleAlpha</p></main></body>"""
    with local_browser(extension, Record) as env:
        configure(env, include, smart)
        seen.clear()
        page = env.open('/boundaries', 1360, 1900)
        env.set_active(page, True)
        page.wait_for_timeout(2000)
        allowed = {'Allowed'} if include else {'Allowed', 'Outside', 'Trailing'}
        for stage in ('translate', 'context'):
            actual = set().union(*(names for kind, names in seen if kind == stage))
            expected = set() if stage == 'context' and not smart else allowed
            e.check(f'范围 {include or "默认"}，上下文 {smart}，{stage} 仅含允许的测试标记',
                    actual == expected, ','.join(sorted(actual)))
        env.set_active(page, False)
        page.close()


def root_check(extension):
    e.PAGES['/outer'] = """<!doctype html><div class=skip><main><p>ProtectedRootSampleAlpha</p>""" + (
        ''.join(f'<p>{words}</p>' for words in e.ASTRO)) + """</main></div><article><p>AllowedSampleAlpha</p>""" + (
        ''.join(f'<p>{i} {words}</p>' for i, words in enumerate(e.ASTRO*2))) + """</article>"""
    with local_browser(extension, Record) as env:
        configure(env, '', True)
        seen.clear()
        page = env.open('/outer', 1360, 2100)
        env.set_active(page, True)
        page.wait_for_timeout(1800)
        e.check('候选正文根节点自身在排除区内时不读取其中内容，允许的正文仍翻译',
                set().union(*(s for _, s in seen)) == {'Allowed'})
        env.set_active(page, False)
        page.close()


def boundaries(extension):
    markup = '<main><p>Before the long paragraph</p>'
    for count in (1, 22, 23, 24, 25, 40):
        formatted = ' '.join(f'<b>section {index}</b>' for index in range(count))
        markup += (f'<p>Item {count} {formatted} <span translate=no>HiddenSentinel{count}</span> '
                   f'and <code>CodeSentinel{count}</code> afterwards.</p>')
    markup += '<p>Public long paragraph ' + ' '.join(f'<b>story {i}</b>' for i in range(30)) + '</p>'
    markup += '<p>After the long paragraph</p></main>'
    e.PAGES['/placeholder-limit'] = '<!doctype html>' + markup
    with local_browser(extension) as env:
        configure(env, '', False)
        mark=len(e.requests_log)
        page=env.open('/placeholder-limit', 1400, 1500)
        env.set_active(page, True)
        page.wait_for_timeout(1300)
        events=e.translate_requests(mark)
        strings=[s for req in events for s in req['texts']]
        e.check('占位符到达上限时仍不发送禁译片段或代码',
                not any(word in text for text in strings for word in ('HiddenSentinel','CodeSentinel')))
        e.check('两侧段落及未超限的混合段落正常请求',
                all(any(text.startswith(prefix) for text in strings) for prefix in
                    ('Before the long', 'Item 1 ', 'Item 22 ', 'After the long')))
        e.check('普通长段落不因格式标记多被一概拦住',
                any(text.startswith('Public long paragraph') for text in strings))
        env.set_active(page, False)
        page.close()


if __name__ == '__main__':
    for scope in ['', '.selected']:
        for enabled in [False, True]:
            context_check(Path(e.EXT), scope, enabled)
    root_check(Path(e.EXT))
    boundaries(Path(e.EXT))
    print(f'{sum(e.results)}/{len(e.results)} 通过')
    sys.exit(0 if all(e.results) else 1)
