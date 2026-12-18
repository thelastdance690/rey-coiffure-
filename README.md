# Rey Coiffure : site web avec prise de rendez-vous

Site de 6 pages (Accueil, Coiffures, Soins, Forfaits, Rendez-vous, Confidentialité / cookies / mentions légales), en français et en anglais, clair et sombre, utilisable hors ligne pour la consultation.

## Lancer le site chez vous (test)

Prérequis : Node.js 22 ou plus récent.

```bash
npm install
npm start          # puis ouvrir http://localhost:3000
npm test           # tests de l'API (compte, code, session unique, créneaux, sécurité)
```

En test, le **code de connexion à 6 chiffres s'affiche dans le terminal** (aucun e-mail n'est envoyé).

## Mise en ligne (production)

1. Copiez `.env.example` en `.env` et remplissez-le :
   - `APP_SECRET` : une longue valeur aléatoire (la commande est dans le fichier).
   - `SMTP_URL` et `MAIL_FROM` : le service qui enverra les codes par e-mail (celui de votre hébergeur ou d'un service d'envoi).
   - `NODE_ENV=production` et `TRUST_PROXY=1` si le site est derrière un proxy HTTPS.
2. Le site **doit être servi en HTTPS** (la plupart des hébergeurs le font automatiquement).
3. `npm install --omit=dev` puis `npm start`.

Le serveur refuse de démarrer en production si le secret ou l'envoi d'e-mails n'est pas configuré : c'est voulu.
Le fichier `.env` et le dossier `data/` (la base de données) ne doivent **jamais** être publiés ni envoyés dans un dépôt public (ils sont déjà exclus par `.gitignore`).

## Ce qu'il reste à me transmettre / à remplacer

| Élément | Où |
|---|---|
| Photo du salon (floutée automatiquement) | Ajoutez `public/img/salon.jpg`, puis dans `public/css/style.css` remplacez `--hero-img:url(/img/salon-placeholder.svg)` par `url(/img/salon.jpg)`. Format conseillé : 1920 px de large, moins de 400 Ko. |
| Adresse, téléphone, e-mail | `public/salon-data.json` (`address`, `phone`, `email`) |
| Horaires et jours fermés | `public/salon-data.json` (`hours` : 0 = dimanche … 6 = samedi ; `closedDates`) |
| Nombre de coiffeurs en même temps, délai minimum, annulation | `public/salon-data.json` (`booking.capacity`, `leadMinutes`, `cancelHours`) |
| Prestations, durées, prix | `public/salon-data.json` (`services`) : les tarifs actuels sont des exemples |
| Carte Google Maps (facultatif) | `public/salon-data.json` : `mapEmbedUrl` (lien « Intégrer une carte » de Google Maps). Elle ne se charge qu'avec l'accord du visiteur. |
| Mentions légales, hébergeur, responsable | `views/confidentialite.html` : cherchez les crochets `[ ]` (versions FR et EN) |

## Ce qui a été mis en place

**Sécurité**
- Mots de passe jamais conservés : seule une empreinte scrypt est enregistrée.
- Double authentification à chaque connexion : code à 6 chiffres envoyé par e-mail, valable 10 minutes, 5 essais maximum, jamais renvoyé par le serveur.
- Une seule session par compte : se connecter sur un second appareil demande une confirmation, puis déconnecte le premier (qui est prévenu).
- Aucune clé dans le navigateur : secrets et identifiants e-mail restent dans `.env`, côté serveur.
- Protection contre les requêtes frauduleuses (cookie `SameSite=Strict` + en-tête de confiance + contrôle de l'origine), limitation des tentatives (connexion, inscription, codes, réservation), politique de sécurité de contenu stricte (aucun script ou style en ligne, aucun domaine externe sauf la carte si autorisée), en-têtes de sécurité, cookies `HttpOnly`, requêtes SQL préparées, aucune injection de HTML (le contenu est toujours inséré comme texte).
- Pas d'énumération de comptes : même réponse que l'e-mail existe ou non.

**Données (minimum nécessaire)** : prénom, e-mail, mot de passe (empreinte), rendez-vous (prestation, date, heure). Pas de téléphone, pas de date de naissance, pas de paiement. Rendez-vous supprimés 12 mois après leur date, comptes non confirmés supprimés après 24 h. Le client peut télécharger ses données et supprimer son compte lui-même.

**Cookies** : un seul cookie, la session (nécessaire). Aucun cookie publicitaire ni de mesure d'audience. Le bandeau propose « Tout refuser », « Personnaliser » et « Tout accepter » avec exactement le même style et la même taille. Le choix est redemandé après 6 mois et modifiable à tout moment depuis le pied de page.

**Robustesse**
- Mode avion : les pages déjà visitées restent consultables (service worker), bandeau « hors ligne », message clair si on tente de réserver, aucune donnée personnelle mise en cache.
- Connexion lente : indicateurs de chargement, boutons désactivés pendant l'envoi (pas de double rendez-vous), délai maximum de 15 s avec message et nouvel essai, polices hébergées sur le site (aucune requête vers Google).
- Mobile et rotation : aucune largeur fixe, aucun défilement horizontal de 320 px à tablette, saisies conservées lors d'une rotation.
- Langue : FR/EN en un clic, sans recharger la page ni perdre les saisies.
- Mode sombre : suit le réglage de l'appareil, modifiable avec le bouton lune.
- Clavier et accessibilité : tout le formulaire se parcourt au clavier, créneaux sélectionnables aux flèches, barre de progression annoncée aux lecteurs d'écran, bouton afficher/masquer le mot de passe, focus visible, lien « Aller au contenu ».
- Mouvement réduit : animations désactivées, les 4 étapes de l'accueil s'affichent à plat.

## Structure

```
server.js            serveur + API (compte, code, créneaux, rendez-vous)
views/               pages HTML + en-tête/pied de page communs
public/css, js       styles et scripts (aucune dépendance côté navigateur)
public/salon-data.json   horaires, prestations, coordonnées
public/sw.js         mode hors ligne
test/run.js          tests automatiques de l'API
```
