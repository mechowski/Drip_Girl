// Сценарии съёмки «Было — стало».
//
// Один список — один источник правды: отсюда строится scenarios.json и
// запускается съёмка (capture.mjs). У сценария есть:
//   run      — как открыть экран и что снять в режиме before (у after-only его нет);
//   runAfter — то же для режима after (если не задан, используется run;
//              null — сценарий в «После» не снимается);
//   afterOnly — кадр только для «После» (before: null в scenarios.json);
//   afterNote — короткое «Стало: …» для парного сценария.
//
// Данные для съёмки НЕ создаются здесь: они уже лежат в профиле
// /tmp/drip-shots-profile (см. prepare-data.mjs и README.md).
// Все диалоги открываются и закрываются без сохранения — данные не меняются.
import path from 'node:path'
import {
  gotoApp,
  ensureAdmin,
  ensureTheme,
  settle,
  screenshot,
  scrollToY,
  scrollElementToTop,
  scrollElementBottomToY,
  readState,
  BEFORE_DIR,
  AFTER_DIR,
} from './lib.mjs'

async function openScreen(page, route, theme = 'light') {
  // Админ-режим включаем на «Сегодня»: /admin для оператора редиректит.
  await gotoApp(page, '/today')
  await ensureAdmin(page)
  if (route !== '/today') await gotoApp(page, route)
  await ensureTheme(page, theme)
  await settle(page, { toasts: false })
}

function surfaceWithHeading(page, headingName) {
  return page
    .getByRole('heading', { name: headingName, exact: true })
    .locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " surface ")][1]')
}

function confirmedTaskCard(page) {
  return page.locator('#main-content .surface').filter({ hasText: 'Подтверждено' }).first()
}

async function saveShot(ctx) {
  const dir = ctx.mode === 'before' ? BEFORE_DIR : AFTER_DIR
  // settle() сам дожидается шрифтов/анимаций и убирает тосты, если они есть.
  await settle(ctx.page)
  return screenshot(ctx.page, path.join(dir, `${ctx.id}.png`))
}

// --- «Было»: формы старого интерфейса -------------------------------------

async function openLotEditBefore(page) {
  await page.getByRole('button', { name: 'Открыть лот Эфиопия Гуджи', exact: true }).click()
  await page.getByRole('dialog', { name: 'Эфиопия / Гуджи' }).waitFor()
  await page.getByRole('button', { name: 'Редактировать лот', exact: true }).click()
  await page.getByRole('dialog', { name: 'Редактировать лот' }).waitFor()
}

// --- «После»: помощники нового интерфейса ---------------------------------

async function openProductionDialog(page, { all = true } = {}) {
  await page.getByRole('button', { name: /^Производство дрипов/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Производство дрипов' })
  await dialog.waitFor()
  if (all) {
    // Демо-задачи завершены: на «Открытых» пусто, поэтому показываем «Все задачи».
    await dialog.getByRole('button', { name: 'Все задачи', exact: true }).click()
    await dialog.getByRole('heading', { name: 'Все лоты', exact: true }).waitFor()
  }
  await settle(page, { toasts: false })
  return dialog
}

async function openCalendarDialog(page) {
  await page.getByRole('button', { name: /^Календарь/ }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Календарь' })
  await dialog.waitFor()
  await settle(page, { toasts: false })
  return dialog
}

async function openLotEditFull(page) {
  // В новом интерфейсе «Редактировать лот» — кнопка прямо в карточке лота.
  await page.getByRole('button', { name: 'Редактировать лот Эфиопия Гуджи', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Редактировать лот' })
  await dialog.waitFor()
  await settle(page, { toasts: false })
  return dialog
}

async function openTaskEditDialog(page) {
  const card = confirmedTaskCard(page)
  await card.waitFor()
  await card.getByRole('button', { name: 'Редактировать задание', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Редактировать задание' })
  await dialog.waitFor()
  await settle(page, { toasts: false })
  return dialog
}

async function openPurposeRenameDialog(page) {
  await page.getByRole('button', { name: 'Переименовать назначение ×16', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Переименовать назначение' })
  await dialog.waitFor()
  await settle(page, { toasts: false })
  return dialog
}

async function openManualComposition(page) {
  await page.getByRole('button', { name: 'Ручной состав', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Новый ручной состав' })
  await dialog.waitFor()
  await settle(page, { toasts: false })
  return dialog
}

async function scrollModalToBottom(page) {
  await page.evaluate(() => {
    const modal = [...document.querySelectorAll('.modal[aria-modal="true"]')].at(-1)
    if (modal) modal.scrollTop = modal.scrollHeight
  })
  await page.waitForTimeout(250)
}

async function typeInLotCombobox(page, query) {
  const dialog = await openManualComposition(page)
  const combo = dialog.getByRole('combobox', { name: 'Лот состава 1' })
  await combo.click()
  await combo.fill(query)
  await page.locator('[role="listbox"]').waitFor()
  await settle(page, { toasts: false })
}

// --- Сценарии --------------------------------------------------------------

export const scenarios = [
  // ===== Парные сценарии «Было → Стало» (22) =============================
  {
    id: 's01-today-desktop',
    title: '«Сегодня»: «Производство дрипов», «Сборка наборов» и «Календарь»',
    planItem: [1, 2],
    description:
      'Главная страница «Сегодня»: блоки «Производство дрипов» и «Календарь» ведут на отдельные вкладки; видны итоги смены, подтверждённое задание сборки и черновик плана.',
    viewport: 'desktop',
    theme: 'light',
    mobilePair: 's02-today-mobile',
    related: ['s03-today-calendar-mobile', 's20-today-dark'],
    afterNote:
      'Стало: вкладок «Производство» и «Календарь» нет; заголовки блоков — кнопки, открывающие окна «Производство дрипов» и «Календарь».',
    run: async (ctx) => {
      await openScreen(ctx.page, '/today')
      await saveShot(ctx)
    },
  },
  {
    id: 's02-today-mobile',
    title: '«Сегодня» (мобильный): «Производство дрипов» и нижняя навигация',
    planItem: [1, 2],
    description:
      'Мобильный вид «Сегодня»: верх страницы с итогами смены и блоком «Производство дрипов»; внизу — навигация «Сегодня · Производство · Сток · Сборка · Ещё».',
    viewport: 'mobile',
    theme: 'light',
    mobilePair: null,
    related: ['s01-today-desktop', 's03-today-calendar-mobile'],
    afterNote: 'Стало: нижняя навигация «Сегодня · Лоты · Сток · Сборка · Ещё» — «Производство» убрано.',
    run: async (ctx) => {
      await openScreen(ctx.page, '/today')
      await saveShot(ctx)
    },
  },
  {
    id: 's03-today-calendar-mobile',
    title: '«Сегодня» (мобильный): блок «Календарь»',
    planItem: [2],
    description:
      'Продолжение мобильного «Сегодня»: блок «Календарь» с событиями 18 и 22 декабря (дегазация и задания сборки).',
    viewport: 'mobile',
    theme: 'light',
    mobilePair: null,
    related: ['s01-today-desktop', 's02-today-mobile'],
    afterNote:
      'Стало: компактный календарь остался; выбранный день открывается кнопкой «Открыть день в календаре» в окне «Календарь».',
    run: async (ctx) => {
      await openScreen(ctx.page, '/today')
      await scrollElementToTop(ctx.page, surfaceWithHeading(ctx.page, 'Календарь'), 120)
      await saveShot(ctx)
    },
  },
  {
    id: 's04-lots-desktop',
    title: '«Лоты»: журнал лотов',
    planItem: [1],
    description:
      'Раздел «Лоты»: четыре демо-лота, фильтры по назначениям (×6, ×16, ×30, СТМ, Мега, Подписка, Лимита, 30 г, 60 г), статусы «Завершено» и назначение ×16.',
    viewport: 'desktop',
    theme: 'light',
    mobilePair: 's05-lots-mobile',
    related: ['s21-lots-dark'],
    afterNote:
      'Стало: единый раздел «Лоты» — карточки лотов с назначениями, задачами производства, «Подробности задачи» и кнопкой «Редактировать лот»; добавлены вкладки «Все задачи / Открытые / Завершённые» и фильтры «Формат», «Сортировка».',
    run: async (ctx) => {
      await openScreen(ctx.page, '/')
      await saveShot(ctx)
    },
  },
  {
    id: 's05-lots-mobile',
    title: '«Лоты» (мобильный): карточки и нижняя навигация',
    planItem: [1],
    description: 'Мобильный вид «Лотов»: карточки лотов, фильтры и нижняя навигация.',
    viewport: 'mobile',
    theme: 'light',
    mobilePair: null,
    afterNote: 'Стало: единый раздел «Лотов» на 375 px — карточки с назначениями и задачами, новая нижняя навигация.',
    run: async (ctx) => {
      await openScreen(ctx.page, '/')
      await saveShot(ctx)
    },
  },
  {
    id: 's06-production-desktop',
    title: '«Производство»: отдельная вкладка, фильтр «Все задачи»',
    planItem: [1],
    description:
      'Отдельная страница «Производство» (есть в меню) с фильтром «Все задачи»: четыре демо-лота с завершёнными задачами. После доработки производство объединяется с «Лотами», а вкладка убирается.',
    viewport: 'desktop',
    theme: 'light',
    mobilePair: null,
    related: ['a01-production-dialog-desktop', 'a12-lots-tasks-desktop'],
    afterNote:
      'Стало: отдельной вкладки нет; производство открывается окном «Производство дрипов» на «Сегодня» (фильтр «Все задачи») и живёт в едином разделе «Лоты» (см. a01, a12).',
    run: async (ctx) => {
      await openScreen(ctx.page, '/production')
      await ctx.page.getByRole('button', { name: 'Все задачи', exact: true }).click()
      await ctx.page.getByRole('heading', { name: 'Все лоты', exact: true }).waitFor()
      await saveShot(ctx)
    },
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/today')
      await openProductionDialog(ctx.page)
      await saveShot(ctx)
    },
  },
  {
    id: 's07-calendar-desktop',
    title: '«Календарь»: отдельная вкладка',
    planItem: [2],
    description:
      'Отдельная страница «Календарь» с месячной сеткой, событиями 18 и 22 декабря и кнопкой «Настроить дни». После доработки календарь открывается окном из «Сегодня», вкладка убирается.',
    viewport: 'desktop',
    theme: 'light',
    mobilePair: null,
    related: ['a03-calendar-dialog-desktop'],
    afterNote:
      'Стало: отдельной вкладки нет; календарь открывается окном «Календарь» на «Сегодня» (см. a03, a04); старые ссылки /calendar?date=… открывают окно на нужном дне (a16).',
    run: async (ctx) => {
      await openScreen(ctx.page, '/calendar')
      await saveShot(ctx)
    },
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/today')
      await openCalendarDialog(ctx.page)
      await saveShot(ctx)
    },
  },
  {
    id: 's08-lot-edit-desktop',
    title: '«Редактировать лот» после производственных операций',
    planItem: [3],
    description:
      'Демо-лот «Эфиопия / Гуджи» после выпуска и стока: в форме редактирования доступен только комментарий (и привязка товара МоегоСклада при загруженном словаре); вес, дата, дегазация, ответственный и распределение по назначениям скрыты. Словарь МоегоСклада в локальном тестовом наборе не загружен.',
    viewport: 'desktop',
    theme: 'light',
    mobilePair: 's09-lot-edit-mobile',
    related: ['a13-lot-edit-bottom-desktop'],
    afterNote:
      'Стало: полная форма «Редактировать лот» после производства — дата, вес, дегазация, ответственный, комментарий и распределение по назначениям доступны; предупреждение о производстве и строка «Факты по лоту: … выпущено 206 шт.». Низ формы с «Сохранить изменения» — a13.',
    run: async (ctx) => {
      await openScreen(ctx.page, '/')
      await openLotEditBefore(ctx.page)
      await saveShot(ctx)
    },
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/')
      await openLotEditFull(ctx.page)
      await saveShot(ctx)
    },
  },
  {
    id: 's09-lot-edit-mobile',
    title: '«Редактировать лот» после операций (мобильный)',
    planItem: [3],
    description: 'То же ограничение формы на 375 px: только комментарий и пояснение о производственных операциях.',
    viewport: 'mobile',
    theme: 'light',
    mobilePair: null,
    related: ['a14-lot-edit-bottom-mobile'],
    afterNote: 'Стало: полная форма лота на 375 px с предупреждением и всеми полями; низ формы — a14.',
    run: async (ctx) => {
      await openScreen(ctx.page, '/')
      await openLotEditBefore(ctx.page)
      await saveShot(ctx)
    },
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/')
      await openLotEditFull(ctx.page)
      await saveShot(ctx)
    },
  },
  {
    id: 's10-assembly-plan-desktop',
    title: '«Сборка → План»: черновик и подтверждение резерва',
    planItem: [4],
    description:
      'Вкладка «План»: доступный состав «Восточная коллекция ×16» (49 наборов), черновик плана на 1 набор с кнопками «Пересчитать план» и «Подтвердить резерв». Подтверждённое задание на 2 набора уже есть, но в этой вкладке оно не редактируется.',
    viewport: 'desktop',
    theme: 'light',
    mobilePair: null,
    afterNote:
      'Стало: вкладка «План» без изменений — черновик на 1 набор и подтверждение резерва; правка подтверждённого задания теперь в «Заданиях» (s11, a05).',
    run: async (ctx) => {
      await openScreen(ctx.page, '/assembly')
      await ctx.page.getByRole('button', { name: 'План', exact: true }).click()
      await ctx.page.getByRole('heading', { name: 'Доступные составы', exact: true }).waitFor()
      await ctx.page.getByRole('heading', { name: /^План на / }).waitFor()
      await saveShot(ctx)
    },
  },
  {
    id: 's11-assembly-task-desktop',
    title: '«Сборка → Задания»: подтверждённое задание без отчётов',
    planItem: [4],
    description:
      'Вкладка «Задания», прокручено к подтверждённому заданию: «Восточная коллекция ×16», статус «Подтверждено», 0 / 2 набора, состав, кнопки «Отчитаться», «Предупредить администратора», «Отменить остаток». Кнопки редактирования задания нет.',
    viewport: 'desktop',
    theme: 'light',
    mobilePair: 's12-assembly-task-mobile',
    related: ['s22-assembly-task-dark', 'a05-task-edit-dialog-desktop'],
    afterNote:
      'Стало: у подтверждённого задания появилась кнопка «Редактировать задание» (рядом с «Отчитаться» и «Предупредить администратора»); диалог — a05.',
    run: async (ctx) => {
      await openScreen(ctx.page, '/assembly')
      await ctx.page.getByRole('heading', { name: 'Задания участка', exact: true }).waitFor()
      const confirmedCard = confirmedTaskCard(ctx.page)
      await confirmedCard.waitFor()
      await scrollElementBottomToY(ctx.page, confirmedCard, 990)
      await saveShot(ctx)
    },
  },
  {
    id: 's12-assembly-task-mobile',
    title: '«Сборка → Задания»: карточка подтверждённого задания (мобильный)',
    planItem: [4],
    description:
      'Мобильная карточка подтверждённого задания целиком: статус «Подтверждено», 0 / 2, состав и действия.',
    viewport: 'mobile',
    theme: 'light',
    mobilePair: null,
    related: ['a06-task-edit-dialog-mobile'],
    afterNote: 'Стало: карточка подтверждённого задания на 375 px с кнопкой «Редактировать задание».',
    run: async (ctx) => {
      await openScreen(ctx.page, '/assembly')
      await ctx.page.getByRole('heading', { name: 'Задания участка', exact: true }).waitFor()
      const confirmedCard = confirmedTaskCard(ctx.page)
      await confirmedCard.waitFor()
      await scrollElementToTop(ctx.page, confirmedCard, 150)
      await saveShot(ctx)
    },
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/assembly')
      await ctx.page.getByRole('heading', { name: 'Задания участка', exact: true }).waitFor()
      const confirmedCard = confirmedTaskCard(ctx.page)
      await confirmedCard.waitFor()
      // Карточка подросла на строку с «Редактировать задание»: 125–742 при высоте 617.
      await scrollElementBottomToY(ctx.page, confirmedCard, 742)
      await saveShot(ctx)
    },
  },
  {
    id: 's13-admin-purposes-desktop',
    title: '«Админпанель → Настройки → Назначения»',
    planItem: [5],
    description:
      'Карточка «Назначения»: девять бейджей (×6, ×16, ×30, СТМ, Мега, Подписка, Лимита, 30 г, 60 г) и поле «Новое назначение» с кнопкой «Добавить». Бейджи пока не кликабельны.',
    viewport: 'desktop',
    theme: 'light',
    mobilePair: 's14-admin-purposes-mobile',
    related: ['a07-purpose-rename-dialog-desktop'],
    afterNote:
      'Стало: бейджи назначений — кнопки «Переименовать назначение ×…», добавлено пояснение о неизменном внутреннем ключе; диалог со счётчиками — a07.',
    run: async (ctx) => {
      await openScreen(ctx.page, '/admin')
      await ctx.page.getByRole('heading', { name: 'Назначения', exact: true }).waitFor()
      await scrollToY(ctx.page, 0)
      await saveShot(ctx)
    },
  },
  {
    id: 's14-admin-purposes-mobile',
    title: '«Админпанель → Назначения» (мобильный)',
    planItem: [5],
    description: 'Карточка «Назначения» на 375 px: бейджи и поле добавления.',
    viewport: 'mobile',
    theme: 'light',
    mobilePair: null,
    related: ['a08-purpose-rename-dialog-mobile'],
    afterNote:
      'Стало: «Назначения» на 375 px — бейджи-кнопки, пояснение и поле добавления; диалог переименования — a08.',
    run: async (ctx) => {
      await openScreen(ctx.page, '/admin')
      await ctx.page.getByRole('heading', { name: 'Назначения', exact: true }).waitFor()
      await scrollElementToTop(ctx.page, surfaceWithHeading(ctx.page, 'Назначения'), 120)
      await saveShot(ctx)
    },
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/admin')
      await ctx.page.getByRole('heading', { name: 'Назначения', exact: true }).waitFor()
      // Страница стала короче: прокручиваем к последней строке форматов так,
      // чтобы сверху не обрезалась подпись, а карточка «Назначения» была целиком.
      const formatLabels = ctx.page.locator('#main-content label').filter({ hasText: 'Название формата' })
      await scrollElementToTop(ctx.page, formatLabels.last(), 64)
      await saveShot(ctx)
    },
  },
  {
    id: 's15-manual-composition-desktop',
    title: '«Новый ручной состав»: «Название» и отдельные поиск/список',
    planItem: [6, 7],
    description:
      'Форма «Новый ручной состав»: отдельное read-only поле «Название», а для лота — отдельный поиск «Поиск дрипа 1» и выпадающий список «Лот состава 1».',
    viewport: 'desktop',
    theme: 'light',
    mobilePair: 's16-manual-composition-mobile',
    related: ['a09-composition-combobox-search-desktop'],
    afterNote:
      'Стало: поля «Название» нет; выбор лота — combobox «Лот состава 1» с поиском внутри (см. a09, a11); название вычисляется из выбранного товара МоегоСклада.',
    run: async (ctx) => {
      await openScreen(ctx.page, '/compositions')
      await openManualComposition(ctx.page)
      await saveShot(ctx)
    },
  },
  {
    id: 's16-manual-composition-mobile',
    title: '«Новый ручной состав» (мобильный)',
    planItem: [6, 7],
    description: 'Та же форма на 375 px: «Название», поиск и отдельный список лота.',
    viewport: 'mobile',
    theme: 'light',
    mobilePair: null,
    related: ['a10-composition-combobox-search-mobile'],
    afterNote: 'Стало: форма на 375 px без поля «Название», с combobox «Лот состава 1» (см. a10).',
    run: async (ctx) => {
      await openScreen(ctx.page, '/compositions')
      await openManualComposition(ctx.page)
      await saveShot(ctx)
    },
  },
  {
    id: 's17-admin-bottom-desktop',
    title: '«Админпанель»: низ — «Демонстрационные данные» и «Сброс приложения»',
    planItem: [8],
    description:
      'Нижняя часть админпанели: карточки «Демонстрационные данные» (заполнить/очистить) и «Сброс приложения» (сбросить). После доработки обе карточки удаляются.',
    viewport: 'desktop',
    theme: 'light',
    mobilePair: 's18-admin-bottom-mobile',
    afterNote:
      'Стало: блоков «Демонстрационные данные» и «Сброс приложения» нет — админпанель заканчивается карточкой «Google Sheets».',
    run: async (ctx) => {
      await openScreen(ctx.page, '/admin')
      await ctx.page.getByRole('heading', { name: 'Сброс приложения', exact: true }).waitFor()
      await scrollToY(ctx.page, 99999)
      await saveShot(ctx)
    },
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/admin')
      await ctx.page.getByRole('heading', { name: 'Назначения', exact: true }).waitFor()
      await scrollToY(ctx.page, 99999)
      await saveShot(ctx)
    },
  },
  {
    id: 's18-admin-bottom-mobile',
    title: '«Админпанель»: демо-блок и сброс (мобильный)',
    planItem: [8],
    description: 'Мобильный вид нижней части админпанели: «Демонстрационные данные» и «Сброс приложения» целиком.',
    viewport: 'mobile',
    theme: 'light',
    mobilePair: null,
    afterNote: 'Стало: низ админпанели на 375 px — «Назначения» и «Google Sheets», без демо-блока и сброса.',
    run: async (ctx) => {
      await openScreen(ctx.page, '/admin')
      await ctx.page.getByRole('heading', { name: 'Сброс приложения', exact: true }).waitFor()
      await scrollToY(ctx.page, 99999)
      await saveShot(ctx)
    },
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/admin')
      await ctx.page.getByRole('heading', { name: 'Назначения', exact: true }).waitFor()
      await scrollToY(ctx.page, 99999)
      await saveShot(ctx)
    },
  },
  {
    id: 's19-more-menu-mobile',
    title: 'Мобильное меню «Ещё»',
    planItem: [1, 2],
    description:
      'Меню «Ещё»: Лоты, Календарь, Составы, Отчёты, Сотрудники, Админпанель. Нижняя навигация: Сегодня, Производство, Сток, Сборка, Ещё.',
    viewport: 'mobile',
    theme: 'light',
    mobilePair: null,
    afterNote:
      'Стало: меню «Ещё» содержит только управление — Составы, Отчёты, Сотрудники, Админпанель; «Лоты» и «Календарь» из меню убраны, в нижней навигации нет «Производства».',
    run: async (ctx) => {
      await openScreen(ctx.page, '/today')
      await ctx.page.locator('.bottom-nav').getByRole('button', { name: 'Ещё', exact: true }).click()
      await ctx.page.getByRole('dialog', { name: 'Все разделы' }).waitFor()
      await saveShot(ctx)
    },
  },
  {
    id: 's20-today-dark',
    title: '«Сегодня» в тёмной теме',
    planItem: [1, 2],
    description: 'Тот же экран «Сегодня» в тёмной теме.',
    viewport: 'desktop',
    theme: 'dark',
    mobilePair: null,
    related: ['s01-today-desktop'],
    afterNote: 'Стало: «Сегодня» в тёмной теме с новой навигацией и кнопками-заголовками.',
    run: async (ctx) => {
      await openScreen(ctx.page, '/today', 'dark')
      await saveShot(ctx)
    },
  },
  {
    id: 's21-lots-dark',
    title: '«Лоты» в тёмной теме',
    planItem: [1],
    description: 'Тот же экран «Лотов» в тёмной теме.',
    viewport: 'desktop',
    theme: 'dark',
    mobilePair: null,
    related: ['s04-lots-desktop'],
    afterNote: 'Стало: «Лоты» в тёмной теме — карточки с задачами.',
    run: async (ctx) => {
      await openScreen(ctx.page, '/', 'dark')
      await saveShot(ctx)
    },
  },
  {
    id: 's22-assembly-task-dark',
    title: '«Сборка → Задания» в тёмной теме',
    planItem: [4],
    description: 'Подтверждённое задание сборки в тёмной теме.',
    viewport: 'desktop',
    theme: 'dark',
    mobilePair: null,
    related: ['s11-assembly-task-desktop'],
    afterNote: 'Стало: подтверждённое задание в тёмной теме с кнопкой «Редактировать задание».',
    run: async (ctx) => {
      await openScreen(ctx.page, '/assembly', 'dark')
      await ctx.page.getByRole('heading', { name: 'Задания участка', exact: true }).waitFor()
      const confirmedCard = confirmedTaskCard(ctx.page)
      await confirmedCard.waitFor()
      await scrollElementBottomToY(ctx.page, confirmedCard, 990)
      await saveShot(ctx)
    },
  },

  // ===== Новые кадры «После» (after-only, before: null) =================
  {
    id: 'a01-production-dialog-desktop',
    title: 'Окно «Производство дрипов» (desktop)',
    planItem: [1, 2],
    description:
      'Заголовок-кнопка «Производство дрипов» на «Сегодня» открывает окно с производственным содержимым: вкладки «Открытые / Завершённые / Все задачи», фильтр формата и карточки лотов с задачами. Показан фильтр «Все задачи» — 4 демо-лота с завершёнными задачами; список прокручивается внутри окна.',
    viewport: 'desktop',
    theme: 'light',
    mobilePair: 'a02-production-dialog-mobile',
    related: ['s06-production-desktop'],
    afterOnly: true,
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/today')
      await openProductionDialog(ctx.page)
      await saveShot(ctx)
    },
  },
  {
    id: 'a02-production-dialog-mobile',
    title: 'Окно «Производство дрипов» (мобильный)',
    planItem: [1, 2],
    description:
      'То же окно на 375 px: вкладки, фильтр «Формат», «Все лоты 4» и карточки лотов с задачами; окно прокручивается внутри.',
    viewport: 'mobile',
    theme: 'light',
    mobilePair: null,
    related: ['a01-production-dialog-desktop'],
    afterOnly: true,
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/today')
      await openProductionDialog(ctx.page)
      await saveShot(ctx)
    },
  },
  {
    id: 'a03-calendar-dialog-desktop',
    title: 'Окно «Календарь» (desktop)',
    planItem: [2],
    description:
      'Заголовок-кнопка «Календарь» открывает полноценное окно: месяц, события 18 и 22 декабря, «Текущий месяц» и «Настроить дни» (по ней — окно «Нерабочие и рабочие дни» с исключениями и загрузкой файла).',
    viewport: 'desktop',
    theme: 'light',
    mobilePair: 'a04-calendar-dialog-mobile',
    related: ['s07-calendar-desktop'],
    afterOnly: true,
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/today')
      await openCalendarDialog(ctx.page)
      await saveShot(ctx)
    },
  },
  {
    id: 'a04-calendar-dialog-mobile',
    title: 'Окно «Календарь» (мобильный)',
    planItem: [2],
    description: 'То же окно календаря на 375 px: месяц, события 18 и 22 декабря, «Настроить дни» и «Текущий месяц».',
    viewport: 'mobile',
    theme: 'light',
    mobilePair: null,
    related: ['a03-calendar-dialog-desktop'],
    afterOnly: true,
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/today')
      await openCalendarDialog(ctx.page)
      await saveShot(ctx)
    },
  },
  {
    id: 'a05-task-edit-dialog-desktop',
    title: 'Диалог «Редактировать задание» (desktop)',
    planItem: [4],
    description:
      'У подтверждённого задания 0 / 2 — кнопка «Редактировать задание». Диалог: состав, количество наборов, дата задания, совместная сборка, комментарий и «Сохранить задание»; предупреждение «Резерв этого задания будет освобождён и проверен заново по актуальному стоку». Диалог открыт для просмотра и закрыт без сохранения.',
    viewport: 'desktop',
    theme: 'light',
    mobilePair: 'a06-task-edit-dialog-mobile',
    related: ['s11-assembly-task-desktop'],
    afterOnly: true,
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/assembly')
      await openTaskEditDialog(ctx.page)
      await saveShot(ctx)
    },
  },
  {
    id: 'a06-task-edit-dialog-mobile',
    title: 'Диалог «Редактировать задание» (мобильный)',
    planItem: [4],
    description: 'Тот же диалог на 375 px: состав, количество, дата, совместная сборка, комментарий и «Сохранить задание».',
    viewport: 'mobile',
    theme: 'light',
    mobilePair: null,
    related: ['a05-task-edit-dialog-desktop'],
    afterOnly: true,
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/assembly')
      await openTaskEditDialog(ctx.page)
      await saveShot(ctx)
    },
  },
  {
    id: 'a07-purpose-rename-dialog-desktop',
    title: 'Диалог «Переименовать назначение» (desktop)',
    planItem: [5],
    description:
      'Клик по бейджу ×16 открывает диалог: поле «Название назначения», пояснение о неизменном внутреннем ключе и счётчики «Будут затронуты: лотов — 4, задач производства — 4, строк стока — 4, резервов — 4; ожидаемых резервов — 0, выпусков — 4». Диалог закрыт без сохранения — данные не менялись.',
    viewport: 'desktop',
    theme: 'light',
    mobilePair: 'a08-purpose-rename-dialog-mobile',
    related: ['s13-admin-purposes-desktop'],
    afterOnly: true,
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/admin')
      await openPurposeRenameDialog(ctx.page)
      await saveShot(ctx)
    },
  },
  {
    id: 'a08-purpose-rename-dialog-mobile',
    title: 'Диалог «Переименовать назначение» (мобильный)',
    planItem: [5],
    description:
      'Тот же диалог на 375 px: название, пояснение и счётчики «Будут затронуты» (лотов 4, задач 4, стока 4, резервов 4, выпусков 4). Закрыт без сохранения.',
    viewport: 'mobile',
    theme: 'light',
    mobilePair: null,
    related: ['a07-purpose-rename-dialog-desktop'],
    afterOnly: true,
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/admin')
      await openPurposeRenameDialog(ctx.page)
      await saveShot(ctx)
    },
  },
  {
    id: 'a09-composition-combobox-search-desktop',
    title: 'Combobox лота в составе: поиск (desktop)',
    planItem: [6, 7],
    description:
      'В «Новом ручном составе» выбор лота — combobox «Лот состава 1» с поиском внутри: ввод «Кол» оставляет в списке только «Колумбия / Уила · 198 шт.». Отдельного поиска рядом больше нет.',
    viewport: 'desktop',
    theme: 'light',
    mobilePair: 'a10-composition-combobox-search-mobile',
    related: ['s15-manual-composition-desktop', 'a11-composition-combobox-empty-desktop'],
    afterOnly: true,
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/compositions')
      await typeInLotCombobox(ctx.page, 'Кол')
      await saveShot(ctx)
    },
  },
  {
    id: 'a10-composition-combobox-search-mobile',
    title: 'Combobox лота в составе: поиск (мобильный)',
    planItem: [6, 7],
    description: 'То же на 375 px: ввод «Кол» в combobox «Лот состава 1» оставляет одну опцию «Колумбия / Уила · 198 шт.».',
    viewport: 'mobile',
    theme: 'light',
    mobilePair: null,
    related: ['a09-composition-combobox-search-desktop'],
    afterOnly: true,
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/compositions')
      await typeInLotCombobox(ctx.page, 'Кол')
      await saveShot(ctx)
    },
  },
  {
    id: 'a11-composition-combobox-empty-desktop',
    title: 'Combobox лота в составе: «ничего не найдено»',
    planItem: [6],
    description:
      'Ввод «zzz» в combobox «Лот состава 1» показывает внутри списка сообщение «Ничего не найдено. Уточните название или страну.».',
    viewport: 'desktop',
    theme: 'light',
    mobilePair: null,
    related: ['a09-composition-combobox-search-desktop'],
    afterOnly: true,
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/compositions')
      await typeInLotCombobox(ctx.page, 'zzz')
      await ctx.page.locator('[role="listbox"] [role="status"]').waitFor()
      await saveShot(ctx)
    },
  },
  {
    id: 'a12-lots-tasks-desktop',
    title: 'Единый раздел «Лоты»: карточки с задачами производства',
    planItem: [1],
    description:
      'Прокрутка единого раздела «Лоты»: лоты «Бразилия / Серрадо», «Колумбия / Уила» и «Эфиопия / Гуджи» с назначением ×16, задачей производства, статусом «Завершено», датой изготовления, остатком и «Подробности задачи».',
    viewport: 'desktop',
    theme: 'light',
    mobilePair: null,
    related: ['s04-lots-desktop', 's06-production-desktop'],
    afterOnly: true,
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/')
      const panels = ctx.page.locator('.lot-panel')
      await panels.first().waitFor()
      await scrollElementToTop(ctx.page, panels.nth(1), 120)
      await saveShot(ctx)
    },
  },
  {
    id: 'a13-lot-edit-bottom-desktop',
    title: 'Полная форма лота: низ формы и «Сохранить изменения»',
    planItem: [3],
    description:
      'Прокрученное окно «Редактировать лот»: «Дробление по назначениям» (формат, назначение ×16, вес 2.5, дегазация), «Распределено 2,5 кг», «Осталось распределить 0 кг», кнопки «Отмена» и «Сохранить изменения».',
    viewport: 'desktop',
    theme: 'light',
    mobilePair: 'a14-lot-edit-bottom-mobile',
    related: ['s08-lot-edit-desktop'],
    afterOnly: true,
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/')
      await openLotEditFull(ctx.page)
      await scrollModalToBottom(ctx.page)
      await saveShot(ctx)
    },
  },
  {
    id: 'a14-lot-edit-bottom-mobile',
    title: 'Полная форма лота: низ формы (мобильный)',
    planItem: [3],
    description: 'Низ полной формы лота на 375 px: распределение по назначениям и кнопки «Отмена» / «Сохранить изменения».',
    viewport: 'mobile',
    theme: 'light',
    mobilePair: null,
    related: ['s09-lot-edit-mobile'],
    afterOnly: true,
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/')
      await openLotEditFull(ctx.page)
      await scrollModalToBottom(ctx.page)
      await saveShot(ctx)
    },
  },
  {
    id: 'a15-legacy-production-redirect-desktop',
    title: 'Старый адрес /production?task=… → задача в «Лотах»',
    planItem: [1],
    description:
      'Старая ссылка на производство с task= открывает «Лоты» и диалог «Задача производства» для задачи лота «Эфиопия / Гуджи» — закладки продолжают работать.',
    viewport: 'desktop',
    theme: 'light',
    mobilePair: null,
    related: ['s06-production-desktop', 'a01-production-dialog-desktop'],
    afterOnly: true,
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/today')
      const state = await readState(ctx.page)
      const taskId = state.productionTasks.find((task) => task.status === 'completed')?.id ?? state.productionTasks[0].id
      await gotoApp(ctx.page, `/production?task=${encodeURIComponent(taskId)}`)
      await ctx.page.getByRole('dialog', { name: 'Задача производства' }).waitFor()
      await settle(ctx.page, { toasts: false })
      await saveShot(ctx)
    },
  },
  {
    id: 'a16-legacy-calendar-redirect-desktop',
    title: 'Старый адрес /calendar?date=2026-12-22 → окно календаря на дне',
    planItem: [2],
    description:
      'Старая ссылка на календарь с датой открывает «Сегодня» и окно «Календарь» на выбранном дне 22.12.2026 — закладки продолжают работать.',
    viewport: 'desktop',
    theme: 'light',
    mobilePair: null,
    related: ['s07-calendar-desktop', 'a03-calendar-dialog-desktop'],
    afterOnly: true,
    runAfter: async (ctx) => {
      await openScreen(ctx.page, '/today')
      await gotoApp(ctx.page, '/calendar?date=2026-12-22')
      await ctx.page.getByRole('dialog', { name: 'Календарь' }).waitFor()
      await settle(ctx.page, { toasts: false })
      await saveShot(ctx)
    },
  },
]

/** Публичный манифест scenarios.json — без функций и внутренних пометок. */
export function buildManifest() {
  return scenarios.map((scenario) => ({
    id: scenario.id,
    title: scenario.title,
    planItem: scenario.planItem,
    description: scenario.description,
    viewport: scenario.viewport,
    theme: scenario.theme,
    before: scenario.afterOnly ? null : `before/${scenario.id}.png`,
    after: `after/${scenario.id}.png`,
    mobilePair: scenario.mobilePair ?? null,
    ...(scenario.afterOnly ? { afterOnly: true } : {}),
    ...(scenario.related ? { related: scenario.related } : {}),
    ...(scenario.afterNote ? { afterNote: scenario.afterNote } : {}),
  }))
}
