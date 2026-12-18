/* Chargé en tête de page : applique thème et langue AVANT l'affichage (pas de flash). */
(function () {
  var d = document.documentElement;
  d.classList.add('js');
  try {
    var t = localStorage.getItem('rc_theme');
    if (t === 'dark' || t === 'light') d.setAttribute('data-theme', t);
    var l = localStorage.getItem('rc_lang');
    if (l === 'fr' || l === 'en') d.lang = l;
    else if (String(navigator.language || 'fr').toLowerCase().indexOf('fr') !== 0) d.lang = 'en';
  } catch (e) { /* stockage indisponible : valeurs par défaut */ }
})();
