// sitepress 管理画面のテーマ切り替え。<head> の中、CSS の <link> の直後で読み込む(描く前に決めて、ちらつきを防ぐ)。
// テーマ: auto(OS の設定に合わせてライトかダーク)/ light / dark / classic(最初のデザイン。classic.css を読む)
// 選んだテーマはこのブラウザに覚えさせる(localStorage)。ログインができたら、ユーザーごとの保存に移す。
(function () {
  'use strict';
  var KEY = 'sitepress.theme';
  var CHOICES = ['auto', 'light', 'dark', 'classic'];
  var root = document.documentElement;
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function load() {
    var t = 'auto';
    try { t = localStorage.getItem(KEY) || 'auto'; } catch (e) { /* 覚えられないときは自動 */ }
    return CHOICES.indexOf(t) < 0 ? 'auto' : t;
  }

  function apply(choice) {
    var theme = choice === 'auto' ? (media && media.matches ? 'dark' : 'light') : choice;
    root.setAttribute('data-theme', theme);
    root.setAttribute('data-theme-choice', choice);
    var modern = document.getElementById('css-modern');
    var classic = document.getElementById('css-classic');
    if (modern && classic) {
      classic.disabled = theme !== 'classic';
      modern.disabled = theme === 'classic';
    }
  }

  var choice = load();
  apply(choice);

  if (media) {
    var onChange = function () { if (choice === 'auto') apply('auto'); };
    if (media.addEventListener) media.addEventListener('change', onChange); else if (media.addListener) media.addListener(onChange);
  }

  document.addEventListener('DOMContentLoaded', function () {
    var sel = document.querySelector('[data-theme-select]');
    if (!sel) return;
    sel.value = choice;
    sel.hidden = false;
    sel.addEventListener('change', function () {
      choice = CHOICES.indexOf(sel.value) < 0 ? 'auto' : sel.value;
      try { localStorage.setItem(KEY, choice); } catch (e) { /* 覚えられなくても、この画面では切り替わる */ }
      apply(choice);
    });
  });
})();
