/**
 * authView.js — the Login and Register screens (one screen, two tabs).
 */

import { h, replaceChildren } from './dom.js';
import { api } from '../api.js';
import { CONFIG } from '../config.js';

export function renderAuth(container, { onLoggedIn }) {
  let mode = 'login'; // or 'register'

  const errorBox = h('p', { class: 'form-error', role: 'alert' });
  const username = h('input', { name: 'username', placeholder: 'Username', autocomplete: 'username', autocapitalize: 'none', required: true });
  const displayName = h('input', { name: 'displayName', placeholder: 'Your name (shown to others)', autocomplete: 'name' });
  const password = h('input', { name: 'password', type: 'password', placeholder: 'Password', required: true });
  const submit = h('button', { class: 'btn primary wide', type: 'submit' });

  const tabLogin = h('button', { type: 'button', class: 'tab', onclick: () => setMode('login') }, 'Log in');
  const tabRegister = h('button', { type: 'button', class: 'tab', onclick: () => setMode('register') }, 'Register');

  const form = h('form', { class: 'auth-form', onsubmit: onSubmit }, username, displayName, password, errorBox, submit);

  function setMode(next) {
    mode = next;
    tabLogin.classList.toggle('active', mode === 'login');
    tabRegister.classList.toggle('active', mode === 'register');
    displayName.hidden = mode === 'login';
    password.autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    submit.textContent = mode === 'login' ? 'Log in' : 'Create account';
    errorBox.textContent = '';
  }

  async function onSubmit(event) {
    event.preventDefault(); // stop the browser from reloading the page
    errorBox.textContent = '';
    submit.disabled = true;
    try {
      const result =
        mode === 'login'
          ? await api.login(username.value, password.value)
          : await api.register(username.value, password.value, displayName.value);
      onLoggedIn(result); // { user, token }
    } catch (err) {
      errorBox.textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  }

  replaceChildren(
    container,
    h(
      'div',
      { class: 'auth-card' },
      h('div', { class: 'logo' }, '💬'),
      h('h1', {}, 'LAN Chat'),
      h('p', { class: 'muted' }, 'Real-time messaging over your Wi-Fi'),
      h('div', { class: 'tabs' }, tabLogin, tabRegister),
      form,
      CONFIG.MODE === 'mock'
        ? h('p', { class: 'hint' }, 'Demo mode (no server): chats work only between tabs of THIS browser, not between devices. Sample accounts: ali, sara, omar, mona (password 1234). To chat between devices, run "cd server && npm start" and open the address it prints.')
        : null
    )
  );
  setMode('login');
  username.focus();
}
