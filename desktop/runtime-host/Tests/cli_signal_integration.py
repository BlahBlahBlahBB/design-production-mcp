#!/usr/bin/env python3
"""Exercise the actual CLI with an inert Python child; no network service is started."""
import os
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

if os.environ.get('DPM_GIT03_PROTOCOL_CHILD') == '1':
    import http.server
    import json
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            request = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            method = request['method']
            result = ({'protocolVersion': '2025-06-18'} if method == 'initialize' else
                      {'tools': [{} for _ in range(94)]} if method == 'tools/list' else
                      {'content': [{'type': 'text', 'text': '29.8.3'}]})
            data = json.dumps({'jsonrpc': '2.0', 'id': request['id'], 'result': result}).encode()
            self.send_response(200)
            self.send_header('mcp-session-id', 'inert-test-session')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers(); self.wfile.write(data)
        def log_message(self, *args): pass
    http.server.HTTPServer(('127.0.0.1', int(os.environ['DPM_MCP_HTTP_PORT'])), Handler).serve_forever()

if os.environ.get('DPM_GIT03_INERT_CHILD') == '1':
    evidence = Path(os.environ['DPM_GIT03_EVIDENCE'])
    def terminate(signum, frame):
        with (evidence / 'signals').open('a') as f:
            f.write(f'{signum}\n')
        time.sleep(0.4)
        sys.exit(0)
    signal.signal(signal.SIGTERM, terminate)
    (evidence / 'pid').write_text(str(os.getpid()))
    while True:
        time.sleep(0.1)

binary = str(Path(sys.argv[1]).resolve())
for name, signals in [('SIGINT', [signal.SIGINT]), ('SIGTERM', [signal.SIGTERM]),
                      ('REPEATED', [signal.SIGINT, signal.SIGTERM, signal.SIGINT])]:
    with tempfile.TemporaryDirectory(prefix='dpm-git03-') as tmp:
        env = os.environ.copy()
        env.update(DPM_GIT03_INERT_CHILD='1', DPM_GIT03_EVIDENCE=tmp)
        proc = subprocess.Popen([binary, '--node', sys.executable, '--entrypoint', str(Path(__file__).resolve()),
                                 '--port', '32123', '--timeout-seconds', '15'],
                                env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        pidfile = Path(tmp) / 'pid'
        child_pid = None
        try:
            deadline = time.monotonic() + 5
            while not pidfile.exists() and proc.poll() is None and time.monotonic() < deadline:
                time.sleep(0.02)
            assert pidfile.exists(), 'child did not start'
            child_pid = int(pidfile.read_text())
            for sig in signals:
                os.kill(proc.pid, sig)
                print(f'{name}: kill({proc.pid}, {sig.name}) returned 0', flush=True)
                time.sleep(0.05)
            out, err = proc.communicate(timeout=8)
            calls = (Path(tmp) / 'signals').read_text().splitlines()
            assert proc.returncode == 0, (proc.returncode, out, err)
            assert out.count('RUNTIME_STOPPED') == 1, (out, err)
            assert calls == [str(signal.SIGTERM.value)], calls
            try:
                os.kill(child_pid, 0)
            except ProcessLookupError:
                pass
            else:
                raise AssertionError(f'child {child_pid} still exists')
            print(f'{name}: host={proc.pid} child={child_pid} child_SIGTERM_count={len(calls)} child_absent=ESRCH exit={proc.returncode} output={out.strip()!r}', flush=True)
            child_pid = None  # Already confirmed absent; do not signal a potentially reused PID.
        finally:
            if proc.poll() is None:
                proc.kill(); proc.wait(timeout=3)
            if child_pid is not None:
                try: os.kill(child_pid, signal.SIGKILL)
                except ProcessLookupError: pass
normal = subprocess.run([binary, '--invalid'], capture_output=True, text=True, timeout=5)
assert normal.returncode == 0 and 'RUNTIME_FAILED' in normal.stdout and 'RUNTIME_STOPPED' in normal.stdout, normal
print(f'NORMAL_FAILURE: exit={normal.returncode} output={normal.stdout.strip()!r}', flush=True)

if '--success' in sys.argv:
    import socket
    with socket.socket() as port_probe:
        port_probe.bind(('127.0.0.1', 0))
        port = port_probe.getsockname()[1]
    env = os.environ.copy(); env['DPM_GIT03_PROTOCOL_CHILD'] = '1'
    success = subprocess.run([binary, '--node', sys.executable, '--entrypoint', str(Path(__file__).resolve()),
                              '--port', str(port), '--timeout-seconds', '5'], env=env, capture_output=True, text=True, timeout=10)
    assert success.returncode == 0 and 'RUNTIME_READY' in success.stdout and 'TOOLS=94' in success.stdout and 'ILLUSTRATOR_VERSION=29.8.3' in success.stdout and success.stdout.count('RUNTIME_STOPPED') == 1, success
    print(f'NORMAL_SUCCESS: exit={success.returncode} output={success.stdout.strip()!r}', flush=True)
