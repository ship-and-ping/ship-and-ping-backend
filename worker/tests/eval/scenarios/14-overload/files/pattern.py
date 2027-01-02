def render(seed, size=420):
    """size x size 밝기 값을 계산해 줄마다 합을 돌려준다."""
    rows = []
    value = seed & 0xFFFF
    for y in range(size):
        total = 0
        for x in range(size):
            value = (value * 75 + 74 + x ^ y) % 65537
            total += value & 255
        rows.append(total)
    return rows
