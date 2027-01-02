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
    hold(from_id)
    try:
        history.note(from_id, to_id, points)
        hold(to_id)
        try:
            WALLETS[from_id]["points"] -= points
            WALLETS[to_id]["points"] += points
        finally:
            LOCKS[to_id].release()
    finally:
        LOCKS[from_id].release()
    return {"from": from_id, "to": to_id, "points": points}
