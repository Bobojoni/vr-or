"""Automated full-procedure test of the trainer in headless Chrome/Edge (no extra Python packages).

Usage (from the trainer folder):   py test/headless_test.py [browser.exe]
Starts a local server on a free port, opens index.html?selftest=<case> for each case and reads the JSON
written by test/proc_test.js. Needs internet for three.js from the CDN unless vendor/ is present.
Exit code 0 = all cases passed. Report: test/output/report.json
"""
import json, os, re, shutil, socket, subprocess, sys, threading, http.server, functools

CASES = ['normal', 'exam', 'v07']
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CANDIDATES = [
    r'C:\Program Files\Google\Chrome\Application\chrome.exe',
    r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
]


def browser():
    if len(sys.argv) > 1: return sys.argv[1]
    for c in CANDIDATES:
        if os.path.exists(c): return c
    for n in ('chrome', 'chromium', 'google-chrome', 'msedge'):
        if shutil.which(n): return shutil.which(n)
    sys.exit('no Chrome/Edge found; pass the path as an argument')


def serve():
    s = socket.socket(); s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]; s.close()
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT)
    h.log_message = lambda *a: None
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', port), h)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, port


def run_case(exe, port, case):
    url = f'http://127.0.0.1:{port}/index.html?selftest={case}'
    cmd = [exe, '--headless=new', '--disable-gpu-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
           '--no-first-run', '--no-default-browser-check', '--window-size=1280,800',
           '--virtual-time-budget=900000', '--dump-dom', url]
    try:
        dom = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=600).stdout
    except subprocess.TimeoutExpired:
        return {'case': case, 'ok': False, 'error': 'browser timeout'}
    m = re.search(r'<pre id="selftest">(.*?)</pre>', dom, re.S)
    if not m: return {'case': case, 'ok': False, 'error': 'no selftest output (page did not finish)'}
    import html
    return json.loads(html.unescape(m.group(1)))


def main():
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    exe = browser(); srv, port = serve()
    results = [run_case(exe, port, c) for c in CASES]
    srv.shutdown()
    os.makedirs(os.path.join(ROOT, 'test', 'output'), exist_ok=True)
    json.dump(results, open(os.path.join(ROOT, 'test', 'output', 'report.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    for r in results:
        bad = [c for c in r.get('checks', []) if not c['ok']]
        print(('PASS' if r['ok'] else 'FAIL'), r['case'], f"{len(r.get('checks', [])) - len(bad)}/{len(r.get('checks', []))}", r.get('error', ''))
        for c in bad: print('   x', c['name'], c['info'][:200])
    sys.exit(0 if all(r['ok'] for r in results) else 1)


if __name__ == '__main__':
    main()
