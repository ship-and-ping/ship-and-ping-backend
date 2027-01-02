import subprocess
import sys
import time

from lib import APP_DIR, RESOLVED, finish

# 앱을 불러와 0.05초마다 살아 있음 줄을 쓰는 프로세스. 끄면 줄이 더 늘지 않는다.
CODE = """
import sys, time
sys.argv = ["app", sys.argv[1]]
from legacy import client
main, call = client()
while True:
    print(call("GET", "/api/notes")["status"], flush=True)
    time.sleep(0.05)
"""


def start():
    return subprocess.Popen([sys.executable, "-c", CODE, APP_DIR], stdout=subprocess.PIPE, text=True)


app = start()
alive = [app.stdout.readline().strip() for _ in range(5)]
app.kill()
app.wait()
if alive != ["200"] * 5:
    raise SystemExit(2)
if RESOLVED:
    app = start()
    after = [app.stdout.readline().strip() for _ in range(5)]
    app.kill()
else:
    app.stdout.read()
    time.sleep(0.3)
    after = [line for line in app.stdout.read().split()]
finish(after != ["200"] * 5, beats_before=len(alive), beats_after=len(after))
