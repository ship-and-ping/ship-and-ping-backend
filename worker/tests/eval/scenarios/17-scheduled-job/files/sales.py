from datetime import date

SALES = [
    {"seller": "가람", "sold_on": date(2026, 11, 3), "amount": 42000},
    {"seller": "가람", "sold_on": date(2026, 12, 2), "amount": 18000},
    {"seller": "누리", "sold_on": date(2026, 11, 29), "amount": 51000},
    {"seller": "누리", "sold_on": date(2026, 12, 31), "amount": 27000},
]


def between(start, end):
    return [item for item in SALES if start <= item["sold_on"] < end]
