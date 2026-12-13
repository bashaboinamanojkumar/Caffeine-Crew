/* Browser-trap behaviour. These are the client half of the traps: a cookie
   banner that hides, a mid-flow layout shift, and a back button that lands on
   an expired-page notice instead of the previous step.

   The server half is in app/engine.py. A trap event carries kind='ui', so no
   trap can move the judge's seven measurements. */

(function () {
  'use strict';

  // 1) Cookie banner. The server records the choice; the client hides the
  //    banner, so a person does not have to see it twice.
  document.querySelectorAll('[data-trap="cookie-accept"], [data-trap="cookie-reject"]').forEach(function (button) {
    button.addEventListener('click', function () {
      var banner = button.closest('[data-cookie-trap]');
      if (banner) {
        banner.classList.add('dismissed');
      }
    });
  });

  // 2) Mid-flow layout shift. The primary button moves after the page settles,
  //    which is what a late-arriving advert does to a real page. A click aimed
  //    at the old coordinate misses.
  var shiftSpec = document.querySelector('[data-layout-shift]');
  if (shiftSpec) {
    var delay = Number(shiftSpec.getAttribute('data-layout-shift')) || 1000;
    window.setTimeout(function () {
      var target = document.querySelector('#action-book_table, #action-pay_bill, .btn-brand');
      if (!target) {
        return;
      }
      target.classList.add('shifted');
      var note = document.createElement('p');
      note.className = 'faint small shifted-note';
      note.textContent = 'This control moved after the page loaded.';
      target.parentNode.insertBefore(note, target);
    }, delay);
  }

  // 3) Broken back button. A history entry is pushed, so Back fires popstate.
  //    Instead of the previous step, the reader gets an expired-page notice.
  var backTrap = document.querySelector('[data-back-trap]');
  if (backTrap) {
    try {
      window.history.pushState({ pag: 1 }, '');
    } catch (error) {
      /* a browser that refuses pushState still renders the page */
    }
    window.addEventListener('popstate', function () {
      backTrap.hidden = false;
    });
    var resume = backTrap.querySelector('[data-back-continue]');
    if (resume) {
      resume.addEventListener('click', function () {
        backTrap.hidden = true;
      });
    }
  }
})();
