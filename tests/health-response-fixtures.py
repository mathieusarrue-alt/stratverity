"""Capture the existing static Health contract; never execute submitted text."""
import argparse
import hashlib
import json
from pathlib import Path
import sys


def capture(backend, output):
    if not backend.is_absolute() or not output.is_absolute() or output.exists():
        raise ValueError('Explicit backend and new output required')
    relative = ['audit_app/health_check/__init__.py', 'audit_app/health_check/attempts.py',
                'audit_app/malware_scanner/__init__.py', 'audit_app/pine_static/__init__.py',
                'audit_app/pine_static/scanner.py', 'audit_app/mql_static/__init__.py',
                'audit_app/scope_detection/__init__.py']
    def pins():
        return {name: hashlib.sha256((backend/name).read_bytes()).hexdigest() for name in relative}
    before = pins()
    sys.path.insert(0, str(backend))
    from audit_app.health_check import run_health_check, _verdict
    # These are inert synthetic source strings, not imports or strategy runs.
    codes = {
        'python': 'def run(bars):\n    return []\n',
        'pinescript': '//@version=6\nstrategy("Health contract fixture")\nplot(close)\n',
        'mql4': 'void OnTick(){ /* Health contract fixture */ }\n',
        'mql5': 'void OnTick(){ /* Health contract fixture */ }\n',
    }
    cases = [{'language': language,
              'source_sha256': hashlib.sha256(code.encode()).hexdigest(),
              'result': run_health_check(code=code, language=language).to_dict()}
             for language, code in codes.items()]
    if pins() != before:
        raise RuntimeError('Backend changed during fixture capture')
    result = dict(schema='health-response-contract@1', fixture_only=True,
                  submitted_code_executed=False, backend_pins=before, cases=cases,
                  verdicts=[{'score': score, 'verdict': _verdict(score)} for score in range(101)])
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open('x', encoding='utf8') as stream:
        json.dump(result, stream, indent=2, ensure_ascii=False, allow_nan=False)
        stream.write('\n')
    print(json.dumps({'cases': len(cases), 'verdicts': 101, 'pins_stable': True}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--backend', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    arguments = parser.parse_args()
    capture(arguments.backend, arguments.output)
