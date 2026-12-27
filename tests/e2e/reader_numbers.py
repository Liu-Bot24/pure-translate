"""Replay provider formatting and numeric conflicts against a local translation service."""
from pathlib import Path
import json
import sys

import run_e2e as e
from cross_site import config, local, sent
from local_browser import local_browser
from normal_content import reading
from social_input import wait_for
from retry_model import setup, TranslationStub


def completed(env, p, count):
    def ready():
        state = env.state(p)
        return state['done'] + state['failed'] == count
    assert wait_for(p, ready, 5500)
    p.wait_for_timeout(350)


def localized(env):
    cases = [
        ('Doors open at', '3 pm', '开门时间是', '下午3点'),
        ('Doors close at', '3:00 PM', '关门时间为', '下午3:00'),
        ('Updated in', 'July 2025', '更新于', '2025年7月'),
        ('Available until', 'March 1', '截止到', '3月1日'),
        ('The event starts on', 'Sept. 5, 2025', '活动开始于', '2025年9月5日'),
        ('Next appointment on', '2025.03.01', '下次预约在', '2025年3月1日'),
        ('Select', '10-200 items', '请选择', '10至200项'),
        ('Breakfast costs', '100-200 dollars', '早餐价格为', '100至200美元'),
        ('Wholesale prices are', '¥500', '批发价为', '￥500'),
        ('Each bag weighs', '1.500 kg', '每袋重', '1.5 公斤'),
        ('Please wait', '90 minutes', '请等待', '1小时30分钟'),
        ('The next session lasts', '1.5 hours', '下次会议持续', '1小时30分钟'),
        ('Reach', '100K users', '达到', '10万用户'),
        ('Our budget is', '$1.5M', '我们的预算是', '150万美元'),
        ('The project cost', '$2.500 million', '项目花费', '250万美元'),
        ('We spent', '2 days in 2026', '停留了', '2026年的两天'),
        ('Discount of', '45%', '优惠', '百分之四十五'),
        ('Report for', 'Q1 2025', '报告期为', '2025年第一季度'),
    ]
    config(env, displayMode='translationOnly', selectionMode='off', rules=[])
    e.mock_replies.clear()
    html = '<main style="font:16px/21px Arial">'
    expected = {}
    for i, (lead, source, prefix, result) in enumerate(cases):
        html += f'<p style="margin:2px" id="c{i}">{lead} <strong>{source}</strong>.</p>'
        e.mock_replies[f'{lead} <g1>{source}</g1>.'] = f'{prefix}<g1>{result}</g1>。'
        expected[f'#c{i}'] = prefix + result + '。'
    html += '<p id=apart><b>Part 2</b> <b>100</b> questions</p>'
    e.mock_replies['<g1>Part 2</g1> <g2>100</g2> questions'] = '<g1>第2部分</g1> <g2>100</g2>道题'
    expected['#apart'] = '第2部分 100道题'
    for i, atom in enumerate(('<x1/>', '<x1 />', '<x1></x1>')):
        verb = ('Use', 'Press', 'Click')[i]
        html += f'<p id=k{i}>{verb} <kbd>F1</kbd> 3 times in 2026.</p>'
        e.mock_replies[f'{verb} <x1/> 3 times in 2026.'] = f'2026年按{atom}三次。'
        expected[f'#k{i}'] = '2026年按F1三次。'
    p = local(env, 'numbers.example', html + '</main>')
    try:
        p.set_viewport_size({'width': 1290, 'height': 1240})
        p.evaluate("window.original=document.querySelector('main').cloneNode(true)")
        start = len(e.requests_log)
        env.set_active(p, True)
        completed(env, p, len(expected))
        e.check('only local tokens, never keys or code, reach the service',
                set(sent(start)) == set(e.mock_replies) and 'F1' not in str(sent(start)))
        for sel, value in expected.items():
            e.check('in place localized value ' + value, p.locator(sel).inner_text() == value)
        e.check('no false alarms for equivalent values', not env.state(p)['lastError'] and not reading(env, p))
        start = len(e.requests_log)
        env.patch(displayMode='bilingual')
        p.wait_for_timeout(740)
        for sel, value in expected.items():
            e.check('bilingual localized value ' + value, value in p.locator(sel).inner_text())
        env.set_active(p, False)
        assert wait_for(p, lambda:p.evaluate("original.isEqualNode(document.querySelector('main'))"))
        env.set_active(p, True)
        completed(env, p, len(expected))
        e.check('accepted replies including equivalent atom syntax remain reusable', not sent(start))
    finally:
        p.close()


def conflicts(env):
    pairs = [('Bridge length', '1.234 km', '1234公里', '1.234公里'),
             ('The rate is', '1.234%', '1234%', '1.234%'),
             ('Range', '100-200', '100200', '100至200'),
             ('Participants', '26 visitors', '访客', '26位访客'),
             ('Meeting at', '3 pm', '上午3点', '下午3点'),
             ('The fee is', '$35', '35', '35美元')]
    for mode in ('translationOnly', 'bilingual'):
        config(env, displayMode=mode, selectionMode='off', rules=[])
        e.mock_replies.clear()
        html = '<main><p>Good morning.</p>'
        e.mock_replies['Good morning.'] = '早上好。'
        keys = []
        for label, src, bad, _ in pairs:
            html += f'<p class=protected>{label} <b>{src}</b>.</p>'
            key = f'{label} <g1>{src}</g1>.'
            keys.append(key)
            e.mock_replies[key] = f'数值为<g1>{bad}</g1>。'
        p = local(env, 'numbers.example', html+'</main>')
        pop = None
        try:
            original = p.locator('.protected').all_inner_texts()
            env.set_active(p, True)
            completed(env, p, len(pairs)+1)
            s = env.state(p)
            e.check(mode+' invalid answers are not displayed in either location',
                    p.locator('.protected').all_inner_texts()==original and not reading(env,p))
            e.check(mode+' retain the successful item, classify conflicts as retryable',
                    s['done']==1 and s['failed']==len(pairs) and s['translated']==1 and '数字' in s['lastError'])
            pop=env.popup(p)
            assert wait_for(pop,lambda:pop.locator('#toggle').count()==1,3400)
            has_retry = wait_for(pop,lambda:pop.locator('#retry').count()==1,1400)
            e.check(mode+' popup keeps the existing retry choices and warning',
                    has_retry and pop.locator('#retry-model').count()==1 and pop.locator('.pop-error').count()==1)
            if has_retry:
                for key, (_, _, _, good) in zip(keys, pairs):
                    e.mock_replies[key] = f'数值为<g1>{good}</g1>。'
                n=len(e.requests_log)
                pop.locator('#retry').click(timeout=2700)
                e.check(mode+' same-service retry requests only rejected values once',
                        wait_for(p,lambda:env.state(p)['translated']==len(pairs)+1,5100)
                        and sorted(sent(n))==sorted(keys) and not env.state(p)['lastError'])
                pop.close()
                pop=None
                p.wait_for_timeout(380)
                n=len(e.requests_log)
                env.set_active(p,False)
                assert wait_for(p,lambda:p.locator('.protected').all_inner_texts()==original)
                env.set_active(p,True)
                completed(env,p,len(pairs)+1)
                e.check(mode+' rejected answers never reappear after a successful retry',
                        not sent(n) and env.state(p)['failed']==0 and
                        all(value in text for (_,_,_,value),text in zip(pairs,p.locator('.protected').all_inner_texts())))
        finally:
            if pop:pop.close()
            p.close()


class Alternate(TranslationStub):
    requests = []

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        text = json.loads(data['messages'][-1]['content'])
        model = data['model']
        self.requests.append((model, text, data['messages'][0]['content']))
        n = '1.234' if model=='other' else '1234'
        self.reply(json.dumps([f'桥长<g1>{n}公里</g1>。' if s.startswith('The bridge') else '公开说明。' for s in text]))


def one_off(env):
    setup(env, [])
    env.patch(smartContext={'enabled':False})
    Alternate.requests.clear()
    e.PAGES['/one-number']='<!doctype html><title>Test heading</title><main><p>Public information.</p><p id=unit>The bridge spans <b>1.234 km</b>.</p></main>'
    p=env.open('/one-number')
    try:
        env.set_active(p,True)
        completed(env,p,2)
        stamp=env.state(p).get('failureSet')
        n=len(Alternate.requests)
        if stamp:
            env.message(dict(type='retryFailed',tabId=env.tab(p)['id'],failureSet=stamp,engine='model:mock/other'))
        e.check('numeric retry through another model stays local to the rejected paragraph',
                bool(stamp) and wait_for(p,lambda:'1.234公里' in p.locator('#unit').inner_text(),3900)
                and len(Alternate.requests)==n+1 and Alternate.requests[-1][:2]==('other',['The bridge spans <g1>1.234 km</g1>.'])
                and all(v not in Alternate.requests[-1][-1] for v in ['Test heading','Public information'])
                and env.stored('pageEngine')=='provider:mock')
    finally:
        p.close()


if __name__ == '__main__':
    with local_browser(Path(sys.argv[1])) as browser:
        localized(browser)
        conflicts(browser)
    with local_browser(Path(sys.argv[1]), Alternate) as browser:
        one_off(browser)
    print(f'{sum(e.results)}/{len(e.results)} passed')
    sys.exit(0 if all(e.results) else 1)
