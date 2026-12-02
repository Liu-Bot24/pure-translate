"""Compare the production selection walk to the original full-tree oracle at every pair of DOM boundaries."""
from subprocess import check_output
from playwright.sync_api import sync_playwright


def main():
    module = check_output(["node", "tests/properties/browser-modules.cjs", "worktree", "src/content/selection-range"], encoding="utf8")
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chromium")
        page = browser.new_page()
        page.evaluate(module)
        count = page.evaluate("""() => {
          const {textNodesIn} = loadModule('src/content/selection-range');
          let checked = 0;
          for (const shadow of [false,true]) {
            const host = document.body.appendChild(document.createElement('section'));
            const root = shadow ? host.attachShadow({mode:'open'}) : host;
            root.innerHTML = '<p>ab<b>c</b><br></p><!-- note --><div></div><p>  <em>🙂</em>def </p>';
            root.lastChild.appendChild(document.createTextNode(''));
            const all = [root], walker = document.createTreeWalker(root, NodeFilter.SHOW_ALL);
            while(walker.nextNode()) all.push(walker.currentNode);
            const bounds = all.flatMap(n => Array.from({length: (n instanceof CharacterData ? n.length : n.childNodes.length) + 1}, (_,i) => [n,i]));
            for (const [a,i] of bounds) for (const [b,j] of bounds) {
              const r = document.createRange(); r.setStart(a,i); r.setEnd(b,j);
              if (r.collapsed) continue;
              const top = r.commonAncestorContainer;
              const expected = top instanceof Text ? [top] : all.filter(n => n instanceof Text && top.contains(n) &&
                n.data.trim() && !(n === a && i === n.length) && !(n === b && j === 0) && r.intersectsNode(n));
              const got = textNodesIn(r);
              if (got.length !== expected.length || !got.every((n,k) => n === expected[k])) throw Error('selection boundary mismatch');
              checked++;
            }
          }
          return checked;
        }""")
        print(f"{count} noncollapsed ranges matched by node identity and order")
        browser.close()


if __name__ == "__main__":
    main()
