const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { chromium } = require('../../app/node_modules/@playwright/test')

const dir = __dirname
const root = path.resolve(dir, '../..')
const pdfPath = path.join(dir, 'Design-md-review.pdf')
const htmlPath = path.join(dir, '.design-review-print.html')

const reportMarkdown = fs.readFileSync(path.join(dir, 'proposal.md'), 'utf8')
const reportBody = reportMarkdown.slice(reportMarkdown.indexOf('## Коротко'))

const escapeHtml = (value) => String(value)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')

function resolveUrl(value) {
  if (/^(?:https?:|mailto:|file:|#)/.test(value)) return value
  const [file, hash] = value.split('#')
  const absolute = path.resolve(dir, file)
  return `${pathToFileURL(absolute).href}${hash ? `#${hash}` : ''}`
}

function inlineMarkdown(value) {
  const slots = []
  const hold = (html) => {
    slots.push(html)
    return `\u0000${slots.length - 1}\u0000`
  }

  let text = value.replace(/`([^`]+)`/g, (_, code) => hold(`<code>${escapeHtml(code)}</code>`))
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, href) => {
    const inner = inlineMarkdown(label)
    return hold(`<a href="${escapeHtml(resolveUrl(href))}">${inner}</a>`)
  })
  text = escapeHtml(text).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  return text.replace(/\u0000(\d+)\u0000/g, (_, index) => slots[Number(index)])
}

function markdownToHtml(markdown) {
  const lines = markdown.split(/\r?\n/)
  const out = []
  let index = 0

  const isBlockStart = (line) =>
    !line.trim() ||
    /^(?:#{1,3} |[-*] |\d+\. |>|!\[)/.test(line)

  while (index < lines.length) {
    const line = lines[index]
    if (!line.trim()) {
      index += 1
      continue
    }

    if (/^#{1,3} /.test(line)) {
      const match = /^(#{1,3}) (.+)$/.exec(line)
      const level = match[1].length
      const title = inlineMarkdown(match[2])
      out.push(`<h${level}>${title}</h${level}>`)
      index += 1
      continue
    }

    const image = /^!\[([^\]]+)\]\(([^)]+)\)$/.exec(line)
    if (image) {
      const portrait = /375/.test(image[2])
      out.push(`<figure${portrait ? ' class="is-portrait"' : ''}><img src="${escapeHtml(resolveUrl(image[2]))}" alt="${escapeHtml(image[1])}"><figcaption>${escapeHtml(image[1])}</figcaption></figure>`)
      index += 1
      continue
    }

    if (/^- /.test(line)) {
      const items = []
      while (index < lines.length && /^- /.test(lines[index])) {
        items.push(`<li>${inlineMarkdown(lines[index].slice(2))}</li>`)
        index += 1
      }
      out.push(`<ul>${items.join('')}</ul>`)
      continue
    }

    if (/^\d+\. /.test(line)) {
      const items = []
      while (index < lines.length && /^\d+\. /.test(lines[index])) {
        items.push(`<li>${inlineMarkdown(lines[index].replace(/^\d+\. /, ''))}</li>`)
        index += 1
      }
      out.push(`<ol>${items.join('')}</ol>`)
      continue
    }

    if (line.startsWith('>')) {
      const paragraphs = []
      let current = []
      while (index < lines.length && lines[index].startsWith('>')) {
        const content = lines[index].replace(/^>\s?/, '')
        if (!content.trim()) {
          if (current.length) paragraphs.push(current.join(' '))
          current = []
        } else {
          current.push(content)
        }
        index += 1
      }
      if (current.length) paragraphs.push(current.join(' '))
      out.push(`<blockquote>${paragraphs.map((paragraph) => `<p>${inlineMarkdown(paragraph)}</p>`).join('')}</blockquote>`)
      continue
    }

    const paragraph = [line]
    index += 1
    while (index < lines.length && lines[index].trim() && !isBlockStart(lines[index])) {
      paragraph.push(lines[index])
      index += 1
    }
    out.push(`<p>${inlineMarkdown(paragraph.join(' '))}</p>`)
  }

  return out.join('\n')
}

const figures = {
  desktop: [
    ['01-today-empty-1440.png', '01', 'Сегодня', 'пустое состояние'],
    ['03-lots-1440-light.png', '03', 'Лоты кофе', 'светлая тема'],
    ['04-production-1440-light.png', '04', 'Производство', 'светлая тема'],
    ['05-inventory-1440-light.png', '05', 'Сток', 'россыпь дрипов'],
    ['06-compositions-1440-light.png', '06', 'Составы наборов', 'светлая тема'],
    ['07-assembly-1440-light.png', '07', 'Сборка', 'светлая тема'],
    ['09-reports-1440-light.png', '09', 'Отчёты', 'светлая тема'],
    ['23-admin-1440-light.png', '23', 'Админпанель', 'светлая тема'],
    ['24-employees-1440-light.png', '24', 'Сотрудники', 'светлая тема'],
  ],
  dark: [
    ['10-today-1440-dark.png', '10', 'Сегодня', 'тёмная тема'],
    ['11-inventory-1440-dark.png', '11', 'Сток', 'тёмная тема'],
  ],
  mobile: [
    ['13-today-375-light-viewport.png', '13', 'Сегодня', '375 px, светлая тема'],
    ['14-inventory-375-light-viewport.png', '14', 'Сток', '375 px, светлая тема'],
    ['15-compositions-375-light-viewport.png', '15', 'Составы наборов', '375 px, светлая тема'],
    ['16-assembly-375-light-viewport.png', '16', 'Сборка', '375 px, светлая тема'],
    ['17-lots-375-light-viewport.png', '17', 'Лоты кофе', '375 px, светлая тема'],
    ['20-mobile-menu-375.png', '20', 'Меню «Все разделы»', '375 px, светлая тема'],
  ],
}

function galleryFigure([file, number, title, note], kind) {
  const source = pathToFileURL(path.join(dir, file)).href
  return `<figure class="gallery-item"><img src="${source}" alt="${escapeHtml(title)}" loading="eager"><figcaption><b>${escapeHtml(number)}</b><span>${escapeHtml(title)}<small>${escapeHtml(note)}</small></span></figcaption></figure>`
}

function gallery(items, kind) {
  return `<div class="gallery gallery-${kind}">${items.map((item) => galleryFigure(item, kind)).join('\n')}</div>`
}

const pageCss = `
@font-face {
  font-family: 'Review Inter';
  src: url('${pathToFileURL(path.join(root, 'app/src/assets/fonts/inter-variable.ttf')).href}') format('truetype');
  font-weight: 100 900;
  font-style: normal;
}
@font-face {
  font-family: 'Review Mono';
  src: url('${pathToFileURL(path.join(root, 'app/src/assets/fonts/jetbrains-mono-500.ttf')).href}') format('truetype');
  font-weight: 500;
  font-style: normal;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  color: #202c41;
  background: #f2f4f8;
  font-family: 'Review Inter', Arial, sans-serif;
  font-size: 10pt;
  line-height: 1.52;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
a { color: #1c4f70; text-decoration-color: #9bb6cb; text-underline-offset: 2px; }
code {
  font-family: 'Review Mono', 'Courier New', monospace;
  font-size: 0.86em;
  color: #26344d;
  background: #e8edf5;
  padding: 0.08em 0.34em;
  border-radius: 2px;
  overflow-wrap: anywhere;
}
.cover {
  height: 263mm;
  padding: 11mm 12mm 8mm;
  border-radius: 4mm;
  background: #edf1f6;
  display: flex;
  flex-direction: column;
  page-break-after: always;
  overflow: hidden;
}
.brand-row { display: flex; align-items: center; justify-content: space-between; gap: 6mm; }
.brand { display: flex; align-items: center; gap: 3mm; }
.brand-mark {
  width: 10mm; height: 10mm; border: 0.45mm solid #20304c; border-radius: 2.6mm;
  display: grid; place-items: center; font-size: 15pt; font-weight: 750; color: #20304c;
  background: rgba(255,255,255,.45);
}
.brand-name { display: flex; flex-direction: column; font-size: 12.2pt; font-weight: 700; line-height: 1.1; }
.brand-name small { margin-top: 1.2mm; font-size: 7.1pt; font-weight: 650; letter-spacing: .14em; text-transform: uppercase; color: #5c6f88; }
.pill {
  border: 0.35mm solid #bbc8d8; border-radius: 999px; padding: 2.3mm 4.5mm;
  font-size: 7.8pt; font-weight: 700; letter-spacing: .09em; text-transform: uppercase; color: #52647c;
  white-space: nowrap;
}
.cover-hero { display: grid; grid-template-columns: minmax(0, 1fr) 58mm; gap: 10mm; align-items: end; margin-top: 19mm; }
.kicker { margin: 0 0 5mm; color: #b34a36; font-size: 7.7pt; font-weight: 750; letter-spacing: .12em; text-transform: uppercase; }
.cover h1 { margin: 0; font-size: 37pt; font-weight: 800; line-height: .99; letter-spacing: -.045em; color: #1b2940; }
.cover h1 em { font-style: normal; color: #596880; }
.lede { max-width: 104mm; margin: 7mm 0 0; font-size: 11.2pt; line-height: 1.5; color: #33435b; }
.cover-card {
  align-self: stretch; padding: 8mm 7mm 7mm; border-radius: 4mm;
  background: #22324d; color: #eef3fa; box-shadow: 0 4mm 10mm rgba(25, 42, 69, .16);
}
.cover-card > span { display: block; margin-bottom: 5mm; font-size: 7.2pt; font-weight: 700; letter-spacing: .13em; text-transform: uppercase; color: #a9b9d0; }
.cover-stat { display: flex; align-items: center; gap: 3mm; padding: 2.5mm 0; border-top: .25mm solid rgba(190, 208, 230, .25); }
.cover-stat:first-of-type { border-top: 0; }
.cover-stat b { order: -1; min-width: 11mm; font-size: 24pt; font-weight: 650; line-height: 1; letter-spacing: -.06em; color: #df8e73; }
.cover-stat span { font-size: 8.4pt; color: #c1cfe1; }
.cover-card p { margin: 5mm 0 0; padding-top: 4mm; border-top: .25mm solid rgba(190, 208, 230, .25); font-size: 8.1pt; line-height: 1.5; color: #d3deed; }
.cover-meta { display: grid; grid-template-columns: 1.15fr 1fr 1.35fr; gap: 6mm; margin-top: 13mm; padding: 5mm 0 5mm; border-top: .25mm solid #bfccd9; border-bottom: .25mm solid #bfccd9; }
.cover-meta span { display: block; margin-bottom: 1.5mm; font-size: 6.8pt; font-weight: 700; letter-spacing: .11em; text-transform: uppercase; color: #66788e; }
.cover-meta b { font-size: 8.4pt; font-weight: 650; }
.cover-toc { margin-top: auto; padding-top: 8mm; }
.toc-head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 4mm; }
.toc-head span:first-child { font-size: 7.2pt; font-weight: 750; letter-spacing: .12em; text-transform: uppercase; color: #52657d; }
.toc-head span:last-child { font-size: 7.2pt; color: #728196; }
.toc-grid { display: grid; grid-template-columns: 1fr 1fr; column-gap: 9mm; row-gap: 0; }
.toc-item { display: flex; gap: 3mm; align-items: baseline; padding: 2.15mm 0; border-top: .25mm solid #c2cedb; break-inside: avoid; }
.toc-item b { min-width: 6mm; font-size: 8pt; font-weight: 750; color: #b34a36; letter-spacing: .04em; }
.toc-item span { font-size: 9.2pt; font-weight: 560; line-height: 1.3; color: #23344e; }

.report { padding-top: 2mm; }
.report h2 {
  margin: 11mm 0 4mm; padding-bottom: 2.2mm; border-bottom: .35mm solid #c3cedc;
  font-size: 21pt; line-height: 1.15; font-weight: 750; letter-spacing: -.025em; color: #1c2b43;
  break-after: avoid;
}
.report h2:first-child { margin-top: 1mm; }
.report h2.new-page { break-before: page; }
.report h3 { margin: 8mm 0 2.5mm; font-size: 12.5pt; line-height: 1.25; font-weight: 700; letter-spacing: -.012em; color: #213653; break-after: avoid; }
.report p { margin: 0 0 3mm; orphans: 3; widows: 3; }
.report ul, .report ol { margin: 0 0 4mm; padding-left: 5.3mm; }
.report li { margin: 1.25mm 0; padding-left: .7mm; }
.report li::marker { color: #8d6270; font-weight: 650; }
.report blockquote { margin: 3mm 0 4mm; padding: 4mm 5mm 3mm; border-left: 1.1mm solid #b34a36; border-radius: 0 2mm 2mm 0; background: #f7ede9; color: #3a302f; break-inside: avoid; }
.report blockquote p { margin: 0 0 2mm; font-size: 9.5pt; }
.report blockquote p:last-child { margin-bottom: 0; }
.report figure { margin: 4.5mm 0 7mm; text-align: center; break-inside: avoid; }
.report figure img { display: block; width: auto; max-width: 100%; max-height: 84mm; margin: 0 auto; border: .3mm solid #cfd9e5; border-radius: 2.2mm; box-shadow: 0 1.5mm 4.5mm rgba(26, 47, 76, .13); }
.report figure.is-portrait img { width: 50mm; max-height: none; }
.report figcaption { margin-top: 2.2mm; color: #5c6b80; font-size: 8.2pt; line-height: 1.35; }

.appendix { break-before: page; }
.appendix-head { margin: 0 0 6mm; padding-bottom: 5mm; border-bottom: .35mm solid #c3cedc; }
.appendix-head .kicker { margin-bottom: 3mm; }
.appendix-head h2 { margin: 0 0 2mm; font-size: 23pt; font-weight: 750; letter-spacing: -.03em; line-height: 1.1; color: #1c2b43; }
.appendix-head p { max-width: 155mm; margin: 0; font-size: 9.5pt; color: #4e6078; }
.appendix h3 { margin: 8mm 0 4mm; font-size: 12pt; font-weight: 700; color: #233652; break-after: avoid; }
.appendix h3:first-of-type { margin-top: 0; }
.gallery { display: grid; gap: 7mm 5mm; align-items: start; }
.gallery-desktop { grid-template-columns: 1fr 1fr; }
.gallery-mobile { grid-template-columns: repeat(3, 1fr); }
.gallery-item { margin: 0; break-inside: avoid; }
.gallery-item img { display: block; width: 100%; border: .3mm solid #cbd5e2; border-radius: 1.8mm; box-shadow: 0 1mm 3mm rgba(27, 47, 75, .11); }
.gallery-mobile .gallery-item { display: flex; flex-direction: column; align-items: center; }
.gallery-mobile .gallery-item img { width: auto; max-width: 100%; height: 88mm; object-fit: contain; }
.gallery-item figcaption { display: flex; gap: 2mm; margin-top: 2mm; color: #34475f; font-size: 8.2pt; line-height: 1.35; }
.gallery-item figcaption b { flex: 0 0 auto; color: #b34a36; font-size: 7.6pt; font-weight: 750; letter-spacing: .04em; }
.gallery-item figcaption span { display: flex; flex-direction: column; }
.gallery-item figcaption small { margin-top: .3mm; color: #708096; font-size: 7.4pt; }
.dialog-gallery { display: grid; grid-template-columns: minmax(0, 1.85fr) minmax(0, .85fr); gap: 8mm; align-items: end; margin-top: 2mm; break-inside: avoid; }
.dialog-gallery .gallery-item img { width: 100%; }
.dialog-gallery .gallery-item.is-portrait img { width: auto; height: 80mm; max-width: 100%; margin: 0 auto; }
.dialog-gallery .gallery-item figcaption { margin-top: 2.2mm; }
.closing {
  margin-top: 12mm; padding: 5mm 6mm; border: .3mm solid #c5d0de; border-radius: 2.5mm;
  background: #f7f9fc; color: #44566d; font-size: 8.4pt; line-height: 1.5;
}
.closing strong { color: #223650; }
`

const reportHtml = markdownToHtml(reportBody)

const html = `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <title>Аудит глобального Design.md глазами проекта «Дриповщица»</title>
  <style>${pageCss}</style>
</head>
<body>
  <section class="cover">
    <div class="brand-row">
      <div class="brand">
        <span class="brand-mark">Д</span>
        <span class="brand-name">Дриповщица<small>дизайн-аудит</small></span>
      </div>
      <span class="pill">Design.md · 21.12.2026</span>
    </div>

    <div class="cover-hero">
      <div>
        <p class="kicker">Глобальный протокол × рабочее приложение</p>
        <h1>Глобальный<br>Design.md<br><em>глазами проекта</em></h1>
        <p class="lede">Шесть предложений к глобальному протоколу по итогам прохода по «Дриповщице»: что в нём работает, где не хватает общего языка для рабочих экранов и какие формулировки я предлагаю добавить.</p>
      </div>
      <aside class="cover-card">
        <span>В фокусе</span>
        <div class="cover-stat"><b>6</b><span>предложений</span></div>
        <div class="cover-stat"><b>10</b><span>маршрутов</span></div>
        <div class="cover-stat"><b>31</b><span>кадр</span></div>
        <div class="cover-stat"><b>2</b><span>темы</span></div>
        <p>Главное — назвать действующую систему для каждой поверхности и не смешивать прототип с внедрённым интерфейсом.</p>
      </aside>
    </div>

    <div class="cover-meta">
      <div><span>проверенный протокол</span><b>Design.md · 171 строка</b></div>
      <div><span>снимок проекта</span><b>HEAD fe0b563</b></div>
      <div><span>съёмка</span><b>Chromium · 1440×1000 / 375×812</b></div>
    </div>

    <div class="cover-toc">
      <div class="toc-head"><span>Что предлагается изменить</span><span>6 разделов</span></div>
      <div class="toc-grid">
        <div class="toc-item"><b>01</b><span>Действующая система и границы</span></div>
        <div class="toc-item"><b>02</b><span>Рабочие интерфейсы и формы</span></div>
        <div class="toc-item"><b>03</b><span>Темы, токены и статусы</span></div>
        <div class="toc-item"><b>04</b><span>Диалоги, семантика, 44×44</span></div>
        <div class="toc-item"><b>05</b><span>Минимум типографики</span></div>
        <div class="toc-item"><b>06</b><span>Проверка и скриншоты</span></div>
      </div>
    </div>
  </section>

  <section class="report">
    ${reportHtml}
  </section>

  <section class="appendix">
    <header class="appendix-head">
      <p class="kicker">Приложение · полный набор кадров</p>
      <h2>Остальные экраны и состояния</h2>
      <p>Здесь собраны дополнительные кадры: рабочие экраны на 1440 px, тёмная тема, мобильные виды и диалог. Для высоких страниц использованы видовые кадры: на full-page снимке фиксированная нижняя навигация повторяется и может ввести в заблуждение.</p>
    </header>

    <h3>Рабочие экраны · 1440×1000 · светлая тема</h3>
    ${gallery(figures.desktop, 'desktop')}
    <h3>Тёмная тема · 1440×1000</h3>
    ${gallery(figures.dark, 'desktop')}
    <h3>Мобильные экраны · 375×812 · светлая тема</h3>
    ${gallery(figures.mobile, 'mobile')}

    <h3>Диалог «Новый лот» · 1440 и 375 px</h3>
    <div class="dialog-gallery">
      <figure class="gallery-item">
        <img src="${pathToFileURL(path.join(dir, '12-new-lot-dialog-1440.png')).href}" alt="Новый лот, 1440 px">
        <figcaption><b>12</b><span>Новый лот<small>1440 px, светлая тема</small></span></figcaption>
      </figure>
      <figure class="gallery-item is-portrait">
        <img src="${pathToFileURL(path.join(dir, '19-new-lot-dialog-375.png')).href}" alt="Новый лот, 375 px">
        <figcaption><b>19</b><span>Новый лот<small>375 px, светлая тема</small></span></figcaption>
      </figure>
    </div>

    <div class="closing">
      <strong>Что ещё лежит рядом.</strong> Полный комплект — 31 PNG, <code>proposal.md</code>, <code>Design.proposed.md</code> и <code>capture-screens.cjs</code>. Скриншоты сняты в отдельном временном профиле Chromium на демонстрационных данных; рабочие данные и код приложения не изменялись.
    </div>
  </section>
</body>
</html>`

;(async () => {
  fs.writeFileSync(htmlPath, html)
  const browser = await chromium.launch({ headless: true })
  const page = await browser.newPage()
  page.on('console', (message) => {
    if (message.type() === 'error') console.error('browser:', message.text())
  })
  await page.goto(pathToFileURL(htmlPath).href, { waitUntil: 'networkidle' })
  await page.evaluate(() => document.fonts.ready)
  const images = await page.evaluate(() => Array.from(document.images).map((image) => ({
    src: image.src,
    complete: image.complete,
    width: image.naturalWidth,
  })))
  const broken = images.filter((image) => !image.complete || !image.width)
  if (broken.length) throw new Error(`Broken images: ${JSON.stringify(broken, null, 2)}`)

  await page.pdf({
    path: pdfPath,
    format: 'A4',
    printBackground: true,
    preferCSSPageSize: true,
    displayHeaderFooter: true,
    headerTemplate: '<span></span>',
    footerTemplate: `<div style="width:100%; padding:0 15mm; font-family:Arial,sans-serif; font-size:8px; line-height:1.2; color:#66758b; display:flex; justify-content:space-between;">
      <span>«Дриповщица» · глобальный Design.md · 21.12.2026</span>
      <span>стр. <span class="pageNumber"></span> из <span class="totalPages"></span></span>
    </div>`,
    margin: { top: '14mm', bottom: '16mm', left: '15mm', right: '15mm' },
  })
  await browser.close()
  fs.unlinkSync(htmlPath)
  console.log(`PDF: ${pdfPath}`)
  console.log(`Images loaded: ${images.length}; broken: ${broken.length}`)
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
