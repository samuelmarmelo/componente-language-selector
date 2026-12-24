// Testes da versão vanilla (node:test + jsdom). Rode com `npm run test:vanilla`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';

const switcherUrl = new URL('../language-switcher.js', import.meta.url).href;
const bootstrapUrl = new URL('../google-translate-bootstrap.js', import.meta.url);

function installDom({ cookie } = {}) {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    url: 'https://example.com/',
    pretendToBeVisual: true,
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.location = dom.window.location;
  globalThis.Event = dom.window.Event;
  globalThis.CustomEvent = dom.window.CustomEvent;
  globalThis.MutationObserver = dom.window.MutationObserver;
  if (cookie) document.cookie = cookie;
  return dom;
}

function removeDom(dom) {
  dom.window.close();
  delete globalThis.window;
  delete globalThis.document;
  delete globalThis.location;
  delete globalThis.Event;
  delete globalThis.CustomEvent;
  delete globalThis.MutationObserver;
}

function freshModule(tag) {
  return import(`${switcherUrl}?${tag}=${Date.now()}-${Math.random()}`);
}

/** Imita o Google: ao mudar o combo, marca o <html> e troca o <title> que guardou. */
function appendGoogleCombo(onChange, { responds = true } = {}) {
  const target = document.createElement('div');
  target.id = 'google_translate_element2';
  target.innerHTML = '<select class="goog-te-combo"><option value="pt">Português</option><option value="en">English</option><option value="es">Español</option></select>';
  document.body.appendChild(target);
  const combo = target.querySelector('.goog-te-combo');
  let savedTitle = null;
  combo.addEventListener('change', () => {
    onChange?.(combo.value);
    if (!responds) return;
    const html = document.documentElement;
    if (combo.value === 'pt') {
      if (savedTitle !== null) document.title = savedTitle;
      savedTitle = null;
      html.className = '';
      html.lang = 'auto';
      return;
    }
    savedTitle ??= document.title;
    html.className = 'translated-ltr';
    html.lang = combo.value;
    document.title = `[${combo.value}] ${savedTitle}`;
  });
  return { target, combo };
}

const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

/** Espera a condição, não um tempo fixo: com a máquina ocupada os timers atrasam. */
async function until(condition, limit = 10000) {
  const deadline = Date.now() + limit;
  while (!condition() && Date.now() < deadline) await tick(10);
}

const label = (slot) => slot.querySelector('.lang-switcher__trigger-label').textContent;
const notice = () => document.querySelector('[data-lang-permission-notice]');

test('bootstrap só define o callback; nunca constrói o TranslateElement', async () => {
  const bootstrapJs = await readFile(bootstrapUrl, 'utf8');
  assert.match(bootstrapJs, /window\.googleTranslateElementInit2\s*=\s*function/);
  assert.doesNotMatch(bootstrapJs, /new window\.google\.translate\.TranslateElement\(\{/);
  assert.doesNotMatch(bootstrapJs, /includedLanguages/);
  assert.doesNotMatch(bootstrapJs, /gtInitialization/);
  assert.doesNotMatch(bootstrapJs, /window\.gt_translate_script/);
  assert.doesNotMatch(bootstrapJs, /translate\.google\.com/);
});

test('ativação assíncrona: o loader do Google só é injetado sob demanda', async () => {
  const dom = installDom();
  try {
    const switcher = await freshModule('ondemand');
    const slot = document.createElement('div');
    document.body.appendChild(slot);
    switcher.renderLanguageSwitcher(slot);

    assert.equal(document.querySelector('script[src*="translate.google.com"]'), null, 'nada é carregado no boot sem idioma salvo');

    slot.querySelector('.lang-switcher__trigger').dispatchEvent(new window.Event('pointerenter'));
    const script = document.querySelector('script[data-samuel-google-translate]');
    assert.ok(script, 'hover no seletor injeta o loader');
    assert.equal(script.async, false);
    assert.match(script.src, /translate\.google\.com\/translate_a\/element\.js\?cb=googleTranslateElementInit2$/);
    assert.equal(document.querySelectorAll('script[src*="translate.google.com"]').length, 1);
  } finally {
    removeDom(dom);
  }
});

test('Language Switcher altera somente o combo do Google Translate', async () => {
  const dom = installDom();
  try {
    const switcher = await freshModule('combo');
    const slot = document.createElement('div');
    const content = document.createElement('section');
    content.innerHTML = '<article data-post="example">Conteúdo original</article>';
    document.body.append(slot, content);
    const { combo } = appendGoogleCombo(null, { responds: false });

    const unrelatedSelect = document.createElement('select');
    unrelatedSelect.className = 'post-language-filter';
    unrelatedSelect.innerHTML = '<option value="all">Todos</option><option value="en">English</option>';
    document.body.appendChild(unrelatedSelect);
    const unrelatedChange = [];
    unrelatedSelect.addEventListener('change', () => unrelatedChange.push(unrelatedSelect.value));

    let legacyEventCount = 0;
    window.addEventListener('lang-change', () => { legacyEventCount += 1; });
    const beforeContent = content.innerHTML;
    const beforePath = window.location.pathname;
    const beforeSearch = window.location.search;

    switcher.renderLanguageSwitcher(slot);
    slot.querySelector('.lang-switcher__trigger').click();
    slot.querySelector('[data-lang="en"]').click();

    // O combo recebeu o valor, mas só a marca do Google no <html> confirma a troca.
    assert.equal(label(slot), 'Português BR');
    document.documentElement.className = 'translated-ltr';
    document.documentElement.lang = 'en';
    await tick();
    assert.equal(slot.querySelector('.lang-switcher__trigger-label')?.textContent, 'English');
    assert.equal(combo.value, 'en');
    assert.match(document.cookie, /(?:^|;\s*)googtrans=\/pt\/en(?:;|$)/);
    assert.deepEqual(unrelatedChange, []);
    assert.equal(legacyEventCount, 0);
    assert.equal(content.innerHTML, beforeContent);
    assert.equal(window.location.pathname, beforePath);
    assert.equal(window.location.search, beforeSearch);
    assert.equal(switcher.getCurrentLang(), 'en');
    assert.equal(document.querySelector('[data-lang-permission-notice="brave-google-translate"]'), null);

    window.localStorage.setItem('sn_lang', 'pt');
    assert.equal(switcher.getCurrentLang(), 'en', 'localStorage não pode controlar o idioma nem o conteúdo');
  } finally {
    removeDom(dom);
  }
});

test('sucesso não é desfeito depois do prazo', async () => {
  const dom = installDom();
  const originalSetTimeout = window.setTimeout.bind(window);
  try {
    const switcher = await freshModule('nobodyclass');
    const slot = document.createElement('div');
    document.body.appendChild(slot);
    appendGoogleCombo();
    // Acelera todos os timers para cobrir o antigo limite de 15 s.
    window.setTimeout = (callback, _delay, ...args) => originalSetTimeout(callback, 0, ...args);

    switcher.renderLanguageSwitcher(slot);
    slot.querySelector('[data-lang="en"]').click();
    await new Promise((resolve) => originalSetTimeout(resolve, 50));

    assert.equal(slot.querySelector('.lang-switcher__trigger-label')?.textContent, 'English');
    assert.equal(switcher.getCurrentLang(), 'en');
    assert.equal(document.querySelector('[data-lang-permission-notice]'), null, 'o aviso do Brave não pode aparecer');
  } finally {
    window.setTimeout = originalSetTimeout;
    removeDom(dom);
  }
});

test('sem combo do Google a troca falha, restaura o idioma e mostra o aviso', async () => {
  const dom = installDom();
  const originalSetTimeout = window.setTimeout.bind(window);
  try {
    const switcher = await freshModule('timeout');
    const slot = document.createElement('div');
    document.body.appendChild(slot);
    switcher.renderLanguageSwitcher(slot);
    window.setTimeout = (callback, delay, ...args) => originalSetTimeout(callback, delay === 500 ? 0 : delay, ...args);

    slot.querySelector('[data-lang="en"]').click();
    await until(notice);

    assert.equal(label(slot), 'Português BR');
    assert.equal(switcher.getCurrentLang(), 'pt');
    assert.ok(notice().classList.contains('notranslate'));
    assert.equal(notice().getAttribute('translate'), 'no');
    assert.doesNotMatch(notice().textContent, /Brave/, 'fora do Brave o aviso não cita o Brave');
    notice().querySelector('button').click();
    assert.equal(notice(), null);
  } finally {
    window.setTimeout = originalSetTimeout;
    removeDom(dom);
  }
});

test('Google carregado que não traduz (CSP): falha e, no Brave, ensina o Shields', async () => {
  const dom = installDom();
  const originalSetTimeout = window.setTimeout.bind(window);
  try {
    Object.defineProperty(window.navigator, 'brave', { value: {}, configurable: true });
    const switcher = await freshModule('silent');
    appendGoogleCombo(null, { responds: false });
    const slot = document.createElement('div');
    document.body.appendChild(slot);
    switcher.renderLanguageSwitcher(slot);
    window.setTimeout = (callback, delay, ...args) => originalSetTimeout(callback, delay >= 5000 ? 30 : delay, ...args);

    // Duas escolhas que falham voltam ao idioma da página, não ao último clique.
    slot.querySelector('[data-lang="en"]').click();
    slot.querySelector('[data-lang="es"]').click();
    await until(notice);
    assert.equal(label(slot), 'Português BR');
    assert.equal(switcher.getCurrentLang(), 'pt');
    assert.match(notice().querySelector('a').href, /support\.brave\.com/);
  } finally {
    window.setTimeout = originalSetTimeout;
    removeDom(dom);
  }
});

test('trocas seguidas antes de o Google carregar: vale a última', async () => {
  const dom = installDom();
  try {
    const switcher = await freshModule('race');
    const slot = document.createElement('div');
    document.body.appendChild(slot);
    switcher.renderLanguageSwitcher(slot);
    slot.querySelector('[data-lang="en"]').click();
    await tick(100);
    slot.querySelector('[data-lang="es"]').click();
    document.getElementById('google_translate_element2').remove();
    const applied = [];
    appendGoogleCombo((value) => applied.push(value));
    await until(() => applied.length > 0);
    await tick(600);
    assert.deepEqual([...new Set(applied)], ['es']);
    assert.equal(label(slot), 'Español');
  } finally {
    removeDom(dom);
  }
});

test('resposta atrasada do Google é desfeita depois de voltar ao português', async () => {
  const dom = installDom();
  try {
    document.documentElement.lang = 'pt-BR';
    const switcher = await freshModule('late');
    // Como no Chrome: a marca demora, e só depois dela "pt" entra na lista.
    const { combo } = appendGoogleCombo(null, { responds: false });
    combo.querySelector('[value="pt"]').remove();
    const requests = [];
    combo.addEventListener('change', () => { if (combo.value) requests.push(combo.value); });
    const slot = document.createElement('div');
    document.body.appendChild(slot);
    switcher.renderLanguageSwitcher(slot);
    slot.querySelector('[data-lang="en"]').click();
    slot.querySelector('[data-lang="pt"]').click();
    assert.equal(label(slot), 'Português BR');

    document.documentElement.className = 'translated-ltr';
    document.documentElement.lang = 'en';
    await tick(50);
    assert.ok(!requests.includes('pt'), 'pedir antes de "pt" existir seria ignorado');
    combo.add(new window.Option('Português', 'pt'));
    await until(() => requests.includes('pt'));
    document.documentElement.className = '';
    document.documentElement.lang = 'auto';
    await tick();
    assert.equal(document.documentElement.lang, 'pt-BR');
    assert.equal(label(slot), 'Português BR');
    assert.equal(switcher.getCurrentLang(), 'pt');
  } finally {
    removeDom(dom);
  }
});

test('em segundo plano, script bloqueado falha uma vez em vez de baixar sem parar', async () => {
  const dom = installDom({ cookie: 'googtrans=/pt/en;path=/' });
  try {
    Object.defineProperty(document, 'hidden', { get: () => true, configurable: true });
    const switcher = await freshModule('blocked');
    const slot = document.createElement('div');
    document.body.appendChild(slot);
    switcher.renderLanguageSwitcher(slot);
    document.querySelector('script[data-samuel-google-translate]').onerror();
    await until(notice);
    assert.ok(notice());
    assert.equal(document.querySelector('script[data-samuel-google-translate]'), null);
  } finally {
    removeDom(dom);
  }
});

test('script do Google que falhou é baixado de novo na próxima tentativa', async () => {
  const dom = installDom();
  try {
    const switcher = await freshModule('reload');
    switcher.gtLoadTlib();
    const first = document.querySelector('script[data-samuel-google-translate]');
    first.onerror();
    switcher.gtLoadTlib();
    const second = document.querySelector('script[data-samuel-google-translate]');
    assert.ok(second);
    assert.notEqual(second, first);
  } finally {
    removeDom(dom);
  }
});

test('aba em segundo plano: o prazo não corre e a preferência salva não se perde', async () => {
  const dom = installDom({ cookie: 'googtrans=/pt/en;path=/' });
  const originalSetTimeout = window.setTimeout.bind(window);
  try {
    let hidden = true;
    Object.defineProperty(document, 'hidden', { get: () => hidden, configurable: true });
    window.setTimeout = (callback, delay, ...args) => originalSetTimeout(callback, delay >= 500 ? 2 : delay, ...args);
    const switcher = await freshModule('hidden');
    const slot = document.createElement('div');
    document.body.appendChild(slot);
    switcher.renderLanguageSwitcher(slot);
    await tick(900);
    assert.equal(notice(), null);
    assert.equal(switcher.getCurrentLang(), 'en');

    hidden = false;
    await until(notice);
    assert.ok(notice(), 'visível, o prazo volta a correr');
  } finally {
    window.setTimeout = originalSetTimeout;
    removeDom(dom);
  }
});

test('getPageTitle: o título acompanha a rota e o lang original volta em português', async () => {
  const dom = installDom();
  try {
    document.documentElement.lang = 'pt-BR';
    const switcher = await freshModule('title');
    let title = 'Sobre';
    document.title = title;
    switcher.configureLanguageSwitcher({ getPageTitle: () => title });
    appendGoogleCombo();
    const slot = document.createElement('div');
    document.body.appendChild(slot);
    switcher.renderLanguageSwitcher(slot);
    const pick = (code) => slot.querySelector(`[data-lang="${code}"]`).click();

    pick('en');
    await tick();
    title = 'Contato';
    document.title = title;
    await tick();
    const mirror = document.querySelector('.lang-title-mirror');
    assert.equal(mirror.textContent, 'Contato', 'o título novo fica disponível para o Google traduzir');
    // document.title colapsa espaços; comparar com o texto cru reescreveria o título sem parar.
    let writes = 0;
    const counter = new MutationObserver(() => { writes += 1; if (writes > 20) mirror.remove(); });
    counter.observe(document.head, { childList: true, subtree: true });
    mirror.innerHTML = '<font>Contact  — Site</font>';
    await tick();
    counter.disconnect();
    assert.equal(document.title, 'Contact — Site');
    assert.ok(writes <= 2, `título reescrito ${writes} vezes`);

    pick('es');
    await tick();
    assert.doesNotMatch(document.title, /Sobre/, 'o Google não pode repor o título da rota anterior');

    pick('pt');
    await tick();
    assert.equal(document.title, 'Contato');
    assert.equal(document.documentElement.lang, 'pt-BR');
    assert.equal(document.querySelector('.lang-title-mirror'), null);
  } finally {
    removeDom(dom);
  }
});

test('data-i18n recebe a tradução própria e ignora valores que não são dela', async () => {
  const dom = installDom();
  try {
    const switcher = await freshModule('labels');
    appendGoogleCombo();
    const nav = document.createElement('nav');
    nav.innerHTML = `<a data-i18n='{"pt":"Sobre","en":"About"}'>Sobre</a><b data-i18n="menu.home">Home</b><i data-i18n="1">Um</i>`;
    const slot = document.createElement('div');
    document.body.append(nav, slot);
    switcher.renderLanguageSwitcher(slot);
    slot.querySelector('[data-lang="en"]').click();
    assert.equal(nav.textContent, 'AboutHomeUm');
    slot.querySelector('[data-lang="pt"]').click();
    assert.equal(nav.textContent, 'SobreHomeUm');
  } finally {
    removeDom(dom);
  }
});

test('menu em portal cabe na tela e o foco volta ao botão depois da escolha', async () => {
  const dom = installDom();
  try {
    const switcher = await freshModule('portal');
    appendGoogleCombo();
    const slot = document.createElement('div');
    document.body.appendChild(slot);
    switcher.renderLanguageSwitcher(slot, { direction: 'down-portal' });
    const trigger = slot.querySelector('.lang-switcher__trigger');
    const height = window.innerHeight;
    trigger.getBoundingClientRect = () => ({ top: height - 60, bottom: height - 30, left: 10, right: 110 });
    Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', { get: () => 250, configurable: true });
    trigger.click();
    const portal = document.querySelector('.lang-portal');
    assert.equal(portal.style.top, `${height - 60 - 250 - 6}px`, 'sem espaço embaixo, abre para cima');
    portal.querySelector('[data-lang="en"]').click();
    assert.equal(document.activeElement, trigger);
  } finally {
    removeDom(dom);
  }
});

test('todas as instâncias sincronizam o rótulo (syncAllTriggers)', async () => {
  const dom = installDom();
  try {
    const switcher = await freshModule('sync');
    const header = document.createElement('div');
    const drawer = document.createElement('div');
    document.body.append(header, drawer);
    appendGoogleCombo();

    switcher.renderLanguageSwitcher(header);
    switcher.renderLanguageSwitcher(drawer, { direction: 'down' });
    header.querySelector('[data-lang="es"]').click();

    assert.equal(header.querySelector('.lang-switcher__trigger-label').textContent, 'Español');
    assert.equal(drawer.querySelector('.lang-switcher__trigger-label').textContent, 'Español');
    assert.match(drawer.querySelector('.lang-switcher__trigger-flag').src, /\/es\.svg$/);
  } finally {
    removeDom(dom);
  }
});

test('seletor, portal e selo são notranslate + translate="no"', async () => {
  const dom = installDom();
  try {
    const switcher = await freshModule('notranslate');
    const slot = document.createElement('div');
    document.body.appendChild(slot);
    appendGoogleCombo();

    switcher.renderLanguageSwitcher(slot, { direction: 'down-portal' });
    const root = slot.querySelector('.lang-switcher');
    assert.ok(root.classList.contains('notranslate'));
    assert.equal(root.getAttribute('translate'), 'no');

    slot.querySelector('.lang-switcher__trigger').click();
    const portal = document.querySelector('.lang-portal');
    assert.ok(portal, 'o portal deve abrir');
    assert.ok(portal.classList.contains('notranslate'));
    assert.equal(portal.getAttribute('translate'), 'no');

    portal.querySelector('[data-lang="en"]').click();
    const badge = document.querySelector('.lang-translating-badge');
    assert.ok(badge, 'o selo aparece durante a troca');
    assert.ok(badge.classList.contains('notranslate'));
    assert.equal(badge.getAttribute('translate'), 'no');
  } finally {
    removeDom(dom);
  }
});

test('idioma salvo é restaurado uma única vez por página, mesmo com várias instâncias', async () => {
  const dom = installDom({ cookie: 'googtrans=/pt/en;path=/' });
  try {
    const switcher = await freshModule('restore');
    const changes = [];
    appendGoogleCombo((value) => changes.push(value));
    const a = document.createElement('div');
    const b = document.createElement('div');
    const c = document.createElement('div');
    document.body.append(a, b, c);

    switcher.renderLanguageSwitcher(a);
    switcher.renderLanguageSwitcher(b);
    switcher.renderLanguageSwitcher(c, { direction: 'down-portal' });

    // Uma restauração = um doGTranslate = dois `change` (sequência de compatibilidade).
    assert.deepEqual(changes, ['en', 'en']);
    for (const slot of [a, b, c]) {
      assert.equal(slot.querySelector('.lang-switcher__trigger-label').textContent, 'English');
    }
  } finally {
    removeDom(dom);
  }
});

test('ativação aguarda o combo nativo e dispara dois eventos sem tocar no conteúdo', async () => {
  const dom = installDom();
  try {
    const switcher = await freshModule('delayed');
    const target = document.createElement('div');
    target.id = 'google_translate_element2';
    document.body.appendChild(target);

    const changeEvents = [];
    const TranslateElement = function (_options, targetId) {
      window.setTimeout(() => {
        const combo = document.createElement('select');
        combo.className = 'goog-te-combo';
        combo.innerHTML = '<option value="pt">Português</option><option value="en">English</option>';
        combo.addEventListener('change', () => changeEvents.push(combo.value));
        document.getElementById(targetId)?.appendChild(combo);
      }, 20);
    };
    window.google = { translate: { TranslateElement } };

    assert.equal(switcher.gtLoadTlib(), true);
    await new Promise((resolve) => window.setTimeout(resolve, 100));
    assert.ok(document.querySelector('#google_translate_element2 .goog-te-combo'));

    const content = document.createElement('article');
    content.textContent = 'Conteúdo original';
    document.body.appendChild(content);
    const beforeContent = content.innerHTML;
    switcher.setLang('en');
    assert.deepEqual(changeEvents, ['en', 'en']);
    assert.equal(document.body.querySelectorAll('.goog-te-combo').length, 1);
    assert.equal(content.innerHTML, beforeContent);
  } finally {
    removeDom(dom);
  }
});

test('caminho das bandeiras é configurável', async () => {
  const dom = installDom();
  try {
    const switcher = await freshModule('flags');
    assert.equal(switcher.LANGUAGES[0].flagSrc, '/icons/flags/br.svg');
    switcher.configureLanguageSwitcher({ flagBasePath: '/assets/flags' });
    const slot = document.createElement('div');
    document.body.appendChild(slot);
    switcher.renderLanguageSwitcher(slot);
    assert.match(slot.querySelector('.lang-switcher__trigger-flag').getAttribute('src'), /^\/assets\/flags\/br\.svg$/);
    assert.ok(switcher.LANGUAGES.every((language) => language.flagSrc.startsWith('/assets/flags/')));
  } finally {
    removeDom(dom);
  }
});
