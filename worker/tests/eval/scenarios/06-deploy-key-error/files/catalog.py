from httpkit import HttpError

BOOKS = {
    1: {"id": 1, "title": "작은 배", "price": 12000},
    2: {"id": 2, "title": "비 오는 날", "price": 9500},
    3: {"id": 3, "title": "우리 동네 지도", "price": 18000},
}


def list_books():
    return list(BOOKS.values())


def find_book(book_id):
    if book_id not in BOOKS:
        raise HttpError(404, "book not found")
    return BOOKS[book_id]
