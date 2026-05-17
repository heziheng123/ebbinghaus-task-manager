import { moment } from 'obsidian';
import { ReviewTask, IEbbinghausPlugin } from '../types';
import { getGroupedTasks, getTaskRounds, getTaskPoints, getDatePointMap, getTagColor, setCssProps } from '../utils';

export function ebbVar(name: string): string {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export interface TopicStatusInfo {
    allDone: boolean;
    doneCount: number;
    total: number;
    ratio: number;
    hasOverdue: boolean;
    hasToday: boolean;
    hasPending: boolean;
    nextLabel: string;
    rowColor: string;
    statusLabel: string;
    statusDot: string;
    complexity: string;
    tag: string;
}

export function getTopicStatusInfo(
    topicTasks: ReviewTask[],
    todayStr: string
): TopicStatusInfo {
    const allDone = topicTasks.every(t => t.isCompleted);
    const doneCount = topicTasks.filter(t => t.isCompleted).length;
    const total = topicTasks.length;
    const ratio = total > 0 ? doneCount / total : 0;
    const complexity = topicTasks[0]?.complexity || 'normal';
    const tag = topicTasks[0]?.tag || '';
    const hasOverdue = topicTasks.some(t => !t.isCompleted && t.dueDate < todayStr);
    const hasToday = topicTasks.some(t => !t.isCompleted && t.dueDate === todayStr);
    const hasPending = topicTasks.some(t => !t.isCompleted);

    const nextPending = topicTasks.find(t => !t.isCompleted);
    let nextLabel = '';
    if (nextPending) {
        const nd = nextPending.dueDate;
        if (nd === todayStr) nextLabel = '今天';
        else if (nd === moment().add(1, 'day').format('YYYY-MM-DD')) nextLabel = '明天';
        else nextLabel = nd.slice(5);
    }

    let rowColor = ebbVar('--ebb-color-pending');
    let statusLabel = '';
    let statusDot = '⚪';
    if (hasOverdue) { rowColor = ebbVar('--ebb-color-overdue'); statusLabel = '逾期'; statusDot = '🟠'; }
    else if (hasToday) { rowColor = ebbVar('--ebb-color-today'); statusLabel = '今日'; statusDot = '🔵'; }
    else if (allDone) { rowColor = ebbVar('--ebb-color-completed'); statusLabel = '完成'; statusDot = '✅'; }

    return { allDone, doneCount, total, ratio, hasOverdue, hasToday, hasPending, nextLabel, rowColor, statusLabel, statusDot, complexity, tag };
}

export function renderProgressRing(
    parent: HTMLElement,
    ratio: number,
    rowColor: string,
    statusLabel: string,
    statusDot: string
): void {
    const ringSize = 44;
    const r = 17;
    const c = 2 * Math.PI * r;
    const offset = c * (1 - ratio);

    const ringArea = parent.createDiv();
    setCssProps(ringArea, { display: 'flex', flexDirection: 'column', alignItems: 'center', flexShrink: '0' });

    const ringWrap = ringArea.createDiv();
    setCssProps(ringWrap, { position: 'relative', width: `${ringSize}px`, height: `${ringSize}px` });

    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${ringSize} ${ringSize}`);
    setCssProps(svg as unknown as HTMLElement, { width: `${ringSize}px`, height: `${ringSize}px`, transform: 'rotate(-90deg)' });

    const bgCircle = document.createElementNS(svgNS, 'circle');
    bgCircle.setAttribute('cx', String(ringSize / 2));
    bgCircle.setAttribute('cy', String(ringSize / 2));
    bgCircle.setAttribute('r', String(r));
    bgCircle.setAttribute('fill', 'none');
    bgCircle.setAttribute('stroke', ebbVar('--ebb-color-tl-line'));
    bgCircle.setAttribute('stroke-width', '3.5');
    svg.appendChild(bgCircle);

    const fgCircle = document.createElementNS(svgNS, 'circle');
    fgCircle.setAttribute('cx', String(ringSize / 2));
    fgCircle.setAttribute('cy', String(ringSize / 2));
    fgCircle.setAttribute('r', String(r));
    fgCircle.setAttribute('fill', 'none');
    fgCircle.setAttribute('stroke', rowColor);
    fgCircle.setAttribute('stroke-width', '3.5');
    fgCircle.setAttribute('stroke-linecap', 'round');
    fgCircle.setAttribute('stroke-dasharray', String(c));
    fgCircle.setAttribute('stroke-dashoffset', String(offset));
    svg.appendChild(fgCircle);
    ringWrap.appendChild(svg);

    const centerTxt = ringWrap.createDiv();
    setCssProps(centerTxt, { position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%,-50%)', fontSize: '0.72em', fontWeight: '800', color: 'var(--text-normal)', lineHeight: '1' });
    centerTxt.textContent = `${Math.round(ratio * 100)}%`;

    if (statusLabel) {
        const statusBadge = ringArea.createEl('span', { text: `${statusDot}${statusLabel}` });
        setCssProps(statusBadge, { fontSize: '0.55em', fontWeight: '700', color: `${rowColor}`, marginTop: '1px', whiteSpace: 'nowrap' });
    }
}

export function renderMiniProgressBar(
    parent: HTMLElement,
    ratio: number,
    color: string,
    height: number = 3,
    width: string = '60px'
): void {
    const wrap = parent.createDiv({ cls: 'ebb-mini-progress-wrap' });
    setCssProps(wrap, { width: `${width}`, height: `${height}px`, background: 'var(--background-modifier-border)', borderRadius: `${height / 2}px`, overflow: 'hidden', flexShrink: '0' });
    const fill = wrap.createDiv({ cls: 'ebb-mini-progress-fill' });
    setCssProps(fill, { width: `${Math.round(ratio * 100)}%`, height: '100%', borderRadius: `${height / 2}px`, background: `${color}`, transition: 'width 0.4s ease' });
}

export interface TimelinePanelOptions {
    onToggleComplete?: (taskId: string, completed: boolean) => Promise<void>;
    onOpenManager?: (topicName: string) => void;
}

export function renderTimelinePanel(
    detailPanel: HTMLElement,
    topicTasks: ReviewTask[],
    todayStr: string,
    options?: TimelinePanelOptions | ((taskId: string, completed: boolean) => Promise<void>)
): void {
    let opts: TimelinePanelOptions = {};
    if (typeof options === 'function') {
        opts.onToggleComplete = options;
    } else if (options) {
        opts = options;
    }

    if (topicTasks.length === 0) return;

    const wrap = detailPanel.createDiv({ cls: 'ebb-tl-compact' });

    const nodeTrack = wrap.createDiv({ cls: 'ebb-tl-track' });
    const connectorLine = nodeTrack.createDiv({ cls: 'ebb-tl-track-line' });

    for (let i = 0; i < topicTasks.length; i++) {
        const task = topicTasks[i]!;
        const d = task.dueDate;
        const isOverdue = !task.isCompleted && d < todayStr;
        const isToday = !task.isCompleted && d === todayStr;
        const isDone = task.isCompleted;

        let statusCls = 'ebb-tl-node-pending';
        let labelText = '待复习';
        let dotColor = ebbVar('--ebb-color-tl-pending');
        let dateColor = '';

        if (isDone) {
            statusCls = 'ebb-tl-node-done';
            labelText = '已完成';
            dotColor = ebbVar('--ebb-color-tl-done');
        } else if (isOverdue) {
            statusCls = 'ebb-tl-node-overdue';
            labelText = '逾期';
            dotColor = ebbVar('--ebb-color-overdue');
            dateColor = ebbVar('--ebb-color-overdue');
        } else if (isToday) {
            statusCls = 'ebb-tl-node-today';
            labelText = '今日';
            dotColor = ebbVar('--ebb-color-today');
            dateColor = ebbVar('--ebb-color-today');
        }

        statusCls += ' ebb-tl-node-confirmed';

        const node = nodeTrack.createDiv({ cls: `ebb-tl-node ${statusCls}` });
        node.setAttribute('data-round', String(i + 1));
        node.setAttribute('data-task-id', task.id);
        if (opts.onToggleComplete) {
            setCssProps(node, { cursor: 'pointer' });
        }

        const dot = node.createDiv({ cls: 'ebb-tl-dot' });
        setCssProps(dot, { background: dotColor });
        if (isDone || isOverdue) {
            setCssProps(dot, { color: '#fff' });
        } else if (dotColor) {
            setCssProps(dot, { color: dotColor });
        }
        if (isDone) {
            dot.textContent = String(i + 1);
            dot.addClass('ebb-tl-dot-done');
        } else if (isOverdue) {
            dot.addClass('ebb-tl-dot-overdue');
            dot.textContent = String(i + 1);
            dot.createEl('span', { cls: 'ebb-tl-cross' });
        } else {
            dot.textContent = String(i + 1);
        }

        const info = node.createDiv({ cls: 'ebb-tl-info' });
        const dateEl = info.createEl('span', { cls: `ebb-tl-date${dateColor ? ' ebb-tl-date-highlight' : ''}`, text: d.slice(5) });
        if (dateColor) setCssProps(dateEl, { color: dateColor });
        info.createEl('span', { cls: 'ebb-tl-label', text: labelText });

        if (i > 0) {
            const prevTask = topicTasks[i - 1]!;
            const connCls = isDone ? 'ebb-tl-conn-done'
                : isOverdue ? 'ebb-tl-conn-overdue'
                : prevTask.isCompleted && !isDone ? 'ebb-tl-conn-transition'
                : 'ebb-tl-conn-pending';
            const conn = document.createElement('div');
            conn.className = `ebb-tl-connector ${connCls}`;
            node.insertBefore(conn, node.firstChild);
        }
    }

    if (opts.onToggleComplete) {
        nodeTrack.addEventListener('click', (e: MouseEvent) => {
            const target = (e.target as HTMLElement).closest('.ebb-tl-node');
            if (!target) return;
            e.stopPropagation();
            const taskId = target.getAttribute('data-task-id');
            if (!taskId) return;
            const clickedTask = topicTasks.find(t => t.id === taskId);
            if (!clickedTask) return;
            void opts.onToggleComplete!(clickedTask.id, clickedTask.isCompleted);
        });
    }
}

export function renderTopicRow(
    listWrap: HTMLElement,
    topic: string,
    topicTasks: ReviewTask[],
    todayStr: string,
    opts: {
        showTag?: boolean;
        showAction?: boolean;
        deleteBtnText?: string;
        onReview?: (topic: string) => Promise<void>;
        onDelete?: (topic: string, tasks: ReviewTask[]) => Promise<void>;
        onToggleComplete?: (taskId: string, completed: boolean) => Promise<void>;
        compact?: boolean;
        tagColors?: Record<string, string>;
        expandedTopics?: Set<string>;
        onToggleExpand?: (topic: string, expanded: boolean) => void;
        onAddRound?: (topic: string) => Promise<void>;
        onOpenManager?: (topicName: string) => void;
    } = {}
): HTMLElement {
    const { showTag = false, showAction = false, deleteBtnText = '删除', compact = false, expandedTopics, onToggleExpand } = opts;
    const info = getTopicStatusInfo(topicTasks, todayStr);

    const row = listWrap.createDiv({ cls: 'ebb-topic-row ebb-topic-enter' });
    const rowIndex = listWrap.children.length - 1;
    if (rowIndex > 0) {
        setCssProps(row as HTMLElement, { animationDelay: `${Math.min(rowIndex * 40, 400)}ms` });
    }
    setCssProps(row, { display: 'flex', alignItems: 'center', padding: compact ? '7px 12px' : '10px 14px', borderRadius: '10px', borderLeft: `3px solid ${info.rowColor}`, background: 'var(--background-secondary)', gap: compact ? '8px' : '12px', opacity: info.allDone ? '0.65' : undefined, transition: 'background 0.12s,transform 0.15s,opacity 0.3s' });
    row.onmouseenter = () => { setCssProps(row, { background: 'var(--background-modifier-hover)' }); };
    row.onmouseleave = () => { setCssProps(row, { background: 'var(--background-secondary)' }); };

    if (!compact) {
        renderProgressRing(row, info.ratio, info.rowColor, info.statusLabel, info.statusDot);
    } else {
        renderMiniProgressBar(row, info.ratio, info.rowColor, 3, '40px');
    }

    const infoArea = row.createDiv();
    setCssProps(infoArea, { display: 'flex', alignItems: 'center', gap: compact ? '5px' : '8px', minWidth: '0', flex: '1' });

    const nameEl = infoArea.createEl('span', { text: topic });
    setCssProps(nameEl, { fontWeight: '600', fontSize: compact ? '0.82em' : '0.9em', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '240px' });

    const metaEl = infoArea.createEl('span');
    setCssProps(metaEl, { flexShrink: '0', fontSize: '0.73em', color: 'var(--text-muted)', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: '5px' });

    const cEmoji = info.complexity === 'easy' ? '🟢' : info.complexity === 'hard' ? '🔴' : '🟡';
    metaEl.createEl('span', { text: cEmoji });
    if (showTag && info.tag) {
        const tagEl = metaEl.createEl('span', { text: info.tag, cls: 'ebb-shared-tag' });
        const tagColor = getTagColor(info.tag, opts.tagColors || {});
        setCssProps(tagEl, { background: `${tagColor}22`, color: `${tagColor}`, border: `1px solid ${tagColor}44`, padding: '1px 6px', borderRadius: '4px', fontSize: '0.78em', fontWeight: '600' });
    }

    if (info.nextLabel && !info.allDone) {
        const nextTag = metaEl.createEl('span');
        setCssProps(nextTag, { display: 'inline-flex', alignItems: 'center', gap: '2px', marginLeft: 'auto' });
        nextTag.createEl('span', { text: '下次' });
        const nextVal = nextTag.createEl('span', { text: info.nextLabel });
        setCssProps(nextVal, { color: `${info.hasOverdue ? ebbVar('--ebb-color-overdue') : info.hasToday ? ebbVar('--ebb-color-today') : 'var(--text-muted)'}`, fontWeight: '600' });
    }

    if (compact && !info.allDone) {
        const roundInfo = metaEl.createEl('span', { text: `${info.doneCount}/${info.total}`, cls: 'ebb-round-count-badge' });
        setCssProps(roundInfo, { fontWeight: '600', color: 'var(--text-muted)', background: 'var(--background-modifier-border)', padding: '1px 5px', borderRadius: '3px' });
    } else if (!compact && !info.allDone) {
        const roundInfo = metaEl.createEl('span', { text: `${info.doneCount}/${info.total}轮`, cls: 'ebb-round-count-badge' });
        setCssProps(roundInfo, { fontWeight: '600', color: 'var(--text-normal)', background: 'var(--background-modifier-border)', padding: '2px 6px', borderRadius: '4px', marginRight: '4px' });
    }

    if (showAction) {
        const btns = row.createDiv();
        setCssProps(btns, { display: 'flex', alignItems: 'center', gap: '4px', flexShrink: '0' });

        if (info.hasPending && opts.onReview) {
            const rb = btns.createEl('button', { text: '复习' });
            setCssProps(rb, { padding: '3px 10px', borderRadius: '5px', border: `1px solid ${ebbVar('--ebb-color-today')}`, color: ebbVar('--ebb-color-today'), cursor: 'pointer', fontSize: '0.72em', background: 'transparent', fontWeight: '500' });
            rb.onmouseenter = () => { setCssProps(rb, { background: ebbVar('--ebb-color-today'), color: '#fff' }); };
            rb.onmouseleave = () => { setCssProps(rb, { background: 'transparent', color: ebbVar('--ebb-color-today') }); };
            rb.onclick = (e: MouseEvent) => { e.stopPropagation(); void opts.onReview!(topic); };
        }

        if (opts.onOpenManager) {
            const mgrBtn = btns.createEl('button', { text: '⚙' });
            setCssProps(mgrBtn, { padding: '3px 6px', borderRadius: '5px', border: '1px solid transparent', color: 'var(--text-faint)', cursor: 'pointer', fontSize: '0.78em', background: 'transparent' });
            mgrBtn.title = '轮次详情管理';
            mgrBtn.onmouseenter = () => { setCssProps(mgrBtn, { color: 'var(--interactive-accent)', borderColor: 'var(--interactive-accent)', background: 'rgba(var(--interactive-accent-rgb),0.06)' }); };
            mgrBtn.onmouseleave = () => { setCssProps(mgrBtn, { color: 'var(--text-faint)', borderColor: 'transparent', background: 'transparent' }); };
            mgrBtn.onclick = (e: MouseEvent) => { e.stopPropagation(); opts.onOpenManager!(topic); };
        }

        if (opts.onAddRound && !info.allDone) {
            const addBtn = btns.createEl('button', { text: '+轮' });
            setCssProps(addBtn, { padding: '3px 8px', borderRadius: '5px', border: '1px solid var(--interactive-accent)', color: 'var(--interactive-accent)', cursor: 'pointer', fontSize: '0.72em', background: 'transparent', fontWeight: '600' });
            addBtn.title = '快速添加一轮复习';
            addBtn.onmouseenter = () => { setCssProps(addBtn, { background: 'var(--interactive-accent)', color: '#fff' }); };
            addBtn.onmouseleave = () => { setCssProps(addBtn, { background: 'transparent', color: 'var(--interactive-accent)' }); };
            addBtn.onclick = (e: MouseEvent) => { e.stopPropagation(); void opts.onAddRound!(topic); };
        }

        if (opts.onDelete) {
            const db = btns.createEl('button', { text: '🗑' });
            setCssProps(db, { padding: '3px 6px', borderRadius: '5px', border: '1px solid transparent', color: 'var(--text-faint)', cursor: 'pointer', fontSize: '0.78em', background: 'transparent' });
            db.title = deleteBtnText;
            db.onmouseenter = () => { setCssProps(db, { color: ebbVar('--ebb-color-danger'), borderColor: `rgba(${ebbVar('--ebb-color-danger-rgb')},0.4)`, background: `rgba(${ebbVar('--ebb-color-danger-rgb')},0.06)` }); };
            db.onmouseleave = () => { setCssProps(db, { color: 'var(--text-faint)', borderColor: 'transparent', background: 'transparent' }); };
            db.onclick = (e: MouseEvent) => { e.stopPropagation(); void opts.onDelete!(topic, topicTasks); };
        }

        const toggleBtn = btns.createEl('button', { text: '▸' });
        setCssProps(toggleBtn, { padding: '3px 6px', border: 'none', background: 'transparent', color: 'var(--text-faint)', cursor: 'pointer', fontSize: '0.85em', fontWeight: '600', borderRadius: '4px', transition: 'all 0.15s' });
        toggleBtn.title = '展开轮次时间线';

        const detailPanel = listWrap.createDiv({ cls: 'ebb-detail-panel-enter' });
        setCssProps(detailPanel, { display: 'none', padding: '10px 12px 10px 52px', borderRadius: '8px', background: 'var(--background-secondary)', border: '1px solid var(--background-modifier-border)' });

        const isInitiallyExpanded = expandedTopics ? expandedTopics.has(topic) : false;
        let expanded = isInitiallyExpanded;

        const toggleExpand = () => {
            expanded = !expanded;
            setCssProps(detailPanel, { display: expanded ? '' : 'none' });
            if (expanded) detailPanel.addClass('ebb-detail-panel-enter');
            toggleBtn.textContent = expanded ? '▾' : '▸';
            setCssProps(toggleBtn, { color: expanded ? info.rowColor : 'var(--text-faint)', background: expanded ? `${info.rowColor}15` : 'transparent' });
            if (onToggleExpand) onToggleExpand(topic, expanded);
        };

        if (isInitiallyExpanded) {
            setCssProps(detailPanel, { display: '' });
            toggleBtn.textContent = '▾';
            setCssProps(toggleBtn, { color: info.rowColor, background: `${info.rowColor}15` });
        }

        toggleBtn.onmouseenter = () => { if (!expanded) { setCssProps(toggleBtn, { background: 'var(--background-modifier-hover)' }); } };
        toggleBtn.onmouseleave = () => { if (!expanded) { setCssProps(toggleBtn, { background: 'transparent' }); } };

        toggleBtn.onclick = (e: MouseEvent) => { e.stopPropagation(); toggleExpand(); };
        row.onclick = (e: MouseEvent) => {
            if ((e.target as HTMLElement).tagName === 'BUTTON') return;
            if (detailPanel.contains(e.target as HTMLElement)) return;
            toggleExpand();
        };

        renderTimelinePanel(detailPanel, topicTasks, todayStr, {
            onToggleComplete: opts.onToggleComplete,
            onOpenManager: opts.onOpenManager
        });
    } else {
        row.onclick = () => {};
    }

    return row;
}

export function renderConfirmBar(parentEl: HTMLElement, message: string, onConfirm: () => Promise<void>): void {
    const bar = parentEl.createDiv({ cls: 'ebb-confirm-bar' });
    bar.createEl('span', { cls: 'ebb-confirm-msg', text: message });
    const btnWrap = bar.createDiv({ cls: 'ebb-confirm-btns' });
    const okBtn = btnWrap.createEl('button', { cls: 'ebb-confirm-ok', text: '确认删除' });
    const cancelBtn = btnWrap.createEl('button', { cls: 'ebb-confirm-cancel', text: '取消' });
    cancelBtn.onclick = () => bar.remove();
    okBtn.onclick = async () => { bar.remove(); await onConfirm(); };
}

export type CalendarViewMode = 'month' | 'week';

export interface CalendarRenderOptions {
    currentMonth: moment.Moment;
    selectedDate: string;
    viewMode: CalendarViewMode;
    tasks: ReviewTask[];
    plugin: IEbbinghausPlugin;
    onDateSelect: (dateStr: string) => void;
    onMonthChange: (newMonth: moment.Moment) => void;
    onViewModeChange: (mode: CalendarViewMode) => void;
    onTaskDrop?: (taskId: string, newDate: string) => Promise<void>;
    slideDirection?: 'left' | 'right' | null;
}

export function renderMiniCalendar(container: HTMLElement, opts: CalendarRenderOptions): { gridEl: HTMLElement } {
    const { currentMonth, selectedDate, viewMode, tasks, plugin, onDateSelect, onMonthChange, onViewModeChange, onTaskDrop, slideDirection } = opts;

    const calSection = container.createDiv({ cls: 'ebb-mini-cal' });
    if (slideDirection === 'left') calSection.addClass('ebb-cal-slide-left');
    else if (slideDirection === 'right') calSection.addClass('ebb-cal-slide-right');

    const headerBar = calSection.createDiv({ cls: 'ebb-cal-header' });
    const prevBtn = headerBar.createEl('button', { cls: 'ebb-cal-nav-btn', text: '◀' });
    const monthTitle = headerBar.createEl('span', { cls: 'ebb-cal-month-title', text: currentMonth.format(viewMode === 'week' ? 'YYYY年 MMMM [第]w[周]' : 'YYYY年 MMMM') });
    const nextBtn = headerBar.createEl('button', { cls: 'ebb-cal-nav-btn', text: '▶' });
    const todayBtn = headerBar.createEl('button', { cls: 'ebb-cal-today-btn', text: '今天' });

    const viewToggle = headerBar.createDiv({ cls: 'ebb-cal-view-toggle' });
    const monthBtn = viewToggle.createEl('button', { cls: `ebb-cal-view-btn ${viewMode === 'month' ? 'active' : ''}`, text: '月' });
    const weekBtn = viewToggle.createEl('button', { cls: `ebb-cal-view-btn ${viewMode === 'week' ? 'active' : ''}`, text: '周' });

    prevBtn.onclick = () => {
        const nm = currentMonth.clone();
        if (viewMode === 'week') nm.subtract(1, 'week');
        else nm.subtract(1, 'month');
        onMonthChange(nm);
    };
    nextBtn.onclick = () => {
        const nm = currentMonth.clone();
        if (viewMode === 'week') nm.add(1, 'week');
        else nm.add(1, 'month');
        onMonthChange(nm);
    };
    todayBtn.onclick = () => {
        onMonthChange(moment());
        onDateSelect(moment().format('YYYY-MM-DD'));
    };
    monthBtn.onclick = () => onViewModeChange('month');
    weekBtn.onclick = () => onViewModeChange('week');

    const taskRounds = getTaskRounds(tasks);
    const pointLimit = plugin.settings.dailyPointLimit || 14;
    const templates = plugin.settings.complexityConfigs;
    const dateLoadMap = getDatePointMap(
        tasks.filter(t => !t.isCompleted),
        taskRounds, templates
    );

    const dateTaskMap = new Map<string, ReviewTask[]>();
    tasks.filter(t => !t.isCompleted).forEach(t => {
        const list = dateTaskMap.get(t.dueDate) || [];
        list.push(t);
        dateTaskMap.set(t.dueDate, list);
    });

    const dateDetailMap = new Map<string, { count: number; points: number }>();
    tasks.filter(t => !t.isCompleted).forEach(t => {
        const entry = dateDetailMap.get(t.dueDate) || { count: 0, points: 0 };
        entry.count++;
        entry.points += getTaskPoints(t, taskRounds, templates);
        dateDetailMap.set(t.dueDate, entry);
    });

    const todayStr = moment().format('YYYY-MM-DD');

    const weekHeader = calSection.createDiv({ cls: 'ebb-cal-week-header' });
    ['日', '一', '二', '三', '四', '五', '六'].forEach(d => {
        weekHeader.createEl('span', { cls: 'ebb-cal-weekday', text: d });
    });

    const gridWrapper = calSection.createDiv({ cls: 'ebb-cal-grid-wrapper' });
    const grid = gridWrapper.createDiv({ cls: 'ebb-cal-grid' });

    let daysToRender: { dateStr: string; dayNum: number; isCurrentMonth: boolean }[] = [];

    if (viewMode === 'month') {
        const startOfMonth = currentMonth.clone().startOf('month');
        const endOfMonth = currentMonth.clone().endOf('month');
        const startPad = startOfMonth.day();
        const totalDays = endOfMonth.date();

        for (let i = 0; i < startPad; i++) {
            grid.createEl('div', { cls: 'ebb-cal-day ebb-cal-empty' });
        }

        for (let d = 1; d <= totalDays; d++) {
            const dateStr = currentMonth.clone().date(d).format('YYYY-MM-DD');
            daysToRender.push({ dateStr, dayNum: d, isCurrentMonth: true });
        }
    } else {
        const weekStart = currentMonth.clone().startOf('week');
        for (let i = 0; i < 7; i++) {
            const day = weekStart.clone().add(i, 'days');
            daysToRender.push({ dateStr: day.format('YYYY-MM-DD'), dayNum: day.date(), isCurrentMonth: day.month() === currentMonth.month() });
        }
    }

    for (const dayInfo of daysToRender) {
        const { dateStr, dayNum, isCurrentMonth } = dayInfo;
        const load = dateLoadMap.get(dateStr) || 0;
        const detail = dateDetailMap.get(dateStr);
        const dayTasks = dateTaskMap.get(dateStr) || [];
        const isToday = dateStr === todayStr;
        const isSelected = dateStr === selectedDate;

        let levelCls = 'ebb-cal-l0';
        if (load > 0) {
            const ratio = load / pointLimit;
            if (ratio > 1.0) levelCls = 'ebb-cal-l4';
            else if (ratio > 0.75) levelCls = 'ebb-cal-l3';
            else if (ratio > 0.4) levelCls = 'ebb-cal-l2';
            else levelCls = 'ebb-cal-l1';
        }

        const dayEl = grid.createEl('div', {
            cls: `ebb-cal-day ${levelCls} ${isToday ? 'ebb-cal-today' : ''} ${isSelected ? 'ebb-cal-selected' : ''} ${!isCurrentMonth ? 'ebb-cal-other-month' : ''}`
        });

        dayEl.createEl('span', { cls: 'ebb-cal-day-num', text: String(dayNum) });

        if (dayTasks.length > 0) {
            const dotsRow = dayEl.createDiv({ cls: 'ebb-cal-dots' });
            const maxDots = Math.min(dayTasks.length, 4);
            for (let i = 0; i < maxDots; i++) {
                const dot = dotsRow.createEl('span', { cls: 'ebb-cal-dot' });
                const t = dayTasks[i]!;
                if (t.dueDate < todayStr) dot.addClass('ebb-cal-dot-overdue');
                else if (t.dueDate === todayStr) dot.addClass('ebb-cal-dot-today');
                else dot.addClass('ebb-cal-dot-pending');
            }
            if (dayTasks.length > 4) {
                dotsRow.createEl('span', { cls: 'ebb-cal-dot-more', text: `+${dayTasks.length - 4}` });
            }
        }

        if (load > 0) {
            dayEl.createEl('span', { cls: 'ebb-cal-day-count', text: String(load) });
        }

        if (detail && detail.count > 0) {
            dayEl.addEventListener('mouseenter', () => {
                let tooltip = document.body.querySelector('.ebb-cal-tooltip') as HTMLElement | null;
                if (!tooltip) {
                    tooltip = document.body.createDiv({ cls: 'ebb-cal-tooltip' });
                }
                tooltip.textContent = `${detail.count} 个任务 · ${detail.points} 积分`;
                setCssProps(tooltip, { display: 'block' });
                const rect = dayEl.getBoundingClientRect();
                setCssProps(tooltip, { top: `${rect.bottom + window.scrollY + 6}px`, left: `${rect.left + window.scrollX + rect.width / 2}px`, transform: 'translateX(-50%)' });
            });
            dayEl.addEventListener('mouseleave', () => {
                const tooltip = document.body.querySelector('.ebb-cal-tooltip') as HTMLElement | null;
                if (tooltip) setCssProps(tooltip, { display: 'none' });
            });
        }

        dayEl.onclick = () => onDateSelect(dateStr);

        if (onTaskDrop) {
            dayEl.addEventListener('dragover', (e: DragEvent) => {
                e.preventDefault();
                e.dataTransfer!.dropEffect = 'move';
                dayEl.addClass('ebb-cal-drag-over');
            });
            dayEl.addEventListener('dragleave', () => {
                dayEl.removeClass('ebb-cal-drag-over');
            });
            dayEl.addEventListener('drop', (e: DragEvent) => {
                e.preventDefault();
                dayEl.removeClass('ebb-cal-drag-over');
                const taskId = e.dataTransfer!.getData('text/ebb-task-id');
                if (taskId) void onTaskDrop(taskId, dateStr);
            });
        }
    }

    return { gridEl: grid };
}
