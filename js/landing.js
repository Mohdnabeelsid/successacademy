/**
 * SUCCESS ACADEMY — Landing Page Controller
 * Handles:
 * - Real Supabase enquiry submission with validation, honeypot, cooldown, UTM tracking
 * - Glassmorphic navigation & active section highlighting
 * - Accessible mobile menu dialog with focus trapping and Escape dismiss
 * - Mobile sticky action bar with intersection observation
 * - Data-driven banner expiration
 * - Smooth anchor scrolling
 */

(function () {
  'use strict';

  /* ─────────────────────────────────────────
     1. GLASSMORPHIC SCROLL NAV
  ───────────────────────────────────────── */
  const nav = document.getElementById('main-nav');
  const scrollThreshold = 36;

  function updateNav() {
    if (!nav) return;
    if (window.scrollY > scrollThreshold) {
      nav.classList.add('scrolled');
    } else {
      nav.classList.remove('scrolled');
    }
  }

  window.addEventListener('scroll', updateNav, { passive: true });
  updateNav();

  /* ─────────────────────────────────────────
     2. ACCESSIBLE MOBILE MENU DIALOG
  ───────────────────────────────────────── */
  const menuToggle = document.getElementById('menu-toggle');
  const mobileMenu = document.getElementById('mobile-menu');
  const mobileClose = document.getElementById('mobile-close');
  const mobileLinks = mobileMenu ? mobileMenu.querySelectorAll('a') : [];

  function getFocusableElements(container) {
    if (!container) return [];
    return Array.from(
      container.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
    ).filter(el => !el.hasAttribute('disabled') && el.offsetParent !== null);
  }

  function handleMenuKeydown(e) {
    if (e.key === 'Escape') {
      closeMenu();
      if (menuToggle) menuToggle.focus();
      return;
    }
    if (e.key === 'Tab') {
      const focusables = getFocusableElements(mobileMenu);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  function openMenu() {
    if (!mobileMenu) return;
    mobileMenu.classList.add('open');
    document.body.style.overflow = 'hidden';
    if (menuToggle) menuToggle.setAttribute('aria-expanded', 'true');
    mobileMenu.setAttribute('aria-hidden', 'false');
    document.addEventListener('keydown', handleMenuKeydown);

    // Focus first link or close button
    setTimeout(() => {
      if (mobileClose) mobileClose.focus();
      else if (mobileLinks.length) mobileLinks[0].focus();
    }, 50);
  }

  function closeMenu() {
    if (!mobileMenu) return;
    mobileMenu.classList.remove('open');
    document.body.style.overflow = '';
    if (menuToggle) {
      menuToggle.setAttribute('aria-expanded', 'false');
      menuToggle.focus();
    }
    mobileMenu.setAttribute('aria-hidden', 'true');
    document.removeEventListener('keydown', handleMenuKeydown);
  }

  if (menuToggle) menuToggle.addEventListener('click', openMenu);
  if (mobileClose) mobileClose.addEventListener('click', closeMenu);
  mobileLinks.forEach(link => link.addEventListener('click', closeMenu));

  /* ─────────────────────────────────────────
     3. SMOOTH SCROLLING FOR ANCHORS
  ───────────────────────────────────────── */
  document.querySelectorAll('a[href^="#"]').forEach(anchor => {
    anchor.addEventListener('click', function (e) {
      const href = this.getAttribute('href');
      if (href === '#' || href === '#!') return;
      const target = document.querySelector(href);
      if (!target) return;
      e.preventDefault();
      const navH = nav ? nav.offsetHeight : 0;
      const top = target.getBoundingClientRect().top + window.scrollY - navH - 8;
      window.scrollTo({ top, behavior: 'smooth' });
    });
  });

  /* ─────────────────────────────────────────
     4. ACTIVE SECTION OBSERVER
  ───────────────────────────────────────── */
  const trackedSections = document.querySelectorAll('section[id]');
  const desktopNavLinks = document.querySelectorAll('.nav-links a[href^="#"]');

  if (trackedSections.length && desktopNavLinks.length && 'IntersectionObserver' in window) {
    const sectionObserver = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          const id = entry.target.getAttribute('id');
          desktopNavLinks.forEach(link => {
            link.classList.toggle('active', link.getAttribute('href') === `#${id}`);
          });
        }
      });
    }, { rootMargin: '-30% 0px -55% 0px' });

    trackedSections.forEach(s => sectionObserver.observe(s));
  }

  /* ─────────────────────────────────────────
     5. SCROLL REVEAL ANIMATIONS
  ───────────────────────────────────────── */
  if ('IntersectionObserver' in window) {
    const animObserver = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add('in-view');
          animObserver.unobserve(entry.target);
        }
      });
    }, {
      threshold: 0.08,
      rootMargin: '0px 0px -30px 0px'
    });

    document.querySelectorAll('[data-animate]').forEach(el => {
      const delay = el.dataset.delay || 0;
      el.style.transitionDelay = `${delay}ms`;
      animObserver.observe(el);
    });
  }

  /* ─────────────────────────────────────────
     6. MOBILE STICKY ACTION BAR
  ───────────────────────────────────────── */
  const stickyBar = document.getElementById('sticky-action-bar');
  const heroSection = document.getElementById('hero');
  const contactSection = document.getElementById('contact');

  if (stickyBar && heroSection && 'IntersectionObserver' in window) {
    let heroVisible = true;
    let contactVisible = false;

    function updateStickyBar() {
      if (!heroVisible && !contactVisible) {
        stickyBar.classList.add('visible');
        document.body.classList.add('has-sticky-bar');
      } else {
        stickyBar.classList.remove('visible');
        document.body.classList.remove('has-sticky-bar');
      }
    }

    const heroObserver = new IntersectionObserver(([entry]) => {
      heroVisible = entry.isIntersecting;
      updateStickyBar();
    }, { threshold: 0.1 });

    const contactObserver = new IntersectionObserver(([entry]) => {
      contactVisible = entry.isIntersecting;
      updateStickyBar();
    }, { threshold: 0.15 });

    heroObserver.observe(heroSection);
    if (contactSection) contactObserver.observe(contactSection);
  }

  /* ─────────────────────────────────────────
     7. DATA-DRIVEN BANNER EXPIRATION
  ───────────────────────────────────────── */
  document.querySelectorAll('[data-expires]').forEach(banner => {
    const expiresStr = banner.getAttribute('data-expires');
    if (expiresStr) {
      const expiresDate = new Date(expiresStr);
      if (!isNaN(expiresDate.getTime()) && expiresDate <= new Date()) {
        banner.style.display = 'none';
        banner.setAttribute('hidden', '');
      }
    }
  });

  /* ─────────────────────────────────────────
     8. REAL ENQUIRY SUBMISSION (SUPABASE REST)
  ───────────────────────────────────────── */
  const form = document.getElementById('enquiry-form');
  const formWrap = document.getElementById('form-wrap');
  const successState = document.getElementById('form-success');
  const errorBanner = document.getElementById('enquiry-error-banner');
  const submitBtn = document.getElementById('form-submit-btn');

  function getCleanDigits(val) {
    let digits = String(val || '').replace(/\D/g, '');
    if (digits.length === 12 && digits.startsWith('91')) {
      digits = digits.slice(2);
    } else if (digits.length === 11 && digits.startsWith('0')) {
      digits = digits.slice(1);
    }
    return digits;
  }

  function getUtmParams() {
    try {
      const params = new URLSearchParams(window.location.search);
      const utm = {};
      ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'].forEach(k => {
        const v = params.get(k);
        if (v) utm[k] = v.trim();
      });
      return Object.keys(utm).length ? utm : null;
    } catch (_) {
      return null;
    }
  }

  function generateWhatsAppFallbackUrl(data) {
    const base = 'https://wa.me/918075566063?text=';
    const lines = [
      'Hello SUCCESS ACADEMY, I would like to enquire about admission:',
      `• Student: ${data.student_name || 'N/A'}`,
      `• Parent: ${data.parent_name || 'N/A'}`,
      `• Class: ${data.student_class ? 'Class ' + data.student_class : 'N/A'}`,
      `• Preferred Branch: ${data.branch === 'alappuzha' ? 'Alappuzha' : data.branch === 'mannancherry' ? 'Mannancherry' : 'Flexible'}`,
      `• Phone: ${data.phone || 'N/A'}`
    ];
    if (data.message) {
      lines.push(`• Message: ${data.message}`);
    }
    return base + encodeURIComponent(lines.join('\n'));
  }

  function showInlineError(message, fallbackData = null) {
    if (!errorBanner) return;
    errorBanner.innerHTML = '';
    
    const msgEl = document.createElement('div');
    msgEl.className = 'error-banner-text';
    msgEl.textContent = message;
    errorBanner.appendChild(msgEl);

    if (fallbackData) {
      const waLink = document.createElement('a');
      waLink.href = generateWhatsAppFallbackUrl(fallbackData);
      waLink.target = '_blank';
      waLink.rel = 'noopener noreferrer';
      waLink.className = 'btn btn-primary-strong btn-sm wa-fallback-btn';
      waLink.setAttribute('data-track', 'enquiry_error_whatsapp_fallback');
      waLink.style.marginTop = '10px';
      waLink.style.display = 'inline-flex';
      waLink.style.alignItems = 'center';
      waLink.style.gap = '8px';
      waLink.innerHTML = `
        <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/></svg>
        Send details via WhatsApp instead
      `;
      errorBanner.appendChild(waLink);
    }

    errorBanner.style.display = 'block';
    errorBanner.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function clearInlineError() {
    if (!errorBanner) return;
    errorBanner.innerHTML = '';
    errorBanner.style.display = 'none';
  }

  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearInlineError();

      // 1. Honeypot check (bot prevention)
      const honeypot = document.getElementById('f-website');
      if (honeypot && honeypot.value.trim() !== '') {
        // Silently resolve for bots
        if (formWrap && successState) {
          formWrap.style.display = 'none';
          successState.classList.add('active');
        }
        return;
      }

      // 2. Cooldown check (30 seconds)
      const lastSubmit = sessionStorage.getItem('sa_enquiry_cooldown');
      if (lastSubmit) {
        const elapsed = Date.now() - parseInt(lastSubmit, 10);
        if (elapsed < 30000) {
          const waitSecs = Math.ceil((30000 - elapsed) / 1000);
          showInlineError(`Please wait ${waitSecs} seconds before submitting another enquiry.`);
          return;
        }
      }

      // 3. Field validation
      let valid = true;

      const studentNameInput = document.getElementById('f-student-name');
      const parentNameInput = document.getElementById('f-parent-name');
      const phoneInput = document.getElementById('f-phone');
      const classSelect = document.getElementById('f-class');
      const branchSelect = document.getElementById('f-branch');
      const messageInput = document.getElementById('f-message');

      function validateField(input, isFieldValid) {
        const wrapper = input ? input.closest('.field') : null;
        if (!wrapper) return;
        if (!isFieldValid) {
          wrapper.classList.add('has-error');
          valid = false;
        } else {
          wrapper.classList.remove('has-error');
        }
      }

      const sName = (studentNameInput?.value || '').trim();
      validateField(studentNameInput, sName.length >= 2 && sName.length <= 100);

      const pName = (parentNameInput?.value || '').trim();
      validateField(parentNameInput, pName.length >= 2 && pName.length <= 100);

      const cleanPhone = getCleanDigits(phoneInput?.value);
      validateField(phoneInput, /^[6-9]\d{9}$/.test(cleanPhone));

      const clsVal = (classSelect?.value || '').trim();
      validateField(classSelect, ['5', '6', '7', '8', '9', '10', '11', '12'].includes(clsVal));

      const branchVal = (branchSelect?.value || '').trim().toLowerCase();
      validateField(branchSelect, ['alappuzha', 'mannancherry', 'either'].includes(branchVal));

      if (!valid) {
        const firstError = form.querySelector('.field.has-error input, .field.has-error select');
        if (firstError) firstError.focus();
        return;
      }

      // 4. Submit state
      const originalBtnText = submitBtn.innerHTML;
      submitBtn.disabled = true;
      submitBtn.innerHTML = `
        <span style="display:inline-block; width:14px; height:14px; border:2px solid rgba(255,255,255,0.4); border-top-color:#fff; border-radius:50%; animation:saSpin 0.7s linear infinite; margin-right:8px; vertical-align:middle;"></span>
        Sending…
      `;

      const msgVal = (messageInput?.value || '').trim();
      const payload = {
        student_name: sName,
        parent_name: pName,
        phone: cleanPhone,
        student_class: clsVal,
        branch: branchVal,
        message: msgVal.length ? msgVal.slice(0, 1000) : null,
        source: 'landing',
        status: 'new',
        page_url: window.location.href,
        utm: getUtmParams()
      };

      try {
        // Dynamic import of Supabase credentials
        let configMod;
        try {
          configMod = await import('./config/supabase-config.js');
        } catch (_) {
          try {
            configMod = await import('./js/config/supabase-config.js');
          } catch (__e) {
            configMod = await import('../js/config/supabase-config.js');
          }
        }

        const { SUPABASE_URL, SUPABASE_ANON_KEY } = configMod;
        if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
          throw new Error('Supabase configuration missing.');
        }

        const res = await fetch(`${SUPABASE_URL}/rest/v1/enquiries`, {
          method: 'POST',
          headers: {
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
            'Content-Type': 'application/json',
            'Prefer': 'return=minimal'
          },
          body: JSON.stringify(payload)
        });

        if (res.status === 201) {
          sessionStorage.setItem('sa_enquiry_cooldown', String(Date.now()));
          submitBtn.setAttribute('data-track', 'enquiry_submit_success');

          if (formWrap && successState) {
            formWrap.style.display = 'none';
            successState.classList.add('active');
            successState.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        } else {
          const errBody = await res.text().catch(() => '');
          console.warn('Enquiry submission response:', res.status, errBody);
          throw new Error('Submission could not be completed at this time.');
        }
      } catch (err) {
        console.error('Enquiry submission failed:', err);
        submitBtn.disabled = false;
        submitBtn.innerHTML = originalBtnText;
        submitBtn.setAttribute('data-track', 'enquiry_submit_error');

        showInlineError(
          'We could not submit your enquiry automatically due to a network connection issue. You can instantly send your details to our admissions team on WhatsApp below:',
          payload
        );
      }
    });

    // Clear field errors as user types
    form.querySelectorAll('input, select, textarea').forEach(field => {
      field.addEventListener('input', () => {
        field.closest('.field')?.classList.remove('has-error');
        clearInlineError();
      });
    });
  }

  /* ─────────────────────────────────────────
     9. DYNAMIC FOOTER YEAR
  ───────────────────────────────────────── */
  const yearEl = document.getElementById('current-year');
  if (yearEl) {
    yearEl.textContent = new Date().getFullYear();
  }

})();
