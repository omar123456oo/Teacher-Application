import { t, lang, translatePage } from './i18n.js';

// A robot presents the app on the home page: it speaks, and points at one picture at a time.
// Each picture is public/intro/<name>-<language>-<theme>.webp.
const SLIDES = ['upload', 'learn', 'guide', 'video', 'ask', 'practice'];
// Seconds for each word, on the screen only or with the voice, and the pause after the last word.
const PACE = { silent: 0.15, voiced: 0.42, rest: 3.4 };

const ROBOT = `
  <svg class="robot" viewBox="0 0 220 232" aria-hidden="true">
    <ellipse class="shadow" cx="100" cy="224" rx="46" ry="6"/>
    <g class="float">
      <g class="arm back"><path d="M62 142 38 170"/><circle cx="36" cy="173" r="11"/></g>
      <ellipse class="joint" cx="100" cy="194" rx="24" ry="8"/>
      <rect class="shell" x="58" y="116" width="84" height="76" rx="28"/>
      <rect class="light" x="82" y="146" width="36" height="10" rx="3"/>
      <g class="head">
        <path class="stalk" d="M100 30V14"/><circle class="bulb" cx="100" cy="11" r="8"/>
        <rect class="joint" x="28" y="56" width="16" height="30" rx="8"/><rect class="joint" x="156" y="56" width="16" height="30" rx="8"/>
        <rect class="shell" x="38" y="28" width="124" height="86" rx="36"/>
        <rect class="face" x="51" y="41" width="98" height="60" rx="24"/>
        <g class="look">
          <g class="eyes"><rect x="74" y="54" width="13" height="19" rx="6.5"/><rect x="113" y="54" width="13" height="19" rx="6.5"/></g>
          <g class="mouth">${[84, 91, 98, 105, 112].map((x) => `<rect x="${x}" y="80" width="4" height="14" rx="2"/>`).join('')}</g>
        </g>
      </g>
      <g class="arm front"><path d="M138 142 178 124"/><circle cx="183" cy="122" r="11"/></g>
    </g>
  </svg>`;

const root = document.documentElement;
const box = document.querySelector('#intro');
const title = (name) => `intro_${name}`;

box.innerHTML = `
  <div class="show">
    <div class="bubbles">${SLIDES.map((name) => `<article class="bubble"><h3 data-t="${title(name)}"></h3><p></p></article>`).join('')}</div>
    ${ROBOT}
    <div class="screens">${SLIDES.map(() => '<div class="screen"><img alt="" width="732" height="457"></div>').join('')}</div>
  </div>
  <div class="slide-bar">
    <button class="quiet icon-button" id="intro-pause">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path class="on" d="M8 5v14M16 5v14"/><path class="off" d="M8 5l11 7-11 7z"/></svg>
    </button>
    <button class="quiet icon-button" id="intro-voice" hidden>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path class="on" d="M15.5 9a4 4 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/><path class="off" d="M16 9.5l5 5M21 9.5l-5 5"/></svg>
    </button>
    ${SLIDES.map((name) => `<button class="dot" data-t-label="${title(name)}"><span></span></button>`).join('')}
  </div>`;

const bubbles = [...box.querySelectorAll('.bubble')];
const screens = [...box.querySelectorAll('.screen')];
const dots = [...box.querySelectorAll('.dot')];
const pause = box.querySelector('#intro-pause');
const voice = box.querySelector('#intro-voice');
const speech = window.speechSynthesis;
const has = (name) => box.classList.contains(name);

let current = -1;
let drawnLang = '';
let speaking = null; // the sentence being said aloud
let timeUp = false; // the time of this slide ended before its voice did
let visible = true;

const findVoice = () => speech?.getVoices().find((v) => v.lang.toLowerCase().startsWith(lang()));

function hush() {
  speaking = null;
  speech?.cancel();
}

function say(name) {
  hush();
  if (!has('voiced') || has('paused') || !visible) return;
  const words = new SpeechSynthesisUtterance(`${t(title(name))}. ${t(`${title(name)}_text`)}`);
  words.voice = findVoice();
  words.lang = words.voice?.lang || lang();
  speaking = words;
  words.onend = words.onerror = () => {
    if (speaking !== words) return; // stopped by the person or by another slide
    speaking = null;
    box.classList.remove('talking');
    if (timeUp) next();
  };
  speech.speak(words);
}

// Shows a slide from its beginning, also when it is already shown.
function show(index) {
  const count = bubbles[index].querySelectorAll('p span').length;
  const pace = has('voiced') ? PACE.voiced : PACE.silent;
  box.style.setProperty('--pace', `${pace}s`);
  box.style.setProperty('--time', `${(count * pace + PACE.rest).toFixed(2)}s`);
  box.classList.remove('talking', 'playing');
  void box.offsetWidth; // lets every animation start again
  for (const group of [bubbles, screens]) {
    group.forEach((node, i) => {
      node.classList.toggle('gone', i === current && i !== index);
      node.classList.toggle('shown', i === index);
    });
  }
  dots.forEach((dot, i) => {
    if (i === index) dot.setAttribute('aria-current', 'true');
    else dot.removeAttribute('aria-current');
  });
  box.classList.toggle('hello', index === 0);
  box.classList.add('talking', 'playing');
  current = index;
  timeUp = false;
  say(SLIDES[index]);
}
const next = () => show((current + 1) % SLIDES.length);

function label(button, key) {
  button.ariaLabel = t(key);
  button.title = button.ariaLabel;
}

// Text and pictures follow the language and the theme of the page.
function refresh() {
  screens.forEach((screen, i) => {
    screen.firstChild.src = `intro/${SLIDES[i]}-${lang()}-${root.dataset.theme}.webp`;
  });
  voice.hidden = !findVoice();
  if (voice.hidden) box.classList.remove('voiced');
  label(pause, has('paused') ? 'introPlay' : 'introPause');
  label(voice, has('voiced') ? 'introMute' : 'introVoice');
  if (drawnLang === lang()) return;
  drawnLang = lang();
  translatePage(box);
  box.ariaLabel = t('introLabel');
  bubbles.forEach((bubble, i) => {
    const words = t(`${title(SLIDES[i])}_text`).split(' ');
    bubble.querySelector('p').replaceChildren(...words.flatMap((word, n) => {
      const span = document.createElement('span');
      span.textContent = word;
      span.style.setProperty('--n', n);
      return [span, ' '];
    }));
  });
  show(Math.max(current, 0));
}

// The bar of the current dot is the timer, so everything that pauses the bar also pauses the show.
box.addEventListener('animationend', ({ animationName, target }) => {
  if (animationName === 'fill' && target.closest('.dot')) {
    timeUp = true;
    if (!speaking) next();
  }
  if (animationName === 'word' && !speaking && target.matches('.shown span:last-of-type')) box.classList.remove('talking');
});
dots.forEach((dot, i) => { dot.onclick = () => show(i); });
pause.onclick = () => {
  const stopped = box.classList.toggle('paused');
  refresh();
  if (stopped) hush();
  else if (has('voiced')) show(current);
};
voice.onclick = () => {
  box.classList.toggle('voiced');
  box.classList.remove('paused');
  refresh();
  show(current);
};

new MutationObserver(refresh).observe(root, { attributes: true, attributeFilter: ['lang', 'data-theme'] });
speech?.addEventListener?.('voiceschanged', refresh);
// The robot is silent while it cannot be seen, for example when a module is open.
new IntersectionObserver(([entry]) => {
  if (entry.isIntersecting === visible) return;
  visible = entry.isIntersecting;
  if (!visible) hush();
  else if (has('voiced') && !has('paused')) show(current);
}).observe(box);
addEventListener('pagehide', hush);
refresh();
