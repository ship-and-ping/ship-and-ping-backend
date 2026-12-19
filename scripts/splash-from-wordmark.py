"""워드마크(퍼플 네모 바탕) PNG에서 바탕을 빼고 투명 바탕 스플래시 PNG로 다시 쓴다(T147).

사용: 레포 루트에서 python3 scripts/splash-from-wordmark.py
입력 docs/design/brand/ship-and-ping-wordmark.png (512x512, 불투명 RGB)
출력 android/app/src/main/res/drawable-xxhdpi/splash.png (같은 크기, RGBA)

방법: 가장 많은 색을 바탕(B), 바탕에서 먼 색 중 가장 많은 두 색을 글자색(라벤더 L, 민트 M)으로 잡는다.
픽셀 p마다 p = a*F + (1-a)*B (F는 L 또는 M)로 보고 (p-B)를 (F-B)에 사영해 a를 구한다.
두 F 가운데 남는 차이가 작은 쪽을 고르고, 출력은 색 F와 알파 a다. 가장자리 계단 무늬(안티에일리어싱)는
원본 그대로 알파로 남고, 퍼플이 섞인 테두리가 생기지 않는다. 원본의 압축 노이즈가 바탕의 옅은 얼룩으로
남지 않게 비율 CUT_LO 아래는 0, CUT_HI 위는 1로 자르고 사이를 다시 편다. 표준 라이브러리(zlib)만 쓴다.
"""

import struct
import zlib
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "docs/design/brand/ship-and-ping-wordmark.png"
DST = ROOT / "android/app/src/main/res/drawable-xxhdpi/splash.png"
SIG = b"\x89PNG\r\n\x1a\n"
# 섞인 비율이 이보다 작으면 바탕(투명), 크면 글자(불투명)로 본다. 사이 값은 0~1로 다시 편다.
CUT_LO = 0.08
CUT_HI = 0.92


def decode(buf):
    if buf[:8] != SIG:
        raise ValueError("PNG가 아니다")
    pos, idat = 8, []
    while pos < len(buf):
        (length,) = struct.unpack(">I", buf[pos : pos + 4])
        name = buf[pos + 4 : pos + 8]
        data = buf[pos + 8 : pos + 8 + length]
        if name == b"IHDR":
            width, height, depth, ctype, _, _, interlace = struct.unpack(">IIBBBBB", data)
        elif name == b"IDAT":
            idat.append(data)
        elif name == b"IEND":
            break
        pos += 12 + length
    if depth != 8 or ctype not in (2, 6) or interlace != 0:
        raise ValueError(f"지원하지 않는 PNG: depth={depth} type={ctype} interlace={interlace}")
    bpp = 4 if ctype == 6 else 3
    raw = zlib.decompress(b"".join(idat))
    stride = width * bpp
    px = bytearray(height * stride)
    for y in range(height):
        f = raw[y * (stride + 1)]
        line = raw[y * (stride + 1) + 1 : (y + 1) * (stride + 1)]
        row = y * stride
        for x in range(stride):
            a = px[row + x - bpp] if x >= bpp else 0
            b = px[row - stride + x] if y > 0 else 0
            c = px[row - stride + x - bpp] if x >= bpp and y > 0 else 0
            v = line[x]
            if f == 1:
                v += a
            elif f == 2:
                v += b
            elif f == 3:
                v += (a + b) >> 1
            elif f == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                v += a if pa <= pb and pa <= pc else b if pb <= pc else c
            px[row + x] = v & 0xFF
    pixels = [tuple(px[i : i + 3]) for i in range(0, len(px), bpp)]
    return width, height, pixels


def chunk(name, data):
    return struct.pack(">I", len(data)) + name + data + struct.pack(">I", zlib.crc32(name + data))


def encode_rgba(width, height, rgba):
    stride = width * 4
    raw = b"".join(b"\x00" + bytes(rgba[y * stride : (y + 1) * stride]) for y in range(height))
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return SIG + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


def dist2(p, q):
    return sum((p[k] - q[k]) ** 2 for k in range(3))


def fit(p, bg, fg):
    d = [fg[k] - bg[k] for k in range(3)]
    v = [p[k] - bg[k] for k in range(3)]
    a = sum(v[k] * d[k] for k in range(3)) / sum(x * x for x in d)
    a = min(1.0, max(0.0, a))
    r = sum((v[k] - a * d[k]) ** 2 for k in range(3))
    return a, r


def main():
    width, height, pixels = decode(SRC.read_bytes())
    ranked = [c for c, _ in Counter(pixels).most_common()]
    far = 120**2
    bg = ranked[0]
    lav = next(c for c in ranked if dist2(c, bg) > far)
    mint = next(c for c in ranked if dist2(c, bg) > far and dist2(c, lav) > far)
    hexc = lambda c: "#" + "".join(f"{v:02x}" for v in c)
    print(f"바탕 {hexc(bg)}, 글자 {hexc(lav)}, 점 {hexc(mint)}")

    out = bytearray(width * height * 4)
    opaque = clear = 0
    raw_hist = [0] * 8
    for i, p in enumerate(pixels):
        a1, r1 = fit(p, bg, lav)
        a2, r2 = fit(p, bg, mint)
        fg, a = (lav, a1) if r1 <= r2 else (mint, a2)
        raw_hist[min(7, int(a * 8))] += 1
        # 원본 바탕·글자 안쪽에 흩어진 압축 노이즈가 작은 알파(바탕의 옅은 얼룩)나
        # 255에 못 미치는 알파(글자 안쪽 비침)로 남지 않게 양 끝을 잘라 다시 편다.
        a = min(1.0, max(0.0, (a - CUT_LO) / (CUT_HI - CUT_LO)))
        alpha = round(a * 255)
        out[i * 4 : i * 4 + 4] = bytes((*fg, alpha))
        opaque += alpha == 255
        clear += alpha == 0
    DST.write_bytes(encode_rgba(width, height, out))
    n = width * height
    print("자르기 전 알파 분포(1/8 구간):", " ".join(str(c) for c in raw_hist))
    print(f"{DST.relative_to(ROOT)}: {width}x{height} RGBA, 불투명 {opaque}, 투명 {clear}, 반투명 {n - opaque - clear}")


if __name__ == "__main__":
    main()
