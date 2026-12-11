// The maintenance page (Maintenance Mode). Neutral wording: no greeting of any kind, no countdown, no promises beyond
// the expected return time an administrator entered.
import { h, icon } from './ui.js';

export function maintenancePage(m = {}, { onBack } = {}) {
  return h('main', { class: 'maint', id: 'maintenance-page', role: 'main' },
    h('div', { class: 'maint-card' },
      h('div', { class: 'maint-brand' }, h('img', { src: '/favicon.png', alt: '', width: 40, height: 40 }), h('b', {}, 'Approx AI')),
      h('h1', {}, 'Approx AI is temporarily undergoing scheduled maintenance.'),
      h('p', {}, 'We are making improvements, so the app is not available for a short while.'),
      h('p', { class: 'maint-safe' }, icon('shield'), ' Your account, chats and files are safe. Nothing is deleted during maintenance.'),
      m.return_window ? h('p', { id: 'maint-return' }, h('b', {}, 'Expected return: '), m.return_window) : h('p', { class: 'muted', id: 'maint-return-none' }, 'We will email you when Approx AI is available again.'),
      m.message ? h('p', { class: 'muted', id: 'maint-message' }, m.message) : null,
      h('button', { class: 'btn', type: 'button', id: 'maint-retry', onclick: () => onBack?.() }, icon('refresh'), 'Check again')));
}
