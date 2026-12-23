"""Exercise image-only controls, target selection, model selection, retries and the empty result in Chromium."""
import json
import sys
from local_browser import local_browser
from run_e2e import Model


class ImageModel(Model):
    replies = []
    calls = []

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        parts = request["messages"][1]["content"]
        assert any(x.get("type") == "image_url" for x in parts)
        self.calls.append((request["model"], request["stream"]))
        reply = self.replies.pop(0)
        self.send_response(400 if reply is None else 200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps({"choices": [{"message": {"content": reply}}]}).encode())


def choose(control, value):
    # select_option dispatches an untrusted DOM event. It must not start a request.
    previous = list(ImageModel.calls)
    control.select_option(value)
    control.page.wait_for_timeout(160)
    assert ImageModel.calls == previous
    # Use a real keyboard change from the adjacent option, without opening a native menu.
    key = control.evaluate("""(s,value) => {
      const target = [...s.options].findIndex(o => o.value === value);
      if (target < 0 || s.options.length < 2) throw new Error('Missing option');
      s.selectedIndex = target ? target - 1 : target + 1;
      return target ? 'ArrowDown' : 'ArrowUp';
    }""", value)
    control.press(key)
    assert control.input_value() == value


def check(env):
    providers = env.settings_dict()["providers"]
    providers[0]["models"].append({**providers[0]["models"][0], "id": "m2"})
    env.settings(providers=providers, imageEngine="model:mock/m1", targetLang="en")
    page = env.open("/read")
    src = page.evaluate("document.createElement('canvas').toDataURL()")
    # HTTP 400 retries once without streaming. Both attempts must fail before
    # the card offers a manual retry.
    ImageModel.calls.clear()
    ImageModel.replies[:] = ["hello", "", None, None, "مرحبا"]
    env.worker.evaluate("""([src,tab]) => chrome.contextMenus.onClicked.dispatch(
        {menuItemId:'pure-translate-image',srcUrl:src,frameId:0},tab)""", [src, env.tab(page)])
    output = page.locator(".card .output")
    output.get_by_text("hello", exact=True).wait_for()
    assert page.locator(".card .thumb").get_attribute("src") == src
    assert page.locator(".card .speak-source,.card .replace").count() == 0
    assert page.locator(".card .copy,.card .speak-output").count() == 2
    engine = page.locator(".card .engine")
    choose(engine, "model:mock/m2")
    output.locator(".none").wait_for()
    # A page rewriting the picker must not switch the user's service for a
    # new language or a retry.
    engine.evaluate("s => s.value='model:mock/m1'")
    choose(page.locator(".card .head select"), "ar")
    output.locator(".error").click()
    output.get_by_text("مرحبا", exact=True).wait_for()
    assert output.get_attribute("dir") == "rtl"
    assert ImageModel.calls == [("m1", True), ("m2", True), ("m2", True), ("m2", False), ("m2", True)]
    page.locator(".card .close").click()
    assert page.locator(".card").count() == 0
    print("image card controls, model/target changes, empty reply, retry and close passed")


if __name__ == "__main__":
    with local_browser(sys.argv[1] if len(sys.argv) > 1 else ".output/chrome-mv3", ImageModel) as env:
        check(env)
