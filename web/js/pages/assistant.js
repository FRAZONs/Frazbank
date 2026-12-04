(function () {
  'use strict';
  const Fraz = window.Fraz;
  const h = Fraz.ui.h;

  Fraz.pages.assistant = {
    title: 'AI Assistant',
    async render(view) {
      const copy = h('div', { class: 'assistant-intro' },
        h('span', { class: 'eyebrow' }, 'Fraz AI · grounded answers'),
        h('h2', {}, 'Ask with confidence.'),
        h('p', { class: 'muted' }, 'Explore approved bank policies or get a plain-language explanation of activity on an account you own. The assistant never initiates a transaction.'));
      const host = h('div', { class: 'fraz-chat-page-host' });
      view.append(h('section', { class: 'fraz-assistant-page' }, copy, host));
      return Fraz.chat.mount(host, { mode: 'full' });
    }
  };
})();
