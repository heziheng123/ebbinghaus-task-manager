import { ReviewTask, ComplexityLevel, ComplexityConfigs, DEFAULT_COMPLEXITY_CONFIGS } from '../types';
import { moment } from 'obsidian';
import { getTaskRounds, getTaskPoints, invalidateTaskRoundsCache } from '../utils';

export function getTopicTasks(allTasks: ReviewTask[], topicName: string): ReviewTask[] {
    return allTasks.filter(t => t.topicName === topicName).sort((a, b) => {
        const rounds = getTaskRounds(allTasks);
        return (rounds[a.id] || 1) - (rounds[b.id] || 1);
    });
}

export function deduplicateTaskDates(newTasks: ReviewTask[], allExistingTasks: ReviewTask[]): ReviewTask[] {
    if (newTasks.length === 0) return newTasks;

    const topicName = newTasks[0]!.topicName;
    const occupiedDates = new Set<string>();
    allExistingTasks
        .filter(t => t.topicName === topicName)
        .forEach(t => occupiedDates.add(t.dueDate));

    return newTasks.map(task => {
        let date = task.dueDate;
        while (occupiedDates.has(date)) {
            date = moment(date).add(1, 'days').format('YYYY-MM-DD');
        }
        occupiedDates.add(date);
        return { ...task, dueDate: date };
    });
}

export interface AddRoundOptions {
    topicName: string;
    dueDate: string;
    count?: number;
    insertAfterRound?: number;
}

export function createNewTasksForTopic(
    allTasks: ReviewTask[],
    options: AddRoundOptions,
    configs?: ComplexityConfigs
): ReviewTask[] {
    const { topicName, dueDate, count = 1 } = options;
    const existingTopicTasks = getTopicTasks(allTasks, topicName);

    if (existingTopicTasks.length === 0) return [];

    const effectiveConfigs = configs || DEFAULT_COMPLEXITY_CONFIGS;
    const parentComplexity: ComplexityLevel = existingTopicTasks[0]?.complexity || 'normal';
    const tag = existingTopicTasks[0]?.tag || '';
    const outlineNodeId = existingTopicTasks[0]?.outlineNodeId;
    const config = effectiveConfigs[parentComplexity] || effectiveConfigs.normal;
    const completedCount = existingTopicTasks.filter(t => t.isCompleted).length;

    const baseIntervalIndex = Math.min(completedCount, config.intervals.length - 1);
    const baseInterval = config.intervals[baseIntervalIndex] ?? config.intervals[config.intervals.length - 1]!;

    const newTasks: ReviewTask[] = [];
    let prevTaskDate = dueDate;
    let prevIntervalIndex = baseIntervalIndex;

    for (let i = 0; i < count; i++) {
        let taskDate: string;
        if (i === 0) {
            taskDate = dueDate;
        } else {
            const currIntervalIndex = Math.min(completedCount + i, config.intervals.length - 1);
            const prevIdx = Math.min(prevIntervalIndex, config.intervals.length - 1);
            const currVal = config.intervals[currIntervalIndex] ?? config.intervals[config.intervals.length - 1]!;
            const prevVal = config.intervals[prevIdx] ?? 0;
            const gap = currIntervalIndex === prevIdx
                ? currVal
                : currVal - prevVal;
            taskDate = moment(prevTaskDate).add(Math.max(gap, 1), 'days').format('YYYY-MM-DD');
        }
        prevTaskDate = taskDate;
        prevIntervalIndex = Math.min(completedCount + i, config.intervals.length - 1);
        const newTaskId = `task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${i}`;
        const newTask: ReviewTask = {
            id: newTaskId,
            topicName,
            dueDate: taskDate,
            isCompleted: false,
            tag: tag || undefined,
            outlineNodeId: outlineNodeId || undefined,
            complexity: parentComplexity,
            smStatus: 'scheduled'
        };
        newTasks.push(newTask);
    }

    return deduplicateTaskDates(newTasks, allTasks);
}

export function addRoundsToSettings(
    allTasks: ReviewTask[],
    newTasks: ReviewTask[]
): ReviewTask[] {
    invalidateTaskRoundsCache();
    return [...allTasks, ...newTasks];
}

export function removeRoundFromSettings(
    allTasks: ReviewTask[],
    taskId: string
): { updatedTasks: ReviewTask[]; removedTask: ReviewTask | null } {
    const targetTask = allTasks.find(t => t.id === taskId);
    if (!targetTask) {
        return { updatedTasks: allTasks, removedTask: null };
    }
    const updatedTasks = allTasks.filter(t => t.id !== taskId);
    invalidateTaskRoundsCache();
    return { updatedTasks, removedTask: targetTask };
}

export function removeMultipleRounds(
    allTasks: ReviewTask[],
    taskIds: string[]
): { updatedTasks: ReviewTask[]; removedTasks: ReviewTask[] } {
    const idSet = new Set(taskIds);
    const removedTasks = allTasks.filter(t => idSet.has(t.id));
    const updatedTasks = allTasks.filter(t => !idSet.has(t.id));
    invalidateTaskRoundsCache();
    return { updatedTasks, removedTasks };
}

export function getRecommendedNextDate(
    allTasks: ReviewTask[],
    topicName: string,
    configs?: ComplexityConfigs
): string {
    const effectiveConfigs = configs || DEFAULT_COMPLEXITY_CONFIGS;
    const topicTasks = getTopicTasks(allTasks, topicName);

    if (topicTasks.length === 0) return moment().format('YYYY-MM-DD');

    const complexity: ComplexityLevel = topicTasks[0]?.complexity || 'normal';
    const config = effectiveConfigs[complexity] || effectiveConfigs.normal;
    const completedCount = topicTasks.filter(t => t.isCompleted).length;

    let baseDate: string;
    const lastCompleted = [...topicTasks].reverse().find(t => t.isCompleted);
    const lastPending = [...topicTasks].reverse().find(t => !t.isCompleted);

    if (lastCompleted) {
        baseDate = lastCompleted.completedDate || lastCompleted.dueDate;
    } else if (lastPending) {
        baseDate = lastPending.dueDate;
    } else {
        baseDate = moment().format('YYYY-MM-DD');
    }

    const nextIntervalIndex = Math.min(completedCount, config.intervals.length - 1);
    const intervalDays = config.intervals[nextIntervalIndex] || config.intervals[config.intervals.length - 1] || 7;

    return moment(baseDate).add(intervalDays, 'days').format('YYYY-MM-DD');
}

export function getRoundStats(topicTasks: ReviewTask[], todayStr: string, configs?: ComplexityConfigs) {
    const effectiveConfigs = configs || DEFAULT_COMPLEXITY_CONFIGS;
    const totalRounds = topicTasks.length;
    const completedRounds = topicTasks.filter(t => t.isCompleted).length;
    const pendingRounds = topicTasks.filter(t => !t.isCompleted).length;
    const overdueRounds = topicTasks.filter(t => !t.isCompleted && t.dueDate < todayStr).length;
    const todayRounds = topicTasks.filter(t => !t.isCompleted && t.dueDate === todayStr).length;

    const rounds = getTaskRounds(topicTasks);
    const completedPoints = topicTasks
        .filter(t => t.isCompleted)
        .reduce((sum, t) => sum + getTaskPoints(t, rounds, effectiveConfigs), 0);
    const pendingPoints = topicTasks
        .filter(t => !t.isCompleted)
        .reduce((sum, t) => sum + getTaskPoints(t, rounds, effectiveConfigs), 0);
    const totalPoints = completedPoints + pendingPoints;

    const lastPending = [...topicTasks].reverse().find(t => !t.isCompleted);
    const estimatedFinishDate = lastPending ? lastPending.dueDate : null;

    return {
        totalRounds,
        completedRounds,
        pendingRounds,
        overdueRounds,
        todayRounds,
        completedPoints,
        pendingPoints,
        totalPoints,
        progressPct: totalRounds > 0 ? Math.round((completedRounds / totalRounds) * 100) : 0,
        pointsProgressPct: totalPoints > 0 ? Math.round((completedPoints / totalPoints) * 100) : 0,
        estimatedFinishDate
    };
}
