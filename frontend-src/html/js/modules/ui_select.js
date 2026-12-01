// 通用下拉组件：把原生 <select> 换成可控样式的列表。
//
// 原生 select 的弹层由系统绘制，圆角、悬停色、选中态都改不动，所以这里保留 <select>
// 作为"值容器"（隐藏起来），在旁边渲染自己的触发器和列表。这样：
//   - 业务代码继续读 select.value、继续听 change 事件，不用改；
//   - 样式完全由页面控制。

function buildTrigger(select) {
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'ui-select-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');

    const label = document.createElement('span');
    label.className = 'ui-select-label';
    label.textContent = '';

    const caret = document.createElement('iconify-icon');
    caret.setAttribute('icon', 'mdi:chevron-down');
    caret.setAttribute('width', '18');
    caret.setAttribute('height', '18');
    caret.className = 'ui-select-caret';

    trigger.append(label, caret);
    return trigger;
}

function buildMenu() {
    const menu = document.createElement('div');
    menu.className = 'ui-select-menu';
    menu.setAttribute('role', 'listbox');
    menu.hidden = true;
    return menu;
}

/**
 * 把一个原生 select 升级成自定义下拉。
 * @param {HTMLSelectElement} select
 * @returns {boolean} 是否完成升级
 */
export function enhanceSelect(select) {
    if (!select || select.dataset.uiSelect === '1') return false;
    if (!select.parentElement) return false;

    select.dataset.uiSelect = '1';
    select.classList.add('ui-select-native');

    const trigger = buildTrigger(select);
    const menu = buildMenu();
    select.parentElement.append(trigger, menu);

    let activeIndex = -1;

    const options = () => Array.from(select.options);

    const syncLabel = () => {
        const option = select.options[select.selectedIndex];
        const label = trigger.querySelector('.ui-select-label');
        if (!label) return;
        const text = option ? option.textContent.trim() : '';
        label.textContent = text || '请选择';
        label.classList.toggle('is-placeholder', !select.value);
        trigger.title = text;
    };

    const isOpen = () => !menu.hidden;

    const render = () => {
        menu.innerHTML = '';
        options().forEach((option, index) => {
            const item = document.createElement('div');
            item.className = 'ui-select-option';
            item.setAttribute('role', 'option');
            const isSelected = option.selected;
            item.classList.toggle('is-selected', isSelected);
            item.setAttribute('aria-selected', String(isSelected));

            const text = document.createElement('span');
            text.className = 'ui-select-option-text';
            text.textContent = option.textContent.trim();

            const check = document.createElement('iconify-icon');
            check.setAttribute('icon', 'mdi:check');
            check.setAttribute('width', '16');
            check.setAttribute('height', '16');
            check.className = 'ui-select-check';

            item.append(text, check);
            item.addEventListener('click', () => {
                choose(index);
                close();
            });
            menu.appendChild(item);
        });
    };

    const setActive = (index) => {
        const items = Array.from(menu.querySelectorAll('.ui-select-option'));
        items.forEach((item) => item.classList.remove('is-active'));
        if (index >= 0 && items[index]) {
            items[index].classList.add('is-active');
            items[index].scrollIntoView({ block: 'nearest' });
        }
        activeIndex = index;
    };

    const open = () => {
        render();
        menu.hidden = false;
        trigger.classList.add('is-open');
        trigger.setAttribute('aria-expanded', 'true');
        // select 为空（占位项）时不预高亮，避免看起来像已选中
        setActive(select.value ? select.selectedIndex : -1);
    };

    const close = () => {
        menu.hidden = true;
        trigger.classList.remove('is-open');
        trigger.setAttribute('aria-expanded', 'false');
        setActive(-1);
    };

    const choose = (index) => {
        const option = options()[index];
        if (!option) return;
        select.selectedIndex = index;
        syncLabel();
        // 让原有依赖 change 事件的逻辑照常工作
        select.dispatchEvent(new Event('change', { bubbles: true }));
    };

    trigger.addEventListener('click', () => {
        if (isOpen()) close();
        else open();
    });

    trigger.addEventListener('keydown', (event) => {
        const items = options();
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!isOpen()) {
                open();
                return;
            }
            const delta = event.key === 'ArrowDown' ? 1 : -1;
            setActive(Math.min(items.length - 1, Math.max(0, activeIndex + delta)));
        } else if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            if (!isOpen()) {
                open();
                return;
            }
            if (activeIndex >= 0) {
                choose(activeIndex);
                close();
            }
        } else if (event.key === 'Escape') {
            close();
        }
    });

    document.addEventListener('click', (event) => {
        if (!isOpen()) return;
        if (!event.target.closest('.ui-select-trigger') && !event.target.closest('.ui-select-menu')) {
            close();
        }
    });

    // 原生 select 被程序化修改（比如重置表单）时同步显示
    select.addEventListener('change', syncLabel);

    syncLabel();
    return true;
}

/** 给容器下所有 select 一起升级（可排除某些 id）。 */
export function enhanceAllSelects(root = document, excludeIds = []) {
    root.querySelectorAll('select').forEach((select) => {
        if (select.id && excludeIds.includes(select.id)) return;
        enhanceSelect(select);
    });
}
