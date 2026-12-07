// manateewallet.com/ only: a browser whose first language is Chinese goes to
// /zh/. Loaded in <head>, before anything is drawn. /zh/ never sends anyone
// back, so the Chinese page stays reachable (and indexable) for everyone.
(() => {
  const first = (navigator.languages && navigator.languages[0]) || navigator.language || '';
  if (first.toLowerCase().startsWith('zh')) location.replace('/zh/');
})();
