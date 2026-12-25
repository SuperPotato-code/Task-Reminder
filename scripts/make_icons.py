"""Draws the Windows icons in each theme's colours. Run from the repo root:  python3 scripts/make_icons.py
(needs: pip install cairocffi). Writes src-tauri/icons/themes/: <theme>.ico for the taskbar and title bar,
<theme>-tray.png and <theme>-tray-alert.png for the tray."""
import io, math, pathlib, struct, sys
import cairocffi as cairo

# theme: (square, check mark, thin edge so the icon stays visible on a taskbar of the same colour)
THEMES = {
    'system':    ('#2f5bea', '#ffffff', None),          # "Match Windows": the app's own blue icon, as before
    'white':     ('#ffffff', '#2f5bea', '#c3c9d4'),
    'grey':      ('#c9cdd3', '#2448c4', '#8b93a1'),
    'darkgrey':  ('#4a4e57', '#c2ceff', '#80879a'),
    'nearblack': ('#1a1d23', '#7c97ff', '#515a6e'),
    'black':     ('#000000', '#e6e6e9', '#5a5a64'),
    'purple':    ('#7c4fd8', '#ffffff', None),
    'pink':      ('#f7bfd5', '#a52458', None),
    'sky':       ('#9bd2f6', '#08507f', None),
    'darkblue':  ('#132f61', '#7cc0ff', '#3f6bb0'),
}
ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 256]

def rgb(h): return tuple(int(h[i:i + 2], 16) / 255 for i in (1, 3, 5))

def square(c, x, y, s, r):
    c.new_sub_path()
    for cx, cy, a in ((x + s - r, y + r, -90), (x + s - r, y + s - r, 0), (x + r, y + s - r, 90), (x + r, y + r, 180)):
        c.arc(cx, cy, r, math.radians(a), math.radians(a + 90))
    c.close_path()

def draw(theme, size, alert=False):
    back, mark, edge = THEMES[theme]
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, size, size)
    c = cairo.Context(surface)
    square(c, 0, 0, size, size * 14 / 64); c.set_source_rgb(*rgb(back)); c.fill()
    if edge:
        w = max(1, size / 32)
        square(c, w / 2, w / 2, size - w, size * 14 / 64 - w / 2); c.set_source_rgb(*rgb(edge)); c.set_line_width(w); c.stroke()
    c.scale(size / 64, size / 64)
    c.move_to(18, 33); c.line_to(27, 42); c.line_to(46, 21)
    c.set_source_rgb(*rgb(mark)); c.set_line_width(7); c.set_line_cap(cairo.LINE_CAP_ROUND); c.set_line_join(cairo.LINE_JOIN_ROUND); c.stroke()
    if alert:                                                    # the red dot: something needs attention
        for radius, colour in ((16.5, '#ffffff'), (14.5, '#e5484d')):
            c.arc(48, 16, radius, 0, 2 * math.pi); c.set_source_rgb(*rgb(colour)); c.fill()
    out = io.BytesIO(); surface.write_to_png(out)
    return out.getvalue()

def ico(theme):
    """an .ico holding a PNG drawn at each size (nothing is scaled down from a big one)"""
    pictures = [draw(theme, s) for s in ICO_SIZES]
    head, at = struct.pack('<HHH', 0, 1, len(pictures)), 6 + 16 * len(pictures)
    for s, p in zip(ICO_SIZES, pictures):
        head += struct.pack('<BBBBHHII', s % 256, s % 256, 0, 0, 1, 32, len(p), at); at += len(p)
    return head + b''.join(pictures)

if __name__ == '__main__':
    out = pathlib.Path('src-tauri/icons/themes'); out.mkdir(parents=True, exist_ok=True)
    for theme in THEMES:
        (out / f'{theme}.ico').write_bytes(ico(theme))
        (out / f'{theme}-tray.png').write_bytes(draw(theme, 32))
        (out / f'{theme}-tray-alert.png').write_bytes(draw(theme, 32, alert=True))
