import sales

FEE_RATE = 0.08


def month_range(today):
    start = today.replace(day=1)
    if start.month == 12:
        end = start.replace(year=start.year + 1, month=1)
    else:
        end = start.replace(month=start.month + 1)
    return start, end


def run(today):
    start, end = month_range(today)
    totals = {}
    for item in sales.between(start, end):
        totals[item["seller"]] = totals.get(item["seller"], 0) + item["amount"]
    return {seller: int(amount * (1 - FEE_RATE)) for seller, amount in totals.items()}
