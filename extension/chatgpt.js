/* Provider adapter. Keep selectors and route recognition here. */
(() => {
  const origin = 'https://chatgpt.com';
  const conversationId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const projectSegment = /^(g-p-[a-f0-9]{16,64})(?:-[a-z0-9-]+)?$/i;
  const messageSelector = 'main [data-message-id][data-message-author-role]';
  const clean = value => value?.trim().replace(/\s+/g, ' ').slice(0, 300) || null;

  function route(value) {
    let url;
    try { url = new URL(value, origin); } catch { return null; }
    if (url.origin !== origin || url.username || url.password) return null;
    const parts = url.pathname.split('/').filter(Boolean);
    const group = parts[0] === 'g' && /^[a-z0-9-]{3,180}$/i.test(parts[1]) ? parts[1] : null;
    const project = group?.match(projectSegment)?.[1].toLowerCase() || null;
    if (project && parts.length === 3 && parts[2] === 'project') {
      return { project, path: `/g/${group}/project` };
    }
    const offset = group ? 2 : 0;
    if (parts.length !== offset + 2 || parts[offset] !== 'c' || !conversationId.test(parts[offset + 1])) return null;
    const id = parts[offset + 1].toLowerCase();
    return { id, ...(project ? { project } : {}), path: `${group ? `/g/${group}` : ''}/c/${id}` };
  }

  function page(document, href) {
    const current = route(href);
    const anchors = document.querySelectorAll('nav a[href], aside a[href], [role="navigation"] a[href], header a[href], main a[href^="/g/g-p-"]');
    const chats = new Map();
    const projects = new Map();
    for (const anchor of anchors) {
      // Message links are user/content-authored, including on project conversations.
      if (anchor.closest('[data-message-id], [data-message-author-role], [data-testid^="conversation-turn-"]') ||
          anchor.closest('main') && (!current?.project || current.id)) continue;
      const target = route(anchor.getAttribute('href'));
      if (!target) continue;
      const title = clean(anchor.textContent) || clean(anchor.getAttribute('aria-label'));
      if (target.id) {
        if (!chats.has(target.id) || target.project) chats.set(target.id, { ...target, title });
      } else if (title) projects.set(target.project, title);
    }
    if (current?.id) {
      const link = chats.get(current.id);
      const title = link?.title || clean(document.querySelector('main h1[data-testid="conversation-title"]')?.textContent);
      chats.set(current.id, { ...link, ...current, ...(link?.project && !current.project ? { path: link.path } : {}), title });
    }
    if (current?.project && !projects.has(current.project)) projects.set(current.project, null);
    const rendered = messages(document);
    return { current, chats: [...chats.values()], projects: [...projects], messageNodes: rendered.length,
      nativeTimestamps: rendered.filter(node => timestamp(node) !== null).length,
      navigationRegions: document.querySelectorAll('nav, aside, [role="navigation"]').length };
  }

  function messages(document) {
    return [...document.querySelectorAll(messageSelector)].filter(node => ['user', 'assistant'].includes(node.dataset.messageAuthorRole));
  }

  function timestamp(node) {
    const value = node.getAttribute('data-message-created-at') || node.getAttribute('data-message-create-time');
    if (!value) return null;
    const parsed = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) * (Number(value) < 1e12 ? 1000 : 1) :
      /^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/i.test(value) ? Date.parse(value) : NaN;
    return Number.isFinite(parsed) && parsed > 0 && parsed <= 8.64e15 ? parsed : null;
  }

  function theme(document) {
    const root = document.documentElement;
    for (const value of [root.dataset.theme, root.classList.contains('dark') ? 'dark' : null,
      root.classList.contains('light') ? 'light' : null, document.defaultView.getComputedStyle(root).colorScheme]) {
      if (value === 'light' || value === 'dark') return value;
    }
    return null;
  }

  function toolbar(document) {
    const candidates = [
      ...document.querySelectorAll('#page-header'),
      ...document.querySelectorAll('header[role="banner"], body > header, main > header')
    ];
    return candidates.find(node => node.getClientRects().length && !node.closest('[hidden], [aria-hidden="true"], [inert]') &&
      document.defaultView.getComputedStyle(node).visibility === 'visible');
  }

  globalThis.ChatGPTAdapter = { origin, route, page, messages, timestamp, theme, toolbar };
})();
