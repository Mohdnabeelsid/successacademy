/**
 * SUCCESS ACADEMY — Teacher Portal Login Controller
 */

import { teacherLogin } from "../services/auth-service.js";
import { initPasswordToggles, setButtonLoading } from "../utils/ui-helpers.js";

const form = document.getElementById("teacher-login-form");
const errorBox = document.getElementById("auth-error");
const submitBtn = document.getElementById("submit-btn");

initPasswordToggles();

form?.addEventListener("submit", async (e) => {
  e.preventDefault();
  errorBox?.classList.remove("show");
  setButtonLoading(submitBtn, true, "Signing in to Faculty Space...");

  const emailOrPhone = document.getElementById("email")?.value;
  const password = document.getElementById("password")?.value;

  try {
    await teacherLogin(emailOrPhone, password);
    window.location.href = "teacher-dashboard.html";
  } catch (err) {
    if (errorBox) {
      errorBox.textContent = err.message || "Sign in failed. Please verify credentials or contact administration.";
      errorBox.classList.add("show");
    }
    setButtonLoading(submitBtn, false);
  }
});

