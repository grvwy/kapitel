const archiveOrigin = 'https://epub.invalid';
const textBlocks = 'h1,h2,h3,h4,h5,h6,p,li,dt,dd,pre,figcaption,td,th,img';
const allowedTags = new Set('a abbr article b bdi bdo blockquote br caption cite code dd del div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img kbd li mark ol p pre q ruby rp rt s samp section small span strong sub sup table tbody td tfoot th thead tr u ul var'.split(' '));
const ignoredTags = new Set('applet audio base button canvas embed form frame head iframe input link math meta noscript object script select style template textarea title video'.split(' '));

function chapterSource(markup) {
  const template = document.createElement('template');
  template.innerHTML = markup;
  return template.content;
}

function bookReference(path, reference) {
  if (!reference) return null;
  try {
    const base = `${archiveOrigin}/${path.split('/').map(encodeURIComponent).join('/')}`;
    const url = new URL(reference, base);
    if (url.origin !== archiveOrigin || url.search) return null;
    const decoded = url.pathname.slice(1).split('/').map(decodeURIComponent);
    if (decoded.some(segment => !segment || segment.includes('/') || segment.includes('\\'))) return null;
    return { path: decoded.join('/'), fragment: decodeURIComponent(url.hash.slice(1)) };
  } catch {
    return null;
  }
}

function chapterTitles(manifest) {
  const titles = new Map();
  if (manifest.navigation) {
    const { markup, path } = manifest.navigation;
    const source = chapterSource(markup);
    const navigation = source.querySelector('nav[epub\\:type~="toc"], nav[role="doc-toc"]') || source.querySelector('nav');
    for (const link of navigation?.querySelectorAll('a[href]') || []) {
      const target = bookReference(path, link.getAttribute('href'));
      const title = link.textContent.replace(/\s+/g, ' ').trim().slice(0, 160);
      if (target && title && !titles.has(target.path)) titles.set(target.path, title);
    }
  }
  return manifest.chapters.map((path, index) => titles.get(path) || `Chapter ${index + 1}`);
}

function readableChapter(markup, chapterPaths, chapterIndex, imageUrl, navigate) {
  const fragment = document.createDocumentFragment();
  const anchors = new Map();
  let nodeCount = 0;
  function append(target, source, depth) {
    if (++nodeCount > 60_000 || depth > 100) throw new Error('This chapter is too complex to display.');
    if (source.nodeType === Node.TEXT_NODE) {
      target.append(source.textContent);
      return;
    }
    if (source.nodeType !== Node.ELEMENT_NODE || ignoredTags.has(source.localName)) return;
    let tag = source.localName;
    if (tag === 'svg') {
      source = Array.from(source.children).find(child => child.localName === 'image');
      if (!source) return;
      tag = 'img';
    } else if (source.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
      return;
    }
    const path = chapterPaths[chapterIndex];
    const link = tag === 'a' && bookReference(path, source.getAttribute('href'));
    const linkChapter = link ? chapterPaths.indexOf(link.path) : -1;
    if (tag === 'a' && linkChapter < 0) tag = 'span';
    const node = allowedTags.has(tag) ? document.createElement(tag) : target;
    if (node !== target) {
      const id = source.getAttribute('id') || source.getAttribute('name');
      if (id && !anchors.has(id)) anchors.set(id, node);
      const direction = source.getAttribute('dir');
      if (['ltr', 'rtl', 'auto'].includes(direction)) node.dir = direction;
      const language = source.getAttribute('lang') || source.getAttribute('xml:lang');
      if (language) node.lang = language;
      target.append(node);
    }
    if (tag === 'img') {
      const reference = source.getAttribute('src') || source.getAttribute('href') || source.getAttribute('xlink:href');
      const image = bookReference(path, reference);
      node.alt = source.getAttribute('alt') || '';
      if (image) {
        node.loading = 'lazy';
        for (const attribute of ['width', 'height']) {
          const size = Number(source.getAttribute(attribute));
          if (Number.isInteger(size) && size > 0 && size <= 20000) node.setAttribute(attribute, size);
        }
        node.src = imageUrl(image.path);
      }
      return;
    }
    if (linkChapter >= 0) {
      node.href = '#';
      node.addEventListener('click', event => {
        event.preventDefault();
        navigate(linkChapter, link.fragment);
      });
    }
    for (const attribute of ['colspan', 'rowspan', 'start']) {
      if (source.hasAttribute(attribute) && /^\d{1,3}$/.test(source.getAttribute(attribute))) {
        node.setAttribute(attribute, source.getAttribute(attribute));
      }
    }
    for (const child of source.childNodes) append(node, child, depth + 1);
  }
  for (const child of chapterSource(markup).childNodes) append(fragment, child, 0);
  return { fragment, anchors };
}

function textNodes(block) {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  return nodes;
}

function textTop(node, offset) {
  const range = document.createRange();
  range.setStart(node, offset);
  range.setEnd(node, Math.min(offset + 1, node.length));
  const rect = range.getClientRects()[0];
  return rect?.height ? rect.top : NaN;
}

function samePosition(left, right) {
  return left?.chapter_index === right.chapter_index && left.block_index === right.block_index && left.text_offset === right.text_offset;
}

export class Reader {
  constructor(api, profile, book, file, reopen) {
    this.api = api;
    this.endpoint = `/api/epubs/${file.id}`;
    this.storageKey = `kapitel:reading:${profile.id}:${file.id}`;
    this.abort = new AbortController();
    this.sequence = 0;
    this.chapterIndex = null;
    this.shell = document.createElement('section');
    this.shell.className = 'reader';
    this.shell.innerHTML = `
      <div class="reader-header">
        <a class="reader-back">← Book</a>
        <h1></h1>
        <select aria-label="Chapter"></select>
      </div>
      <div class="reader-scroll" tabindex="0" role="region" aria-label="Book text">
        <article class="reader-text"></article>
      </div>
      <div class="reader-footer">
        <button type="button" data-turn="-1">← <span>Previous</span></button>
        <div class="reader-progress">
          <span class="reader-chapter"></span>
          <span class="reader-status" role="status"></span>
          <button type="button" class="quiet reader-retry" hidden>Retry save</button>
        </div>
        <button type="button" data-turn="1"><span>Next</span> →</button>
      </div>`;
    this.shell.querySelector('.reader-back').href = `#book/${book.id}`;
    this.shell.querySelector('h1').textContent = book.title;
    this.scroll = this.shell.querySelector('.reader-scroll');
    this.article = this.shell.querySelector('.reader-text');
    this.chapterSelect = this.shell.querySelector('select');
    this.chapterLabel = this.shell.querySelector('.reader-chapter');
    this.status = this.shell.querySelector('.reader-status');
    this.retry = this.shell.querySelector('.reader-retry');
    this.previous = this.shell.querySelector('[data-turn="-1"]');
    this.next = this.shell.querySelector('[data-turn="1"]');
    this.previous.setAttribute('aria-label', 'Previous page');
    this.next.setAttribute('aria-label', 'Next page');
    this.reopen = reopen;
    this.updateControls();
    this.setStatus('Opening EPUB…');
  }

  async open() {
    const signal = this.abort.signal;
    const stored = this.storedProgress();
    if (stored?.update) {
      try { await this.send(stored); }
      catch (error) {
        if (!['session_replaced', 'stale_update'].includes(error.code)) throw error;
      }
    }
    if (signal.aborted) return;
    const result = await this.api(`${this.endpoint}/reading-sessions`, { method: 'POST', signal });
    if (signal.aborted) return;
    this.sessionId = result.reading_session_id;
    this.persist(true);
    this.paths = result.manifest.chapters;
    this.chapterSelect.replaceChildren(...chapterTitles(result.manifest).map((title, index) => new Option(title, index)));
    const position = result.position;
    await this.showChapter(position?.chapter_index || 0, { position, opening: true });
    if (signal.aborted) return;
    this.chapterSelect.addEventListener('change', () => this.showChapter(Number(this.chapterSelect.value)), { signal });
    this.previous.addEventListener('click', () => this.turn(-1), { signal });
    this.next.addEventListener('click', () => this.turn(1), { signal });
    this.scroll.addEventListener('scroll', () => {
      this.updateControls();
      if (this.restorePending) return;
      clearTimeout(this.scrollTimer);
      this.scrollTimer = setTimeout(() => this.checkpoint(), 250);
    }, { signal });
    for (const event of ['pointerdown', 'wheel', 'touchstart', 'keydown']) {
      this.shell.addEventListener(event, () => this.finishRestore(), { signal, passive: true });
    }
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.checkpoint();
      this.flush();
    }, { signal });
    window.addEventListener('pagehide', () => this.checkpoint(), { signal });
    window.addEventListener('online', () => this.flush(), { signal });
    this.shell.addEventListener('keydown', event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          event.target.closest('button, select, a')) return;
      const direction = { ArrowLeft: -1, PageUp: -1, ArrowRight: 1, PageDown: 1 }[event.key];
      if (direction) { event.preventDefault(); this.turn(direction); }
    }, { signal });
    this.resize = new ResizeObserver(() => {
      if (this.restorePending) this.restore(this.restorePending);
      this.updateControls();
    });
    this.resize.observe(this.scroll);
    this.resize.observe(this.article);
    this.scroll.focus({ preventScroll: true });
  }

  async showChapter(index, { position, fragment, fromEnd, opening } = {}) {
    if (this.loading || !this.paths[index]) return;
    this.finishRestore();
    if (index === this.chapterIndex && fragment) {
      this.jumpTo(this.anchors.get(fragment));
      this.checkpoint();
      return;
    }
    this.checkpoint();
    this.loading = true;
    this.updateControls();
    const signal = this.abort.signal;
    try {
      const markup = await this.api(`${this.endpoint}/chapters/${index}`, { signal });
      if (signal.aborted) return;
      const chapter = readableChapter(markup, this.paths, index,
        path => `${this.endpoint}/image?${new URLSearchParams({ path })}`,
        (chapterIndex, anchor) => this.showChapter(chapterIndex, { fragment: anchor }));
      this.article.replaceChildren(chapter.fragment);
      this.anchors = chapter.anchors;
      this.chapterIndex = index;
      this.blocks = [...this.article.querySelectorAll(textBlocks)].filter(block =>
        !block.parentElement.closest(textBlocks) && (block.tagName === 'IMG' || block.getClientRects().length));
      if (!this.blocks.length) this.blocks = [this.article];
      this.chapterSelect.value = index;
      this.chapterLabel.textContent = `${index + 1} / ${this.paths.length}`;
      this.scroll.scrollTop = 0;
      if (fromEnd) this.scroll.scrollTop = this.scroll.scrollHeight;
      else if (fragment) this.jumpTo(this.anchors.get(fragment));
      else if (position) {
        this.restore(position);
        this.lastPosition = this.location();
        if (this.scroll.scrollTop || position.block_index || position.text_offset) {
          this.restorePending = position;
          this.restoreTimer = setTimeout(() => this.finishRestore(), 1500);
        }
      }
      this.setStatus(this.pending ? 'Saving…' : 'Saved');
    } catch (error) {
      if (signal.aborted) return;
      if (opening) throw error;
      this.chapterSelect.value = this.chapterIndex;
      this.setStatus(error.message, 'Retry chapter', () => this.showChapter(index, { position, fragment, fromEnd }));
    } finally {
      this.loading = false;
      this.updateControls();
    }
    if (!signal.aborted && this.chapterIndex === index) this.checkpoint();
  }

  jumpTo(anchor, top = anchor?.getBoundingClientRect().top) {
    if (Number.isFinite(top)) this.scroll.scrollTop += top - this.scroll.getBoundingClientRect().top - 12;
  }

  restore(position) {
    if (position.block_index === 0 && position.text_offset === 0) return;
    const block = this.blocks[Math.min(position.block_index, this.blocks.length - 1)];
    let offset = position.text_offset;
    for (const node of textNodes(block)) {
      if (offset < node.length) {
        const top = textTop(node, offset);
        if (Number.isFinite(top)) { this.jumpTo(block, top); return; }
        break;
      }
      offset -= node.length;
    }
    this.jumpTo(block);
  }

  finishRestore() {
    if (!this.restorePending) return;
    this.restorePending = null;
    this.lastPosition = this.location();
    clearTimeout(this.restoreTimer);
  }

  location() {
    const position = { chapter_index: this.chapterIndex, block_index: 0, text_offset: 0 };
    if (this.scroll.scrollTop <= 1) return position;
    const top = this.scroll.getBoundingClientRect().top + 12;
    const index = this.blocks.findIndex(block => block.getBoundingClientRect().bottom > top + 1);
    if (index < 0) return { ...position, block_index: this.blocks.length - 1 };
    position.block_index = index;
    const block = this.blocks[index];
    if (block.getBoundingClientRect().top >= top) return position;
    for (const node of textNodes(block)) {
      const firstTop = node.length && textTop(node, 0);
      const lastTop = node.length && textTop(node, node.length - 1);
      if (node.length && Number.isFinite(lastTop) && lastTop > top + 1) {
        if (firstTop >= top) break;
        let start = 0;
        let end = node.length - 1;
        while (start < end) {
          const middle = Math.floor((start + end) / 2);
          if (textTop(node, middle) >= top - 1) end = middle;
          else start = middle + 1;
        }
        position.text_offset += start;
        break;
      }
      position.text_offset += node.length;
    }
    const lastOffset = block.textContent.length;
    position.text_offset = Math.max(0, Math.min(position.text_offset, lastOffset - 1));
    return position;
  }

  updateControls() {
    const unavailable = this.loading || this.chapterIndex === null;
    this.chapterSelect.disabled = unavailable;
    this.previous.disabled = unavailable || (this.chapterIndex === 0 && this.scroll.scrollTop <= 1);
    this.next.disabled = unavailable || (this.chapterIndex === this.paths.length - 1 && this.atEnd());
  }

  atEnd() {
    return this.scroll.scrollTop + this.scroll.clientHeight >= this.scroll.scrollHeight - 2;
  }

  turn(direction) {
    if (this.loading || this.chapterIndex === null || this.abort.signal.aborted) return;
    if (direction === 1 && this.atEnd()) this.showChapter(this.chapterIndex + 1);
    else if (direction === -1 && this.scroll.scrollTop <= 1) this.showChapter(this.chapterIndex - 1, { fromEnd: true });
    else {
      this.scroll.scrollTop += direction * Math.max(40, this.scroll.clientHeight - 48);
      this.checkpoint();
    }
  }

  storedProgress() {
    try { return JSON.parse(localStorage.getItem(this.storageKey) || 'null'); }
    catch { return null; }
  }

  persist(replace = false) {
    try {
      if (replace || this.storedProgress()?.sessionId === this.sessionId) {
        localStorage.setItem(this.storageKey, JSON.stringify({ sessionId: this.sessionId, update: this.pending?.update }));
      }
    } catch { /* Server synchronization also works with local storage disabled. */ }
  }

  send({ sessionId, update }) {
    return this.api(`/api/reading-sessions/${sessionId}/position`, { method: 'PUT', body: update, keepalive: true });
  }

  checkpoint() {
    if (!this.sessionId || this.chapterIndex === null || this.loading || this.restorePending || !this.scroll.isConnected) return;
    const position = this.location();
    if (samePosition(this.lastPosition, position)) return;
    this.lastPosition = position;
    this.pending = { sessionId: this.sessionId, update: { ...position, sequence_number: ++this.sequence } };
    this.persist();
    this.flush();
  }

  setStatus(message, buttonLabel, action) {
    this.status.textContent = message;
    this.retry.hidden = !buttonLabel;
    this.retry.textContent = buttonLabel || '';
    this.retry.onclick = action || null;
  }

  flush() {
    if (!this.saving && this.pending) this.saving = this.savePending();
    return this.saving;
  }

  async savePending() {
    try {
      while (this.pending) {
        const snapshot = this.pending;
        this.setStatus('Saving…');
        await this.send(snapshot);
        if (this.pending === snapshot) {
          this.pending = null;
          this.persist();
          this.setStatus('Saved');
        }
      }
    } catch (error) {
      if (['session_replaced', 'stale_update'].includes(error.code)) {
        this.pending = null;
        this.persist();
        this.sessionId = null;
        this.setStatus('Reading moved', 'Reopen reader', this.reopen);
      } else {
        this.setStatus('Reading place not synced', 'Retry save', () => this.flush());
      }
    } finally {
      this.saving = null;
    }
  }

  async close() {
    this.finishRestore();
    this.checkpoint();
    this.abort.abort();
    this.resize?.disconnect();
    clearTimeout(this.scrollTimer);
    await this.flush();
  }
}
