import json
import os
import urllib.request

MESSAGE_API_URL = os.environ.get("MESSAGE_API_URL", "http://127.0.0.1:4200")


def ticket_bought(show_id, ticket_id):
    data = json.dumps({"kind": "ticket", "show_id": show_id, "ticket_id": ticket_id}).encode()
    try:
        urllib.request.urlopen(MESSAGE_API_URL + "/messages", data=data, timeout=5).read()
    except OSError:
        pass  # 알림이 안 가도 예매는 된다
