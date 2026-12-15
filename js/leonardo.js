// One sequence supplies the cascading sheets, gallery and playlist artwork.
const leonardo = (() => {
    const works = [
        ['gioconda', 'Mona Lisa', 'Portrait'],
        ['woman', 'La Scapigliata', 'Painting'],
        ['supper', 'The Last Supper', 'Mural'],
        ['ermine', 'Lady with an Ermine', 'Portrait'],
        ['annunciation', 'Annunciation', 'Painting'],
        ['rocks', 'Virgin of the Rocks', 'Painting'],
        ['hands', 'Study of Arms and Hands', 'Drawing'],
        ['shoulder', 'Anatomical Studies of the Shoulder', 'Anatomy'],
        ['horse', 'Study for an Equestrian Monument', 'Sculpture study'],
        ['plants', 'Star of Bethlehem and Other Plants', 'Botany'],
        ['water', 'Studies of Water (detail)', 'Water'],
        ['codex', 'Codex Leicester', 'Notebook'],
        ['imola', 'Map of Imola', 'Cartography'],
        ['church', 'Study of a Central Church', 'Architecture'],
        ['flight', 'Design for a Flying Machine', 'Flight'],
        ['rotor', 'Aerial Screw', 'Engineering'],
        ['portrait', 'Portrait of a Man in Red Chalk', 'Drawing']
    ];
    const delay = 6000;
    const wrap = index => (index + works.length) % works.length;
    const src = index => 'jpg/' + works[wrap(index)][0] + '.jpg';
    const root = document.documentElement;
    const gallery = $('#art-gallery');
    const strip = $('#gallery-strip');
    const picture = $('#gallery-image');
    const showcase = $('#art-showcase');
    const stack = $('#gallery-cover');
    const deck = $('.art-deck');
    let current = 0;
    let visible = false;
    let paused = store.get('pa:artPaused', false);
    let timer;
    let progress;
    const motionOn = () => root.dataset.motion === 'on';
    const active = () => root.dataset.theme === 'leonardo' && !document.hidden &&
        !document.body.classList.contains('player-open') && !$('.modal.show');

    // Adjacent works keep their DOM nodes so the right sheet can become the
    // center sheet and then fall away on the left, even on a quick reversal.
    function renderDeck() {
        const remaining = new Set(deck.children);
        for (const slot of [0, -1, 1, -2, 2, -3, 3]) {
            const index = wrap(current + slot);
            let sheet = deck.querySelector('[data-work="' + index + '"]');
            if (!sheet) {
                sheet = document.createElement('span');
                sheet.className = 'art-sheet';
                sheet.dataset.work = index;
                const image = new Image();
                image.alt = '';
                image.draggable = false;
                image.decoding = 'async';
                image.fetchPriority = slot === 0 ? 'high' : 'low';
                image.onload = () => {
                    const ratio = image.naturalWidth / image.naturalHeight;
                    if (ratio > 1.12) {
                        sheet.classList.add('landscape');
                        sheet.style.setProperty('--ratio', ratio);
                    }
                };
                image.src = src(index);
                sheet.append(image);
                deck.append(sheet);
            }
            remaining.delete(sheet);
            sheet.dataset.slot = slot;
        }
        for (const sheet of remaining) sheet.remove();
        $('#art-title').textContent = works[current][1];
        stack.setAttribute('aria-label', 'View ' + works[current][1] + ' in the Leonardo da Vinci gallery');
    }

    function renderGallery() {
        const [, title, category] = works[current];
        picture.src = src(current);
        picture.alt = title;
        $('#gallery-work').textContent = title;
        $('#gallery-index').textContent = `${current + 1} / ${works.length} · ${category}`;
        strip.querySelector('[aria-current]')?.removeAttribute('aria-current');
        const selected = strip.children[current];
        selected.setAttribute('aria-current', 'true');
        selected.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        if (motionOn()) {
            picture.getAnimations().forEach(a => a.cancel());
            picture.animate([{opacity: .3, transform: 'translateY(-10px)'}, {opacity: 1, transform: 'none'}],
                { duration: 480, easing: 'ease-out' });
        }
    }

    function scheduleSlide() {
        clearTimeout(timer);
        progress?.cancel();
        const playing = motionOn() && !paused;
        for (const button of $$('[data-art-toggle]')) {
            button.hidden = !motionOn();
            button.title = playing ? 'Pause slideshow' : 'Play slideshow';
            button.setAttribute('aria-label', button.title);
            $('use', button).setAttribute('href', playing ? '#i-pause' : '#i-play');
        }
        $('#gallery-index').parentElement.setAttribute('aria-live', playing ? 'off' : 'polite');
        if (!playing || !active() || gesture || !(visible || gallery.open)) return;
        const line = gallery.open ? $('.gallery-timer') : $('.art-timer');
        progress = line.animate([{transform: 'scaleX(0)'}, {transform: 'scaleX(1)'}], delay);
        timer = setTimeout(() => {
            if (active() && (gallery.open || visible)) showWork(current + 1);
        }, delay);
    }

    function showWork(index) {
        current = wrap(index);
        if (gallery.open) renderGallery();
        else renderDeck();
        scheduleSlide();
    }

    function openGallery() {
        if (!strip.children.length) {
            works.forEach(([, title], index) => {
                const button = document.createElement('button');
                button.title = title;
                const image = new Image();
                image.alt = title;
                image.src = src(index);
                button.append(image);
                button.addEventListener('click', () => showWork(index));
                strip.append(button);
            });
        }
        gallery.showModal();
        showWork(current);
    }

    for (const button of $$('[data-art-step]')) {
        button.addEventListener('click', () => showWork(current + Number(button.dataset.artStep)));
    }
    for (const button of $$('[data-art-toggle]')) {
        button.addEventListener('click', () => {
            paused = !paused;
            store.set('pa:artPaused', paused);
            scheduleSlide();
        });
    }
    for (const button of $$('#gallery-launcher, #art-expand')) {
        button.addEventListener('click', openGallery);
    }
    // Horizontal drags turn the deck. Leave vertical touch gestures to page scrolling.
    let gesture = null;
    let dragged = false;
    stack.addEventListener('pointerdown', e => {
        if (e.button !== 0 || !e.isPrimary) return;
        gesture = { id: e.pointerId, x: e.clientX, y: e.clientY };
        dragged = false;
        clearTimeout(timer);
        progress?.pause();
    });
    stack.addEventListener('pointermove', e => {
        if (e.pointerId !== gesture?.id) return;
        const delta = e.clientX - gesture.x;
        if (!dragged) {
            if (Math.abs(delta) < 8 || Math.abs(delta) < Math.abs(e.clientY - gesture.y)) return;
            dragged = true;
            stack.setPointerCapture(e.pointerId);
            stack.classList.add('dragging');
        }
        const turn = clamp(delta / stack.clientWidth, -.35, .35);
        stack.style.setProperty('--turn', turn * 48 + 'deg');
        stack.style.setProperty('--pull', turn * 28 + '%');
    });
    function endGesture(e) {
        if (e.pointerId !== gesture?.id) return;
        const delta = e.clientX - gesture.x;
        gesture = null;
        stack.classList.remove('dragging');
        stack.style.removeProperty('--turn');
        stack.style.removeProperty('--pull');
        if (dragged && e.type === 'pointerup' && Math.abs(delta) >= 28) {
            showWork(current - Math.sign(delta));
        } else scheduleSlide();
    }
    window.addEventListener('pointerup', endGesture);
    window.addEventListener('pointercancel', endGesture);
    stack.addEventListener('click', e => {
        if (dragged && e.detail) return;
        const slot = Number(e.target.closest('.art-sheet')?.dataset.slot);
        if (slot) showWork(current + slot);
        else openGallery();
    });
    stack.addEventListener('keydown', e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        showWork(current + (e.key === 'ArrowRight' ? 1 : -1));
    });
    $('#gallery-close').addEventListener('click', () => gallery.close());
    gallery.addEventListener('close', () => showWork(current));
    gallery.addEventListener('keydown', e => {
        // Keep the app's playlist and playback shortcuts out of the gallery.
        e.stopPropagation();
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        showWork(current + (e.key === 'ArrowRight' ? 1 : -1));
        if (strip.contains(e.target)) strip.children[current].focus();
    });
    gallery.addEventListener('click', e => {
        if (e.target !== gallery) return;
        const bounds = gallery.getBoundingClientRect();
        if (e.clientX < bounds.left || e.clientX > bounds.right ||
            e.clientY < bounds.top || e.clientY > bounds.bottom) gallery.close();
    });

    new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting;
        scheduleSlide();
    }).observe(showcase);
    const lifecycle = new MutationObserver(() => {
        if (active() && !deck.children.length) renderDeck();
        scheduleSlide();
    });
    lifecycle.observe(root, { attributeFilter: ['data-theme', 'data-motion'] });
    for (const el of [document.body, ...$$('.modal')]) {
        lifecycle.observe(el, { attributeFilter: ['class'] });
    }
    document.addEventListener('visibilitychange', scheduleSlide);

    return {
        // Custom-property URLs resolve against the stylesheet consuming them.
        poster: index => esc('url("' + new URL(src(index), document.baseURI).href + '")'),
        setView(view) {
            const host = view === 'dashboard' ? $('.featured-cover') : $('.library-cover');
            if (showcase.parentElement !== host) host.append(showcase);
            if (active() && !deck.children.length) renderDeck();
            scheduleSlide();
        }
    };
})();
