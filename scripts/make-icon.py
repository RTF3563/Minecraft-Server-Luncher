"""Furnace 앱 로고: 64x64 도트로 직접 그린 아이소메트릭 화로 블록 → 256x256 (build/icon.png)
python scripts/make-icon.py
"""
import random
from PIL import Image

N = 64
random.seed(3563)
img = Image.new("RGBA", (N, N), (0, 0, 0, 0))
px = img.load()

STONE = [(128, 128, 132), (118, 118, 122), (138, 137, 140), (110, 110, 114)]
SEAM = (78, 78, 84)


def stone(u, v, shade, seed):
    """돌벽돌: 4줄 단위 줄눈, 줄마다 엇갈림"""
    row = v // 7
    off = 0 if row % 2 == 0 else 7
    if v % 7 == 6 or (u + off) % 14 == 13:
        c = SEAM
    else:
        r = random.Random(seed * 10007 + (u + off) // 14 * 131 + row * 17 + (u * 7 + v * 13) % 5)
        c = STONE[r.randrange(len(STONE))]
    return tuple(max(0, min(255, int(ch * shade))) for ch in c) + (255,)


def fire(u, v):
    """입구 안 불꽃: 아래는 노랑, 위로 갈수록 주황 → 빨강"""
    h = v - 14
    flick = [3, 5, 2, 6, 4, 5, 3, 6, 2, 5, 4, 3]
    top = 9 - flick[(u - 8) % len(flick)]
    if h < top:
        return (34, 22, 20, 255)
    if h >= 7:
        return (255, 236, 120, 255)
    if h >= 5:
        return (255, 184, 56, 255)
    if h >= top + 1:
        return (240, 118, 32, 255)
    return (186, 58, 28, 255)


# 왼쪽 면 (앞): 화로 입구
for x in range(4, 32):
    y0 = 18 + (x - 4) // 2
    for y in range(y0, y0 + 28):
        u, v = x - 4, y - y0
        c = stone(u, v, 0.92, 1)
        if 8 <= u <= 19 and 13 <= v <= 22:  # 입구
            c = fire(u, v)
            if u in (8, 19) or v == 13:
                c = (40, 40, 44, 255)
        if 8 <= u <= 19 and v == 23:  # 입구 턱
            c = (164, 164, 168, 255)
        if 9 <= u <= 18 and 4 <= v <= 6:  # 위쪽 통풍구
            c = (44, 44, 48, 255) if v != 4 else (60, 60, 66, 255)
        px[x, y] = c

# 오른쪽 면: 어두운 돌벽돌
for x in range(32, 60):
    y0 = 32 - (x - 32) // 2 - 1
    for y in range(y0, y0 + 28):
        u, v = x - 32, y - y0
        px[x, y] = stone(u, v, 0.66, 2)

# 윗면: 밝은 돌 + 가운데 굴뚝 구멍
for y in range(3, 33):
    for x in range(4, 60):
        # 아이소메트릭 → 면 좌표
        a = (x - 32) / 2 + (y - 4)
        b = -(x - 32) / 2 + (y - 4)
        if 0 <= a < 28 and 0 <= b < 28 and not px[x, y][3]:
            u, v = int(a), int(b)
            c = stone(u, v, 1.12, 3)
            if 10 <= u <= 17 and 10 <= v <= 17:
                c = (52, 50, 54, 255) if (u in (10, 17) or v in (10, 17)) else (30, 24, 24, 255)
                if 12 <= u <= 15 and 12 <= v <= 15:
                    c = (120, 52, 30, 255)  # 굴뚝 속 불빛
            px[x, y] = c

# 테두리: 투명과 닿은 픽셀을 어둡게
OUT = (26, 26, 30, 255)
edge = []
for y in range(N):
    for x in range(N):
        if px[x, y][3] == 0:
            continue
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            nx, ny = x + dx, y + dy
            if not (0 <= nx < N and 0 <= ny < N) or px[nx, ny][3] == 0:
                edge.append((x, y))
                break
for x, y in edge:
    px[x, y] = OUT
# 모서리 하이라이트 (앞면·윗면 경계)
for x in range(5, 32):
    y = 18 + (x - 4) // 2
    if px[x, y] != OUT:
        px[x, y] = (176, 176, 180, 255)
# 세로 모서리 (앞·옆 경계)
for y in range(33, 59):
    px[32, y] = (58, 58, 64, 255)

img.resize((256, 256), Image.NEAREST).save("build/icon.png")
print("build/icon.png")
