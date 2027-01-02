import catalog

FREE_SHIPPING_FROM = 30000
SHIPPING_FEE = 3000
BULK_COUNT = 5
BULK_RATE = 0.1


def quote(lines):
    subtotal = sum(catalog.find_book(line["book_id"])["price"] * line["count"] for line in lines)
    count = sum(line["count"] for line in lines)
    discount = int(subtotal * BULK_RATE) if count >= BULK_COUNT else 0
    shipping = 0 if subtotal - discount >= FREE_SHIPPING_FROM else SHIPPING_FEE
    return {
        "subtotal": subtotal,
        "discount": discount,
        "shipping": shipping,
        "amount_due": subtotal - discount + shipping,
    }
