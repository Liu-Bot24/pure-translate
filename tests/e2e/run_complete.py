"""Run the offline browser suites against one unpacked build.

python -B tests/e2e/run_complete.py .output/chrome-mv3 --editors <fixture-directory>
See real_editors.py and rich_editors.py for optional test-only dependencies.
Without --editors the two real editor suites are reported as skipped.
"""
from pathlib import Path
import argparse
import os
import subprocess
import sys
import tempfile


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SUITES = ('run_e2e', 'reload', 'request_boundaries', 'request_scope', 'privacy_channels',
          'menu_labels', 'safe_coverage', 'edit_properties', 'frame_properties', 'selection_ranges',
          'format_replies', 'bilibili_scope', 'image_card', 'ui_history', 'retry_model', 'reader_safety', 'reader_layout', 'reader_state',
          'reader_numbers', 'reader_dynamic_layout')
EDITORS = ('real_editors', 'rich_editors')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('extension', type=Path)
    parser.add_argument('--editors', type=Path)
    parser.add_argument('--only', choices=SUITES+EDITORS, nargs='+')
    args = parser.parse_args()
    build = args.extension.resolve()
    if not (build/'manifest.json').is_file():
        parser.error('Expected the unpacked extension directory with manifest.json')
    if args.editors and not (args.editors/'node_modules').is_dir():
        parser.error('The editor fixture requires a separate node_modules directory')
    if not args.editors and any(s in EDITORS for s in args.only or []):
        parser.error('Provide --editors to run an editor suite')
    failed = []
    skipped = []
    (ROOT/'.output').mkdir(exist_ok=True)
    for suite in args.only or SUITES+EDITORS:
        if suite in EDITORS and not args.editors:
            skipped.append(suite)
            print(f'SKIP  {suite} requires --editors', flush=True)
            continue
        print(f'== Running {suite}', flush=True)
        cmd = [sys.executable, '-B', '-u', str(HERE/(suite+'.py'))]
        if suite == 'ui_history':
            cmd.append('--extension')
        cmd.append(str(build))
        if suite in EDITORS:
            cmd.append(str(args.editors.resolve()))
        with tempfile.TemporaryDirectory(dir=ROOT/'.output', ignore_cleanup_errors=True) as temp:
            env = dict(os.environ, TMPDIR=temp, TEMP=temp, TMP=temp)
            if subprocess.run(cmd, cwd=ROOT, env=env).returncode:
                failed.append(suite)
    print(f'Failed suites {failed}. Skipped suites {skipped}.')
    return int(bool(failed))


if __name__ == '__main__':
    sys.exit(main())
