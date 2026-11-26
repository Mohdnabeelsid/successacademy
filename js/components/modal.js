// ==========================================================================
// MODAL CONTROLLER — Accessible dialog and modal manager (Design System V3.0)
// SUCCESS ACADEMY — "From Classrooms to Careers."
// ==========================================================================

let activeModal = null;
let previousActiveElement = null;

/**
 * Traps Tab focus inside the active modal dialog.
 * @param {KeyboardEvent} e
 */
function handleKeyDown(e) {
  if (!activeModal) return;

  if (e.key === "Escape") {
    e.preventDefault();
    closeModal(activeModal);
    return;
  }

  if (e.key === "Tab") {
    const focusable = Array.from(
      activeModal.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter((el) => el.offsetWidth > 0 || el.offsetHeight > 0);

    if (focusable.length === 0) {
      e.preventDefault();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
}

/**
 * Opens an accessible modal dialog.
 * @param {string|HTMLElement} modalOrId - Modal overlay element or ID
 * @param {Object} [options]
 * @param {HTMLElement} [options.triggerEl] - Element to return focus to on close
 * @param {Function} [options.onClose] - Callback when modal closes
 */
export function openModal(modalOrId, options = {}) {
  const modal = typeof modalOrId === "string" ? document.getElementById(modalOrId) : modalOrId;
  if (!modal) return;

  // Store trigger element for focus restoration
  previousActiveElement = options.triggerEl || document.activeElement;
  activeModal = modal;

  // Set accessible attributes
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-hidden", "false");
  modal.classList.add("active");

  // Focus the first interactive element or the dialog card itself
  const dialogCard = modal.querySelector(".modal") || modal;
  if (!dialogCard.hasAttribute("tabindex")) {
    dialogCard.setAttribute("tabindex", "-1");
  }

  const firstInput = modal.querySelector("input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])");
  if (firstInput) {
    firstInput.focus();
  } else {
    dialogCard.focus();
  }

  // Handle backdrop clicks to dismiss
  modal._backdropHandler = (e) => {
    if (e.target === modal) {
      closeModal(modal, options.onClose);
    }
  };
  modal.addEventListener("click", modal._backdropHandler);

  // Bind close buttons inside this modal
  const closeButtons = modal.querySelectorAll('[data-modal-close], .btn-close, [aria-label="Close modal"]');
  modal._closeBtns = closeButtons;
  modal._btnHandler = () => closeModal(modal, options.onClose);
  closeButtons.forEach((btn) => btn.addEventListener("click", modal._btnHandler));

  // Add global key listener
  document.removeEventListener("keydown", handleKeyDown);
  document.addEventListener("keydown", handleKeyDown);
}

/**
 * Closes an active modal dialog and restores focus.
 * @param {string|HTMLElement} modalOrId
 * @param {Function} [onClose]
 */
export function closeModal(modalOrId, onClose = null) {
  const modal = typeof modalOrId === "string" ? document.getElementById(modalOrId) : modalOrId;
  if (!modal) return;

  modal.classList.remove("active");
  modal.setAttribute("aria-hidden", "true");

  if (modal._backdropHandler) {
    modal.removeEventListener("click", modal._backdropHandler);
  }
  if (modal._closeBtns && modal._btnHandler) {
    modal._closeBtns.forEach((btn) => btn.removeEventListener("click", modal._btnHandler));
  }

  document.removeEventListener("keydown", handleKeyDown);

  if (activeModal === modal) {
    activeModal = null;
  }

  // Restore focus
  if (previousActiveElement && typeof previousActiveElement.focus === "function") {
    try {
      previousActiveElement.focus();
    } catch (_) {}
    previousActiveElement = null;
  }

  if (typeof onClose === "function") {
    onClose();
  }
}
