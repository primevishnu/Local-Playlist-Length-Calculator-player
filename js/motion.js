// Only react to input. Idle animation belongs to CSS, with no frame loop.
(() => {
    const root = document.documentElement;
    const enabled = () => root.dataset.motion === 'on' && !document.hidden &&
        !document.body.classList.contains('player-open');
    const finePointer = matchMedia('(hover: hover) and (pointer: fine)');
    const surfaces = '.art-stack, .look, .recent-card, .ep-card, .speed-card, .drop, .nf-billboard';
    let target;
    let frame;
    let x, y;

    function reset() {
        cancelAnimationFrame(frame);
        frame = null;
        if (!target) return;
        for (const key of ['--pitch', '--yaw', '--shift-x', '--shift-y']) {
            target.style.removeProperty(key);
        }
        target = null;
    }

    function tilt() {
        frame = null;
        if (!enabled() || !target?.isConnected) return reset();
        const rect = target.getBoundingClientRect();
        const dx = (x - rect.left) / rect.width - .5;
        const dy = (y - rect.top) / rect.height - .5;
        target.style.setProperty('--pitch', -dy * 8 + 'deg');
        target.style.setProperty('--yaw', dx * 9 + 'deg');
        target.style.setProperty('--shift-x', dx * 12 + 'px');
        target.style.setProperty('--shift-y', dy * 9 + 'px');
    }

    document.addEventListener('pointermove', e => {
        if (!enabled() || !finePointer.matches || e.pointerType === 'touch') return;
        const surface = e.target.closest(surfaces);
        if (target !== surface) reset();
        if (!surface) return;
        target = surface;
        x = e.clientX;
        y = e.clientY;
        if (!frame) frame = requestAnimationFrame(tilt);
    }, { passive: true });
    document.addEventListener('pointerleave', reset);
    window.addEventListener('blur', reset);
    document.addEventListener('visibilitychange', reset);

    document.addEventListener('click', e => {
        if (!enabled()) return;
        const icon = e.target.closest('button, summary, .drop')?.querySelector('svg.i');
        if (icon) icon.animate({ scale: [1, .78, 1.16, 1] }, { duration: 330, easing: 'ease-out' });
    });

    // Animate the new cover independently of the picker and sticky controls.
    new MutationObserver(records => {
        reset();
        if (!enabled() || !records.some(r => r.attributeName === 'data-theme')) return;
        const cover = $(S.view === 'dashboard' ? '.nf-billboard' : '.library-cover');
        if (!cover) return;
        cover.animate([{ opacity: .55, translate: '0 8px' }, { opacity: 1, translate: 'none' }],
            { duration: 420, easing: 'ease-out' });
    }).observe(root, { attributeFilter: ['data-theme', 'data-motion'] });

    const observer = new IntersectionObserver(entries => {
        for (const entry of entries) entry.target.classList.toggle('offscreen', !entry.isIntersecting);
    });
    for (const el of $$('.library-cover, .featured-cover, .look-shelf, .features, .hero')) {
        observer.observe(el);
    }
})();
