// Login panel rendering, kept free of document/chrome so it is testable.
// els: { loginButton, pending, userCode, approveLink }

export function renderLoginState(els, state) {
  const waiting = state.authState === 'waiting' && Boolean(state.userCode);
  els.pending.classList.toggle('hidden', !waiting);
  els.loginButton.classList.toggle('hidden', waiting);
  els.userCode.textContent = waiting ? state.userCode : '';
  els.approveLink.href = waiting ? state.verificationUriComplete || state.verificationUri : '';
}
