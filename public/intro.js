import { t, lang, translatePage } from './i18n.js';

// The slides on the home page. Each picture is public/intro/<name>-<language>-<theme>.webp.
const SLIDES = ['upload', 'learn', 'guide', 'video', 'ask', 'practice'];

const root = document.documentElement;
const box = document.querySelector('#intro');
const title = (name) => `intro_${name}`;

box.innerHTML = `
  <div class="slides">${SLIDES.map((name) => `
    <article class="slide">
      <div><h3 data-t="${title(name)}"></h3><p data-t="${title(name)}_text"></p></div>
      <img alt="" width="732" height="457">
    </article>`).join('')}
  </div>
  <div class="slide-bar">
    <button class="quiet icon-button" id="intro-pause">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path class="on" d="M8 5v14M16 5v14"/><path class="off" d="M8 5l11 7-11 7z"/></svg>
    </button>
    ${SLIDES.map((name) => `<button class="dot" data-t-label="${title(name)}"><span></span></button>`).join('')}
  </div>`;

const slides = [...box.querySelectorAll('.slide')];
const dots = [...box.querySelectorAll('.dot')];
const pause = box.querySelector('#intro-pause');
let current = -1;

function show(next) {
  if (next === current) return;
  slides.forEach((slide, i) => {
    slide.classList.toggle('gone', i === current);
    slide.classList.toggle('shown', i === next);
    slide.inert = i !== next;
  });
  dots.forEach((dot, i) => {
    if (i === next) dot.setAttribute('aria-current', 'true');
    else dot.removeAttribute('aria-current');
  });
  current = next;
}

// Pictures and labels follow the language and the theme of the page.
function refresh() {
  slides.forEach((slide, i) => {
    slide.querySelector('img').src = `intro/${SLIDES[i]}-${lang()}-${root.dataset.theme}.webp`;
  });
  translatePage(box);
  box.ariaLabel = t('introLabel');
  pause.ariaLabel = t(box.classList.contains('paused') ? 'introPlay' : 'introPause');
  pause.title = pause.ariaLabel;
}

// The bar of the current dot is the timer, so everything that pauses the bar also pauses the slides.
box.addEventListener('animationend', (event) => {
  if (event.animationName === 'fill' && event.target.closest('.dot')) show((current + 1) % SLIDES.length);
});
dots.forEach((dot, i) => { dot.onclick = () => show(i); });
pause.onclick = () => { box.classList.toggle('paused'); refresh(); };

new MutationObserver(refresh).observe(root, { attributes: true, attributeFilter: ['lang', 'data-theme'] });
refresh();
show(0);
