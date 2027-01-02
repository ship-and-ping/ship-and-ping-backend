"""화면 글자를 다듬는 도우미."""


def shorten(text, limit=40):
    text = " ".join(str(text).split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def won(amount):
    return f"{int(amount):,}원"
