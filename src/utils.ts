import { ReviewTask, RoundWeightConfig, ComplexityConfigs, DEFAULT_COMPLEXITY_CONFIGS } from './types';
import { moment, Modal, App } from 'obsidian';

export function setCssProps(el: HTMLElement, props: Partial<CSSStyleDeclaration>): void {
    for (const [key, value] of Object.entries(props)) {
        if (value !== undefined && value !== null) {
            (el.style as unknown as Record<string, unknown>)[key] = String(value);
        }
    }
}

const MAX_TOPIC_LENGTH = 100;
const MIN_INTERVAL = 1;
const MAX_INTERVAL = 365 * 5;

let _cachedTasksKey: string | null = null;
let _cachedTaskRounds: Record<string, number> = {};

function tasksCacheKey(tasks: ReviewTask[]): string {
    const parts = tasks
        .map(t => `${t.id}:${t.dueDate}:${t.isCompleted ? 1 : 0}`)
        .sort();
    return parts.join('|');
}

export function getGroupedTasks(tasks: ReviewTask[]): Record<string, ReviewTask[]> {
    const grouped: Record<string, ReviewTask[]> = {};
    tasks.forEach(t => {
        const list = grouped[t.topicName];
        if (list) list.push(t);
        else grouped[t.topicName] = [t];
    });
    for (const topic in grouped) {
        grouped[topic]!.sort((a, b) => {
            if (a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate);
            return a.id.localeCompare(b.id);
        });
    }
    return grouped;
}

export function getTaskRounds(tasks: ReviewTask[]): Record<string, number> {
    const key = tasksCacheKey(tasks);
    if (_cachedTasksKey === key) return _cachedTaskRounds;

    const rounds: Record<string, number> = {};
    const grouped = getGroupedTasks(tasks);
    for (const topic in grouped) {
        const list = grouped[topic];
        if (list) {
            list.forEach((t, i) => { rounds[t.id] = i + 1; });
        }
    }
    _cachedTasksKey = key;
    _cachedTaskRounds = rounds;
    return rounds;
}

export function invalidateTaskRoundsCache() {
    _cachedTasksKey = null;
    _cachedTaskRounds = {};
}

export function parseAndValidateIntervals(raw: string): number[] | null {
    const intervals = raw.split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n));
    if (intervals.length === 0) return null;
    if (intervals.some(n => n < MIN_INTERVAL || n > MAX_INTERVAL)) return null;
    for (let i = 1; i < intervals.length; i++) {
        if (intervals[i]! < intervals[i - 1]!) return null;
    }
    return intervals;
}

export function sanitizeTopicName(raw: string): string {
    return raw.trim().slice(0, MAX_TOPIC_LENGTH);
}

export function getTaskPoints(task: ReviewTask, taskRounds: Record<string, number>, configs?: ComplexityConfigs): number {
    const effectiveConfigs = configs || DEFAULT_COMPLEXITY_CONFIGS;
    const roundNum = taskRounds[task.id] || 1;
    const level = task.complexity || 'normal';
    const config = effectiveConfigs[level] || effectiveConfigs.normal;
    return config.points[roundNum] ?? 1;
}

export function getDayPointLoad(dateStr: string, tasks: ReviewTask[], taskRounds: Record<string, number>, configs?: ComplexityConfigs): number {
    return tasks
        .filter(t => !t.isCompleted && t.dueDate === dateStr)
        .reduce((sum, t) => sum + getTaskPoints(t, taskRounds, configs), 0);
}

export function getDatePointMap(tasks: ReviewTask[], taskRounds: Record<string, number>, configs?: ComplexityConfigs): Map<string, number> {
    const map = new Map<string, number>();
    tasks.filter(t => !t.isCompleted).forEach(t => {
        const pts = getTaskPoints(t, taskRounds, configs);
        map.set(t.dueDate, (map.get(t.dueDate) || 0) + pts);
    });
    return map;
}

export function getPointLoadLevel(points: number, limit: number): 'ok' | 'warn' | 'over' {
    if (points > limit) return 'over';
    const ratio = points / limit;
    if (ratio > 0.75) return 'warn';
    return 'ok';
}

const TAG_PALETTE = [
    '#4A90D9', '#E67E22', '#27AE60', '#8E44AD', '#E74C3C',
    '#16A085', '#F39C12', '#2980B9', '#C0392B', '#1ABC9C',
    '#D35400', '#7D3C98', '#2E86C1', '#CB4335', '#138D75'
];

export function getTagColor(tag: string, tagColors: Record<string, string>): string {
    if (tagColors[tag]) return tagColors[tag];
    const existingCount = Object.keys(tagColors).length;
    return TAG_PALETTE[existingCount % TAG_PALETTE.length] ?? TAG_PALETTE[0]!;
}

export function ensureTagColors(tags: string[], tagColors: Record<string, string>): Record<string, string> {
    const updated = { ...tagColors };
    let nextIdx = Object.keys(updated).length;
    for (const tag of tags) {
        if (!updated[tag]) {
            updated[tag] = TAG_PALETTE[nextIdx % TAG_PALETTE.length] ?? TAG_PALETTE[0]!;
            nextIdx++;
        }
    }
    return updated;
}

export interface TagStats {
    tag: string;
    total: number;
    completed: number;
    pending: number;
    overdue: number;
    completionRate: number;
}

export function getTagStats(tasks: ReviewTask[], todayStr: string): TagStats[] {
    const tagMap = new Map<string, { total: number; completed: number; pending: number; overdue: number }>();
    for (const t of tasks) {
        const tag = t.tag || '';
        if (!tag) continue;
        const entry = tagMap.get(tag) || { total: 0, completed: 0, pending: 0, overdue: 0 };
        entry.total++;
        if (t.isCompleted) entry.completed++;
        else {
            entry.pending++;
            if (t.dueDate < todayStr) entry.overdue++;
        }
        tagMap.set(tag, entry);
    }
    const result: TagStats[] = [];
    for (const [tag, entry] of tagMap) {
        result.push({
            tag,
            total: entry.total,
            completed: entry.completed,
            pending: entry.pending,
            overdue: entry.overdue,
            completionRate: entry.total > 0 ? Math.round(entry.completed / entry.total * 100) : 0
        });
    }
    return result.sort((a, b) => b.total - a.total);
}

export function showConfirm(app: App, message: string, title?: string): Promise<boolean> {
    return new Promise((resolve) => {
        const modal = new ConfirmModal(app, message, title, resolve);
        modal.open();
    });
}

class ConfirmModal extends Modal {
    private message: string;
    private title: string;
    private resolve: (value: boolean) => void;

    constructor(app: App, message: string, title: string | undefined, resolve: (value: boolean) => void) {
        super(app);
        this.message = message;
        this.title = title || '确认';
        this.resolve = resolve;
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.addClass('ebb-confirm-modal');
        contentEl.createEl('h3', { text: this.title });
        contentEl.createEl('p', { text: this.message });
        const btnBar = contentEl.createDiv({ cls: 'ebb-confirm-btns' });
        const cancelBtn = btnBar.createEl('button', { text: '取消' });
        cancelBtn.onclick = () => {
            this.resolve(false);
            this.close();
        };
        const okBtn = btnBar.createEl('button', { cls: 'mod-cta', text: '确认' });
        okBtn.onclick = () => {
            this.resolve(true);
            this.close();
        };
    }

    onClose() {
        this.resolve(false);
    }
}
