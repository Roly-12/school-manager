# Kelasi — gestion scolaire

Application web de gestion d'établissement scolaire, pensée pour les écoles de la République du Congo, qui tiennent encore leur gestion sur papier.
Elle fonctionne sur téléphone comme sur ordinateur, tous les montants sont en **francs CFA (XAF)** et elle est vendue **par abonnement**.

## Fonctionnalités

| Module | Contenu |
|---|---|
| **1. Élèves** | Inscriptions et réinscriptions, matricule automatique, dossier complet, parents/tuteurs (fratries reliées par le téléphone), historique scolaire, export CSV/Excel, liste des élèves à réinscrire |
| **2. Frais et paiements** | Frais d'inscription, mensualités et autres frais par classe ; réductions (fratrie…) ; **acomptes et paiements partiels répartis automatiquement** (inscription puis mois les plus anciens) ; échéancier payé / partiel / impayé / en retard ; reçus numérotés avec montant en lettres et **QR code de vérification** ; MTN MoMo, Airtel Money, espèces, virement, chèque ; rapport de caisse par mode, par caissier et par classe ; dépenses |
| **3. Pédagogie** | Classes, matières et coefficients, enseignants (avec compte d'accès), emplois du temps (détection des conflits), évaluations et notes, moyennes pondérées, rangs, mentions, **bulletins imprimables** (moyenne annuelle au 3e trimestre) |
| **4. Présences** | Appel par classe en quelques clics, retards, justificatifs, élèves les plus absents, absences et retards des enseignants |
| **5. Documents** | Certificat de scolarité, attestation de paiement, fiche d'inscription, listes de classe (simple, feuille d'appel, contacts, paiements), tous imprimables ou exportables en PDF |
| **6. Direction** | Tableau de bord : effectifs, encaissements du jour et du mois, impayés, taux de recouvrement. Rapports par classe, recettes et dépenses par mois, résultats scolaires, journal d'activité |
| **7. Parents** | Confirmation **automatique** de chaque paiement (montant, n° de reçu, reste à payer), rappels d'impayés personnalisés (un élève ou tous), avis d'absence, messages de réunion par classe, modèles modifiables. **Espace parents** (téléphone + code) pour suivre paiements, notes et absences |

### Contre les détournements d'argent
- Le parent reçoit un SMS ou un message WhatsApp à **chaque** encaissement, avec le reste à payer. Il voit aussi tout dans l'espace parents.
- Chaque reçu porte un code et un QR code : la page publique `/v/<code>` dit si le reçu est authentique, annulé ou inconnu (faux).
- Un paiement ne peut jamais être supprimé. Seul le directeur peut l'**annuler**, et il doit donner un motif ; l'annulation reste visible.
- Les références Mobile Money en double sont refusées, tout comme un montant supérieur au reste à payer.
- Un journal d'activité garde la trace des encaissements, annulations, réductions, modifications de frais et de coordonnées des parents.
- Rôles : **directeur**, **comptable**, **secrétaire**, **enseignant**. Seul le directeur accorde des réductions et annule des paiements.

### Abonnement (SaaS)
- Plusieurs établissements sur la même plateforme, avec des données strictement séparées.
- Création en libre-service (`/inscription`) avec **30 jours d'essai**.
- Formules (`src/lib/plans.js`, prix modifiables) : Essentiel 15 000 FCFA/mois (200 élèves, messages via lien WhatsApp), Standard 30 000 (600 élèves, SMS automatiques), Premium 50 000 (illimité). En annuel, 2 mois sont offerts.
- Quand l'abonnement expire, les données restent consultables mais toute modification est bloquée.
- Le super-administrateur (`/admin`) suit les écoles, le revenu mensuel et les essais, et enregistre les paiements d'abonnement, ce qui prolonge l'échéance.

## Démarrage

Prérequis : Node.js 22.13 ou plus (la base SQLite intégrée à Node est utilisée, rien d'autre à installer).

```bash
npm install
npm run seed     # base de démonstration locale (EFFACE data/kelasi.db ; ne fait rien si NODE_ENV=production)
npm start        # http://localhost:3000
npm test         # tests automatisés
```

Comptes de démonstration :

| Rôle | Identifiant | Mot de passe |
|---|---|---|
| Super-admin plateforme (local uniquement) | admin@kelasi.app | kelasi2026 |
| Directeur | directeur@palmiers.cg | demo2026 |
| Comptable | caisse@palmiers.cg | demo2026 |
| Secrétaire | secretariat@palmiers.cg | demo2026 |
| Enseignant | enseignant@palmiers.cg | demo2026 |
| Parent (`/parent`) | le numéro affiché par `npm run seed` | 123456 |

En ligne, le super-admin de démonstration n'existe pas : le vrai compte est créé à partir de `SUPERADMIN_LOGIN` / `SUPERADMIN_PASSWORD`.

## Mise en production (Render ou autre hébergeur)

Deux services distincts sont recommandés :

| | Site de démonstration | Site réel (écoles clientes) |
|---|---|---|
| Commande de démarrage | `npm start` | `npm start` |
| `NODE_ENV` | `production` | `production` |
| `DEMO_MODE` | `1` (école fictive créée si la base est vide) | *(absent)* |
| `SUPERADMIN_LOGIN` / `SUPERADMIN_PASSWORD` | facultatif | obligatoire (12 caractères min.) |
| `BASE_URL` | URL du site | URL du site |
| Disque persistant | inutile | **obligatoire**, monté sur `/var/data`, avec `DB_PATH=/var/data/kelasi.db` |
| Stockage externe des sauvegardes | inutile | fortement recommandé (`BACKUP_S3_…`) |

Ne jamais utiliser `npm run seed` comme commande de démarrage d'un site réel.

### Sauvegardes et restauration
- Une copie complète de la base est faite chaque jour (`VACUUM INTO`) dans `BACKUP_DIR` (par défaut le dossier `backups/` à côté de la base), les 14 dernières sont gardées.
- Avec `BACKUP_S3_*`, chaque copie est aussi envoyée vers un stockage compatible S3 (Cloudflare R2 : 10 Go gratuits).
- Le super-admin voit, lance et télécharge les sauvegardes dans *Plateforme › Sauvegardes*.
- **Restaurer** : arrêter le service, remplacer le fichier `DB_PATH` par la copie choisie (supprimer `kelasi.db-wal` et `kelasi.db-shm`), redémarrer.

### Sécurité
- Mots de passe hachés (scrypt), jetons de session stockés sous forme d'empreinte SHA-256, cookies `HttpOnly`/`SameSite`/`Secure`.
- Jeton CSRF sur tous les formulaires ; politique de sécurité du contenu stricte (aucun script en ligne), HSTS, `X-Frame-Options`.
- Limitation des tentatives enregistrée en base : 8 erreurs par compte ou 30 par adresse IP → blocage 15 min ; code parent : 5 erreurs par numéro → blocage 30 min et alerte au directeur.
- Double authentification (application TOTP + 8 codes de secours) : obligatoire pour le super-admin, recommandée aux directeurs et comptables.
- Mot de passe oublié : code à 6 chiffres par SMS (15 min, 5 essais), toutes les sessions sont fermées après changement.
- Assistance : le super-admin peut attribuer un mot de passe provisoire à un utilisateur d'école (journalisé).
- Isolation stricte des établissements (`school_id` sur chaque requête), paiements jamais supprimés, journal d'activité.
- Export CSV protégé contre l'injection de formules.
- Récupération du super-admin : redémarrer une fois avec `SUPERADMIN_RESET=1` (nouveau mot de passe = `SUPERADMIN_PASSWORD`, 2FA désactivée), puis retirer la variable.

## Configuration (variables d'environnement)

| Variable | Rôle |
|---|---|
| `PORT` | Port HTTP (3000 par défaut) |
| `DB_PATH` | Fichier SQLite (`data/kelasi.db` par défaut) ; à sauvegarder régulièrement |
| `BASE_URL` | URL publique (ex. `https://ecole.kelasi.app`), utilisée dans les SMS et les QR codes |
| `NODE_ENV=production` | Cookies sécurisés (HTTPS), HSTS, `npm run seed` désactivé |
| `DEMO_MODE=1` | Site de démonstration : école fictive créée si la base est vide, comptes affichés sur la page de connexion, réglages de sécurité verrouillés |
| `SUPERADMIN_LOGIN`, `SUPERADMIN_PASSWORD` | Compte super-admin créé au démarrage s'il n'existe pas (mot de passe : 12 caractères min.) |
| `SUPERADMIN_RESET=1` | Réinitialise le super-admin au prochain démarrage (à retirer ensuite) |
| `BACKUP_DIR`, `BACKUP_KEEP` | Dossier et nombre de sauvegardes locales (14 par défaut) ; `BACKUP_DISABLED=1` pour les couper |
| `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_REGION`, `BACKUP_S3_ACCESS_KEY`, `BACKUP_S3_SECRET_KEY` | Copie externe des sauvegardes (Cloudflare R2, Backblaze B2, AWS S3…) |
| `SMS_PROVIDER` | `log` (par défaut : messages seulement enregistrés) ou `http` |
| `SMS_HTTP_URL`, `SMS_HTTP_TOKEN`, `SMS_SENDER` | Passerelle SMS HTTP (agrégateur local) : `POST {to, from, message}` en JSON avec `Authorization: Bearer` |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | API WhatsApp Cloud (Meta). Hors fenêtre de 24 h, Meta exige des modèles de messages approuvés |
| `PAY_MTN_NUMBER`, `PAY_AIRTEL_NUMBER` | Numéros affichés pour payer l'abonnement |

Sans fournisseur SMS configuré, ou avec la formule Essentiel, les messages sont préparés avec le statut « à envoyer ». L'écran *Messages aux parents* propose alors un bouton WhatsApp ou SMS pré-rempli.

`src/lib/notify.js` contient une passerelle générique. Pour un fournisseur précis (agrégateur SMS congolais, Orange, Twilio…), il suffit d'adapter `sendSms()`.

## Architecture

```
src/
  server.js, app.js        Express, sécurité (CSRF, en-têtes), routes
  db/schema.sql, index.js  SQLite (node:sqlite), multi-établissements via school_id
  lib/finance.js           échéancier, répartition des paiements, soldes, retards
  lib/grades.js            moyennes, coefficients, rangs, mentions
  lib/notify.js            SMS / WhatsApp, modèles de messages
  lib/services.js          inscriptions, paiements/reçus, annulations, rappels, codes parents
  lib/plans.js             formules d'abonnement
  lib/totp.js, throttle.js double authentification, limitation des tentatives
  lib/backup.js            sauvegardes quotidiennes et envoi S3
  lib/bootstrap.js, demo.js super-admin au démarrage, données de démonstration
  routes/                  public, parent, admin, security, school/*
views/                     pages EJS (school/, parent/, admin/, print/ pour les documents)
scripts/seed.js            données de démonstration
test/                      tests (node:test)
```

## Pistes pour la suite
- Paiement en ligne par les parents (API MTN MoMo / Airtel Money) avec reçu automatique.
- Paiement automatique de l'abonnement par Mobile Money.
- Application mobile hors ligne (PWA) pour les zones à faible connexion.
- Passage à PostgreSQL au-delà de quelques centaines d'écoles.
- Audit de sécurité externe (test d'intrusion) avant la mise en service à grande échelle.
