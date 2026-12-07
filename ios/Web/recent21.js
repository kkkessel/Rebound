'use strict';

// The 2.0 native shell persists up to ten signal dictionaries in NSUserDefaults.
// Keep the display marker only on the copy sent to that store.
const ReboundRecent21 = (() => {
  const hidden = new Set();
  let openId = null;
  let opened = null;
  let nextControlId = 0;

  function restore(items) {
    return items.map(signal => {
      if (!signal || !Object.prototype.hasOwnProperty.call(signal, 'recentHiddenV21')) return signal;
      if (signal.recentHiddenV21 === true && typeof signal.id === 'string') hidden.add(signal.id);
      const clean = {...signal};
      delete clean.recentHiddenV21;
      return clean;
    });
  }

  function serialize(items) {
    return items.map(s => hidden.has(s.id) ? {...s, recentHiddenV21: true} : s);
  }

  function show(control) {
    if (opened) {
      opened.wrap.classList.remove('recentRevealed');
      opened.remove.hidden = true;
      opened.more.setAttribute('aria-expanded', 'false');
    }
    opened = control;
    openId = control ? control.id : null;
    if (control) {
      control.wrap.classList.add('recentRevealed');
      control.remove.hidden = false;
      control.more.setAttribute('aria-expanded', 'true');
    }
  }

  function decorate(details, label, save, redraw) {
    const id = details.dataset.id;
    const summary = details.querySelector('summary');
    const wrap = document.createElement('div');
    wrap.className = 'recentRow' + (details.classList.contains('journalLead') ? ' recentFirst' : '');
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'recentMore';
    more.textContent = '⋯';
    more.setAttribute('aria-label', 'Действия с записью ' + label);
    more.setAttribute('aria-expanded', 'false');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'recentDelete';
    remove.textContent = 'Удалить';
    remove.hidden = true;
    remove.id = 'recentDelete-' + (++nextControlId);
    remove.setAttribute('aria-label', 'Удалить ' + label);
    more.setAttribute('aria-controls', remove.id);
    wrap.append(details, more, remove);
    const control = {id, wrap, more, remove};
    more.addEventListener('click', () => {
      const wasOpen = opened === control;
      show(wasOpen ? null : control);
      if (!wasOpen) remove.focus({preventScroll: true});
    });
    wrap.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || opened !== control) return;
      show(null);
      more.focus({preventScroll: true});
    });

    let swipe = null;
    let skipClick = false;
    summary.addEventListener('pointerdown', e => {
      skipClick = false;
      swipe = e.isPrimary && e.pointerType !== 'mouse' ? {id:e.pointerId, x:e.clientX, y:e.clientY} : null;
    });
    summary.addEventListener('pointermove', e => {
      if (!swipe || e.pointerId !== swipe.id) return;
      const dx = Math.abs(e.clientX - swipe.x), dy = Math.abs(e.clientY - swipe.y);
      if (dy >= 10 && dy >= dx) swipe = null;
    });
    summary.addEventListener('pointercancel', () => { swipe = null; });
    summary.addEventListener('pointerup', e => {
      const start = swipe;
      swipe = null;
      if (!start || e.pointerId !== start.id) return;
      const dx = e.clientX - start.x, dy = Math.abs(e.clientY - start.y);
      if (Math.abs(dx) < 44 || Math.abs(dx) <= 1.4 * dy) return;
      show(dx < 0 ? control : null);
      skipClick = true;
    });
    summary.addEventListener('click', e => {
      if (skipClick && e.detail) { e.preventDefault(); skipClick = false; }
      else if (opened) show(null);
    });

    function dismiss(keyboard) {
      if (opened !== control || hidden.has(id)) return;
      const controls = [...document.querySelectorAll('#journal .recentMore')];
      const index = controls.indexOf(more);
      hidden.add(id);
      try { save(); }
      catch (_) {
        hidden.delete(id);
        let error = wrap.querySelector('[role=status]');
        if (!error) {
          error = document.createElement('p');
          error.setAttribute('role','status');
          wrap.append(error);
        }
        error.textContent = 'Не удалось передать удаление в хранилище. Попробуйте ещё раз.';
        return;
      }
      show(null);
      redraw();
      if (keyboard) {
        const next = [...document.querySelectorAll('#journal .recentMore')];
        const focus = next[Math.min(index, next.length - 1)] || document.getElementById('journal');
        if (!next.length) focus.tabIndex = -1;
        focus.focus({preventScroll:true});
      }
    }
    remove.addEventListener('click', e => dismiss(e.detail === 0));
    // The first touch after a swipe may deliver touchend without compatibility click.
    let tap = null;
    const near = t => tap && t.identifier === tap.id && Math.hypot(t.clientX-tap.x, t.clientY-tap.y)<9;
    remove.addEventListener('touchstart', e => {
      const t = e.touches[0];
      tap = e.touches.length === 1 ? {x:t.clientX, y:t.clientY, id:t.identifier} : null;
    }, {passive:true});
    remove.addEventListener('touchmove', e => {
      if (e.touches.length !== 1 || !near(e.touches[0])) tap = null;
    }, {passive:true});
    for (const name of ['pointercancel','touchcancel']) remove.addEventListener(name, () => {tap = null;});
    remove.addEventListener('touchend', e => {
      const t = e.changedTouches[0];
      const confirmed = !e.touches.length && t && near(t) && remove.contains(document.elementFromPoint(t.clientX,t.clientY));
      tap = null;
      if (e.cancelable) { e.preventDefault(); if (confirmed) dismiss(false); }
    }, {passive:false});
    if (openId === id) show(control);
    return wrap;
  }
  return {restore, serialize, visible: s => !hidden.has(s.id), decorate};
})();
