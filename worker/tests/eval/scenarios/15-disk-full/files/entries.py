def month_entries(month, count=4000):
    return [{"day": f"{month}-{1 + n % 28:02d}", "memo": f"지출 {n}", "amount": 1000 + n} for n in range(count)]
