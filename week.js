// Week overview: seven columns, compact rows and drag-to-day. Host-free aside from the injected deps.

export function renderWeekBoard(deps) {
  const {
    ui, t, store, uiState, dayKey, weekDays, formatMonthDay,
    WEEKDAY_SHORT, weekdayOf, dayNumber, dayStats, tasksOn,
    updateTask, taskById, commit, openEditor, goDay, goToday,
    refreshSurfaces, boardFooter,
  } = deps;
  const today = dayKey();
  const anchor = uiState.day || today;
  const days = weekDays(anchor);
  return ui.scroll({ direction: 'vertical' }, ui.row({ justify: 'center', align: 'start' }, ui.column({
    gap: 1.2,
    padding: [2, 2.5],
    width: 'fill',
    grow: 1,
  }, [
    ui.row({ gap: 0.5, align: 'center', wrap: true }, [
      ui.icon('lucide:calendar-days', { size: 'sm', color: 'accent' }),
      ui.text(t('本周', 'This week'), { variant: 'title' }),
      ui.text(`${formatMonthDay(days[0])} – ${formatMonthDay(days[6])}`, { variant: 'caption', color: 'secondary', grow: 1 }),
      ui.iconButton({ icon: 'lucide:chevron-left', size: 'sm', tooltip: t('上一周', 'Previous week'), onClick: () => goDay(addDays(anchor, -7)) }),
      ui.iconButton({ icon: 'lucide:chevron-right', size: 'sm', tooltip: t('下一周', 'Next week'), onClick: () => goDay(addDays(anchor, 7)) }),
      ui.button({ label: t('回今天', 'Today'), size: 'sm', variant: 'ghost', onClick: () => goToday() }),
      ui.button({
        label: t('日视图', 'Day view'),
        size: 'sm',
        icon: 'lucide:list',
        onClick: () => { uiState.viewMode = 'day'; refreshSurfaces(); },
      }),
    ]),
    ui.row({ gap: 0.5, align: 'start', wrap: false }, days.map(day => weekColumn(day, today, deps))),
    ui.text(t('拖拽任务到别的日期即可顺延；点日期标题进入当天。', 'Drag a task onto another day to move it; click a day header to open it.'), {
      variant: 'caption',
      color: 'muted',
    }),
    boardFooter(),
  ])));
}

function weekColumn(day, today, deps) {
  const {
    ui, t, store, uiState, dayKey, weekDays, formatMonthDay,
    WEEKDAY_SHORT, weekdayOf, dayNumber, dayStats, tasksOn,
    updateTask, taskById, commit, openEditor, goDay, goToday,
    refreshSurfaces, boardFooter,
  } = deps;
  const stats = dayStats(store, day);
  const list = tasksOn(store, day, { filter: 'open' }).slice(0, 10);
  return ui.column({
    key: `week:${day}`,
    gap: 0.3,
    grow: 1,
    padding: [0.5, 0.4],
    radius: 8,
    background: day === today ? 'surfaceMuted' : undefined,
    border: day === today ? 'accent' : undefined,
    onDrop: draggedId => {
      if (!draggedId) return;
      const task = taskById(store, draggedId);
      if (!task) return;
      updateTask(store, draggedId, { day });
      commit({ toast: t(`已移到 ${day}`, `Moved to ${day}`), kind: 'info' });
    },
  }, [
    ui.column({
      gap: 0.1,
      align: 'center',
      onClick: () => { uiState.viewMode = 'day'; goDay(day); },
    }, [
      ui.text(WEEKDAY_SHORT[weekdayOf(day)], {
        variant: 'caption',
        align: 'center',
        color: day === today ? 'accent' : 'muted',
      }),
      ui.text(String(dayNumber(day)), { variant: day === today ? 'heading' : 'body', align: 'center' }),
      ui.text(stats.total ? `${stats.open}/${stats.total}` : '—', { variant: 'caption', align: 'center', color: 'muted' }),
    ]),
    ...list.map(task => ui.row({
      key: `week-task:${task.id}`,
      dragId: task.id,
      padding: [0.25, 0.3],
      radius: 4,
      background: 'surfaceRaised',
    }, [
      ui.text(task.title, {
        variant: 'caption',
        truncate: true,
        onClick: () => openEditor(task.id, task.day),
      }),
    ])),
    stats.open > list.length
      ? ui.text(t(`还有 ${stats.open - list.length} 项`, `${stats.open - list.length} more`), { variant: 'caption', color: 'muted' })
      : null,
    ui.iconButton({
      icon: 'lucide:plus',
      size: 'sm',
      tooltip: t('在这天添加', 'Add on this day'),
      onClick: () => openEditor(null, day),
    }),
  ]);
}
