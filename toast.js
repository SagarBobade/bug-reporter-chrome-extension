// toast.js — Toast notification system

/**
 * Show a toast notification
 * @param {string} message - The message to display
 * @param {string} type - Type of toast: 'success', 'error', 'info', 'warning'
 * @param {number} duration - Duration in milliseconds (default: 3000)
 * @param {{label: string, onClick: Function}} [action] - Optional button, e.g. Undo
 * @returns {HTMLElement} the toast; call toast.dismiss() to close it early
 */
function showToast(message, type = 'info', duration = 3000, action = null) {
  // Create toast container if it doesn't exist
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'toast-container';
    container.setAttribute('role', 'status'); // read out by screen readers
    document.body.appendChild(container);
  }

  let timer = null;

  // Create toast element
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  
  // Add icon based on type
  const icons = {
    success: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`,
    error: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>`,
    warning: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>`,
    info: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>`
  };
  
  toast.innerHTML = `
    <div class="toast-icon">${icons[type] || icons.info}</div>
    <div class="toast-message"></div>
    <button class="toast-close" aria-label="Close">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
    </button>
  `;

  // Text only — messages can include API error text, which must never be parsed as HTML.
  toast.querySelector('.toast-message').textContent = String(message);

  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'toast-action';
    button.textContent = action.label;
    button.addEventListener('click', () => { closeToast(); action.onClick(); });
    toast.querySelector('.toast-message').after(button);
  }

  // Add to container
  container.appendChild(toast);

  // Trigger animation
  requestAnimationFrame(() => {
    toast.classList.add('toast-show');
  });

  // Close button handler
  const closeBtn = toast.querySelector('.toast-close');
  function closeToast() {
    clearTimeout(timer);
    toast.classList.remove('toast-show');
    toast.classList.add('toast-hide');
    setTimeout(() => {
      if (toast.parentNode === container) {
        container.removeChild(toast);
      }
    }, 300);
  }
  toast.dismiss = closeToast;
  
  closeBtn.addEventListener('click', closeToast);

  // Auto-dismiss after duration, but not while someone is reading or using it
  if (duration > 0) {
    const start = () => { clearTimeout(timer); timer = setTimeout(closeToast, duration); };
    const pause = () => clearTimeout(timer);
    toast.addEventListener('mouseenter', pause);
    toast.addEventListener('mouseleave', start);
    toast.addEventListener('focusin', pause);
    toast.addEventListener('focusout', start);
    start();
  }

  return toast;
}

// CSS styles - will be injected into pages that use toast
const toastStyles = `
  .toast-container {
    position: fixed;
    top: 16px;
    right: 16px;
    z-index: 10000;
    display: flex;
    flex-direction: column;
    gap: 8px;
    pointer-events: none;
  }

  .toast {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 16px;
    background: var(--surface);
    border: var(--bw) solid var(--border);
    border-radius: var(--radius, 8px);
    color: var(--text);
    font-family: 'Syne', -apple-system, BlinkMacSystemFont, sans-serif;
    font-size: 13px;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
    min-width: 280px;
    max-width: 420px;
    pointer-events: auto;
    opacity: 0;
    transform: translateX(100px);
    transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
  }

  .toast-show {
    opacity: 1;
    transform: translateX(0);
  }

  .toast-hide {
    opacity: 0;
    transform: translateX(100px);
  }

  .toast-icon {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
  }

  .toast-message {
    flex: 1;
    font-size: 12px;
    line-height: 1.5;
  }

  .toast-action {
    flex-shrink: 0;
    min-height: 28px;
    padding: 4px 12px;
    border: var(--bw) solid var(--accent-text);
    border-radius: calc(6px * var(--round));
    background: transparent;
    color: var(--accent-text2);
    font: 600 12px/1.4 -apple-system, BlinkMacSystemFont, sans-serif;
    cursor: pointer;
  }

  .toast-action:hover,
  .toast-action:focus-visible {
    background: var(--accent);
    color: var(--on-accent);
    outline: none;
  }

  .toast-close {
    flex-shrink: 0;
    background: none;
    border: none;
    padding: 0;
    cursor: pointer;
    color: var(--muted);
    display: flex;
    align-items: center;
    justify-content: center;
    opacity: 0.6;
    transition: opacity 0.2s;
  }

  .toast-close:hover {
    opacity: 1;
  }

  .toast-success {
    border-color: var(--success);
    background: linear-gradient(135deg, rgba(74, 222, 128, 0.08) 0%, transparent 100%), var(--surface);
  }

  .toast-success .toast-icon {
    color: var(--success);
  }

  .toast-error {
    border-color: var(--danger);
    background: linear-gradient(135deg, color-mix(in srgb, var(--danger) 8%, transparent) 0%, transparent 100%), var(--surface);
  }

  .toast-error .toast-icon {
    color: var(--danger);
  }

  .toast-warning {
    border-color: var(--warning);
    background: linear-gradient(135deg, rgba(251, 191, 36, 0.08) 0%, transparent 100%), var(--surface);
  }

  .toast-warning .toast-icon {
    color: var(--warning);
  }

  .toast-info {
    border-color: var(--accent-bright);
    background: linear-gradient(135deg, rgba(129, 140, 248, 0.12) 0%, transparent 100%), var(--surface);
  }

  .toast-info .toast-icon {
    color: var(--accent-text);
  }

  @media (max-width: 640px) {
    .toast-container {
      left: 16px;
      right: 16px;
    }

    .toast {
      width: 100%;
      min-width: initial;
    }
  }
`;

// Inject styles on first load
(function injectToastStyles() {
  if (typeof document !== 'undefined' && !document.getElementById('toast-styles')) {
    const style = document.createElement('style');
    style.id = 'toast-styles';
    style.textContent = toastStyles;
    document.head.appendChild(style);
  }
})();
