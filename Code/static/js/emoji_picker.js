/* Open offline Emoji Picker (v2.7.1)
 *
 * Shared by Crops, Document Notes, and Notebook Board.
 * - Full categorized & searchable offline emoji catalog (250+ emojis)
 * - Recent emojis remembered in localStorage
 * - Open custom emoji input: type/paste ANY Unicode emoji or press Win + . (Windows) / Ctrl+Cmd+Space (macOS)
 * - Renders inside the active <dialog> top-layer when opened from a modal, or document.body otherwise
 */
(() => {
  'use strict';

  const RECENT_KEY = 'pdfreader:recent-emojis';
  const MAX_RECENT = 24;

  // Compact catalog: [emoji, keywords]
  const CATEGORIES = [
    {
      id: 'study', icon: '📚', label: 'Study & Notes',
      items: [
        ['📝', 'note memo write pencil'], ['📌', 'pin pushpin important'], ['📍', 'location pin mark'],
        ['⭐', 'star favorite important'], ['🌟', 'glowing star highlight'], ['💡', 'idea light bulb insight'],
        ['❓', 'question mark ask doubt'], ['❗', 'exclamation alert important'], ['⁉️', 'question exclamation surprise'],
        ['📖', 'book open read study'], ['📚', 'books library study'], ['📑', 'bookmark tabs pages'],
        ['🔖', 'bookmark tag label'], ['🏷️', 'label tag price'], ['📎', 'paperclip attach'],
        ['🖇️', 'linked paperclips'], ['✏️', 'pencil edit draw'], ['🖊️', 'pen write'],
        ['🖍️', 'crayon highlight color'], ['📐', 'ruler triangle geometry math'], ['📏', 'straight ruler measure'],
        ['📊', 'chart bar graph stats'], ['📈', 'chart up trend growth'], ['📉', 'chart down trend'],
        ['🗂️', 'card index dividers folder'], ['📁', 'folder file'], ['📂', 'open folder'],
        ['🗒️', 'spiral notepad'], ['🗓️', 'calendar date schedule'], ['⏰', 'alarm clock time deadline'],
        ['⏳', 'hourglass waiting time'], ['🔍', 'magnifying glass search zoom'], ['🔎', 'search inspect look'],
        ['🧠', 'brain think memory smart'], ['💬', 'speech bubble comment chat'], ['💭', 'thought bubble think'],
        ['🗣️', 'speaking head talk quote'], ['🧾', 'receipt list summary'], ['📋', 'clipboard checklist'],
        ['🎓', 'graduation cap academic university'],
      ],
    },
    {
      id: 'marks', icon: '✅', label: 'Status & Symbols',
      items: [
        ['✅', 'check done complete ok yes'], ['☑️', 'checkbox checked'], ['✔️', 'check mark tick'],
        ['❌', 'cross x wrong no error'], ['❎', 'cross mark cancel'], ['⚠️', 'warning caution alert'],
        ['🚫', 'prohibited forbidden no'], ['⛔', 'no entry stop'], ['🛑', 'stop sign'],
        ['🔴', 'red circle dot'], ['🟠', 'orange circle dot'], ['🟡', 'yellow circle dot'],
        ['🟢', 'green circle dot'], ['🔵', 'blue circle dot'], ['🟣', 'purple circle dot'],
        ['⚫', 'black circle dot'], ['⚪', 'white circle dot'], ['🟤', 'brown circle dot'],
        ['🟥', 'red square'], ['🟧', 'orange square'], ['🟨', 'yellow square'],
        ['🟩', 'green square'], ['🟦', 'blue square'], ['🟪', 'purple square'],
        ['🚩', 'red flag warning mark'], ['🏁', 'checkered flag finish'], ['🏴', 'black flag'],
        ['🏳️', 'white flag'], ['🔥', 'fire hot key streak'], ['⚡', 'lightning fast energy'],
        ['💥', 'boom explosion impact'], ['✨', 'sparkles magic highlight'], ['🎯', 'target bullseye goal'],
        ['💎', 'gem diamond valuable'], ['🏆', 'trophy winner prize'], ['🥇', 'gold medal first'],
        ['🔔', 'bell reminder notify'], ['🔕', 'muted bell'], ['🔑', 'key core concept unlock'],
        ['🔒', 'lock private secure'], ['🔓', 'unlock open'], ['♻️', 'recycle reuse loop'],
        ['♾️', 'infinity forever math'], ['➕', 'plus add math'], ['➖', 'minus subtract math'],
        ['✖️', 'multiply times math'], ['➗', 'divide math'], ['💯', '100 perfect score'],
        ['#️⃣', 'hash number tag'], ['ℹ️', 'info information'], ['🆕', 'new'],
        ['🆗', 'ok'], ['🆘', 'sos help'], ['🔝', 'top'],
      ],
    },
    {
      id: 'faces', icon: '😀', label: 'Faces & Hands',
      items: [
        ['😀', 'grin happy smile'], ['😊', 'blush smile happy'], ['😄', 'smile joy'],
        ['😉', 'wink'], ['😍', 'heart eyes love'], ['🤩', 'star struck amazed'],
        ['🤔', 'thinking hmm wonder'], ['🤨', 'raised eyebrow skeptical'], ['🧐', 'monocle inspect study'],
        ['😮', 'surprised wow'], ['🤯', 'exploding head mind blown'], ['😲', 'astonished'],
        ['😕', 'confused'], ['😟', 'worried'], ['😢', 'cry sad'],
        ['😤', 'huff frustrated'], ['😡', 'angry mad'], ['😴', 'sleep tired'],
        ['🤓', 'nerd glasses study'], ['😎', 'cool sunglasses'], ['🥳', 'party celebrate'],
        ['👍', 'thumbs up approve good'], ['👎', 'thumbs down bad'], ['👌', 'ok hand'],
        ['✌️', 'peace victory'], ['🤞', 'crossed fingers luck'], ['👏', 'clap applause'],
        ['🙌', 'raised hands hooray'], ['🙏', 'pray thanks please'], ['🤝', 'handshake deal agree'],
        ['✍️', 'writing hand note'], ['👉', 'point right'], ['👈', 'point left'],
        ['👆', 'point up'], ['👇', 'point down'], ['☝️', 'index up one'],
        ['👀', 'eyes look watch review'], ['👁️', 'eye see'], ['💪', 'strong muscle power'],
        ['❤️', 'red heart love'], ['🧡', 'orange heart'], ['💛', 'yellow heart'],
        ['💚', 'green heart'], ['💙', 'blue heart'], ['💜', 'purple heart'],
        ['🤍', 'white heart'], ['🖤', 'black heart'], ['💔', 'broken heart'],
      ],
    },
    {
      id: 'science', icon: '🧪', label: 'Science & Nature',
      items: [
        ['🧪', 'test tube lab experiment'], ['🔬', 'microscope science research'], ['🧬', 'dna genetics biology'],
        ['⚛️', 'atom physics quantum'], ['🔭', 'telescope astronomy space'], ['🧫', 'petri dish biology'],
        ['💊', 'pill medicine health'], ['🩺', 'stethoscope medical doctor'], ['🧲', 'magnet attract physics'],
        ['🔋', 'battery power energy'], ['💻', 'laptop computer code'], ['🖥️', 'desktop monitor'],
        ['⌨️', 'keyboard type'], ['🖱️', 'mouse computer'], ['💾', 'floppy disk save'],
        ['🤖', 'robot ai machine'], ['⚙️', 'gear settings mechanism'], ['🛠️', 'tools wrench fix'],
        ['🔧', 'wrench tool'], ['🔨', 'hammer build'], ['🧩', 'puzzle piece problem'],
        ['🎲', 'dice random probability'], ['🌐', 'globe web internet world'], ['🌍', 'earth world geography'],
        ['🧭', 'compass direction guide'], ['🗺️', 'world map'], ['☀️', 'sun light day'],
        ['🌙', 'moon night'], ['☁️', 'cloud'], ['🌈', 'rainbow'],
        ['🌱', 'seedling grow start'], ['🌿', 'herb leaf'], ['🌳', 'tree nature'],
        ['🌸', 'blossom flower'], ['🍀', 'four leaf clover luck'], ['🌊', 'wave water'],
        ['🦉', 'owl wise study'], ['🐝', 'bee busy work'], ['🦋', 'butterfly'],
        ['🚀', 'rocket launch fast'],
      ],
    },
    {
      id: 'objects', icon: '🎨', label: 'Objects & Arts',
      items: [
        ['🎨', 'palette art design color'], ['🖼️', 'picture frame image'], ['📷', 'camera photo'],
        ['🎬', 'clapper movie video'], ['🎵', 'music note'], ['🎧', 'headphones audio listen'],
        ['🎤', 'microphone voice'], ['📣', 'megaphone announce'], ['📢', 'loudspeaker'],
        ['✉️', 'envelope mail letter'], ['📬', 'mailbox'], ['📦', 'package box'],
        ['🎁', 'gift present'], ['💰', 'money bag finance'], ['💵', 'dollar cash'],
        ['💳', 'credit card'], ['⚖️', 'balance scale law justice'], ['🏛️', 'classical building history'],
        ['🏠', 'house home'], ['🏢', 'office building'], ['☕', 'coffee cafe break'],
        ['🍵', 'tea'], ['🍎', 'apple study teacher'], ['🍰', 'cake'],
        ['🕯️', 'candle light'], ['🔦', 'flashlight search'], ['🪜', 'ladder step'],
        ['🧱', 'brick foundation'], ['🛡️', 'shield protect defense'], ['⚔️', 'swords conflict'],
        ['👑', 'crown king best'], ['🎩', 'top hat'],
      ],
    },
    {
      id: 'arrows', icon: '➡️', label: 'Arrows & Numbers',
      items: [
        ['➡️', 'arrow right next'], ['⬅️', 'arrow left back'], ['⬆️', 'arrow up'],
        ['⬇️', 'arrow down'], ['↗️', 'arrow up right'], ['↘️', 'arrow down right'],
        ['↙️', 'arrow down left'], ['↖️', 'arrow up left'], ['↔️', 'arrow left right'],
        ['↕️', 'arrow up down'], ['🔄', 'arrows counterclockwise refresh'], ['🔁', 'repeat loop'],
        ['🔀', 'shuffle'], ['▶️', 'play start'], ['⏸️', 'pause'],
        ['⏹️', 'stop'], ['⏩', 'fast forward'], ['⏪', 'rewind'],
        ['0️⃣', 'zero 0'], ['1️⃣', 'one 1'], ['2️⃣', 'two 2'],
        ['3️⃣', 'three 3'], ['4️⃣', 'four 4'], ['5️⃣', 'five 5'],
        ['6️⃣', 'six 6'], ['7️⃣', 'seven 7'], ['8️⃣', 'eight 8'],
        ['9️⃣', 'nine 9'], ['🔟', 'ten 10'], ['🅰️', 'a letter'],
        ['🅱️', 'b letter'], ['©️', 'copyright'], ['®️', 'registered'],
        ['™️', 'trademark'], ['🔷', 'blue diamond'], ['🔶', 'orange diamond'],
        ['▪️', 'small black square'], ['▫️', 'small white square'], ['🔺', 'red triangle up'],
        ['🔻', 'red triangle down'],
      ],
    },
  ];

  const ALL_ITEMS = CATEGORIES.flatMap((cat) => cat.items);

  function getRecent() {
    try {
      const arr = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
      if (Array.isArray(arr)) return arr.filter((x) => typeof x === 'string' && x.trim());
    } catch { /* ignore */ }
    return ['📝', '📌', '💡', '⭐', '❓', '🔥', '✅', '⚠️', '🧠', '💬', '🔖', '🎯'];
  }

  function recordRecent(emoji) {
    const clean = (emoji || '').trim();
    if (!clean) return;
    const list = [clean, ...getRecent().filter((e) => e !== clean)].slice(0, MAX_RECENT);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch { /* ignore */ }
  }

  function el(tag, props = {}, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    node.append(...kids);
    return node;
  }

  let activePopover = null;
  let activeCleanup = null;

  function close() {
    if (activeCleanup) { activeCleanup(); activeCleanup = null; }
    if (activePopover) { activePopover.remove(); activePopover = null; }
  }

  /**
   * Opens a full, searchable, categorized & custom-input emoji picker popover anchored to `anchorEl`.
   * Appends inside the closest open <dialog> so it stays in the top layer over modals!
   */
  function open(anchorEl, { value = '', allowClear = false, onSelect } = {}) {
    if (activePopover && activePopover._anchor === anchorEl) {
      close();
      return;
    }
    close();

    let currentCat = 'recent';
    let query = '';
    const currentVal = (value || '').trim();

    const searchInput = el('input', {
      class: 'ep-search', type: 'search',
      placeholder: 'Search or paste any emoji (Win + .)',
      'aria-label': 'Search or enter custom emoji',
    });

    const useCustomBtn = el('button', {
      class: 'btn primary ep-use-btn', type: 'button', text: 'Use',
      title: 'Use typed/pasted emoji',
      hidden: '',
      onclick: () => {
        const raw = searchInput.value.trim();
        if (!raw) return;
        pick(raw.slice(0, 16));
      },
    });

    const clearBtn = allowClear ? el('button', {
      class: 'btn ghost ep-clear-btn', type: 'button', text: 'None',
      title: 'Remove emoji',
      onclick: () => { close(); onSelect?.(''); },
    }) : '';

    const tabsEl = el('div', { class: 'ep-tabs', role: 'tablist', 'aria-label': 'Emoji categories' });
    const gridEl = el('div', { class: 'ep-grid', role: 'listbox', 'aria-label': 'Emojis' });
    const hintEl = el('div', { class: 'ep-foot', text: 'Tip: Press Win + . (Windows) to insert any OS emoji in the box above.' });

    function pick(em) {
      recordRecent(em);
      close();
      onSelect?.(em);
    }

    const catDefs = [{ id: 'recent', icon: '🕒', label: 'Recent' }, ...CATEGORIES];

    function renderTabs() {
      tabsEl.replaceChildren(...catDefs.map((cat) => el('button', {
        class: 'ep-tab', type: 'button', role: 'tab',
        title: cat.label, 'aria-label': cat.label,
        'aria-selected': String(!query && currentCat === cat.id),
        text: cat.icon,
        onclick: () => {
          query = '';
          searchInput.value = '';
          useCustomBtn.hidden = true;
          currentCat = cat.id;
          renderTabs();
          renderGrid();
        },
      })));
    }

    function looksLikeEmojiOrSymbol(str) {
      return /[^\x00-\x7F]/.test(str);
    }

    function renderGrid() {
      const q = query.trim().toLowerCase();
      let list = [];
      if (q) {
        const seen = new Set();
        for (const [em, kw] of ALL_ITEMS) {
          if (seen.has(em)) continue;
          if (em.includes(q) || kw.includes(q)) {
            seen.add(em);
            list.push([em, kw]);
          }
        }
      } else if (currentCat === 'recent') {
        list = getRecent().map((em) => [em, em]);
      } else {
        const cat = CATEGORIES.find((c) => c.id === currentCat);
        list = cat ? cat.items : [];
      }

      if (!list.length) {
        gridEl.replaceChildren(el('div', {
          class: 'ep-empty',
          text: looksLikeEmojiOrSymbol(query.trim())
            ? 'Press Enter or click “Use” to apply this custom emoji.'
            : 'No matching presets — you can still paste any emoji or press Win + . above.',
        }));
        return;
      }

      gridEl.replaceChildren(...list.map(([em, kw]) => el('button', {
        class: 'emoji-opt ep-item', type: 'button',
        text: em, title: kw, 'aria-label': kw,
        'aria-pressed': String(em === currentVal),
        onclick: () => pick(em),
      })));
    }

    searchInput.addEventListener('input', () => {
      query = searchInput.value;
      const trimmed = query.trim();
      useCustomBtn.hidden = !trimmed || (!looksLikeEmojiOrSymbol(trimmed) && trimmed.length > 4);
      renderTabs();
      renderGrid();
    });

    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const trimmed = searchInput.value.trim();
        if (trimmed && looksLikeEmojiOrSymbol(trimmed)) {
          pick(trimmed.slice(0, 16));
        } else {
          gridEl.querySelector('.ep-item')?.click();
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    });

    const headRow = el('div', { class: 'ep-head' }, searchInput, useCustomBtn, clearBtn);
    const pop = el('div', { class: 'ep-popover', role: 'dialog', 'aria-label': 'Emoji picker' },
      headRow, tabsEl, gridEl, hintEl);
    pop._anchor = anchorEl;

    const host = anchorEl?.closest?.('dialog[open]') || document.body;
    host.append(pop);
    activePopover = pop;

    renderTabs();
    renderGrid();

    // Position fixed inside viewport without clipping
    const position = () => {
      if (!activePopover) return;
      const ar = anchorEl.getBoundingClientRect();
      const pr = pop.getBoundingClientRect();
      const margin = 10;
      let left = ar.left;
      if (left + pr.width > window.innerWidth - margin) {
        left = Math.max(margin, window.innerWidth - pr.width - margin);
      }
      if (left < margin) left = margin;

      let top = ar.bottom + 6;
      if (top + pr.height > window.innerHeight - margin) {
        const above = ar.top - pr.height - 6;
        top = above >= margin ? above : Math.max(margin, window.innerHeight - pr.height - margin);
      }
      pop.style.left = `${Math.round(left)}px`;
      pop.style.top = `${Math.round(top)}px`;
    };
    position();

    const onPointerDown = (e) => {
      if (pop.contains(e.target) || anchorEl.contains(e.target)) return;
      close();
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    };
    const onResize = () => position();

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);

    activeCleanup = () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
    };

    searchInput.focus();
  }

  window.EmojiPicker = { open, close, getRecent, recordRecent, CATEGORIES };
})();
