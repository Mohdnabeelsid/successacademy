/**
 * SUCCESS ACADEMY — Teacher Profile Controller
 */

import { requireAuth, changeOwnPassword } from "../services/auth-service.js";
import { renderSidebar } from "../components/sidebar.js";
import { toast } from "../components/toast.js";
import { setButtonLoading } from "../utils/ui-helpers.js";

let currentTeacher = null;

// DOM References
const profileAvatar = document.getElementById("profile-avatar");
const profileName = document.getElementById("profile-name");
const profileBranch = document.getElementById("profile-branch");
const profileStatus = document.getElementById("profile-status");
const profileTagsContainer = document.getElementById("profile-tags-container");

const detailName = document.getElementById("detail-name");
const detailEmail = document.getElementById("detail-email");
const detailPhone = document.getElementById("detail-phone");
const detailBranch = document.getElementById("detail-branch");
const detailNotes = document.getElementById("detail-notes");

const changePasswordForm = document.getElementById("change-password-form");
const newPasswordInput = document.getElementById("new-password");
const confirmPasswordInput = document.getElementById("confirm-password");
const savePasswordBtn = document.getElementById("save-password-btn");

function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

(async function init() {
  setTimeout(() => {
    const loader = document.getElementById("page-loader");
    if (loader && !loader.classList.contains("done")) loader.classList.add("done");
  }, 2000);

  try {
    const teacher = await requireAuth("teacher", "teacher-login.html");
    currentTeacher = teacher;

    renderSidebar("teacher", "profile", {
      name: teacher.name || "Faculty",
      sub: `Faculty • ${teacher.branch || "ALL"}`
    });

    renderProfile(teacher);
    wireEvents();
  } catch (err) {
    console.error("Teacher Profile Init Error:", err);
    toast.error("Failed to load profile.");
  } finally {
    const loader = document.getElementById("page-loader");
    if (loader) loader.classList.add("done");
  }
})();

function renderProfile(teacher) {
  const initials = (teacher.name || "F")
    .split(" ")
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  if (profileAvatar) profileAvatar.textContent = initials;
  if (profileName) profileName.textContent = teacher.name || "Faculty Member";
  if (profileBranch) profileBranch.textContent = teacher.branch || "ALL";
  if (profileStatus) profileStatus.textContent = teacher.status || "Active";

  if (detailName) detailName.textContent = teacher.name || "—";
  if (detailEmail) detailEmail.textContent = teacher.email || "—";
  if (detailPhone) detailPhone.textContent = teacher.phone || "—";
  if (detailBranch) detailBranch.textContent = teacher.branch === "ALL" ? "All Branches (Alappuzha & Mannancherry)" : (teacher.branch === "ALP" ? "Alappuzha (ALP)" : "Mannancherry (MAN)");
  if (detailNotes) detailNotes.textContent = teacher.notes || "No additional notes.";

  if (profileTagsContainer) {
    const badges = [];
    const subjects = Array.isArray(teacher.subjects) ? teacher.subjects : [];
    subjects.forEach((s) => {
      badges.push(`<span class="tag-badge" style="background:#EEF2FA; color:#2E4C8C; border:1px solid #D1DCF0;">📖 ${escapeHtml(s)}</span>`);
    });

    const classes = Array.isArray(teacher.classes) ? teacher.classes : [];
    classes.forEach((c) => {
      badges.push(`<span class="tag-badge" style="background:#E6F4EA; color:#137333; border:1px solid #CEEAD6;">🎓 Class ${escapeHtml(c)}</span>`);
    });

    profileTagsContainer.innerHTML = badges.join("");
  }
}

function wireEvents() {
  if (changePasswordForm) {
    changePasswordForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const newPass = newPasswordInput?.value || "";
      const confirmPass = confirmPasswordInput?.value || "";

      if (newPass.length < 6) {
        return toast.error("New password must be at least 6 characters long.");
      }
      if (newPass !== confirmPass) {
        return toast.error("Passwords do not match.");
      }

      setButtonLoading(savePasswordBtn, true, "Updating...");

      try {
        await changeOwnPassword(null, newPass);
        toast.success("Password changed successfully!");
        changePasswordForm.reset();
      } catch (err) {
        console.error("Change Password Error:", err);
        toast.error(err.message || "Failed to update password.");
      } finally {
        setButtonLoading(savePasswordBtn, false);
      }
    });
  }
}

