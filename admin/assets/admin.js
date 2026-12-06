// sitepress 管理画面のブラウザ側の動き。JS が無くても保存はできる(本文は HTML の欄で編集できる)。
(function () {
  'use strict';

  // ---- 読み取り専用の欄(API の鍵・URL)はフォーカスで全選択する(CSP のため onfocus の属性は使わない)
  document.addEventListener('focusin', function (e) {
    if (e.target.matches && e.target.matches('input[data-select-on-focus]')) e.target.select();
  });

  // ---- 確認ダイアログ(削除など)
  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-confirm]');
    if (el && !window.confirm(el.getAttribute('data-confirm'))) {
      e.preventDefault();
      return;
    }
    var bulk = e.target.closest('[data-confirm-if-delete]');
    if (bulk) {
      var sel = bulk.form && bulk.form.querySelector('select[name="action"]');
      if (sel && sel.value === 'delete' && !window.confirm(bulk.getAttribute('data-confirm-if-delete'))) e.preventDefault();
    }
  });

  // ---- 一覧: すべて選択・カテゴリーで絞り込み
  document.querySelectorAll('.js-check-all').forEach(function (all) {
    all.addEventListener('change', function () {
      all.closest('table').querySelectorAll('tbody input[type=checkbox]').forEach(function (c) { c.checked = all.checked; });
    });
  });
  document.querySelectorAll('.js-cat-filter').forEach(function (sel) {
    sel.addEventListener('change', function () {
      var url = sel.getAttribute('data-url');
      location.href = url + (sel.value ? (url.indexOf('?') < 0 ? '?' : '&') + 'cat=' + encodeURIComponent(sel.value) : '');
    });
  });

  // ---- クラシックエディタ(ビジュアル / テキスト)
  // 保存する値は常に textarea(name="body")。ビジュアルで編集した内容は、切り替え時と送信時に textarea へ戻す。
  // サーバー側は保存時に必ずサニタイズする。ここで入れる HTML はサーバーがサニタイズ済みのものか、編集者自身の入力。
  document.querySelectorAll('[data-editor]').forEach(function (ed) {
    var text = ed.querySelector('.editor-text');
    var visual = ed.querySelector('.editor-visual');
    var toolbar = ed.querySelector('.editor-toolbar');
    var tabs = ed.querySelectorAll('.editor-tab');
    var mode = 'text';
    var KEY = 'sitepress.editorMode';

    function setMode(m) {
      if (m === mode) return;
      if (m === 'visual') {
        visual.innerHTML = text.value;
        visual.hidden = false; toolbar.hidden = false; text.hidden = true;
      } else {
        text.value = visual.innerHTML;
        visual.hidden = true; toolbar.hidden = true; text.hidden = false;
      }
      mode = m;
      tabs.forEach(function (t) {
        var on = t.getAttribute('data-mode') === m;
        t.classList.toggle('active', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      try { localStorage.setItem(KEY, m); } catch (e) { /* 保存できなくてもよい */ }
    }
    tabs.forEach(function (t) {
      t.addEventListener('click', function () { setMode(t.getAttribute('data-mode')); });
    });
    var saved = 'visual';
    try { saved = localStorage.getItem(KEY) || 'visual'; } catch (e) { /* 既定はビジュアル */ }
    setMode(saved);
    if (saved === 'text') tabs.forEach(function (t) { t.classList.toggle('active', t.getAttribute('data-mode') === 'text'); });

    try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch (e) { /* 古いブラウザ */ }
    toolbar.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-cmd]');
      if (!b) return;
      e.preventDefault();
      var cmd = b.getAttribute('data-cmd');
      var arg = null;
      if (cmd === 'createLink') {
        arg = window.prompt('Link URL', 'https://');
        if (!arg) return;
      } else if (cmd === 'insertImage') {
        arg = window.prompt('Image URL', 'https://');
        if (!arg) return;
      }
      visual.focus();
      document.execCommand(cmd, false, arg);
    });
    var block = toolbar.querySelector('[data-block]');
    block.addEventListener('change', function () {
      visual.focus();
      document.execCommand('formatBlock', false, '<' + block.value + '>');
      block.value = 'p';
    });
    // 送信の前に、ビジュアルの内容を textarea に戻す(プレビューのボタンも含む)
    ed.closest('form').addEventListener('submit', function () {
      if (mode === 'visual') text.value = visual.innerHTML;
    });
  });
})();
