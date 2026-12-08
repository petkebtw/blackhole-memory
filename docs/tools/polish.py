#!/usr/bin/env python3
"""Clean up raw screenshots: trim the window focus outline, paint out the corner tray icon, crop, upscale 2x, sharpen.
usage: polish.py <raw-dir>   (expects 1.png..5.png; writes docs/media/map-*.jpg)"""
import os, sys
from PIL import Image, ImageFilter
raw = sys.argv[1]; out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'media')
def prep(n):
    im = Image.open(f'{raw}/{n}.png').convert('RGB'); im = im.crop((2, 2, im.width - 4, im.height - 4)); w, h = im.size
    im.paste(im.crop((w - 122, h - 44, w - 70, h)), (w - 52, h - 44, w, h)); return im
def save(im, name, crop=None):
    if crop: im = im.crop(crop)
    im = im.resize((im.width * 2, im.height * 2), Image.LANCZOS).filter(ImageFilter.UnsharpMask(radius=1.4, percent=85, threshold=2))
    im.save(os.path.join(out, name), quality=90, optimize=True, subsampling=0)
save(prep(1), 'map-overview.jpg', (250, 40, 1550, 772)); save(prep(2), 'map-zoom.jpg'); save(prep(3), 'map-home.jpg', (430, 40, 1430, 890))
save(prep(4), 'map-you.jpg'); save(prep(5), 'map-pages.jpg')
