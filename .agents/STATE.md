# Состояние «Дриповщицы»

## Снимок

- Дата: 23.12.2026 (обновлено после задачи про СМОЛ и теги). Текущая рабочая ветка `feat/manual-smol-tags` от `5d0e2cd` (`codex/drip-plan-2026-12-22`), локальный коммит задачи сделан в ней; не пушилась, на сервер не выкладывалась, `main` и `codex/drip-plan-2026-12-22` не менялись. Ветка `codex/drip-plan-2026-12-22` ранее запушена (`b2c2f0b`) и выложена на сервер 23.12.2026.
- Текущая задача (выполнена): во вкладку «Ручной состав» добавлены виды **Смол ×6** (`smol6`: 1 лот, 6 шт., выбор формата СМОЛ 30/60 г, набор МС) и **Смол ассорти ×6** (`smolAssorti6`: многострочные позиции СМОЛ 30/60 г, сумма строго 6, счётчик пакетов, набор МС). Единые подписи видов составов через `compositionKindLabel` из `settings.purposes` и `settings.formats` (переименование `limit` в «Лимитка» через админку теперь меняет подпись и в составах, и в сборке, и в выработке). Решение — D-005 в `.agents/DECISIONS.md`, файлы: `src/domain/{types,compositions,calculations}.ts`, `src/persistence/backupSchema.ts`, `src/pages/{CompositionsPage,AssemblyPage}.tsx`, `src/ui/ProductivityReport.tsx`, тесты `src/tests/smol-compositions.test.ts` и `e2e/smol-manual-compositions.spec.ts`, `app/README.md`.
- Проверки задачи (23.12.2026): `npm run lint` — ок; `npm test` — 139 тестов в 16 файлах; `npm run test:server` — 32; `npm run build` и `npm run build:server` — ок. Полный локальный e2e (изолированный порт 4181 и `outputDir=/tmp/drip-pw-out`, т.к. в `app/` параллельно шёл другой прогон Playwright и затирал `test-results`): 23 passed, 2 skipped (серверные `server-storage.spec.ts` без `DRIP_SERVER_TEST_URL`). Не запускалось: `npm run test:e2e:server` на PostgreSQL — демон Docker на Mac не запущен (`docker.sock` отсутствует). Живая проверка в Chromium на `vite preview`: desktop/375 px, светлая/тёмная темы, без overflow, ошибок консоли и HTTP 4xx/5xx; скриншоты в `/tmp/drip-smol-shots/`.
- Локальный Vite на `http://127.0.0.1:3000` — IndexedDB. Для серверной приёмки поднимался отдельный Docker-том `drip-girl-e2e-pgdata` (контейнеры `drip-girl-db-1`, `drip-girl-app-1`, `http://localhost:3001`, `DRIP_PASSWORDLESS_ROLES=1`); основной том `drip-girl-pgdata` не трогали.
- Посторонние `design-concepts-2026-12-22/` и `.DS_Store` в коммиты не включены.
- Исходный снимок до правок: HEAD `a3dc41d`; базовые проверки были зелёными (lint, 114 модульных, 32 серверных, build, build:server).

## Публикация 23.12.2026

- Ветка `codex/drip-plan-2026-12-22` (`b2c2f0b`) отправлена в origin (`git push -u origin …`); `main` не менялся (как и при прошлой публикации).
- Сервер `/opt/drip-girl`: файлы обновлены из `git archive b2c2f0b` (включая `plans/`, `audit/2026-12-22-bylo-stalo/`, PDF, `.agents/STATE.md`); `app/.env` и `compose.override.yaml` не тронуты; старый `Design.md` на сервере остался (не удалял).
- Перед выкладкой: дамп БД `/root/drip-girl-before-drip-plan-2026-12-23.dump` (pg_dump -Fc), тег образа `drip-girl-app:before-drip-plan-2026-12-23` (`60138a0c820f`).
- Сборка: `docker compose build app` → образ `drip-girl-app:local` `49833956d336`; `docker compose up -d app --wait` → healthy. Все 24 файла `dist` совпали с локальной сборкой по SHA-256.
- Проверки после: `/api/health` локально и `https://drip.sbmrk.ru/api/health` — ok, БД up, SQL-схема 2; данные `schemaVersion` 8→9 (purposes — `{key,name}`, назначения в записях — ключи: allocations x6 — 1, production_tasks x6 — 1, inventory moysklad-stock — 6), лотов 1; строка «Переименовать назначение» есть в отдаваемом чанке; логи без ошибок (сервер пишет в лог только ошибки).
- Откат: `docker tag drip-girl-app:before-drip-plan-2026-12-23 drip-girl-app:local && docker compose up -d app` (файлы — из архива, БД — из дампа).

## Что сделано (этапы 0–7 плана)

- **Назначения.** `settings.purposes` — справочник `{ key, name }` (`PurposeDefinition`). Стандартные ключи: `x6, x16, x30, stm, mega, subscription, limit, smol30, smol60`; пользовательские — `custom-…`. Записи (allocations, productionTasks, inventory, expectedReservations, productionEntries.purposeQuantities, inventoryTransactions, dailyReports) и правила (`isPrivateLabel`, `purposesForFormat`, `assemblyPurposes`) переведены на ключи; подписи — `purposeName` из `src/domain/purposes.ts`. Переименование по клику в админпанели (`renamePurpose`), счётчики затронутых записей, запрет объединения, журнал; добавление — `addPurpose`; серверные команды только администратору.
- **Миграции.** Dexie v9 в `src/persistence/db.ts`; `migrateLegacyPurposes` для старых копий (`prepareBackup`); серверная `migrateStoredData` при старте (`src/persistence/migrations.ts`, вызов в `server/start.mjs`); `moySkladKey` пересобирается; старая конфигурация Моего склада сопоставляется по названию.
- **Лот.** `updateLot` разрешает полную правку после производства. Проверки: план не ниже изготовленного, вес не ниже израсходованного кофе, нельзя убрать задачу с фактами или ожидаемым резервом, ожидаемые резервы пересчитываются. Факты, сток и история не меняются; ошибки показываются в форме и ничего не меняют.
- **Сборка.** `updateAssemblyTask` (только админ): черновик; подтверждённое без отчётов (освобождение → проверка → резерв, подтверждения moves/expected); с отчётами (закрытие остатка → новое задание на несобранное). UI в `AssemblyPage`: «Редактировать задание», предпросмотр подтверждений, запрет для завершённых/отменённых.
- **Составы.** Общий `src/ui/Combobox.tsx` (поиск по названию/стране, клавиатура, Escape, пусто/недоступный сохранённый лот/остаток/МойСклад); поля «Название» нет; название из товара в `persistence/compositions.ts`; привязка/словарь обновляют названия заданий.
- **Единый раздел и попапы.** `LotsPage` + `ProductionWork` (карточки лотов с задачами, фильтры назначения/сортировки/состояния/готовности/формата). «Производство» и «Календарь» убраны из меню; блоки на «Сегодня» открывают окна (`ProductionContent`, `CalendarContent`); `/production` → `/?task=…`, `/calendar` → `/today?calendar=…`; `/?task=…` открывает задание.
- **Админпанель.** Демо-блок и сброс убраны; e2e наполняет базу `window.__dripTestHelpers` (`src/testing/localTestHelpers.ts`, `e2e/seed.ts`). `seedDemoData`/`clearDemoData`/`resetServerData` в коде остались.
- **Документация.** README, AI_HANDOFF, план (статус и чек-лист), этот файл.

## Проверки (22.12.2026)

- `npm run lint` — ок; `npm test` — 134 теста в 15 файлах; `npm run test:server` — 32; `npm run build`; `npm run build:server`.
- Локальный e2e: 21 прошёл, 2 серверных пропущены без `DRIP_SERVER_TEST_URL` (один флейк `moysklad-stock` по 5-секундному таймауту загрузки исправлен: таймаут 20 с, точечный прогон прошёл). Серверный e2e: 2/2 на отдельном томе (`DRIP_SERVER_TEST_URL=http://localhost:3001`). Образ пересобран `DOCKER_BUILDKIT=0` (buildx упирался в песочницу).
- Серверная миграция проверена на реальной PostgreSQL: тестовая БД переведена в старые названия и `schemaVersion 8`, контейнер перезапущен; `/api/repository/snapshot` показал `schemaVersion 9` и ключ `x16` в allocations, productionTasks, inventory, productionEntries и dailyReports.
- Скриншоты и PDF: `audit/2026-12-22-bylo-stalo/` — 22 кадра «Было», 38 «После» (22 парных + 16 after-only: окна, диалоги, combobox, старые адреса), скрипты съёмки/сборки; `audit/2026-12-22-было-стало.pdf` — 26 страниц 16:9, 56 изображений, проверено: 0 проблем вёрстки. Профиль `/tmp/drip-shots-profile` (данные мигрированы 8→9), origin `http://127.0.0.1:4174`.
- Не запускалось: реальные МойСклад/Google Sheets (только тестовые ответы); публикация и обновление сервера.

## Открытые вопросы

- DG-002 (права на отдельные действия), пункт 03 UX-аудита «Сегодня», дизайн-система концептов, перенос рецептур — как раньше.
- Остаточные риски аудита (Low) без изменений: длина текстов `warnAdmin`/`reportAssembly`, TTL `operation_receipts`, `DRIP_PASSWORDLESS_ROLES=1` только на localhost.

## Следующий шаг

- Пересмотреть PDF «Было — стало»; при необходимости переснять кадры скриптами `audit/2026-12-22-bylo-stalo/scripts/` на том же профиле и origin `http://127.0.0.1:4174`. Изменения опубликованы 23.12.2026 (ветка в origin, сервер обновлён).
