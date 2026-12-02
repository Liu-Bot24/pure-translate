"""Replay edits while the installed extension is waiting for the local model."""
import sys
import threading

from local_browser import local_browser
from run_e2e import Model, PAGES


class HeldModel(Model):
    started = threading.Event()
    release = threading.Event()

    def do_POST(self):
        self.started.set()
        if not self.release.wait(10):
            raise RuntimeError("test did not release the model")
        super().do_POST()


def check_edits(env):
    PAGES["/edit"] = '<html lang="en"><title>Draft</title><textarea id="a"></textarea><textarea id="b">Another draft</textarea></html>'
    env.settings(smartContext={"enabled": False}, selectionMode="off")
    page = env.open("/edit")
    for i, change in enumerate(["none", "space", "line", "focus", "readonly", "disabled", "detach"]):
        source = f"  Translate sentence {i}.\n "
        page.evaluate("""s => {
          const old = document.querySelector('#a');
          const field = document.createElement('textarea');
          field.id = 'a'; field.value = s; old.replaceWith(field);
          window.field = field; field.focus();
        }""", source)
        HeldModel.started.clear()
        HeldModel.release.clear()
        page.keyboard.press("Alt+Backquote")
        assert HeldModel.started.wait(5), change
        page.evaluate("""change => {
          if(change === 'space') field.value += ' ';
          if(change === 'line') field.value += '\\n';
          if(change === 'readonly') field.readOnly = true;
          if(change === 'disabled') field.disabled = true;
          if(change === 'detach') { field.replaceWith(field.cloneNode()); document.querySelector('#b').focus(); }
          if(change === 'focus') document.querySelector('#b').focus();
        }""", change)
        HeldModel.release.set()
        page.locator(".toast").wait_for(state="detached")
        expected = source + {"space": " ", "line": "\n"}.get(change, "")
        if change == "none":
            expected = source.replace(source.strip(), "译:" + source.strip()[:12])
        assert page.evaluate("field.value") == expected, (change, repr(page.evaluate("field.value")), repr(expected))
        assert page.locator("#b").input_value() == "Another draft", change
    for i, change in enumerate(["none", "readonly-before", "readonly-after", "prefix"]):
        source = f"Selection {i} original draft"
        field = page.locator("#a")
        page.evaluate("""([s, readonly]) => { const f = document.querySelector('#a');
          f.disabled = false; f.readOnly = readonly; f.value=s; f.focus(); f.setSelectionRange(0,11);
        }""", [source, change == "readonly-before"])
        env.command("translate-selection", page)
        page.locator(".card .output").get_by_text("译:", exact=False).wait_for()
        replace = page.locator(".card .replace")
        if change == "readonly-before":
            assert replace.count() == 0
            page.locator(".card .close").click()
        else:
            if change == "prefix":
                field.evaluate("f => f.value = 'new ' + f.value")
            if change == "readonly-after":
                field.evaluate("f => f.readOnly = true")
            replace.click()
        expected = ("译:" + source[:11].strip() + source[11:] if change == "none"
                    else ("new " if change == "prefix" else "") + source)
        assert field.input_value() == expected, (change, field.input_value(), expected)
    print("11 browser edit cases passed")


if __name__ == "__main__":
    with local_browser(sys.argv[1] if len(sys.argv) > 1 else ".output/chrome-mv3", HeldModel) as env:
        check_edits(env)
