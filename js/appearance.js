// This small script runs before styles load. Appearance belongs to the current
// browser, independent of which library or storage driver is connected.
(() => {
    const key = 'pa:appearance';
    const themes = [
        ['leonardo', 'Leonardo', 'Art & invention'],
        ['sistine', 'Sistine', 'Renaissance'],
        ['orbit', 'Orbit', 'Celestial night'],
        ['afterglow', 'Afterglow', 'Cinematic dark'],
        ['folio', 'Folio', 'Paper & ink'],
        ['signal', 'Signal', 'Compact dark'],
        ['pearl', 'Pearl', 'Classic light']
    ];
    const root = document.documentElement;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let initial;
    let motion;
    try {
        initial = localStorage.getItem(key);
        motion = localStorage.getItem('pa:motion');
    } catch {
        // The picker still works for this visit when browser storage is disabled.
    }
    root.dataset.theme = themes.some(([id]) => id === initial) ? initial : themes[0][0];
    function syncMotion() {
        root.dataset.motion = motion ?? (reduced.matches ? 'off' : 'on');
        const toggle = document.getElementById('motion-enabled');
        if (toggle) toggle.checked = root.dataset.motion === 'on';
    }
    syncMotion();
    reduced.addEventListener('change', syncMotion);

    document.addEventListener('DOMContentLoaded', () => {
        const picker = document.getElementById('appearance');
        const trigger = picker.querySelector('summary');
        syncMotion();
        document.getElementById('motion-enabled').addEventListener('change', e => {
            motion = e.target.checked ? 'on' : 'off';
            syncMotion();
            try {
                localStorage.setItem('pa:motion', motion);
            } catch {
                toast('Motion changed for this visit only.', 'warn');
            }
        });
        const groups = document.querySelectorAll('.looks');
        const sync = () => {
            for (const group of groups) {
                for (const input of group.querySelectorAll('input')) {
                    input.checked = input.value === root.dataset.theme;
                }
            }
        };
        for (const group of groups) {
            if (!group.children.length) {
                group.innerHTML = themes.map(([id, name, detail]) => `
                    <label class="look" data-look="${id}">
                        <input type="radio" name="${group.id}" value="${id}">
                        <span class="look-art" aria-hidden="true"></span>
                        <span class="look-name">${name}<small>${detail}</small></span>
                        <span class="look-check"><svg class="i"><use href="#i-check"/></svg></span>
                    </label>`).join('');
            }
            group.addEventListener('change', e => {
                const theme = e.target.value;
                root.dataset.theme = theme;
                sync();
                try {
                    localStorage.setItem(key, theme);
                } catch {
                    toast('Appearance changed for this visit only.', 'warn');
                }
                // Typography and tab spacing differ between layouts.
                requestAnimationFrame(moveInk);
            });
        }
        sync();

        // Leave the picker open for side-by-side comparisons and arrow-key navigation.
        function dismiss(e) {
            if (picker.open && !picker.contains(e.target)) picker.open = false;
        }
        document.addEventListener('pointerdown', dismiss);
        document.addEventListener('focusin', dismiss);
        picker.addEventListener('keydown', e => {
            if (e.key === 'Escape' && picker.open) {
                e.stopPropagation();
                picker.open = false;
                trigger.focus();
            }
        });
    });
})();
