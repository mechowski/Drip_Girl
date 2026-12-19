(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const screens = $$('.screen[data-view]');
  const navLinks = $$('.nav-link[data-screen], .bottom-nav a[data-screen], .sheet-item[data-screen]');
  const screenTitles = { today: 'Сегодня', lots: 'Лоты', production: 'Производство', inventory: 'Сток', assembly: 'Сборка', reports: 'Отчёты' };
  const mobileMain = new Set(['today', 'production', 'inventory', 'assembly']);
  const mobileMenu = $('#mobileMenu');
  const moreBtn = $('#moreBtn');
  const manageBtn = $('#manageBtn');
  const manageMenu = $('#manageMenu');
  const toast = $('#toast');
  let toastTimer;

  const showToast = (text) => {
    toast.textContent = text || 'Демо-концепт: действие не подключено';
    toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 3000);
  };

  const setManageOpen = (open) => {
    if (!manageBtn || !manageMenu) return;
    manageMenu.hidden = !open;
    manageBtn.setAttribute('aria-expanded', String(open));
  };

  const closeMenuDialog = () => {
    if (mobileMenu?.open) mobileMenu.close();
  };

  const go = (id, options = {}) => {
    const targetId = screenTitles[id] ? id : 'today';
    let activeScreen = screens.find((screen) => screen.dataset.view === targetId);
    screens.forEach((screen) => { screen.hidden = screen !== activeScreen; });

    navLinks.forEach((link) => {
      const on = link.dataset.screen === targetId;
      link.classList.toggle('is-active', on);
      if (on) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    if (moreBtn) moreBtn.classList.toggle('is-active', !mobileMain.has(targetId));

    setManageOpen(false);
    closeMenuDialog();
    document.title = `${screenTitles[targetId]} — Дриповщица · концепт`;
    if (options.push !== false && location.hash !== `#${targetId}`) history.replaceState(null, '', `#${targetId}`);

    const heading = activeScreen.querySelector('h1');
    const scrollTarget = options.scrollTo ? document.getElementById(options.scrollTo) : null;
    if (scrollTarget) {
      scrollTarget.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    } else {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    }
    if (options.moveFocus && heading) {
      heading.setAttribute('tabindex', '-1');
      heading.focus({ preventScroll: true });
    }
  };

  if (manageBtn) {
    manageBtn.addEventListener('click', () => setManageOpen(manageMenu.hidden));
    document.addEventListener('click', (event) => {
      if (manageMenu.hidden) return;
      if (manageMenu.contains(event.target) || manageBtn.contains(event.target)) return;
      setManageOpen(false);
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !manageMenu.hidden) {
        setManageOpen(false);
        manageBtn.focus();
      }
    });
  }

  // Tabs
  $$('[data-tabs]').forEach((root) => {
    const tabs = $$('[role="tab"]', root);
    const panels = tabs.map((tab) => document.getElementById(tab.getAttribute('aria-controls')));
    const select = (tab, moveFocus) => {
      tabs.forEach((item, index) => {
        const on = item === tab;
        item.setAttribute('aria-selected', String(on));
        item.tabIndex = on ? 0 : -1;
        if (panels[index]) panels[index].hidden = !on;
      });
      if (moveFocus) tab.focus();
    };
    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => select(tab, false));
      tab.addEventListener('keydown', (event) => {
        const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End'];
        if (!keys.includes(event.key)) return;
        event.preventDefault();
        let next = index;
        if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
        if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
        if (event.key === 'Home') next = 0;
        if (event.key === 'End') next = tabs.length - 1;
        select(tabs[next], true);
      });
    });
  });

  // Lots: filters, search, sorting
  const lotRows = $$('#lotsTable tbody tr');
  const lotFilterButtons = $$('[data-lot-filter] .filter-item');
  const lotPanel = $('#lotsTable')?.closest('.panel');
  const lotsSearch = lotPanel ? $('.table-search', lotPanel) : null;
  const lotsEmpty = $('#lotsEmpty');
  const lotsCount = $('#lotsCount');
  const lotSort = $('#lotSort');
  let activePurpose = 'all';

  const applyLotFilter = () => {
    const query = (lotsSearch?.value || '').trim().toLowerCase();
    let visible = 0;
    lotRows.forEach((row) => {
      const purposes = (row.dataset.purposes || '').split(' ');
      const matchesPurpose = activePurpose === 'all' || purposes.includes(activePurpose);
      const matchesQuery = !query || (row.dataset.search || '').toLowerCase().includes(query);
      row.hidden = !(matchesPurpose && matchesQuery);
      if (!row.hidden) visible++;
    });
    if (lotsEmpty) lotsEmpty.hidden = visible !== 0;
    if (lotsCount) lotsCount.textContent = `Показано ${visible} из ${lotRows.length} лотов`;
  };

  lotFilterButtons.forEach((button) => {
    button.addEventListener('click', () => {
      activePurpose = button.dataset.purpose || 'all';
      lotFilterButtons.forEach((item) => {
        const on = item === button;
        item.classList.toggle('is-active', on);
        item.setAttribute('aria-pressed', String(on));
      });
      applyLotFilter();
    });
  });
  lotsSearch?.addEventListener('input', applyLotFilter);
  lotSort?.addEventListener('change', () => {
    const tbody = $('#lotsTable tbody');
    const sorted = [...lotRows].sort((a, b) => {
      if (lotSort.value === 'weight') return Number(b.dataset.weight) - Number(a.dataset.weight);
      return Number(a.dataset.order) - Number(b.dataset.order);
    });
    sorted.forEach((row) => tbody.append(row));
  });

  // Other table search fields (stock, etc.)
  $$('.table-search').forEach((input) => {
    const panel = input.closest('.panel');
    if (!panel || panel.querySelector('#lotsTable')) return;
    const rows = $$('tbody tr', panel);
    const empty = panel.querySelector('.empty-msg');
    input.addEventListener('input', () => {
      const query = input.value.trim().toLowerCase();
      let visible = 0;
      rows.forEach((row) => {
        const show = !query || (row.dataset.search || '').toLowerCase().includes(query);
        row.hidden = !show;
        if (show) visible++;
      });
      if (empty) empty.hidden = visible !== 0;
    });
  });

  // Dialogs
  const produceDialog = $('#produceDialog');
  const closeShiftDialog = $('#closeShiftDialog');
  const produceLot = $('#produceLot');
  const produceMeta = $('#produceMeta');
  const produceQty = $('#produceQty');
  const produceNote = $('#produceNote');

  const updateProduceNote = () => {
    if (!produceNote || !produceDialog) return;
    const plan = Number(produceDialog.dataset.plan || 0);
    const produced = Number(produceDialog.dataset.produced || 0);
    const qty = Number(String(produceQty.value).replace(',', '.'));
    const rest = Math.max(0, plan - produced - (Number.isFinite(qty) ? qty : 0));
    produceNote.textContent = Number.isFinite(qty) && qty > 0
      ? `После проведения: приход на сток ${String(qty).replace('.', ',')} шт. в цех, остаток задачи ${rest} шт.`
      : 'Укажите количество выпущенных дрипов.';
  };

  const openProduce = (button) => {
    const data = button.dataset;
    const lot = data.taskLot || 'Эфиопия / Гуджи';
    const format = data.taskFormat || 'Обычный дрип · ×16';
    const plan = data.taskPlan || '48';
    const produced = data.taskProduced || '8';
    const remain = data.taskRemain || '40';
    produceDialog.dataset.plan = plan;
    produceDialog.dataset.produced = produced;
    produceLot.textContent = lot;
    produceMeta.textContent = `${format} · план ${plan} шт. · выпущено ${produced} шт.`;
    produceQty.value = remain;
    updateProduceNote();
    produceDialog.showModal();
  };
  produceQty?.addEventListener('input', updateProduceNote);

  const openDialogById = (id, trigger) => {
    if (id === 'produceDialog') {
      openProduce(trigger);
      return;
    }
    document.getElementById(id)?.showModal();
  };

  $$('dialog').forEach((dialog) => {
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
  });
  $$('[data-close-dialog]').forEach((button) => {
    button.addEventListener('click', () => button.closest('dialog')?.close());
  });

  $('#produceForm')?.addEventListener('submit', (event) => {
    event.preventDefault();
    produceDialog.close();
    showToast('Выпуск проведён (демо): приход на сток и закрытие задачи.');
  });
  $('#closeShiftForm')?.addEventListener('submit', (event) => {
    event.preventDefault();
    closeShiftDialog.close();
    showToast('Смена закрыта (демо): итоги отправлены в архив.');
  });

  const openMobileMenu = () => {
    if (mobileMenu && !mobileMenu.open) mobileMenu.showModal();
  };
  $('#mobileMenuBtn')?.addEventListener('click', openMobileMenu);
  moreBtn?.addEventListener('click', openMobileMenu);

  // Global clicks: navigation, dialogs, demo actions
  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const screenLink = target.closest('[data-screen]');
    if (screenLink) {
      event.preventDefault();
      go(screenLink.dataset.screen, { moveFocus: true });
      return;
    }

    const goButton = target.closest('[data-go]');
    if (goButton) {
      event.preventDefault();
      go(goButton.dataset.go, { scrollTo: goButton.dataset.scroll, moveFocus: true });
      return;
    }

    const openButton = target.closest('[data-open-dialog]');
    if (openButton) {
      openDialogById(openButton.dataset.openDialog, openButton);
      return;
    }

    const demoButton = target.closest('[data-demo-action]');
    if (demoButton) {
      closeMenuDialog();
      showToast(demoButton.dataset.demoAction);
    }
  });

  window.addEventListener('hashchange', () => {
    const id = location.hash.slice(1);
    if (screenTitles[id]) go(id, { push: false });
  });

  const initial = location.hash.slice(1);
  go(screenTitles[initial] ? initial : 'today', { push: true });
  applyLotFilter();
})();
