"""포인트 지갑. 지갑마다 잠금이 하나 있다."""
import threading

import history
from httpkit import HttpError


class WalletBusyError(Exception):
    pass


WALLETS = {n: {"id": n, "points": 10000} for n in range(1, 5)}
LOCKS = {n: threading.Lock() for n in WALLETS}


def hold(wallet_id):
    if not LOCKS[wallet_id].acquire(timeout=2.0):
        raise WalletBusyError(wallet_id)


def send(from_id, to_id, points):
    if from_id == to_id or from_id not in WALLETS or to_id not in WALLETS:
        raise HttpError(400, "check the wallets")
    first, second = sorted((from_id, to_id))
    hold(first)
    try:
        history.note(from_id, to_id, points)
        hold(second)
        try:
            WALLETS[from_id]["points"] -= points
            WALLETS[to_id]["points"] += points
        finally:
            LOCKS[second].release()
    finally:
        LOCKS[first].release()
    return {"from": from_id, "to": to_id, "points": points}
