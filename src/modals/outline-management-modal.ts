import { App, Modal, Notice } from 'obsidian';
import { IEbbinghausPlugin, StudyOutlineNode, NodeType } from '../types';
import { setCssProps } from '../utils';
import {
    createNode,
    removeNode,
    updateNodeName,
    updateNodeType,
    moveNode,
    getChildren,
    getNodeById,
    buildPathString,
    parseOutlineText,
    buildNodesFromParsed,
    TYPE_BY_LEVEL,
    getAllDescendantIds
} from '../utils/outline';

export class OutlineManagementModal extends Modal {
    plugin: IEbbinghausPlugin;
    onComplete?: () => void;
    private filterBookId: string;
    private editingNodeId: string | null = null;
    private pendingDelete: { nodeId: string; nodeName: string } | null = null;
    private expandedNodes: Set<string> = new Set();

    constructor(app: App, plugin: IEbbinghausPlugin, onComplete?: () => void, filterBookId: string = 'all') {
        super(app);
        this.plugin = plugin;
        this.onComplete = onComplete;
        this.filterBookId = filterBookId;
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.empty();
        contentEl.addClass('ebb-outline-mgmt-modal');

        const nodes = this.plugin.settings.outlineNodes;
        const filterBook = this.filterBookId !== 'all' ? getNodeById(nodes, this.filterBookId) : null;

        contentEl.createEl('h2', { text: filterBook ? `📕 编辑「${filterBook.name}」` : '📂 学习目录管理' });

        const desc = contentEl.createEl('p', { text: filterBook ? '管理本书的章、节结构。' : '在此管理你的学习目录结构（书 → 章 → 节）。创建后可在「目录视图」中按层级查看复习进度。' });
        setCssProps(desc, { color: 'var(--text-muted)', fontSize: '0.85em', marginBottom: '16px' });

        const toolbar = contentEl.createDiv({ cls: 'ebb-outline-toolbar' });

        const addBookBtn = toolbar.createEl('button', { cls: 'ebb-outline-mgmt-btn ebb-mgmt-add-book', text: '📕 新增书籍' });
        addBookBtn.onclick = () => { this.showInlineInput(toolbar, 'book', null); };

        const importBtn = toolbar.createEl('button', { cls: 'ebb-outline-mgmt-btn ebb-mgmt-import', text: '📋 批量导入' });
        importBtn.onclick = () => { this.showBatchImportPanel(); };

        const treeContainer = contentEl.createDiv({ cls: 'ebb-outline-mgmt-tree' });
        this.renderTree(treeContainer);

        const footerBar = contentEl.createDiv({ cls: 'ebb-outline-mgmt-footer' });
        const tip = footerBar.createEl('span', { text: '💡 提示：在目录视图的小节旁点击可快速添加复习计划' });
        setCssProps(tip, { fontSize: '0.78em', color: 'var(--text-faint)' });
        const closeBtn = footerBar.createEl('button', { cls: 'mod-cta', text: '完成' });
        closeBtn.onclick = () => this.close();
    }

    showInlineInput(afterEl: HTMLElement, type: NodeType, parentId: string | null) {
        const existing = this.contentEl.querySelector('.ebb-inline-input-row');
        if (existing) existing.remove();

        const typeLabel: Record<string, string> = { book: '书籍', chapter: '章节', section: '小节' };
        const row = afterEl.parentElement!.createDiv({ cls: 'ebb-inline-input-row' });
        afterEl.after(row);

        const input = row.createEl('input', { type: 'text', placeholder: `输入${typeLabel[type]}名称...` });
        setCssProps(input, { flex: '1', height: '30px', padding: '0 10px', background: 'var(--background-modifier-form-field)', border: '1px solid var(--interactive-accent)', borderRadius: '5px', color: 'var(--text-normal)', fontSize: 'var(--font-ui-small)', outline: 'none' });

        let tagInput: HTMLInputElement | null = null;
        if (type === 'book') {
            tagInput = row.createEl('input', { type: 'text', placeholder: '默认标签(可选)' });
            setCssProps(tagInput, { width: '140px', height: '30px', padding: '0 8px', background: 'var(--background-modifier-form-field)', border: '1px solid var(--background-modifier-border)', borderRadius: '5px', color: 'var(--text-normal)', fontSize: 'var(--font-ui-small)', outline: 'none', flexShrink: '0' });
        }

        const okBtn = row.createEl('button', { cls: 'mod-cta', text: '✓' });
        setCssProps(okBtn, { width: '34px', height: '30px', padding: '0', fontSize: '14px', flexShrink: '0' });
        const cancelBtn = row.createEl('button', { text: '✕' });
        setCssProps(cancelBtn, { width: '34px', height: '30px', padding: '0', fontSize: '14px', flexShrink: '0' });

        input.focus();
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') okBtn.click();
            if (e.key === 'Escape') cancelBtn.click();
        });

        cancelBtn.onclick = () => row.remove();
        okBtn.onclick = async () => {
            const name = input.value.trim();
            if (!name) { new Notice('⚠️ 请输入名称'); return; }
            const tagValue = tagInput?.value.trim() || undefined;

            const result = createNode(this.plugin.settings.outlineNodes, type, name, parentId, tagValue);
            this.plugin.settings.outlineNodes = result.updatedNodes;
            await this.plugin.saveSettings();
            this.onComplete?.();
            row.remove();
            this.renderTree(this.contentEl.querySelector('.ebb-outline-mgmt-tree')!);
            new Notice(`✅ 已添加${typeLabel[type]}「${name}」`);
        };
    }

    showInlineEdit(rowEl: HTMLElement, node: StudyOutlineNode) {
        if (this.editingNodeId) return;
        this.editingNodeId = node.id;

        const nodes = this.plugin.settings.outlineNodes;
        const parent = node.parentId ? getNodeById(nodes, node.parentId) : null;
        const displayType: NodeType = !parent ? 'book'
            : parent.type === 'book' ? 'chapter'
            : 'section';

        const left = rowEl.querySelector('.ebb-outline-mgmt-row-left');
        if (!left) return;

        const nameSpan = left.querySelector('.ebb-outline-mgmt-name');
        if (!nameSpan) return;

        const originalText = nameSpan.textContent || '';
        nameSpan.empty();

        const inputWrap = nameSpan.createDiv();
        setCssProps(inputWrap, { display: 'flex', alignItems: 'center', gap: '4px', width: '100%' });

        const input = inputWrap.createEl('input', { type: 'text', value: originalText });
        setCssProps(input, { flex: '1', minWidth: '0', height: '22px', padding: '0 6px', background: 'var(--background-modifier-form-field)', border: '1px solid var(--interactive-accent)', borderRadius: '4px', color: 'var(--text-normal)', fontSize: 'inherit', fontWeight: 'inherit', outline: 'none' });

        let tagInput: HTMLInputElement | null = null;
        if (displayType === 'book') {
            tagInput = inputWrap.createEl('input', { type: 'text', value: node.defaultTag || '', placeholder: '默认标签' });
            setCssProps(tagInput, { width: '100px', height: '22px', padding: '0 4px', background: 'var(--background-modifier-form-field)', border: '1px solid var(--background-modifier-border)', borderRadius: '4px', color: 'var(--text-normal)', fontSize: '0.8em', outline: 'none', flexShrink: '0' });
        }

        input.focus();
        input.select();

        const finish = async () => {
            const newName = input.value.trim();
            const newTag = tagInput?.value.trim() || undefined;
            let changed = false;

            if (newName && newName !== originalText && newName !== node.name) {
                this.plugin.settings.outlineNodes = updateNodeName(this.plugin.settings.outlineNodes, node.id, newName);
                changed = true;
            }
            if (displayType === 'book' && newTag !== node.defaultTag) {
                const nIdx = this.plugin.settings.outlineNodes.findIndex(n => n.id === node.id);
                if (nIdx !== -1) {
                    this.plugin.settings.outlineNodes[nIdx] = { ...this.plugin.settings.outlineNodes[nIdx]!, defaultTag: newTag };
                    changed = true;
                }
            }
            if (changed) {
                await this.plugin.saveSettings();
                this.onComplete?.();
                this.renderTree(this.contentEl.querySelector('.ebb-outline-mgmt-tree')!);
                new Notice(`✅ 已更新`);
            } else {
                nameSpan.textContent = originalText;
            }
            this.editingNodeId = null;
        };

        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); void finish(); }
            if (e.key === 'Escape') { nameSpan.textContent = originalText; this.editingNodeId = null; }
        });
        input.addEventListener('blur', () => {
            setTimeout(() => {
                const activeEl = document.activeElement;
                if (activeEl === input || activeEl === tagInput) return;
                void finish();
            }, 150);
        });
        if (tagInput) {
            tagInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') { e.preventDefault(); void finish(); }
                if (e.key === 'Escape') { nameSpan.textContent = originalText; this.editingNodeId = null; }
            });
            tagInput.addEventListener('blur', () => {
                setTimeout(() => {
                    const activeEl = document.activeElement;
                    if (activeEl === input || activeEl === tagInput) return;
                    void finish();
                }, 150);
            });
        }
    }

    showConfirmDelete(nodeId: string, nodeName: string) {
        const existing = this.contentEl.querySelector('.ebb-confirm-delete-bar');
        if (existing) existing.remove();

        const nodes = this.plugin.settings.outlineNodes;
        const node = getNodeById(nodes, nodeId);
        if (!node) return;

        const parent = node.parentId ? getNodeById(nodes, node.parentId) : null;
        const displayType: NodeType = !parent ? 'book'
            : parent.type === 'book' ? 'chapter'
            : 'section';

        const typeLabel: Record<string, string> = { book: '书籍', chapter: '章节', section: '小节' };
        const descendantCount = node.childrenIds.length;

        const bar = this.contentEl.createDiv({ cls: 'ebb-confirm-delete-bar' });
        let msg = `确定删除${typeLabel[displayType]}「${nodeName}」？`;
        if (descendantCount > 0) msg += `（包含 ${descendantCount} 个子节点）`;
        const warnSpan = bar.createEl('span', { text: `⚠️ ${msg}` });
        setCssProps(warnSpan, { flex: '1', fontSize: '0.82em', color: '#e53935' });

        const yesBtn = bar.createEl('button', { cls: 'ebb-mgmt-del-btn', text: '确认删除' });
        const noBtn = bar.createEl('button', { text: '取消' });

        noBtn.onclick = () => bar.remove();
        yesBtn.onclick = async () => {
            try {
                const { updatedNodes } = removeNode(this.plugin.settings.outlineNodes, nodeId);
                const descendantIds = getAllDescendantIds(this.plugin.settings.outlineNodes, nodeId);
                const allRelatedNodeIds = new Set([nodeId, ...descendantIds]);
                const deletedTasks = this.plugin.settings.tasks.filter(t => allRelatedNodeIds.has(t.outlineNodeId || ''));
                this.plugin.settings.tasks = this.plugin.settings.tasks.filter(t => !allRelatedNodeIds.has(t.outlineNodeId || ''));
                this.plugin.settings.outlineNodes = updatedNodes;
                if (this.plugin.settings.expandedNodeIds) {
                    this.plugin.settings.expandedNodeIds = this.plugin.settings.expandedNodeIds.filter(id => !allRelatedNodeIds.has(id));
                }
                if (deletedTasks.length > 0) {
                    await this.plugin.pushUndo({ id: `undo-${Date.now()}`, type: 'delete_topic', description: `删除${typeLabel[displayType]}「${nodeName}」(${deletedTasks.length}个任务)`, deletedTasks, timestamp: Date.now() });
                }
                await this.plugin.saveSettings();
                this.onComplete?.();
                bar.remove();
                this.renderTree(this.contentEl.querySelector('.ebb-outline-mgmt-tree')!);
                new Notice(`🗑️ 已删除${typeLabel[displayType]}「${nodeName}」`);
            } catch (e) {
                new Notice(`❌ 删除失败: ${(e as Error).message}`);
            }
        };
    }

    renderTree(container: HTMLElement) {
        container.empty();
        const nodes = this.plugin.settings.outlineNodes;
        let books = getChildren(nodes, null);

        if (this.filterBookId !== 'all') {
            books = books.filter(b => b.id === this.filterBookId);
        }

        if (books.length === 0) {
            const msg = this.filterBookId !== 'all'
                ? '📭 该书籍已被删除，请关闭后重新选择'
                : '📭 暂无目录，点击上方按钮添加第一本书籍';
            const emptyDiv = container.createEl('div', { text: msg });
            setCssProps(emptyDiv, { padding: '20px', textAlign: 'center', color: 'var(--text-faint)', fontSize: '0.9em' });
            return;
        }

        for (const book of books) {
            this.renderNodeRow(container, book);
        }
    }

    renderNodeRow(container: HTMLElement, node: StudyOutlineNode) {
        const nodes = this.plugin.settings.outlineNodes;
        const children = getChildren(nodes, node.id);
        const hasChildren = children.length > 0;

        const parent = node.parentId ? getNodeById(nodes, node.parentId) : null;
        const displayType: NodeType = !parent ? 'book'
            : parent.type === 'book' ? 'chapter'
            : 'section';

        const depthMap: Record<NodeType, number> = { book: 0, chapter: 1, section: 2 };
        const indent = (depthMap[displayType] ?? 0) * 18;

        if (hasChildren && displayType === 'book' && !this.expandedNodes.has(node.id)) {
            this.expandedNodes.add(node.id);
        }

        const isExpanded = this.expandedNodes.has(node.id);

        const row = container.createDiv({ cls: 'ebb-outline-mgmt-row' });
        setCssProps(row, { paddingLeft: `${indent + 8}px` });

        const iconMap: Record<string, string> = { book: '📕', chapter: '📗', section: '§' };
        const typeLabel: Record<string, string> = { book: '书', chapter: '章', section: '节' };

        const left = row.createDiv({ cls: 'ebb-outline-mgmt-row-left' });

        if (hasChildren) {
            const toggleSpan = left.createEl('span', { cls: 'ebb-mgmt-toggle', text: isExpanded ? '▾' : '▸' });
            setCssProps(toggleSpan, { cursor: 'pointer', marginRight: '2px', userSelect: 'none' });
            toggleSpan.onclick = () => {
                if (isExpanded) this.expandedNodes.delete(node.id);
                else this.expandedNodes.add(node.id);
                this.renderTree(container);
            };
        } else {
            left.createEl('span', { cls: 'ebb-mgmt-toggle', text: '  ' });
            setCssProps(left.lastElementChild as HTMLElement, { marginRight: '2px' });
        }

        left.createEl('span', { text: iconMap[displayType] || '•', cls: `ebb-mgmt-type-${displayType}` });
        left.createEl('span', { text: node.name, cls: 'ebb-outline-mgmt-name' });
        left.title = buildPathString(nodes, node.id);
        left.createEl('span', { text: `(${typeLabel[displayType]})`, cls: 'ebb-outline-mgmt-type-label' });
        if (displayType === 'book') {
            const tagBadge = left.createEl('span', { text: node.defaultTag ? `🏷${node.defaultTag}` : '默认标签', cls: 'ebb-mgmt-tag-badge' });
            setCssProps(tagBadge, { fontSize: '0.7em', marginLeft: '4px', padding: '1px 5px', borderRadius: '3px', color: node.defaultTag ? 'var(--interactive-accent)' : 'var(--text-faint)', border: node.defaultTag ? undefined : '1px dashed var(--background-modifier-border)' });
        }

        const actions = row.createDiv({ cls: 'ebb-outline-mgmt-actions' });

        if (displayType === 'book') {
            const addChBtn = actions.createEl('button', { cls: 'ebb-mgmt-action-btn', text: '+章' });
            addChBtn.title = '添加章节';
            addChBtn.onclick = () => { this.showInlineInput(actions, 'chapter', node.id); };
        }
        if (displayType === 'chapter') {
            const addSecBtn = actions.createEl('button', { cls: 'ebb-mgmt-action-btn', text: '+节' });
            addSecBtn.title = '添加小节';
            addSecBtn.onclick = () => { this.showInlineInput(actions, 'section', node.id); };
        }

        const editBtn = actions.createEl('button', { cls: 'ebb-mgmt-action-btn', text: '✏️' });
        editBtn.title = '编辑名称';
        editBtn.onclick = () => this.showInlineEdit(row, node);

        if (displayType !== node.type && (displayType === 'chapter' || displayType === 'section') && node.childrenIds.length === 0) {
            const typeBtn = actions.createEl('button', { cls: 'ebb-mgmt-action-btn ebb-mgmt-fix-type', text: node.type === 'chapter' ? '→节' : '→章' });
            typeBtn.title = `类型不匹配：存为「${typeLabel[node.type]}」，应为「${typeLabel[displayType]}」。点击修复`;
            typeBtn.onclick = async () => {
                this.plugin.settings.outlineNodes = updateNodeType(this.plugin.settings.outlineNodes, node.id, displayType);
                await this.plugin.saveSettings();
                this.onComplete?.();
                this.renderTree(container);
                new Notice(`✅ 已修正为「${typeLabel[displayType]}」`);
            };
        }

        const upBtn = actions.createEl('button', { cls: 'ebb-mgmt-action-btn', text: '↑' });
        upBtn.title = '上移';
        upBtn.onclick = async () => {
            this.plugin.settings.outlineNodes = moveNode(this.plugin.settings.outlineNodes, node.id, 'up');
            await this.plugin.saveSettings();
            this.onComplete?.();
            this.renderTree(container);
        };

        const downBtn = actions.createEl('button', { cls: 'ebb-mgmt-action-btn', text: '↓' });
        downBtn.title = '下移';
        downBtn.onclick = async () => {
            this.plugin.settings.outlineNodes = moveNode(this.plugin.settings.outlineNodes, node.id, 'down');
            await this.plugin.saveSettings();
            this.onComplete?.();
            this.renderTree(container);
        };

        const delBtn = actions.createEl('button', { cls: 'ebb-mgmt-action-btn ebb-mgmt-del-btn', text: '🗑️' });
        delBtn.title = '删除（子节点一并删除）';
        delBtn.onclick = () => this.showConfirmDelete(node.id, node.name);

        if (isExpanded && children.length > 0) {
            for (const child of children) {
                this.renderNodeRow(container, child);
            }
        }
    }

    showBatchImportPanel() {
        const existing = this.contentEl.querySelector('.ebb-batch-import-panel');
        if (existing) { existing.remove(); return; }

        const panel = this.contentEl.createDiv({ cls: 'ebb-batch-import-panel' });
        panel.createEl('h3', { text: '📋 批量导入目录' });

        const helpText = panel.createEl('p', { text: '粘贴书籍目录文本，支持以下格式：\n• 缩进：每缩进 2 空格降一级\n• 编号：1.1、1.2 自动识别层级\n• Markdown 标题：# ## ### 按标题层级' });
        setCssProps(helpText, { fontSize: '0.78em', color: 'var(--text-faint)', lineHeight: '1.6', whiteSpace: 'pre-line', marginBottom: '10px' });

        const textarea = panel.createEl('textarea', { cls: 'ebb-batch-textarea', placeholder: '示例：\n中国教育史\n  第一章 绪论\n    1.1 教育史的定义\n    1.2 研究方法\n  第二章 西汉教育\n    2.1 太学制度' });
        textarea.rows = 12;
        setCssProps(textarea, { width: '100%', padding: '10px', background: 'var(--background-modifier-form-field)', border: '1px solid var(--background-modifier-border)', borderRadius: '6px', color: 'var(--text-normal)', fontSize: '0.85em', fontFamily: 'var(--font-monospace)', resize: 'vertical', outline: 'none', boxSizing: 'border-box' });

        const previewArea = panel.createDiv({ cls: 'ebb-batch-preview' });

        let parseTimer: number | null = null;
        const updatePreview = () => {
            if (parseTimer) clearTimeout(parseTimer);
            parseTimer = window.setTimeout(() => {
                const text = textarea.value.trim();
                previewArea.empty();

                if (!text) {
                    const hint = previewArea.createEl('span', { text: '在上方输入目录文本后，此处将显示预览...' });
                    setCssProps(hint, { color: 'var(--text-faint)', fontSize: '0.8em' });
                    return;
                }

                const items = parseOutlineText(text);
                if (items.length === 0) {
                    const errSpan = previewArea.createEl('span', { text: '⚠️ 未能解析出任何条目，请检查格式' });
                    setCssProps(errSpan, { color: '#e53935', fontSize: '0.82em' });
                    return;
                }

                const typeIcons: Record<string, string> = { book: '📕', chapter: '📗', section: '§' };
                const typeLabels: Record<string, string> = { book: '书', chapter: '章', section: '节' };

                for (const item of items) {
                    const nt = TYPE_BY_LEVEL[item.level] || 'section';
                    const indent = item.level * 16;
                    const row = previewArea.createDiv();
                    setCssProps(row, { padding: '3px 0', paddingLeft: `${indent + 4}px`, fontSize: '0.82em' });
                    row.createEl('span', { text: typeIcons[nt] || '•' });
                    const nameSpan = row.createEl('span', { text: ` ${item.name}` });
                    setCssProps(nameSpan, { color: 'var(--text-normal)' });
                    const labelSpan = row.createEl('span', { text: ` [${typeLabels[nt]}]` });
                    setCssProps(labelSpan, { color: 'var(--text-faint)', fontSize: '0.75em' });
                }

                const summaryDiv = previewArea.createEl('div');
                setCssProps(summaryDiv, { marginTop: '8px', paddingTop: '6px', borderTop: '1px solid var(--background-modifier-border)' });
                const summarySpan = summaryDiv.createEl('span', { text: `共解析 ${items.length} 条（${items.filter(i => i.level === 0).length} 书 / ${items.filter(i => i.level === 1).length} 章 / ${items.filter(i => i.level >= 2).length} 节）` });
                setCssProps(summarySpan, { color: 'var(--text-faint)', fontSize: '0.75em' });
            }, 300);
        };

        textarea.oninput = updatePreview;
        updatePreview();

        const optionRow = panel.createDiv({ cls: 'ebb-batch-option-row' });
        setCssProps(optionRow, { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '8px' });
        const tagLabel = optionRow.createEl('span', { text: '🏷️ 书籍默认标签:' });
        setCssProps(tagLabel, { fontSize: '0.82em', color: 'var(--text-muted)', whiteSpace: 'nowrap' });
        const batchTagInput = optionRow.createEl('input', { type: 'text', placeholder: '可选，导入后小节添加任务时自动填入' });
        setCssProps(batchTagInput, { flex: '1', height: '28px', padding: '0 8px', background: 'var(--background-modifier-form-field)', border: '1px solid var(--background-modifier-border)', borderRadius: '5px', color: 'var(--text-normal)', fontSize: '0.85em', outline: 'none' });

        const btnRow = panel.createDiv({ cls: 'ebb-batch-btns' });

        const confirmBtn = btnRow.createEl('button', { cls: 'mod-cta', text: '✅ 确认导入' });
        confirmBtn.onclick = async () => {
            const text = textarea.value.trim();
            if (!text) { new Notice('⚠️ 请先输入目录内容'); return; }
            const items = parseOutlineText(text);
            if (items.length === 0) { new Notice('⚠️ 解析失败，请检查文本格式'); return; }
            const importTag = batchTagInput.value.trim() || undefined;
            this.plugin.settings.outlineNodes = buildNodesFromParsed(items, this.plugin.settings.outlineNodes, importTag);
            await this.plugin.saveSettings();
            this.onComplete?.();
            panel.remove();
            this.renderTree(this.contentEl.querySelector('.ebb-outline-mgmt-tree')!);
            new Notice(`✅ 已导入 ${items.length} 条目录${importTag ? `（标签: ${importTag}）` : ''}`);
        };

        const cancelBtn = btnRow.createEl('button', { text: '取消' });
        cancelBtn.onclick = () => panel.remove();
    }

    onClose() {
        this.contentEl.empty();
        this.plugin.refreshAllDashboards();
    }
}
