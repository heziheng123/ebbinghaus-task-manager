import { App, Modal, Notice, moment } from 'obsidian';
import { IEbbinghausPlugin, ReviewTask, ComplexityLevel, COMPLEXITY_LABELS } from '../types';
import { getTaskRounds, getTaskPoints, setCssProps } from '../utils';
import { hasPendingEarlierRound } from '../utils/scheduler';
import {
    getTopicTasks,
    createNewTasksForTopic,
    removeRoundFromSettings,
    removeMultipleRounds,
    getRecommendedNextDate,
    getRoundStats
} from '../utils/round-manager';

export class RoundManagerModal extends Modal {
    plugin: IEbbinghausPlugin;
    topicName: string;
    topicTasks: ReviewTask[];
    onRefresh?: () => void;

    constructor(app: App, plugin: IEbbinghausPlugin, topicName: string, onRefresh?: () => void) {
        super(app);
        this.plugin = plugin;
        this.topicName = topicName;
        this.onRefresh = onRefresh;
        this.topicTasks = getTopicTasks(plugin.settings.tasks, topicName);
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.empty();
        contentEl.addClass('ebb-round-manager-modal');
        this.renderContent();
    }

    private renderContent() {
        const { contentEl } = this;
        contentEl.empty();

        const headerRow = contentEl.createDiv({ cls: 'ebb-rm-header' });
        headerRow.createEl('h3', { text: `🔄 轮次详情 · 「${this.topicName}」` });
        const closeBtn = headerRow.createEl('button', { cls: 'ebb-rm-close-btn', text: '× 关闭' });
        closeBtn.onclick = () => this.close();

        this.renderProgressOverview(contentEl);
        this.renderTimelineTable(contentEl);
        this.renderAddRoundSection(contentEl);
        this.renderDeleteSection(contentEl);
        this.renderAdvancedSettings(contentEl);
    }

    private renderProgressOverview(container: HTMLElement) {
        const todayStr = moment().format('YYYY-MM-DD');
        const stats = getRoundStats(this.topicTasks, todayStr, this.plugin.settings.complexityConfigs);

        const overview = container.createDiv({ cls: 'ebb-rm-overview' });

        overview.createEl('h4', { text: '📈 复习进度总览', cls: 'ebb-rm-section-title' });

        const statsGrid = overview.createDiv({ cls: 'ebb-rm-stats-grid' });

        const createStat = (label: string, value: string, subLabel?: string) => {
            const stat = statsGrid.createDiv({ cls: 'ebb-rm-stat' });
            stat.createEl('span', { cls: 'ebb-rm-stat-value', text: value });
            stat.createEl('span', { cls: 'ebb-rm-stat-label', text: label });
            if (subLabel) {
                const sub = stat.createEl('span', { cls: 'ebb-rm-stat-sub', text: subLabel });
                setCssProps(sub, { fontSize: '0.7em', color: 'var(--text-faint)', display: 'block', marginTop: '2px' });
            }
        };

        createStat('总轮次', String(stats.totalRounds), `${stats.completedRounds}已完成`);
        createStat('进行中', String(stats.todayRounds + (stats.pendingRounds - stats.todayRounds)), `${stats.overdueRounds}逾期`);
        createStat('完成率', `${stats.progressPct}%`, `${stats.completedRounds}/${stats.totalRounds}`);

        const progressRow = overview.createDiv({ cls: 'ebb-rm-progress-row' });
        progressRow.createEl('span', { text: `积分进度: ${stats.completedPoints}/${stats.totalPoints}分 (${stats.pointsProgressPct}%)` });
        const track = progressRow.createDiv({ cls: 'ebb-rm-progress-track' });
        const fill = track.createDiv({ cls: 'ebb-rm-progress-fill' });
        setCssProps(fill, { width: `${stats.pointsProgressPct}%` });
        if (stats.pointsProgressPct >= 80) fill.addClass('ebb-rm-fill-high');
        else if (stats.pointsProgressPct >= 40) fill.addClass('ebb-rm-fill-mid');
        else fill.addClass('ebb-rm-fill-low');

        if (stats.estimatedFinishDate) {
            const estDate = overview.createDiv({ cls: 'ebb-rm-est-date' });
            estDate.createEl('span', { text: `预计完成日期: ${stats.estimatedFinishDate}` });
        }
    }

    private renderTimelineTable(container: HTMLElement) {
        const todayStr = moment().format('YYYY-MM-DD');
        const section = container.createDiv({ cls: 'ebb-rm-timeline-section' });

        section.createEl('h4', { text: '📅 全部轮次时间线', cls: 'ebb-rm-section-title' });

        const tableWrap = section.createDiv({ cls: 'ebb-rm-table-wrap' });
        const table = tableWrap.createEl('table', { cls: 'ebb-rm-table' });

        const thead = table.createEl('thead');
        const hr = thead.createEl('tr');
        hr.createEl('th', { text: '轮次' });
        hr.createEl('th', { text: '状态' });
        hr.createEl('th', { text: '日期' });
        hr.createEl('th', { text: '积分' });
        hr.createEl('th', { text: '间隔' });
        hr.createEl('th', { text: '操作' });

        const tbody = table.createEl('tbody');
        const taskRounds = getTaskRounds(this.plugin.settings.tasks);

        this.topicTasks.forEach((task, idx) => {
            const roundNum = taskRounds[task.id] || (idx + 1);
            const pts = getTaskPoints(task, taskRounds, this.plugin.settings.complexityConfigs);
            const tr = tbody.createEl('tr');

            tr.createEl('td', { text: `第${roundNum}轮`, cls: 'ebb-rm-round-num' });

            let statusText = '待复习';
            let statusCls = 'ebb-rm-status-pending';
            if (task.isCompleted) { statusText = '✅ 已完成'; statusCls = 'ebb-rm-status-done'; }
            else if (task.dueDate < todayStr) { statusText = '🟠 逾期'; statusCls = 'ebb-rm-status-overdue'; }
            else if (task.dueDate === todayStr) { statusText = '🔵 今日'; statusCls = 'ebb-rm-status-today'; }
            tr.createEl('td').createEl('span', { cls: `ebb-rm-status ${statusCls}`, text: statusText });

            const dateTd = tr.createEl('td');
            const dateSpan = dateTd.createEl('span', { text: task.dueDate.slice(5), cls: 'ebb-rm-date-text' });
            if (!task.isCompleted && task.dueDate < todayStr) dateSpan.addClass('ebb-rm-date-overdue');
            else if (!task.isCompleted && task.dueDate === todayStr) dateSpan.addClass('ebb-rm-date-today');

            tr.createEl('td', { text: `${pts}分`, cls: 'ebb-rm-points' });

            if (idx > 0) {
                const prevTask = this.topicTasks[idx - 1];
                if (prevTask) {
                    const gap = moment(task.dueDate).diff(moment(prevTask.dueDate), 'days');
                    tr.createEl('td', { text: `${gap}天`, cls: 'ebb-rm-gap' });
                } else {
                    tr.createEl('td', { text: '—' });
                }
            } else {
                tr.createEl('td', { text: '—' });
            }

            const actionTd = tr.createEl('td', { cls: 'ebb-rm-actions' });
            if (!task.isCompleted) {
                const completeBtn = actionTd.createEl('button', { cls: 'ebb-rm-action-btn ebb-rm-complete-btn', text: '✓完成' });
                completeBtn.onclick = async () => {
                    const target = this.plugin.settings.tasks.find(t => t.id === task.id);
                    if (target) {
                        if (hasPendingEarlierRound(target, this.plugin.settings.tasks)) {
                            new Notice('请先完成前面的轮次再复习此任务');
                            return;
                        }
                        target.isCompleted = true;
                        target.smStatus = 'confirmed';
                        target.completedDate = moment().format('YYYY-MM-DD');
                        await this.plugin.saveSettings();
                        new Notice(`✅ 第${roundNum}轮已标记完成`);
                        this.refreshAndRender();
                    }
                };

                const rescheduleBtn = actionTd.createEl('button', { cls: 'ebb-rm-action-btn ebb-rm-reschedule-btn', text: '📅改期' });
                rescheduleBtn.onclick = () => {
                    setCssProps(rescheduleBtn, { display: 'none' });
                    const dateInput = document.createElement('input');
                    dateInput.type = 'date';
                    dateInput.value = task.dueDate;
                    dateInput.addClass('ebb-rm-inline-date');
                    actionTd.insertBefore(dateInput, rescheduleBtn);
                    dateInput.focus();

                    const done = () => {
                        if (document.body.contains(dateInput)) dateInput.remove();
                        setCssProps(rescheduleBtn, { display: '' });
                        dateInput.removeEventListener('change', done);
                        dateInput.removeEventListener('blur', done);
                    };

                    dateInput.onchange = async () => {
                        if (dateInput.value && dateInput.value !== task.dueDate) {
                            const target = this.plugin.settings.tasks.find(t => t.id === task.id);
                            if (target) {
                                target.dueDate = dateInput.value;
                                await this.plugin.saveSettings();
                                new Notice(`📅 第${roundNum}轮已改期至 ${dateInput.value}`);
                                this.refreshAndRender();
                            }
                        }
                        done();
                    };
                    dateInput.onblur = done;
                };
            } else {
                const undoBtn = actionTd.createEl('button', { cls: 'ebb-rm-action-btn ebb-rm-undo-btn', text: '↩撤销' });
                undoBtn.onclick = async () => {
                    const target = this.plugin.settings.tasks.find(t => t.id === task.id);
                    if (target) {
                        target.isCompleted = false;
                        target.completedDate = undefined;
                        if (target.smStatus === 'confirmed') {
                            target.smStatus = 'scheduled';
                        }
                        await this.plugin.saveSettings();
                        new Notice(`↩ 第${roundNum}轮已撤销完成`);
                        this.refreshAndRender();
                    }
                };
            }

            const deleteBtn = actionTd.createEl('button', { cls: 'ebb-rm-action-btn ebb-rm-delete-btn', text: '🗑删除' });
            deleteBtn.onclick = async () => {
                const confirmBar = tr.querySelector('.ebb-confirm-bar');
                if (confirmBar) { confirmBar.remove(); return; }

                const bar = tr.createDiv({ cls: 'ebb-confirm-bar' });
                bar.createEl('span', { cls: 'ebb-confirm-msg', text: `确定删除第${roundNum}轮吗？` });
                const btnWrap = bar.createDiv({ cls: 'ebb-confirm-btns' });
                const okBtn = btnWrap.createEl('button', { cls: 'ebb-confirm-ok', text: '确认删除' });
                const cancelBtn = btnWrap.createEl('button', { cls: 'ebb-confirm-cancel', text: '取消' });
                cancelBtn.onclick = () => bar.remove();
                okBtn.onclick = async () => {
                    bar.remove();
                    const { updatedTasks, removedTask } = removeRoundFromSettings(
                        this.plugin.settings.tasks,
                        task.id
                    );
                    this.plugin.settings.tasks = updatedTasks;
                    if (removedTask) {
                        await this.plugin.pushUndo({
                            id: `undo-${Date.now()}`,
                            type: 'delete_topic',
                            description: `删除「${this.topicName}」第${roundNum}轮`,
                            deletedTasks: [removedTask],
                            timestamp: Date.now()
                        });
                    }
                    await this.plugin.saveSettings();
                    new Notice(`🗑️ 已删除第${roundNum}轮`);
                    this.refreshAndRender();
                };
            };
        });
    }

    private renderAddRoundSection(container: HTMLElement) {
        const section = container.createDiv({ cls: 'ebb-rm-add-section' });

        section.createEl('h4', { text: '➕ 添加新轮次', cls: 'ebb-rm-section-title' });

        const formArea = section.createDiv({ cls: 'ebb-rm-add-form' });

        const modeRow = formArea.createDiv({ cls: 'ebb-rm-mode-row' });
        modeRow.createEl('span', { text: '模式:', cls: 'ebb-rm-form-label' });
        const appendRadio = modeRow.createEl('label', { cls: 'ebb-rm-radio-label' });
        const appendInput = document.createElement('input');
        appendInput.type = 'radio';
        appendInput.name = 'addMode';
        appendInput.value = 'append';
        appendInput.checked = true;
        appendRadio.appendChild(appendInput);
        appendRadio.appendChild(document.createTextNode(' 追加到末尾'));
        const insertRadio = modeRow.createEl('label', { cls: 'ebb-rm-radio-label' });
        const insertInput = document.createElement('input');
        insertInput.type = 'radio';
        insertInput.name = 'addMode';
        insertInput.value = 'insert';
        insertRadio.appendChild(insertInput);
        insertRadio.appendChild(document.createTextNode(' 插入到指定位置'));

        const dateRow = formArea.createDiv({ cls: 'ebb-rm-date-row' });
        dateRow.createEl('span', { text: '日期:', cls: 'ebb-rm-form-label' });
        const recommendedDate = getRecommendedNextDate(
            this.plugin.settings.tasks,
            this.topicName,
            this.plugin.settings.complexityConfigs
        );
        const dateInput = dateRow.createEl('input', { type: 'date', cls: 'ebb-rm-date-input' });
        dateInput.value = recommendedDate;

        const quickDateBtns = dateRow.createDiv({ cls: 'ebb-rm-quick-dates' });
        const todayBtn = quickDateBtns.createEl('button', { cls: 'ebb-rm-quick-btn', text: '今天' });
        todayBtn.onclick = () => { dateInput.value = moment().format('YYYY-MM-DD'); };
        const tomorrowBtn = quickDateBtns.createEl('button', { cls: 'ebb-rm-quick-btn', text: '明天' });
        tomorrowBtn.onclick = () => { dateInput.value = moment().add(1, 'days').format('YYYY-MM-DD'); };
        const smartBtn = quickDateBtns.createEl('button', { cls: 'ebb-rm-quick-btn ebb-rm-smart-btn', text: '智能推荐' });
        smartBtn.onclick = () => {
            dateInput.value = getRecommendedNextDate(
                this.plugin.settings.tasks,
                this.topicName,
                this.plugin.settings.complexityConfigs
            );
        };

        const countRow = formArea.createDiv({ cls: 'ebb-rm-count-row' });
        countRow.createEl('span', { text: '数量:', cls: 'ebb-rm-form-label' });
        const countBtns = countRow.createDiv({ cls: 'ebb-rm-count-btns' });

        const submitRow = formArea.createDiv({ cls: 'ebb-rm-submit-row' });
        const addBtn = submitRow.createEl('button', {
            cls: 'mod-cta ebb-rm-submit-btn',
            text: `确认添加 1 个轮次`
        });

        let selectedCount = 1;
        const updateCountDisplay = (count: number) => {
            selectedCount = count;
            addBtn.textContent = `确认添加 ${count} 个轮次`;
        };

        [1, 3, 5].forEach(n => {
            const btn = countBtns.createEl('button', {
                cls: `ebb-rm-count-btn ${n === 1 ? 'active' : ''}`,
                text: `+${n}`
            });
            btn.onclick = () => {
                countBtns.querySelectorAll('.ebb-rm-count-btn').forEach(b => b.removeClass('active'));
                btn.addClass('active');
                customCountInput.value = String(n);
                updateCountDisplay(n);
            };
        });

        const customCountWrap = countRow.createDiv({ cls: 'ebb-rm-custom-count' });
        customCountWrap.createEl('span', { text: '自定义:' });
        const customCountInput = document.createElement('input');
        customCountInput.type = 'number';
        customCountInput.min = '1';
        customCountInput.max = '20';
        customCountInput.value = '1';
        customCountInput.addClass('ebb-rm-custom-input');
        customCountWrap.appendChild(customCountInput);
        customCountInput.onchange = () => {
            const val = parseInt(customCountInput.value || '1', 10);
            if (val > 0) {
                countBtns.querySelectorAll('.ebb-rm-count-btn').forEach(b => b.removeClass('active'));
                updateCountDisplay(val);
            }
        };

        addBtn.onclick = async () => {
            const dueDate = dateInput.value || moment().format('YYYY-MM-DD');
            const count = customCountInput.value ? parseInt(customCountInput.value, 10) : selectedCount;

            if (count <= 0 || count > 20) {
                new Notice('⚠️ 请输入有效的轮次数量 (1-20)');
                return;
            }

            const newTasks = createNewTasksForTopic(this.plugin.settings.tasks, {
                topicName: this.topicName,
                dueDate,
                count
            }, this.plugin.settings.complexityConfigs);

            if (newTasks.length === 0) {
                new Notice('⚠️ 该主题没有已有任务，无法追加轮次');
                return;
            }

            this.plugin.settings.tasks.push(...newTasks);
            await this.plugin.saveSettings();
            new Notice(`✅ 已为「${this.topicName}」添加 ${newTasks.length} 个复习轮次`);
            this.refreshAndRender();
        };
    }

    private renderDeleteSection(container: HTMLElement) {
        const section = container.createDiv({ cls: 'ebb-rm-delete-section' });

        section.createEl('h4', { text: '🗑 删除轮次', cls: 'ebb-rm-section-title' });

        const pendingTasks = this.topicTasks.filter(t => !t.isCompleted);
        if (pendingTasks.length === 0) {
            const emptyHint = section.createEl('p', { text: '没有可删除的未完成轮次', cls: 'ebb-rm-empty-hint' });
            setCssProps(emptyHint, { color: 'var(--text-faint)', fontSize: '0.85em', textAlign: 'center', padding: '12px' });
            return;
        }

        const checkboxArea = section.createDiv({ cls: 'ebb-rm-checkbox-area' });
        const allCheckbox = checkboxArea.createEl('label', { cls: 'ebb-rm-select-all-label' });
        const allCheckInput = allCheckbox.createEl('input', { type: 'checkbox', cls: 'ebb-rm-check-all' });
        allCheckbox.appendChild(document.createTextNode(` 全选待完成轮次 (${pendingTasks.length}个)`));

        const taskRounds = getTaskRounds(this.plugin.settings.tasks);
        const checksContainer = section.createDiv({ cls: 'ebb-rm-checks-container' });

        const checkInputs: HTMLInputElement[] = [];
        pendingTasks.forEach(task => {
            const roundNum = taskRounds[task.id] || 1;
            const label = checksContainer.createEl('label', { cls: 'ebb-rm-check-label' });
            const check = label.createEl('input', { type: 'checkbox', cls: 'ebb-rm-task-check' });
            check.dataset.taskId = task.id;
            checkInputs.push(check);
            label.appendChild(document.createTextNode(` 第${roundNum}轮 (${task.dueDate.slice(5)})`));
        });

        allCheckInput.onchange = () => {
            const checked = allCheckInput.checked;
            checkInputs.forEach(input => { input.checked = checked; });
        };

        const deleteBar = section.createDiv({ cls: 'ebb-rm-delete-bar' });
        const deleteSelectedBtn = deleteBar.createEl('button', {
            cls: 'ebb-rm-delete-selected-btn',
            text: '删除选中的轮次'
        });
        const warnHint = deleteBar.createEl('span', { text: '⚠️ 此操作不可撤销（但可通过撤销栈恢复）', cls: 'ebb-rm-warn-hint' });

        deleteSelectedBtn.onclick = async () => {
            const selectedIds = checkInputs.filter(input => input.checked)
                .map(input => input.dataset.taskId)
                .filter((id): id is string => !!id);

            if (selectedIds.length === 0) {
                new Notice('⚠️ 请先选择要删除的轮次');
                return;
            }

            const { updatedTasks, removedTasks } = removeMultipleRounds(
                this.plugin.settings.tasks,
                selectedIds
            );
            this.plugin.settings.tasks = updatedTasks;

            if (removedTasks.length > 0) {
                await this.plugin.pushUndo({
                    id: `undo-${Date.now()}`,
                    type: 'delete_topic',
                    description: `批量删除「${this.topicName}」的 ${removedTasks.length} 个轮次`,
                    deletedTasks: removedTasks,
                    timestamp: Date.now()
                });
            }

            await this.plugin.saveSettings();
            new Notice(`🗑️ 已删除 ${removedTasks.length} 个轮次`);
            this.refreshAndRender();
        };
    }

    private renderAdvancedSettings(container: HTMLElement) {
        const section = container.createDiv({ cls: 'ebb-rm-advanced-section' });

        section.createEl('h4', { text: '🔧 高级设置', cls: 'ebb-rm-section-title' });

        const compRow = section.createDiv({ cls: 'ebb-rm-comp-row' });
        compRow.createEl('span', { text: '复杂度:', cls: 'ebb-rm-form-label' });
        const currentComp: ComplexityLevel = this.topicTasks[0]?.complexity || 'normal';
        const compSelect = compRow.createEl('select', { cls: 'ebb-rm-comp-select' });
        (['easy', 'normal', 'hard'] as ComplexityLevel[]).forEach(lvl => {
            const info = COMPLEXITY_LABELS[lvl];
            const opt = compSelect.createEl('option', { value: lvl, text: `${info.emoji} ${info.name}` });
            if (lvl === currentComp) (opt as HTMLOptionElement).selected = true;
        });

        compSelect.onchange = async () => {
            const newComp = compSelect.value as ComplexityLevel;
            let updated = 0;
            for (const task of this.topicTasks) {
                if (!task.isCompleted) {
                    const target = this.plugin.settings.tasks.find(t => t.id === task.id);
                    if (target) {
                        target.complexity = newComp;
                        updated++;
                    }
                }
            }
            await this.plugin.saveSettings();
            const info = COMPLEXITY_LABELS[newComp];
            new Notice(`已将「${this.topicName}」的 ${updated} 个未完成任务改为 ${info.emoji} ${info.name}`);
            this.refreshAndRender();
        };

        const actionsRow = section.createDiv({ cls: 'ebb-rm-actions-row' });

        const markAllDoneBtn = actionsRow.createEl('button', { cls: 'ebb-rm-adv-btn', text: '📤 标记全部完成' });
        markAllDoneBtn.onclick = async () => {
            const pendingTasks = this.topicTasks.filter(t => !t.isCompleted);
            if (pendingTasks.length === 0) {
                new Notice('所有轮次都已完成');
                return;
            }
            const sortedPending = [...pendingTasks].sort((a, b) => {
                const ra = getTaskRounds(this.plugin.settings.tasks)[a.id] || 1;
                const rb = getTaskRounds(this.plugin.settings.tasks)[b.id] || 1;
                return ra - rb;
            });
            let completed = 0;
            let skipped = 0;
            for (const task of sortedPending) {
                const target = this.plugin.settings.tasks.find(t => t.id === task.id);
                if (target) {
                    if (hasPendingEarlierRound(target, this.plugin.settings.tasks)) {
                        skipped++;
                        continue;
                    }
                    target.isCompleted = true;
                    target.smStatus = 'confirmed';
                    target.completedDate = moment().format('YYYY-MM-DD');
                    completed++;
                }
            }
            await this.plugin.saveSettings();
            let msg = '';
            if (completed > 0) msg += `📤 已将 ${completed} 个轮次标记为完成`;
            if (skipped > 0) msg += `${msg ? '；' : ''}⚠️ ${skipped} 个轮次因有更早轮次未完成而跳过`;
            new Notice(msg || '没有可完成的轮次');
            this.refreshAndRender();
        };

        const resetBtn = actionsRow.createEl('button', { cls: 'ebb-rm-adv-btn ebb-rm-danger-btn', text: '↩️ 重置进度' });
        resetBtn.onclick = async () => {
            const completedTasks = this.topicTasks.filter(t => t.isCompleted);
            if (completedTasks.length === 0) {
                new Notice('没有已完成的轮次需要重置');
                return;
            }

            const existingBar = section.querySelector('.ebb-confirm-bar');
            if (existingBar) { existingBar.remove(); return; }

            const bar = section.createDiv({ cls: 'ebb-confirm-bar' });
            bar.createEl('span', { cls: 'ebb-confirm-msg', text: `确定重置「${this.topicName}」的全部 ${completedTasks.length} 个已完成轮次吗？` });
            const btnWrap = bar.createDiv({ cls: 'ebb-confirm-btns' });
            const okBtn = btnWrap.createEl('button', { cls: 'ebb-confirm-ok', text: '确认重置' });
            const cancelBtn = btnWrap.createEl('button', { cls: 'ebb-confirm-cancel', text: '取消' });
            cancelBtn.onclick = () => bar.remove();
            okBtn.onclick = async () => {
                bar.remove();
                for (const task of this.topicTasks) {
                    const target = this.plugin.settings.tasks.find(t => t.id === task.id);
                    if (target && target.isCompleted) {
                        target.isCompleted = false;
                        target.completedDate = undefined;
                        target.smStatus = 'scheduled';
                    }
                }
                await this.plugin.saveSettings();
                new Notice(`↩️ 已重置「${this.topicName}」的 ${completedTasks.length} 个轮次`);
                this.refreshAndRender();
            };
        };
    }

    private refreshAndRender() {
        this.topicTasks = getTopicTasks(this.plugin.settings.tasks, this.topicName);
        this.renderContent();
        if (this.onRefresh) this.onRefresh();
    }

    onClose() {
        this.contentEl.empty();
    }
}
