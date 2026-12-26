"""Original XP-Luna-inspired glossy icon for 万能格式转换至尊王. Not a Microsoft asset."""
from PIL import Image, ImageDraw, ImageFilter

S = 512
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))

# Outer glossy Luna-blue tile
grad = Image.new("RGBA", (S, S))
p = grad.load()
for y in range(S):
    for x in range(S):
        t = y / (S - 1)
        # top-to-bottom sky blue -> bright blue -> deep royal blue
        if t < 0.42:
            u = t / 0.42
            c = (int(92 + 35 * u), int(185 + 22 * u), 255, 255)
        elif t < 0.64:
            u = (t - 0.42) / 0.22
            c = (int(127 - 98 * u), int(207 - 85 * u), int(255 - 52 * u), 255)
        else:
            u = (t - 0.64) / 0.36
            c = (int(29 - 12 * u), int(122 - 42 * u), int(203 - 45 * u), 255)
        # subtle vertical "glass" highlight near left/top edge
        if x < 34:
            c = tuple(min(255, int(v + (255 - v) * 0.30 * (1 - x / 34))) for v in c[:3]) + (255,)
        p[x, y] = c
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([22, 22, S - 22, S - 22], radius=86, fill=255)
img.paste(grad, (0, 0), mask)

# Dark border + thick inside highlight like an XP window frame
d = ImageDraw.Draw(img)
d.rounded_rectangle([22, 22, S - 22, S - 22], radius=86, outline=(4, 45, 137, 255), width=10)
d.rounded_rectangle([34, 34, S - 34, S - 34], radius=76, outline=(188, 229, 255, 175), width=5)
# Gloss overlay clipped to tile
gloss = Image.new("RGBA", (S, S), (0, 0, 0, 0))
gd = ImageDraw.Draw(gloss)
gd.ellipse([-120, -255, 560, 205], fill=(255, 255, 255, 92))
gloss = gloss.filter(ImageFilter.GaussianBlur(3))
gloss.putalpha(Image.composite(gloss.getchannel("A"), Image.new("L", (S, S)), mask))
img.alpha_composite(gloss)

# Cream client window (beveled)
d = ImageDraw.Draw(img)
d.rounded_rectangle([93, 104, 419, 408], radius=28, fill=(236, 233, 216, 255), outline=(0, 46, 132, 255), width=7)
d.rounded_rectangle([103, 114, 409, 398], radius=21, outline=(255, 255, 255, 225), width=4)
# Luna title strip
strip = Image.new("RGBA", (S, S), (0, 0, 0, 0))
sd = ImageDraw.Draw(strip)
sd.rounded_rectangle([106, 117, 406, 184], radius=16, fill=(18, 101, 229, 255))
sd.rounded_rectangle([106, 117, 406, 151], radius=16, fill=(76, 173, 255, 255))
sd.rectangle([106, 148, 406, 184], fill=(13, 91, 214, 255))
strip.putalpha(Image.composite(strip.getchannel("A"), Image.new("L", (S, S)), mask))
img.alpha_composite(strip)
d = ImageDraw.Draw(img)
d.line([(121, 160), (392, 160)], fill=(173, 223, 255, 170), width=3)
# tiny window controls on the strip
for i, col in enumerate([(255, 255, 255), (255, 255, 255), (239, 106, 72)]):
    d.rounded_rectangle([318 + i * 27, 132, 337 + i * 27, 149], radius=4, fill=col + (255,), outline=(0, 58, 166, 255), width=2)

# Green glossy start-style play orb with white triangle
cx, cy, r = 256, 286, 107
orb = Image.new("RGBA", (S, S), (0, 0, 0, 0))
od = ImageDraw.Draw(orb)
od.ellipse([cx - r - 9, cy - r - 9, cx + r + 9, cy + r + 9], fill=(0, 59, 41, 200))
for yy in range(cy - r, cy + r):
    t = (yy - (cy - r)) / (2 * r)
    if t < 0.48:
        u = t / 0.48
        c = (int(142 + 18 * u), int(228 - 15 * u), int(86 + 9 * u), 255)
    else:
        u = (t - 0.48) / 0.52
        c = (int(160 - 93 * u), int(213 - 108 * u), int(95 - 41 * u), 255)
    half = int((r * r - (yy - cy) ** 2) ** 0.5) if abs(yy - cy) < r else 0
    if half > 0:
        od.line([(cx - half, yy), (cx + half, yy)], fill=c, width=1)
od.rounded_rectangle([cx - 82, cy - 84, cx + 80, cy + 86], radius=80, outline=(26, 122, 45, 255), width=5)
orb = orb.filter(ImageFilter.GaussianBlur(0.35))
img.alpha_composite(orb)
# glossy highlight arc on top of orb
hl = Image.new("RGBA", (S, S), (0, 0, 0, 0))
ImageDraw.Draw(hl).ellipse([cx - 68, cy - 84, cx + 70, cy - 17], fill=(255, 255, 255, 82))
hl = hl.filter(ImageFilter.GaussianBlur(6))
hl.putalpha(Image.composite(hl.getchannel("A"), Image.new("L", (S, S)), Image.new("L", (S, S), 0)))
img.alpha_composite(hl)
d = ImageDraw.Draw(img)
# white play triangle with subtle drop shadow
tri = [(224, 232), (224, 340), (314, 286)]
shadow = [(219, 235), (219, 350), (320, 286)]
d.polygon(shadow, fill=(0, 57, 24, 100))
d.polygon(tri, fill=(255, 255, 255, 255))
d.line([tri[0], tri[2], tri[1], tri[0]], fill=(0, 83, 36, 150), width=4)

# small golden sparkle for "magic converter"
def spark(cx, cy, r, alpha=235):
    pts = []
    import math
    for i in range(8):
        a = -math.pi / 2 + i * math.pi / 4
        rr = r if i % 2 == 0 else r * 0.26
        pts.append((cx + math.cos(a) * rr, cy + math.sin(a) * rr))
    d.polygon(pts, fill=(255, 241, 156, alpha))

spark(403, 96, 36, 250)
spark(438, 137, 16, 210)
img.resize((512, 512), Image.LANCZOS).save("build/icon.png")
img.save("build/icon-master.png")
img.save("build/icon.ico", sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)])
print("icons written")
