import { ItemView, WorkspaceLeaf, moment, Notice } from 'obsidian';
import { VIEW_TYPE_EBBINGHAUS, ReviewTask, IEbbinghausPlugin } from '../types';
import { getTaskRounds, getPointLoadLevel, getDayPointLoad, getTaskPoints, getTagColor, ensureTagColors, setCssProps } from '../utils';
import { rescheduleTasksToToday, rescheduleTasksToNearest, findBestDateForTask, hasPendingEarlierRound, getOccupiedMap } from '../utils/scheduler';
import {
    renderMiniCalendar,
    CalendarViewMode,
    getTopicStatusInfo,
    renderMiniProgressBar
} from '../ui/shared-ui';
import { RoundManagerModal } from '../modals/round-manager-modal';
import { createNewTasksForTopic, getRecommendedNextDate } from '../utils/round-manager';

export class EbbinghausView extends ItemView {
    plugin: IEbbinghausPlugin;
    currentMonth: moment.Moment;
    viewMode: 'today' | 'specific_date' = 'today';
    selectedDate: string = moment().format('YYYY-MM-DD');
    expandedTopic: string | null = null;
    searchQuery: string = '';
    collapsedGroups: Set<string> = new Set();
    calViewMode: CalendarViewMode = 'month';
    calSlideDirection: 'left' | 'right' | null = null;
    private searchTimer: number | null = null;
    private isComposing: boolean = false;
    private _rafId: number | null = null;
    private _renderDebounceTimer: number | null = null;
    private _outsideClickHandler: ((e: MouseEvent) => void) | null = null;
    private _outsideClickTimeout: number | null = null;
    private _rafRetryCount: number = 0;
    private static readonly MAX_RAF_RETRIES = 10;

    constructor(leaf: WorkspaceLeaf, plugin: IEbbinghausPlugin) {
        super(leaf);
        this.plugin = plugin;
        this.currentMonth = moment();
        this.calViewMode = (plugin.settings.calViewMode as CalendarViewMode) || 'month';
        if (plugin.settings.collapsedGroups && Array.isArray(plugin.settings.collapsedGroups)) {
            this.collapsedGroups = new Set(plugin.settings.collapsedGroups);
        }
    }

    private async persistCollapsedGroups() {
        this.plugin.settings.collapsedGroups = [...this.collapsedGroups];
        await this.plugin.saveSettings();
    }

    private async persistCalViewMode() {
        this.plugin.settings.calViewMode = this.calViewMode;
        await this.plugin.saveSettings();
    }

    getViewType() { return VIEW_TYPE_EBBINGHAUS; }
    getDisplayText() { return '艾宾浩斯复习'; }
    getIcon() { return 'calendar-check'; }

    async onOpen() { this.render(); }
    async onClose() { this.cleanup(); }

    private cleanup() {
        if (this._rafId) { cancelAnimationFrame(this._rafId); this._rafId = null; }
        if (this._renderDebounceTimer) { clearTimeout(this._renderDebounceTimer); this._renderDebounceTimer = null; }
        if (this.searchTimer) { clearTimeout(this.searchTimer); this.searchTimer = null; }
        if (this._outsideClickHandler) {
            document.removeEventListener('mousedown', this._outsideClickHandler);
            this._outsideClickHandler = null;
        }
        if (this._outsideClickTimeout) { clearTimeout(this._outsideClickTimeout); this._outsideClickTimeout = null; }
        const tooltip = document.body.querySelector('.ebb-cal-tooltip');
        if (tooltip) tooltip.remove();
    }

    render() {
        if (this._renderDebounceTimer) { clearTimeout(this._renderDebounceTimer); this._renderDebounceTimer = null; }
        if (this._rafId) { cancelAnimationFrame(this._rafId); this._rafId = null; }
        if (!this.containerEl.isConnected) {
            if (this._rafRetryCount >= EbbinghausView.MAX_RAF_RETRIES) {
                this._rafRetryCount = 0;
                return;
            }
            this._rafRetryCount++;
            this._rafId = requestAnimationFrame(() => { this.render(); });
            return;
        }
        this._rafRetryCount = 0;
        this._renderDebounceTimer = window.setTimeout(() => {
            this._renderDebounceTimer = null;
            try {
                this.renderInternal();
            } catch (err) {
                console.error('[EbbView] 渲染崩溃:', err);
                let container: HTMLElement;
                try {
                    container = this.contentEl;
                    if (container && container.isConnected) {
                        container.empty();
                        container.addClass('ebb-unified-container');
                        const errDiv = container.createDiv({ cls: 'ebb-dash-error' });
                        const titleEl = errDiv.createEl('div', { text: '⚠️ 视图渲染出错' });
                        setCssProps(titleEl, { fontSize: '1.1em', fontWeight: '600', color: '#e53935', marginBottom: '6px' });
                        const msgEl = errDiv.createEl('div', { text: String(err instanceof Error ? err.message : err) });
                        setCssProps(msgEl, { fontSize: '0.8em', color: 'var(--text-faint)', wordBreak: 'break-word' });
                    }
                } catch (_) {}
            }
        }, 50);
    }

    private renderInternal() {
        let container: HTMLElement;
        try {
            container = this.contentEl;
            if (!container) return;
        } catch (e) { return; }

        container.empty();
        container.addClass('ebb-unified-container');

        this.renderQuickActionsView(container);
    }

    private renderQuickActionsView(container: HTMLElement) {
        const tasks: ReviewTask[] = this.plugin.settings.tasks;
        const todayStr = moment().format('YYYY-MM-DD');

        this.renderPointsPanel(container, tasks, todayStr);
        this.renderOverdueNotice(container, tasks, todayStr);

        renderMiniCalendar(container, {
            currentMonth: this.currentMonth,
            selectedDate: this.selectedDate,
            viewMode: this.calViewMode,
            tasks: tasks,
            plugin: this.plugin,
            slideDirection: this.calSlideDirection,
            onDateSelect: (dateStr: string) => {
                this.selectedDate = dateStr;
                this.viewMode = 'specific_date';
                this.calSlideDirection = null;
                this.render();
            },
            onMonthChange: (newMonth: moment.Moment) => {
                const direction = newMonth.isAfter(this.currentMonth, 'month') ? 'left' : 'right';
                this.currentMonth = newMonth;
                this.calSlideDirection = direction;
                this.render();
            },
            onViewModeChange: (mode: CalendarViewMode) => {
                this.calViewMode = mode;
                this.calSlideDirection = null;
                this.persistCalViewMode();
                this.render();
            },
            onTaskDrop: async (taskId: string, newDate: string) => {
                const targetTask = this.plugin.settings.tasks.find(t => t.id === taskId);
                if (targetTask && targetTask.dueDate !== newDate) {
                    targetTask.dueDate = newDate;
                    await this.plugin.saveSettings();
                    new Notice(`已将「${targetTask.topicName}」移至 ${newDate.slice(5)}`);
                    this.render();
                }
            }
        });

        this.renderTodayTaskSection(container, todayStr);
    }

    private renderTodayTaskSection(container: HTMLElement, todayStr: string) {
        const taskSection = container.createDiv({ cls: 'ebb-task-section' });

        const allTasks: ReviewTask[] = this.plugin.settings.tasks;
        const allTags = Array.from(new Set(allTasks.map(t => t.tag).filter(Boolean))) as string[];
        const updatedTagColors = ensureTagColors(allTags, this.plugin.settings.tagColors);
        if (Object.keys(updatedTagColors).length !== Object.keys(this.plugin.settings.tagColors).length) {
            this.plugin.settings.tagColors = updatedTagColors;
            void this.plugin.saveSettings();
        }

        const controlBar = taskSection.createDiv({ cls: 'ebb-controls' });

        const selectMode = controlBar.createEl('select', { cls: 'ebb-input' });
        selectMode.createEl('option', { text: '🎯 今日及逾期待办', value: 'today' });
        selectMode.createEl('option', { text: '📅 查看指定日期', value: 'specific_date' });
        selectMode.value = this.viewMode;

        let datePicker: HTMLInputElement | null = null;
        if (this.viewMode === 'specific_date') {
            datePicker = controlBar.createEl('input', { type: 'date', cls: 'ebb-input' });
            datePicker.value = this.selectedDate;
            datePicker.onchange = () => { this.selectedDate = datePicker!.value; this.render(); };
        }

        selectMode.onchange = () => {
            this.viewMode = selectMode.value as 'today' | 'specific_date';
            if (this.viewMode === 'specific_date' && !this.selectedDate) {
                this.selectedDate = moment().format('YYYY-MM-DD');
            }
            this.render();
        };

        if (this.viewMode === 'today') {
            const exportBtn = controlBar.createEl('button', { cls: 'ebb-btn-export' });
            exportBtn.textContent = '📥导入日记';
            exportBtn.onclick = () => { void this.plugin.exportToDailyNote(); };
        }

        const searchWrap = controlBar.createDiv({ cls: 'ebb-search-wrap' });
        const searchInput = searchWrap.createEl('input', { type: 'text', cls: 'ebb-search-input', placeholder: '🔍 搜索主题...' });
        searchInput.value = this.searchQuery;
        searchInput.addEventListener('compositionstart', () => { this.isComposing = true; });
        searchInput.addEventListener('compositionend', () => {
            this.isComposing = false;
            this.searchQuery = searchInput.value;
            if (this.searchTimer) clearTimeout(this.searchTimer);
            this.searchTimer = window.setTimeout(() => { this.render(); }, 400);
        });
        searchInput.oninput = () => {
            this.searchQuery = searchInput.value;
            if (this.isComposing) return;
            if (this.searchTimer) clearTimeout(this.searchTimer);
            this.searchTimer = window.setTimeout(() => { this.render(); }, 400);
        };

        const taskRounds = getTaskRounds(allTasks);
        const templates = this.plugin.settings.complexityConfigs;
        const pointLimit = this.plugin.settings.dailyPointLimit || 14;

        if (this.viewMode === 'today' || this.viewMode === 'specific_date') {
            const targetDate = this.viewMode === 'today' ? todayStr : this.selectedDate;
            const confirmedTasks = allTasks.filter(t => !t.isCompleted && t.dueDate === targetDate);
            const dayPoints = getDayPointLoad(targetDate, confirmedTasks, taskRounds, templates);
            const dayTasks = confirmedTasks.length;
            const totalTasksOnDay = allTasks.filter(t => !t.isCompleted && t.dueDate === targetDate).length;
            const ratio = Math.min(100, Math.round((dayPoints / pointLimit) * 100));
            const level = getPointLoadLevel(dayPoints, pointLimit);

            const summaryBar = taskSection.createDiv({ cls: 'ebb-day-summary' });
            summaryBar.createEl('span', { cls: 'ebb-day-summary-label', text: this.viewMode === 'today' ? '今日积分' : `${targetDate.slice(5)} 积分` });
            const summaryTrack = summaryBar.createDiv({ cls: 'ebb-day-summary-track' });
            const summaryFill = summaryTrack.createDiv({ cls: 'ebb-day-summary-fill' });
            setCssProps(summaryFill, { width: `${ratio}%` });
            if (level === 'over') summaryFill.addClass('ebb-summary-over');
            else if (level === 'warn') summaryFill.addClass('ebb-summary-warn');
            else summaryFill.addClass('ebb-summary-ok');
            summaryBar.createEl('span', { cls: 'ebb-day-summary-value', text: `${dayPoints} / ${pointLimit}` });
            summaryBar.createEl('span', { cls: 'ebb-day-summary-count', text: `(${dayTasks} 个确定任务${totalTasksOnDay > dayTasks ? `, 共${totalTasksOnDay}个` : ''})` });
        }

        let displayTasks: ReviewTask[] = allTasks;

        if (this.viewMode === 'today') {
            displayTasks = displayTasks.filter((task: ReviewTask) => !task.isCompleted && task.dueDate <= todayStr);
        } else if (this.viewMode === 'specific_date') {
            displayTasks = displayTasks.filter((task: ReviewTask) => task.dueDate === this.selectedDate);
        }

        if (this.searchQuery.trim()) {
            const q = this.searchQuery.trim().toLowerCase();
            displayTasks = displayTasks.filter(t => t.topicName.toLowerCase().includes(q));
        }

        displayTasks.sort((a: ReviewTask, b: ReviewTask) => a.dueDate.localeCompare(b.dueDate));

        if (displayTasks.length === 0) {
            const emptyContainer = taskSection.createDiv({ cls: 'ebb-empty' });
            setCssProps(emptyContainer.createEl('div', { text: '☕' }), { fontSize: '3em' });
            setCssProps(emptyContainer.createEl('div', { text: '当前视图下没有复习任务' }), { marginTop: '10px' });
            return;
        }

        const hasAnyTag = displayTasks.some(t => t.tag);
        if (hasAnyTag) {
            this.renderGroupedTasks(taskSection, displayTasks, allTasks, taskRounds, todayStr);
        } else {
            this.renderCardLayout(taskSection, displayTasks, allTasks, taskRounds, todayStr);
        }
    }

    private async handleToggleComplete(taskId: string, isCurrentlyCompleted: boolean) {
        const targetTask = this.plugin.settings.tasks.find((t: ReviewTask) => t.id === taskId);
        if (!targetTask) return;

        if (isCurrentlyCompleted) {
            targetTask.isCompleted = false;
            targetTask.completedDate = undefined;
            if (targetTask.smStatus === 'confirmed') {
                targetTask.smStatus = 'scheduled';
            }
            await this.plugin.saveSettings();
            this.render();
            return;
        }

        if (hasPendingEarlierRound(targetTask, this.plugin.settings.tasks)) {
            new Notice('请先完成前面的轮次再复习此任务');
            return;
        }

        targetTask.isCompleted = true;
        targetTask.smStatus = 'confirmed';
        targetTask.completedDate = moment().format('YYYY-MM-DD');
        await this.plugin.saveSettings();
        this.render();
    }

    private renderGroupedTasks(taskSection: HTMLElement, displayTasks: ReviewTask[], allTasks: ReviewTask[], taskRounds: Record<string, number>, todayStr: string) {
        const tagMap = new Map<string, ReviewTask[]>();
        for (const t of displayTasks) {
            const key = t.tag || '(无标签)';
            if (!tagMap.has(key)) tagMap.set(key, []);
            tagMap.get(key)!.push(t);
        }

        const validKeys = new Set(tagMap.keys());
        for (const k of this.collapsedGroups) {
            if (!validKeys.has(k)) this.collapsedGroups.delete(k);
        }

        const groups = Array.from(tagMap.entries())
            .map(([label, tasks]) => ({ label, tasks }))
            .sort((a, b) => {
                if (a.label === '(无标签)') return 1;
                if (b.label === '(无标签)') return -1;
                return b.tasks.length - a.tasks.length;
            });

        const wrap = taskSection.createDiv({ cls: 'ebb-grouped-wrap' });

        for (const g of groups) {
            const isCollapsed = this.collapsedGroups.has(g.label);
            const section = wrap.createDiv({ cls: `ebb-group-section ${isCollapsed ? 'ebb-group-collapsed' : ''}` });

            const header = section.createDiv({ cls: 'ebb-group-header' });
            const color = g.label === '(无标签)' ? 'var(--text-muted)' : getTagColor(g.label, this.plugin.settings.tagColors);

            const dot = header.createEl('span', { cls: 'ebb-group-dot' });
            setCssProps(dot, { backgroundColor: color });

            header.createEl('span', { cls: 'ebb-group-label', text: g.label });

            const topicCount = new Set(g.tasks.map(t => t.topicName)).size;
            header.createEl('span', { cls: 'ebb-group-count', text: `${g.tasks.length} 个任务 · ${topicCount} 个主题` });

            const toggle = header.createEl('span', { cls: 'ebb-group-toggle', text: isCollapsed ? '▶' : '▼' });
            setCssProps(toggle, { fontSize: '0.7em', color: 'var(--text-faint)', marginLeft: 'auto' });

            header.onclick = () => {
                if (this.collapsedGroups.has(g.label)) {
                    this.collapsedGroups.delete(g.label);
                } else {
                    this.collapsedGroups.add(g.label);
                }
                this.persistCollapsedGroups();
                this.render();
            };

            const body = section.createDiv({ cls: 'ebb-group-body' });

            this.renderCardLayout(body, g.tasks, allTasks, taskRounds, todayStr);
        }
    }

    private renderCardLayout(taskSection: HTMLElement, displayTasks: ReviewTask[], allTasks: ReviewTask[], taskRounds: Record<string, number>, todayStr: string) {
        const listContainer = taskSection.createEl('ul', { cls: 'ebb-list' });

        displayTasks.forEach((task: ReviewTask, index: number) => {
            const li = listContainer.createEl('li', { cls: 'ebb-task-item ebb-task-item-enter' });
            setCssProps(li, { animationDelay: `${Math.min(index * 30, 300)}ms` });
            li.draggable = true;

            const currentRound = taskRounds[task.id] || 1;
            const colorIdx = (currentRound - 1) % 8;

            if (!task.isCompleted) {
                li.addClass(`ebb-round-bg-${colorIdx}`);
                if (task.dueDate < todayStr) {
                    li.addClass('ebb-task-overdue');
                }
            } else {
                setCssProps(li, { backgroundColor: 'var(--background-secondary)', borderColor: 'transparent', opacity: '0.6' });
            }

            li.addEventListener('dragstart', (e: DragEvent) => {
                e.dataTransfer!.setData('text/ebb-task-id', task.id);
                e.dataTransfer!.effectAllowed = 'move';
                li.addClass('ebb-task-dragging');
            });
            li.addEventListener('dragend', () => {
                li.removeClass('ebb-task-dragging');
            });

            const checkbox = li.createEl('input', { type: 'checkbox', cls: 'ebb-checkbox' });
            checkbox.checked = task.isCompleted;

            const contentDiv = li.createDiv({ cls: 'ebb-task-content' });
            const title = contentDiv.createEl('span', { cls: 'ebb-task-title ebb-clickable-title', text: task.topicName });
            if (task.isCompleted) title.addClass('is-completed');

            title.onclick = (e: MouseEvent) => {
                e.stopPropagation();
                this.expandedTopic = this.expandedTopic === task.topicName ? null : task.topicName;
                this.render();
            };

            const info = getTopicStatusInfo(
                allTasks.filter(t => t.topicName === task.topicName),
                todayStr
            );
            renderMiniProgressBar(contentDiv, info.ratio, info.rowColor, 3, '40px');

            const tagsDiv = contentDiv.createDiv({ cls: 'ebb-tags-container' });

            const dateTag = tagsDiv.createEl('span', { cls: 'ebb-tag-date' });
            if (task.dueDate < todayStr && !task.isCompleted) {
                dateTag.addClass('is-overdue'); dateTag.textContent = `逾期: ${task.dueDate.slice(5)}`;
            } else if (task.dueDate === todayStr) {
                dateTag.addClass('is-today'); dateTag.textContent = '今日';
            } else {
                dateTag.textContent = task.dueDate.slice(5);
            }

            const taskPoints = getTaskPoints(task, taskRounds, this.plugin.settings.complexityConfigs);
            const roundBadge = tagsDiv.createEl('span', { cls: 'ebb-round-badge', text: `第 ${currentRound} 轮 ${taskPoints}分` });
            if (!task.isCompleted) {
                roundBadge.addClass(`ebb-round-color-${colorIdx}`);
            } else {
                setCssProps(roundBadge, { backgroundColor: 'var(--background-modifier-border)', color: 'var(--text-muted)', border: 'none' });
            }

            if (task.tag) {
                const customTag = tagsDiv.createEl('span', { cls: 'ebb-custom-tag', text: task.tag });
                const tagColor = getTagColor(task.tag, this.plugin.settings.tagColors);
                setCssProps(customTag, { backgroundColor: tagColor + '22', color: tagColor, borderColor: tagColor + '44' });
                if (task.isCompleted) setCssProps(customTag, { opacity: '0.7' });
            }

            const deleteBtn = li.createEl('button', { text: '✕', cls: 'ebb-delete-btn' });
            const rescheduleBtn = li.createEl('button', { text: '📅', cls: 'ebb-reschedule-btn' });

            const addRoundBtn = li.createEl('button', { text: '+轮', cls: 'ebb-add-round-btn' });
            addRoundBtn.title = '快速添加一轮复习';
            setCssProps(addRoundBtn, { fontSize: '0.72em', padding: '2px 7px', borderRadius: '5px', border: '1px solid var(--interactive-accent)', color: 'var(--interactive-accent)', cursor: 'pointer', background: 'transparent', fontWeight: '600', transition: 'all 0.15s' });
            addRoundBtn.onmouseenter = () => { setCssProps(addRoundBtn, { background: 'var(--interactive-accent)', color: '#fff' }); };
            addRoundBtn.onmouseleave = () => { setCssProps(addRoundBtn, { background: 'transparent', color: 'var(--interactive-accent)' }) };
            addRoundBtn.onclick = async (e: MouseEvent) => {
                e.stopPropagation();
                const recommendedDate = getRecommendedNextDate(this.plugin.settings.tasks, task.topicName, this.plugin.settings.complexityConfigs);
                const newTasks = createNewTasksForTopic(this.plugin.settings.tasks, { topicName: task.topicName, dueDate: recommendedDate, count: 1 }, this.plugin.settings.complexityConfigs);
                if (newTasks.length > 0) {
                    this.plugin.settings.tasks.push(...newTasks);
                    await this.plugin.saveSettings();
                    new Notice(`✅ 已为「${task.topicName}」添加 1 个复习轮次`);
                    this.render();
                } else {
                    new Notice('⚠️ 该主题没有已有任务，无法追加轮次');
                }
            };

            const managerBtn = li.createEl('button', { text: '⚙', cls: 'ebb-manager-btn' });
            managerBtn.title = '轮次详情管理 (添加/编辑/删除)';
            setCssProps(managerBtn, { fontSize: '1em', padding: '2px 6px', borderRadius: '5px', border: '1px solid var(--background-modifier-border)', color: 'var(--text-faint)', cursor: 'pointer', background: 'transparent', transition: 'all 0.15s' });
            managerBtn.onmouseenter = () => { setCssProps(managerBtn, { color: 'var(--interactive-accent)', borderColor: 'var(--interactive-accent)' }); };
            managerBtn.onmouseleave = () => { setCssProps(managerBtn, { color: 'var(--text-faint)', borderColor: 'var(--background-modifier-border)' }); };
            managerBtn.onclick = (e: MouseEvent) => {
                e.stopPropagation();
                new RoundManagerModal(this.app, this.plugin, task.topicName, () => this.render()).open();
            };

            checkbox.onchange = async () => {
                if (!checkbox.checked) {
                    const targetTask = this.plugin.settings.tasks.find((t: ReviewTask) => t.id === task.id);
                    if (targetTask) {
                        targetTask.isCompleted = false;
                        targetTask.completedDate = undefined;
                        if (targetTask.smStatus === 'confirmed') {
                            targetTask.smStatus = 'scheduled';
                        }
                    }
                    await this.plugin.saveSettings();
                    this.render();
                    return;
                }

                const targetTask = this.plugin.settings.tasks.find((t: ReviewTask) => t.id === task.id);
                if (!targetTask) return;

                if (hasPendingEarlierRound(targetTask, this.plugin.settings.tasks)) {
                    checkbox.checked = false;
                    new Notice('请先完成前面的轮次再复习此任务');
                    return;
                }

                li.addClass('ebb-task-completing');
                await new Promise(r => setTimeout(r, 400));
                targetTask.isCompleted = true;
                targetTask.smStatus = 'confirmed';
                targetTask.completedDate = moment().format('YYYY-MM-DD');
                await this.plugin.saveSettings();
                this.render();
            };

            deleteBtn.onclick = async () => {
                li.addClass('ebb-task-removing');
                await new Promise(r => setTimeout(r, 300));
                const deletedTask = this.plugin.settings.tasks.find((t: ReviewTask) => t.id === task.id);
                this.plugin.settings.tasks = this.plugin.settings.tasks.filter((t: ReviewTask) => t.id !== task.id);
                if (deletedTask) {
                    await this.plugin.pushUndo({ id: `undo-${Date.now()}`, type: 'delete_topic', description: `删除「${deletedTask.topicName}」第${taskRounds[task.id] || 1}轮`, deletedTasks: [deletedTask], timestamp: Date.now() });
                }
                await this.plugin.saveSettings();
                this.render();
            };

            rescheduleBtn.onclick = () => {
                setCssProps(rescheduleBtn, { display: 'none' });
                const dateInput = document.createElement('input');
                dateInput.type = 'date';
                dateInput.value = task.dueDate;
                dateInput.addClass('ebb-inline-date-picker');
                rescheduleBtn.parentNode!.insertBefore(dateInput, rescheduleBtn);
                dateInput.focus();
                const done = () => {
                    if (document.body.contains(dateInput)) dateInput.remove();
                    setCssProps(rescheduleBtn, { display: '' });
                    dateInput.removeEventListener('change', done);
                    dateInput.removeEventListener('blur', done);
                };
                dateInput.onchange = async () => {
                    if (dateInput.value && dateInput.value !== task.dueDate) {
                        const targetTask = this.plugin.settings.tasks.find((t: ReviewTask) => t.id === task.id);
                        if (targetTask) {
                            targetTask.dueDate = dateInput.value;
                            await this.plugin.saveSettings();
                            this.render();
                        }
                    }
                    done();
                };
                dateInput.onblur = done;
            };

            if (this.expandedTopic === task.topicName) {
                this.renderTimeline(li, task.topicName, allTasks, taskRounds);
            }
        });
    }

    renderTimeline(containerEl: HTMLElement, topicName: string, allTasks: ReviewTask[], taskRounds: Record<string, number>) {
        const timelineWrap = containerEl.createDiv({ cls: 'ebb-timeline-wrap' });
        const headerRow = timelineWrap.createDiv({ cls: 'ebb-timeline-header' });
        headerRow.createEl('span', { text: `📖 ${topicName} — 完整复习时间线`, cls: 'ebb-timeline-title' });
        const collapseBtn = headerRow.createEl('span', { text: '收起 ▲', cls: 'ebb-timeline-collapse' });
        collapseBtn.onclick = (e: MouseEvent) => {
            e.stopPropagation();
            this.expandedTopic = null;
            this.render();
        };

        const topicTasks = allTasks.filter(t => t.topicName === topicName);
        topicTasks.sort((a, b) => (taskRounds[a.id] || 1) - (taskRounds[b.id] || 1));

        const totalRounds = topicTasks.length;
        const completedRounds = topicTasks.filter(t => t.isCompleted).length;
        const progressPct = totalRounds > 0 ? Math.round((completedRounds / totalRounds) * 100) : 0;

        const progressRow = timelineWrap.createDiv({ cls: 'ebb-timeline-progress' });
        progressRow.createEl('span', { cls: 'ebb-tl-progress-label', text: `进度: ${completedRounds}/${totalRounds} 轮` });
        const progressTrack = progressRow.createDiv({ cls: 'ebb-tl-progress-track' });
        const progressFill = progressTrack.createDiv({ cls: 'ebb-tl-progress-fill' });
        setCssProps(progressFill, { width: `${progressPct}%` });
        if (progressPct >= 80) progressFill.addClass('ebb-tl-fill-high');
        else if (progressPct >= 40) progressFill.addClass('ebb-tl-fill-mid');
        else progressFill.addClass('ebb-tl-fill-low');

        const nodesRow = timelineWrap.createDiv({ cls: 'ebb-timeline-nodes' });
        const todayStr = moment().format('YYYY-MM-DD');

        topicTasks.forEach((t, idx) => {
            const roundNum = taskRounds[t.id] || (idx + 1);
            const colorIdx = (roundNum - 1) % 8;
            const node = nodesRow.createDiv({ cls: `ebb-tl-node ${t.isCompleted ? 'ebb-tl-done' : ''} ebb-tl-node-${colorIdx}` });
            node.setAttribute('data-task-id', t.id);
            setCssProps(node, { cursor: 'pointer' });

            const dot = node.createDiv({ cls: 'ebb-tl-dot' });
            dot.createEl('span', { text: String(roundNum), cls: t.isCompleted ? 'ebb-tl-check-icon' : 'ebb-tl-round-num' });

            const info = node.createDiv({ cls: 'ebb-tl-info' });
            const dateLabel = info.createEl('span', { cls: 'ebb-tl-date', text: t.dueDate.slice(5) });
            if (t.dueDate < todayStr && !t.isCompleted) dateLabel.addClass('ebb-tl-overdue');
            else if (t.dueDate === todayStr) dateLabel.addClass('ebb-tl-today');
            info.createEl('span', { cls: 'ebb-tl-round-label', text: `第${roundNum}轮 ${getTaskPoints(t, taskRounds, this.plugin.settings.complexityConfigs)}分` });

            if (idx < topicTasks.length - 1) {
                const connector = nodesRow.createDiv({ cls: 'ebb-tl-connector' });
                const nextTask = topicTasks[idx + 1]!;
                const nextDone = nextTask.isCompleted;
                const isNextOverdue = !nextTask.isCompleted && nextTask.dueDate < todayStr;

                if (t.isCompleted && nextDone) {
                    connector.addClass('ebb-tl-connector-completed');
                } else if (!t.isCompleted && !nextDone) {
                    if (isNextOverdue || t.dueDate < todayStr) {
                        connector.addClass('ebb-tl-connector-overdue');
                    } else {
                        connector.addClass('ebb-tl-connector-upcoming');
                    }
                } else {
                    connector.addClass('ebb-tl-connector-transition');
                }
            }
        });

        nodesRow.addEventListener('click', (e: MouseEvent) => {
            const target = (e.target as HTMLElement).closest('.ebb-tl-node');
            if (!target) return;
            e.stopPropagation();
            const taskId = target.getAttribute('data-task-id');
            if (!taskId) return;
            const clickedTask = topicTasks.find(t => t.id === taskId);
            if (!clickedTask) return;
            void this.handleToggleComplete(clickedTask.id, clickedTask.isCompleted);
        });
    }

    private renderPointsPanel(container: HTMLElement, tasks: ReviewTask[], todayStr: string) {
        const templates = this.plugin.settings.complexityConfigs;
        const taskRounds = getTaskRounds(tasks);
        const pointLimit = this.plugin.settings.dailyPointLimit || 14;

        const todayCompleted = tasks.filter(t => t.isCompleted && t.dueDate === todayStr);
        const todayPoints = todayCompleted.reduce((sum, t) => sum + getTaskPoints(t, taskRounds, templates), 0);

        const weekStart = moment(todayStr).subtract(6, 'days').format('YYYY-MM-DD');
        const weekCompleted = tasks.filter(t => t.isCompleted && t.dueDate >= weekStart && t.dueDate <= todayStr);
        const weekPoints = weekCompleted.reduce((sum, t) => sum + getTaskPoints(t, taskRounds, templates), 0);

        const totalCompleted = tasks.filter(t => t.isCompleted);
        const totalPoints = totalCompleted.reduce((sum, t) => sum + getTaskPoints(t, taskRounds, templates), 0);

        let streak = 0;
        let checkDate = moment(todayStr);
        while (true) {
            const dayStr = checkDate.format('YYYY-MM-DD');
            const dayDone = tasks.some(t => t.isCompleted && t.dueDate === dayStr);
            if (dayDone) {
                streak++;
                checkDate.subtract(1, 'day');
            } else {
                break;
            }
        }

        const panel = container.createDiv({ cls: 'ebb-points-panel' });

        const streakItem = panel.createDiv({ cls: 'ebb-points-item' });
        streakItem.createEl('span', { cls: 'ebb-points-value ebb-points-streak', text: `${streak}🔥` });
        streakItem.createEl('span', { cls: 'ebb-points-label', text: '连续' });

        panel.createEl('span', { cls: 'ebb-points-sep', text: '|' });

        const todayItem = panel.createDiv({ cls: 'ebb-points-item' });
        todayItem.createEl('span', { cls: 'ebb-points-value ebb-points-today', text: `${todayPoints}` });
        todayItem.createEl('span', { cls: 'ebb-points-label', text: `今日/${pointLimit}` });

        panel.createEl('span', { cls: 'ebb-points-sep', text: '|' });

        const weekItem = panel.createDiv({ cls: 'ebb-points-item' });
        weekItem.createEl('span', { cls: 'ebb-points-value ebb-points-week', text: `${weekPoints}` });
        weekItem.createEl('span', { cls: 'ebb-points-label', text: '本周' });

        panel.createEl('span', { cls: 'ebb-points-sep', text: '|' });

        const totalItem = panel.createDiv({ cls: 'ebb-points-item' });
        totalItem.createEl('span', { cls: 'ebb-points-value ebb-points-total', text: `${totalPoints}` });
        totalItem.createEl('span', { cls: 'ebb-points-label', text: '累计' });
    }

    private renderOverdueNotice(container: HTMLElement, tasks: ReviewTask[], todayStr: string) {
        const overdueTasks = tasks.filter(t => !t.isCompleted && t.dueDate < todayStr);
        if (overdueTasks.length === 0) return;

        const notice = container.createDiv({ cls: 'ebb-overdue-notice' });

        const header = notice.createDiv({ cls: 'ebb-overdue-header' });
        header.createEl('span', { cls: 'ebb-overdue-notice-icon', text: '⚠️' });
        header.createEl('span', { cls: 'ebb-overdue-notice-text', text: `${overdueTasks.length} 个任务已逾期` });

        const maxOverdue = overdueTasks.reduce((max, t) => {
            const days = moment(todayStr).diff(moment(t.dueDate), 'days');
            return days > max ? days : max;
        }, 0);
        const detail = header.createEl('span', { cls: 'ebb-overdue-detail', text: `（最久逾期 ${maxOverdue} 天）` });

        const actions = notice.createDiv({ cls: 'ebb-overdue-actions' });

        const todayBtn = actions.createEl('button', { cls: 'ebb-overdue-btn ebb-overdue-btn-today', text: '📌 全部排到今天' });
        todayBtn.onclick = async () => {
            const result = rescheduleTasksToToday(
                this.plugin.settings.tasks,
                todayStr,
                this.plugin.settings.dailyTaskLimit,
                this.plugin.settings.complexityConfigs,
                this.plugin.settings.dailyPointLimit
            );
            await this.plugin.saveSettings();
            let msg = '';
            if (result.rescheduled > 0) msg += `✅ 已将 ${result.rescheduled} 个逾期任务排到今天`;
            if (result.failed > 0) msg += `${msg ? '；' : ''}⚠️ ${result.failed} 个任务因容量或间距限制无法排入`;
            if (!msg) msg = '⚠️ 今天容量已满，无法排入';
            new Notice(msg);
            this.render();
        };

        const nearestBtn = actions.createEl('button', { cls: 'ebb-overdue-btn ebb-overdue-btn-nearest', text: '📅 排到最近空闲日' });
        nearestBtn.onclick = async () => {
            const result = rescheduleTasksToNearest(
                this.plugin.settings.tasks,
                todayStr,
                this.plugin.settings.dailyTaskLimit,
                this.plugin.settings.complexityConfigs,
                this.plugin.settings.dailyPointLimit,
                this.plugin.settings.maxSpreadDays || 14
            );
            await this.plugin.saveSettings();
            let msg = '';
            if (result.rescheduled > 0) msg += `✅ 已将 ${result.rescheduled} 个逾期任务排到最近空闲日`;
            if (result.failed > 0) msg += `${msg ? '；' : ''}⚠️ ${result.failed} 个任务在14天内无空闲日`;
            if (!msg) msg = '⚠️ 14天内无空闲日，请手动调整';
            new Notice(msg);
            this.render();
        };

        const listToggle = actions.createEl('button', { cls: 'ebb-overdue-btn ebb-overdue-btn-list', text: '📋 查看详情' });
        const listContainer = notice.createDiv({ cls: 'ebb-overdue-list ebb-overdue-list-hidden' });

        listToggle.onclick = () => {
            const isHidden = listContainer.hasClass('ebb-overdue-list-hidden');
            if (isHidden) {
                listContainer.removeClass('ebb-overdue-list-hidden');
                listToggle.textContent = '📋 收起详情';
                this.renderOverdueList(listContainer, overdueTasks, todayStr);
            } else {
                listContainer.addClass('ebb-overdue-list-hidden');
                listContainer.empty();
                listToggle.textContent = '📋 查看详情';
            }
        };
    }

    private renderOverdueList(container: HTMLElement, overdueTasks: ReviewTask[], todayStr: string) {
        container.empty();

        const sorted = [...overdueTasks].sort((a, b) => a.dueDate.localeCompare(b.dueDate));

        for (const task of sorted) {
            const overdueDays = moment(todayStr).diff(moment(task.dueDate), 'days');
            const row = container.createDiv({ cls: 'ebb-overdue-item' });

            const info = row.createDiv({ cls: 'ebb-overdue-item-info' });
            info.createEl('span', { cls: 'ebb-overdue-item-name', text: task.topicName });
            if (task.tag) {
                const tagEl = info.createEl('span', { cls: 'ebb-overdue-item-tag', text: task.tag });
                const tagColor = getTagColor(task.tag, this.plugin.settings.tagColors);
                setCssProps(tagEl, { background: `${tagColor}22`, color: `${tagColor}`, border: `1px solid ${tagColor}44`, padding: '0 5px', borderRadius: '3px', fontSize: '0.75em' });
            }
            const overdueLabel = info.createEl('span', { cls: 'ebb-overdue-item-days', text: `逾期${overdueDays}天` });
            setCssProps(overdueLabel, { color: overdueDays >= 7 ? 'var(--text-error, #e53935)' : 'var(--text-warning, #F97316)' });

            const actions = row.createDiv({ cls: 'ebb-overdue-item-actions' });

            const todayBtn = actions.createEl('button', { cls: 'ebb-overdue-item-btn', text: '今天' });
            todayBtn.onclick = async () => {
                const occupied = getOccupiedMap(this.plugin.settings.tasks, this.plugin.settings.complexityConfigs, this.plugin.settings.dailyPointLimit);
                const rounds = getTaskRounds(this.plugin.settings.tasks);
                const pts = getTaskPoints(task, rounds, this.plugin.settings.complexityConfigs);
                const dayData = occupied.get(todayStr) || { count: 0, points: 0 };
                if (dayData.count >= this.plugin.settings.dailyTaskLimit || dayData.points + pts > this.plugin.settings.dailyPointLimit) {
                    new Notice('⚠️ 今天容量已满，请选择其他日期');
                    return;
                }
                task.dueDate = todayStr;
                task.smStatus = 'scheduled';
                await this.plugin.saveSettings();
                new Notice(`✅ 已将「${task.topicName}」排到今天`);
                this.render();
            };

            const bestDate = findBestDateForTask(
                task,
                this.plugin.settings.tasks,
                todayStr,
                this.plugin.settings.dailyTaskLimit,
                this.plugin.settings.complexityConfigs,
                this.plugin.settings.dailyPointLimit,
                this.plugin.settings.maxSpreadDays || 14,
                true
            );
            if (bestDate && bestDate !== todayStr) {
                const bestBtn = actions.createEl('button', { cls: 'ebb-overdue-item-btn', text: `${bestDate.slice(5)}` });
                bestBtn.title = `排到 ${bestDate}`;
                bestBtn.onclick = async () => {
                    task.dueDate = bestDate;
                    task.smStatus = 'scheduled';
                    await this.plugin.saveSettings();
                    new Notice(`✅ 已将「${task.topicName}」排到 ${bestDate}`);
                    this.render();
                };
            }

            const dateInput = actions.createEl('input', { type: 'date', cls: 'ebb-overdue-item-date' });
            dateInput.value = todayStr;
            dateInput.onchange = async () => {
                const newDate = dateInput.value;
                if (newDate) {
                    task.dueDate = newDate;
                    task.smStatus = 'scheduled';
                    await this.plugin.saveSettings();
                    new Notice(`✅ 已将「${task.topicName}」排到 ${newDate}`);
                    this.render();
                }
            };
        }
    }
}
