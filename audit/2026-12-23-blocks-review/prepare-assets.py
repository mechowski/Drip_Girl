from PIL import Image, ImageDraw
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / 'screenshots'
RAW = OUT / 'raw'
S = RAW
E = RAW
RED = (190, 38, 30)

def crop(src: Path, box, name: str, boxes=()):
    im = Image.open(src).convert('RGB').crop(box)
    if boxes:
        d = ImageDraw.Draw(im)
        for (x1, y1, x2, y2) in boxes:
            d.rounded_rectangle((x1, y1, x2, y2), radius=8, outline=RED, width=3)
    im.save(OUT / f'{name}.png')

# 01 tabs
crop(S / 's-m-inventory-drips-375.png', (0, 90, 375, 530), '01-stock-tabs-375', [(14, 165, 360, 367)])
crop(S / 'm-admin.png', (0, 90, 375, 390), '01-admin-tabs-375')
crop(S / 'm-production-all.png', (0, 90, 375, 390), '01-production-tabs-375')
crop(S / 'm-compositions.png', (0, 90, 375, 390), '01-compositions-tabs-375')
# 02 inventory card
crop(E / 'ev-inventory-card-light-375.png', (0, 230, 375, 640), '02-inventory-card-light-375', [(132, 132, 247, 232)])
crop(E / 'ev-inventory-card-dark-375.png', (0, 225, 375, 640), '02-inventory-card-dark-375', [(132, 135, 247, 235)])
# 03 new lot form
crop(S / 'm-production-new-lot-bottom.png', (0, 48, 375, 740), '03-new-lot-allocation-375')
# 04 dates
crop(S / 'm-production-new-lot.png', (0, 55, 375, 288), '04-date-newlot-375')
crop(S / 's-inventory-fact-modal-1440.png', (450, 280, 990, 630), '04-date-fact-1440')
crop(S / 'd-reports-full.png', (280, 270, 1010, 450), '04-date-reports-1440')
crop(S / 'd-admin-journal-full.png', (280, 310, 920, 396), '04-date-journal-1440')
# 05 task card
crop(S / 'm-production-all.png', (15, 388, 360, 705), '05-task-card-375')
# 06 calendar desktop
crop(S / 'd-calendar.png', (240, 480, 1200, 790), '06-calendar-events-1440', [(678, 28, 816, 108), (30, 162, 172, 268)])
Image.open(S / 'd-calendar.png').convert('RGB').crop((258, 612, 420, 770)).resize((324, 316), Image.LANCZOS).save(OUT / '06-calendar-events-zoom-1440.png')
# 07 calendar mobile
crop(S / 'm-calendar.png', (0, 85, 375, 365), '07-calendar-bu-375', [(8, 126, 370, 186)])
# 08 sets board
crop(S / 's-inventory-sets-1440-full.png', (515, 590, 1370, 940), '08-sets-board-1440')
# 09 compositions
crop(S / 'm-compositions.png', (0, 250, 375, 665), '09-compositions-card-375')
# 10 touch targets
crop(E / 'ev-today-375.png', (0, 100, 375, 812), '10-today-targets-375', [(30, 414, 346, 448), (30, 547, 346, 581), (30, 680, 346, 714)])
# 11 empty dictionary
crop(S / 'd-today-new-lot-nested.png', (220, 25, 1220, 975), '11-new-lot-empty-dict-1440', [(28, 100, 347, 154), (752, 812, 967, 883)])
# 12 badge strip
crop(S / 'm-production-all.png', (12, 385, 363, 530), '12-lot-badge-strip-mobile')
crop(S / 'd-production-all.png', (240, 240, 1200, 490), '12-lot-badge-strip-1440', [(10, 66, 951, 113)])
# 13 admin summary + mobile legends
crop(S / 's-admin-moysklad-loaded-1440.png', (285, 410, 1385, 530), '13-admin-summary-1440', [(550, 62, 730, 112)])
crop(S / 's-m-admin-moysklad-initial-375-full.png', (0, 1130, 375, 1420), '13-admin-legends-375')
print('assets ready:', len(list(OUT.glob('*.png'))))
