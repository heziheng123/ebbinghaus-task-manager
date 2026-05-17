import { moment } from 'obsidian';
import { ReviewTask, ComplexityConfigs, DEFAULT_COMPLEXITY_CONFIGS } from '../types';
import { getTaskRounds, getTaskPoints, getPointLoadLevel } from '../utils';

export interface DayLoad {
    date: string;
    existingCount: number;
    existingPoints: number;
    newCount: number;
    newPoints: number;
    totalCount: number;
    totalPoints: number;
    pointCapacity: number;
    level: 'ok' | 'warn' | 'over';
}

export interface PreviewRow {
    date: string;
    displayDate: string;
    newTasks: ReviewTask[];
    newPoints: number;
    existingCount: number;
    existingPoints: number;
    totalAfterAdd: number;
    totalPointsAfterAdd: number;
    pointCapacity: number;
    level: 'ok' | 'warn' | 'over';
}

export interface SpreadResult {
    tasks: ReviewTask[];
    failedCount: number;
}

export function calculateDayLoads(
    newTasks: ReviewTask[],
    existingTasks: ReviewTask[],
    dailyLimit: number,
    templates: ComplexityConfigs,
    pointLimit: number
): DayLoad[] {
    const taskRoundsAll = getTaskRounds([...newTasks, ...existingTasks]);
    const dateMap = new Map<string, { existingCount: number; existingPoints: number; addedCount: number; addedPoints: number }>();
    newTasks.forEach(t => {
        const entry = dateMap.get(t.dueDate) || { existingCount: 0, existingPoints: 0, addedCount: 0, addedPoints: 0 };
        entry.addedCount++;
        entry.addedPoints += getTaskPoints(t, taskRoundsAll, templates);
        dateMap.set(t.dueDate, entry);
    });
    existingTasks.filter(t => !t.isCompleted).forEach(t => {
        const entry = dateMap.get(t.dueDate) || { existingCount: 0, existingPoints: 0, addedCount: 0, addedPoints: 0 };
        entry.existingCount++;
        entry.existingPoints += getTaskPoints(t, taskRoundsAll, templates);
        dateMap.set(t.dueDate, entry);
    });
    const loads: DayLoad[] = [];
    const sortedDates = Array.from(dateMap.keys()).sort();
    sortedDates.forEach(date => {
        const { existingCount, existingPoints, addedCount, addedPoints } = dateMap.get(date)!;
        const totalCount = existingCount + addedCount;
        const totalPoints = existingPoints + addedPoints;
        loads.push({
            date,
            existingCount,
            existingPoints,
            newCount: addedCount,
            newPoints: addedPoints,
            totalCount,
            totalPoints,
            pointCapacity: pointLimit,
            level: getPointLoadLevel(totalPoints, pointLimit)
        });
    });
    return loads;
}

export function buildPreviewRows(
    newTasks: ReviewTask[],
    existingTasks: ReviewTask[],
    dailyLimit: number,
    templates: ComplexityConfigs,
    pointLimit: number
): PreviewRow[] {
    const taskByDate = new Map<string, ReviewTask[]>();
    newTasks.forEach(t => {
        const list = taskByDate.get(t.dueDate) || [];
        list.push(t);
        taskByDate.set(t.dueDate, list);
    });

    const taskRoundsAll = getTaskRounds([...newTasks, ...existingTasks]);
    const existingByDate = new Map<string, { count: number; points: number }>();
    existingTasks.filter(t => !t.isCompleted).forEach(t => {
        const entry = existingByDate.get(t.dueDate) || { count: 0, points: 0 };
        entry.count++;
        entry.points += getTaskPoints(t, taskRoundsAll, templates);
        existingByDate.set(t.dueDate, entry);
    });

    const rows: PreviewRow[] = [];
    const sortedDates = Array.from(taskByDate.keys()).sort();
    sortedDates.forEach(date => {
        const added = taskByDate.get(date)!;
        const existing = existingByDate.get(date) || { count: 0, points: 0 };
        const total = existing.count + added.length;
        const addedPoints = added.reduce((sum, t) => sum + getTaskPoints(t, taskRoundsAll, templates), 0);
        const totalPoints = existing.points + addedPoints;
        rows.push({
            date,
            displayDate: moment(date).format('MM-DD (ddd)'),
            newTasks: added,
            newPoints: addedPoints,
            existingCount: existing.count,
            existingPoints: existing.points,
            totalAfterAdd: total,
            totalPointsAfterAdd: totalPoints,
            pointCapacity: pointLimit,
            level: getPointLoadLevel(totalPoints, pointLimit)
        });
    });
    return rows.sort((a, b) => a.date.localeCompare(b.date));
}

export interface SpreadOptions {
    minTopicGapDays?: number;
}

export function smartSpread(
    newTasks: ReviewTask[],
    existingTasks: ReviewTask[],
    dailyLimit: number,
    maxSpreadDays: number = 14,
    templates?: ComplexityConfigs,
    pointLimit?: number,
    options?: SpreadOptions
): SpreadResult {
    const { minTopicGapDays = 1 } = options || {};
    const result: ReviewTask[] = [...newTasks];
    const effectiveTemplates = templates || DEFAULT_COMPLEXITY_CONFIGS;
    const effectiveLimit = pointLimit || dailyLimit * 5;
    const occupied = getOccupiedMap(existingTasks, effectiveTemplates, effectiveLimit);
    const allRounds = getTaskRounds([...newTasks, ...existingTasks]);

    const todayStr = moment().format('YYYY-MM-DD');
    const topicLastPlaced = new Map<string, string>();
    existingTasks.filter(t => !t.isCompleted).forEach(t => {
        const last = topicLastPlaced.get(t.topicName);
        if (!last || t.dueDate > last) topicLastPlaced.set(t.topicName, t.dueDate);
    });

    const taskScores = newTasks.map(t => {
        const pts = getTaskPoints(t, allRounds, effectiveTemplates);
        const dayData = occupied.get(t.dueDate) || { count: 0, points: 0 };
        const overloadPts = Math.max(0, dayData.points + pts - effectiveLimit);
        const overloadCnt = Math.max(0, dayData.count + 1 - dailyLimit);
        return { task: t, pts, overloadPts, overloadCnt };
    });

    taskScores.sort((a, b) => {
        const scoreA = a.overloadPts * 10 + a.overloadCnt * 5;
        const scoreB = b.overloadPts * 10 + b.overloadCnt * 5;
        if (scoreA !== scoreB) return scoreB - scoreA;
        return a.task.dueDate.localeCompare(b.task.dueDate);
    });

    let failedCount = 0;

    for (const { task: t, pts } of taskScores) {
        const currentData = occupied.get(t.dueDate) || { count: 0, points: 0 };

        if (currentData.points + pts <= effectiveLimit && currentData.count < dailyLimit) {
            const lastPlaced = topicLastPlaced.get(t.topicName);
            if (!lastPlaced || dayDiff(lastPlaced, t.dueDate) >= minTopicGapDays) {
                topicLastPlaced.set(t.topicName, t.dueDate);
                occupied.set(t.dueDate, { count: currentData.count + 1, points: currentData.points + pts });
                continue;
            }
        }

        let bestDate: string | null = null;
        let bestScore = Infinity;

        const origDate = t.dueDate;
        const isOverdue = origDate < todayStr;
        const earliestCandidate = isOverdue ? todayStr : moment(origDate).subtract(Math.floor(maxSpreadDays / 2), 'days').format('YYYY-MM-DD');
        const latestCandidate = moment(origDate).add(maxSpreadDays, 'days').format('YYYY-MM-DD');

        const startOffset = isOverdue ? 0 : -Math.floor(maxSpreadDays / 2);
        for (let offset = startOffset; offset <= maxSpreadDays; offset++) {
            const candidate = moment(origDate).add(offset, 'days').format('YYYY-MM-DD');
            if (candidate < todayStr) continue;
            if (candidate < earliestCandidate || candidate > latestCandidate) continue;

            const dayData = occupied.get(candidate) || { count: 0, points: 0 };
            if (dayData.points + pts > effectiveLimit || dayData.count >= dailyLimit) continue;

            const lastPlaced = topicLastPlaced.get(t.topicName);
            let topicGapPenalty = 0;
            if (lastPlaced) {
                const gap = dayDiff(lastPlaced, candidate);
                if (gap < minTopicGapDays) {
                    topicGapPenalty = (minTopicGapDays - gap) * 20;
                }
            }

            const loadScore = (dayData.points + pts) / effectiveLimit;
            const offsetScore = Math.abs(offset);
            const totalScore = loadScore * 30 + offsetScore * 2 + topicGapPenalty;

            if (totalScore < bestScore) {
                bestScore = totalScore;
                bestDate = candidate;
            }
        }

        if (bestDate) {
            const idx = result.findIndex(r => r.id === t.id);
            if (idx !== -1) {
                const original = result[idx];
                const updated = { ...original!, dueDate: bestDate };
                result[idx] = updated;
                const newData = occupied.get(bestDate) || { count: 0, points: 0 };
                occupied.set(bestDate, { count: newData.count + 1, points: newData.points + pts });
                topicLastPlaced.set(t.topicName, bestDate);
            }
        } else {
            failedCount++;
            const stayData = occupied.get(t.dueDate) || { count: 0, points: 0 };
            occupied.set(t.dueDate, { count: stayData.count + 1, points: stayData.points + pts });
            topicLastPlaced.set(t.topicName, t.dueDate);
        }
    }

    return { tasks: result, failedCount };
}

function dayDiff(dateA: string, dateB: string): number {
    return moment(dateB).diff(moment(dateA), 'days');
}

export function getOccupiedMap(tasks: ReviewTask[], templates?: ComplexityConfigs, pointLimit?: number): Map<string, { count: number; points: number }> {
    const map = new Map<string, { count: number; points: number }>();
    const rounds = getTaskRounds(tasks);
    const effectiveTemplates = templates || DEFAULT_COMPLEXITY_CONFIGS;
    tasks.filter(t => !t.isCompleted).forEach(t => {
        const pts = getTaskPoints(t, rounds, effectiveTemplates);
        const entry = map.get(t.dueDate) || { count: 0, points: 0 };
        map.set(t.dueDate, { count: entry.count + 1, points: entry.points + pts });
    });
    return map;
}

export function hasOverload(tasks: ReviewTask[], existingTasks: ReviewTask[], limit: number, templates?: ComplexityConfigs, pointLimit?: number): boolean {
    const effectiveTemplates = templates || DEFAULT_COMPLEXITY_CONFIGS;
    const effectiveLimit = pointLimit || limit * 5;
    const loads = calculateDayLoads(tasks, existingTasks, limit, effectiveTemplates, effectiveLimit);
    return loads.some(l => l.level === 'over');
}

export function hasPendingEarlierRound(task: ReviewTask, allTasks: ReviewTask[]): boolean {
    const rounds = getTaskRounds(allTasks);
    const currentRound = rounds[task.id];
    if (!currentRound || currentRound <= 1) return false;
    const topicTasks = allTasks.filter(t => t.topicName === task.topicName);
    return topicTasks.some(t => !t.isCompleted && t.id !== task.id && (rounds[t.id] || 0) < currentRound);
}

export interface OverdueProcessResult {
    autoRescheduled: number;
    needsManualReview: number;
    updatedTasks: ReviewTask[];
}

function removeFromOccupied(occupied: Map<string, { count: number; points: number }>, date: string, pts: number) {
    const entry = occupied.get(date);
    if (!entry) return;
    const newCount = Math.max(0, entry.count - 1);
    const newPoints = Math.max(0, entry.points - pts);
    if (newCount === 0 && newPoints === 0) {
        occupied.delete(date);
    } else {
        occupied.set(date, { count: newCount, points: newPoints });
    }
}

function addToOccupied(occupied: Map<string, { count: number; points: number }>, date: string, pts: number) {
    const entry = occupied.get(date) || { count: 0, points: 0 };
    occupied.set(date, { count: entry.count + 1, points: entry.points + pts });
}

export function processOverdueTasks(
    tasks: ReviewTask[],
    todayStr: string,
    threshold: number,
    dailyLimit: number,
    templates: ComplexityConfigs,
    pointLimit: number,
    maxSpreadDays: number = 14,
    minTopicGapDays: number = 1
): OverdueProcessResult {
    const updatedTasks = tasks.map(t => ({ ...t }));
    const overdueTasks = updatedTasks.filter(t => !t.isCompleted && t.dueDate < todayStr);
    if (overdueTasks.length === 0) return { autoRescheduled: 0, needsManualReview: 0, updatedTasks };

    overdueTasks.sort((a, b) => {
        const daysA = moment(todayStr).diff(moment(a.dueDate), 'days');
        const daysB = moment(todayStr).diff(moment(b.dueDate), 'days');
        return daysB - daysA;
    });

    let autoRescheduled = 0;
    let needsManualReview = 0;
    const occupied = getOccupiedMap(updatedTasks, templates, pointLimit);
    const rounds = getTaskRounds(updatedTasks);
    const topicLastPlaced = new Map<string, string>();
    updatedTasks.filter(t => !t.isCompleted && t.dueDate >= todayStr).forEach(t => {
        const last = topicLastPlaced.get(t.topicName);
        if (!last || t.dueDate > last) topicLastPlaced.set(t.topicName, t.dueDate);
    });

    for (const task of overdueTasks) {
        const overdueDays = moment(todayStr).diff(moment(task.dueDate), 'days');
        const pts = getTaskPoints(task, rounds, templates);
        const oldDate = task.dueDate;

        if (overdueDays <= threshold) {
            const dayData = occupied.get(todayStr) || { count: 0, points: 0 };

            if (dayData.count < dailyLimit && dayData.points + pts <= pointLimit) {
                const lastPlaced = topicLastPlaced.get(task.topicName);
                if (!lastPlaced || dayDiff(lastPlaced, todayStr) >= minTopicGapDays) {
                    removeFromOccupied(occupied, oldDate, pts);
                    task.dueDate = todayStr;
                    task.smStatus = 'scheduled';
                    addToOccupied(occupied, todayStr, pts);
                    topicLastPlaced.set(task.topicName, todayStr);
                    autoRescheduled++;
                } else {
                    const bestDate = findNearestFreeDateWithTopicGap(todayStr, occupied, pts, dailyLimit, pointLimit, maxSpreadDays, task.topicName, topicLastPlaced, minTopicGapDays, true);
                    if (bestDate) {
                        removeFromOccupied(occupied, oldDate, pts);
                        task.dueDate = bestDate;
                        task.smStatus = 'scheduled';
                        addToOccupied(occupied, bestDate, pts);
                        topicLastPlaced.set(task.topicName, bestDate);
                        autoRescheduled++;
                    } else {
                        needsManualReview++;
                    }
                }
            } else {
                const bestDate = findNearestFreeDateWithTopicGap(todayStr, occupied, pts, dailyLimit, pointLimit, maxSpreadDays, task.topicName, topicLastPlaced, minTopicGapDays, true);
                if (bestDate) {
                    removeFromOccupied(occupied, oldDate, pts);
                    task.dueDate = bestDate;
                    task.smStatus = 'scheduled';
                    addToOccupied(occupied, bestDate, pts);
                    topicLastPlaced.set(task.topicName, bestDate);
                    autoRescheduled++;
                } else {
                    needsManualReview++;
                }
            }
        } else {
            const bestDate = findNearestFreeDateWithTopicGap(todayStr, occupied, pts, dailyLimit, pointLimit, Math.max(maxSpreadDays, 30), task.topicName, topicLastPlaced, minTopicGapDays, true);
            if (bestDate) {
                removeFromOccupied(occupied, oldDate, pts);
                task.dueDate = bestDate;
                task.smStatus = 'scheduled';
                addToOccupied(occupied, bestDate, pts);
                topicLastPlaced.set(task.topicName, bestDate);
                autoRescheduled++;
            } else {
                needsManualReview++;
            }
        }
    }

    return { autoRescheduled, needsManualReview, updatedTasks };
}

function findNearestFreeDateWithTopicGap(
    startDate: string,
    occupied: Map<string, { count: number; points: number }>,
    pts: number,
    dailyLimit: number,
    pointLimit: number,
    maxSearchDays: number,
    topicName: string,
    topicLastPlaced: Map<string, string>,
    minTopicGapDays: number,
    isOverdue: boolean = false
): string | null {
    const candidates: { date: string; remainingCapacity: number; offset: number }[] = [];

    for (let offset = 0; offset <= maxSearchDays; offset++) {
        const candidate = moment(startDate).add(offset, 'days').format('YYYY-MM-DD');
        const dayData = occupied.get(candidate) || { count: 0, points: 0 };
        if (dayData.count < dailyLimit && dayData.points + pts <= pointLimit) {
            const lastPlaced = topicLastPlaced.get(topicName);
            if (!isOverdue && lastPlaced && dayDiff(lastPlaced, candidate) < minTopicGapDays) {
                continue;
            }
            candidates.push({
                date: candidate,
                remainingCapacity: dailyLimit - dayData.count - 1,
                offset
            });
        }
    }

    if (candidates.length === 0) return null;

    candidates.sort((a, b) => {
        if (b.remainingCapacity !== a.remainingCapacity) return b.remainingCapacity - a.remainingCapacity;
        return a.offset - b.offset;
    });

    return candidates[0]!.date;
}

export function findBestDateForTask(
    task: ReviewTask,
    allTasks: ReviewTask[],
    startDate: string,
    dailyLimit: number,
    templates: ComplexityConfigs,
    pointLimit: number,
    maxSearchDays: number = 14,
    isOverdue: boolean = false
): string | null {
    const occupied = getOccupiedMap(allTasks, templates, pointLimit);
    const rounds = getTaskRounds(allTasks);
    const pts = getTaskPoints(task, rounds, templates);
    const topicLastPlaced = new Map<string, string>();
    for (const t of allTasks) {
        if (!t.isCompleted && t.dueDate >= startDate) {
            topicLastPlaced.set(t.topicName, t.dueDate);
        }
    }
    return findNearestFreeDateWithTopicGap(startDate, occupied, pts, dailyLimit, pointLimit, maxSearchDays, task.topicName, topicLastPlaced, 1, isOverdue);
}

export interface RescheduleResult {
    rescheduled: number;
    failed: number;
}

export function rescheduleTasksToToday(
    tasks: ReviewTask[],
    todayStr: string,
    dailyLimit: number,
    templates: ComplexityConfigs,
    pointLimit: number
): RescheduleResult {
    const occupied = getOccupiedMap(tasks, templates, pointLimit);
    const rounds = getTaskRounds(tasks);
    const topicLastPlaced = new Map<string, string>();
    tasks.filter(t => !t.isCompleted && t.dueDate >= todayStr).forEach(t => {
        const last = topicLastPlaced.get(t.topicName);
        if (!last || t.dueDate > last) topicLastPlaced.set(t.topicName, t.dueDate);
    });
    let rescheduled = 0;
    let failed = 0;

    const overdueTasks = tasks.filter(t => !t.isCompleted && t.dueDate < todayStr);
    overdueTasks.sort((a, b) => {
        const daysA = moment(todayStr).diff(moment(a.dueDate), 'days');
        const daysB = moment(todayStr).diff(moment(b.dueDate), 'days');
        return daysB - daysA;
    });

    for (const task of overdueTasks) {
        const pts = getTaskPoints(task, rounds, templates);
        const dayData = occupied.get(todayStr) || { count: 0, points: 0 };
        if (dayData.count < dailyLimit && dayData.points + pts <= pointLimit) {
            removeFromOccupied(occupied, task.dueDate, pts);
            task.dueDate = todayStr;
            task.smStatus = 'scheduled';
            addToOccupied(occupied, todayStr, pts);
            topicLastPlaced.set(task.topicName, todayStr);
            rescheduled++;
        } else {
            failed++;
        }
    }
    return { rescheduled, failed };
}

export function rescheduleTasksToNearest(
    tasks: ReviewTask[],
    todayStr: string,
    dailyLimit: number,
    templates: ComplexityConfigs,
    pointLimit: number,
    maxSearchDays: number = 14
): RescheduleResult {
    const occupied = getOccupiedMap(tasks, templates, pointLimit);
    const rounds = getTaskRounds(tasks);
    const topicLastPlaced = new Map<string, string>();
    tasks.filter(t => !t.isCompleted && t.dueDate >= todayStr).forEach(t => {
        const last = topicLastPlaced.get(t.topicName);
        if (!last || t.dueDate > last) topicLastPlaced.set(t.topicName, t.dueDate);
    });
    let rescheduled = 0;
    let failed = 0;

    const overdueTasks = tasks.filter(t => !t.isCompleted && t.dueDate < todayStr);
    overdueTasks.sort((a, b) => {
        const daysA = moment(todayStr).diff(moment(a.dueDate), 'days');
        const daysB = moment(todayStr).diff(moment(b.dueDate), 'days');
        return daysB - daysA;
    });

    for (const task of overdueTasks) {
        const pts = getTaskPoints(task, rounds, templates);
        const bestDate = findNearestFreeDateWithTopicGap(todayStr, occupied, pts, dailyLimit, pointLimit, maxSearchDays, task.topicName, topicLastPlaced, 1, true);
        if (bestDate) {
            removeFromOccupied(occupied, task.dueDate, pts);
            task.dueDate = bestDate;
            task.smStatus = 'scheduled';
            addToOccupied(occupied, bestDate, pts);
            topicLastPlaced.set(task.topicName, bestDate);
            rescheduled++;
        } else {
            failed++;
        }
    }
    return { rescheduled, failed };
}
