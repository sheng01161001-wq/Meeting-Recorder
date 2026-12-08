# 產生 App 圖示（紅色錄音點＋會議記錄紙）
from PIL import Image, ImageDraw
def make(n, path, pad=0):
    s = 4 * n
    im = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * (0.22 if not pad else 0)), fill=(23, 37, 64))
    # 紙
    x0, y0, x1, y1 = s * .24, s * .18, s * .70, s * .82
    d.rounded_rectangle([x0, y0, x1, y1], radius=int(s * .04), fill=(250, 247, 240))
    for i in range(5):
        y = y0 + s * (.12 + i * .1)
        d.rounded_rectangle([x0 + s * .06, y, x1 - s * (.06 if i % 2 == 0 else .16), y + s * .035], radius=int(s * .015), fill=(150, 160, 180))
    # 錄音點
    cx, cy, r = s * .70, s * .70, s * .17
    d.ellipse([cx - r - s * .03, cy - r - s * .03, cx + r + s * .03, cy + r + s * .03], fill=(23, 37, 64))
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(230, 40, 50))
    d.ellipse([cx - r * .42, cy - r * .42, cx + r * .42, cy + r * .42], fill=(255, 255, 255))
    im.resize((n, n), Image.LANCZOS).save(path)
make(192, 'icon-192.png'); make(512, 'icon-512.png'); make(180, 'apple-touch-icon.png', pad=1)
