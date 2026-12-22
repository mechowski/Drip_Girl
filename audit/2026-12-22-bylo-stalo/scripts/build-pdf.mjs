#!/usr/bin/env node
// build-pdf.mjs — собирает итоговый PDF «Было — стало» из кадров before/ и after/.
//
//   node audit/2026-12-22-bylo-stalo/scripts/build-pdf.mjs
//   DRIP_PDF_OUT=/tmp/x.pdf node .../build-pdf.mjs
//
// Формат: 16:9, 1280×720 px, 26 страниц. HTML-колода рендерится в Chromium
// (шрифты приложения Inter / JetBrains Mono), затем page.pdf(preferCSSPageSize).
// Скрипт сам проверяет переполнения слайдов, загруженность картинок и
// печатает отчёт data/pdf-report.json; превью слайдов и страниц — в /tmp.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(SCRIPTS_DIR, '..')
const REPO = path.resolve(ROOT, '../..')
const require = createRequire(path.join(REPO, 'app/package.json'))
const { chromium } = require('playwright')

const BUILD_DIR = process.env.DRIP_PDF_BUILD_DIR || '/tmp/drip-bylo-stalo-build'
const OUT_PDF = process.env.DRIP_PDF_OUT || path.join(REPO, 'audit/2026-12-22-было-стало.pdf')
const FONT_DIR = path.join(REPO, 'app/src/assets/fonts')
const SLIDES_DIR = path.join(BUILD_DIR, 'slides')
const PAGES_DIR = path.join(BUILD_DIR, 'pages')
const DATE = '22.12.2026'
const FOOT = 'Дриповщица · «Было — стало» · 22.12.2026'

for (const dir of [BUILD_DIR, SLIDES_DIR, PAGES_DIR]) fs.mkdirSync(dir, { recursive: true })

const esc = (value) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const imgSrc = (rel) => pathToFileURL(path.join(ROOT, rel)).href

function shot(rel, { tag, cap = '', cls = '' } = {}) {
  const label = tag === 'before' ? 'БЫЛО' : tag === 'after' ? 'СТАЛО' : ''
  const tagHtml = label ? `<span class="tag tag-${tag}">${label}</span>` : ''
  const caption = cap ? `<figcaption class="cap">${cap}</figcaption>` : ''
  return `<figure class="shot ${cls}">${tagHtml}<img src="${imgSrc(rel)}" alt="${esc(cap || rel)}">${caption}</figure>`
}

function pair(beforeRel, afterRel, beforeCap = '', afterCap = '') {
  return `<div class="ba">${shot(beforeRel, { tag: 'before', cap: beforeCap })}${shot(afterRel, { tag: 'after', cap: afterCap })}</div>`
}

const notes = (items) => `<div class="notes"><ul>${items.map((item) => `<li>${item}</li>`).join('')}</ul></div>`

const TOC = [
  ['1', 'Лоты и производство', 'один раздел, задачи внутри карточек'],
  ['2', 'Попапы «Производство дрипов» и «Календарь»', 'окна вместо вкладок'],
  ['3', 'Редактирование лота', 'полная форма после производства'],
  ['4', 'Редактирование задания сборки', 'диалог у подтверждённого задания'],
  ['5', 'Назначения', 'переименование по клику, сквозное'],
  ['6', 'Поиск в составах', 'один combobox вместо двух полей'],
  ['7', 'Название по товару', 'без поля «Название»'],
  ['8', 'Админпанель', 'без демо-блока и сброса'],
]

const pages = []

// 1. Титул ------------------------------------------------------------------
pages.push({
  custom: `
  <div class="cover-top">
    <div>
      <div class="cover-kicker">Дриповщица · план доработок · ${DATE}</div>
      <h1 class="cover-title">Было — стало</h1>
      <p class="cover-lead">Восемь доработок интерфейса и логики: единый раздел «Лоты», окна производства и календаря, редактирование лота и задания сборки, назначения, составы и админпанель.</p>
    </div>
    <div class="cover-date"><span>${DATE}</span><small>итоговый отчёт<br>«до → после»</small></div>
  </div>
  <div class="cover-two">
    <div class="cover-card">
      <span class="tag tag-before">БЫЛО</span>
      <h3>Исходная сборка до правок</h3>
      <p>Копия <code>app/dist</code> до изменений (база <code>a3dc41d</code>), 22 кадра. Снято на этапе 0.</p>
    </div>
    <div class="cover-card cover-card-after">
      <span class="tag tag-after">СТАЛО</span>
      <h3>После реализации плана</h3>
      <p>Сборка коммита <code>7a9b6b0</code>, 38 кадров: 22 парных и 16 новых «После»-сценариев.</p>
    </div>
  </div>
  <div class="toc">${TOC.map(([num, title, sub]) => `<div class="toc-item"><span class="toc-num">${num}</span><span><b>${title}</b> — ${sub}</span></div>`).join('')}</div>
  <div class="cover-stats">
    <div><strong>22</strong><span>кадра «Было»</span></div>
    <div><strong>38</strong><span>кадров «После»</span></div>
    <div><strong>16</strong><span>новых after-сценариев</span></div>
    <div><strong>26</strong><span>страниц PDF</span></div>
  </div>
  <div class="cover-note">Все скриншоты — реальный интерфейс на одном наборе тестовых данных в локальном режиме (IndexedDB): 4 демо-лота, 2 сотрудника, состав «Восточная коллекция ×16», сток и задание сборки. Без реальных сервисов и пользовательских данных.</div>`,
})

// 2. Тестовые данные и метод ----------------------------------------------
pages.push({
  kicker: 'КАК СНЯТО · ТЕСТОВЫЕ ДАННЫЕ',
  title: 'Один набор данных — до и после, один профиль и один origin',
  lead: '«Было» и «После» сняты в одном persistent-профиле Chromium на http://127.0.0.1:4174: данные не пересеивались, при первом открытии новой сборки сработала миграция схемы 8 → 9.',
  body: `
  <div class="two-col">
    <div class="panel">
      <h3>Тестовый набор</h3>
      <ul class="list">
        <li><b>4 демо-лота:</b> Эфиопия / Гуджи, Колумбия / Уила, Бразилия / Серрадо, Кения / Ньери — 2,5 кг, обжарка 15.12.2026, назначение ×16, «Завершено».</li>
        <li><b>2 сотрудника:</b> Иванова Анна, Петрова Мария.</li>
        <li><b>Состав:</b> «Восточная коллекция ×16» — 4 позиции × 4 шт., активен.</li>
        <li><b>Сток:</b> по 206 шт. ×16, в активном резерве по 8 шт.</li>
        <li><b>Сборка:</b> подтверждённое задание 0 / 2 без отчётов + черновик плана 0 / 1 (для кадра «План»).</li>
        <li><b>Отчётов сборщиков:</b> 0.</li>
      </ul>
    </div>
    <div class="panel">
      <h3>Как снято</h3>
      <ul class="list">
        <li><b>«Было»:</b> <code>/tmp/drip-baseline-dist</code> — копия <code>app/dist</code> до правок (22 кадра).</li>
        <li><b>«После»:</b> сборка коммита <code>7a9b6b0</code> на том же <code>127.0.0.1:4174</code> (38 кадров: 22 парных + 16 новых).</li>
        <li><b>Размеры:</b> desktop 1440×1000, mobile 375×812; светлая тема + 3 тёмных кадра; снимок вьюпорта.</li>
        <li><b>Миграция 8 → 9:</b> назначения получили постоянные ключи (×16 → x16, СТМ → stm, 30 г → smol30 …). Проверено: 4 лота, 2 сотрудника, состав, сток, задание 0 / 2 и черновик 0 / 1 на месте.</li>
        <li><b>Диалоги</b> открывали и закрывали без сохранения; данные не менялись (только 2 штатные записи журнала о переключении темы).</li>
      </ul>
    </div>
  </div>
  <div class="callout"><b>Только тестовые данные:</b> локальный режим (IndexedDB), без реальных сервисов и пользовательских данных. Словарь МоегоСклада в локальном режиме не загружен — поэтому в формах нет поля привязки, а в составах видно «Словарь наборов не загружен».</div>
  <div class="stats-row">
    <div><strong>1440×1000</strong><span>desktop</span></div>
    <div><strong>375×812</strong><span>mobile</span></div>
    <div><strong>22 + 38</strong><span>кадров «Было» и «После»</span></div>
    <div><strong>3</strong><span>тёмных кадра «После»</span></div>
  </div>`,
})

// 3. Пункт 1 — Лоты ---------------------------------------------------------
pages.push({
  kicker: 'ПУНКТ 1 · ЛОТЫ И ПРОИЗВОДСТВО',
  title: '«Лоты»: один раздел — карточки с назначениями и задачами',
  lead: 'Вместо таблицы — карточки лота: назначения, «Редактировать лот» и задачи производства с прежними действиями. Сверху — вкладки «Все задачи / Открытые / Завершённые» и фильтры «Формат» и «Сортировка».',
  body:
    pair(
      'before/s04-lots-desktop.png',
      'after/s04-lots-desktop.png',
      'Было: таблица лотов — только сведения о лоте и назначениях',
      'Стало: карточки, «Редактировать лот», задача «×16 · Завершено» и «Подробности задачи»',
    ) +
    notes([
      'Меню: «Сегодня · Лоты · Сток · Сборка»; «Производство» и «Календарь» убраны из левого и мобильного меню.',
      'Те же действия с задачами: подтвердить дату, упаковка в Б/у, выпуск, списание, «Подробности задачи» и история.',
      'На 375 px — те же карточки (s05, следующий слайд); прокрутка «Лотов» с задачами — a12.',
    ]),
})

// 4. Пункт 1 — Производство → Лоты ----------------------------------------
pages.push({
  kicker: 'ПУНКТ 1 · ЛОТЫ И ПРОИЗВОДСТВО',
  title: '«Производство» убрано из меню: задачи — в «Лотах» и в окне на «Сегодня»',
  lead: 'Отдельной вкладки больше нет. Те же действия доступны в задаче внутри карточки лота, а блок «Производство дрипов» на «Сегодня» открывает окно с фильтрами и списком (a01).',
  body:
    pair(
      'before/s06-production-desktop.png',
      'after/a12-lots-tasks-desktop.png',
      'Было: отдельная вкладка «Производство», фильтр «Все задачи» — 4 лота',
      'Стало: единый раздел «Лоты», прокрутка — те же 4 лота с задачами',
    ) +
    notes([
      'Старые адреса работают: <code>/production?task=…</code> открывает «Лоты» и диалог «Задача производства» (a15).',
      'Фильтры: назначение (пилюли), состояние задачи, «Готовность», «Формат», «Сортировка лотов».',
      '«Производство» также открывается окном из блока на «Сегодня» — a01, a02.',
    ]),
})

// 5. Пункт 1 — mobile -------------------------------------------------------
pages.push({
  kicker: 'ПУНКТ 1 · МОБИЛЬНЫЙ ВИД',
  title: 'Телефон: карточки «Лотов» и новая нижняя навигация',
  lead: 'На 375 px «Лоты» — те же карточки с задачами; внизу — «Сегодня · Лоты · Сток · Сборка · Ещё», без «Производства».',
  body:
    `<div class="mgrid four">
      ${shot('before/s05-lots-mobile.png', { tag: 'before', cap: 's05 · «Лоты»: карточки и фильтры' })}
      ${shot('after/s05-lots-mobile.png', { tag: 'after', cap: 's05 · «Лоты»: карточки, задачи, «Редактировать лот»' })}
      ${shot('before/s02-today-mobile.png', { tag: 'before', cap: 's02 · «Сегодня»: в навигации ещё «Производство»' })}
      ${shot('after/s02-today-mobile.png', { tag: 'after', cap: 's02 · «Сегодня»: «Производство» убрано' })}
    </div>` +
    notes([
      'Мобильное меню «Ещё» теперь только про управление: Составы, Отчёты, Сотрудники, Админпанель (s19).',
      'Карточка подтверждённого задания на 375 px — s12; диалог редактирования — a06.',
    ]),
})

// 6. Пункт 2 — Сегодня ------------------------------------------------------
pages.push({
  kicker: 'ПУНКТ 2 · ПОПАПЫ ПРОИЗВОДСТВА И КАЛЕНДАРЯ',
  title: '«Сегодня»: заголовки блоков стали кнопками окон',
  lead: '«Производство дрипов» и «Календарь» больше не ссылки на вкладки: они открывают полноценные окна. Состав «Сегодня» и данные — те же.',
  body:
    pair(
      'before/s01-today-desktop.png',
      'after/s01-today-desktop.png',
      'Было: «Производство дрипов» и «Календарь» — ссылки на отдельные вкладки',
      'Стало: те же заголовки — кнопки; вкладок «Производство» и «Календарь» в меню нет',
    ) +
    notes([
      'Окна «Производство дрипов» и «Календарь» — a01/a02 и a03/a04.',
      'Окна закрываются Escape и крестиком; вложенное окно задачи не конфликтует с родительским.',
      '«Настроить дни» внутри календаря открывает «Нерабочие и рабочие дни» с исключениями и загрузкой файла.',
    ]),
})

// 7. Пункт 2 — Календарь ----------------------------------------------------
pages.push({
  kicker: 'ПУНКТ 2 · ПОПАПЫ ПРОИЗВОДСТВА И КАЛЕНДАРЯ',
  title: '«Календарь»: из отдельной вкладки — в окно на «Сегодня»',
  lead: 'Полный календарь переехал в окно: месяц, события 18 и 22 декабря, «Текущий месяц», «Настроить дни». Отдельной вкладки и пункта меню больше нет.',
  body:
    pair(
      'before/s07-calendar-desktop.png',
      'after/a03-calendar-dialog-desktop.png',
      'Было: отдельная страница «Календарь»',
      'Стало: окно «Календарь» поверх «Сегодня»; та же сетка и события',
    ) +
    notes([
      '«Настроить дни» — окно «Нерабочие и рабочие дни»: ручные исключения, «Сохранить день», загрузка JSON.',
      'Старые ссылки с датой: <code>/calendar?date=2026-12-22</code> открывает окно на нужном дне (a16).',
      'События 18 и 22 декабря — те же, что на «Сегодня»: дегазация (4) и два задания сборки (2 наб. и 1 наб.).',
    ]),
})

// 8. Пункт 2 — окно производства --------------------------------------------
pages.push({
  kicker: 'ПУНКТ 2 · ПОПАПЫ ПРОИЗВОДСТВА И КАЛЕНДАРЯ',
  title: '«Производство дрипов»: окно вместо вкладки',
  lead: 'В окне — вкладки «Открытые / Завершённые / Все задачи», фильтр формата и карточки лотов с задачами. На «Открытых» пусто (демо-задачи завершены), поэтому показан фильтр «Все задачи».',
  body:
    pair(
      'before/s06-production-desktop.png',
      'after/a01-production-dialog-desktop.png',
      'Было: отдельная вкладка «Производство», «Все задачи»',
      'Стало: окно «Производство дрипов» на «Сегодня», «Все задачи»',
    ) +
    notes([
      'Окно прокручивается внутри; на 375 px — a02.',
      'Те же задачи доступны и в едином разделе «Лоты» (s04, a12).',
      'Список: 4 лота, статус «Завершено», «Изготовление 18.12.2026», «Осталось 0 шт.», «Подробности задачи».',
    ]),
})

// 9. Пункт 2 — mobile -------------------------------------------------------
pages.push({
  kicker: 'ПУНКТ 2 · МОБИЛЬНЫЙ ВИД',
  title: 'Окна на телефоне: производство и календарь',
  lead: 'На 375 px оба окна — нижние шторки; контент прокручивается внутри, нижняя навигация остаётся под окном.',
  body:
    `<div class="mgrid four">
      ${shot('before/s03-today-calendar-mobile.png', { tag: 'before', cap: 's03 · компактный календарь на «Сегодня»' })}
      ${shot('after/s03-today-calendar-mobile.png', { tag: 'after', cap: 's03 · тот же блок; календарь открывается окном' })}
      ${shot('after/a02-production-dialog-mobile.png', { tag: 'after', cap: 'a02 · окно «Производство дрипов»' })}
      ${shot('after/a04-calendar-dialog-mobile.png', { tag: 'after', cap: 'a04 · окно «Календарь» на 375 px' })}
    </div>` +
    notes([
      'В окне производства — вкладки, «Формат» и карточки лотов; в окне календаря — «Настроить дни» и «Текущий месяц».',
      'Старый адрес календаря с датой открывает окно на нужном дне (a16).',
    ]),
})

// 10. Пункт 2 — старые ссылки ----------------------------------------------
pages.push({
  kicker: 'ПУНКТ 2 · СТАРЫЕ ССЫЛКИ',
  title: 'Старые закладки продолжают работать',
  lead: 'Адреса удалённых вкладок перенаправляют в новые окна и открывают нужный объект.',
  body:
    `<div class="ba">
      ${shot('after/a15-legacy-production-redirect-desktop.png', { tag: 'after', cap: '<code>/production?task=…</code> → «Лоты» и диалог «Задача производства»' })}
      ${shot('after/a16-legacy-calendar-redirect-desktop.png', { tag: 'after', cap: '<code>/calendar?date=2026-12-22</code> → «Сегодня» и окно «Календарь» на дне 22.12.2026' })}
    </div>` +
    notes([
      'На втором кадре два слоя модальных окон (календарь и «План на 22 декабря») — поэтому фон темнее; это светлая тема.',
      'В диалоге задачи — «План 206 шт.», «Выпущено 206 шт.», «Осталось кофе 0,0074 кг», история выпусков и «Списать остаток».',
    ]),
})

// 11. Пункт 3 — форма лота ---------------------------------------------------
pages.push({
  kicker: 'ПУНКТ 3 · РЕДАКТИРОВАНИЕ ЛОТА',
  title: '«Редактировать лот» после производства: полная форма',
  lead: 'После выпуска и стока форма больше не ограничена комментарием: доступны дата обжарки, вес, дегазация, ответственный, комментарий и распределение по назначениям. Сверху — предупреждение и факты по лоту.',
  body:
    pair(
      'before/s08-lot-edit-desktop.png',
      'after/s08-lot-edit-desktop.png',
      'Было: только комментарий и пояснение; вес, дата, дегазация, ответственный и распределение скрыты',
      'Стало: все поля, предупреждение «Лот уже участвует в производстве…» и «Факты по лоту: … выпущено 206 шт.»',
    ) +
    notes([
      '«Сохранить изменения» и низ формы — a13; на телефоне — s09 и a14.',
      'Правка меняет распределение и будущий план, но не переписывает выпуски, списания, сток и историю.',
      'В локальном наборе словарь МоегоСклада не загружен — в форме видно сообщение; поле «Товар МоегоСклада» появилось бы при загруженном словаре.',
    ]),
})

// 12. Пункт 3 — низ формы и телефон -----------------------------------------
pages.push({
  kicker: 'ПУНКТ 3 · РЕДАКТИРОВАНИЕ ЛОТА',
  title: 'Форма лота: низ формы и телефон',
  lead: '«Дробление по назначениям» и «Сохранить изменения» на месте; на 375 px форма прокручивается внутри окна.',
  body:
    `<div class="mixed">
      ${shot('after/a13-lot-edit-bottom-desktop.png', { tag: 'after', cap: 'a13 · низ формы: «Распределено 2,5 кг», «Осталось распределить 0 кг», «Сохранить изменения»', cls: 'w560' })}
      ${shot('before/s09-lot-edit-mobile.png', { tag: 'before', cap: 's09 до · только комментарий', cls: 'w150' })}
      ${shot('after/s09-lot-edit-mobile.png', { tag: 'after', cap: 's09 после · полная форма', cls: 'w150' })}
      ${shot('after/a14-lot-edit-bottom-mobile.png', { tag: 'after', cap: 'a14 · низ формы на 375 px', cls: 'w150' })}
    </div>` +
    notes([
      '«Факты по лоту: Обычный дрип · ×16: выпущено 206 шт.» — видно и на телефоне.',
      'Поля распределения: «Формат / тара», «Назначение», «Вес, кг», «Дегазация, дней», «План выпуска ≈ 206 шт.», «Комментарий к назначению».',
    ]),
})

// 13. Пункт 4 — кнопка задания ----------------------------------------------
pages.push({
  kicker: 'ПУНКТ 4 · РЕДАКТИРОВАНИЕ ЗАДАНИЯ СБОРКИ',
  title: 'У подтверждённого задания появилась кнопка «Редактировать задание»',
  lead: 'Было: только «Отчитаться», «Предупредить администратора» и «Отменить остаток». Стало: рядом — «Редактировать задание»; черновик плана тоже можно править.',
  body:
    pair(
      'before/s11-assembly-task-desktop.png',
      'after/s11-assembly-task-desktop.png',
      'Было: у подтверждённого задания 0 / 2 кнопки редактирования нет',
      'Стало: «Редактировать задание» рядом с «Отчитаться» и «Предупредить администратора»',
    ) +
    notes([
      'Диалог — a05/a06 (следующий слайд); мобильная карточка — s12.',
      'Кнопка только для администратора; для оператора её нет, серверная проверка роли — вне скриншотов.',
    ]),
})

// 14. Пункт 4 — диалог ------------------------------------------------------
pages.push({
  kicker: 'ПУНКТ 4 · РЕДАКТИРОВАНИЕ ЗАДАНИЯ СБОРКИ',
  title: '«Редактировать задание»: состав, количество, дата, сборка, комментарий',
  lead: 'Для подтверждённого задания без отчётов — предупреждение, что резерв будет освобождён и проверен заново по актуальному стоку. У черновика — «Задание ещё в черновике плана…».',
  body:
    `<div class="mixed">
      ${shot('after/a05-task-edit-dialog-desktop.png', { tag: 'after', cap: 'a05 · диалог для подтверждённого задания 0 / 2', cls: 'w560' })}
      ${shot('after/a06-task-edit-dialog-mobile.png', { tag: 'after', cap: 'a06 · он же на 375 px', cls: 'w160' })}
      ${shot('before/s12-assembly-task-mobile.png', { tag: 'before', cap: 's12 до · карточка без правки', cls: 'w150' })}
      ${shot('after/s12-assembly-task-mobile.png', { tag: 'after', cap: 's12 после · «Редактировать задание»', cls: 'w150' })}
    </div>` +
    notes([
      'Поля: «Состав», «Количество наборов», «Дата задания», «Совместная сборка», «Комментарий», «Сохранить задание».',
      'Завершённые и отменённые задания не редактируются — подсказка со ссылкой к плану; изменения пишутся в журнал, при нехватке стока — откат.',
    ]),
})

// 15. Пункт 4 — план ---------------------------------------------------------
pages.push({
  kicker: 'ПУНКТ 4 · РЕДАКТИРОВАНИЕ ЗАДАНИЯ СБОРКИ',
  title: '«Сборка → План»: черновик и подтверждение резерва — без изменений',
  lead: 'Вкладка «План» работает как раньше: доступные составы, черновик на 1 набор, «Пересчитать план» и «Подтвердить резерв». Редактирование подтверждённого задания — в «Заданиях».',
  body:
    pair(
      'before/s10-assembly-plan-desktop.png',
      'after/s10-assembly-plan-desktop.png',
      'Было: «План» с черновиком на 1 набор',
      'Стало: тот же экран; подтверждённое задание правится в «Заданиях»',
    ) +
    notes([
      'Черновик на 1 набор оставлен в тестовом наборе намеренно — чтобы показать оба состояния плана.',
      'Доступно 49 наборов (по физическому остатку 51); ограничивает «Эфиопия / Гуджи».',
    ]),
})

// 16. Пункт 5 — назначения ---------------------------------------------------
pages.push({
  kicker: 'ПУНКТ 5 · НАЗНАЧЕНИЯ',
  title: 'Назначения: бейджи стали кнопками переименования',
  lead: 'Клик по бейджу открывает «Переименовать назначение»: поле, пояснение о неизменном внутреннем ключе и счётчики затрагиваемых записей. Ключи (x16, stm, smol30…) сохраняют подбор стока и правила форматов.',
  body:
    pair(
      'before/s13-admin-purposes-desktop.png',
      'after/s13-admin-purposes-desktop.png',
      'Было: бейджи — обычные строки; только «Новое назначение» + «Добавить»',
      'Стало: бейджи — кнопки «Переименовать назначение ×…» и пояснение о внутреннем ключе',
    ) +
    notes([
      'Название хранится в справочнике: переименование меняет подписи в лотах, задачах, стоке, резервах, наборах и фильтрах — одной транзакцией и с записью в журнал.',
      'Диалог и мобильный вид — a07/a08 и s14 (следующий слайд).',
    ]),
})

// 17. Пункт 5 — диалог и mobile ---------------------------------------------
pages.push({
  kicker: 'ПУНКТ 5 · НАЗНАЧЕНИЯ',
  title: 'Диалог переименования со счётчиками и мобильный вид',
  lead: '«Будут затронуты: лотов — 4, задач производства — 4, строк стока — 4, резервов — 4; ожидаемых резервов — 0, выпусков — 4». В рамках съёмки диалог открыт и закрыт без сохранения — данные не менялись.',
  body:
    `<div class="mixed">
      ${shot('after/a07-purpose-rename-dialog-desktop.png', { tag: 'after', cap: 'a07 · диалог ×16 со счётчиками', cls: 'w560' })}
      ${shot('after/a08-purpose-rename-dialog-mobile.png', { tag: 'after', cap: 'a08 · на 375 px', cls: 'w160' })}
      ${shot('before/s14-admin-purposes-mobile.png', { tag: 'before', cap: 's14 до · «Назначения» на телефоне', cls: 'w150' })}
      ${shot('after/s14-admin-purposes-mobile.png', { tag: 'after', cap: 's14 после · бейджи-кнопки', cls: 'w150' })}
    </div>` +
    notes([
      'Внутренний ключ не меняется; новое название сразу появляется во всех связанных местах.',
      'Дубликат названия (без учёта регистра) отклоняется с понятным сообщением: переименование не объединяет разные остатки.',
    ]),
})

// 18. Пункт 6 — форма состава -----------------------------------------------
pages.push({
  kicker: 'ПУНКТ 6 · ПОИСК В СОСТАВАХ',
  title: '«Новый ручной состав»: один combobox с поиском вместо двух полей',
  lead: 'Отдельные «Поиск дрипа 1» и «Лот состава 1» заменены одним полем со списком: печатаете в нём — список фильтруется по названию и стране.',
  body:
    pair(
      'before/s15-manual-composition-desktop.png',
      'after/s15-manual-composition-desktop.png',
      'Было: отдельный поиск «Поиск дрипа 1» + выпадающий список «Лот состава 1»',
      'Стало: один combobox «Лот состава 1» (placeholder «Название или страна»); поля «Название» больше нет',
    ) +
    notes([
      'Выбор — мышью, стрелками и Enter; Escape закрывает список, не окно; после выбора фокус возвращается в поле.',
      'В списке — остаток и различимые названия одинаковых кофе; недоступные сохранённые значения остаются выбранными.',
      'На 375 px — s16 и a10; поиск и «ничего не найдено» — a09, a11.',
    ]),
})

// 19. Пункт 6 — поиск в списке ---------------------------------------------
pages.push({
  kicker: 'ПУНКТ 6 · ПОИСК В СОСТАВАХ',
  title: 'Поиск внутри списка: фильтр и «ничего не найдено»',
  lead: 'Ввод «Кол» оставляет «Колумбия / Уила · 198 шт.»; ввод «zzz» показывает «Ничего не найдено. Уточните название или страну.»',
  body:
    `<div class="ba">
      ${shot('after/a09-composition-combobox-search-desktop.png', { tag: 'after', cap: 'a09 · ввод «Кол» фильтрует список' })}
      ${shot('after/a11-composition-combobox-empty-desktop.png', { tag: 'after', cap: 'a11 · ввод «zzz» — сообщение внутри списка' })}
    </div>` +
    notes([
      'Оба кадра — «После»; до изменения это были два отдельных поля (s15).',
      'Поведение готового набора Моего склада сохранено: он уже искал внутри списка.',
    ]),
})

// 20. Пункт 6 — mobile -------------------------------------------------------
pages.push({
  kicker: 'ПУНКТ 6 · ПОИСК В СОСТАВАХ',
  title: '«Новый ручной состав» на 375 px: тот же combobox',
  lead: 'Поля «Название» нет; выбор лота — «Лот состава 1» с поиском внутри.',
  body:
    `<div class="mgrid three">
      ${shot('before/s16-manual-composition-mobile.png', { tag: 'before', cap: 's16 до: «Название» + отдельный поиск' })}
      ${shot('after/s16-manual-composition-mobile.png', { tag: 'after', cap: 's16 после: без «Названия», один combobox' })}
      ${shot('after/a10-composition-combobox-search-mobile.png', { tag: 'after', cap: 'a10: поиск «Кол» на 375 px' })}
    </div>` +
    notes([
      'На телефоне список раскрывается поверх формы; «Сохранить состав» остаётся под ним.',
      'В раскрытом списке — 4 доступных лота ×16 по 198 шт. (206 − 8 в резерве).',
    ]),
})

// 21. Пункт 7 — название по товару ------------------------------------------
pages.push({
  kicker: 'ПУНКТ 7 · НАЗВАНИЕ ПО ТОВАРУ',
  title: 'Поля «Название» больше нет — название берётся из товара Моего склада',
  lead: 'Единственный источник названия — выбранный готовый набор в Моём складе: название вычисляется при сохранении и меняется у связанных экранов вместе с товаром. У старых импортированных составов без привязки остаётся исходное имя.',
  body:
    pair(
      'before/s15-manual-composition-desktop.png',
      'after/s15-manual-composition-desktop.png',
      'Было: отдельное read-only поле «Название»',
      'Стало: поля нет; название вычислится из выбранного товара',
    ) +
    notes([
      'В локальном тестовом наборе словарь МоегоСклада не загружен: в форме видно «Словарь наборов не загружен…», привязка к товару недоступна.',
      'Поэтому на скриншоте показано удаление поля; вычисление названия из товара и его смена у связанных экранов — функциональная часть (проверяется тестами и на сервере, не скриншотом).',
      'Сохранённое имя остаётся в данных и снимках как исторический запас, но не становится снова редактируемым полем. Новый ручной состав без товара сохранить нельзя.',
    ]),
})

// 22. Пункт 8 — админпанель -------------------------------------------------
pages.push({
  kicker: 'ПУНКТ 8 · АДМИНПАНЕЛЬ',
  title: 'Админпанель: без «Демонстрационных данных» и «Сброса приложения»',
  lead: 'Обе карточки удалены целиком — вместе с кнопками и подтверждениями. Админпанель заканчивается карточкой «Google Sheets»; резервные копии, журнал и настройки работают как раньше.',
  body:
    pair(
      'before/s17-admin-bottom-desktop.png',
      'after/s17-admin-bottom-desktop.png',
      'Было: под «Google Sheets» — «Демонстрационные данные» и «Сброс приложения»',
      'Стало: админпанель заканчивается «Google Sheets»',
    ) +
    notes([
      'Операции заполнения демо-данных и сброса сохранены в коде для тестов — данные не удалялись.',
      'Профиль остался с тем же набором: 4 лота, 2 сотрудника, состав, сток, задание 0 / 2, черновик 0 / 1.',
      'Скриншоты сняты уже после миграции: назначения — кнопки (s13, a07), низ админпанели короче.',
    ]),
})

// 23. Пункт 8 — mobile -------------------------------------------------------
pages.push({
  kicker: 'ПУНКТ 8 · АДМИНПАНЕЛЬ',
  title: 'Низ админпанели на 375 px: без демо-блока и сброса',
  lead: 'На телефоне админпанель стала короче: «Назначения» и «Google Sheets» — последние карточки.',
  body:
    `<div class="mgrid two">
      ${shot('before/s18-admin-bottom-mobile.png', { tag: 'before', cap: 'Было: «Демонстрационные данные» и «Сброс приложения»' })}
      ${shot('after/s18-admin-bottom-mobile.png', { tag: 'after', cap: 'Стало: последняя карточка — «Google Sheets»' })}
    </div>` +
    notes([
      'Высота страницы админпанели на 375 px: 1836 → 1488 px; на компьютере: 1398 → 1123 px (по данным съёмки).',
      'Демо-блок и сброс удалены и на компьютере (s17); добавление назначения осталось — «Новое назначение» + «Добавить».',
    ]),
})

// 24. Тёмная тема ------------------------------------------------------------
pages.push({
  kicker: 'ТЁМНАЯ ТЕМА',
  title: 'Тёмная тема: те же экраны и состояния',
  lead: 'Три кадра «После» в тёмной теме: «Сегодня», «Лоты» и подтверждённое задание. Тема переключается кнопкой в шапке; после съёмки возвращена в светлую и проверена после перезагрузки.',
  body:
    `<div class="dgallery">
      ${shot('after/s20-today-dark.png', { tag: 'after', cap: 's20 · «Сегодня»' })}
      ${shot('after/s21-lots-dark.png', { tag: 'after', cap: 's21 · «Лоты»' })}
      ${shot('after/s22-assembly-task-dark.png', { tag: 'after', cap: 's22 · задание сборки' })}
    </div>` +
    notes([
      'Те же три экрана сняты в тёмной теме и в «Было» (before/s20–s22) — пары сохранены в папке.',
      'Все остальные кадры PDF — в светлой теме; тёмные кадры не смешиваются с ними.',
    ]),
})

// 25. Не на скриншотах -------------------------------------------------------
pages.push({
  kicker: 'НЕ НА СКРИНШОТАХ',
  title: 'Что не видно на скриншотах — и не выдаётся за скриншот',
  lead: 'Функциональные и серверные изменения ниже подтверждаются проверками, а не визуальными кадрами.',
  body: `
  <div class="cards2">
    <div class="tcard">
      <h3>Права</h3>
      <p>Редактирование лотов, заданий сборки и назначений — только администратор. Для оператора кнопок нет; на сервере роль проверяется отдельно. В локальном режиме вход администратора беспарольный.</p>
    </div>
    <div class="tcard">
      <h3>Миграция данных 8 → 9</h3>
      <p>Старая база при первом открытии новой сборки переведена на ключи назначений (×16 → x16, СТМ → stm, 30 г → smol30, 60 г → smol60 …). Проверено на профиле: схема 9, 4 лота, 2 сотрудника, состав, сток, задание 0 / 2, черновик 0 / 1 — на месте. Серверная миграция проверена на PostgreSQL (по <code>.agents/STATE.md</code>).</p>
    </div>
    <div class="tcard">
      <h3>Целостность</h3>
      <p>Переименование назначения — одна транзакция и запись в журнал; правка задания пересчитывает резервы и при нехватке откатывает всё; отчёты и факты не переписываются; при частичной сборке — новое задание на остаток.</p>
    </div>
    <div class="tcard">
      <h3>Совместимость</h3>
      <p>Старые адреса <code>/production?task=…</code> и <code>/calendar?date=…</code> работают (a15, a16). Импорт старых резервных копий переводит назначения по прежним названиям.</p>
    </div>
  </div>
  <div class="callout"><b>Проверка прав и откатов</b> — серверная и тестовая часть; в PDF она отмечена текстом, а не подменена скриншотом. Словарь МоегоСклада в локальном режиме не загружен, реальные МойСклад и Google Sheets не использовались.</div>`,
})

// 26. Проверки ---------------------------------------------------------------
pages.push({
  kicker: 'ПРОВЕРКИ',
  title: 'Что проверено при съёмке и сборке PDF',
  lead: 'Фактические проверки этапа 7; данные профиля и состояние интерфейса после съёмки.',
  body: `
  <div class="two-col">
    <div class="panel">
      <h3>Съёмка</h3>
      <ul class="list">
        <li><b>22 / 22</b> кадров «Было» и <b>38 / 38</b> «После» — размеры 1440×1000 и 375×812 совпали.</li>
        <li>Тема каждого кадра совпала с заявленной; после съёмки — <code>light</code>, проверено после перезагрузки.</li>
        <li><b>0</b> ошибок консоли, <b>0</b> тостов в кадре, <b>0</b> случаев горизонтальной прокрутки.</li>
        <li>Шрифты загружены (<code>document.fonts.status = loaded</code>); анимации дождались, снимок — вьюпорта.</li>
        <li>Все диалоги закрыты без сохранения; данные не изменились (2 штатные записи журнала — переключение темы).</li>
        <li>Отчёты: <code>data/capture-report-before.json</code>, <code>capture-report-after.json</code>.</li>
      </ul>
    </div>
    <div class="panel">
      <h3>Проект (по .agents/STATE.md)</h3>
      <ul class="list">
        <li><b>lint</b> — ок; <b>134</b> модульных теста в 15 файлах; <b>32</b> серверных; <b>build</b> и <b>build:server</b>.</li>
        <li><b>e2e:</b> локально 21 прошёл (2 серверных пропущены без <code>DRIP_SERVER_TEST_URL</code>); серверный e2e — 2 / 2 на отдельном томе.</li>
        <li><b>Серверная миграция</b> проверена на PostgreSQL: старая база переведена, снимок показал <code>schemaVersion 9</code> и ключ <code>x16</code>.</li>
        <li><b>Не запускалось:</b> реальные МойСклад и Google Sheets (только тестовые ответы); публикация и обновление сервера.</li>
      </ul>
    </div>
  </div>
  <div class="callout"><b>Сборка PDF:</b> 26 страниц 16:9 (1280×720 px), шрифты Inter / JetBrains Mono, русский текст не обрезан, скриншоты читаемы; переполнения слайдов проверяются скриптом <code>scripts/build-pdf.mjs</code>, страницы отрендерены через PDFKit для визуальной проверки.</div>`,
})

// ---------------------------------------------------------------------------
// HTML-обёртка, CSS
// ---------------------------------------------------------------------------

const DECK_CSS = `
@font-face { font-family: 'Inter'; font-weight: 100 900; src: url('${pathToFileURL(path.join(FONT_DIR, 'inter-variable.ttf')).href}') format('truetype'); }
@font-face { font-family: 'JetBrains Mono'; font-weight: 500; src: url('${pathToFileURL(path.join(FONT_DIR, 'jetbrains-mono-500.ttf')).href}') format('truetype'); }
@font-face { font-family: 'JetBrains Mono'; font-weight: 600; src: url('${pathToFileURL(path.join(FONT_DIR, 'jetbrains-mono-600.ttf')).href}') format('truetype'); }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #e5e7eb; font-family: 'Inter', -apple-system, sans-serif; color: #1f2530; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
@page { size: 1280px 720px; margin: 0; }
.slide { width: 1280px; height: 720px; position: relative; padding: 18px 30px 28px; background: #fff; overflow: hidden; page-break-after: always; break-after: page; display: flex; flex-direction: column; }
.slide:last-child { page-break-after: auto; break-after: auto; }
.s-head { display: flex; justify-content: space-between; gap: 20px; flex: 0 0 auto; }
.s-kicker { font-size: 9.5px; font-weight: 800; letter-spacing: .12em; text-transform: uppercase; color: #64748b; }
.s-head h1 { margin: 2px 0 0; font-size: 22px; line-height: 1.1; font-weight: 800; letter-spacing: -.025em; color: #18202d; }
.s-lead { margin: 4px 0 0; font-size: 12px; line-height: 1.32; color: #475569; }
.s-page { font: 600 11px 'JetBrains Mono', monospace; color: #64748b; white-space: nowrap; }
.s-body { flex: 1 1 auto; min-height: 0; margin-top: 10px; display: flex; flex-direction: column; }
.s-foot { position: absolute; left: 30px; right: 30px; bottom: 8px; display: flex; justify-content: space-between; font-size: 9px; color: #94a3b8; }

.ba { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.shot { margin: 0; min-width: 0; }
.shot img { display: block; width: 100%; height: auto; border-radius: 6px; box-shadow: 0 0 0 1px rgba(15,23,42,.08); }
.shot .tag { margin-bottom: 4px; }
.tag { display: inline-flex; align-items: center; height: 20px; padding: 0 8px; border-radius: 5px; font-size: 9.5px; font-weight: 800; letter-spacing: .06em; white-space: nowrap; }
.tag-before { background: #e2e8f0; color: #334155; }
.tag-after { background: #364763; color: #fff; }
.cap { margin: 4px 0 0; font-size: 9.5px; line-height: 1.28; color: #64748b; }
.cap code, .notes code, .cover-note code { font-family: 'JetBrains Mono', monospace; font-size: 9px; background: #eef2f7; padding: 1px 3px; border-radius: 3px; }
.notes { margin-top: 8px; font-size: 11.2px; line-height: 1.36; color: #334155; }
.notes ul { margin: 0; padding-left: 15px; }
.notes li { margin-top: 2px; }
.callout { margin-top: 10px; padding: 9px 12px; border-radius: 8px; background: #f1f5f9; font-size: 12px; line-height: 1.38; color: #334155; }
.callout code, .tcard code, .panel code, .list code { font-family: 'JetBrains Mono', monospace; font-size: 10px; background: #eef2f7; padding: 1px 3px; border-radius: 3px; }

.mgrid { display: grid; gap: 12px; justify-content: center; align-items: start; }
.mgrid.four { grid-template-columns: repeat(4, 176px); }
.mgrid.three { grid-template-columns: repeat(3, 190px); }
.mgrid.two { grid-template-columns: repeat(2, 200px); }
.dgallery { display: grid; grid-template-columns: repeat(3, 390px); gap: 14px; justify-content: center; align-items: start; }
.mixed { display: flex; gap: 12px; align-items: flex-start; justify-content: center; }
.mixed .w560 { width: 560px; flex: 0 0 560px; }
.mixed .w160 { width: 160px; flex: 0 0 160px; }
.mixed .w150 { width: 150px; flex: 0 0 150px; }

.cover-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; }
.cover-kicker { font-size: 11px; font-weight: 800; letter-spacing: .14em; text-transform: uppercase; color: #64748b; }
.cover-title { margin: 10px 0 10px; font-size: 70px; line-height: 1; font-weight: 800; letter-spacing: -.04em; color: #18202d; }
.cover-lead { margin: 0; font-size: 17px; line-height: 1.42; color: #475569; max-width: 940px; }
.cover-date { text-align: right; color: #334155; white-space: nowrap; padding-top: 6px; }
.cover-date span { display: block; font: 700 22px 'JetBrains Mono', monospace; }
.cover-date small { display: block; font: 500 10px 'JetBrains Mono', monospace; color: #64748b; margin-top: 4px; line-height: 1.4; }
.cover-two { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-top: 18px; }
.cover-card { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 12px 16px; }
.cover-card-after { background: #f3f6fb; border-color: #ccd8ea; }
.cover-card h3 { margin: 6px 0 3px; font-size: 15px; font-weight: 700; color: #1e293b; }
.cover-card p { margin: 0; font-size: 13px; line-height: 1.42; color: #475569; }
.cover-card code { font-family: 'JetBrains Mono', monospace; font-size: 10.5px; background: #eef2f7; padding: 1px 4px; border-radius: 4px; }
.toc { display: grid; grid-template-columns: 1fr 1fr; gap: 5px 22px; margin-top: 14px; }
.toc-item { display: flex; gap: 8px; align-items: baseline; font-size: 13px; line-height: 1.32; color: #334155; }
.toc-num { flex: 0 0 auto; font: 700 10px 'JetBrains Mono', monospace; color: #364763; }
.cover-note { margin-top: 12px; padding: 9px 12px; border-radius: 8px; background: #f8fafc; border: 1px dashed #cbd5e1; font-size: 12px; line-height: 1.38; color: #334155; }
.cover-stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-top: 14px; }
.cover-stats div { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 9px 14px; }
.cover-stats strong { display: block; font-size: 26px; line-height: 1.1; font-weight: 800; letter-spacing: -.02em; color: #18202d; }
.cover-stats span { font-size: 11px; color: #64748b; }
.stats-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-top: 12px; }
.stats-row div { background: #fff; border: 1px solid #e2e8f0; border-radius: 9px; padding: 8px 12px; }
.stats-row strong { display: block; font-size: 18px; font-weight: 800; color: #18202d; }
.stats-row span { font-size: 10.5px; color: #64748b; }

.two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.panel { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 13px 16px; }
.panel h3 { margin: 0 0 7px; font-size: 15.5px; font-weight: 700; color: #1e293b; }
.list { margin: 0; padding-left: 15px; font-size: 12.8px; line-height: 1.42; color: #334155; }
.list li { margin-top: 3px; }
.list li:first-child { margin-top: 0; }
.cards2 { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.tcard { border: 1px solid #e2e8f0; border-left: 4px solid #364763; border-radius: 10px; padding: 13px 16px; }
.tcard h3 { margin: 0 0 5px; font-size: 15px; font-weight: 700; color: #1e293b; }
.tcard p { margin: 0; font-size: 12.8px; line-height: 1.46; color: #475569; }
`

const TOTAL = pages.length

function renderPage(page, index) {
  const pageNo = `${index + 1} / ${TOTAL}`
  if (page.custom) {
    return `<section class="slide cover">${page.custom}<footer class="s-foot"><span>${FOOT}</span><span>${pageNo}</span></footer></section>`
  }
  return `<section class="slide">
    <header class="s-head">
      <div>
        <div class="s-kicker">${page.kicker ?? ''}</div>
        <h1>${page.title ?? ''}</h1>
        ${page.lead ? `<p class="s-lead">${page.lead}</p>` : ''}
      </div>
      <div class="s-page">${pageNo}</div>
    </header>
    <div class="s-body">${page.body ?? ''}</div>
    <footer class="s-foot"><span>${FOOT}</span><span>${pageNo}</span></footer>
  </section>`
}

const deckHtml = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Дриповщица — Было — стало — 22.12.2026</title><style>${DECK_CSS}</style></head><body>${pages.map(renderPage).join('\n')}</body></html>`
const deckPath = path.join(BUILD_DIR, 'deck.html')
fs.writeFileSync(deckPath, deckHtml)

// ---------------------------------------------------------------------------
// Chromium: загрузка, проверка переполнений, превью слайдов, PDF
// ---------------------------------------------------------------------------

const browser = await chromium.launch({ headless: true })
let exitCode = 0
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, locale: 'ru-RU' })
  const page = await context.newPage()
  await page.goto(pathToFileURL(deckPath).href, { waitUntil: 'load' })
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.all([...document.images].map((image) => image.decode().catch(() => {})))
  })
  await page.waitForTimeout(300)

  const validation = await page.evaluate(() => {
    const problems = []
    const slides = [...document.querySelectorAll('.slide')]
    const images = [...document.querySelectorAll('.slide img')]
    const broken = images.filter((image) => !image.complete || image.naturalWidth === 0)
    if (broken.length) problems.push({ type: 'broken-images', count: broken.length })
    slides.forEach((slide, index) => {
      if (slide.scrollHeight > slide.clientHeight + 1) {
        problems.push({ slide: index + 1, type: 'slide-overflow', scrollHeight: slide.scrollHeight, clientHeight: slide.clientHeight })
      }
      const slideRect = slide.getBoundingClientRect()
      for (const element of slide.querySelectorAll('*')) {
        const rect = element.getBoundingClientRect()
        if (rect.width === 0 && rect.height === 0) continue
        if (rect.right > slideRect.right + 1 || rect.bottom > slideRect.bottom + 1) {
          problems.push({ slide: index + 1, type: 'element-out', tag: element.tagName, cls: String(element.className).slice(0, 50), text: (element.textContent || '').trim().slice(0, 60) })
          break
        }
      }
      for (const element of slide.querySelectorAll('.notes, .callout, .tcard, .panel, .cover-card, .cover-note, .cap')) {
        if (element.scrollHeight > element.clientHeight + 2 && element.clientHeight > 0) {
          problems.push({ slide: index + 1, type: 'box-overflow', cls: String(element.className).slice(0, 40), text: (element.textContent || '').trim().slice(0, 50) })
        }
      }
    })
    return {
      slideCount: slides.length,
      imageCount: images.length,
      minFont: Math.min(...[...document.querySelectorAll('.slide *')].filter((el) => el.childElementCount === 0 && el.textContent.trim()).map((el) => parseFloat(getComputedStyle(el).fontSize))),
      problems,
    }
  })
  console.log('[pdf] слайдов:', validation.slideCount, '| картинок:', validation.imageCount, '| мин. шрифт:', validation.minFont, 'px')
  if (validation.problems.length) {
    console.error('[pdf] ПРОБЛЕМЫ ВЁРСТКИ:', JSON.stringify(validation.problems, null, 2))
    exitCode = 1
  } else {
    console.log('[pdf] проверка вёрстки: переполнений нет, все картинки загружены')
  }

  const slides = page.locator('.slide')
  for (let index = 0; index < validation.slideCount; index += 1) {
    await slides.nth(index).screenshot({ path: path.join(SLIDES_DIR, `slide-${String(index + 1).padStart(2, '0')}.png`) })
  }

  await page.pdf({ path: OUT_PDF, preferCSSPageSize: true, printBackground: true, margin: { top: 0, right: 0, bottom: 0, left: 0 } })
  console.log('[pdf] записан:', OUT_PDF)

  // Рендер страниц PDF через PDFKit (проверка числа страниц и визуальная сверка).
  let pdfInfo = null
  try {
    const raw = execFileSync('osascript', ['-l', 'JavaScript', path.join(SCRIPTS_DIR, 'render-pdf-pages.jxa'), OUT_PDF, PAGES_DIR], { encoding: 'utf8' })
    pdfInfo = JSON.parse(raw.trim().split('\n').at(-1))
    console.log('[pdf] PDFKit: страниц', pdfInfo.pageCount, '| размеры:', [...new Set(pdfInfo.sizes.map((s) => `${s.width}×${s.height}`))].join(', '))
    const uniqueSizes = new Set(pdfInfo.sizes.map((s) => `${s.width}×${s.height}`))
    if (pdfInfo.pageCount !== validation.slideCount) {
      console.error('[pdf] число страниц не совпало со слайдами')
      exitCode = 1
    }
    if (uniqueSizes.size !== 1) {
      console.error('[pdf] размеры страниц различаются')
      exitCode = 1
    }
  } catch (error) {
    console.error('[pdf] не удалось отрендерить страницы через PDFKit:', error.message)
    exitCode = 1
  }

  const report = {
    generatedAt: new Date().toISOString(),
    pdf: OUT_PDF,
    bytes: fs.statSync(OUT_PDF).size,
    pageSize: '1280×720 px (16:9)',
    slideCount: validation.slideCount,
    imageCount: validation.imageCount,
    minFontPx: validation.minFont,
    validation,
    pdfInfo,
    slidesDir: SLIDES_DIR,
    pagesDir: PAGES_DIR,
    deckHtml: deckPath,
    pages: pages.map((p, i) => ({ page: i + 1, kicker: p.kicker ?? 'Титул', title: p.title ?? 'Было — стало', ...(p.custom ? { title: 'Было — стало' } : {}) })),
  }
  fs.writeFileSync(path.join(ROOT, 'data', 'pdf-report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log('[pdf] отчёт: data/pdf-report.json')
} finally {
  await browser.close()
}
process.exit(exitCode)
