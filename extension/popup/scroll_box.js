// boxes that scroll long lists, with a thumb in place of the scrollbar of the system

// the shortest the thumb gets, in pixels, and how long it shows after the list moved
const THUMB_MIN_HEIGHT = 28;
const THUMB_SHOWN_MS = 900;

// the pixels of a line, when a wheel counts in lines
const LINE_HEIGHT = 16;

// how far the list in a scroll box and its thumb can move
function scroll_room(scroll_box) {
    const list_room = scroll_box.scrollHeight - scroll_box.clientHeight;
    const thumb_height = Math.max(
        THUMB_MIN_HEIGHT,
        (scroll_box.clientHeight * scroll_box.clientHeight) / Math.max(1, scroll_box.scrollHeight)
    );
    return { list_room, thumb_height, thumb_room: scroll_box.clientHeight - thumb_height };
}

// marks the ends of a list in a scroll box that have more to scroll to, and puts the thumb where the list is
export function update_scroll_box(scroll_box) {
    const { list_room, thumb_height, thumb_room } = scroll_room(scroll_box);
    scroll_box.classList.toggle('more_above', scroll_box.scrollTop > 0);
    scroll_box.classList.toggle('more_below', scroll_box.scrollTop < list_room - 1);
    const thumb = scroll_box.nextElementSibling;
    thumb.hidden = list_room <= 1;
    thumb.style.height = thumb_height + 'px';
    thumb.style.translate = '0 ' + (scroll_box.scrollTop / Math.max(1, list_room)) * thumb_room + 'px';
}

export function show_from_top(scroll_box) {
    scroll_box.scrollTop = 0;
    update_scroll_box(scroll_box);
}

export function connect_scroll_thumb(scroll_box) {
    const thumb = scroll_box.nextElementSibling;
    let hide_timer = null;
    let drag = null;
    // the thumb shows for a moment after the list moved, and while it is dragged
    const show_thumb = () => {
        thumb.classList.add('active');
        clearTimeout(hide_timer);
        hide_timer = setTimeout(() => thumb.classList.toggle('active', Boolean(drag)), THUMB_SHOWN_MS);
    };
    scroll_box.addEventListener('scroll', () => {
        update_scroll_box(scroll_box);
        show_thumb();
    });
    thumb.addEventListener('pointerdown', event => {
        event.preventDefault();
        thumb.setPointerCapture(event.pointerId);
        drag = { from: event.clientY, list_from: scroll_box.scrollTop };
        show_thumb();
    });
    thumb.addEventListener('pointermove', event => {
        if (drag) {
            const { list_room, thumb_room } = scroll_room(scroll_box);
            scroll_box.scrollTop = drag.list_from + ((event.clientY - drag.from) * list_room) / Math.max(1, thumb_room);
        }
    });
    for (const type of ['pointerup', 'pointercancel']) {
        thumb.addEventListener(type, () => {
            drag = null;
            show_thumb();
        });
    }
    // the thumb is next to the list, so the wheel over it is passed on
    thumb.addEventListener('wheel', event => {
        event.preventDefault();
        scroll_box.scrollTop += event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? LINE_HEIGHT : 1);
    });
}
