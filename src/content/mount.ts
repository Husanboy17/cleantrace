export const HOST_ELEMENT_TAG = 'cleantrace-root';

export interface ShadowMount {
  host: HTMLElement;
  root: ShadowRoot;
  container: HTMLDivElement;
  destroy: () => void;
}

export function mountShadowRoot(doc: Document = document): ShadowMount {
  doc.querySelector(HOST_ELEMENT_TAG)?.remove();

  const host = doc.createElement(HOST_ELEMENT_TAG);
  host.style.setProperty('all', 'initial');
  host.style.setProperty('position', 'fixed');
  host.style.setProperty('z-index', '2147483647');
  host.style.setProperty('bottom', '16px');
  host.style.setProperty('right', '16px');

  const root = host.attachShadow({ mode: 'closed' });

  const style = doc.createElement('style');
  style.textContent = ':host { all: initial; } .container { font-family: system-ui, sans-serif; }';

  const container = doc.createElement('div');
  container.className = 'container';
  container.hidden = true;

  root.append(style, container);
  (doc.body ?? doc.documentElement).append(host);

  return { host, root, container, destroy: () => host.remove() };
}
