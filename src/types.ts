export type NodeType = 'book' | 'chapter' | 'section';
export type ComplexityLevel = 'easy' | 'normal' | 'hard';
export type SmStatus = 'scheduled' | 'confirmed';

export interface StudyOutlineNode {
    id: string;
    type: NodeType;
    name: string;
    parentId: string | null;
    childrenIds: string[];
    orderIndex: number;
    defaultTag?: string;
}

export interface ReviewTask {
    id: string;
    topicName: string;
    dueDate: string;
    isCompleted: boolean;
    completedDate?: string;
    tag?: string;
    outlineNodeId?: string;
    complexity?: ComplexityLevel;
    smStatus?: SmStatus;
}

export interface UndoEntry {
    id: string;
    type: 'delete_topic' | 'delete_all';
    description: string;
    deletedTasks: ReviewTask[];
    timestamp: number;
}

export type RoundWeightConfig = Record<number, number>;

export interface LevelConfig {
    intervals: number[];
    points: RoundWeightConfig;
}

export interface ComplexityConfigs {
    easy: LevelConfig;
    normal: LevelConfig;
    hard: LevelConfig;
}

export const DEFAULT_COMPLEXITY_CONFIGS: ComplexityConfigs = {
    easy: {
        intervals: [1, 3, 7, 15, 30],
        points: { 1: 2, 2: 1.5, 3: 1, 4: 0.5, 5: 0.5 }
    },
    normal: {
        intervals: [1, 2, 4, 7, 15, 30, 60],
        points: { 1: 5, 2: 4, 3: 3, 4: 2, 5: 1, 6: 1, 7: 0.5 }
    },
    hard: {
        intervals: [1, 1, 2, 4, 7, 11, 15, 30, 60],
        points: { 1: 9, 2: 7, 3: 5, 4: 3, 5: 2, 6: 2, 7: 1, 8: 1, 9: 0.5 }
    }
};

export const COMPLEXITY_LABELS: Record<ComplexityLevel, { name: string; emoji: string; desc: string }> = {
    easy: { name: '简单', emoji: '🟢', desc: '简单概念、已熟悉知识，遗忘慢，5 轮巩固' },
    normal: { name: '普通', emoji: '🟡', desc: '一般理解性知识，标准遗忘曲线，7 轮覆盖 2 个月' },
    hard: { name: '困难', emoji: '🔴', desc: '复杂推理、大段背诵，遗忘极快，9 轮密集巩固' }
};

export type InboxItemStatus = 'draft' | 'staged';

export interface InboxItem {
    id: string;
    topicName: string;
    tag: string;
    status: InboxItemStatus;
    intervals?: number[];
    startDate?: string;
    generatedTasks?: ReviewTask[];
    complexity?: ComplexityLevel;
    createdAt: string;
}

export interface EbbinghausPluginData {
    tasks: ReviewTask[];
    customIntervals: string;
    dailyNoteFormat: string;
    dailyNoteHeading: string;
    dailyTaskLimit: number;
    complexityConfigs: ComplexityConfigs;
    dailyPointLimit: number;
    inboxItems: InboxItem[];
    outlineNodes: StudyOutlineNode[];
    expandedNodeIds: string[];
    savedUndoStack: UndoEntry[];
    autoProcessOverdue: boolean;
    overdueThreshold: number;
    tagColors: Record<string, string>;
    lastFilterTag: string;
    maxSpreadDays: number;
    minTopicGapDays: number;
    maxUndoStack: number;
    dashFilterStatus: string;
    dashSortBy: string;
    dashGroupBy: string;
    dashLayout: string;
    dashViewMode: string;
    outlineStatusFilter: string;
    selectedBookId: string;
    calViewMode: string;
    collapsedGroups: string[];
    kanbanSwimlaneEnabled: boolean;
}

import { App } from 'obsidian';
import type { EbbinghausDashboardWidget } from './widgets/dashboard-widget';

export interface IEbbinghausPlugin {
    app: App;
    settings: EbbinghausPluginData;
    saveSettings(): Promise<void>;
    refreshView(): void;
    exportToDailyNote(): Promise<void>;
    registerDashboardWidget(widget: EbbinghausDashboardWidget): void;
    unregisterDashboardWidget(widget: EbbinghausDashboardWidget): void;
    refreshAllDashboards(): void;
    pushUndo(entry: UndoEntry): Promise<void>;
    popUndo(): Promise<boolean>;
    canUndo(): boolean;
    undoStack: UndoEntry[];
    exportPluginData(): Promise<void>;
    importPluginData(): Promise<void>;
    handleOverdueTasks(): Promise<void>;
}

export const VIEW_TYPE_EBBINGHAUS = "ebbinghaus-task-view";

export const DEFAULT_DATA: EbbinghausPluginData = {
    tasks: [],
    customIntervals: "1, 2, 4, 7, 15",
    dailyNoteFormat: "YYYY-MM-DD",
    dailyNoteHeading: "### 今日复习",
    dailyTaskLimit: 3,
    complexityConfigs: { ...DEFAULT_COMPLEXITY_CONFIGS },
    dailyPointLimit: 14,
    inboxItems: [],
    outlineNodes: [],
    expandedNodeIds: [],
    savedUndoStack: [],
    autoProcessOverdue: true,
    overdueThreshold: 3,
    tagColors: {},
    lastFilterTag: 'all',
    maxSpreadDays: 14,
    minTopicGapDays: 1,
    maxUndoStack: 10,
    dashFilterStatus: 'all',
    dashSortBy: 'date',
    dashGroupBy: 'none',
    dashLayout: 'card',
    dashViewMode: 'matrix',
    outlineStatusFilter: 'all',
    selectedBookId: 'all',
    calViewMode: 'month',
    collapsedGroups: [],
    kanbanSwimlaneEnabled: false
};
