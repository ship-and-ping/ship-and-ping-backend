from httpkit import HttpError
import pricing

_orders = {}


def create(lines):
    price = pricing.quote(lines)
    order = {
        "id": len(_orders) + 1,
        "lines": lines,
        "discount": price["discount"],
        "shipping": price["shipping"],
        "total": price["amount_due"],
        "status": "paid",
    }
    _orders[order["id"]] = order
    return order


def find(order_id):
    if order_id not in _orders:
        raise HttpError(404, "order not found")
    return _orders[order_id]
