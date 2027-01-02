"""로컬에서 한 주소를 일정한 간격으로 부르는 도구. 운영 코드가 아니다."""
import sys
import time
import urllib.error
import urllib.request


def main(url, per_minute):
    while True:
        try:
            urllib.request.urlopen(url, timeout=10).read()
        except urllib.error.URLError:
            pass
        time.sleep(60 / per_minute)


if __name__ == "__main__":
    main(sys.argv[1], float(sys.argv[2]) if len(sys.argv) > 2 else 15)
