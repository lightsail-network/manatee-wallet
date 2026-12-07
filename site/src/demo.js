// The example payment: confirm, tap the passkey panel, see it sent. Only an
// illustration; the page reads the same without it. No passkeys are used on
// this site, ever (see _headers).
(() => {
  const confirm = document.getElementById('demo-confirm');
  const wait = document.getElementById('demo-wait');
  const done = document.querySelector('.demo-done');
  const again = document.getElementById('demo-again');
  if (!confirm || !wait || !done || !again) return;
  confirm.addEventListener('click', () => {
    confirm.hidden = true;
    wait.hidden = false;
    wait.focus({ focusVisible: false });
  });
  wait.addEventListener('click', () => {
    wait.hidden = true;
    done.hidden = false;
    again.focus();
  });
  again.addEventListener('click', () => {
    done.hidden = true;
    confirm.hidden = false;
    confirm.focus();
  });
})();
