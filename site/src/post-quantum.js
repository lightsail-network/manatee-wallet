// /post-quantum, "A signature, drawn to scale": one square per byte, as many
// columns as fit (the same for every block, so they compare). data-parts
// lists runs of bytes, "count:colour", drawn one after the other without a
// break. Only an illustration: the byte counts are in the text beside each
// block. Sizes are set through element.style, which the page's policy allows
// (it forbids style attributes in the HTML).
(() => {
  const all = [...document.querySelectorAll('.dots[data-parts]')];
  if (!all.length) return;
  const draw = () => {
    const box = all[0].parentElement.parentElement;
    const pitch = parseFloat(getComputedStyle(all[0]).getPropertyValue('--pitch'));
    const cols = Math.max(20, Math.min(160, Math.floor(box.clientWidth / pitch)));
    for (const el of all) {
      el.replaceChildren();
      el.style.width = `${cols * pitch}px`;
      const add = (w, h, kind) => {
        if (!w || !h) return;
        const i = document.createElement('i');
        i.className = kind;
        i.style.width = `${w * pitch}px`;
        i.style.height = `${h * pitch}px`;
        el.append(i);
      };
      let used = 0; // squares already in the row being filled
      for (const part of el.dataset.parts.split(' ')) {
        const [count, kind] = part.split(':');
        let n = Number(count);
        const head = Math.min(n, used ? cols - used : 0); // finish the row the last run left open
        add(head, 1, kind);
        n -= head;
        add(cols, Math.floor(n / cols), kind);
        add(n % cols, 1, kind);
        used = (used + head + n) % cols;
      }
    }
  };
  draw();
  addEventListener('resize', draw);
})();
