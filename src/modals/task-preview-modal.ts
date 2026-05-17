import { App, Modal, Notice, moment } from 'obsidian';
import { IEbbinghausPlugin, ReviewTask, ComplexityLevel } from '../types';
import { buildPreviewRows, smartSpread, hasOverload, SpreadResult } from '../utils/scheduler';
import { getTaskRounds, getTaskPoints } from '../utils';
import { deduplicateTaskDates } from '../utils/round-manager';
import { AddContentModal, AddContentModalInitialValues } from './add-content-modal';
import { OutlineAddTaskModal } from './outline-add-task-modal';
import { buildPathString } from '../utils/outline';

export class TaskPreviewModal extends Modal {
    plugin: IEbbinghausPlugin;
    topicName: string;
    tag: string;
    intervals: number[];
    startDate: string;
    complexity: ComplexityLevel;
    outlineNodeId?: string;
    rawTasks: ReviewTask[];
    spreadResult: SpreadResult | null = null;
    onConfirm?: () => Promise<void>;

    withOnConfirm(cb: () => Promise<void>): this {
        this.onConfirm = cb;
        return this;
    }

    constructor(
        app: App,
        plugin: IEbbinghausPlugin,
        topicName: string,
        tag: string,
        intervals: number[],
        startDate: string,
        complexity?: ComplexityLevel,
        outlineNodeId?: string
    ) {
        super(app);
        this.plugin = plugin;
        this.topicName = topicName;
        this.tag = tag;
        this.intervals = intervals;
        this.startDate = startDate;
        this.complexity = complexity || 'normal';
        this.outlineNodeId = outlineNodeId;
        this.rawTasks = intervals.map((days, idx) => ({
            id: `task-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 8)}`,
            topicName: topicName,
            dueDate: moment(startDate).add(days, 'days').format('YYYY-MM-DD'),
            isCompleted: false,
            tag: tag || undefined,
            outlineNodeId: outlineNodeId || undefined,
            complexity: this.complexity,
            smStatus: 'scheduled'
        }));
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.empty();
        contentEl.addClass('ebb-preview-modal');

        contentEl.createEl('h2', { text: `📋 预览：${this.topicName}` });

        const pointLimit = this.plugin.settings.dailyPointLimit || 14;
        const configs = this.plugin.settings.complexityConfigs;
        const rounds = getTaskRounds(this.rawTasks);
        const totalPoints = this.rawTasks.reduce((sum, t) => sum + getTaskPoints(t, rounds, configs), 0);
        contentEl.createEl('p', { cls: 'ebb-preview-subtitle', text: `共 ${this.rawTasks.length} 个复习任务 · ${totalPoints} 总积分 · 每日积分上限 ${pointLimit}` });

        const limit = this.plugin.settings.dailyTaskLimit;
        const existingTasks = this.plugin.settings.tasks.filter(t => !t.isCompleted);

        if (hasOverload(this.rawTasks, existingTasks, limit, configs, pointLimit)) {
            contentEl.createEl('div', { cls: 'ebb-preview-warning', text: '⚠️ 检测到部分日期积分超载，建议使用智能分散' });
        }

        this.renderTable(contentEl, this.rawTasks, false);

        const btnBar = contentEl.createDiv({ cls: 'ebb-preview-actions' });

        const confirmBtn = btnBar.createEl('button', { cls: 'mod-cta ebb-btn-confirm', text: '✅ 确认生成' });
        confirmBtn.onclick = async () => {
            await this.confirmGenerate(this.spreadResult?.tasks || this.rawTasks);
            if (this.onConfirm) await this.onConfirm();
            this.close();
        };

        const spreadBtn = btnBar.createEl('button', { cls: 'ebb-btn-spread', text: '🔄 智能分散' });
        spreadBtn.onclick = () => {
            const maxSpreadDays = this.plugin.settings.maxSpreadDays || 14;
            const minTopicGapDays = this.plugin.settings.minTopicGapDays ?? 1;
            this.spreadResult = smartSpread(this.rawTasks, existingTasks, limit, maxSpreadDays, configs, pointLimit, { minTopicGapDays });
            this.renderTable(contentEl, this.spreadResult.tasks, true);
            spreadBtn.disabled = true;
            spreadBtn.textContent = '✓ 已分散';
            spreadBtn.addClass('ebb-spread-done');
            if (this.spreadResult.failedCount > 0) {
                const failNote = contentEl.createEl('div', { cls: 'ebb-preview-warning', text: `⚠️ 有 ${this.spreadResult.failedCount} 个任务在 ${maxSpreadDays} 天内无法找到合适日期分散，仍停留在原超载日期` });
            }
        };

        const cancelBtn = btnBar.createEl('button', { text: '取消' });
        cancelBtn.onclick = () => this.close();

        const backBtn = btnBar.createEl('button', { cls: 'ebb-btn-back', text: '✏️ 返回修改' });
        backBtn.onclick = () => {
            this.close();
            if (this.outlineNodeId) {
                const nodes = this.plugin.settings.outlineNodes;
                const node = nodes.find(n => n.id === this.outlineNodeId);
                if (node) {
                    new OutlineAddTaskModal(this.app, this.plugin, this.outlineNodeId!, node.name, buildPathString(nodes, this.outlineNodeId!), this.onConfirm).open();
                    return;
                }
            }
            const initialValues: AddContentModalInitialValues = {
                topicName: this.topicName,
                tag: this.tag,
                dateStr: this.startDate,
                intervals: this.intervals.join(', '),
                complexity: this.complexity
            };
            new AddContentModal(this.app, this.plugin, initialValues).open();
        };
    }

    renderTable(container: HTMLElement, tasks: ReviewTask[], isSpread: boolean) {
        let tableEl = container.querySelector('.ebb-preview-table-wrap');
        if (tableEl) tableEl.remove();

        const limit = this.plugin.settings.dailyTaskLimit;
        const pointLimit = this.plugin.settings.dailyPointLimit || 14;
        const configs = this.plugin.settings.complexityConfigs;
        const existingTasks = this.plugin.settings.tasks.filter(t => !t.isCompleted);
        const rows = buildPreviewRows(tasks, existingTasks, limit, configs, pointLimit);

        const wrap = container.createDiv({ cls: 'ebb-preview-table-wrap' });
        const table = wrap.createEl('table', { cls: 'ebb-preview-table' });

        const thead = table.createEl('thead');
        const hr = thead.createEl('tr');
        hr.createEl('th', { text: '日期' });
        hr.createEl('th', { text: '新增(积分)' });
        hr.createEl('th', { text: '已有(积分)' });
        hr.createEl('th', { text: '合计(积分)' });
        hr.createEl('th', { text: '状态' });

        const tbody = table.createEl('tbody');
        rows.forEach(row => {
            const tr = tbody.createEl('tr');
            tr.addClass(`ebb-prev-level-${row.level}`);
            tr.createEl('td', { text: row.displayDate });
            tr.createEl('td', { text: `${row.newTasks.length}(${row.newPoints})`, cls: 'ebb-prev-num-new' });
            tr.createEl('td', { text: `${row.existingCount}(${row.existingPoints})` });
            tr.createEl('td', { text: `${row.totalAfterAdd}(${row.totalPointsAfterAdd})`, cls: row.totalPointsAfterAdd > pointLimit ? 'ebb-prev-num-over' : '' });
            const statusTd = tr.createEl('td');
            if (row.level === 'over') statusTd.createEl('span', { cls: 'ebb-prev-badge ebb-prev-badge-over', text: '超载' });
            else if (row.level === 'warn') statusTd.createEl('span', { cls: 'ebb-prev-badge ebb-prev-badge-warn', text: '偏多' });
            else statusTd.createEl('span', { cls: 'ebb-prev-badge ebb-prev-badge-ok', text: '正常' });
        });

        if (isSpread) {
            const note = wrap.createEl('div', { cls: 'ebb-preview-spread-note', text: '💡 已将超载任务的复习日期智能分散到后续空闲日（按积分均衡分配）' });
        }
    }

    onClose() { this.contentEl.empty(); }

    async confirmGenerate(tasks: ReviewTask[]) {
        const deduped = deduplicateTaskDates(tasks, this.plugin.settings.tasks);
        this.plugin.settings.tasks.push(...deduped);
        await this.plugin.saveSettings();
        new Notice(`已为 "${this.topicName}" 生成 ${deduped.length} 个复习任务！`);
        this.plugin.refreshView();
    }
}
