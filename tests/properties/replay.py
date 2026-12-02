"""Replay Vitest properties against the parent and fix, without checking out another worktree.

python tests/properties/replay.py [commit ...]
"""
import io
import json
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TESTS = [Path("tests/properties/history.test.js"), Path("tests/properties/storage-history.test.js")]


def run_at(ref, test_name, test):
    scratch = ROOT / ".output" / "node_modules"
    scratch.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=scratch) as temp:
        dest = Path(temp)
        data = subprocess.check_output(["git", "archive", "--format=zip", ref, "src"], cwd=ROOT)
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            archive.extractall(dest)
        (dest / test.parent).mkdir(parents=True)
        shutil.copyfile(ROOT / test, dest / test)
        report = dest / "results.json"
        args = ["node", str(ROOT / "node_modules/vitest/vitest.mjs"), "run", "--root", str(dest),
                str(test), "-t", "^" + test_name + " ", "--reporter=json", "--outputFile", str(report)]
        result = subprocess.run(args, cwd=ROOT, capture_output=True, encoding="utf8", errors="replace", timeout=40)
        if not report.is_file():
            return "ERROR", result.stderr[-300:]
        tests = [case for suite in json.loads(report.read_text("utf8"))["testResults"] for case in suite["assertionResults"]
                 if test_name in case["title"] and case["status"] in ("passed", "failed")]
        if len(tests) != 1:
            return "ERROR", (result.stderr or result.stdout)[-350:]
        case = tests[0]
        if case["status"] == "passed":
            return "PASS", ""
        detail = " ".join(case.get("failureMessages", [])).splitlines()[0]
        assertion = "AssertionError" in detail or "instead of rejecting" in detail
        return ("FAIL" if assertion else "ERROR"), detail


if __name__ == "__main__":
    suites = {sha: test for test in TESTS for sha in
              re.findall(r"(?:it\(|\[)'([0-9a-f]{7})(?: |')", (ROOT / test).read_text("utf8"))}
    tests = sys.argv[1:] or suites
    failed = False
    for commit in tests:
        old, reason = run_at(commit + "^", commit, suites[commit])
        new, detail = run_at(commit, commit, suites[commit])
        print(commit, old, new, reason[:160], detail[:160], flush=True)
        failed |= (old, new) != ("FAIL", "PASS")
    sys.exit(int(failed))
