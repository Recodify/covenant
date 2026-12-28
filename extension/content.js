(() => {
  const provider = globalThis.ChatGPTAdapter;
  const { formatTime } = globalThis.OrganiserFormat;
  const decorations = new Map();
  const owned = new WeakSet();
  let launcher;
  let launcherButton;
  let launcherStatus;
  let session;
  let href;
  let metadata;
  let request = 0;
  let scheduled = false;
  let error = false;

  function component(tag, css) {
    const host = document.createElement(tag);
    owned.add(host);
    const root = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    root.adoptedStyleSheets = [sheet];
    return { host, root };
  }

  function close() {
    const { opener } = session || {};
    session = null;
    launcherButton?.removeAttribute('aria-busy');
    if (opener?.isConnected) opener.focus();
    refreshMetadata();
  }

  async function open(event) {
    event?.stopPropagation();
    if (session?.href !== location.href) session = null;
    const current = session ??= { token: crypto.randomUUID(), href: location.href, opener: launcherButton };
    if (current.opening) return;
    current.opening = true;
    if (launcherStatus) launcherStatus.textContent = '';
    launcherButton?.setAttribute('aria-busy', 'true');
    try {
      const result = await chrome.runtime.sendMessage({ kind: 'open-window', token: current.token, windowId: current.windowId });
      if (session !== current) return;
      if (!result?.value) throw new Error(result?.error || 'Organiser window unavailable.');
      current.windowId = result.value;
    } catch (failure) {
      if (session !== current) return;
      console.warn('[ChatGPT Organiser] Could not open the manager window.', failure.message);
      close();
      if (launcherStatus) launcherStatus.textContent = 'Could not open Organise. Check that the extension is enabled, then reload this ChatGPT tab.';
    } finally {
      current.opening = false;
      if (session === current) launcherButton?.removeAttribute('aria-busy');
    }
  }

  function mountLauncher() {
    const toolbar = provider.toolbar(document);

    if (!launcher) {
      const { host, root } = component('span', `
        :host { display: inline-flex; align-items: center; margin-inline: 4px; flex: 0 0 auto;
          pointer-events: auto; -webkit-app-region: no-drag; }
        :host([data-placement="page"]) { position: fixed; inset-inline-end: 12px; inset-block-end: 5.5rem; z-index: 50; color: CanvasText; }
        :host([data-placement="page"]) button { background: Canvas; }
        :host([data-placement="page"]) [role="status"] { inset-block-start: auto; inset-block-end: 100%; }
        button { border: 1px solid currentColor; border-color: color-mix(in srgb, currentColor 23%, transparent);
          border-radius: 7px; background: transparent; color: inherit; font: 500 12px system-ui; padding: 5px 8px; cursor: pointer; }
        button:hover { background: color-mix(in srgb, currentColor 8%, transparent); }
        button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
        [role="status"]:not(:empty) { position: absolute; z-index: 1; inset-inline-end: 8px; inset-block-start: 100%;
          width: max-content; max-width: min(320px, 90vw); padding: 8px; border: 1px solid currentColor;
          border-radius: 7px; background: Canvas; color: CanvasText; font: 12px system-ui; }
      `);
      launcher = host;
      launcher.setAttribute('data-chatgpt-organiser-launcher', '');
      launcherButton = document.createElement('button');
      launcherButton.type = 'button';
      launcherButton.setAttribute('aria-haspopup', 'dialog');
      launcherButton.addEventListener('click', open);
      launcherStatus = document.createElement('span');
      launcherStatus.setAttribute('role', 'status');
      root.append(launcherButton, launcherStatus);
    }
    const parent = toolbar || document.body;
    const placement = toolbar ? 'header' : 'page';
    if (launcher.dataset.placement !== placement) launcher.dataset.placement = placement;
    if (launcher.parentNode !== parent) parent.append(launcher);
    const text = [metadata?.starred ? '★' : null, metadata?.state || 'Organise'].filter(Boolean).join(' ');
    if (launcherButton.textContent !== text) launcherButton.textContent = text;
    launcherButton.setAttribute('aria-label', metadata?.state ? `Organise conversations, state ${metadata.state}` : 'Organise conversations');
    launcherButton.title = error ? 'Open organiser for integration diagnostics' : 'Organise conversations';
  }

  function renderTimes() {
    const visible = new Set();
    if (provider.route(location.href)?.id && metadata?.showTimes !== false) {
      for (const node of provider.messages(document)) {
        const timestamp = provider.timestamp(node) || metadata?.times?.[node.dataset.messageId];
        if (!timestamp || typeof timestamp !== 'number') continue;
        visible.add(node);
        let stamp = decorations.get(node);
        if (!stamp) {
          const { host, root } = component('div', `
            :host { display: block; margin: 2px 0 6px; }
            time { display: block; opacity: .68; font: 11px/1.4 system-ui; }
            time[data-user] { text-align: end; }
          `);
          const time = document.createElement('time');
          if (node.dataset.messageAuthorRole === 'user') time.dataset.user = '';
          root.append(time);
          stamp = { host, time };
          decorations.set(node, stamp);
        }
        const iso = new Date(timestamp).toISOString();
        const text = formatTime(timestamp, metadata?.time || 'local');
        if (stamp.time.textContent !== text) stamp.time.textContent = text;
        stamp.time.dateTime = iso;
        stamp.time.title = formatTime(timestamp, 'local');
        if (node.nextSibling !== stamp.host) node.after(stamp.host);
      }
    }
    for (const [node, stamp] of decorations) {
      if (!visible.has(node)) {
        stamp.host.remove();
        decorations.delete(node);
      }
    }
  }

  function refresh() {
    scheduled = false;
    if (href !== location.href) {
      href = location.href;
      metadata = null;
      if (session && session.href !== href) close();
      else refreshMetadata();
    }
    mountLauncher();
    renderTimes();
  }

  async function refreshMetadata() {
    const version = ++request;
    try {
      const response = await chrome.runtime.sendMessage({ kind: 'decoration', href: location.href });
      if (version !== request) return;
      if (response?.error) throw new Error(response.error);
      metadata = response?.value ?? null;
      error = false;
    } catch {
      if (version !== request) return;
      error = true;
    }
    schedule();
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(refresh, 75);
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (message.kind === 'open') { open(); reply(true); return false; }
    if (!session || message.token !== session.token || session.href !== location.href) return false;
    if (message.kind === 'context') {
      reply(message.snapshot ? {
        ...provider.page(document, location.href),
        nativeLauncher: launcher?.dataset.placement,
        theme: provider.theme(document),
        decorationError: error,
        displayedTimestamps: decorations.size
      } : true);
    }
    if (message.kind === 'close') { reply(true); close(); }
    return false;
  });

  const observer = new MutationObserver(records => {
    if (records.some(record => record.type !== 'childList' ||
      Array.from(record.removedNodes).includes(launcher) ||
      [...record.addedNodes, ...record.removedNodes].some(node => !owned.has(node)))) schedule();
  });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['href', 'id', 'hidden', 'aria-hidden', 'inert', 'data-testid', 'data-message-id', 'data-message-author-role', 'data-message-created-at', 'data-message-create-time'] });
  window.navigation?.addEventListener('currententrychange', schedule);
  window.addEventListener('popstate', schedule);
  window.addEventListener('resize', schedule);
  window.addEventListener('focus', refreshMetadata);
  setInterval(() => {
    if (href !== location.href || metadata?.time === 'relative') schedule();
  }, 15000);
  refresh();
})();
