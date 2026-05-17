import { StudyOutlineNode, ReviewTask, NodeType } from '../types';

export const TYPE_BY_LEVEL: Record<number, NodeType> = { 0: 'book', 1: 'chapter', 2: 'section' };

export type NodeStatus = 'completed' | 'in_progress' | 'not_started';

export interface NodeProgress {
    status: NodeStatus;
    totalTasks: number;
    completedTasks: number;
    rate: number;
}

export interface NodeDetailStats extends NodeProgress {
    totalSections: number;
    sectionsNotStarted: number;
    sectionsInProgress: number;
    sectionsCompleted: number;
    pendingTasks: number;
    overdueTasks: number;
    nextDueDate: string | null;
}

export function getNodeById(nodes: StudyOutlineNode[], id: string): StudyOutlineNode | undefined {
    return nodes.find(n => n.id === id);
}

export function getChildren(nodes: StudyOutlineNode[], parentId: string | null): StudyOutlineNode[] {
    return nodes
        .filter(n => n.parentId === parentId)
        .sort((a, b) => a.orderIndex - b.orderIndex);
}

export function getAllDescendantIds(nodes: StudyOutlineNode[], nodeId: string): string[] {
    const node = getNodeById(nodes, nodeId);
    if (!node) return [];
    const index = new Map<string, StudyOutlineNode>();
    nodes.forEach(n => index.set(n.id, n));
    const result: string[] = [];
    const stack = [...node.childrenIds];
    while (stack.length > 0) {
        const currentId = stack.pop()!;
        result.push(currentId);
        const child = index.get(currentId);
        if (child && child.childrenIds.length > 0) {
            stack.push(...child.childrenIds);
        }
    }
    return result;
}

export function getLeafNodeIds(nodes: StudyOutlineNode[], parentId: string | null): string[] {
    const children = getChildren(nodes, parentId);
    if (children.length === 0) return [];
    const leafIds: string[] = [];
    for (const child of children) {
        if (child.childrenIds.length === 0) {
            leafIds.push(child.id);
        } else {
            leafIds.push(...getLeafNodeIds(nodes, child.id));
        }
    }
    return leafIds;
}

export function getTasksForNode(tasks: ReviewTask[], nodes: StudyOutlineNode[], nodeId: string): ReviewTask[] {
    const descIds = getAllDescendantIds(nodes, nodeId);
    const allRelevantIds = [nodeId, ...descIds];
    return tasks.filter(t => t.outlineNodeId && allRelevantIds.includes(t.outlineNodeId));
}

export function getFreeTasks(tasks: ReviewTask[]): ReviewTask[] {
    return tasks.filter(t => !t.outlineNodeId);
}

export function getNodeProgress(tasks: ReviewTask[], nodes: StudyOutlineNode[], nodeId: string): NodeProgress {
    const nodeTasks = getTasksForNode(tasks, nodes, nodeId);

    if (nodeTasks.length === 0) {
        return { status: 'not_started', totalTasks: 0, completedTasks: 0, rate: 0 };
    }

    const completedCount = nodeTasks.filter(t => t.isCompleted).length;
    const rate = completedCount / nodeTasks.length;

    if (rate >= 1) {
        return { status: 'completed', totalTasks: nodeTasks.length, completedTasks: completedCount, rate: 1 };
    }
    return { status: 'in_progress', totalTasks: nodeTasks.length, completedTasks: completedCount, rate };
}

export function getNextDueDate(nodeTasks: ReviewTask[]): string | null {
    const pending = nodeTasks.filter(t => !t.isCompleted).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    return pending.length > 0 ? pending[0]!.dueDate : null;
}

import { moment } from 'obsidian';

export function getNodeDetailStats(tasks: ReviewTask[], nodes: StudyOutlineNode[], nodeId: string): NodeDetailStats {
    const today = moment().format('YYYY-MM-DD');
    const base = getNodeProgress(tasks, nodes, nodeId);

    const leafIds = getLeafNodeIds(nodes, nodeId);
    let sectionsNotStarted = 0;
    let sectionsInProgress = 0;
    let sectionsCompleted = 0;

    for (const leafId of leafIds) {
        const leafProg = getNodeProgress(tasks, nodes, leafId);
        if (leafProg.status === 'completed') sectionsCompleted++;
        else if (leafProg.status === 'not_started') sectionsNotStarted++;
        else sectionsInProgress++;
    }

    const allNodeTasks = getTasksForNode(tasks, nodes, nodeId);
    const pendingTasks = allNodeTasks.filter(t => !t.isCompleted).length;
    const overdueTasks = allNodeTasks.filter(t => !t.isCompleted && t.dueDate < today).length;
    const nextDue = getNextDueDate(allNodeTasks);

    return {
        ...base,
        totalSections: leafIds.length,
        sectionsNotStarted,
        sectionsInProgress,
        sectionsCompleted,
        pendingTasks,
        overdueTasks,
        nextDueDate: nextDue
    };
}

function maxOrderIndex(nodes: StudyOutlineNode[], parentId: string | null): number {
    const siblings = nodes.filter(n => n.parentId === parentId);
    if (siblings.length === 0) return -1;
    return Math.max(...siblings.map(n => n.orderIndex));
}

export function createNode(
    nodes: StudyOutlineNode[],
    type: NodeType,
    name: string,
    parentId: string | null,
    defaultTag?: string
): { node: StudyOutlineNode; updatedNodes: StudyOutlineNode[] } {
    const expectedChildType: Record<NodeType, NodeType> = { book: 'chapter', chapter: 'section', section: 'section' };
    let effectiveType = type;

    if (parentId) {
        const parent = nodes.find(n => n.id === parentId);
        if (parent && effectiveType !== expectedChildType[parent.type]) {
            effectiveType = expectedChildType[parent.type];
        }
    }

    const id = `${effectiveType}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const orderIndex = maxOrderIndex(nodes, parentId) + 1;

    const newNode: StudyOutlineNode = {
        id,
        type: effectiveType,
        name,
        parentId,
        childrenIds: [],
        orderIndex,
        ...(defaultTag ? { defaultTag } : {})
    };

    const updatedNodes = [...nodes, newNode];

    if (parentId) {
        const parentIdx = updatedNodes.findIndex(n => n.id === parentId);
        if (parentIdx !== -1 && !updatedNodes[parentIdx]!.childrenIds.includes(id)) {
            updatedNodes[parentIdx] = {
                ...updatedNodes[parentIdx]!,
                childrenIds: [...updatedNodes[parentIdx]!.childrenIds, id]
            };
        }
    }

    return { node: newNode, updatedNodes };
}

export function removeNode(nodes: StudyOutlineNode[], nodeId: string): { removed: StudyOutlineNode; updatedNodes: StudyOutlineNode[] } {
    const target = getNodeById(nodes, nodeId);
    if (!target) throw new Error(`Node not found: ${nodeId}`);

    const allToRemove = new Set([nodeId, ...getAllDescendantIds(nodes, nodeId)]);
    const updatedNodes = nodes.filter(n => !allToRemove.has(n.id));

    if (target.parentId) {
        const parentIdx = updatedNodes.findIndex(n => n.id === target.parentId);
        if (parentIdx !== -1) {
            updatedNodes[parentIdx] = {
                ...updatedNodes[parentIdx]!,
                childrenIds: updatedNodes[parentIdx]!.childrenIds.filter(cid => cid !== nodeId)
            };
        }
    }

    return { removed: target, updatedNodes };
}

export function updateNodeName(nodes: StudyOutlineNode[], nodeId: string, newName: string): StudyOutlineNode[] {
    return nodes.map(n => n.id === nodeId ? { ...n, name: newName } : n);
}

export function updateNodeType(
    nodes: StudyOutlineNode[],
    nodeId: string,
    newType: NodeType
): StudyOutlineNode[] {
    const node = getNodeById(nodes, nodeId);
    if (!node) return nodes;
    if (node.type === newType) return nodes;
    if (node.childrenIds.length > 0) return nodes;

    return nodes.map(n => n.id === nodeId ? { ...n, type: newType } : n);
}

export function moveNode(
    nodes: StudyOutlineNode[],
    nodeId: string,
    direction: 'up' | 'down'
): StudyOutlineNode[] {
    const node = getNodeById(nodes, nodeId);
    if (!node || node.parentId === null) return nodes;

    const siblings = getChildren(nodes, node.parentId);
    const idx = siblings.findIndex(s => s.id === nodeId);
    if (idx === -1) return nodes;

    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= siblings.length) return nodes;

    const swapNode = siblings[swapIdx]!;

    return nodes.map(n => {
        if (n.id === nodeId) return { ...n, orderIndex: swapNode.orderIndex };
        if (n.id === swapNode.id) return { ...n, orderIndex: node.orderIndex };
        return n;
    });
}

export function buildPathString(nodes: StudyOutlineNode[], nodeId: string): string {
    const parts: string[] = [];
    let current: StudyOutlineNode | undefined = getNodeById(nodes, nodeId);
    while (current) {
        parts.unshift(current.name);
        current = current.parentId ? getNodeById(nodes, current.parentId) : undefined;
    }
    return parts.join(' > ');
}

export function getRootBookName(nodes: StudyOutlineNode[], nodeId: string): string {
    let current: StudyOutlineNode | undefined = getNodeById(nodes, nodeId);
    while (current && current.parentId) {
        current = getNodeById(nodes, current.parentId);
    }
    return current?.name || '';
}

export function getRootBookDefaultTag(nodes: StudyOutlineNode[], nodeId: string): string {
    let current: StudyOutlineNode | undefined = getNodeById(nodes, nodeId);
    while (current && current.parentId) {
        current = getNodeById(nodes, current.parentId);
    }
    return current?.defaultTag || '';
}

export interface ParsedOutlineItem {
    name: string;
    level: number;
}

export function parseOutlineText(text: string): ParsedOutlineItem[] {
    const lines = text.split('\n').map(l => l.trimEnd()).filter(l => l.trim().length > 0);
    const items: ParsedOutlineItem[] = [];
    const numberPattern = /^(\d+)(?:\.\d+)*\.?\s+(.+)$/;

    for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!trimmed) continue;

        if (trimmed.startsWith('#')) {
            const headingMatch = trimmed.match(/^#{1,6}\s+(.+)$/);
            if (headingMatch) {
                const depth = (trimmed.match(/^(#+)/) || [])[1]?.length || 1;
                items.push({ name: headingMatch[1]!.trim(), level: depth - 1 });
            }
            continue;
        }

        const numMatch = trimmed.match(numberPattern);
        if (numMatch) {
            const fullNum = numMatch[0].replace(/\s.+$/, '');
            const dots = fullNum.split('.').slice(1);
            items.push({ name: numMatch[2]!.trim(), level: dots.length });
            continue;
        }

        const leadingText = rawLine.slice(0, rawLine.length - rawLine.trimStart().length);
        const tabCount = (leadingText.match(/\t/g) || []).length;
        const spaceCount = leadingText.replace(/\t/g, '').length;
        const indentLevel = tabCount + Math.floor(spaceCount / 2);
        items.push({ name: trimmed, level: indentLevel });
    }
    return items;
}

export function buildNodesFromParsed(items: ParsedOutlineItem[], existingNodes: StudyOutlineNode[], defaultTag?: string): StudyOutlineNode[] {
    if (items.length === 0) return existingNodes;

    const newNodes: StudyOutlineNode[] = [...existingNodes];
    interface PathEntry { id: string; level: number; }
    const pathStack: PathEntry[] = [];

    for (const item of items) {
        while (pathStack.length > 0 && pathStack[pathStack.length - 1]!.level >= item.level) {
            pathStack.pop();
        }

        const parentId = pathStack.length > 0 ? pathStack[pathStack.length - 1]!.id : null;
        let nodeType = TYPE_BY_LEVEL[item.level] || 'section';

        if (parentId) {
            const parent = newNodes.find(n => n.id === parentId);
            if (parent) {
                const expectedChildType: Record<NodeType, NodeType> = { book: 'chapter', chapter: 'section', section: 'section' };
                if (nodeType !== expectedChildType[parent.type]) {
                    nodeType = expectedChildType[parent.type];
                }
            }
        }

        const newNode: StudyOutlineNode = {
            id: `node-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            type: nodeType,
            name: item.name,
            parentId,
            childrenIds: [],
            orderIndex: newNodes.filter(n => n.parentId === parentId).length,
            ...(nodeType === 'book' && defaultTag ? { defaultTag } : {})
        };

        if (parentId) {
            const parent = newNodes.find(n => n.id === parentId);
            if (parent) parent.childrenIds.push(newNode.id);
        }

        newNodes.push(newNode);
        pathStack.push({ id: newNode.id, level: item.level });
    }

    return newNodes;
}
