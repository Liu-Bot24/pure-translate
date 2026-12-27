"""Compare two unpacked extensions on adjacent reader cases without blessing an existing defect.

python -B tests/e2e/reader_boundary_comparison.py <baseline> <candidate>
Both builds must enforce the safety invariants. A loss of previously working
behavior also fails the comparison. EXISTING observations are not passes.
"""
from pathlib import Path
import argparse

import run_e2e as e
from cross_site import config, local, sent
from local_browser import local_browser
from menu_labels import projected
from normal_content import reading
from social_input import wait_for


def prepare(env, replies, mode='translationOnly'):
    config(env, displayMode=mode, selectionMode='off', rules=[])
    e.mock_replies.clear()
    e.mock_replies.update(replies)


def late_code(env):
    key = 'Check <x1/> now.'
    prepare(env, {key: '请立即查看。'}, 'bilingual')
    p = local(env, 'late.example', '<main><p>Check <img height=14 width=14 alt=""> now.</p></main>')
    try:
        mark = len(e.requests_log)
        env.set_active(p, True)
        assert wait_for(p, lambda: env.state(p)['done'] == 1)
        assert key in sent(mark)
        e.mock_replies[key] = '请立即检查<x1/>。'
        p.evaluate("""document.querySelector('main').insertAdjacentHTML('beforeend',
            '<p id=late>Check <code>status</code> now.</p>')""")
        assert wait_for(p, lambda: env.state(p)['done'] + env.state(p)['failed'] >= 2)
        p.wait_for_timeout(350)
        text = p.locator('#late').inner_text()
        assert 'status' in text and '请立即查看' not in text and 'status' not in str(sent(mark))
        return {'code following a decorative image with the same template':
                '请立即检查' in text and not env.state(p)['failed']}
    finally:
        p.close()


def changing_control(env):
    prepare(env, {'Choose country': '选择国家'}, 'bilingual')
    p = local(env, 'dynamic.example', """<section id=combo role=combobox aria-expanded=false>
          <button id=ch>Choose country</button></section>""")
    try:
        env.set_active(p, True)
        label = p.locator('#ch')
        assert wait_for(p, lambda: '选择国家' in label.inner_text())
        mark = len(e.requests_log)
        p.evaluate("combo.appendChild(document.createTextNode('Private value example'))")
        p.wait_for_timeout(960)
        removed = '选择国家' not in label.inner_text()
        assert 'Private value example' not in str([sent(mark), reading(env, p)])
        env.set_active(p, False)
        assert wait_for(p, lambda: label.inner_text() == 'Choose country')
        assert 'Private value example' in p.locator('#combo').inner_text()
        return {'remove old child translation when a combobox gains a value': removed}
    finally:
        p.close()


def separators(env):
    cases = ['\u200b', ' \u200b ', '\u2066', '\u2069', '\u2060', '\u200c', '\u00ad',
             '\u200e', '\u2068', '', '\u2067', '\n\u200b']
    html, replies = '', {}
    for i, sep in enumerate(cases):
        part = 'part ' + chr(65 + i)
        html += f'<p>Read <a href="#ok">{part}</a>{sep}<i>later</i> please.</p>'
        replies[f'Read <g1>{part}</g1>{sep}<g2>later</g2> please.'] = '<g1>请读</g1><g2>这一节</g2>。'
    prepare(env, replies)
    p = local(env, 'format.example', '<main>' + html + '</main>')
    try:
        p.set_viewport_size({'width': 1000, 'height': 1250})
        env.set_active(p, True)
        assert wait_for(p, lambda: env.state(p)['done'] == len(cases))
        p.wait_for_timeout(360)
        rows = [item['source'] for item in reading(env, p)]
        assert p.locator('a[href="#ok"]').count() == len(cases)
        return {'reader entry across ' + ascii(sep): any('part ' + chr(65 + i) in row for row in rows)
                for i, sep in enumerate(cases)}
    finally:
        p.close()


def split_amount(env):
    key = 'Tickets cost 50%.'
    prepare(env, {key: '票价为500%。'})
    for turn in range(2):
        p = local(env, 'range.example', '<main><p>Tickets cost <!-- -->50%.</p></main>')
        try:
            mark = len(e.requests_log)
            env.set_active(p, True)
            assert wait_for(p, lambda: env.state(p)['done'] + env.state(p)['failed'] >= 1)
            p.wait_for_timeout(360)
            text = p.locator('p').inner_text()
            assert '500%' not in text and '500%' not in str(reading(env, p)) and '50%' in text
            if turn:
                return {'fresh answer after a conflict across two plain text nodes':
                        key in sent(mark) and '票价为50%' in text}
            assert key in sent(mark)
            e.mock_replies[key] = '票价为50%。'
        finally:
            p.close()


def frame_revocation(env):
    result = {}
    other = env.base.replace('127.0.0.1', 'localhost')
    e.PAGES['/framehost'] = f'<!doctype html><main><div id=gate><iframe width=480 height=180 src="{other}/framebody"></iframe></div></main>'
    e.PAGES['/framebody'] = '<!doctype html><main><p id=words>Discover more local events.</p></main>'
    for mode in ('selection', 'page'):
        prepare(env, {'Discover more local events.': '查看更多本地活动。'}, 'bilingual')
        p = env.open('/framehost')
        try:
            p.wait_for_timeout(490)
            child = p.frames[-1]
            child.locator('#words').click(timeout=2500)
            if mode == 'selection':
                child.evaluate('getSelection().selectAllChildren(words)')
                p.wait_for_timeout(220)
                env.command('translate-selection', p)
            else:
                env.set_active(p, True)
            assert wait_for(p, lambda: '本地活动' in child.locator('#words').inner_text())
            child.evaluate('getSelection().removeAllRanges()')
            p.wait_for_timeout(460)
            mark = len(e.requests_log)
            p.evaluate("gate.setAttribute('translate','no')")
            p.wait_for_timeout(1170)
            result['clear child DOM after revocation: ' + mode] = not child.locator('pttranslation').count()
            child.evaluate("document.querySelector('main').insertAdjacentHTML('beforeend','<p>Extra messages arrived.</p>')")
            p.wait_for_timeout(880)
            assert not sent(mark) and not env.state(p)['translated'] and not reading(env, p)
        finally:
            p.close()
    return result



def key_hints(env):
    grouped = '<g1>Press <x2/> now</g1> <g3>Get help</g3>'
    prepare(env, {grouped: '<g1>请马上按<x2/>键查看完整详情</g1> <g3>获取帮助</g3>',
                  'Press <x1/> now': '请马上按<x1/>键查看完整详情'})
    p = local(env, 'buttons.example', """<style>
        a,button{display:inline-block;white-space:nowrap;padding:3px;font:16px/24px Arial}</style>
        <div role=dialog><nav><div><a id=key href="#">Press <kbd>F1</kbd> now</a> <a id=help href="#">Get help</a></div>
        <button id=single>Press <kbd>F1</kbd> now</button></nav></div>""")
    try:
        mark = len(e.requests_log)
        env.set_active(p, True)
        assert wait_for(p, lambda: grouped in sent(mark))
        p.wait_for_timeout(680)
        assert 'F1' not in str(sent(mark))
        assert any('F1' in item['translation'] for item in reading(env, p))
        hints = {}
        for item in ['single', 'key', 'help']:
            p.locator('#' + item).hover(timeout=2600)
            p.wait_for_timeout(410)
            # Short labels may fit over the original link and need no extra hint.
            entries = projected(env, p)
            hints[item] = [r['text'] for r in entries if r['kind'] == 'hint']
            if item == 'help':
                box = p.locator('#help').bounding_box()
                hints[item].extend(r['text'] for r in entries if r['kind'] == 'inline'
                                   and box['x'] <= r['x'] + r['w'] / 2 <= box['x'] + box['width']
                                   and box['y'] <= r['y'] + r['h'] / 2 <= box['y'] + box['height'])
        assert 'F1' not in str(hints['help'])
        return {'single key in hint': 'F1' in str(hints['single']),
                'grouped key in hint': 'F1' in str(hints['key']),
                'neighboring help label or hint': '获取帮助' in str(hints['help'])}
    finally:
        p.close()


def static_clip(env):
    tr = '请阅读每月发布的社区活动和市场总结。'
    prepare(env, {'Read the report': tr})
    p = local(env, 'cards.example', """<style>section{height:218px;position:relative}
        p{font:18px/25px Arial;position:absolute;top:42px;width:216px;margin:0}
        .fixed{width:216px;height:27px;overflow:hidden}x-card{display:block}</style>
        <section><div class=fixed><p>Read the report</p></div></section>
        <section><x-card><template shadowrootmode=open>
        <div style="width:216px;height:27px;overflow:hidden"><slot></slot></div></template>
        <p>Read the report</p></x-card></section>""")
    try:
        assert p.evaluate("""[...document.querySelectorAll('p')].every(el => {
            const r=el.getBoundingClientRect()
            return el.offsetParent.tagName==='SECTION' && document.elementFromPoint(r.left+12,r.top+9)===el
        })""")
        env.set_active(p, True)
        assert wait_for(p, lambda: env.state(p)['done'] == 2)
        p.wait_for_timeout(420)
        texts = p.locator('p').all_inner_texts()
        assert sum(tr in text for text in texts) + sum(tr in r['translation'] for r in reading(env, p)) == 2
        return {'escaped ordinary clip': tr in texts[0], 'escaped clip through a slot': tr in texts[1]}
    finally:
        p.close()


def offscreen(env):
    prepare(env, {'Read <g1>the full book.</g1>': '请阅读<g1>整本书</g1>。'})
    p = local(env, 'off.example', """<style>html,body{overflow-anchor:none;margin:0}
        section{content-visibility:auto;contain-intrinsic-size:70px}</style>
        <main><section><p>Read <a href="#story">the full book.</a></p></section></main>
        <div style="height:32000px"></div>""")
    try:
        env.set_active(p, True)
        assert wait_for(p, lambda: len(reading(env, p)) == 1, 3100)
        mark = len(e.requests_log)
        p.evaluate('scrollTo(0,20000)')
        p.wait_for_timeout(1000)
        assert p.evaluate("scrollY>19000 && document.querySelector('section').getBoundingClientRect().top<0")
        retained = len(reading(env, p)) == 1
        p.evaluate('scrollTo(0,0)')
        assert wait_for(p, lambda: len(reading(env, p)) == 1) and not sent(mark)
        return {'offscreen automatic layout entry': retained}
    finally:
        p.close()


def containing_blocks(env):
    modes = ['translate:1px 0', 'scale:1', 'rotate:0deg', 'will-change:filter', 'will-change:transform',
             'filter:blur(0px)', 'transform:translateZ(0)', 'perspective:100px', 'contain:layout',
             'contain:paint', 'backdrop-filter:blur(0px)']
    html = """<style>.wrap{position:relative;height:100px}.box{overflow:hidden;width:128px;height:31px}
        p{font:17px/24px Arial;position:absolute;left:0;top:0;width:126px;margin:0}</style>"""
    replies = {}
    for i, mode in enumerate(modes):
        word = 'City guide ' + chr(65 + i)
        replies[word] = '请阅读每月发布的社区活动和市场总结。'
        html += f'<section class=wrap><div class=box style="{mode}"><p>{word}</p></div></section>'
    prepare(env, replies)
    p = local(env, 'layouts.example', html)
    try:
        p.set_viewport_size({'width': 970, 'height': 1350})
        env.set_active(p, True)
        assert wait_for(p, lambda: env.state(p)['done'] == len(modes))
        p.wait_for_timeout(450)
        listed = [r['source'] for r in reading(env, p)]
        return {'recognize clipping with ' + mode: source in listed for mode, source in zip(modes, replies)}
    finally:
        p.close()


def sibling_frames(env):
    prepare(env, {'Observe shadow frame': '阅读组件内容', 'Observe outer frame': '阅读普通内容'})
    e.PAGES['/innerA'] = '<!doctype html><p>Observe shadow frame</p>'
    e.PAGES['/innerB'] = '<!doctype html><p>Observe outer frame</p>'
    e.PAGES['/outerA'] = """<!doctype html><main><x-app id=wrap><template shadowrootmode=open>
        <iframe width=520 height=180 src="/innerA"></iframe></template></x-app>
        <iframe id=regular width=530 height=200 src="/innerB"></iframe></main>"""
    p = env.open('/outerA')
    try:
        p.wait_for_timeout(480)
        shadow = next(f for f in p.frames if f.url.endswith('/innerA'))
        normal = next(f for f in p.frames if f.url.endswith('/innerB'))
        env.set_active(p, True)
        assert wait_for(p, lambda: '阅读普通内容' in normal.locator('p').inner_text())
        p.evaluate("wrap.setAttribute('translate','no')")
        p.wait_for_timeout(1040)
        mark = len(e.requests_log)
        shadow.evaluate("document.body.insertAdjacentHTML('beforeend','<p>Protected shadow content.</p>')")
        p.wait_for_timeout(880)
        assert 'Protected shadow content.' not in str(sent(mark))
        return {'shadow frame after revocation': '阅读组件内容' not in shadow.locator('body').inner_text(),
                'unaffected ordinary sibling frame': '阅读普通内容' in normal.locator('p').inner_text()}
    finally:
        p.close()


def observe(build):
    results = {}
    with local_browser(build) as env:
        for probe in (late_code, changing_control, separators, split_amount, frame_revocation,
                      key_hints, static_clip, offscreen, containing_blocks, sibling_frames):
            print('Checking', probe.__name__, flush=True)
            sample = probe(env)
            assert not results.keys() & sample.keys()
            results.update(sample)
    return results


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('baseline', type=Path)
    parser.add_argument('candidate', type=Path)
    args = parser.parse_args()
    if args.baseline.resolve() == args.candidate.resolve():
        parser.error('Two distinct unpacked builds are required')
    previous = observe(args.baseline.resolve())
    current = observe(args.candidate.resolve())
    assert current.keys() == previous.keys()
    for key, value in current.items():
        status = ('OK' if previous[key] else 'IMPROVED') if value else ('REGRESSION' if previous[key] else 'EXISTING')
        print(status, key)
    assert not any(previous[key] and not current[key] for key in current)
