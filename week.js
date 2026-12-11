// Week overview: seven columns, compact rows and drag-to-day. Host-free aside from the injected deps.

export function renderWeekBoard(deps) {
  const {
    ui, t, uiState, dayKey, weekDays, formatMonthDay,
    goDay, goToday, refreshSurfaces, boardFooter, addDays,
  } = deps;
  const today = dayKey();
  const anchor = uiState.day || today;
  const days = weekDays(anchor);
  const compact = deps.compact === true;
  const wide = deps.wide !== false;
  return ui.scroll({ direction: 'vertical' }, ui.row({ justify: 'center', align: 'start' }, ui.column({
    // Same container as the day board: identical column width, padding and gap, so
    // switching Day ⇄ Week does not shift the page under the pointer.
    gap: compact ? 1.5 : 2,
    padding: compact ? [1.5, 1.25] : [2.5, 3],
    width: wide ? 880 : 'fill',
    grow: wide ? 0 : 1,
  }, [
    ui.row({ gap: 0.5, align: 'center', wrap: false }, [
      ui.column({ gap: 0.2, grow: 1 }, [
        ui.row({ gap: 0.5, align: 'center' }, [
          ui.text(t('本周', 'This week'), { variant: 'title', truncate: true }),
          ui.text(`${formatMonthDay(days[0])} – ${formatMonthDay(days[6])}`, {
            variant: 'caption',
            color: 'secondary',
            truncate: true,
          }),
        ]),
        ui.text(
          t('拖拽任务到别的日期即可顺延，点日期标题进入当天。', 'Drag a task onto another day to move it; click a day header to open it.'),
          { variant: 'caption', color: 'muted', truncate: true },
        ),
      ]),
      ui.row({ gap: 0.15, align: 'center' }, [
        ui.iconButton({ icon: 'lucide:chevron-left', size: 'sm', tooltip: t('上一周', 'Previous week'), onClick: () => goDay(addDays(anchor, -7)) }),
        ui.iconButton({ icon: 'lucide:chevron-right', size: 'sm', tooltip: t('下一周', 'Next week'), onClick: () => goDay(addDays(anchor, 7)) }),
      ]),
      compact
        ? ui.iconButton({ icon: 'lucide:calendar-check', size: 'sm', tooltip: t('回今天', 'Today'), onClick: () => goToday() })
        : ui.button({ label: t('回今天', 'Today'), size: 'sm', variant: 'ghost', onClick: () => goToday() }),
      ui.button({
        label: compact ? '' : t('日视图', 'Day view'),
        icon: 'lucide:list',
        size: 'sm',
        tooltip: t('日视图', 'Day view'),
        onClick: () => { uiState.viewMode = 'day'; refreshSurfaces(); },
      }),
    ]),
    ui.row({ gap: 0.35, align: 'start', wrap: false }, days.map(day => weekColumn(day, today, deps))),
    boardFooter(),
  ])));
}

function weekColumn(day, today, deps) {
  const {
    ui, t, store, uiState, WEEKDAY_SHORT, weekdayOf, dayNumber,
    dayStats, tasksOn, updateTask, taskById, commit, openEditor, goDay, reportError,
  } = deps;
  const stats = dayStats(store, day);
  const list = tasksOn(store, day, { filter: 'open' }).slice(0, 10);
  const isToday = day === today;
  const rest = stats.open - list.length;
  return ui.column({
    key: `week:${day}`,
    gap: 0.5,
    grow: 1,
    padding: [0.75, 0.6],
    radius: 8,
    background: isToday ? 'surfaceMuted' : undefined,
    onDrop: draggedId => {
      if (!draggedId) return;
      try {
        const task = taskById(store, draggedId);
        if (!task) return;
        updateTask(store, draggedId, { day });
        commit({ toast: t(`已移到 ${day}`, `Moved to ${day}`), kind: 'info' });
      } catch (error) {
        reportError('move task', error);
      }
    },
  }, [
    // Every column header uses the same variants, so the seven day numbers sit on
    // one baseline instead of the current day being a few pixels taller.
    ui.column({
      gap: 0.1,
      align: 'center',
      onClick: () => {
        try {
          uiState.viewMode = 'day';
          goDay(day);
        } catch (error) {
          reportError('open day', error);
        }
      },
    }, [
      ui.text(WEEKDAY_SHORT[weekdayOf(day)], {
        variant: 'caption',
        align: 'center',
        color: isToday ? 'accent' : 'muted',
      }),
      ui.text(String(dayNumber(day)), {
        variant: 'heading',
        align: 'center',
        color: isToday ? 'accent' : 'default',
      }),
      ui.text(stats.total ? `${stats.open}/${stats.total}` : '—', {
        variant: 'caption',
        align: 'center',
        color: 'muted',
      }),
    ]),
    ...list.map(task => ui.row({
      key: `week-task:${task.id}`,
      dragId: task.id,
      gap: 0.25,
      align: 'center',
      padding: [0.5, 0.5],
      radius: 5,
      background: 'surfaceRaised',
    }, [
      ui.text(task.title, {
        variant: 'caption',
        truncate: true,
        grow: 1,
        onClick: () => openEditor(task.id, task.day),
      }),
    ])),
    rest > 0
      ? ui.text(t(`还有 ${rest} 项`, `${rest} more`), { variant: 'caption', color: 'muted' })
      : null,
    ui.iconButton({
      icon: 'lucide:plus',
      size: 'sm',
      tooltip: t('在这天添加', 'Add on this day'),
      onClick: () => openEditor(null, day),
    }),
  ]);
}
