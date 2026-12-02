"""Isolated extension profile, loopback site and translating stub for browser properties and timings."""
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright
from run_e2e import Env, Model, Site, serve


@contextmanager
def local_browser(extension, model_handler=Model):
    ext = Path(extension).resolve()
    site, model = serve(Site), serve(model_handler)
    with TemporaryDirectory(dir=Path.cwd() / ".output", ignore_cleanup_errors=True) as profile, sync_playwright() as p:
        context = p.chromium.launch_persistent_context(profile, channel="chromium", headless=True, args=[
            f"--load-extension={ext}", f"--disable-extensions-except={ext}", "--no-proxy-server",
            "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost", "--disable-background-networking",
        ])
        try:
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
            options = context.new_page()
            options.goto(f"chrome-extension://{worker.url.split('/')[2]}/options.html")
            yield Env(context, worker, options, f"http://127.0.0.1:{site}", model)
        finally:
            context.close()
