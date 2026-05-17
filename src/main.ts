import {
    App,
    Notice,
    Plugin,
    TFile,
    WorkspaceLeaf,
    moment
} from 'obsidian';

import { EbbinghausPluginData, VIEW_TYPE_EBBINGHAUS, UndoEntry, DEFAULT_COMPLEXITY_CONFIGS, DEFAULT_DATA } from './types';
import { getTaskRounds, invalidateTaskRoundsCache } from './utils';
import { processOverdueTasks } from './utils/scheduler';
import { EbbinghausSettingTab } from './settings';
import { AddContentModal } from './modals/add-content-modal';
import { EbbinghausView } from './views/ebb-view';
import { EbbinghausDashboardWidget } from './widgets/dashboard-widget';

const DATA_FILENAME = 'ebbinghaus-data.json';

export default class EbbinghausPlugin extends Plugin {
    settings: EbbinghausPluginData;
    dashboardWidgets: Set<EbbinghausDashboardWidget> = new Set();

    get dataFilePath(): string {
        return DATA_FILENAME;
    }

    get undoStack(): UndoEntry[] {
        return this.settings.savedUndoStack;
    }

    async onload() {
        console.log('[Ebbinghaus] Plugin loading... BUILD_TAG_20260504_V2');
        await this.loadSettings();

        this.registerView(VIEW_TYPE_EBBINGHAUS, (leaf) => new EbbinghausView(leaf, this));

        this.addRibbonIcon('calendar-clock', '添加学习内容', () => {
            new AddContentModal(this.app, this).open();
        });

        this.addCommand({
            id: 'export-to-daily-note',
            name: '将今日复习任务插入到今日日记 (Export to Daily Note)',
            callback: () => { void this.exportToDailyNote(); }
        });

        this.registerMarkdownCodeBlockProcessor('ebbinghaus-dashboard', (source, el, ctx) => {
            const widget = new EbbinghausDashboardWidget(el, this);
            ctx.addChild(widget);
        });

        this.addCommand({
            id: 'insert-dashboard',
            name: '插入复习仪表盘 (Insert Dashboard)',
            callback: () => { void this.insertDashboardCodeBlock(); }
        });

        this.addCommand({
            id: 'export-data',
            name: '导出插件数据 (Export Data)',
            callback: () => { void this.exportPluginData(); }
        });

        this.addCommand({
            id: 'import-data',
            name: '导入插件数据 (Import Data)',
            callback: () => { void this.importPluginData(); }
        });

        this.addCommand({
            id: 'process-overdue',
            name: '处理逾期任务 (Process Overdue Tasks)',
            callback: () => { void this.handleOverdueTasks(); }
        });

        this.addSettingTab(new EbbinghausSettingTab(this.app, this));

        this.app.workspace.onLayoutReady(() => {
            void this.ensureViewExists();
            if (this.settings.autoProcessOverdue) {
                void this.handleOverdueTasks();
            }
        });
    }

    onunload() {
        this.dashboardWidgets.clear();
    }

    async exportToDailyNote() {
        const todayStr = moment().format('YYYY-MM-DD');
        const todayTasks = this.settings.tasks.filter(task =>
            !task.isCompleted && task.dueDate <= todayStr
        );

        if (todayTasks.length === 0) {
            new Notice('☕ 今天没有需要复习的任务哦！');
            return;
        }

        const dailyFileName = moment().format(this.settings.dailyNoteFormat);
        const files = this.app.vault.getMarkdownFiles();
        const dailyFile = files.find(f => f.basename === dailyFileName);

        if (!dailyFile) {
            new Notice(`❌ 找不到今日日记！\n请确认你已创建名为 "${dailyFileName}" 的笔记。`);
            return;
        }

        let content = await this.app.vault.read(dailyFile);
        const heading = this.settings.dailyNoteHeading;

        const existingTaskIds = new Set<string>();
        const idMarkerPattern = /<!--ebb:id:([^-]+(?:-[^-]+)*)-->/g;
        let match: RegExpExecArray | null;
        while ((match = idMarkerPattern.exec(content)) !== null) {
            existingTaskIds.add(match[1]!);
        }

        const taskRounds = getTaskRounds(this.settings.tasks);
        const tasksToInsert = todayTasks.filter(t => !existingTaskIds.has(t.id));

        if (tasksToInsert.length === 0) {
            new Notice('✅ 今天的任务已经全部存在于日记中，无需重复插入！');
            return;
        }

        const tasksText = tasksToInsert.map(t => {
            const tagText = t.tag ? `**[${t.tag}]** ` : '';
            const roundText = `(第${taskRounds[t.id] || 1}轮复习) `;
            return `- [ ] ${tagText}${t.topicName} ${roundText}⏳${t.dueDate.slice(5)} <!--ebb:id:${t.id}-->`;
        }).join('\n');

        if (content.includes(heading)) {
            content = content.replace(heading, `${heading}\n${tasksText}`);
        } else {
            content += `\n\n${heading}\n${tasksText}\n`;
        }

        await this.app.vault.modify(dailyFile, content);
        new Notice(`🚀 成功将 ${tasksToInsert.length} 个复习任务插入到今日日记！`);
    }

    async activateView() {
        const { workspace } = this.app;
        let leaf: WorkspaceLeaf | null = null;
        const leaves = workspace.getLeavesOfType(VIEW_TYPE_EBBINGHAUS);
        if (leaves && leaves.length > 0) leaf = leaves[0]!;
        else {
            leaf = workspace.getRightLeaf(false) as WorkspaceLeaf;
            if (leaf) await leaf.setViewState({ type: VIEW_TYPE_EBBINGHAUS, active: true });
        }
        if (leaf) void workspace.revealLeaf(leaf);
    }

    async ensureViewExists() {
        const { workspace } = this.app;
        const leaves = workspace.getLeavesOfType(VIEW_TYPE_EBBINGHAUS);
        if (leaves && leaves.length > 0) return;
        const leaf = workspace.getRightLeaf(false) as WorkspaceLeaf;
        if (leaf) await leaf.setViewState({ type: VIEW_TYPE_EBBINGHAUS, active: false });
    }

    refreshView() {
        const taskLeaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_EBBINGHAUS);
        if (taskLeaves && taskLeaves.length > 0) {
            const view = taskLeaves[0]!.view as EbbinghausView;
            if (view && view.render) view.render();
        }
    }

    async loadSettings() {
        let data: EbbinghausPluginData | null = null;
        let didMigrate = false;

        const dataFile = this.app.vault.getAbstractFileByPath(this.dataFilePath) as TFile;
        if (dataFile) {
            try {
                const content = await this.app.vault.read(dataFile);
                data = JSON.parse(content) as EbbinghausPluginData;
            } catch (err) {
                console.error('[Ebbinghaus] 读取外部数据文件失败，尝试从默认位置加载:', err);
            }
        }

        if (!data) {
            try {
                const legacyData = await this.loadData();
                if (legacyData && Object.keys(legacyData).length > 0) {
                    data = legacyData as EbbinghausPluginData;
                    didMigrate = true;
                }
            } catch (err) {
                console.error('[Ebbinghaus] 从默认位置加载也失败:', err);
            }
        }

        this.settings = Object.assign({}, DEFAULT_DATA, data || {});
        if (!this.settings.complexityConfigs || typeof this.settings.complexityConfigs !== 'object') {
            this.settings.complexityConfigs = { ...DEFAULT_COMPLEXITY_CONFIGS };
        } else {
            for (const level of ['easy', 'normal', 'hard'] as const) {
                if (!this.settings.complexityConfigs[level] || !Array.isArray(this.settings.complexityConfigs[level].intervals)) {
                    this.settings.complexityConfigs[level] = { ...DEFAULT_COMPLEXITY_CONFIGS[level] };
                } else {
                    this.settings.complexityConfigs[level] = {
                        intervals: [...this.settings.complexityConfigs[level].intervals],
                        points: { ...this.settings.complexityConfigs[level].points }
                    };
                }
            }
        }
        if (!Array.isArray(this.settings.tasks)) this.settings.tasks = [];
        if (!Array.isArray(this.settings.inboxItems)) this.settings.inboxItems = [];
        if (!Array.isArray(this.settings.outlineNodes)) this.settings.outlineNodes = [];
        if (!Array.isArray(this.settings.expandedNodeIds)) this.settings.expandedNodeIds = [];
        if (!this.settings.savedUndoStack) {
            this.settings.savedUndoStack = [];
        }
        if (!this.settings.tagColors) this.settings.tagColors = {};
        this.migrateLegacyData();

        if (didMigrate) {
            try {
                await this.writeDataToFile(this.settings);
            } catch (err) {
                console.error('[Ebbinghaus] 数据迁移到新位置失败:', err);
            }
        }
    }

    private migrateLegacyData() {
        let migrated = false;
        const legacyData = this.settings as any;

        if (!this.settings.complexityConfigs) {
            this.settings.complexityConfigs = { ...DEFAULT_COMPLEXITY_CONFIGS };
            migrated = true;
        }

        const needsComplexity = this.settings.tasks.some(t => !t.complexity && ((t as any).volumeLevel || (t as any).difficulty));
        if (needsComplexity) {
            this.settings.tasks.forEach(t => {
                if (!t.complexity && ((t as any).volumeLevel || (t as any).difficulty)) {
                    const diff = ((t as any).difficulty || 'normal') as string;
                    const vol = ((t as any).volumeLevel || 'medium') as string;

                    if (diff === 'hard') {
                        t.complexity = 'hard';
                    } else if (diff === 'easy' && (vol === 'small' || vol === 'medium')) {
                        t.complexity = 'easy';
                    } else {
                        t.complexity = 'normal';
                    }
                    delete (t as any).volumeLevel;
                    delete (t as any).difficulty;
                    migrated = true;
                } else if (!t.complexity) {
                    t.complexity = 'normal';
                    migrated = true;
                }
            });
        }

        const needsSmFields = this.settings.tasks.some(
            t => !t.smStatus || (t as any).smInterval !== undefined || (t as any).consecutiveReps !== undefined
        );
        if (needsSmFields) {
            this.settings.tasks.forEach(t => {
                if (t.smStatus === undefined) {
                    t.smStatus = 'scheduled';
                }
                if ((t as any).smStatus === 'confirmed' && !t.isCompleted) {
                    t.smStatus = 'scheduled';
                }
                delete (t as any).smInterval;
                delete (t as any).consecutiveReps;
            });
            migrated = true;
        }

        if (this.settings.inboxItems) {
            for (const item of this.settings.inboxItems) {
                if (!item.complexity && ((item as any).difficulty || (item as any).volumeLevel)) {
                    const diff = (item as any).difficulty || 'normal';
                    const vol = (item as any).volumeLevel || 'medium';

                    if (diff === 'hard') item.complexity = 'hard';
                    else if (diff === 'easy' && (vol === 'small' || vol === 'medium')) item.complexity = 'easy';
                    else item.complexity = 'normal';

                    delete (item as any).difficulty;
                    delete (item as any).volumeLevel;
                    migrated = true;
                } else if (!item.complexity) {
                    item.complexity = 'normal';
                    migrated = true;
                }
            }
        }

        if (legacyData.volumeTemplates) {
            delete legacyData.volumeTemplates;
            migrated = true;
        }
        if (legacyData.difficultyPresets) {
            delete legacyData.difficultyPresets;
            migrated = true;
        }

        if (this.settings.autoProcessOverdue === undefined) {
            this.settings.autoProcessOverdue = DEFAULT_DATA.autoProcessOverdue;
            migrated = true;
        }
        if (this.settings.overdueThreshold === undefined) {
            this.settings.overdueThreshold = DEFAULT_DATA.overdueThreshold;
            migrated = true;
        }
        if (this.settings.tagColors === undefined) {
            this.settings.tagColors = {};
            migrated = true;
        }
        if (this.settings.lastFilterTag === undefined) {
            this.settings.lastFilterTag = 'all';
            migrated = true;
        }
        if (this.settings.maxSpreadDays === undefined) {
            this.settings.maxSpreadDays = DEFAULT_DATA.maxSpreadDays;
            migrated = true;
        }
        if (this.settings.minTopicGapDays === undefined) {
            this.settings.minTopicGapDays = DEFAULT_DATA.minTopicGapDays;
            migrated = true;
        }
        if (this.settings.maxUndoStack === undefined) {
            this.settings.maxUndoStack = DEFAULT_DATA.maxUndoStack;
            migrated = true;
        }
        if (this.settings.dashFilterStatus === undefined) {
            this.settings.dashFilterStatus = DEFAULT_DATA.dashFilterStatus;
            migrated = true;
        }
        if (this.settings.dashSortBy === undefined) {
            this.settings.dashSortBy = DEFAULT_DATA.dashSortBy;
            migrated = true;
        }
        if (this.settings.dashGroupBy === undefined) {
            this.settings.dashGroupBy = DEFAULT_DATA.dashGroupBy;
            migrated = true;
        }
        if (this.settings.dashLayout === undefined) {
            this.settings.dashLayout = DEFAULT_DATA.dashLayout;
            migrated = true;
        }
        if (this.settings.dashViewMode === undefined) {
            this.settings.dashViewMode = DEFAULT_DATA.dashViewMode;
            migrated = true;
        }
        if (this.settings.outlineStatusFilter === undefined) {
            this.settings.outlineStatusFilter = DEFAULT_DATA.outlineStatusFilter;
            migrated = true;
        }
        if (this.settings.selectedBookId === undefined) {
            this.settings.selectedBookId = DEFAULT_DATA.selectedBookId;
            migrated = true;
        }
        if (this.settings.calViewMode === undefined) {
            this.settings.calViewMode = DEFAULT_DATA.calViewMode;
            migrated = true;
        }
        if (this.settings.collapsedGroups === undefined) {
            this.settings.collapsedGroups = DEFAULT_DATA.collapsedGroups;
            migrated = true;
        }
        if (this.settings.kanbanSwimlaneEnabled === undefined) {
            this.settings.kanbanSwimlaneEnabled = DEFAULT_DATA.kanbanSwimlaneEnabled;
            migrated = true;
        }

        if (migrated) {
            this.saveData(this.settings).catch(err => console.error('Ebbinghaus: 数据迁移保存失败', err));
            this.writeDataToFile(this.settings).catch(err => console.error('Ebbinghaus: 迁移数据写入新位置失败', err));
        }
    }

    async saveSettings() {
        try {
            await this.writeDataToFile(this.settings);
        } catch (err) {
            console.error('Ebbinghaus: 保存设置失败', err);
            return;
        }
        invalidateTaskRoundsCache();
        this.refreshAllDashboards();
        this.refreshView();
    }

    private async writeDataToFile(data: EbbinghausPluginData): Promise<void> {
        const json = JSON.stringify(data, null, 2);
        const filePath = this.dataFilePath;
        const existingFile = this.app.vault.getAbstractFileByPath(filePath) as TFile;
        if (existingFile) {
            await this.app.vault.modify(existingFile, json);
        } else {
            await this.app.vault.create(filePath, json);
        }
    }

    registerDashboardWidget(widget: EbbinghausDashboardWidget) {
        this.dashboardWidgets.add(widget);
    }

    unregisterDashboardWidget(widget: EbbinghausDashboardWidget) {
        this.dashboardWidgets.delete(widget);
    }

    refreshAllDashboards() {
        this.dashboardWidgets.forEach(widget => widget.render());
    }

    async insertDashboardCodeBlock() {
        const activeFile = this.app.workspace.getActiveFile();
        if (!activeFile) {
            new Notice('请先打开一个文件！');
            return;
        }
        const codeBlock = '\n\n```ebbinghaus-dashboard\n```\n';
        try {
            const content = await this.app.vault.read(activeFile);
            await this.app.vault.modify(activeFile, content + codeBlock);
            new Notice('已插入复习仪表盘代码块！');
        } catch (error) {
            console.error('插入失败:', error);
            new Notice('插入失败，请重试！');
        }
    }

    async pushUndo(entry: UndoEntry) {
        this.settings.savedUndoStack.unshift(entry);
        if (this.settings.savedUndoStack.length > (this.settings.maxUndoStack || 10)) {
            this.settings.savedUndoStack.pop();
        }
        invalidateTaskRoundsCache();
        await this.writeDataToFile(this.settings);
        this.refreshAllDashboards();
        this.refreshView();
    }

    async popUndo(): Promise<boolean> {
        if (this.settings.savedUndoStack.length === 0) return false;
        const entry = this.settings.savedUndoStack.shift()!;
        this.settings.tasks.push(...entry.deletedTasks);
        await this.saveSettings();
        new Notice(`↩️ 已撤销：${entry.description}（恢复 ${entry.deletedTasks.length} 个任务）`);
        return true;
    }

    canUndo(): boolean { return this.settings.savedUndoStack.length > 0; }

    async exportPluginData() {
        const exportData = {
            version: '2.0',
            exportDate: moment().format('YYYY-MM-DD HH:mm:ss'),
            data: { ...this.settings }
        };
        const json = JSON.stringify(exportData, null, 2);
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `ebbinghaus-backup-${moment().format('YYYY-MM-DD')}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        new Notice('✅ 数据已导出！');
    }

    async importPluginData() {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json';
        input.onchange = async () => {
            const file = input.files?.[0];
            if (!file) return;
            try {
                const text = await file.text();
                const imported = JSON.parse(text);

                if (typeof imported !== 'object' || imported === null) {
                    new Notice('❌ 无效的备份文件：不是有效的 JSON 对象');
                    return;
                }

                const data = imported.data || imported;
                if (!data || !Array.isArray(data.tasks)) {
                    new Notice('❌ 无效的备份文件格式：缺少 tasks 数组');
                    return;
                }

                const importVersion = imported.version || imported.data?.version || 'unknown';

                const merged = Object.assign({}, DEFAULT_DATA, data);
                if (!merged.savedUndoStack) merged.savedUndoStack = [];
                if (merged.autoProcessOverdue === undefined) merged.autoProcessOverdue = DEFAULT_DATA.autoProcessOverdue;
                if (merged.overdueThreshold === undefined) merged.overdueThreshold = DEFAULT_DATA.overdueThreshold;
                if (!merged.tagColors) merged.tagColors = {};
                if (merged.lastFilterTag === undefined) merged.lastFilterTag = 'all';
                if (merged.maxSpreadDays === undefined) merged.maxSpreadDays = DEFAULT_DATA.maxSpreadDays;
                if (merged.minTopicGapDays === undefined) merged.minTopicGapDays = DEFAULT_DATA.minTopicGapDays;
                if (merged.maxUndoStack === undefined) merged.maxUndoStack = DEFAULT_DATA.maxUndoStack;
                if (merged.dashFilterStatus === undefined) merged.dashFilterStatus = DEFAULT_DATA.dashFilterStatus;
                if (merged.dashSortBy === undefined) merged.dashSortBy = DEFAULT_DATA.dashSortBy;
                if (merged.dashGroupBy === undefined) merged.dashGroupBy = DEFAULT_DATA.dashGroupBy;
                if (merged.dashLayout === undefined) merged.dashLayout = DEFAULT_DATA.dashLayout;
                if (merged.dashViewMode === undefined) merged.dashViewMode = DEFAULT_DATA.dashViewMode;
                if (merged.outlineStatusFilter === undefined) merged.outlineStatusFilter = DEFAULT_DATA.outlineStatusFilter;
                if (merged.selectedBookId === undefined) merged.selectedBookId = DEFAULT_DATA.selectedBookId;
                if (merged.calViewMode === undefined) merged.calViewMode = DEFAULT_DATA.calViewMode;
                if (merged.collapsedGroups === undefined) merged.collapsedGroups = DEFAULT_DATA.collapsedGroups;
                if (merged.kanbanSwimlaneEnabled === undefined) merged.kanbanSwimlaneEnabled = DEFAULT_DATA.kanbanSwimlaneEnabled;

                if (!merged.complexityConfigs || typeof merged.complexityConfigs !== 'object') {
                    merged.complexityConfigs = { ...DEFAULT_COMPLEXITY_CONFIGS };
                } else {
                    for (const level of ['easy', 'normal', 'hard'] as const) {
                        if (!merged.complexityConfigs[level] || !Array.isArray(merged.complexityConfigs[level].intervals)) {
                            merged.complexityConfigs[level] = DEFAULT_COMPLEXITY_CONFIGS[level];
                        }
                    }
                }

                if (!Array.isArray(merged.inboxItems)) merged.inboxItems = [];
                if (!Array.isArray(merged.outlineNodes)) merged.outlineNodes = [];
                if (!Array.isArray(merged.expandedNodeIds)) merged.expandedNodeIds = [];

                merged.tasks = merged.tasks.filter((t: any) =>
                    t && typeof t.id === 'string' && typeof t.topicName === 'string' && typeof t.dueDate === 'string'
                );
                merged.tasks.forEach((t: any) => {
                    if (typeof t.isCompleted !== 'boolean') t.isCompleted = false;
                    if (t.smStatus === undefined) t.smStatus = 'scheduled';
                    if (t.complexity === undefined) t.complexity = 'normal';
                    if (!/^\d{4}-\d{2}-\d{2}$/.test(t.dueDate)) {
                        t.dueDate = moment().format('YYYY-MM-DD');
                    }
                    delete t.smInterval;
                    delete t.consecutiveReps;
                });

                this.settings = merged;
                if (this.settings.expandedNodeIds && this.settings.outlineNodes) {
                    const validIds = new Set(this.settings.outlineNodes.map(n => n.id));
                    this.settings.expandedNodeIds = this.settings.expandedNodeIds.filter(id => validIds.has(id));
                }
                await this.saveSettings();
                const versionNote = importVersion !== 'unknown' ? `（版本: ${importVersion}）` : '';
                new Notice(`✅ 已导入 ${merged.tasks.length} 个任务${versionNote}！`);
            } catch (err) {
                console.error('Ebbinghaus: 导入失败', err);
                new Notice('❌ 导入失败，请检查文件格式');
            }
        };
        input.click();
    }

    async handleOverdueTasks() {
        const todayStr = moment().format('YYYY-MM-DD');
        const result = processOverdueTasks(
            this.settings.tasks,
            todayStr,
            this.settings.overdueThreshold,
            this.settings.dailyTaskLimit,
            this.settings.complexityConfigs,
            this.settings.dailyPointLimit,
            this.settings.maxSpreadDays || 14,
            this.settings.minTopicGapDays || 1
        );
        if (result.autoRescheduled > 0 || result.needsManualReview > 0) {
            this.settings.tasks = result.updatedTasks;
            await this.saveSettings();
            let msg = '';
            if (result.autoRescheduled > 0) msg += `🔄 已自动重排 ${result.autoRescheduled} 个逾期任务`;
            if (result.needsManualReview > 0) msg += `${msg ? '；' : ''}⚠️ ${result.needsManualReview} 个任务需手动处理`;
            new Notice(msg);
        }
    }
}
