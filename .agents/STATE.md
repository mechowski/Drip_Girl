# Состояние «Дриповщицы»

## Снимок

- Дата: 24.12.2026. Ветка `feat/smol-semi-finished-split` (не основная), коммит реализации **`4990d8b`** (`feat: привязать составы к товарам МС вместо лота на стоке`); он выложен на сервер 24.12.2026. Запись обновлена docs-коммитом поверх `4990d8b`; ветка не запушена в `origin` (это отдельное действие).
- План `plans/2026-12-24-moySklad-composition-matching.md` согласован пользователем, реализован и выложен. Аудит `audit/2026-12-24-current-state-compositions/README.md` — историческое описание исходных расхождений.

## Что реализовано в `4990d8b`

- `src/domain/moySkladMatching.ts`: чистый автоподбор товаров МС (регистр, `ё/е`, пунктуация/пробелы; активные, не исключённые товары нужной категории; лучший уровень; `unique`/`ambiguous`/`none`). Набор — `sets`, позиция — `drips`; для `smol30`/`smol60` — `smols`, если такие товары есть в словаре, иначе `drips`.
- Автоподбор при импорте/предпросмотре, фоновом обновлении и `updateSettings`; ручной выбор и `authoritativeLinks` не перетираются. Состав без товара сохраняется, но `createAssemblyPlan`/`confirmAssemblyPlan`/`updateAssemblyTask` требуют `moySkladProductId` у набора и каждой позиции без демо-исключений.
- Карточка/редактор состава: выбор товара МС, кандидаты при неоднозначности (клавиатура), поиск среди всех товаров; `linkMoySkladComposition` принимает и позиции ручных составов; выбранный товар пишет `country='МойСклад'`, `coffeeName=product.name`. «Лот на стоке» и локальный лот из составов убраны.
- Из новых записей убран `inventoryLotId`; `saveAlias`/`resolveCoffeeAlias` и их команды удалены, `aliases` и старые записи остаются в базе/бэкапах.
- Схема данных **12**: `migrateCompositionLinks` переносит `inventoryLotId` позиции в товар из лота/автоподбора, чистит поле в составах; активным заданиям дописывает товар в `compositionSnapshot`, сохраняя исторические снимки и `inventoryLotId`. Работает при Dexie-апгрейде, старте сервера (`migrateStoredData`) и импорте старых копий; идемпотентно, SQL-миграция не нужна.
- Сток сборки: локальные партии + виртуальные `moySkladSkuPool`, поиск только по `moySkladProductId`, FIFO без приоритета лота; старая неоднозначность по названию убрана. `expectedOutput`/`shiftReport` на товаре МС с фолбэком по названию только для старых позиций без id и однозначном ожидаемом товаре.
- Локальное производство, выпуски, дегазация, Б/У, списания/корректировки/переназначения локального стока, отчёты и экраны сохранены. `seedDemoData` добавляет демо-товары в локальный словарь и привязывает к ним лоты/позиции/демо-состав; `clearDemoData` настройки не трогает.
- Документация и память: `app/README.md`, `app/AI_HANDOFF.md`, `AGENTS.md`, `.agents/ARCHITECTURE.md`, `DECISIONS.md` (D-009), `TASKS.md` (DG-003). `.env.example` не менялся.

## Проверки реализации

- `npm run lint` — ок; `npm run build` — ок; `npm run build:server` — ок.
- `npm test` — **21 файл, 190 passed** (`moySkladMatching`, `compositionMigration`, `compositionLinks`, `catalogBinding`, `sheets` и др.).
- `npm run test:server` — **35 passed**, 0 failed.
- `npm run test:e2e` — **46 passed, 2 skipped, 0 failed** (skipped — только `server-storage` без отдельной тестовой PostgreSQL/`DRIP_SERVER_TEST_URL`). В браузере пройдены ручной состав из товара МС с локальным выпуском, CSV-неоднозначность, выбор кандидата с клавиатуры, сохранение привязки после reload, 1440/375 px, обе темы, без горизонтального скролла; прежние производство/сборка/отчёты зелёные.
- `npm run test:e2e:server` не запускался (нужна отдельная PostgreSQL). Реальные запросы к API МС в ходе проверок не выполнялись.

## Выкладка 24.12.2026 (`4990d8b`)

- Сервер `/opt/drip-girl` (git на сервере нет): собран `git archive 4990d8b` → `/root/drip-girl-release-4990d8b.tar.gz` (24 МиБ, `sha256 b9190c76…c5ec`), распакован поверх `/opt/drip-girl`. Сохранены `app/.env` (`e603c6e9…`) и `app/compose.override.yaml` (`ab97e4a8…`), контрольные суммы и ключевые файлы совпали с локальными.
- Бэкапы до выкладки в `/root`: `drip-girl-before-4990d8b-dir` (прежний каталог), `drip-girl-before-4990d8b.tar.gz` (460 записей), `drip-girl-before-4990d8b.dump` (PostgreSQL `pg_dump -Fc`, 84K, `pg_restore --list` читает 24 таблицы данных). Baseline-агрегаты БД сняты до обновления; офлайн-прогон `migrateCompositionLinks` на копии этих данных предсказал единственное изменение — набор «Ферментация №6» получит товар.
- Порядок: `docker compose build app` → `docker compose up -d --wait db` → `docker compose run --rm migrate` («Новых миграций нет, схема на версии 2») → `docker compose up -d --wait app`. Новый образ `sha256:ac5f0536…`; контейнеры `drip-girl-app-1` и `drip-girl-db-1` — healthy.
- Проверки после запуска: внутренний и публичный (`https://drip.sbmrk.ru/api/health`) — `{"status":"ok","database":"up","ready":true,"schemaVersion":2}`; публичная страница отдаёт `assets/index-D7po8XH3.js` и `assets/index-DTaaXMtV.css` (совпадают со свежей сборкой), в публичном `CompositionsPage-B9wLWzpc.js` есть новые строки интерфейса.
- Миграция данных на рабочей БД: `settings.schemaVersion` `11 → 12`; счётчики строк всех 24 таблиц до/после совпадают; `importedSetProduct` `4 → 5` (единственный изменённый набор — «Ферментация №6»; «Дрипы ×30 №25» и одна позиция «Ферментации №6» остались без однозначного кандидата), `manualSetProduct=2`, `manualItemsWithProduct=9/9`, `importedItemsWithProduct=22/23`, активные задания: товар у 2/2, позиции 9/9, `inventoryLotId` в составах 0, `aliases=0`. Данные не удалялись и не пересоздавались.

## Следующий шаг и ожидания

- Выкладка завершена; пользователь принимает изменения. Ветка не запушена в `origin`; пуш/PR — только отдельным подтверждением.
- При необходимости отката: исходники — `/root/drip-girl-before-4990d8b-dir` или `.tar.gz`, БД — `/root/drip-girl-before-4990d8b.dump`; порядок восстановления — README/прошлая процедура, выполнять только по явному запросу.
- Реальные запросы к API МС — только чтение; записывающих действий в МС и удаления старых данных/`aliases` не было.
- В локальном дереве остаются посторонние неотслеживаемые файлы (`.DS_Store`, старые аудиты/концепты) — не трогать.
