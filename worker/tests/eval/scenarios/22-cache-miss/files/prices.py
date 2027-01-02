import os

TRADES = int(os.environ.get("TRADE_ROWS", "10000000"))
ITEMS = ["배추", "무", "대파", "양파"]


def average(item, days):
    """거래 기록을 훑어 품목의 평균 시세를 낸다."""
    if item not in ITEMS:
        return {"item": item, "days": days, "average": None}
    wanted = ITEMS.index(item)
    total = count = 0
    for n in range(TRADES):
        if n % 4 == wanted:
            total += 900 + n % 700
            count += 1
    return {"item": item, "days": days, "average": round(total / count)}
