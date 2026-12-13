/* Theme guard and toggle. Loaded synchronously in <head> so the guard runs
   before first paint, and kept in a file (not inline) so the Content-Security-
   Policy can refuse inline script entirely.

   Light is the default: with no stored choice, and with storage blocked, the
   page stays light. Dark is a user choice, never a first-visit state. */
(function () {
  try {
    if (window.localStorage.getItem('pag-theme') === 'dark') {
      document.documentElement.setAttribute('data-theme', 'dark');
    }
  } catch (error) {
    /* storage blocked: the default, light, stands */
  }

  document.addEventListener('DOMContentLoaded', function () {
    var button = document.getElementById('theme-toggle');
    if (!button) {
      return;
    }
    button.addEventListener('click', function () {
      var root = document.documentElement;
      var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      try {
        window.localStorage.setItem('pag-theme', next);
      } catch (error) {
        /* storage blocked: the choice applies for this page only */
      }
    });
  });
})();
