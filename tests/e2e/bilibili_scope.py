"""Exercise real Chrome header rules with the service URL replaced by loopback in a test-only copy."""
import json
import shutil
import sys
import threading
from pathlib import Path
from tempfile import TemporaryDirectory

import run_e2e as e
from local_browser import local_browser

ACTUAL = b'https://index-translate.bilibili.com/v1'
MODEL = 'Index-Translate-2B'
ENGINE = 'model:builtin-index-translate/' + MODEL
CUSTOM = 'model:control/deepseek-chat'
seen = []
release = threading.Event()
mode = 'hold'


class Echo(e.Model):
    def do_GET(self):
        if self.path == '/control':
            self.send_response(200)
            self.send_header('Set-Cookie', 'sample=fixture; Path=/; SameSite=Lax')
            self.send_header('Content-Type', 'text/html')
            self.end_headers()
            self.wfile.write(b'<!doctype html><title>Local comparison</title>')
        else:
            self.record('get')

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))))
        self.record(body['model'])

    def record(self, who):
        origin = self.headers.get('Origin', '')
        own = who == MODEL
        seen.append({
            'who': who, 'path': self.path,
            'client': self.headers.get('User-Agent') == 'Index-Translate-Client/1.0',
            'origin': 'extension' if origin.startswith('chrome-extension:') else 'web' if origin else '',
            'referer': bool(self.headers.get('Referer')),
            'cookie': 'sample=fixture' in self.headers.get('Cookie', ''),
        })
        if own and mode == 'hold':
            assert release.wait(18)
        if own and mode == 'redirect':
            self.send_response(307)
            self.send_header('Location', '/unexpected')
            self.end_headers()
            return
        if own and mode == 'deny':
            self.send_response(412)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(json.dumps({'choices': [{'message': {'content': '["测试通过"]'}}]}).encode())


def active(env):
    return env.worker.evaluate('chrome.declarativeNetRequest.getSessionRules()')


def probe(tab, url, who):
    tab.evaluate("""async ([url, who]) => {
        const r = await fetch(url, {method:'POST',credentials:'include',body:JSON.stringify({model:who})});
        if (!r.ok) throw Error('fixture request failed')
    }""", [url, who])
    row = next(r for r in reversed(seen) if r['who'] == who)
    return {k: v for k, v in row.items() if k not in ('who', 'path')}


def verify(env, host):
    global mode
    page = env.context.new_page()
    page.goto(host + '/control')
    normal = host + '/v1/chat/completions'
    web_before = probe(page, normal, 'ordinary')
    opt_before = probe(env.options, normal, 'options')
    e.check('对照网页确实带有来源、引用页和测试 Cookie', web_before == {
        'client':False, 'origin':'web', 'referer':True, 'cookie':True})
    e.check('安装后未翻译时没有网络规则', not active(env))
    provider = {'id':'control','kind':'openai','name':'Other','baseUrl':host + '/v1',
                'models':[{'id':'deepseek-chat','enabled':True}],'defaultModel':'deepseek-chat'}
    env.message({'type':'saveSettings','patch':{'providers':[provider]}})
    env.options.evaluate("""ref => {
        window.pending = Promise.all([1,2].map(() => chrome.runtime.sendMessage({type:'testEngine',ref})));
    }""", ENGINE)
    try:
        for _ in range(120):
            if len([r for r in seen if r['who']==MODEL]) == 2:
                break
            page.wait_for_timeout(30)
        requests = [r for r in seen if r['who']==MODEL]
        assert len(requests)==2, 'expected two translating requests'
        rules = active(env)
        e.check('并发翻译使用两个互不相同的单次地址', len(rules)==2 and
                len({r['path'] for r in requests})==2 and all(r['path'].startswith('/v1/chat/completions?pt=') for r in requests))
        e.check('规则只绑定扩展后台的精确地址与请求类型', all(
            r['condition']['initiatorDomains']==[env.ext_id] and r['condition']['tabIds']==[-1] and
            r['condition']['requestMethods']==['post'] and r['condition']['resourceTypes']==['xmlhttprequest'] and
            r['condition']['isUrlFilterCaseSensitive'] and
            r['condition']['urlFilter'] in {'|'+host+x['path']+'|' for x in requests} for r in rules))
        e.check('只有内置翻译使用指定客户端且不带来源或 Cookie', all(
            r['client'] and not r['origin'] and not r['referer'] and not r['cookie'] for r in requests))
        exact = host + requests[0]['path']
        e.check('普通网页即使使用完全相同的单次地址也不受影响', probe(page,exact,'same-web')==web_before)
        e.check('扩展设置页与后台区分', probe(env.options,exact,'same-options')==opt_before)
        e.check('同域其他页面请求保持不变', probe(page,host+'/account','non-translation')==web_before)
        other = env.message({'type':'testEngine','ref':CUSTOM})
        control = next(r for r in seen if r['who']=='deepseek-chat')
        e.check('同一翻译路径的自定义模型保留浏览器标识与来源', other['ok'] and
                control['path']=='/v1/chat/completions' and not control['client'] and control['origin']=='extension')
        probe_worker = """async url => {
            await fetch(url+'&extra=yes', {method:'POST',body:JSON.stringify({model:'sibling'})});
            await fetch(url.replace('/chat/', '/CHAT/'), {method:'POST',body:JSON.stringify({model:'case'})});
        }"""
        env.worker.evaluate(probe_worker,exact)
        env.worker.evaluate("async url=>{await fetch(url)}",exact)
        controls=[r for r in seen if r['who'] in ('sibling','case','get')]
        e.check('后台其他参数、大小写和 GET 不匹配',
                {r['who'] for r in controls}=={'sibling','case','get'} and all(not r['client'] for r in controls))
    finally:
        release.set()
    results=env.options.evaluate('pending')
    e.check('并发结果独立返回并释放规则', all(r['ok'] for r in results) and not active(env))
    env.worker.evaluate("async url=>{await fetch(url,{method:'POST',body:JSON.stringify({model:'retired'})})}",exact)
    e.check('结束后后台重复请求旧地址也不再命中', not seen[-1]['client'])
    mode='deny'
    denied=env.message({'type':'testEngine','ref':ENGINE})
    e.check('服务拒绝时清理规则并如实报错', not denied['ok'] and '412' in denied['error'] and not active(env))
    mode='redirect'
    redirected=env.message({'type':'testEngine','ref':ENGINE})
    e.check('拒绝重定向，译文请求不会跟到其他地址', not redirected['ok'] and
            not any(r['path']=='/unexpected' for r in seen) and not active(env))
    page.close()


if __name__=='__main__':
    port=e.serve(Echo)
    host='http://127.0.0.1:'+str(port)
    with TemporaryDirectory(dir=Path.cwd()/'.output',ignore_cleanup_errors=True) as folder:
        copy=Path(folder)/'test-extension'
        shutil.copytree(e.EXT,copy)
        worker=copy/json.loads((copy/'manifest.json').read_bytes())['background']['service_worker']
        original=worker.read_bytes()
        assert ACTUAL in original
        worker.write_bytes(original.replace(ACTUAL,(host+'/v1').encode()))
        with local_browser(copy) as env:
            verify(env,host)
    print(f'{sum(e.results)}/{len(e.results)} 通过')
    sys.exit(0 if all(e.results) else 1)
