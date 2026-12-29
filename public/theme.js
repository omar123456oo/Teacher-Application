'use strict';
// Runs before the page is drawn, so the saved theme and language never flash.
(() => {
  const root = document.documentElement;
  let saved = {};
  try { saved = { theme: localStorage.theme, lang: localStorage.lang, sky: localStorage.sky }; } catch { /* storage is blocked */ }
  const dark = saved.theme ? saved.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'dark' : 'light';
  if (saved.sky === 'still') root.dataset.sky = 'still';
  root.lang = saved.lang === 'en' ? 'en' : 'ar';
  root.dir = root.lang === 'ar' ? 'rtl' : 'ltr';
})();
