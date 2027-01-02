"""이름표 인쇄기에 보낼 글자. 인쇄기는 CP949 바이트를 16진수로 받는다."""
WIDTH = 24


def label(member):
    line = f"{member['name']} 님 / {member['seat']}번 자리"
    return line.encode("cp949", errors="replace").ljust(WIDTH).hex()
