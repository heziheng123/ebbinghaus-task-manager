import { MarkdownRenderChild, Notice, moment } from 'obsidian';
import { ReviewTask, IEbbinghausPlugin, StudyOutlineNode, ComplexityLevel } from '../types';
import { getGroupedTasks, getTaskRounds, getTaskPoints, getDayPointLoad, getTagColor, ensureTagColors, getTagStats, TagStats, setCssProps } from '../utils';
import { rescheduleTasksToToday, rescheduleTasksToNearest, findBestDateForTask, hasPendingEarlierRound, getOccupiedMap } from '../utils/scheduler';
import {
    getChildren,
    getTasksForNode,
    getFreeTasks,
    getNodeProgress,
    getNodeDetailStats,
    buildPathString
} from '../utils/outline';
import { OutlineManagementModal } from '../modals/outline-management-modal';
import { OutlineAddTaskModal } from '../modals/outline-add-task-modal';
import { OutlineEditTaskModal } from '../modals/outline-edit-task-modal';
import { RoundManagerModal } from '../modals/round-manager-modal';
import { renderKanbanView } from './kanban-view';
import {
    ebbVar,
    renderTopicRow,
    renderConfirmBar,
    renderTimelinePanel,
    renderProgressRing,
    getTopicStatusInfo,
    renderMiniProgressBar
} from '../ui/shared-ui';

type FilterStatus = 'all' | 'pending' | 'done';
type SortBy = 'date' | 'completion';
type ViewMode = 'matrix' | 'outline' | 'kanban';
type GroupBy = 'none' | 'date' | 'tag';
type NodeStatus = 'not_started' | 'in_progress' | 'completed';
type DashLayoutMode = 'card' | 'list';

const STATUS_LABEL_MAP: Record<NodeStatus, string> = { not_started: '未开始', in_progress: '复习中', completed: '已完成' };

export class EbbinghausDashboardWidget extends MarkdownRenderChild {
    plugin: IEbbinghausPlugin;
    filterTag: string = 'all';
    filterStatus: FilterStatus = 'all';
    sortBy: SortBy = 'date';
    searchQuery: string = '';
    viewMode: ViewMode = 'matrix';
    expandedNodes: Set<string> = new Set();
    expandedListTopics: Set<string> = new Set();
    outlineStatusFilter: string = 'all';
    selectedBookId: string = 'all';
    groupBy: GroupBy = 'none';
    dashLayout: DashLayoutMode = 'card';
    private searchTimer: number | null = null;
    private isComposing: boolean = false;
    private _rafId: number | null = null;
    private _renderDebounceTimer: number | null = null;
    private _outsideClickHandler: ((e: MouseEvent) => void) | null = null;
    private _outsideClickTimeout: number | null = null;
    private _rafRetryCount: number = 0;
    private static readonly MAX_RAF_RETRIES = 10;

    constructor(containerEl: HTMLElement, plugin: IEbbinghausPlugin) {
        super(containerEl);
        this.plugin = plugin;
        this.filterTag = plugin.settings.lastFilterTag || 'all';
        this.filterStatus = (plugin.settings.dashFilterStatus as FilterStatus) || 'all';
        this.sortBy = (plugin.settings.dashSortBy as SortBy) || 'date';
        this.viewMode = (plugin.settings.dashViewMode as ViewMode) || 'matrix';
        this.outlineStatusFilter = plugin.settings.outlineStatusFilter || 'all';
        this.selectedBookId = plugin.settings.selectedBookId || 'all';
        this.groupBy = (plugin.settings.dashGroupBy as GroupBy) || 'none';
        this.dashLayout = (plugin.settings.dashLayout as DashLayoutMode) || 'card';
        if (plugin.settings.expandedNodeIds && Array.isArray(plugin.settings.expandedNodeIds)) {
            const validIds = new Set(plugin.settings.outlineNodes.map(n => n.id));
            this.expandedNodes = new Set(plugin.settings.expandedNodeIds.filter(id => validIds.has(id)));
        }
    }

    private async persistUIState() {
        this.plugin.settings.lastFilterTag = this.filterTag;
        this.plugin.settings.dashFilterStatus = this.filterStatus;
        this.plugin.settings.dashSortBy = this.sortBy;
        this.plugin.settings.dashViewMode = this.viewMode;
        this.plugin.settings.outlineStatusFilter = this.outlineStatusFilter;
        this.plugin.settings.selectedBookId = this.selectedBookId;
        this.plugin.settings.dashGroupBy = this.groupBy;
        this.plugin.settings.dashLayout = this.dashLayout;
        await this.plugin.saveSettings();
    }

    private async persistExpandedNodes() {
        this.plugin.settings.expandedNodeIds = [...this.expandedNodes];
        await this.plugin.saveSettings();
    }

    onload() {
        this.plugin.registerDashboardWidget(this);
        this.render();
    }

    onunload() {
        if (this._rafId) { cancelAnimationFrame(this._rafId); this._rafId = null; }
        if (this._renderDebounceTimer) { clearTimeout(this._renderDebounceTimer); this._renderDebounceTimer = null; }
        if (this.searchTimer) { clearTimeout(this.searchTimer); this.searchTimer = null; }
        if (this._outsideClickHandler) {
            document.removeEventListener('mousedown', this._outsideClickHandler);
            this._outsideClickHandler = null;
        }
        if (this._outsideClickTimeout) {
            clearTimeout(this._outsideClickTimeout);
            this._outsideClickTimeout = null;
        }
        const tooltip = document.body.querySelector('.ebb-cal-tooltip');
        if (tooltip) tooltip.remove();
        this.plugin.unregisterDashboardWidget(this);
    }

    render() {
        if (this._renderDebounceTimer) { clearTimeout(this._renderDebounceTimer); this._renderDebounceTimer = null; }
        if (this._rafId) { cancelAnimationFrame(this._rafId); this._rafId = null; }
        if (!this.containerEl.isConnected) {
            if (this._rafRetryCount >= EbbinghausDashboardWidget.MAX_RAF_RETRIES) {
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
                console.error('[Ebbinghaus Dashboard] 渲染崩溃:', err);
                this.containerEl.empty();
                this.containerEl.addClass('ebb-dashboard-widget');
                const errDiv = this.containerEl.createDiv({ cls: 'ebb-dash-error' });
                const titleEl = errDiv.createEl('div', { text: '⚠️ 仪表盘渲染出错' });
                setCssProps(titleEl, { fontSize: '1.2em', fontWeight: '600', color: ebbVar('--ebb-color-danger'), marginBottom: '8px' });
                const errMsg = errDiv.createEl('div', { text: String(err instanceof Error ? err.message : err) });
                setCssProps(errMsg, { fontSize: '0.82em', color: 'var(--text-faint)', wordBreak: 'break-word' });
                const retryBtn = errDiv.createEl('button', { cls: 'mod-cta', text: '🔄 重试渲染' });
                setCssProps(retryBtn, { marginTop: '10px' });
                retryBtn.onclick = () => { this.render(); };
            }
        }, 50);
    }

    private renderInternal() {
        this.containerEl.empty();
        this.containerEl.addClass('ebb-dashboard-widget');

        const allTasks: ReviewTask[] = this.plugin.settings.tasks;

        const titleDiv = this.containerEl.createEl('div', { cls: 'ebb-dashboard-title' });
        titleDiv.createEl('h2', { text: '📊 复习进度仪表盘' });

        if (allTasks.length > 0) {
            const deleteAllBtn = titleDiv.createEl('button', { cls: 'ebb-dash-delete-all', text: '🗑️ 清空所有任务' });
            deleteAllBtn.onclick = () => {
                renderConfirmBar(titleDiv, `⚠️ 确定要删除全部 ${allTasks.length} 个复习任务吗？可撤销`, async () => {
                    const snapshot = [...this.plugin.settings.tasks];
                    this.plugin.settings.tasks = [];
                    await this.plugin.pushUndo({
                        id: `undo-${Date.now()}`,
                        type: 'delete_all',
                        description: '清空所有任务',
                        deletedTasks: snapshot,
                        timestamp: Date.now()
                    });
                    await this.plugin.saveSettings();
                    this.render();
                });
            };
        }

        if (this.plugin.canUndo()) {
            const undoBar = this.containerEl.createDiv({ cls: 'ebb-undo-bar' });
            const lastEntry = this.plugin.undoStack[0]!;
            undoBar.createEl('span', { text: `↩️ 可撤销：${lastEntry.description} (${lastEntry.deletedTasks.length}个任务)` });
            const undoBtn = undoBar.createEl('button', { cls: 'ebb-undo-btn', text: '撤销' });
            undoBtn.onclick = async () => { await this.plugin.popUndo(); };
        }

        if (allTasks.length === 0) {
            const emptyDiv = this.containerEl.createDiv({ cls: 'ebb-dash-empty' });
            setCssProps(emptyDiv.createEl('div', { text: '☕ 暂无学习内容' }), { fontSize: '1.5em' });
            emptyDiv.createEl('div', { text: '添加学习内容后将在此显示复习进度' });
            return;
        }

        const todayStr = moment().format('YYYY-MM-DD');
        const totalTopics = new Set(allTasks.map(t => t.topicName)).size;
        const totalTasks = allTasks.length;
        const completedCount = allTasks.filter(t => t.isCompleted).length;
        const todayDueCount = allTasks.filter(t => !t.isCompleted && t.dueDate === todayStr).length;
        const overdueCount = allTasks.filter(t => !t.isCompleted && t.dueDate < todayStr).length;
        const completionRate = totalTasks > 0 ? Math.round((completedCount / totalTasks) * 100) : 0;

        const taskRounds = getTaskRounds(allTasks);
        const configs = this.plugin.settings.complexityConfigs;
        const confirmedTasks = allTasks.filter(t => !t.isCompleted);
        const todayPoints = getDayPointLoad(todayStr, confirmedTasks, taskRounds, configs);

        const weekStart = moment().startOf('week');
        let weekPoints = 0;
        let daysWithTasks = 0;
        for (let i = 0; i < 7; i++) {
            const d = moment(weekStart).add(i, 'days').format('YYYY-MM-DD');
            const dayConfirmed = confirmedTasks.filter(t => t.dueDate === d);
            const dp = getDayPointLoad(d, dayConfirmed, taskRounds, configs);
            weekPoints += dp;
            if (dp > 0) daysWithTasks++;
        }
        const avgDailyPoints = daysWithTasks > 0 ? Math.round(weekPoints / daysWithTasks) : 0;

        this.renderStatsSummary(totalTopics, totalTasks, todayDueCount, overdueCount, completionRate, todayPoints, weekPoints, avgDailyPoints);

        if (overdueCount > 0) {
            this.renderOverdueNotice(allTasks, todayStr);
        }

        this.renderViewTabs();

        if (this.viewMode === 'outline') {
            this.renderOutlineView(allTasks);
            return;
        }

        if (this.viewMode === 'kanban') {
            renderKanbanView(this.containerEl, this.plugin, allTasks, this.filterTag, this.searchQuery, () => this.render());
            return;
        }

        this.renderFilterBar(allTasks);

        const tagStatsList = getTagStats(allTasks, todayStr);
        if (tagStatsList.length > 0) {
            this.renderTagStats(tagStatsList);
        }

        let filteredTasks = [...allTasks];

        if (this.filterTag !== 'all') {
            filteredTasks = filteredTasks.filter(t => t.tag === this.filterTag);
        }

        if (this.searchQuery.trim()) {
            const q = this.searchQuery.trim().toLowerCase();
            filteredTasks = filteredTasks.filter(t => t.topicName.toLowerCase().includes(q));
        }

        const grouped = getGroupedTasks(filteredTasks);

        if (this.filterStatus === 'pending') {
            for (const topic in grouped) {
                const allDone = grouped[topic]!.every(t => t.isCompleted);
                if (allDone) delete grouped[topic];
            }
        } else if (this.filterStatus === 'done') {
            for (const topic in grouped) {
                const hasPending = grouped[topic]!.some(t => !t.isCompleted);
                if (hasPending) delete grouped[topic];
            }
        }

        if (this.filterStatus !== 'all') {
            const remainingTopics = new Set(Object.keys(grouped));
            filteredTasks = filteredTasks.filter(t => remainingTopics.has(t.topicName));
        }

        let topics = Object.keys(grouped);
        if (this.sortBy === 'completion') {
            topics.sort((a: string, b: string): number => {
                const tasksA = grouped[a]!;
                const tasksB = grouped[b]!;
                const rateA = tasksA.length > 0 ? tasksA.filter(t => t.isCompleted).length / tasksA.length : 0;
                const rateB = tasksB.length > 0 ? tasksB.filter(t => t.isCompleted).length / tasksB.length : 0;
                return rateA - rateB;
            });
        } else {
            topics.sort((a: string, b: string): number => {
                const dateA = grouped[a]?.[0]?.dueDate ?? '';
                const dateB = grouped[b]?.[0]?.dueDate ?? '';
                return dateA.localeCompare(dateB);
            });
        }

        if (topics.length === 0) {
            const noResultDiv = this.containerEl.createDiv({ cls: 'ebb-dash-empty' });
            setCssProps(noResultDiv.createEl('div', { text: '🔍 没有符合筛选条件的内容' }), { fontSize: '1.3em' });
            return;
        }

        if (this.groupBy !== 'none') {
            this.renderGroupedMatrix(this.containerEl, filteredTasks, this.sortBy);
        } else {
            this.renderMatrixTable(this.containerEl, filteredTasks, { topicHeader: '学习内容', showTag: true, showAction: true, deleteBtnText: '🗑️ 删除', sortBy: this.sortBy });
        }
    }

    renderStatsSummary(totalTopics: number, totalTasks: number, todayDue: number, overdue: number, rate: number, todayPoints: number, weekPoints: number, avgDailyPoints: number) {
        const summaryWrap = this.containerEl.createDiv({ cls: 'ebb-dash-summary' });

        const statCards = [
            { label: '学习内容', value: String(totalTopics), icon: '📚', cls: '' },
            { label: '总任务数', value: String(totalTasks), icon: '📋', cls: '' },
            { label: '今日到期', value: String(todayDue), icon: '⏰', cls: todayDue > 0 ? 'ebb-stat-highlight' : '' },
            { label: '逾期未完成', value: String(overdue), icon: '⚠️', cls: overdue > 0 ? 'ebb-stat-warn' : '' },
            { label: '今日积分', value: String(todayPoints), icon: '🎯', cls: todayPoints > 0 ? 'ebb-stat-highlight' : '' },
            { label: '本周积分', value: String(weekPoints), icon: '📊', cls: '' },
        ];

        statCards.forEach((card, idx) => {
            const cardEl = summaryWrap.createDiv({ cls: `ebb-stat-card ${card.cls} ebb-stat-pop` });
            setCssProps(cardEl, { animationDelay: `${idx * 60}ms` });
            cardEl.createEl('span', { cls: 'ebb-stat-icon', text: card.icon });
            const info = cardEl.createDiv({ cls: 'ebb-stat-info' });
            info.createEl('span', { cls: 'ebb-stat-value', text: card.value });
            info.createEl('span', { cls: 'ebb-stat-label', text: card.label });
        });

        const progressSection = summaryWrap.createDiv({ cls: 'ebb-progress-section' });
        const progressLabel = progressSection.createDiv({ cls: 'ebb-progress-label' });
        progressLabel.createEl('span', { text: '整体完成率' });
        progressLabel.createEl('span', { cls: 'ebb-progress-percent', text: `${rate}%` });

        const progressTrack = progressSection.createDiv({ cls: 'ebb-progress-track' });
        const progressFill = progressTrack.createDiv({ cls: 'ebb-progress-fill ebb-progress-grow' });
        setCssProps(progressFill, { width: `${rate}%` });
        if (rate >= 80) progressFill.addClass('ebb-progress-high');
        else if (rate >= 40) progressFill.addClass('ebb-progress-mid');
        else progressFill.addClass('ebb-progress-low');

        const dataActions = summaryWrap.createDiv({ cls: 'ebb-data-actions' });
        const exportBtn = dataActions.createEl('button', { cls: 'ebb-data-btn', text: '📤 导出数据' });
        exportBtn.onclick = () => { void this.plugin.exportPluginData(); };
        const importBtn = dataActions.createEl('button', { cls: 'ebb-data-btn', text: '📥 导入数据' });
        importBtn.onclick = () => { void this.plugin.importPluginData(); };
    }

    renderViewTabs() {
        const tabBar = this.containerEl.createDiv({ cls: 'ebb-view-tabs' });
        const matrixBtn = tabBar.createEl('button', { cls: `ebb-view-tab ${this.viewMode === 'matrix' ? 'active' : ''}`, text: '📋 矩阵视图' });
        matrixBtn.onclick = () => { this.viewMode = 'matrix'; this.persistUIState(); this.render(); };
        const outlineBtn = tabBar.createEl('button', { cls: `ebb-view-tab ${this.viewMode === 'outline' ? 'active' : ''}`, text: '📂 目录视图' });
        outlineBtn.onclick = () => { this.viewMode = 'outline'; this.persistUIState(); this.render(); };
        const kanbanBtn = tabBar.createEl('button', { cls: `ebb-view-tab ${this.viewMode === 'kanban' ? 'active' : ''}`, text: '📌 看板视图' });
        kanbanBtn.onclick = () => { this.viewMode = 'kanban'; this.persistUIState(); this.render(); };
    }

    renderOutlineView(allTasks: ReviewTask[]) {
        const nodes = this.plugin.settings.outlineNodes;

        if (nodes.length === 0) {
            const emptyDiv = this.containerEl.createDiv({ cls: 'ebb-dash-empty' });
            setCssProps(emptyDiv.createEl('div', { text: '📂 尚未创建学习目录' }), { fontSize: '1.3em' });
            setCssProps(emptyDiv.createEl('div', { text: '请在下方创建目录结构，或使用矩阵视图管理自由任务' }), { color: 'var(--text-muted)', marginTop: '8px' });
            const createBtn = emptyDiv.createEl('button', { cls: 'mod-cta', text: '📂 创建学习目录' });
            setCssProps(createBtn, { marginTop: '12px' });
            createBtn.onclick = () => new OutlineManagementModal(this.plugin.app, this.plugin, () => { this.render(); }).open();
            return;
        }

        const toolbar = this.containerEl.createDiv({ cls: 'ebb-outline-toolbar' });
        const leftTools = toolbar.createDiv({ cls: 'ebb-outline-tb-left' });

        const searchInput = leftTools.createEl('input', { type: 'text', cls: 'ebb-outline-search-input', placeholder: '🔍 搜索章节或任务...' });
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

        const statusSelect = leftTools.createEl('select', { cls: 'ebb-outline-filter-select' });
        statusSelect.createEl('option', { value: 'all', text: '全部状态' });
        statusSelect.createEl('option', { value: 'not_started', text: '未开始' });
        statusSelect.createEl('option', { value: 'in_progress', text: '复习中' });
        statusSelect.createEl('option', { value: 'completed', text: '已完成' });
        statusSelect.value = this.outlineStatusFilter || 'all';
        statusSelect.onchange = () => {
            this.outlineStatusFilter = statusSelect.value;
            this.persistUIState();
            this.render();
        };

        const books = getChildren(nodes, null);
        const bookSelect = leftTools.createEl('select', { cls: 'ebb-outline-filter-select' });
        bookSelect.createEl('option', { value: 'all', text: '📕 全部书籍' });
        for (const book of books) {
            bookSelect.createEl('option', { value: book.id, text: book.name });
        }
        bookSelect.value = this.selectedBookId;
        if (this.selectedBookId !== 'all' && !books.some(b => b.id === this.selectedBookId)) {
            this.selectedBookId = 'all';
            bookSelect.value = 'all';
        }
        bookSelect.onchange = () => {
            this.selectedBookId = bookSelect.value;
            this.persistUIState();
            this.render();
        };

        const mgmtBtn = toolbar.createEl('button', { cls: 'ebb-outline-mgmt-btn', text: '⚙️ 管理目录' });
        mgmtBtn.onclick = () => new OutlineManagementModal(this.plugin.app, this.plugin, () => { this.render(); }, this.selectedBookId).open();

        let filteredTasks = [...allTasks];
        if (this.filterTag !== 'all') {
            filteredTasks = filteredTasks.filter(t => t.tag === this.filterTag);
        }
        if (this.searchQuery.trim()) {
            const q = this.searchQuery.trim().toLowerCase();
            filteredTasks = filteredTasks.filter(t => t.topicName.toLowerCase().includes(q));
        }
        if (this.outlineStatusFilter && this.outlineStatusFilter !== 'all') {
            const sf = this.outlineStatusFilter;
            const matchedNodeIds = new Set<string>();
            for (const node of nodes) {
                const prog = getNodeProgress(filteredTasks, nodes, node.id);
                if (prog.status === sf) matchedNodeIds.add(node.id);
            }
            filteredTasks = filteredTasks.filter(t => {
                if (!t.outlineNodeId) return false;
                let nid: string | null = t.outlineNodeId;
                while (nid) {
                    if (matchedNodeIds.has(nid)) return true;
                    const node = nodes.find(n => n.id === nid);
                    nid = node?.parentId || null;
                }
                return false;
            });
        }

        const cardsWrap = this.containerEl.createDiv({ cls: 'ebb-cards-wrap' });

        const displayBooks = this.selectedBookId === 'all'
            ? books
            : books.filter(b => b.id === this.selectedBookId);

        if (this.selectedBookId !== 'all') {
            this.expandedNodes.add(this.selectedBookId);
        }

        const q = this.searchQuery.trim().toLowerCase();
        for (const book of displayBooks) {
            if (q && !this.nodeMatchesSearch(book, nodes, filteredTasks, q)) continue;
            this.renderBookCard(cardsWrap, book, nodes, filteredTasks, q);
        }

        const freeTasks = getFreeTasks(filteredTasks);
        if (freeTasks.length > 0) {
            this.renderFreeTaskTable(cardsWrap, freeTasks);
        }
    }

    private nodeMatchesSearch(node: StudyOutlineNode, nodes: StudyOutlineNode[], tasks: ReviewTask[], q: string): boolean {
        if (node.name.toLowerCase().includes(q)) return true;
        const nodeTasks = getTasksForNode(tasks, nodes, node.id);
        if (nodeTasks.some(t => t.topicName.toLowerCase().includes(q))) return true;
        const children = getChildren(nodes, node.id);
        for (const child of children) {
            if (this.nodeMatchesSearch(child, nodes, tasks, q)) return true;
        }
        return false;
    }

    getNodeStatusInfo(nodeId: string, nodes: StudyOutlineNode[], tasks: ReviewTask[]): { status: NodeStatus; doneCount: number; totalCount: number; rate: number } {
        const progress = getNodeProgress(tasks, nodes, nodeId);
        return { status: progress.status as NodeStatus, doneCount: progress.completedTasks, totalCount: progress.totalTasks, rate: progress.rate };
    }

    renderBookCard(container: HTMLElement, book: StudyOutlineNode, nodes: StudyOutlineNode[], tasks: ReviewTask[], q: string = '') {
        const isExpanded = this.expandedNodes.has(book.id);
        const children = getChildren(nodes, book.id);
        const detail = getNodeDetailStats(tasks, nodes, book.id);
        const info = this.getNodeStatusInfo(book.id, nodes, tasks);

        const card = container.createDiv({ cls: `ebb-book-card ebb-card-${info.status}` });

        const header = card.createDiv({ cls: 'ebb-card-header' });

        const leftPart = header.createDiv({ cls: 'ebb-card-header-left' });
        const toggleSpan = leftPart.createEl('span', { cls: 'ebb-card-toggle', text: isExpanded ? '▾' : '▸' });
        toggleSpan.onclick = async () => {
            if (isExpanded) this.expandedNodes.delete(book.id);
            else this.expandedNodes.add(book.id);
            await this.persistExpandedNodes();
            this.render();
        };

        leftPart.createEl('span', { cls: 'ebb-type-icon ebb-type-book', text: '📕' });
        leftPart.createEl('span', { cls: 'ebb-card-title', text: book.name });

        const rightPart = header.createDiv({ cls: 'ebb-card-header-right' });

        const indicator = rightPart.createEl('span', { cls: `ebb-status-indicator ebb-si-${info.status}` });
        indicator.createEl('span', { cls: 'ebb-status-dot' });
        indicator.createEl('span', { text: STATUS_LABEL_MAP[info.status] });

        if (detail.totalTasks > 0) {
            rightPart.createEl('span', { cls: 'ebb-status-count', text: `${detail.completedTasks}/${detail.totalTasks}` });
            rightPart.createEl('span', { cls: 'ebb-status-pct', text: `${Math.round(detail.rate * 100)}%` });
        }

        const barWrap = card.createDiv({ cls: 'ebb-card-progress-bar-wrap' });
        const barFill = barWrap.createDiv({ cls: `ebb-card-progress-fill ebb-bar-${info.status}` });
        setCssProps(barFill, { width: `${Math.round(detail.rate * 100)}%` });

        if (detail.totalSections > 0 || detail.totalTasks > 0) {
            const statsBar = card.createDiv({ cls: 'ebb-card-stats-bar' });
            setCssProps(statsBar, { padding: '6px 14px 8px', display: 'flex', flexDirection: 'column', gap: '4px' });

            if (detail.totalSections > 0) {
                const row1 = statsBar.createDiv({ cls: 'ebb-stats-row1' });
                setCssProps(row1, { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.76em', color: 'var(--text-muted)', flexWrap: 'wrap' });
                const secTitle = row1.createEl('span', { text: `📑 ${detail.totalSections}节` });
                setCssProps(secTitle, { fontWeight: '500', color: 'var(--text-normal)' });
                const sep1 = row1.createEl('span', { text: '·' });
                setCssProps(sep1, { color: 'var(--background-modifier-border)' });
                const doneBadge = row1.createEl('span', { text: `${detail.sectionsCompleted}已完成` });
                setCssProps(doneBadge, { color: detail.sectionsCompleted > 0 ? 'var(--text-success)' : undefined });
                const progBadge = row1.createEl('span', { text: `${detail.sectionsInProgress}复习中` });
                setCssProps(progBadge, { color: detail.sectionsInProgress > 0 ? ebbVar('--ebb-color-overdue') : undefined });
                const nsBadge = row1.createEl('span', { text: `${detail.sectionsNotStarted}未开始` });
            }

            if (detail.pendingTasks > 0 || detail.nextDueDate) {
                const row2 = statsBar.createDiv({ cls: 'ebb-stats-row2' });
                setCssProps(row2, { display: 'flex', alignItems: 'center', gap: '12px', fontSize: '0.74em', color: 'var(--text-faint)', flexWrap: 'wrap' });

                if (detail.pendingTasks > 0) {
                    const pendingWrap = row2.createEl('span');
                    setCssProps(pendingWrap, { display: 'inline-flex', alignItems: 'center', gap: '3px' });
                    pendingWrap.createEl('span', { text: '📋' });
                    const pText = pendingWrap.createEl('span', { text: `待复习 ${detail.pendingTasks} 任务` });
                    if (detail.overdueTasks > 0) setCssProps(pText, { color: ebbVar('--ebb-color-danger') });
                }

                if (detail.overdueTasks > 0) {
                    const odWrap = row2.createEl('span');
                    setCssProps(odWrap, { display: 'inline-flex', alignItems: 'center', gap: '3px', color: ebbVar('--ebb-color-danger') });
                    odWrap.createEl('span', { text: '⚠️' });
                    odWrap.createEl('span', { text: `${detail.overdueTasks} 逾期` });
                }

                if (detail.nextDueDate) {
                    const nextWrap = row2.createEl('span');
                    setCssProps(nextWrap, { display: 'inline-flex', alignItems: 'center', gap: '3px' });
                    nextWrap.createEl('span', { text: '📅' });
                    const nText = nextWrap.createEl('span', { text: detail.nextDueDate.slice(5) });
                    const isOver = detail.nextDueDate < moment().format('YYYY-MM-DD');
                    if (isOver) setCssProps(nText, { color: ebbVar('--ebb-color-danger') });
                }
            }
        }

        if (isExpanded && children.length > 0) {
            const body = card.createDiv({ cls: 'ebb-card-body' });
            for (const chapter of children) {
                if (q && !this.nodeMatchesSearch(chapter, nodes, tasks, q)) continue;
                this.renderChapterRow(body, chapter, nodes, tasks, q);
            }
        }
    }

    renderChapterRow(container: HTMLElement, chapter: StudyOutlineNode, nodes: StudyOutlineNode[], tasks: ReviewTask[], q: string = '') {
        const isExpanded = this.expandedNodes.has(chapter.id);
        const children = getChildren(nodes, chapter.id);
        const detail = getNodeDetailStats(tasks, nodes, chapter.id);
        const info = this.getNodeStatusInfo(chapter.id, nodes, tasks);

        const row = container.createDiv({ cls: `ebb-chapter-row ebb-cr-${info.status}` });

        const leftPart = row.createDiv({ cls: 'ebb-cr-left' });
        const toggleSpan = leftPart.createEl('span', { cls: 'ebb-cr-toggle', text: isExpanded ? '▾' : '▸' });
        toggleSpan.onclick = async () => {
            if (isExpanded) this.expandedNodes.delete(chapter.id);
            else this.expandedNodes.add(chapter.id);
            await this.persistExpandedNodes();
            this.render();
        };
        leftPart.createEl('span', { cls: 'ebb-type-icon ebb-type-chapter', text: '📗' });
        leftPart.createEl('span', { cls: 'ebb-cr-name', text: chapter.name });

        const rightPart = row.createDiv({ cls: 'ebb-cr-right' });
        const chInd = rightPart.createEl('span', { cls: `ebb-status-indicator ebb-si-${info.status}` });
        chInd.createEl('span', { cls: 'ebb-status-dot' });
        chInd.createEl('span', { text: STATUS_LABEL_MAP[info.status] });
        if (detail.totalTasks > 0) {
            rightPart.createEl('span', { cls: 'ebb-status-count', text: `${detail.completedTasks}/${detail.totalTasks}` });
        } else {
            rightPart.createEl('span', { cls: 'ebb-status-count ebb-status-empty', text: '-' });
        }

        if (isExpanded) {
            const statsBar = container.createDiv({ cls: 'ebb-ch-stats-bar' });
            setCssProps(statsBar, { padding: '4px 0 2px 28px', display: 'flex', flexDirection: 'column', gap: '3px' });

            if (detail.totalSections > 0) {
                const chRow1 = statsBar.createDiv();
                setCssProps(chRow1, { display: 'flex', alignItems: 'center', gap: '5px', fontSize: '0.73em', color: 'var(--text-muted)' });
                const chSecTitle = chRow1.createEl('span', { text: `📑 ${detail.totalSections}节` });
                setCssProps(chSecTitle, { fontWeight: '500' });
                const chSep = chRow1.createEl('span', { text: '·' });
                setCssProps(chSep, { color: 'var(--background-modifier-border)' });
                chRow1.createEl('span', { text: `${detail.sectionsCompleted}已完成` });
                chRow1.createEl('span', { text: `${detail.sectionsInProgress}复习中` });
                chRow1.createEl('span', { text: `${detail.sectionsNotStarted}未开始` });
            }

            if (detail.pendingTasks > 0 || detail.nextDueDate) {
                const chRow2 = statsBar.createDiv();
                setCssProps(chRow2, { display: 'flex', alignItems: 'center', gap: '10px', fontSize: '0.71em', color: 'var(--text-faint)' });

                if (detail.pendingTasks > 0) {
                    const pW = chRow2.createEl('span');
                    setCssProps(pW, { display: 'inline-flex', alignItems: 'center', gap: '2px' });
                    pW.createEl('span', { text: '📋' });
                    const pt = pW.createEl('span', { text: `待复习${detail.pendingTasks}` });
                    if (detail.overdueTasks > 0) setCssProps(pt, { color: ebbVar('--ebb-color-danger') });
                }
                if (detail.overdueTasks > 0) {
                    const oW = chRow2.createEl('span');
                    setCssProps(oW, { display: 'inline-flex', alignItems: 'center', gap: '2px', color: ebbVar('--ebb-color-danger') });
                    oW.createEl('span', { text: '⚠️' });
                    oW.createEl('span', { text: `${detail.overdueTasks}逾期` });
                }
                if (detail.nextDueDate) {
                    const nW = chRow2.createEl('span');
                    setCssProps(nW, { display: 'inline-flex', alignItems: 'center', gap: '2px' });
                    nW.createEl('span', { text: '📅' });
                    const nt = nW.createEl('span', { text: detail.nextDueDate.slice(5) });
                    if (detail.nextDueDate < moment().format('YYYY-MM-DD')) setCssProps(nt, { color: ebbVar('--ebb-color-danger') });
                }
            }
        }

        if (isExpanded && children.length > 0) {
            const sectionsBody = container.createDiv({ cls: 'ebb-sections-body' });
            for (const section of children) {
                if (q && !this.nodeMatchesSearch(section, nodes, tasks, q)) continue;
                this.renderSectionRow(sectionsBody, section, nodes, tasks, q);
            }
        }
    }

    renderSectionRow(container: HTMLElement, section: StudyOutlineNode, nodes: StudyOutlineNode[], tasks: ReviewTask[], _q: string = '') {
        const isExpanded = this.expandedNodes.has(section.id);
        const nodeTasks = getTasksForNode(tasks, nodes, section.id);
        const info = this.getNodeStatusInfo(section.id, nodes, tasks);

        const row = container.createDiv({ cls: `ebb-section-row ebb-sr-${info.status}` });

        const leftPart = row.createDiv({ cls: 'ebb-sr-left' });
        const toggleSpan = leftPart.createEl('span', { cls: 'ebb-sr-toggle', text: isExpanded ? '▾' : '▸' });
        toggleSpan.onclick = async () => {
            if (isExpanded) this.expandedNodes.delete(section.id);
            else this.expandedNodes.add(section.id);
            await this.persistExpandedNodes();
            this.render();
        };
        leftPart.createEl('span', { cls: 'ebb-type-icon ebb-type-section', text: '§' });
        leftPart.createEl('span', { cls: 'ebb-sr-name', text: section.name });

        const rightPart = row.createDiv({ cls: 'ebb-sr-right' });
        const srInd = rightPart.createEl('span', { cls: `ebb-status-indicator ebb-si-${info.status}` });
        srInd.createEl('span', { cls: 'ebb-status-dot' });
        srInd.createEl('span', { text: STATUS_LABEL_MAP[info.status] });
        if (nodeTasks.length > 0) {
            rightPart.createEl('span', { cls: 'ebb-status-count', text: `${info.doneCount}/${info.totalCount}` });
        } else {
            rightPart.createEl('span', { cls: 'ebb-status-empty', text: '-' });
        }

        const actionPart = row.createDiv({ cls: 'ebb-sr-action' });
        if (nodeTasks.length === 0) {
            const addBtn = actionPart.createEl('button', { cls: 'ebb-sr-btn ebb-sr-add', text: '添加' });
            addBtn.onclick = () => {
                new OutlineAddTaskModal(this.plugin.app, this.plugin, section.id, section.name, buildPathString(nodes, section.id), () => { this.render(); }).open();
            };
        } else if (info.status === 'completed') {
            const viewBtn = actionPart.createEl('button', { cls: 'ebb-sr-btn ebb-sr-view', text: '查看' });
            viewBtn.onclick = async () => {
                if (!isExpanded) {
                    this.expandedNodes.add(section.id);
                    await this.persistExpandedNodes();
                    this.render();
                }
            };
        } else {
            const editBtn = actionPart.createEl('button', { cls: 'ebb-sr-btn ebb-sr-edit', text: '编辑' });
            editBtn.onclick = () => {
                new OutlineEditTaskModal(this.plugin.app, this.plugin, section.id, section.name, buildPathString(nodes, section.id), () => { this.render(); }).open();
            };
        }

        if (isExpanded && nodeTasks.length > 0) {
            const detailBody = container.createDiv({ cls: 'ebb-sr-detail-body' });
            this.renderSectionTaskTable(detailBody, nodeTasks, section.id);
        }
    }

    renderFreeTaskTable(container: HTMLElement, freeTasks: ReviewTask[]) {
        const isFreeExpanded = this.expandedNodes.has('__free__');
        const freeSection = container.createDiv({ cls: 'ebb-outline-free-section' });

        const headerRow = freeSection.createDiv({ cls: 'ebb-outline-free-header' });
        headerRow.createEl('span', { cls: 'ebb-outline-toggle', text: isFreeExpanded ? '▾' : '▸' });
        headerRow.createEl('span', { cls: 'ebb-outline-free-title', text: '📦 自由任务' });
        headerRow.createEl('span', { cls: 'ebb-outline-free-count', text: String(freeTasks.length) });

        headerRow.onclick = async () => {
            if (isFreeExpanded) this.expandedNodes.delete('__free__');
            else this.expandedNodes.add('__free__');
            await this.persistExpandedNodes();
            this.render();
        };

        if (!isFreeExpanded) return;

        this.renderMatrixTable(freeSection, freeTasks, { topicHeader: '内容', showTag: true, showAction: true, deleteBtnText: '删除', extraCls: 'ebb-free-table-wrap' });
    }

    renderSectionTaskTable(container: HTMLElement, nodeTasks: ReviewTask[], _nodeId: string) {
        const detailContainer = container.createDiv({ cls: 'ebb-outline-task-details' });
        this.renderMatrixTable(detailContainer, nodeTasks, { extraCls: 'ebb-section-table-wrap' });
    }

    private renderGroupedMatrix(container: HTMLElement, tasks: ReviewTask[], sortBy?: SortBy) {
        let groups: { label: string; tasks: ReviewTask[] }[] = [];

        if (this.groupBy === 'tag') {
            const tagMap = new Map<string, ReviewTask[]>();
            for (const t of tasks) {
                const key = t.tag || '(无标签)';
                if (!tagMap.has(key)) tagMap.set(key, []);
                tagMap.get(key)!.push(t);
            }
            groups = Array.from(tagMap.entries()).map(([label, ts]) => ({ label, tasks: ts })).sort((a, b) => a.label.localeCompare(b.label));
        } else if (this.groupBy === 'date') {
            const dateMap = new Map<string, ReviewTask[]>();
            for (const t of tasks) {
                const key = t.dueDate.slice(0, 10);
                if (!dateMap.has(key)) dateMap.set(key, []);
                dateMap.get(key)!.push(t);
            }
            groups = Array.from(dateMap.entries()).map(([label, ts]) => ({
                label: this.formatGroupDate(label),
                tasks: ts
            })).sort((a, b) => {
                const da = a.tasks[0]?.dueDate || '';
                const db = b.tasks[0]?.dueDate || '';
                return da.localeCompare(db);
            });
        }

        if (groups.length === 0) {
            const emptyDiv = container.createDiv({ cls: 'ebb-dash-empty' });
            setCssProps(emptyDiv.createEl('div', { text: '🔍 没有符合条件的内容' }), { fontSize: '1.3em' });
            return;
        }

        const wrap = container.createDiv({ cls: 'ebb-grouped-matrix-wrap' });

        for (const g of groups) {
            const groupSec = wrap.createDiv({ cls: 'ebb-group-section' });
            const header = groupSec.createDiv({ cls: 'ebb-group-header' });
            header.createEl('span', { cls: 'ebb-group-label', text: g.label });
            header.createEl('span', { cls: 'ebb-group-count', text: `${g.tasks.length} 个任务 · ${new Set(g.tasks.map(t => t.topicName)).size} 个主题` });
            this.renderMatrixTable(groupSec, g.tasks, { topicHeader: '学习内容', showTag: this.groupBy !== 'tag', showAction: true, deleteBtnText: '🗑️ 删除', extraCls: 'ebb-group-table', sortBy: sortBy || 'date' });
        }
    }

    private formatGroupDate(dateStr: string): string {
        const today = moment().format('YYYY-MM-DD');
        const yesterday = moment().subtract(1, 'days').format('YYYY-MM-DD');
        const tomorrow = moment().add(1, 'days').format('YYYY-MM-DD');
        if (dateStr === today) return `📅 今天 (${dateStr.slice(5)})`;
        if (dateStr === yesterday) return `📅 昨天 (${dateStr.slice(5)})`;
        if (dateStr === tomorrow) return `📅 明天 (${dateStr.slice(5)})`;
        const m = moment(dateStr);
        if (m.isBefore(today)) return `⏰ 逾期 (${dateStr.slice(5)})`;
        return `📅 ${dateStr.slice(5)}`;
    }

    private renderMatrixTable(container: HTMLElement, tasks: ReviewTask[], opts: { topicHeader?: string; showTag?: boolean; showAction?: boolean; deleteBtnText?: string; extraCls?: string; sortBy?: SortBy } = {}) {
        const { showTag = false, showAction = false, deleteBtnText = '删除', extraCls = '', sortBy = 'date' } = opts;
        const grouped = getGroupedTasks(tasks);
        let topics: string[];
        if (sortBy === 'completion') {
            topics = Object.keys(grouped).sort((a: string, b: string): number => {
                const tasksA = grouped[a]!;
                const tasksB = grouped[b]!;
                const rateA = tasksA.length > 0 ? tasksA.filter(t => t.isCompleted).length / tasksA.length : 0;
                const rateB = tasksB.length > 0 ? tasksB.filter(t => t.isCompleted).length / tasksB.length : 0;
                return rateA - rateB;
            });
        } else {
            topics = Object.keys(grouped).sort((a: string, b: string): number => {
                const dateA = grouped[a]?.[0]?.dueDate ?? '';
                const dateB = grouped[b]?.[0]?.dueDate ?? '';
                return dateA.localeCompare(dateB);
            });
        }
        if (topics.length === 0) return;

        const listWrap = container.createDiv({ cls: `ebb-matrix-wrap ${extraCls}`.trim() });
        setCssProps(listWrap, { display: 'flex', flexDirection: 'column', gap: '6px' });
        const todayStr = moment().format('YYYY-MM-DD');

        for (const topic of topics) {
            const topicTasks: ReviewTask[] = grouped[topic]!;
            renderTopicRow(listWrap, topic, topicTasks, todayStr, {
                showTag,
                showAction,
                deleteBtnText,
                compact: this.dashLayout === 'list',
                tagColors: this.plugin.settings.tagColors,
                expandedTopics: this.expandedListTopics,
                onToggleExpand: (topicName: string, expanded: boolean) => {
                    if (expanded) this.expandedListTopics.add(topicName);
                    else this.expandedListTopics.delete(topicName);
                },
                onReview: async (t: string) => {
                    const topicPending = this.plugin.settings.tasks.some(
                        (task: ReviewTask) => task.topicName === t && !task.isCompleted && task.dueDate <= todayStr
                    );
                    if (topicPending) { new Notice(`「${t}」尚有未完成的待复习任务，请先完成`); return; }
                    const ex = this.plugin.settings.tasks.filter((task: ReviewTask) => task.topicName === t);
                    const nt: ReviewTask = {
                        id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                        topicName: t, dueDate: todayStr, isCompleted: false,
                        tag: ex[0]?.tag, outlineNodeId: ex[0]?.outlineNodeId,
                        complexity: ex[0]?.complexity || 'normal', smStatus: 'scheduled'
                    };
                    this.plugin.settings.tasks.push(nt);
                    await this.plugin.saveSettings();
                    new Notice(`✅ 已插入今日复习`);
                    this.render();
                },
                onDelete: async (t: string, delTasks: ReviewTask[]) => {
                    renderConfirmBar(listWrap, `⚠️ 确定删除「${t}」的全部 ${delTasks.length} 个任务？`, async () => {
                        const snapshot = [...delTasks];
                        this.plugin.settings.tasks = this.plugin.settings.tasks.filter((task: ReviewTask) => task.topicName !== t);
                        await this.plugin.pushUndo({ id: `undo-${Date.now()}`, type: 'delete_topic', description: `删除「${t}」`, deletedTasks: snapshot, timestamp: Date.now() });
                        await this.plugin.saveSettings();
                        this.render();
                    });
                },
                onToggleComplete: async (taskId: string, completed: boolean) => {
                    await this.handleToggleComplete(taskId, completed);
                },
                onOpenManager: (topicName: string) => {
                    new RoundManagerModal(this.plugin.app, this.plugin, topicName, () => this.render()).open();
                }
            });
        }
    }

    private renderOverdueNotice(allTasks: ReviewTask[], todayStr: string) {
        const overdueTasks = allTasks.filter(t => !t.isCompleted && t.dueDate < todayStr);
        if (overdueTasks.length === 0) return;

        const notice = this.containerEl.createDiv({ cls: 'ebb-overdue-notice' });

        const header = notice.createDiv({ cls: 'ebb-overdue-header' });
        header.createEl('span', { cls: 'ebb-overdue-notice-icon', text: '⚠️' });
        header.createEl('span', { cls: 'ebb-overdue-notice-text', text: `${overdueTasks.length} 个任务已逾期` });

        const maxOverdue = overdueTasks.reduce((max, t) => {
            const days = moment(todayStr).diff(moment(t.dueDate), 'days');
            return days > max ? days : max;
        }, 0);
        header.createEl('span', { cls: 'ebb-overdue-detail', text: `（最久逾期 ${maxOverdue} 天）` });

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

    private renderTagStats(tagStatsList: TagStats[]) {
        const container = this.containerEl.createDiv({ cls: 'ebb-tag-stats-container' });
        container.createEl('div', { text: '🏷️ 标签统计', cls: 'ebb-tag-stats-title' });

        const grid = container.createDiv({ cls: 'ebb-tag-stats-grid' });

        for (const stat of tagStatsList) {
            const color = getTagColor(stat.tag, this.plugin.settings.tagColors);
            const card = grid.createDiv({ cls: 'ebb-tag-stat-card' });

            const header = card.createDiv({ cls: 'ebb-tag-stat-header' });
            const dot = header.createEl('span', { cls: 'ebb-tag-stat-dot' });
            setCssProps(dot, { backgroundColor: color });
            header.createEl('span', { text: stat.tag, cls: 'ebb-tag-stat-name' });

            const body = card.createDiv({ cls: 'ebb-tag-stat-body' });
            body.createEl('span', { text: `${stat.completed}/${stat.total}`, cls: 'ebb-tag-stat-ratio' });

            const bar = body.createDiv({ cls: 'ebb-tag-stat-bar' });
            const fill = bar.createDiv({ cls: 'ebb-tag-stat-bar-fill' });
            setCssProps(fill, { width: `${stat.completionRate}%`, backgroundColor: color });

            const meta = card.createDiv({ cls: 'ebb-tag-stat-meta' });
            if (stat.overdue > 0) {
                meta.createEl('span', { text: `⚠️${stat.overdue}逾期`, cls: 'ebb-tag-stat-overdue' });
            }
            meta.createEl('span', { text: `${stat.pending}待复习`, cls: 'ebb-tag-stat-pending' });
            meta.createEl('span', { text: `${stat.completionRate}%`, cls: 'ebb-tag-stat-pct' });
        }
    }

    renderFilterBar(allTasks: ReviewTask[]) {
        const filterBar = this.containerEl.createDiv({ cls: 'ebb-dash-filter-bar' });

        const tags = allTasks.map(t => t.tag).filter((t): t is string => typeof t === 'string' && t.length > 0);
        const uniqueTags = Array.from(new Set(tags));
        const updatedTagColors = ensureTagColors(uniqueTags, this.plugin.settings.tagColors);
        if (Object.keys(updatedTagColors).length !== Object.keys(this.plugin.settings.tagColors).length) {
            this.plugin.settings.tagColors = updatedTagColors;
            void this.plugin.saveSettings();
        }

        const tagGroup = filterBar.createDiv({ cls: 'ebb-filter-group' });
        tagGroup.createEl('label', { text: '标签:', cls: 'ebb-filter-label' });
        const tagSelect = tagGroup.createEl('select', { cls: 'ebb-filter-select' });
        tagSelect.createEl('option', { value: 'all', text: '全部标签' });
        uniqueTags.forEach(tag => {
            const opt = tagSelect.createEl('option', { value: tag, text: tag });
            const color = getTagColor(tag, this.plugin.settings.tagColors);
            setCssProps(opt, { color: `${color}`, fontWeight: '600' });
        });
        const savedFilterTag = this.plugin.settings.lastFilterTag || 'all';
        this.filterTag = uniqueTags.includes(savedFilterTag) ? savedFilterTag : 'all';
        tagSelect.value = this.filterTag;
        tagSelect.onchange = async () => {
            this.filterTag = tagSelect.value;
            this.plugin.settings.lastFilterTag = this.filterTag;
            await this.plugin.saveSettings();
            this.render();
        };

        const statusGroup = filterBar.createDiv({ cls: 'ebb-filter-group' });
        statusGroup.createEl('label', { text: '状态:', cls: 'ebb-filter-label' });
        const statusSelect = statusGroup.createEl('select', { cls: 'ebb-filter-select' });
        statusSelect.createEl('option', { value: 'all', text: '全部状态' });
        statusSelect.createEl('option', { value: 'pending', text: '进行中' });
        statusSelect.createEl('option', { value: 'done', text: '已完成' });
        statusSelect.value = this.filterStatus;
        statusSelect.onchange = () => { this.filterStatus = statusSelect.value as FilterStatus; this.persistUIState(); this.render(); };

        const sortGroup = filterBar.createDiv({ cls: 'ebb-filter-group' });
        sortGroup.createEl('label', { text: '排序:', cls: 'ebb-filter-label' });
        const sortSelect = sortGroup.createEl('select', { cls: 'ebb-filter-select' });
        sortSelect.createEl('option', { value: 'date', text: '按日期' });
        sortSelect.createEl('option', { value: 'completion', text: '按完成率' });
        sortSelect.value = this.sortBy;
        sortSelect.onchange = () => { this.sortBy = sortSelect.value as SortBy; this.persistUIState(); this.render(); };

        const groupGroup = filterBar.createDiv({ cls: 'ebb-filter-group' });
        groupGroup.createEl('label', { text: '分组:', cls: 'ebb-filter-label' });
        const groupSelect = groupGroup.createEl('select', { cls: 'ebb-filter-select' });
        groupSelect.createEl('option', { value: 'none', text: '不分组' });
        groupSelect.createEl('option', { value: 'date', text: '按日期' });
        groupSelect.createEl('option', { value: 'tag', text: '按标签' });
        groupSelect.value = this.groupBy;
        groupSelect.onchange = () => { this.groupBy = groupSelect.value as GroupBy; this.persistUIState(); this.render(); };

        const layoutGroup = filterBar.createDiv({ cls: 'ebb-filter-group' });
        layoutGroup.createEl('label', { text: '布局:', cls: 'ebb-filter-label' });
        const layoutToggle = layoutGroup.createDiv({ cls: 'ebb-layout-toggle' });
        const cardBtn = layoutToggle.createEl('button', { cls: `ebb-layout-btn ${this.dashLayout === 'card' ? 'active' : ''}`, text: '⊞' });
        cardBtn.title = '卡片视图';
        const listBtn = layoutToggle.createEl('button', { cls: `ebb-layout-btn ${this.dashLayout === 'list' ? 'active' : ''}`, text: '☰' });
        listBtn.title = '列表视图';
        cardBtn.onclick = () => { this.dashLayout = 'card'; this.persistUIState(); this.render(); };
        listBtn.onclick = () => { this.dashLayout = 'list'; this.persistUIState(); this.render(); };

        const searchGroup = filterBar.createDiv({ cls: 'ebb-filter-group ebb-search-group' });
        searchGroup.createEl('label', { text: '搜索:', cls: 'ebb-filter-label' });
        const searchInput = searchGroup.createEl('input', { type: 'text', cls: 'ebb-dash-search-input', placeholder: '🔍 搜索主题...' });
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
}
