import fs from 'fs';

const html = fs.readFileSync('index.html', 'utf8');
const css = fs.readFileSync('css/landing.css', 'utf8');
const js = fs.readFileSync('js/landing.js', 'utf8');

console.log('=== VERIFICATION CHECKS ===');

// 1. External images
const extImgMatches = html.match(/src=["'](https?:\/\/[^"']+\.(?:png|jpg|jpeg|svg|webp|gif))["']/gi);
console.log('External images in index.html:', extImgMatches ? extImgMatches : 'None (PASS)');

const extCssImg = css.match(/url\(["']?(https?:\/\/[^"')]+)["']?\)/gi);
console.log('External images in landing.css:', extCssImg ? extCssImg : 'None (PASS)');

// 2. Element IDs in index.html
const requiredIds = [
  'main-nav', 'menu-toggle', 'mobile-menu', 'mobile-close',
  'enquiry-form', 'form-wrap', 'form-success', 'enquiry-error-banner',
  'form-submit-btn', 'f-student-name', 'f-parent-name', 'f-phone',
  'f-class', 'f-branch', 'f-message', 'f-website', 'current-year',
  'sticky-action-bar', 'hero', 'contact'
];
const missingIds = requiredIds.filter(id => !html.includes('id="' + id + '"'));
console.log('Missing required IDs in index.html:', missingIds.length ? missingIds : 'None (PASS)');

// 3. Check for inline styles in index.html
const inlineStyles = html.match(/style=["'][^"']+["']/gi) || [];
console.log('Inline style count in index.html:', inlineStyles.length);
if (inlineStyles.length > 0) {
  inlineStyles.forEach(s => console.log('   Inline style:', s));
}

// 4. Check for forbidden words in UI copy
const forbidden = ['tuition centre', 'coaching centre', 'exam factory', 'tuition'];
forbidden.forEach(word => {
  const re = new RegExp(word, 'gi');
  const count = (html.match(re) || []).length;
  console.log('Forbidden phrase "' + word + '":', count === 0 ? '0 (PASS)' : count + ' occurrences');
});

// 5. Check data-track attributes
const dataTracks = html.match(/data-track=["'][^"']+["']/gi) || [];
console.log('data-track attributes count:', dataTracks.length);

// 6. Check font sizes below 12px in css/landing.css
const fontSizes = css.match(/font-size:\s*[^;]+/gi) || [];
const tinyFonts = fontSizes.filter(f => {
  const px = f.match(/([0-9.]+)px/);
  if (px && parseFloat(px[1]) < 12) return true;
  const rem = f.match(/([0-9.]+)rem/);
  if (rem && parseFloat(rem[1]) < 0.75) return true;
  return false;
});
console.log('Font sizes under 12px in landing.css:', tinyFonts.length ? tinyFonts : 'None (PASS)');
