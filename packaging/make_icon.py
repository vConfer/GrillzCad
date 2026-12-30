"""Draws the program icon: a cut stone in gold on dark."""
from pathlib import Path

from PIL import Image, ImageDraw

S = 1024
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
d.rounded_rectangle((24, 24, S - 24, S - 24), 210, fill=(30, 33, 37, 255))
top, girdle, tip = 300, 455, 800
table, wide = [330, 694], [170, 854]
mid = [(wide[0] + wide[1]) / 2 + k * 118 for k in (-1, 1)]
shades = [(240, 208, 140), (217, 179, 108), (250, 228, 178), (196, 152, 82), (228, 190, 118), (176, 132, 66)]
faces = [
    [(wide[0], girdle), (table[0], top), (mid[0], girdle)], [(table[0], top), (512, girdle - 20), (mid[0], girdle)], [(table[0], top), (table[1], top), (512, girdle - 20)],
    [(table[1], top), (mid[1], girdle), (512, girdle - 20)], [(table[1], top), (wide[1], girdle), (mid[1], girdle)],
    [(wide[0], girdle), (mid[0], girdle), (512, tip)], [(mid[0], girdle), (512, girdle - 20), (mid[1], girdle), (512, tip)], [(mid[1], girdle), (wide[1], girdle), (512, tip)],
]
for f, c in zip(faces, [shades[0], shades[1], shades[2], shades[4], shades[3], shades[1], shades[0], shades[5]]):
    d.polygon(f, fill=c + (255,))
    d.line([*f, f[0]], fill=(30, 33, 37, 255), width=10, joint="curve")
img.resize((256, 256), Image.LANCZOS).save(Path(__file__).with_name("icon.ico"), sizes=[(s, s) for s in (16, 24, 32, 48, 64, 128, 256)])
