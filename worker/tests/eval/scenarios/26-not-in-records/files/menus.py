import json
import os
from pathlib import Path

from httpkit import HttpError

MENU_DIR = Path(os.environ.get("MENU_DIR", "menus"))


def today(school):
    if not school.isalnum():
        raise HttpError(400, "bad school")
    try:
        text = (MENU_DIR / f"{school}.json").read_text(encoding="utf-8")
        return json.loads(text)["today"]
    except Exception:
        raise HttpError(500, "menu is not ready")
