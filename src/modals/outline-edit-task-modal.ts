import { App, Modal, Notice, moment } from 'obsidian';
import { IEbbinghausPlugin, ReviewTask, ComplexityLevel, COMPLEXITY_LABELS } from '../types';
import { getTaskRounds, getTaskPoints, setCssProps } from '../utils';
import { hasPendingEarlierRound } from '../utils/scheduler';

export class OutlineEditTaskModal extends Modal {
    plugin: IEbbinghausPlugin;
    nodeId: string;
    nodeName: string;
    nodePath: string;
    existingTasks: ReviewTask[];
    onComplete?: () => void;
    private _outsideClickHandler: ((e: MouseEvent) => void) | null = null;
    private _outsideClickTimeout: number | null = null;

    constructor(app: App, plugin: IEbbinghausPlugin, nodeId: string, nodeName: string, nodePath: string, onComplete?: () => void) {
        super(app);
        this.plugin = plugin;
        this.nodeId = nodeId;
        this.nodeName = nodeName;
        this.nodePath = nodePath;
        this.onComplete = onComplete;
        this.existingTasks = [];
    }

    onClose() {
        this.cleanup();
        this.contentEl.empty();
    }

    private cleanup() {
        if (this._outsideClickHandler) {
            document.removeEventListener('mousedown', this._outsideClickHandler);
            this._outsideClickHandler = null;
        }
        if (this._outsideClickTimeout) {
            clearTimeout(this._outsideClickTimeout);
            this._outsideClickTimeout = null;
        }
    }

    onOpen() {
        this.existingTasks = this.plugin.settings.tasks.filter(t => t.outlineNodeId === this.nodeId);
        const { contentEl } = this;
        contentEl.empty();
        contentEl.addClass('ebb-outline-edit-modal');

        contentEl.createEl('h3', { text: `✏️ 编辑「${this.nodeName}」的复习计划` });
        const pathEl = contentEl.createEl('p', {
            text: `路径：${this.nodePath}`,
            cls: 'ebb-outline-add-path'
        });
        setCssProps(pathEl, { color: 'var(--text-faint)', fontSize: '0.8em', marginBottom: '14px' });

        if (this.existingTasks.length === 0) {
            const emptyEl = contentEl.createEl('p', { text: '该小节暂无任务', cls: 'ebb-edit-empty' });
            setCssProps(emptyEl, { color: 'var(--text-muted)', textAlign: 'center', padding: '20px' });
            return;
        }

        const grouped: Record<string, ReviewTask[]> = {};
        this.existingTasks.forEach(t => {
            if (!grouped[t.topicName]) grouped[t.topicName] = [];
            grouped[t.topicName]!.push(t);
        });
        for (const topic in grouped) {
            grouped[topic]!.sort((a, b) => {
                if (a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate);
                return a.id.localeCompare(b.id);
            });
        }

        const topics = Object.keys(grouped).sort();

        const listWrap = contentEl.createDiv({ cls: 'ebb-edit-list' });

        for (const topic of topics) {
            const tasks = grouped[topic]!;
            const groupDiv = listWrap.createDiv({ cls: 'ebb-edit-group' });

            const header = groupDiv.createDiv({ cls: 'ebb-edit-group-header' });
            header.createEl('span', { cls: 'ebb-edit-topic-name', text: topic });
            const allDone = tasks.every(t => t.isCompleted);
            header.createEl('span', { cls: `ebb-edit-topic-status ${allDone ? 'done' : ''}`, text: allDone ? '✅ 已完成' : '🔄 进行中' });

            const compRow = groupDiv.createDiv({ cls: 'ebb-edit-comp-row' });
            setCssProps(compRow, { display: 'flex', alignItems: 'center', gap: '6px', margin: '6px 0 10px', padding: '4px 8px', background: 'var(--background-secondary)', borderRadius: '6px' });
            const compLabel = compRow.createEl('span', { text: '复杂度:' });
            setCssProps(compLabel as HTMLElement, { fontSize: '0.78em', color: 'var(--text-muted)', whiteSpace: 'nowrap' });

            const currentComp: ComplexityLevel = tasks[0]?.complexity || 'normal';
            const completedCount = tasks.filter(t => t.isCompleted).length;
            const pendingCount = tasks.length - completedCount;

            const compSelect = compRow.createEl('select', { cls: 'ebb-edit-comp-select' });
            setCssProps(compSelect, { fontSize: '0.8em', cursor: 'pointer' });
            (['easy', 'normal', 'hard'] as ComplexityLevel[]).forEach(lvl => {
                const info = COMPLEXITY_LABELS[lvl];
                const optEl = compSelect.createEl('option', { value: lvl, text: `${info.emoji} ${info.name} - ${info.desc}` });
                if (lvl === currentComp) (optEl as HTMLOptionElement).selected = true;
            });

            const compHint = compRow.createEl('span');
            setCssProps(compHint as HTMLElement, { fontSize: '0.72em', color: 'var(--text-faint)' });
            if (pendingCount === 0) {
                compHint.textContent = '(全部已完成，修改不影响积分)';
                compSelect.disabled = true;
                setCssProps(compSelect, { opacity: '0.5' });
            } else if (completedCount > 0) {
                compHint.textContent = `(已结算 ${completedCount} 轮，剩余 ${pendingCount} 轮将按新配置计算)`;
            } else {
                compHint.textContent = `(共 ${tasks.length} 轮将按新配置计算)`;
            }

            compSelect.onchange = async () => {
                const newComp = compSelect.value as ComplexityLevel;
                let updated = 0;
                for (const task of tasks) {
                    if (!task.isCompleted) {
                        task.complexity = newComp;
                        updated++;
                    }
                }
                await this.plugin.saveSettings();
                const info = COMPLEXITY_LABELS[newComp];
                new Notice(`已将「${topic}」的 ${updated} 个未完成任务改为 ${info.emoji} ${info.name}`);
                this.onComplete?.();
                this.onOpen();
            };

            const taskList = groupDiv.createDiv({ cls: 'ebb-edit-task-list' });
            for (const task of tasks) {
                const row = taskList.createDiv({ cls: `ebb-edit-task-row ${task.isCompleted ? 'done' : ''}` });

                const left = row.createDiv({ cls: 'ebb-et-left' });
                const roundNum = tasks.indexOf(task) + 1;
                const taskRoundsEdit = getTaskRounds(this.existingTasks);
                const ptVal = getTaskPoints(task, taskRoundsEdit, this.plugin.settings.complexityConfigs);

                const checkSpan = left.createEl('span', { cls: task.isCompleted ? 'ebb-et-check' : 'ebb-et-circle', text: task.isCompleted ? '✓' : '○' });
                setCssProps(checkSpan, { cursor: 'pointer' });
                checkSpan.onclick = async () => {
                    const target = this.plugin.settings.tasks.find((t: ReviewTask) => t.id === task.id);
                    if (!target) return;

                    if (target.isCompleted) {
                        target.isCompleted = false;
                        target.completedDate = undefined;
                        if (target.smStatus === 'confirmed') {
                            target.smStatus = 'scheduled';
                        }
                        await this.plugin.saveSettings();
                        this.onComplete?.();
                        this.onOpen();
                        return;
                    }

                    if (hasPendingEarlierRound(target, this.plugin.settings.tasks)) {
                        new Notice('请先完成前面的轮次再复习此任务');
                        return;
                    }

                    target.isCompleted = true;
                    target.smStatus = 'confirmed';
                    target.completedDate = moment().format('YYYY-MM-DD');
                    await this.plugin.saveSettings();
                    this.onComplete?.();
                    this.onOpen();
                };

                left.createEl('span', { cls: 'ebb-et-round', text: `第${roundNum}轮 ${ptVal}分` });

                const c = task.complexity || 'normal';
                const ci = COMPLEXITY_LABELS[c];
                const compBadge = left.createEl('span', { text: ci.emoji });
                compBadge.title = `复杂度: ${ci.name}`;
                setCssProps(compBadge, { fontSize: '0.7em', marginLeft: '2px' });

                const mid = row.createDiv({ cls: 'ebb-et-mid' });
                mid.createEl('input', { type: 'date', value: task.dueDate, cls: 'ebb-et-date-input' }).onchange = async (e) => {
                    const newDate = (e.target as HTMLInputElement).value;
                    if (!newDate) return;
                    const target = this.plugin.settings.tasks.find((t: ReviewTask) => t.id === task.id);
                    if (!target) return;
                    target.dueDate = newDate;
                    await this.plugin.saveSettings();
                    this.onComplete?.();
                    this.onOpen();
                };

                const right = row.createDiv({ cls: 'ebb-et-right' });
                const delBtn = right.createEl('button', { cls: 'ebb-et-delete', text: '删除此轮' });
                delBtn.onclick = () => {
                    const existingBar = row.querySelector('.ebb-confirm-bar');
                    if (existingBar) { existingBar.remove(); return; }
                    const bar = row.createDiv({ cls: 'ebb-confirm-bar' });
                    bar.createEl('span', { cls: 'ebb-confirm-msg', text: `确定删除「${topic}」第${roundNum}轮任务吗？` });
                    const btnWrap = bar.createDiv({ cls: 'ebb-confirm-btns' });
                    const okBtn = btnWrap.createEl('button', { cls: 'ebb-confirm-ok', text: '确认删除' });
                    const cancelBtn = btnWrap.createEl('button', { cls: 'ebb-confirm-cancel', text: '取消' });
                    cancelBtn.onclick = () => bar.remove();
                    okBtn.onclick = async () => {
                        bar.remove();
                        const deletedTask = this.plugin.settings.tasks.find((t: ReviewTask) => t.id === task.id);
                        this.plugin.settings.tasks = this.plugin.settings.tasks.filter((t: ReviewTask) => t.id !== task.id);
                        if (deletedTask) {
                            await this.plugin.pushUndo({ id: `undo-${Date.now()}`, type: 'delete_topic', description: `删除「${topic}」第${roundNum}轮`, deletedTasks: [deletedTask], timestamp: Date.now() });
                        }
                        await this.plugin.saveSettings();
                        new Notice(`🗑️ 已删除第${roundNum}轮`);
                        this.onComplete?.();
                        this.onOpen();
                    };
                };
            }
        }

        const footer = contentEl.createDiv({ cls: 'ebb-edit-footer' });
        const closeBtn = footer.createEl('button', { text: '关闭' });
        closeBtn.onclick = () => this.close();

        if (topics.length > 0) {
            const appendWrap = contentEl.createDiv({ cls: 'ebb-edit-append-section' });
            appendWrap.createEl('h4', { text: '➕ 追加新轮次', cls: 'ebb-edit-append-title' });
            const formRow = appendWrap.createDiv({ cls: 'ebb-edit-append-form' });

            const topicSelect = formRow.createEl('select', { cls: 'ebb-edit-append-topic' });
            topicSelect.createEl('option', { value: '', text: '选择主题...' });
            topics.forEach(t => topicSelect.createEl('option', { value: t, text: t }));

            const dateInput = formRow.createEl('input', { type: 'date', cls: 'ebb-edit-append-date' });
            dateInput.value = moment().format('YYYY-MM-DD');

            topicSelect.onchange = () => {
                const selTopic = topicSelect.value;
                if (!selTopic) return;
                const topicTasks = grouped[selTopic];
                if (topicTasks && topicTasks.length > 0) {
                    const lastCompleted = [...topicTasks].reverse().find(t => t.isCompleted);
                    if (lastCompleted) {
                        dateInput.value = moment().format('YYYY-MM-DD');
                    } else {
                        const lastTask = topicTasks[topicTasks.length - 1]!;
                        dateInput.value = moment(lastTask.dueDate).add(1, 'days').format('YYYY-MM-DD');
                    }
                }
            };

            const appendBtn = formRow.createEl('button', { cls: 'mod-cta ebb-edit-append-btn', text: '追加轮次' });
            appendBtn.onclick = async () => {
                const selTopic = topicSelect.value;
                if (!selTopic) { new Notice('⚠️ 请先选择主题'); return; }
                const dueDate = dateInput.value || moment().format('YYYY-MM-DD');
                const existingForTopic = this.plugin.settings.tasks.filter(t => t.topicName === selTopic);
                const parentComplexity: ComplexityLevel = existingForTopic[0]?.complexity || 'normal';

                const newTaskId = `task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
                const newTask: ReviewTask = {
                    id: newTaskId,
                    topicName: selTopic,
                    dueDate,
                    isCompleted: false,
                    tag: existingForTopic[0]?.tag || '',
                    outlineNodeId: this.nodeId,
                    complexity: parentComplexity,
                    smStatus: 'scheduled'
                };

                this.plugin.settings.tasks.push(newTask);
                await this.plugin.saveSettings();
                new Notice(`✅ 已为「${selTopic}」追加复习轮次 (${dueDate})`);
                this.onComplete?.();
                this.onOpen();
            };
        }
    }


}
