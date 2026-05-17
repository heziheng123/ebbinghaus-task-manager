import { moment, Notice } from 'obsidian';
import { IEbbinghausPlugin, InboxItem, ReviewTask, ComplexityLevel, DEFAULT_COMPLEXITY_CONFIGS, COMPLEXITY_LABELS } from '../types';
import { sanitizeTopicName, parseAndValidateIntervals, getTaskRounds, getTaskPoints, getDayPointLoad, getDatePointMap, getPointLoadLevel, getTagColor, setCssProps, showConfirm } from '../utils';
import { calculateDayLoads, buildPreviewRows, PreviewRow, smartSpread } from '../utils/scheduler';
import { deduplicateTaskDates } from '../utils/round-manager';
import { TaskPreviewModal } from '../modals/task-preview-modal';

export class InboxPanel {
    containerEl: HTMLElement;
    plugin: IEbbinghausPlugin;
    selectedItems: Set<string> = new Set();
    editingItemId: string | null = null;
    private _rafId: number | null = null;
    private _activeOverlay: HTMLElement | null = null;

    constructor(containerElOrPlugin: HTMLElement | IEbbinghausPlugin, plugin?: IEbbinghausPlugin) {
        if (plugin) {
            this.containerEl = containerElOrPlugin as HTMLElement;
            this.plugin = plugin;
        } else {
            this.containerEl = null as unknown as HTMLElement;
            this.plugin = containerElOrPlugin as IEbbinghausPlugin;
        }
    }

    attach(containerEl: HTMLElement) {
        this.containerEl = containerEl;
    }

    render() {
        if (this._rafId) { cancelAnimationFrame(this._rafId); this._rafId = null; }
        if (!this.containerEl.isConnected) {
            this._rafId = requestAnimationFrame(() => { this.render(); });
            return;
        }
        this.cleanupOverlay();
        try {
            this.renderInternal();
        } catch (err) {
            console.error('[EbbInbox] 渲染崩溃:', err);
        }
    }

    cleanupOverlay() {
        if (this._activeOverlay && this._activeOverlay.isConnected) {
            this._activeOverlay.remove();
        }
        this._activeOverlay = null;
    }

    cleanup() {
        if (this._rafId) {
            cancelAnimationFrame(this._rafId);
            this._rafId = null;
        }
        this.cleanupOverlay();
    }

    private renderInternal() {
        this.containerEl.empty();
        this.containerEl.addClass('ebb-inbox-panel');

        this.renderQuickAdd();
        this.renderStagedList();
        this.renderDraftList();
        this.renderBatchBar();
    }

    renderQuickAdd() {
        const form = this.containerEl.createDiv({ cls: 'ebb-inbox-quick-add' });
        form.createEl('div', { cls: 'ebb-inbox-section-title', text: '📥 快速添加' });

        const row1 = form.createDiv({ cls: 'ebb-inbox-form-row' });
        const topicLabel = row1.createEl('span', { cls: 'ebb-inbox-label', text: '主题:' });
        const topicInput = row1.createEl('input', { cls: 'ebb-inbox-input', type: 'text' });
        topicInput.placeholder = '输入学习内容名称...';

        const row2 = form.createDiv({ cls: 'ebb-inbox-form-row' });
        const tagLabel = row2.createEl('span', { cls: 'ebb-inbox-label', text: '标签:' });
        const tagInput = row2.createEl('input', { cls: 'ebb-inbox-input', type: 'text' });
        tagInput.placeholder = '选填，如：中教、外教';

        const addBtn = form.createEl('button', { cls: 'ebb-inbox-add-btn', text: '+ 添加到暂存' });

        const doAdd = async () => {
            const rawTopic = sanitizeTopicName(topicInput.value);
            if (!rawTopic) return;
            const tag = tagInput.value.trim();
            const newItem: InboxItem = {
                id: `inbox-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                topicName: rawTopic,
                tag,
                status: 'draft',
                createdAt: moment().format('YYYY-MM-DD HH:mm')
            };
            this.plugin.settings.inboxItems.push(newItem);
            await this.plugin.saveSettings();
            topicInput.value = '';
            topicInput.focus();
            this.render();
        };

        addBtn.onclick = () => { void doAdd(); };
        topicInput.onkeydown = (e) => { if (e.key === 'Enter') void doAdd(); };
    }

    renderStagedList() {
        const staged = this.plugin.settings.inboxItems.filter(i => i.status === 'staged');
        if (staged.length === 0) return;

        const section = this.containerEl.createDiv({ cls: 'ebb-inbox-section' });
        section.createEl('div', { cls: 'ebb-inbox-section-title', text: `⏳ 待确认 (${staged.length})` });

        staged.forEach(item => {
            this.renderStagedCard(section, item);
        });
    }

    renderStagedCard(container: HTMLElement, item: InboxItem) {
        const card = container.createDiv({ cls: `ebb-inbox-card ebb-inbox-staged ${this.selectedItems.has(item.id) ? 'ebb-inbox-selected' : ''}` });

        const header = card.createDiv({ cls: 'ebb-inbox-card-header' });

        const cb = header.createEl('input', { type: 'checkbox', cls: 'ebb-inbox-cb' });
        cb.checked = this.selectedItems.has(item.id);
        cb.onclick = (e) => {
            e.stopPropagation();
            if (this.selectedItems.has(item.id)) this.selectedItems.delete(item.id);
            else this.selectedItems.add(item.id);
            this.render();
        };

        header.createEl('span', { cls: 'ebb-inbox-card-icon', text: '📕' });
        header.createEl('span', { cls: 'ebb-inbox-card-title', text: item.topicName });

        const meta = card.createDiv({ cls: 'ebb-inbox-card-meta' });
        if (item.tag) {
            const tagPill = meta.createEl('span', { cls: 'ebb-inbox-tag-pill', text: item.tag });
            const tagColor = getTagColor(item.tag, this.plugin.settings.tagColors);
            setCssProps(tagPill, { backgroundColor: tagColor + '22', color: tagColor, borderColor: tagColor + '44' });
        }
        if (item.intervals) meta.createEl('span', { text: `间隔: ${item.intervals.join(',')}` });
        if (item.startDate) meta.createEl('span', { text: `起始: ${item.startDate.slice(5)}` });

        if (item.generatedTasks && item.generatedTasks.length > 0) {
            const taskRounds = getTaskRounds(item.generatedTasks);
            const templates = this.plugin.settings.complexityConfigs;
            const totalPts = item.generatedTasks.reduce((s, t) => s + getTaskPoints(t, taskRounds, templates), 0);
            meta.createEl('span', { cls: 'ebb-inbox-pts', text: `${item.generatedTasks.length}个任务 · ${totalPts}积分` });
        }

        const previewArea = card.createDiv({ cls: 'ebb-inbox-preview' });
        if (item.generatedTasks && item.generatedTasks.length > 0) {
            const taskRounds = getTaskRounds(item.generatedTasks);
            item.generatedTasks.forEach((t, idx) => {
                const rNum = taskRounds[t.id] || idx + 1;
                const chip = previewArea.createEl('span', { cls: 'ebb-inbox-task-chip' });
                chip.textContent = `第${rNum}轮 ${t.dueDate.slice(5)}`;
            });
        }

        if (this.editingItemId === item.id) {
            this.renderInlineEdit(card, item);
        } else {
            const actions = card.createDiv({ cls: 'ebb-inbox-actions' });

            const previewBtn = actions.createEl('button', { cls: 'ebb-inbox-btn ebb-inbox-btn-preview', text: '👁️ 预览详情' });
            previewBtn.onclick = () => this.openPreviewModal(item);

            const editBtn = actions.createEl('button', { cls: 'ebb-inbox-btn ebb-inbox-btn-edit', text: '✏️ 编辑' });
            editBtn.onclick = () => { this.editingItemId = item.id; this.render(); };

            const confirmBtn = actions.createEl('button', { cls: 'ebb-inbox-btn ebb-inbox-btn-confirm', text: '✓ 确认入库' });
            confirmBtn.onclick = async () => { await this.confirmSingleItem(item); };

            const delBtn = actions.createEl('button', { cls: 'ebb-inbox-btn ebb-inbox-btn-delete', text: '✗' });
            delBtn.onclick = async () => { await this.deleteItem(item.id); };
        }
    }

    renderInlineEdit(container: HTMLElement, item: InboxItem) {
        const editPanel = container.createDiv({ cls: 'ebb-inbox-inline-edit' });

        const row1 = editPanel.createDiv({ cls: 'ebb-inbox-edit-row' });
        row1.createEl('span', { text: '主题:' });
        const nameInput = row1.createEl('input', { type: 'text', value: item.topicName });

        const row2 = editPanel.createDiv({ cls: 'ebb-inbox-edit-row' });
        row2.createEl('span', { text: '标签:' });
        const tagInput = row2.createEl('input', { type: 'text', value: item.tag || '' });

        const row3 = editPanel.createDiv({ cls: 'ebb-inbox-edit-row' });
        row3.createEl('span', { text: '起始日期:' });
        const dateInput = row3.createEl('input', { type: 'date', value: item.startDate || moment().format('YYYY-MM-DD') });

        const row4 = editPanel.createDiv({ cls: 'ebb-inbox-edit-row' });
        row4.createEl('span', { text: '间隔:' });
        const intervalInput = row4.createEl('input', { type: 'text', value: item.intervals?.join(', ') || this.plugin.settings.customIntervals });

        const rowComp = editPanel.createDiv({ cls: 'ebb-inbox-edit-row' });
        rowComp.createEl('span', { text: '复杂度:' });
        const compSelect = rowComp.createEl('select');
        setCssProps(compSelect, { flex: '1', fontSize: '0.85em' });
        const currentComp = item.complexity || 'normal';
        (['easy','normal','hard'] as ComplexityLevel[]).forEach(lvl => {
            const info = COMPLEXITY_LABELS[lvl];
            const opt = compSelect.createEl('option', { value: lvl, text: `${info.emoji} ${info.name}` });
            if (lvl === currentComp) (opt as HTMLOptionElement).selected = true;
        });

        const btnRow = editPanel.createDiv({ cls: 'ebb-inbox-edit-btns' });
        const saveBtn = btnRow.createEl('button', { cls: 'ebb-inbox-btn ebb-inbox-btn-confirm', text: '重新计算' });
        const cancelBtn = btnRow.createEl('button', { cls: 'ebb-inbox-btn', text: '取消' });

        saveBtn.onclick = async () => {
            const newName = sanitizeTopicName(nameInput.value);
            if (!newName) return;
            const intervals = parseAndValidateIntervals(intervalInput.value);
            if (!intervals) return;

            item.topicName = newName;
            item.tag = tagInput.value.trim();
            item.startDate = dateInput.value;
            item.intervals = intervals;
            item.complexity = compSelect.value as ComplexityLevel;
            item.generatedTasks = this.generateTasksForItem(item);

            this.editingItemId = null;
            await this.plugin.saveSettings();
            this.render();
        };

        cancelBtn.onclick = () => { this.editingItemId = null; this.render(); };
    }

    renderDraftList() {
        const drafts = this.plugin.settings.inboxItems.filter(i => i.status === 'draft');
        if (drafts.length === 0) return;

        const section = this.containerEl.createDiv({ cls: 'ebb-inbox-section' });
        section.createEl('div', { cls: 'ebb-inbox-section-title', text: `📄 草稿 (${drafts.length})` });

        drafts.forEach(item => {
            const card = section.createDiv({ cls: 'ebb-inbox-card ebb-inbox-draft' });

            const header = card.createDiv({ cls: 'ebb-inbox-card-header' });
            header.createEl('span', { cls: 'ebb-inbox-card-icon', text: '📄' });
            header.createEl('span', { cls: 'ebb-inbox-card-title', text: item.topicName });

            const meta = card.createDiv({ cls: 'ebb-inbox-card-meta' });
            if (item.tag) {
                const tagPill = meta.createEl('span', { cls: 'ebb-inbox-tag-pill', text: item.tag });
                const tagColor = getTagColor(item.tag, this.plugin.settings.tagColors);
                setCssProps(tagPill, { backgroundColor: tagColor + '22', color: tagColor, borderColor: tagColor + '44' });
            }
            meta.createEl('span', { cls: 'ebb-inbox-time', text: item.createdAt });

            const actions = card.createDiv({ cls: 'ebb-inbox-actions' });

            const genBtn = actions.createEl('button', { cls: 'ebb-inbox-btn ebb-inbox-btn-gen', text: '⚙️ 生成复习计划' });
            genBtn.onclick = () => { this.stageItemFromDraft(item); };

            const delBtn = actions.createEl('button', { cls: 'ebb-inbox-btn ebb-inbox-btn-delete', text: '🗑️' });
            delBtn.onclick = async () => { await this.deleteItem(item.id); };
        });
    }

    renderBatchBar() {
        const staged = this.plugin.settings.inboxItems.filter(i => i.status === 'staged');
        if (staged.length === 0) return;

        const bar = this.containerEl.createDiv({ cls: 'ebb-inbox-batch-bar' });

        const selCount = this.selectedItems.size;
        bar.createEl('span', { cls: 'ebb-inbox-batch-info', text: `已选 ${selCount}/${staged.length} 个待确认项` });

        const selectAll = bar.createEl('button', { cls: 'ebb-inbox-btn', text: selCount < staged.length ? '全选' : '取消全选' });
        selectAll.onclick = () => {
            if (selCount < staged.length) staged.forEach(s => this.selectedItems.add(s.id));
            else this.selectedItems.clear();
            this.render();
        };

        const previewLoadBtn = bar.createEl('button', { cls: 'ebb-inbox-btn ebb-inbox-btn-preview', text: '📊 预览总负载' });
        previewLoadBtn.onclick = () => this.showBatchLoadPreview();

        const confirmAllBtn = bar.createEl('button', { cls: 'ebb-inbox-btn ebb-inbox-btn-confirm', text: '📤 全部确认并安排' });
        confirmAllBtn.onclick = async () => { await this.confirmSelectedItems(); };
    }

    generateTasksForItem(item: InboxItem): ReviewTask[] {
        const intervals = item.intervals || parseAndValidateIntervals(this.plugin.settings.customIntervals) || [1, 2, 4, 7, 15];
        const startDate = item.startDate || moment().format('YYYY-MM-DD');
        const c: ComplexityLevel = item.complexity || 'normal';
        const rawTasks: ReviewTask[] = intervals.map((days, idx) => ({
            id: `task-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 8)}`,
            topicName: item.topicName,
            dueDate: moment(startDate).add(days, 'days').format('YYYY-MM-DD'),
            isCompleted: false,
            tag: item.tag || undefined,
            complexity: c,
            smStatus: 'scheduled'
        }));
        return deduplicateTaskDates(rawTasks, this.plugin.settings.tasks);
    }

    stageItemFromDraft(item: InboxItem) {
        const modalContent = this.buildStageForm(item);
        this.containerEl.appendChild(modalContent);
    }

    buildStageForm(item: InboxItem): HTMLElement {
        this.cleanupOverlay();
        const overlay = document.body.createDiv({ cls: 'ebb-inbox-overlay' });
        this._activeOverlay = overlay;
        const dialog = overlay.createDiv({ cls: 'ebb-inbox-stage-dialog' });

        dialog.createEl('h3', { text: `⚙️ 生成复习计划 — ${item.topicName}` });

        const f1 = dialog.createDiv({ cls: 'ebb-inbox-edit-row' });
        f1.createEl('label', { text: '起始日期:' });
        const dInput = f1.createEl('input', { type: 'date', value: moment().format('YYYY-MM-DD') });

        const f2 = dialog.createDiv({ cls: 'ebb-inbox-edit-row' });
        f2.createEl('label', { text: '间隔模板:' });
        const iInput = f2.createEl('input', { type: 'text', value: this.plugin.settings.customIntervals });

        const fComp = dialog.createDiv({ cls: 'ebb-inbox-edit-row' });
        fComp.createEl('label', { text: '复杂度:' });
        const compSel = fComp.createEl('select');
        setCssProps(compSel, { flex: '1', fontSize: '0.85em' });
        (['easy','normal','hard'] as ComplexityLevel[]).forEach(lvl => {
            const info = COMPLEXITY_LABELS[lvl];
            compSel.createEl('option', { value: lvl, text: `${info.emoji} ${info.name}` });
        });

        let userModifiedInterval = false;
        iInput.addEventListener('input', () => { userModifiedInterval = true; });

        compSel.onchange = async () => {
            const lvl = compSel.value as ComplexityLevel;
            const configs = this.plugin.settings.complexityConfigs || DEFAULT_COMPLEXITY_CONFIGS;
            const cfg = configs[lvl] || DEFAULT_COMPLEXITY_CONFIGS[lvl];
            const newIntervals = cfg.intervals;
            if (userModifiedInterval) {
                const currentVal = iInput.value.trim();
                if (currentVal && currentVal !== newIntervals.join(', ')) {
                    const shouldOverwrite = await showConfirm(this.plugin.app, '间隔已被手动修改，是否覆盖为推荐间隔？');
                    if (!shouldOverwrite) return;
                }
            }
            iInput.value = newIntervals.join(', ');
            userModifiedInterval = false;
        };

        const btnRow = dialog.createDiv({ cls: 'ebb-inbox-stage-btns' });
        const genBtn = btnRow.createEl('button', { cls: 'ebb-inbox-btn ebb-inbox-btn-confirm', text: '生成计划' });
        const cancelBtn = btnRow.createEl('button', { cls: 'ebb-inbox-btn', text: '取消' });

        genBtn.onclick = async () => {
            const intervals = parseAndValidateIntervals(iInput.value);
            if (!intervals) return;
            item.status = 'staged';
            item.intervals = intervals;
            item.startDate = dInput.value;
            item.complexity = compSel.value as ComplexityLevel;
            item.generatedTasks = this.generateTasksForItem(item);

            await this.plugin.saveSettings();
            overlay.remove();
            this.render();
        };

        cancelBtn.onclick = () => overlay.remove();
        overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };

        return overlay;
    }

    async confirmSingleItem(item: InboxItem) {
        if (!item.generatedTasks || item.generatedTasks.length === 0) return;

        this.plugin.settings.tasks.push(...item.generatedTasks);
        this.plugin.settings.inboxItems = this.plugin.settings.inboxItems.filter(i => i.id !== item.id);
        this.selectedItems.delete(item.id);
        await this.plugin.saveSettings();
        this.render();
    }

    async confirmSelectedItems() {
        const targets = this.plugin.settings.inboxItems.filter(
            i => i.status === 'staged' && i.generatedTasks && i.generatedTasks.length > 0 && (this.selectedItems.size === 0 || this.selectedItems.has(i.id))
        );

        if (targets.length === 0) return;

        let allNewTasks: ReviewTask[] = [];
        targets.forEach(item => {
            allNewTasks = allNewTasks.concat(item.generatedTasks!);
        });

        const existingTasks = this.plugin.settings.tasks.filter(t => !t.isCompleted);
        const templates = this.plugin.settings.complexityConfigs;
        const pointLimit = this.plugin.settings.dailyPointLimit;
        const dailyLimit = this.plugin.settings.dailyTaskLimit;
        const maxSpreadDays = this.plugin.settings.maxSpreadDays || 14;
        const minTopicGapDays = this.plugin.settings.minTopicGapDays ?? 1;

        const spreadResult = smartSpread(allNewTasks, existingTasks, dailyLimit, maxSpreadDays, templates, pointLimit, { minTopicGapDays });
        this.plugin.settings.tasks.push(...spreadResult.tasks);
        const confirmIds = new Set(targets.map(t => t.id));
        this.plugin.settings.inboxItems = this.plugin.settings.inboxItems.filter(i => !confirmIds.has(i.id));
        this.selectedItems.clear();
        await this.plugin.saveSettings();
        this.render();

        if (spreadResult.failedCount > 0) {
            new Notice(`⚠️ ${spreadResult.failedCount} 个任务因容量或间距限制无法在 ${maxSpreadDays} 天内安排，已保留在原日期`, 6000);
        }
    }

    showBatchLoadPreview() {
        const targets = this.plugin.settings.inboxItems.filter(
            i => i.status === 'staged' && i.generatedTasks && i.generatedTasks.length > 0 && (this.selectedItems.size === 0 || this.selectedItems.has(i.id))
        );

        if (targets.length === 0) return;

        let allNewTasks: ReviewTask[] = [];
        targets.forEach(item => { allNewTasks = allNewTasks.concat(item.generatedTasks!); });

        const existingTasks = [...this.plugin.settings.tasks];
        const templates = this.plugin.settings.complexityConfigs;
        const pointLimit = this.plugin.settings.dailyPointLimit;
        const dailyLimit = this.plugin.settings.dailyTaskLimit;

        const rows = buildPreviewRows(allNewTasks, existingTasks, dailyLimit, templates, pointLimit);

        const overlay = document.body.createDiv({ cls: 'ebb-inbox-overlay' });
        this.cleanupOverlay();
        this._activeOverlay = overlay;
        const dialog = overlay.createDiv({ cls: 'ebb-inbox-load-dialog' });

        dialog.createEl('h3', { text: '📊 负载预览（全部确认后）' });

        if (rows.length === 0) {
            dialog.createEl('p', { text: '没有可预览的任务', cls: 'ebb-inbox-empty-hint' });
        } else {
            const tableWrap = dialog.createDiv({ cls: 'ebb-inbox-load-table-wrap' });
            const table = tableWrap.createEl('table', { cls: 'ebb-inbox-load-table' });
            const thead = table.createEl('thead');
            const hr = thead.createEl('tr');
            ['日期', '新增任务', '已有负载', '合计积分', '状态'].forEach(h => hr.createEl('th', { text: h }));

            const tbody = table.createEl('tbody');
            rows.forEach((row: PreviewRow) => {
                const tr = tbody.createEl('tr');
                tr.addClass(`ebb-load-${row.level}`);
                tr.createEl('td', { text: row.displayDate });
                tr.createEl('td', { text: String(row.newTasks.length) });
                tr.createEl('td', { text: `${row.existingPoints}分 (${row.existingCount}个)` });
                tr.createEl('td', { text: `${row.totalPointsAfterAdd}/${pointLimit}`, cls: row.level === 'over' ? 'ebb-load-over-text' : '' });
                const statusTd = tr.createEl('td');
                statusTd.createEl('span', {
                    cls: `ebb-load-badge ebb-load-badge-${row.level}`,
                    text: row.level === 'over' ? '超载' : row.level === 'warn' ? '偏多' : '正常'
                });
            });
        }

        const closeBtn = dialog.createEl('button', { cls: 'ebb-inbox-btn', text: '关闭' });
        closeBtn.onclick = () => overlay.remove();
        overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
    }

    openPreviewModal(item: InboxItem) {
        if (!item.generatedTasks || item.generatedTasks.length === 0) return;

        const intervalsStr = item.intervals?.join(', ') || this.plugin.settings.customIntervals;

        const modal = new TaskPreviewModal(
            (this.plugin as any).app,
            this.plugin,
            item.topicName,
            item.tag || '',
            item.intervals || parseAndValidateIntervals(intervalsStr) || [1, 2, 4, 7, 15],
            item.startDate || moment().format('YYYY-MM-DD')
        );
        modal.rawTasks = [...(item.generatedTasks || [])];
        modal.onConfirm = async () => {
            this.plugin.settings.inboxItems = this.plugin.settings.inboxItems.filter(i => i.id !== item.id);
            this.selectedItems.delete(item.id);
            await this.plugin.saveSettings();
            this.render();
        };
        modal.open();
    }

    async deleteItem(id: string) {
        this.plugin.settings.inboxItems = this.plugin.settings.inboxItems.filter(i => i.id !== id);
        this.selectedItems.delete(id);
        await this.plugin.saveSettings();
        this.render();
    }
}
