type Child = Node | string | null | undefined | false;
type Attrs = Record<string, string | boolean | ((event: Event) => void)>;

/** Small DOM builder so fixtures never need innerHTML. */
export function h(tag: string, attrs: Attrs = {}, ...children: Child[]): HTMLElement {
  const isSvg = tag === 'svg';
  const el = isSvg ? (document.createElementNS('http://www.w3.org/2000/svg', 'svg') as unknown as HTMLElement) : document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (typeof value === 'function') el.addEventListener(key.replace(/^on/, '').toLowerCase(), value);
    else if (value === true) el.setAttribute(key, '');
    else if (value !== false) el.setAttribute(key, value);
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    el.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return el;
}

export function mount(...nodes: Node[]): void {
  document.body.replaceChildren(...nodes);
}

export function fakeLocation(pathname: string): { href: string; pathname: string; go: (path: string) => void } {
  const loc = {
    href: `https://www.instagram.com${pathname}`,
    pathname,
    go(path: string) {
      loc.pathname = path;
      loc.href = `https://www.instagram.com${path}`;
    },
  };
  return loc;
}

export function dialog(text: string, ...buttons: Array<[string, () => void]>): HTMLElement {
  const box = h('div', { role: 'dialog' }, h('p', {}, text));
  for (const [label, handler] of buttons) {
    box.append(
      h('button', {
        onclick: () => {
          box.remove();
          handler();
        },
      }, label),
    );
  }
  return box;
}
