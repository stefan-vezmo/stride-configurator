/**
 * Demo-only bag: size picker + slide-in mini cart.
 * Nothing is stored or sent anywhere; the cart lives in memory for this page view.
 * There is no checkout: the button only explains that the store is a demo.
 */

export const PRICE = 149; // € (demo)
export const SIZES = [39, 40, 41, 42, 43, 44, 45, 46];
const MAX_QTY = 10;
const euro = (n) => `€${n.toLocaleString('en-US')}`;

/** Size pills: a radio group with roving tabindex (arrow keys, Home/End), like the colourways. */
export function initSizes(group, onChange) {
  let selected = null;
  group.innerHTML = '';
  const buttons = SIZES.map((size, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'size';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', 'false');
    b.tabIndex = i === 0 ? 0 : -1;
    b.textContent = String(size);
    b.setAttribute('aria-label', `EU ${size}`);
    b.addEventListener('click', () => select(i));
    group.appendChild(b);
    return b;
  });

  function select(i, focus = false) {
    selected = SIZES[i];
    buttons.forEach((b, j) => {
      b.setAttribute('aria-checked', String(j === i));
      b.tabIndex = j === i ? 0 : -1;
    });
    if (focus) buttons[i].focus();
    onChange(selected);
  }

  group.addEventListener('keydown', (e) => {
    const n = buttons.length;
    const cur = Math.max(0, buttons.indexOf(document.activeElement));
    const map = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    if (e.key in map) {
      e.preventDefault();
      select((cur + map[e.key] + n) % n, true);
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      select(e.key === 'Home' ? 0 : n - 1, true);
    }
  });

  return { get: () => selected };
}

/**
 * Slide-in mini cart in a modal <dialog>: focus is trapped while open, Escape and the scrim close it,
 * and focus returns to whatever opened it.
 * @param {{ dialog: HTMLDialogElement, bagButton: HTMLButtonElement, countEl: HTMLElement, motion: () => boolean }} o
 */
export function createCart({ dialog, bagButton, countEl, motion }) {
  const list = dialog.querySelector('.cart-lines');
  const empty = dialog.querySelector('.cart-empty');
  const foot = dialog.querySelector('.cart-foot');
  const subtotalEl = dialog.querySelector('.cart-subtotal-value');
  const checkout = dialog.querySelector('.cart-checkout');
  const note = dialog.querySelector('.cart-note');
  const closeBtn = dialog.querySelector('.cart-close');
  /** @type {{ key: string, variant: string, size: number, thumb: string, bg: string, qty: number }[]} */
  const lines = [];
  let closing = 0;

  function render() {
    const count = lines.reduce((s, l) => s + l.qty, 0);
    const total = lines.reduce((s, l) => s + l.qty * PRICE, 0);
    countEl.textContent = String(count);
    countEl.hidden = count === 0;
    bagButton.setAttribute('aria-label', count ? `Bag, ${count} item${count === 1 ? '' : 's'} (demo)` : 'Bag, empty (demo)');
    empty.hidden = lines.length > 0;
    foot.hidden = lines.length === 0;
    subtotalEl.textContent = euro(total);

    list.innerHTML = '';
    for (const l of lines) {
      const name = `${l.variant}, EU ${l.size}`;
      const li = document.createElement('li');
      li.className = 'cart-line';
      li.dataset.key = l.key;
      li.innerHTML = `
        <span class="cart-thumb" style="background-image:${l.bg}"><img src="${l.thumb}" alt="" width="640" height="420" /></span>
        <div class="cart-info">
          <p class="cart-name">Stride Runner 01</p>
          <p class="cart-meta">${l.variant} · EU ${l.size}</p>
          <p class="cart-price">${euro(PRICE)} <span class="tag">Demo</span></p>
          <div class="cart-row">
            <div class="qty" role="group" aria-label="Quantity, ${name}">
              <button type="button" class="qty-btn" data-act="dec" aria-label="Decrease quantity"${l.qty <= 1 ? ' disabled' : ''}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h12" /></svg>
              </button>
              <output class="qty-value" aria-live="polite">${l.qty}</output>
              <button type="button" class="qty-btn" data-act="inc" aria-label="Increase quantity"${l.qty >= MAX_QTY ? ' disabled' : ''}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h12M12 6v12" /></svg>
              </button>
            </div>
            <button type="button" class="cart-remove" data-act="remove" aria-label="Remove ${name}">Remove</button>
          </div>
        </div>`;
      list.appendChild(li);
    }
  }

  list.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const li = btn.closest('.cart-line');
    const i = lines.findIndex((l) => l.key === li.dataset.key);
    if (i < 0) return;
    const act = btn.dataset.act;
    if (act === 'inc') lines[i].qty = Math.min(MAX_QTY, lines[i].qty + 1);
    if (act === 'dec') lines[i].qty = Math.max(1, lines[i].qty - 1);
    if (act === 'remove') lines.splice(i, 1);
    note.textContent = '';
    render();
    // Keep keyboard focus in a sensible place after the list is re-rendered.
    if (act === 'remove') {
      const next = list.querySelectorAll('.cart-remove')[Math.min(i, lines.length - 1)];
      (next ?? closeBtn).focus();
    } else {
      const row = list.querySelector(`.cart-line[data-key="${CSS.escape(li.dataset.key)}"]`);
      const same = row.querySelector(`[data-act="${act}"]`);
      const other = row.querySelector(`[data-act="${act === 'inc' ? 'dec' : 'inc'}"]`);
      (same.disabled ? other : same).focus();
    }
  });

  checkout.addEventListener('click', () => {
    note.textContent = '';
    // Re-set on the next frame so screen readers announce it again on repeated clicks.
    requestAnimationFrame(() => (note.textContent = 'Demo store – checkout not active'));
  });

  function open() {
    clearTimeout(closing);
    note.textContent = '';
    if (!dialog.open) {
      dialog.showModal();
      document.documentElement.classList.add('cart-lock');
    }
    closeBtn.focus();
    requestAnimationFrame(() => dialog.classList.add('is-open'));
  }

  function close() {
    if (!dialog.open) return;
    dialog.classList.remove('is-open');
    clearTimeout(closing);
    closing = setTimeout(() => {
      dialog.close();
      document.documentElement.classList.remove('cart-lock');
    }, motion() ? 320 : 0);
  }

  // Escape: animate out instead of the dialog's instant close.
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });
  dialog.addEventListener('click', (e) => {
    if (e.target.closest('[data-cart-close]')) close();
  });
  bagButton.addEventListener('click', open);
  render();

  return {
    /** Add one pair (same colourway + size → quantity + 1) and open the bag. */
    add({ variant, size, thumb, bg }) {
      const key = `${variant}|${size}`;
      const line = lines.find((l) => l.key === key);
      if (line) line.qty = Math.min(MAX_QTY, line.qty + 1);
      else lines.push({ key, variant, size, thumb, bg, qty: 1 });
      render();
      open();
    },
    open,
    close,
  };
}
