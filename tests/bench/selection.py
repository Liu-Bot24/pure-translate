"""Time the installed content script's synchronous focus/selection handler on a local long article.

Run after pnpm build: python tests/bench/selection.py .output/chrome-mv3 3000
The observer in the service worker checks that the real menu path ran on every sample.
"""
import argparse
import json
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "e2e"))
from run_e2e import PAGES, select
from local_browser import local_browser


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("extension", type=Path)
    parser.add_argument("size", type=int, nargs="?", default=3000)
    args = parser.parse_args()
    ext = args.extension.resolve()
    paragraphs = "".join(f"<p>Here is paragraph number {i} in the local article.</p>" for i in range(args.size))
    PAGES["/bench"] = '<!doctype html><html lang="en"><title>Article</title><p id="warm">A separate sentence for setup.</p><article>' + paragraphs + "</article></html>"
    with local_browser(ext) as env:
        worker, options, context = env.worker, env.options, env.context
        env.settings(selectionMode="off", smartContext={"enabled": False}, translateTitle=False)
        page = env.open("/bench")
        select(page, "#warm")
        env.command("translate-selection", page)
        page.wait_for_function("document.querySelector('#warm pt-translation')?.textContent.includes('译')")
        page.evaluate("""() => {
          const list = document.querySelector('article').children;
          const index = Math.floor(list.length / 2);
          const range = document.createRange();
          range.setStart(list[index].firstChild, 1);
          range.setEnd(list[index + 1].firstChild, 4);
          getSelection().removeAllRanges();
          getSelection().addRange(range);
        }""")
        worker.evaluate("""() => { self.reports = 0; chrome.runtime.onMessage.addListener(m => {
          if (m.type === 'selectionState') self.reports++;
        }); }""")
        assert page.evaluate("document.hasFocus()")
        deadline = time.monotonic() + 5
        while not worker.evaluate("self.reports"):
            page.evaluate("window.dispatchEvent(new FocusEvent('focus'))")
            page.wait_for_timeout(50)
            assert time.monotonic() < deadline, "selection listener did not register"
        before = worker.evaluate("self.reports")
        repeat = 32
        samples = page.evaluate("""repeat => Array.from({length: 11}, () => {
          const start = performance.now();
          for(let i = 0; i < repeat; i++) window.dispatchEvent(new FocusEvent('focus'));
          return (performance.now() - start) / repeat;
        })""", repeat)[2:]
        options.wait_for_timeout(300)
        assert worker.evaluate("self.reports") >= before + 11 * repeat
        print(json.dumps({"chromium": context.browser.version, "paragraphs": args.size, "ms": samples,
                          "median_ms": statistics.median(samples)}))


if __name__ == "__main__":
    main()
