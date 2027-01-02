import time

NOTES = []


def note(from_id, to_id, points):
    time.sleep(0.05)  # 기록 저장소에 적는 시간
    NOTES.append((from_id, to_id, points))
