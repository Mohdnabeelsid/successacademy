// ==========================================================================
// TOAST — Accessible lightweight notification component (Design System V3.0)
// SUCCESS ACADEMY — "From Classrooms to Careers."
// Usage: import { toast } from '../components/toast.js'; toast.success('Saved!');
// ==========================================================================

function ensureRegion() {
  let region = document.getElementById("toast-region");
  if (!region) {
    region = document.createElement("div");
    region.id = "toast-region";
    region.className = "toast-region";
    document.body.appendChild(region);
  }
  region.setAttribute("role", "region");
  region.setAttribute("aria-label", "Notifications");
  region.setAttribute("aria-live", "polite");
  region.setAttribute("aria-atomic", "true");
  return region;
}

function show(message, type = "success", duration = 3600) {
  const region = ensureRegion();
  const el = document.createElement("div");
  el.className = `toast toast--${type} ${type}`;
  el.setAttribute("tabindex", "0");

  if (type === "error") {
    el.setAttribute("role", "alert");
    el.setAttribute("aria-live", "assertive");
  } else {
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
  }

  // Create message text and dismiss button
  const textSpan = document.createElement("span");
  textSpan.className = "toast-message";
  textSpan.textContent = message;

  const dismissBtn = document.createElement("button");
  dismissBtn.type = "button";
  dismissBtn.className = "toast-close-btn";
  dismissBtn.setAttribute("aria-label", "Dismiss notification");
  dismissBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>`;

  el.appendChild(textSpan);
  el.appendChild(dismissBtn);
  region.appendChild(el);

  let remainingTime = duration;
  let startTime = Date.now();
  let timerId = null;

  const startDismissTimer = () => {
    startTime = Date.now();
    timerId = setTimeout(() => {
      dismissToast();
    }, remainingTime);
  };

  const pauseDismissTimer = () => {
    if (timerId) {
      clearTimeout(timerId);
      timerId = null;
      remainingTime = Math.max(800, remainingTime - (Date.now() - startTime));
    }
  };

  const dismissToast = () => {
    if (timerId) {
      clearTimeout(timerId);
      timerId = null;
    }
    el.style.transition = "opacity 240ms ease, transform 240ms ease";
    el.style.opacity = "0";
    el.style.transform = "translateX(24px)";
    setTimeout(() => el.remove(), 240);
  };

  // Pause auto-dismiss on mouse hover or keyboard focus
  el.addEventListener("mouseenter", pauseDismissTimer);
  el.addEventListener("mouseleave", startDismissTimer);
  el.addEventListener("focusin", pauseDismissTimer);
  el.addEventListener("focusout", startDismissTimer);

  dismissBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    dismissToast();
  });

  // Start timer
  startDismissTimer();
}

export const toast = {
  success: (msg, dur) => show(msg, "success", dur),
  error: (msg, dur) => show(msg, "error", dur || 4800),
  info: (msg, dur) => show(msg, "info", dur),
  warning: (msg, dur) => show(msg, "warning", dur || 4200)
};
