import { moment, Notice } from 'obsidian';
import { ReviewTask, IEbbinghausPlugin } from '../types';
import { getGroupedTasks, getTagColor, setCssProps, showConfirm } from '../utils';
import { hasPendingEarlierRound } from '../utils/scheduler';
import { RoundManagerModal } from '../modals/round-manager-modal';

type KanbanColumnId = 'todo' | 'inprogress' | 'done';

interface KanbanColumn {
    id: KanbanColumnId;
    title: string;
    icon: string;
    tasks: ReviewTask[];
}

interface KanbanCardData {
    topicName: string;
    tasks: ReviewTask[];
    tag: string;
    complexity: string;
    roundInfo: string;
    dueDate: string;
    dueLabel: string;
    isOverdue: boolean;
    isToday: boolean;
    allDone: boolean;
    doneCount: number;
    totalCount: number;
}

function buildKanbanColumns(allTasks: ReviewTask[], todayStr: string): KanbanColumn[] {
    const weekAgo = moment().subtract(7, 'days').format('YYYY-MM-DD');
    const nextWeek = moment().add(7, 'days').format('YYYY-MM-DD');

    const todoTasks: ReviewTask[] = [];
    const inProgressTasks: ReviewTask[] = [];
    const doneTasks: ReviewTask[] = [];

    const grouped = getGroupedTasks(allTasks);

    for (const topic of Object.keys(grouped)) {
        const topicTasks = grouped[topic]!;
        const allDone = topicTasks.every(t => t.isCompleted);
        const hasOverdue = topicTasks.some(t => !t.isCompleted && t.dueDate < todayStr);
        const hasToday = topicTasks.some(t => !t.isCompleted && t.dueDate === todayStr);
        const hasFutureNear = topicTasks.some(t => !t.isCompleted && t.dueDate > todayStr && t.dueDate <= nextWeek);

        if (allDone) {
            const latestCompleted = topicTasks.reduce((latest, t) => {
                if (t.isCompleted && t.completedDate && t.completedDate > latest) return t.completedDate;
                if (t.isCompleted && t.dueDate > latest) return t.dueDate;
                return latest;
            }, '');
            if (latestCompleted >= weekAgo) {
                doneTasks.push(...topicTasks);
            }
        } else if (hasOverdue || hasToday) {
            todoTasks.push(...topicTasks);
        } else if (hasFutureNear) {
            inProgressTasks.push(...topicTasks);
        } else {
            inProgressTasks.push(...topicTasks);
        }
    }

    return [
        { id: 'todo', title: '待复习', icon: '📌', tasks: todoTasks },
        { id: 'inprogress', title: '进行中', icon: '📅', tasks: inProgressTasks },
        { id: 'done', title: '已完成', icon: '✅', tasks: doneTasks }
    ];
}

function buildCardData(topicName: string, topicTasks: ReviewTask[], todayStr: string): KanbanCardData {
    const tag = topicTasks[0]?.tag || '';
    const complexity = topicTasks[0]?.complexity || 'normal';
    const doneCount = topicTasks.filter(t => t.isCompleted).length;
    const totalCount = topicTasks.length;
    const allDone = doneCount === totalCount;

    const pendingTasks = topicTasks.filter(t => !t.isCompleted).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    const nextPending = pendingTasks[0];

    let dueDate = '';
    let dueLabel = '';
    let isOverdue = false;
    let isToday = false;

    if (nextPending) {
        dueDate = nextPending.dueDate;
        if (dueDate < todayStr) {
            isOverdue = true;
            const days = moment(todayStr).diff(moment(dueDate), 'days');
            dueLabel = `逾期${days}天`;
        } else if (dueDate === todayStr) {
            isToday = true;
            dueLabel = '今天';
        } else {
            const days = moment(dueDate).diff(moment(todayStr), 'days');
            if (days === 1) dueLabel = '明天';
            else if (days <= 7) dueLabel = `${days}天后`;
            else dueLabel = dueDate.slice(5);
        }
    } else if (allDone && topicTasks.length > 0) {
        const lastDone = [...topicTasks].reverse().find(t => t.isCompleted);
        if (lastDone) {
            dueDate = lastDone.completedDate || lastDone.dueDate;
            dueLabel = '已完成';
        }
    }

    const roundInfo = `${doneCount}/${totalCount}轮`;

    return { topicName, tasks: topicTasks, tag, complexity, roundInfo, dueDate, dueLabel, isOverdue, isToday, allDone, doneCount, totalCount };
}

function getComplexityEmoji(complexity: string): string {
    if (complexity === 'easy') return '🟢';
    if (complexity === 'hard') return '🔴';
    return '🟡';
}

export function renderKanbanView(
    container: HTMLElement,
    plugin: IEbbinghausPlugin,
    allTasks: ReviewTask[],
    filterTag: string,
    searchQuery: string,
    onRender: () => void
): void {
    const todayStr = moment().format('YYYY-MM-DD');

    let filteredTasks = [...allTasks];
    if (filterTag !== 'all') {
        filteredTasks = filteredTasks.filter(t => t.tag === filterTag);
    }
    if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        filteredTasks = filteredTasks.filter(t => t.topicName.toLowerCase().includes(q));
    }

    const columns = buildKanbanColumns(filteredTasks, todayStr);

    const kanbanWrap = container.createDiv({ cls: 'ebb-kanban-wrap' });

    const swimlaneToggle = kanbanWrap.createDiv({ cls: 'ebb-kanban-swimlane-toggle' });
    swimlaneToggle.createEl('span', { text: '🏊 按标签分泳道' });
    const swimlaneCheck = swimlaneToggle.createEl('input', { type: 'checkbox', cls: 'ebb-kanban-swimlane-cb' });
    swimlaneCheck.checked = plugin.settings.kanbanSwimlaneEnabled;
    swimlaneCheck.onchange = async () => {
        plugin.settings.kanbanSwimlaneEnabled = swimlaneCheck.checked;
        await plugin.saveSettings();
        onRender();
    };

    const board = kanbanWrap.createDiv({ cls: plugin.settings.kanbanSwimlaneEnabled ? '' : 'ebb-kanban-board' });

    if (plugin.settings.kanbanSwimlaneEnabled) {
        renderSwimlaneBoard(board, columns, plugin, todayStr, onRender);
    } else {
        for (const col of columns) {
            renderKanbanColumn(board, col, plugin, todayStr, onRender);
        }
    }
}

function renderSwimlaneBoard(
    board: HTMLElement,
    columns: KanbanColumn[],
    plugin: IEbbinghausPlugin,
    todayStr: string,
    onRender: () => void
): void {
    const allTags = new Set<string>();
    for (const col of columns) {
        for (const t of col.tasks) {
            if (t.tag) allTags.add(t.tag);
        }
    }
    const sortedTags = Array.from(allTags).sort();

    if (sortedTags.length === 0) {
        for (const col of columns) {
            renderKanbanColumn(board, col, plugin, todayStr, onRender);
        }
        return;
    }

    const swimlaneBoard = board.createDiv({ cls: 'ebb-kanban-swimlane-board' });

    const headerRow = swimlaneBoard.createDiv({ cls: 'ebb-kanban-swimlane-header-row' });
    headerRow.createDiv({ cls: 'ebb-kanban-swimlane-corner', text: '标签 ↓ / 状态 →' });
    for (const col of columns) {
        const colHeader = headerRow.createDiv({ cls: 'ebb-kanban-swimlane-col-header' });
        colHeader.createEl('span', { cls: 'ebb-kanban-col-icon', text: col.icon });
        colHeader.createEl('span', { cls: 'ebb-kanban-col-title', text: col.title });
        const count = getUniqueTopicCount(col.tasks);
        colHeader.createEl('span', { cls: 'ebb-kanban-col-count', text: String(count) });
    }

    for (const tag of sortedTags) {
        const row = swimlaneBoard.createDiv({ cls: 'ebb-kanban-swimlane-row' });

        const tagCell = row.createDiv({ cls: 'ebb-kanban-swimlane-tag-cell' });
        const tagColor = getTagColor(tag, plugin.settings.tagColors);
        const tagDot = tagCell.createEl('span', { cls: 'ebb-kanban-swimlane-tag-dot' });
        setCssProps(tagDot, { backgroundColor: tagColor });
        tagCell.createEl('span', { cls: 'ebb-kanban-swimlane-tag-name', text: tag });

        for (const col of columns) {
            const cell = row.createDiv({ cls: 'ebb-kanban-swimlane-cell' });
            const colTasks = col.tasks.filter(t => t.tag === tag);
            setupDropZone(cell, col.id, plugin, todayStr, onRender);
            renderKanbanCards(cell, colTasks, col.id, plugin, todayStr, onRender);
        }
    }

    const untaggedRow = swimlaneBoard.createDiv({ cls: 'ebb-kanban-swimlane-row' });
    const untaggedCell = untaggedRow.createDiv({ cls: 'ebb-kanban-swimlane-tag-cell' });
    untaggedCell.createEl('span', { cls: 'ebb-kanban-swimlane-tag-name', text: '(无标签)' });

    for (const col of columns) {
        const cell = untaggedRow.createDiv({ cls: 'ebb-kanban-swimlane-cell' });
        const colTasks = col.tasks.filter(t => !t.tag);
        setupDropZone(cell, col.id, plugin, todayStr, onRender);
        renderKanbanCards(cell, colTasks, col.id, plugin, todayStr, onRender);
    }
}

function getUniqueTopicCount(tasks: ReviewTask[]): number {
    return new Set(tasks.map(t => t.topicName)).size;
}

function setupDropZone(
    dropZone: HTMLElement,
    columnId: KanbanColumnId,
    plugin: IEbbinghausPlugin,
    todayStr: string,
    onRender: () => void
): void {
    dropZone.setAttribute('data-column-id', columnId);
    let dragCounter = 0;

    dropZone.addEventListener('dragenter', (e: DragEvent) => {
        e.preventDefault();
        dragCounter++;
        dropZone.addClass('ebb-kanban-drag-over');
    });

    dropZone.addEventListener('dragover', (e: DragEvent) => {
        e.preventDefault();
        if (e.dataTransfer) {
            e.dataTransfer.dropEffect = 'move';
        }
        updateDropIndicator(dropZone, e.clientY);
    });

    dropZone.addEventListener('dragleave', () => {
        dragCounter--;
        if (dragCounter <= 0) {
            dragCounter = 0;
            dropZone.removeClass('ebb-kanban-drag-over');
            clearDropIndicator(dropZone);
        }
    });

    dropZone.addEventListener('drop', (e: DragEvent) => {
        e.preventDefault();
        dragCounter = 0;
        dropZone.removeClass('ebb-kanban-drag-over');
        clearDropIndicator(dropZone);
        const taskId = e.dataTransfer?.getData('text/plain');
        if (!taskId) return;

        const targetCol = (e.currentTarget as HTMLElement).getAttribute('data-column-id') as KanbanColumnId;
        if (!targetCol) return;

        void handleKanbanDrop(plugin, taskId, targetCol, todayStr).then(() => onRender());
    });
}

function renderKanbanColumn(
    board: HTMLElement,
    column: KanbanColumn,
    plugin: IEbbinghausPlugin,
    todayStr: string,
    onRender: () => void
): void {
    const colEl = board.createDiv({ cls: 'ebb-kanban-column' });

    const header = colEl.createDiv({ cls: 'ebb-kanban-col-header' });
    const headerLeft = header.createDiv({ cls: 'ebb-kanban-col-header-left' });
    headerLeft.createEl('span', { cls: 'ebb-kanban-col-icon', text: column.icon });
    headerLeft.createEl('span', { cls: 'ebb-kanban-col-title', text: column.title });
    const topicCount = getUniqueTopicCount(column.tasks);
    headerLeft.createEl('span', { cls: 'ebb-kanban-col-count', text: String(topicCount) });

    const cardList = colEl.createDiv({ cls: 'ebb-kanban-card-list' });
    setupDropZone(cardList, column.id, plugin, todayStr, onRender);
    renderKanbanCards(cardList, column.tasks, column.id, plugin, todayStr, onRender);
}

function updateDropIndicator(cardList: HTMLElement, clientY: number): void {
    const cards = Array.from(cardList.querySelectorAll<HTMLElement>('.ebb-kanban-card:not(.ebb-kanban-card-dragging)'));
    clearDropIndicator(cardList);

    if (cards.length === 0) return;

    let targetCard: HTMLElement | null = null;
    let insertBefore = true;

    for (const card of cards) {
        const rect = card.getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        if (clientY < midY) {
            targetCard = card;
            insertBefore = true;
            break;
        }
        targetCard = card;
        insertBefore = false;
    }

    if (targetCard) {
        if (insertBefore) {
            targetCard.addClass('ebb-kanban-drop-before');
        } else {
            targetCard.addClass('ebb-kanban-drop-after');
        }
    }
}

function clearDropIndicator(cardList: HTMLElement): void {
    const cards = Array.from(cardList.querySelectorAll('.ebb-kanban-card'));
    cards.forEach(c => {
        c.removeClass('ebb-kanban-drop-before');
        c.removeClass('ebb-kanban-drop-after');
    });
}

function renderKanbanCards(
    cardList: HTMLElement,
    tasks: ReviewTask[],
    columnId: KanbanColumnId,
    plugin: IEbbinghausPlugin,
    todayStr: string,
    onRender: () => void
): void {
    const grouped = getGroupedTasks(tasks);
    const topics = Object.keys(grouped).sort((a, b) => {
        const dateA = grouped[a]?.[0]?.dueDate ?? '';
        const dateB = grouped[b]?.[0]?.dueDate ?? '';
        return dateA.localeCompare(dateB);
    });

    for (const topic of topics) {
        const topicTasks = grouped[topic]!;
        const cardData = buildCardData(topic, topicTasks, todayStr);
        renderKanbanCard(cardList, cardData, columnId, plugin, todayStr, onRender);
    }
}

function renderKanbanCard(
    cardList: HTMLElement,
    cardData: KanbanCardData,
    columnId: KanbanColumnId,
    plugin: IEbbinghausPlugin,
    todayStr: string,
    onRender: () => void
): void {
    const card = cardList.createDiv({ cls: 'ebb-kanban-card' });
    card.setAttribute('draggable', 'true');
    card.setAttribute('data-topic', cardData.topicName);

    const firstTaskId = cardData.tasks[0]?.id || '';
    card.setAttribute('data-task-id', firstTaskId);

    if (cardData.allDone) {
        card.addClass('ebb-kanban-card-done');
    } else if (cardData.isOverdue) {
        card.addClass('ebb-kanban-card-overdue');
    } else if (cardData.isToday) {
        card.addClass('ebb-kanban-card-today');
    }

    card.addEventListener('dragstart', (e: DragEvent) => {
        if (e.dataTransfer) {
            e.dataTransfer.setData('text/plain', firstTaskId);
            e.dataTransfer.effectAllowed = 'move';
        }
        card.addClass('ebb-kanban-card-dragging');

        const ghost = card.cloneNode(true) as HTMLElement;
        setCssProps(ghost, {
            position: 'fixed',
            top: '-9999px',
            left: '-9999px',
            width: `${card.offsetWidth}px`,
            opacity: '0.85',
            transform: 'rotate(2deg) scale(1.02)',
            boxShadow: '0 8px 24px rgba(0,0,0,0.18)',
            pointerEvents: 'none',
            zIndex: '9999'
        });
        ghost.removeClass('ebb-kanban-card-dragging');
        ghost.removeClass('ebb-kanban-drop-before');
        ghost.removeClass('ebb-kanban-drop-after');
        document.body.appendChild(ghost);
        e.dataTransfer?.setDragImage(ghost, card.offsetWidth / 2, 20);
        requestAnimationFrame(() => ghost.remove());
    });

    card.addEventListener('dragend', () => {
        card.removeClass('ebb-kanban-card-dragging');
        document.querySelectorAll('.ebb-kanban-card').forEach(c => {
            (c as HTMLElement).removeClass('ebb-kanban-drop-before');
            (c as HTMLElement).removeClass('ebb-kanban-drop-after');
        });
        document.querySelectorAll('.ebb-kanban-card-list').forEach(l => {
            (l as HTMLElement).removeClass('ebb-kanban-drag-over');
        });
    });

    const cardHeader = card.createDiv({ cls: 'ebb-kanban-card-header' });

    const complexityEmoji = getComplexityEmoji(cardData.complexity);
    cardHeader.createEl('span', { cls: 'ebb-kanban-card-complexity', text: complexityEmoji });

    const titleEl = cardHeader.createEl('span', { cls: 'ebb-kanban-card-title', text: cardData.topicName });
    titleEl.title = cardData.topicName;

    const cardMeta = card.createDiv({ cls: 'ebb-kanban-card-meta' });

    if (cardData.tag) {
        const tagEl = cardMeta.createEl('span', { cls: 'ebb-kanban-card-tag', text: cardData.tag });
        const tagColor = getTagColor(cardData.tag, plugin.settings.tagColors);
        setCssProps(tagEl, {
            backgroundColor: `${tagColor}22`,
            color: tagColor,
            border: `1px solid ${tagColor}44`
        });
    }

    cardMeta.createEl('span', { cls: 'ebb-kanban-card-round', text: cardData.roundInfo });

    const cardFooter = card.createDiv({ cls: 'ebb-kanban-card-footer' });

    const dueEl = cardFooter.createEl('span', { cls: 'ebb-kanban-card-due' });
    if (cardData.isOverdue) {
        dueEl.addClass('ebb-kanban-due-overdue');
    } else if (cardData.isToday) {
        dueEl.addClass('ebb-kanban-due-today');
    } else if (cardData.allDone) {
        dueEl.addClass('ebb-kanban-due-done');
    }
    dueEl.textContent = cardData.dueLabel;

    const actions = cardFooter.createDiv({ cls: 'ebb-kanban-card-actions' });

    if (!cardData.allDone) {
        const pendingTask = cardData.tasks.find(t => !t.isCompleted);
        if (pendingTask) {
            const checkBtn = actions.createEl('button', { cls: 'ebb-kanban-card-btn ebb-kanban-btn-check', text: '✓' });
            checkBtn.title = '标记完成';
            checkBtn.onclick = async (e: MouseEvent) => {
                e.stopPropagation();
                if (hasPendingEarlierRound(pendingTask, plugin.settings.tasks)) {
                    new Notice('请先完成前面的轮次再复习此任务');
                    return;
                }
                pendingTask.isCompleted = true;
                pendingTask.smStatus = 'confirmed';
                pendingTask.completedDate = moment().format('YYYY-MM-DD');
                await plugin.saveSettings();
                onRender();
            };
        }
    } else {
        const uncheckBtn = actions.createEl('button', { cls: 'ebb-kanban-card-btn ebb-kanban-btn-uncheck', text: '↩' });
        uncheckBtn.title = '撤销完成';
        uncheckBtn.onclick = async (e: MouseEvent) => {
            e.stopPropagation();
            const lastDone = [...cardData.tasks].reverse().find(t => t.isCompleted);
            if (lastDone) {
                lastDone.isCompleted = false;
                lastDone.completedDate = undefined;
                if (lastDone.smStatus === 'confirmed') {
                    lastDone.smStatus = 'scheduled';
                }
                await plugin.saveSettings();
                onRender();
            }
        };
    }

    const mgrBtn = actions.createEl('button', { cls: 'ebb-kanban-card-btn ebb-kanban-btn-mgr', text: '⚙' });
    mgrBtn.title = '轮次管理';
    mgrBtn.onclick = (e: MouseEvent) => {
        e.stopPropagation();
        new RoundManagerModal(plugin.app, plugin, cardData.topicName, () => onRender()).open();
    };

    card.onclick = () => {
        new RoundManagerModal(plugin.app, plugin, cardData.topicName, () => onRender()).open();
    };
}

async function handleKanbanDrop(
    plugin: IEbbinghausPlugin,
    taskId: string,
    targetColumn: KanbanColumnId,
    todayStr: string
): Promise<void> {
    const task = plugin.settings.tasks.find(t => t.id === taskId);
    if (!task) return;

    const topicTasks = plugin.settings.tasks.filter(t => t.topicName === task.topicName);
    const allDone = topicTasks.every(t => t.isCompleted);
    const hasPending = topicTasks.some(t => !t.isCompleted);

    switch (targetColumn) {
        case 'todo': {
            if (allDone) {
                const lastDone = [...topicTasks].reverse().find(t => t.isCompleted);
                if (lastDone) {
                    lastDone.isCompleted = false;
                    lastDone.completedDate = undefined;
                    lastDone.dueDate = todayStr;
                    if (lastDone.smStatus === 'confirmed') {
                        lastDone.smStatus = 'scheduled';
                    }
                }
            } else if (hasPending) {
                const earliestPending = topicTasks
                    .filter(t => !t.isCompleted)
                    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];
                if (earliestPending && earliestPending.dueDate > todayStr) {
                    earliestPending.dueDate = todayStr;
                    earliestPending.smStatus = 'scheduled';
                }
            }
            await plugin.saveSettings();
            new Notice(`📌 已将「${task.topicName}」移至待复习`);
            break;
        }
        case 'inprogress': {
            if (allDone) {
                const lastDone = [...topicTasks].reverse().find(t => t.isCompleted);
                if (lastDone) {
                    lastDone.isCompleted = false;
                    lastDone.completedDate = undefined;
                    lastDone.dueDate = moment().add(1, 'days').format('YYYY-MM-DD');
                    if (lastDone.smStatus === 'confirmed') {
                        lastDone.smStatus = 'scheduled';
                    }
                }
            } else if (hasPending) {
                const earliestPending = topicTasks
                    .filter(t => !t.isCompleted)
                    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];
                if (earliestPending && earliestPending.dueDate <= todayStr) {
                    const shouldComplete = await showConfirm(
                        plugin.app,
                        `「${task.topicName}」当前轮次已到期，是否标记为完成？\n\n选择"确认"将完成当前轮次并等待下一轮；选择"取消"仅将任务移至进行中。`,
                        '确认完成'
                    );
                    if (shouldComplete) {
                        earliestPending.isCompleted = true;
                        earliestPending.smStatus = 'confirmed';
                        earliestPending.completedDate = todayStr;
                    }
                }
            }
            await plugin.saveSettings();
            const stillPending = plugin.settings.tasks.filter(t => t.topicName === task.topicName && !t.isCompleted).length;
            if (stillPending === 0) {
                new Notice(`✅「${task.topicName}」全部轮次已完成`);
            } else {
                new Notice(`📅「${task.topicName}」已移至进行中，剩余 ${stillPending} 轮`);
            }
            break;
        }
        case 'done': {
            for (const t of topicTasks) {
                if (!t.isCompleted) {
                    t.isCompleted = true;
                    t.smStatus = 'confirmed';
                    t.completedDate = todayStr;
                }
            }
            await plugin.saveSettings();
            new Notice(`✅ 已将「${task.topicName}」全部标记为完成`);
            break;
        }
    }
}