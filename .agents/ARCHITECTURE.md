# Архитектура «Дриповщицы»

Сверено 02.12.2026 с веткой `codex/moysklad-catalog` от `f9e48e5`.

Приложение ведёт обжаренные лоты, выпуск дрипов, складские партии и резервы, сборку наборов и отчёты по сменам.

| Путь | Назначение |
| --- | --- |
| `app/src/pages/`, `app/src/ui/` | Экраны и компоненты React на TypeScript |
| `app/src/domain/` | Типы и правила производства, сборки, стока и выработки |
| `app/src/persistence/actions.ts`, `remote.ts` | Выбор локального хранилища или серверного API |
| `app/src/persistence/db.ts`, `repository.ts`, `compositions.ts` | Хранилище Dexie/IndexedDB и операции над данными |
| `app/server/start.mjs`, `repository-api.mjs`, `repository-store.mjs` | HTTP-сервер Node.js, проверка ролей, команды приложения и серверное хранилище |
| `app/server/migrations/`, `app/compose.yaml` | Миграции PostgreSQL и локальный запуск в Docker |
| `app/server/moysklad.mjs`, `app/src/persistence/moySkladSku.ts` | Чтение справочников и складских отчётов, принятие снимков, учёт локальных отметок |
| `app/src/integrations/googleSheets.ts`, `sheetSync.ts` | Чтение опубликованных таблиц и разбор составов |

В Docker приложение открывается на `http://localhost:3001`. Учёт ведётся в PostgreSQL. В старом браузерном режиме используется IndexedDB. Настройки и команды запуска описаны в `app/README.md`.

МойСклад и опубликованные Google Sheets читаются через их API. CSV загружается в приложение как отдельный источник. Отметки проведения, ссылки на техоперации и результаты импорта сохраняются в хранилище Дриповщицы. Принятые ограничения — D-001 и D-002 в `DECISIONS.md`.

Проверки из `app`: `npm run lint`, `npm test`, `npm run test:server`, `npm run build`, `npm run build:server`. Браузерные проверки — `npm run test:e2e` и `npm run test:e2e:server`; для серверного прогона используется отдельная тестовая база.
