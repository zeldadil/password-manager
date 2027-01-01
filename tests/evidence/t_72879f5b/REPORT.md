# Revue de sécurité avant release — SEC-001 confronté à master (t_72879f5b)

- **Base revue** : `master` `6765249774eeaed83a800076587680f4142686d5` (2027-01-01 11:47 UTC), clone frais.
- **Référentiel** : `architecture/adr/SEC-001-threat-model.md` (7 vecteurs, 9 décisions, AR-1…AR-6, notes du 2026-12-30
  comprises) et `tests/security/NEGATIVE_TEST_CHECKLIST.md` (76 cas), lus avec ADR-005/007/008/010/012/013.
- **Auteur** : qa (dispatcher worker). Node v22.23.4 (majeure de la CI), pnpm 9.12.0.
- **Légende** : **OK** = implémentée, avec la preuve citée ; **Partielle** = une partie manque ; **Absente** ;
  **N/A** = hors du périmètre livré (avec la raison : remplacée par un ADR, phase 2 extension non construite, phase 4) ;
  **Remplacée** = la mesure d'origine a été remplacée par une décision ultérieure, et c'est le remplaçant qui est jugé.

## 1. Ce qui a été exécuté (transcripts dans ce dossier)

| # | Commande (sur master) | Résultat |
|---|---|---|
| 01 | `pnpm --filter @password-manager/crypto run test` | 5 fichiers, **150/150** |
| 02 | `pnpm --filter @password-manager/api run test` | 51 fichiers, **1285/1285** |
| 03 | `pnpm --filter @password-manager/web run test` | 72 fichiers, **1036/1036** |
| 04 | `pnpm test:integration` | api 1285/1285, web 50/50, racine 38/38 |
| 05 | `pnpm audit --prod` | **0 high/critical** ; 5 moderate + 5 low → carte `t_c8c0654d` |
| 06 | `gitleaks detect --redact -c .gitleaks.toml` | `origin/master` seul : **no leaks found** ; toutes refs (= ce que lance le workflow hebdomadaire) : 2 formes faux positif sur 2 branches hors master, qui feront échouer le run du 2027-01-04 → `t_7a4e5e55` |
| 07 | `node scripts/qa/validate-checklist.mjs …` | PASS (76 cas) |
| 08 | `node scripts/qa/scan-test-data.mjs` | **FAIL**, 19 findings, et non lancé en CI → `t_369122b2` |
| 09 | `pnpm --filter @password-manager/web run lint` | OK |
| 10 | `pnpm typecheck` | OK (crypto, api, web) |
| 11 | Playwright `security-xss`, `security-tamper`, `security-csp`, `session-expiry`, `rate-limit` — web-chromium + web-firefox | **46/46** (23 tests × 2 moteurs). WebKit non lancé : ne démarre pas sur cet hôte (libs gtk4/gstreamer manquantes) |
| 12 | Log du run planifié 52303500589 (`secret-scan-full-history.yml`) | checkout de `origin/master` = `3e7ef63` : **correct**, master n’a reçu aucun commit entre le 2026-11-03 et le 2026-12-28 (`git log origin/master --since=2026-11-04` : 33 commits le 12-29, 40 le 12-30, 24 le 12-31, 3 le 01-01). Voir §10 |
| 13 | Sonde QA `qa-probe-t72879f5b.test.ts` (3 cas, jamais fusionnée) | P1 logger coupé hors dev ; P2 rejeu refresh ; P3 jeton après lock — voir §6 |

Non exécuté : aucune pile Docker lancée (le déploiement ADR-012 a été vérifié par t_d8d4dcc4 ; je cite ses preuves) ;
aucun test d'extension (l'extension n'existe pas, voir V3).

## 2. SEC-001 — les 7 vecteurs, mesure par mesure

### V1 — Accès aux fichiers / sauvegardes

| Mesure | Statut | Preuve |
|---|---|---|
| Fichier de base réservé à l'utilisateur de l'API | **Partielle** | Conteneur en uid 10001, `read_only`, `cap_drop: ALL` (`compose.yaml:23-30`) ; mais `pm.db` créé en `0644` (pas d'umask : `apps/services/api/Dockerfile:67`, `src/db.ts:23` ; constat `-rw-r--r-- pm pm` dans `tests/evidence/t_d91d323b/`) → `t_8ec891a1` |
| Sauvegardes chiffrées avec une clé distincte (D8) | **Absente** | Aucune fonction de sauvegarde sur master ; déjà couvert par `t_1ef5e5c8` (ADR-015), `t_41f1c1ec` (BE), `t_148caf70` (QA) — pas de nouvelle carte |
| Aucun secret en clair sur disque, seulement du ciphertext AEAD | **OK** | Le serveur ne reçoit jamais le mot de passe ni la clé (ADR-008 C §8) ; secrets de ressources chiffrés côté client (`api/resources.ts:201`, ADR-010) ; `tests/security-be003.test.ts:218` (métadonnées chiffrées absentes des réponses) ; `authProof` jamais stocké (`auth/unlock.ts:193`, `verify-proof.ts` zéroïse) |
| Scan de secrets en CI | **OK** | `secret-scan` (gitleaks + truffleHog) sur chaque PR (`ci.yml:282-340`) + scan complet hebdomadaire (dernier run vert le 2026-12-28 sur le tip de master d’alors) ; 2 formes faux positif sur des branches hors master rendront le prochain run rouge → `t_7a4e5e55` (Basse) |
| Pas de ciphertext/clé/sel/jeton dans les logs | **OK** | Le logger ne journalise pas les corps ; `error-handler.ts:43-56` rédige ; `tests/auth/unlock-security.test.ts:208`, `change-password-security.test.ts:297` (capture complète des logs) |

### V2 — Compromission partielle de l'API

| Mesure | Statut | Preuve |
|---|---|---|
| Requêtes paramétrées, validation d'entrée, pas de SQL brut | **OK** | Drizzle partout ; validateurs stricts (`auth/*-body.ts`, `routes/resource-body.ts`) ; `LIKE` échappé (`routes/resources.ts:280-284`) ; `tests/query.test.ts`, `resource-body.unit.test.ts` |
| Chiffrement opt-in des métadonnées dès la V1 | **Partielle** | Drapeau `metadataEncrypted` géré par l'API ; aucun format client ni UI (`grep metadataEncrypted apps/web/src` → 0) → `t_42f00b99` |
| Contrôle des permissions à chaque accès | **OK** | `middleware/auth-guard.ts:44-60`, `services/permissions.ts`, `routes/resources.ts:251-259` ; `tests/permissions.test.ts`, `folders.test.ts:384,673-845`, `resources.test.ts:520,706,757`, `security-be003.test.ts:115-198` |
| JWT court (15 min) + rotation du refresh token | **OK** (rotation) / **Partielle** (rejeu) | `auth/unlock.ts:64`, `auth/refresh.ts:198-228` ; `tests/auth/refresh.test.ts:117,138` ; le rejeu d'un jeton tourné ne révoque pas la session (sonde P2) → `t_b2f8021e` |
| Pas de stack trace en production | **OK** | `middleware/error-handler.ts:129-159` ; `tests/error-handler.test.ts:147,217` |

### V3 — Extension hostile / page malveillante

| Mesure | Statut | Preuve |
|---|---|---|
| Permissions minimales de l'extension | **OK (statique)** / non testée | `apps/browser-firefox/manifest.json` : `activeTab`, `scripting`, `storage`, hôte API seul. Aucun code d'extension : seuls `manifest.json` + `package.json` existent |
| CSP extension `script-src 'self'; object-src 'none'` | **OK (statique)** | `manifest.json` `content_security_policy` |
| Validation d'origine du background, autofill sur action explicite, pas de crypto dans les content scripts, clé en mémoire du background seulement | **N/A — extension non construite** | Cartes existantes en triage : BR-001a…i, BR-002a…h (`t_4f42e589` origine, `t_b1a8b77e` durée de vie de la clé, `t_7b33595a` tests sécurité), BR-003a…g |
| Cookie de session Secure/HttpOnly/SameSite | **Remplacée** | Pas de cookie : jetons en mémoire JS seulement (`api/tokenStore.ts`, ADR-002 §4.2), clé de coffre `CryptoKey` non extractible (ADR-008 C §8) ; risque XSS porté par la CSP ci-dessous |
| CSP de l'app web (décision t_c1c9b52e) | **OK** | `apps/web/csp.ts:17-24`, `vite.config.ts:32-37`, Caddy généré depuis la même constante (`deploy/web/Dockerfile:38-42`) ; `apps/web/csp.test.ts`, E2E `security-csp.spec.ts` 5 tests × 2 moteurs verts (run 11) |
| Défenses XSS (React, pas de `document.write`) | **OK** | E2E `security-xss.spec.ts` (contrôle positif + saisie formulaire + charge via l'API) verts (run 11) |

### V4 — Fuite par logs / erreurs / URL / télémétrie

| Mesure | Statut | Preuve |
|---|---|---|
| Aucun secret réel nulle part | **OK** | gitleaks master propre (run 06) ; fixtures synthétiques (`tests/fixtures/`) ; l'outil AR-4 est rouge et hors CI → `t_369122b2` |
| Stack traces retirées en production | **OK** | voir V2 |
| Endpoints d'auth en POST, secrets jamais dans l'URL | **OK** | `/auth/register|prelogin|unlock|refresh|lock|change-password` tous POST (`auth/*.ts`) ; jeton en en-tête `Authorization` (`api/client.ts:189`) |
| Logs structurés avec rédaction des champs sensibles | **OK (par construction)** / **Partielle (prod)** | Aucun corps journalisé, `redactSecrets` sur messages ; **mais en production le logger est coupé** (`server.ts:69`) : les événements de sécurité et les 5xx ne sont écrits nulle part (sonde P1) → `t_3dde3705` |
| Pas de télémétrie tierce | **OK** | Aucun SDK ni beacon dans `apps/web/src` ; `connect-src 'self'` dans la CSP ; pas de test dédié de scan du bundle (voir LEAK-08) |
| Lint interdisant `console.log` (atténuation du risque résiduel) | **Absente** | Aucune règle `no-console` ; lint API = `prettier --check . \|\| true` (ne peut pas échouer) → `t_1dd4225c` |

### V5 — Appareil volé / session déverrouillée

| Mesure | Statut | Preuve |
|---|---|---|
| Auto-lock 15 min | **OK** | `config.ts:58`, `middleware/auth-guard.ts:27-36`, `auth/refresh.ts:180-190` ; E2E `session-expiry.spec.ts` 2 tests × 2 moteurs (run 11) ; `components/AutoLockBanner.test.tsx` |
| Bouton de verrouillage | **OK** | `components/layout/Header.test.tsx:73-95` ; `POST /auth/lock` révoque session + refresh token (`auth/lock.ts:115-129`) ; jeton d'accès encore valide refusé ensuite sur `/api/v1` (sonde P3) |
| Clé effacée de la mémoire de l'extension | **N/A — extension non construite** | BR-002e `t_b1a8b77e` |
| Clé effacée côté web au verrouillage | **OK** | `auth/MasterPasswordForm.test.tsx:181,196`, `components/ResourceDetailModal.test.tsx:433-485` |
| Rien en clair dans localStorage/IndexedDB | **OK** | E2E `security-tamper.spec.ts:239` (prémisse, 2 moteurs), `ResourceDetailModal.test.tsx:513,527`, `PasswordGeneratorPanel.test.tsx:191` |

### V6 — Mot de passe maître oublié

| Mesure | Statut | Preuve |
|---|---|---|
| Pas de récupération côté serveur | **OK** | Le serveur ne détient ni clé ni matériel dérivable (ADR-008 A §5, C §8) |
| Recovery kit conçu avant la V1 | **Absente / contradiction** | V6 dit « must be designed before V1 ships », D7 + ADR-008 C §4 disent « out of V1 » ; aucune carte de conception → `t_3238d0f3` |
| Avertissement à l'inscription | **Absente** | `pages/RegisterPage.tsx` : aucun texte sur la perte du mot de passe ; seule note = « never leaves this device » (`auth/AuthLayout.tsx:102`) → `t_3d558494` |

### V7 — Sauvegarde corrompue / migration ratée

| Mesure | Statut | Preuve |
|---|---|---|
| Sauvegardes chiffrées (D8) | **Absente** | cartes existantes `t_1ef5e5c8`, `t_41f1c1ec`, `t_148caf70` |
| Chaque migration a un plan de rollback, scripts up/down testés | **Partielle** | Up seulement (`migrations/0000…0005`) ; échec atomique testé (`tests/migration-be-opb2.test.ts:352`) ; pas de down ni de plan → `t_b92bb423` |
| Versionnage des formats | **OK** | Protocole `pm-v1` (ADR-008), charge de secret `v = 1` refusée sinon (`packages/crypto/tests/resource-secret.test.ts:276,296`) |
| Empreinte de sauvegarde + restauration testée | **Absente** | cartes ADR-015 ci-dessus |
| Pas de mise à jour destructive en place | **Partielle** | Écritures transactionnelles ; pas de relecture/vérification avant écrasement (PATCH ressource, re-wrap au changement de mot de passe) → `t_b92bb423` |

## 3. SEC-001 — les 9 décisions crypto

| Décision | Statut | Preuve |
|---|---|---|
| D1 KDF Argon2id (64 MiB, t=3, p=4, 32 o), sel aléatoire ; côté navigateur seulement (note t_48a60ab5) | **OK** | `packages/crypto/src/kdf-params.ts` ; `argon2id-conformance.test.ts` (RFC 9106 + vecteurs figés), E2E `argon2id-conformance.spec.ts` (CI) ; le client refuse d'autres paramètres venant du serveur (`auth/pmV1.ts:186,335` ; `pmV1.test.ts:399`, `changePassword.test.ts:412`) ; aucun Argon2 côté serveur (`unlock-security.test.ts:115`) |
| D2 AES-256-GCM, clé de coffre 32 o aléatoires enveloppée | **OK** | `client-derivation.ts` (WebCrypto), `client-derivation.test.ts:289-375` |
| D3 Hiérarchie de clés (ADR-007 B, ADR-008 A §1-§2) | **OK** | HKDF à infos `pm-v1/` distinctes (`client-derivation.test.ts:81-96`), clé non extractible (`:518-585`) ; le serveur ne stocke que la clé enveloppée + `verifierHash` |
| D4 IV 12 o aléatoire par chiffrement ; détection de réutilisation journalisée et alertée | **Partielle** | IV `getRandomValues` (`resource-secret.test.ts:192-218`) ; réutilisation refusée en 409 (`tests/resources-client-id.test.ts:276-300`) **mais l'événement n'est pas écrit en production** (sonde P1) → `t_3dde3705` |
| D5 Tag GCM vérifié, AAD de liaison, erreur générique | **OK** | AAD `pm-v1/resource-secret/<id>` (`resource-secret.test.ts:155-180,221`) ; erreurs identiques (`:296-342`) ; E2E `security-tamper.spec.ts` 14 variantes × 2 moteurs (run 11) |
| D6 Cycle lock/unlock (remplacé par ADR-007 B / ADR-008 A §3, C §8) | **OK** | prelogin + prove (`auth/prelogin.ts`, `auth/unlock.ts`) ; clé uniquement dans la session client ; lock = révocation serveur + effacement client (V5) |
| D7 Recovery kit (hors V1, ADR-008 C §4) | **N/A V1** / contradiction avec V6 | colonnes `recovery_kit_*` NULL ; `t_3238d0f3` |
| D8 Sauvegarde chiffrée côté client | **Absente** | cartes ADR-015 ; l'export utilisateur chiffré est en phase 4 (corps de `t_1ef5e5c8`) |
| D9 Pont extension (clé, mot de passe, ciphertext jamais sur le pont) | **N/A — extension non construite** | BR-002a…h ; ADR-005 §6 |

## 4. Règles absolues

| Règle | Statut | Preuve |
|---|---|---|
| AR-1 Pas de crypto maison | **OK** | WebCrypto + `node:crypto` + `argon2-browser` épinglé (ADR-009) ; JWT HS256 = HMAC de `node:crypto`. Reste un second module JWT mort dans `packages/crypto/src/jwt.ts` (comparaison `!==` non constant-time) → `t_5702439c` |
| AR-2 Aucun secret réel nulle part | **OK** | run 06 ; rédaction ; preuves supprimées du corps avant erreur (`tests/auth/proof-strip-on-error.test.ts`) |
| AR-3 Tests positifs + négatifs par changement crypto | **OK** | voir §3 (chaque mode d'échec testé séparément, tag/ciphertext/IV octet par octet) |
| AR-4 Données synthétiques seulement | **Partielle** | fixtures synthétiques ; outil d'application rouge et hors CI → `t_369122b2` |
| AR-5 Migrations up/down + rollback | **Partielle** | `t_b92bb423` |
| AR-6 Double signature architect + qa sur la frontière crypto | **OK (procédure)** | gate `QA_SIGN_OFF_GATE.md` R7 (cartes « security-track ») ; hors code |

## 5. NEGATIVE_TEST_CHECKLIST.md rejouée (76 cas)

« Rejouée » = pour chaque cas, test réel retrouvé sur master **et exécuté dans les runs 01-04/11/13** (tous verts), ou
constat d'absence / de non-applicabilité. Les chemins « owning test path » du document n'existent en grande partie
pas (`tests/security/*.test.ts`, `packages/crypto/src/**/__tests__/`) : la colonne Preuve donne le test réel.
Le décalage du document lui-même est suivi par `t_615c6c79`.

### 5.1 Ciphertext altéré

| ID | Résultat | Preuve (test réel) |
|---|---|---|
| CRY-01 | PASS | `crypto/tests/resource-secret.test.ts:236`, `client-derivation.test.ts:339`, `crypto.test.ts:128`, E2E `security-tamper` |
| CRY-02 | PASS | `resource-secret.test.ts:226`, `client-derivation.test.ts:329,366` (tag tronqué) |
| CRY-03 | PARTIAL — détection PASS, journal perdu en prod | `resources-client-id.test.ts:276-300` ; événement perdu en prod (P1) → `t_3dde3705` |
| CRY-04 | PASS | `client-derivation.test.ts:366`, `resource-secret.test.ts:296` (blob malformé) |
| CRY-05 | PASS | `resource-secret.test.ts:221`, `:162-168` (AAD réellement appliquée) |
| CRY-06 | PASS | `resource-secret.test.ts:246`, `client-derivation.test.ts:349` |
| CRY-07 | PASS | `resource-secret.test.ts:276,296` (`v ≠ 1` → même erreur) |
| CRY-08 | PASS (remplacée) | Plus de KDF serveur : `client-derivation.test.ts:199` (autre mot de passe → déballage impossible), `tests/auth/unlock.test.ts` + `wrong-password.test.ts:115` (401 identique) |
| CRY-09 | PASS | client : `pmV1.test.ts:399`, `changePassword.test.ts:412` ; serveur : `kdf-validation.unit.test.ts` |
| CRY-10 | PARTIAL — voir CRY-03 | voir CRY-03 |

### 5.2 Abus d'authentification

| ID | Résultat | Preuve |
|---|---|---|
| AUTH-01 | PASS | `tests/auth/wrong-password.test.ts:115`, E2E `rate-limit.spec.ts` |
| AUTH-02 | PARTIAL — login PASS, inscription 409 | prelogin à faux paramètres stables (`prelogin.test.ts`), unlock HMAC + comparaison même sur compte inconnu (`unlock-security.test.ts:160-179`) ; **mais** l'inscription répond 409 → `t_527182b2` |
| AUTH-03 | PASS (adaptée) | champ `authProof` : `unlock-body.unit.test.ts`, `proof-strip-on-error.test.ts:107` |
| AUTH-04 | N/A V1 | pas de MFA |
| AUTH-05 | PASS | `resources.test.ts:194`, `folders.test.ts:157`, `tags.test.ts:82`, `lock.test.ts:155-160` |
| AUTH-06 | PASS | `jwt.test.ts:57`, `security.test.ts:294` |
| AUTH-07 | PASS | `jwt.test.ts:35,43`, `security.test.ts:266-306` |
| AUTH-08 | PASS | `security.test.ts:167` ; `/api/v1` après lock → 401 (sonde P3) ; `token-gen.test.ts:80` |
| AUTH-09 | PARTIAL — pas de `aud`/`iss` | `security.test.ts:240,251` (alg=none, HS512) ; pas de claim `aud`/`iss` (service unique — non retenu comme écart) |
| AUTH-10 | **FAIL** — rejeu refusé, famille non révoquée | rejeu refusé (`security.test.ts:139,220`) mais la session n'est pas révoquée (sonde P2) → `t_b2f8021e` |
| AUTH-11 | PASS | `refresh.test.ts:158,245`, `token-gen.test.ts:117-173` |
| AUTH-12 | PASS (adaptée) | pas de `/auth/logout` ; `/auth/lock` idempotent (`lock.test.ts:93`, P3) |
| AUTH-13 | PASS (adaptée) | révocation serveur + effacement client : `lock.test.ts:81`, `MasterPasswordForm.test.tsx:181`, P3 |
| AUTH-14 | PASS | `refresh.test.ts:169,196`, E2E `session-expiry.spec.ts` |
| AUTH-15 | PASS | `unlock-body.unit.test.ts:78`, `register-body.unit.test.ts:72` |
| AUTH-16 | PARTIAL — prelogin + lockout PASS, register sans limite | `prelogin.test.ts`, `wrong-password.test.ts` (5 échecs, concurrence :194) ; aucune limite sur `/auth/register` → `t_527182b2` |

### 5.3 Vecteurs de fuite

| ID | Résultat | Preuve |
|---|---|---|
| LEAK-01 | PASS | `unlock-security.test.ts:208`, `change-password-security.test.ts:297` (capture de logs complète) |
| LEAK-02 | PASS | `error-handler.test.ts:147,217` |
| LEAK-03 | PASS | `resource-secret.test.ts:296-342`, `client-derivation.test.ts:357` |
| LEAK-04 | PARTIAL — OK par construction, pas de test dédié | routes d'auth POST ; pas de test de scan d'URL dédié |
| LEAK-05 | N/A (remplacée) | ADR-008 A §3.1/§3.2 renvoie sel, paramètres et clé enveloppée par conception ; pas de `GET /users/{id}` |
| LEAK-06 | PASS | `security-be003.test.ts:218,282` ; le serveur ne détient pas de clair |
| LEAK-07 | PASS (web) / N/A (extension) | E2E `security-tamper.spec.ts:239`, `ResourceDetailModal.test.tsx:513,527` |
| LEAK-08 | PARTIAL — OK par construction, test absent | aucun SDK/beacon, `connect-src 'self'` ; pas de scan de bundle (noté dans `t_615c6c79`) |
| LEAK-09 | **FAIL** | aucune règle `no-console` → `t_1dd4225c` |
| LEAK-10 | PASS | gitleaks + truffleHog par PR et scan complet hebdomadaire ; master propre (run 06b). Prochain run hebdo attendu rouge sur 2 faux positifs de branches → `t_7a4e5e55` |
| LEAK-11 | PASS | `resource-secret.test.ts:342` |

### 5.4 Contournement de permissions

| ID | Résultat | Preuve |
|---|---|---|
| PERM-01 | PASS | `resources.test.ts:520`, `folders.test.ts:384`, `security-be003.test.ts:115-198` (404 identiques) |
| PERM-02 | PASS | `folders.test.ts:703,845`, `permissions.test.ts:436` |
| PERM-03 | N/A phase 4 | aucune route `/permissions` (`src/routes/`) |
| PERM-04 | N/A phase 4 | idem |
| PERM-05 | N/A phase 4 | idem |
| PERM-06 | PASS | `include_deleted` limité au coffre de l'appelant (`routes/resources.ts:478-489`), `resources.test.ts:421` |
| PERM-07 | PASS | `permissions.test.ts:491-554` (« where possible ») |
| PERM-08 | N/A (question ouverte ADR-003 Q2) | aucune règle de conflit décidée ; pas d'écart tant que le partage n'existe pas |
| PERM-09 | PASS | `folders.test.ts:274,295`, `resources.test.ts:374`, validation tag/dossier par coffre (`routes/resources.ts:360-376`) |
| PERM-10 | PASS | `folders.test.ts:755` ; listes filtrées par coffre (`routes/resources.ts:488`) |
| PERM-11 | PASS (groupes en lecture) | `folders.test.ts:792-845`, `permissions.test.ts:333` |
| PERM-12 | N/A phase 4 | pas de suppression de groupe |

### 5.5 Usurpation d'origine (pont / extension)

| ID | Résultat | Preuve |
|---|---|---|
| ORG-01 … ORG-13 | N/A — extension non construite | aucun code dans `apps/browser-firefox/` ; cartes BR-001e/f, BR-002a…h, BR-003a…f en triage |
| ORG-14 | PARTIAL — manifeste conforme, test absent | manifeste conforme ; pas de test de diff de permissions → BR-001g `t_2154551e` |
| ORG-15 | PASS (web) / statique (extension) | `apps/web/csp.test.ts`, E2E `security-csp.spec.ts` (run 11) ; CSP du manifeste présente, non testée |

### 5.6 Compléments

| ID | Résultat | Preuve |
|---|---|---|
| WEB-01 | PASS | E2E `security-xss.spec.ts` 3 tests × 2 moteurs (run 11) |
| WEB-02 | PASS | `RequireAuth.test.tsx:40,69`, `App.integration.test.tsx:258` |
| WEB-03 | PASS | `api/optimisticEdit.test.ts`, `VaultPage.optimistic.test.tsx` (suite 03) |
| WEB-04 | PASS | `ResourceDetailModal.test.tsx:444,485`, `optimisticEdit.test.ts:178`, `ResourceForm.test.tsx:647` |
| WEB-05 | PASS | `RequireAuth.test.tsx:54` |
| EXT-01, EXT-02 | N/A — extension non construite | BR-003a `t_4b263ba0`, BR-003e `t_8e4c8bfa` |
| MIG-01 | PASS | `migration-be-opb2.test.ts:352` (annulation atomique) |
| MIG-02 | **FAIL** | aucun script down → `t_b92bb423` |
| MIG-03 | N/A (sauvegarde absente) | ADR-015 `t_1ef5e5c8` / `t_148caf70` |
| MIG-04 | N/A (sauvegarde absente) | idem |
| MIG-05 | PARTIAL | pas de migration de re-chiffrement à ce jour ; écritures atomiques sans vérification → `t_b92bb423` |

**Bilan checklist** (calculé par `tally.sh` sur `checklist-status.csv`, sortie `tally.txt` : les 76 identifiants du
CSV sont exactement ceux du document) : **40 PASS** (les lignes adaptées/remplacées sont jugées sur le remplaçant),
**9 PARTIAL** (CRY-03, CRY-10, AUTH-02, AUTH-09, AUTH-16, LEAK-04, LEAK-08, ORG-14, MIG-05),
**3 FAIL** (AUTH-10, LEAK-09, MIG-02), **24 N/A** (ORG-01…13 et EXT-01/02 : extension non construite ;
PERM-03/04/05/12 : phase 4 ; PERM-08 : question ouverte ADR-003 ; AUTH-04 : pas de MFA ; LEAK-05 : remplacée par
ADR-008 ; MIG-03/04 : sauvegarde absente). Une ligne mixte est classée à son statut le plus défavorable.

## 6. Sondes (run 13, transcript `13-probe.txt`)

Fichier `qa-probe-t72879f5b.test.ts.txt` (copie exacte de la sonde ; extension `.txt` pour qu'aucune suite ne la
ramasse). Lancée dans `apps/services/api` avec `npx vitest run tests/qa-probe-t72879f5b.test.ts`.

- **P1** — `createServer()` sans option (forme de `src/index.ts`) hors `development` : `server.log` sans niveau
  (logger abstrait no-op), second POST avec le même `secretIv` → 409, **0 octet** écrit sur stdout/stderr.
  Limite : l'interception passe par `process.stdout/stderr.write` ; la conclusion repose d'abord sur `server.ts:69`.
  Contrôle positif : `tests/resources-client-id.test.ts:277` voit l'événement quand un flux est fourni (suite 02 verte).
- **P2** — unlock → refresh(R1)=200 → refresh(R1)=**401** → refresh(R2)=**200**.
- **P3** — GET `/api/v1/resources`=200 → lock=200 → `/api/v1/resources`=**401**, `/api/v1/folders`=**401**, second lock=200.

## 7. Écarts → cartes (toutes en `triage`, créées après recherche de doublons sur titres et corps du board)

| Carte | Agent | Sévérité | Écart |
|---|---|---|---|
| `t_3d558494` | frontend | Moyenne | V6 : pas d'avertissement « mot de passe perdu = coffre perdu » à l'inscription |
| `t_3dde3705` | backend | Moyenne | Logger coupé en production : événement IV réutilisé (D4) et 5xx perdus |
| `t_b2f8021e` | architect | Moyenne | Rejeu d'un refresh token tourné ne révoque pas la session (AUTH-10) |
| `t_b92bb423` | architect | Moyenne | AR-5 : pas de migration down / plan de rollback / cycle CI ; V7 écrasement sans vérification |
| `t_7a4e5e55` | architect | Basse | 2 formes faux positif `generic-api-key` sur 2 branches hors master feront échouer le scan hebdomadaire du 2027-01-04 (constat initial « scan figé » retiré, commentaire 1702) |
| `t_3238d0f3` | architect | Moyenne | V6 (kit conçu avant V1) contre D7/ADR-008 C §4 (hors V1) |
| `t_1dd4225c` | backend | Basse | Pas d'ESLint/`no-console` sur API/crypto/shared ; lint API `\|\| true` |
| `t_8ec891a1` | backend | Basse | `pm.db` en 0644 |
| `t_5702439c` | architect | Basse | `packages/crypto` exporte la dérivation serveur remplacée + un JWT mort non constant-time |
| `t_615c6c79` | architect | Basse | NEGATIVE_TEST_CHECKLIST jamais signée et périmée |
| `t_527182b2` | architect | Basse | `/auth/register` : énumération 409, pas de limite, inscription ouverte |
| `t_42f00b99` | architect | Basse | Chiffrement opt-in des métadonnées sans client ni UI |
| `t_369122b2` | architect | Basse | `scan:test-data` rouge et hors CI |
| `t_c8c0654d` | backend | Basse | `pnpm audit --prod` : 5 moderate + 5 low |

Écarts déjà suivis (pas de nouvelle carte) : extension V3/V5/D9/ORG-*/EXT-* → cartes BR-001…BR-003 en triage ;
sauvegarde V1/V7/D8/MIG-03/04 → `t_1ef5e5c8`, `t_41f1c1ec`, `t_148caf70`.

Aucun écart **critique** ou **haut** : les secrets restent côté client, toutes les suites de sécurité passent, aucun
secret n'est sur master.

## 8. Observations hors SEC-001 (pas de carte : SEC-001 ne les exige pas)

- Le job `sast` (Semgrep) n'a pas `--error` : il publie un SARIF mais ne peut pas échouer.
- Caddy n'envoie pas `Strict-Transport-Security` (instance LAN à certificat interne ; à décider avec ADR-012 si
  l'exposition change).
- Le verrouillage de compte (5 échecs / 15 min, par compte) permet de bloquer un compte tiers en continu : choix
  explicite d'ADR-008 §6 (pas de limite par IP sur unlock), rappelé ici pour la décision de release.
- `hashRefreshToken` utilise une clé HMAC constante (`auth/jwt.ts:172`) : équivalent à un SHA-256 d'un jeton de
  256 bits aléatoires, sans impact.

## 9. Limites de cette revue

- WebKit non exécuté localement (ne démarre pas sur cet hôte) ; la CI l'exécute sur chaque PR.
- Pas de pile Docker lancée pour cette revue ; les constats de déploiement citent t_d91d323b / t_d8d4dcc4.
- Revue de code par lecture + tests existants + 3 sondes ; pas de fuzzing ni de test d'intrusion réseau.

## 10. Correction faite pendant la revue (constat retiré)

J'avais d'abord conclu que le scan hebdomadaire « full history » était figé sur `3e7ef63` (même `headSha` sur cinq
runs planifiés) et j'ai créé `t_7a4e5e55` sur cette base. C'était faux : le log montre que le runner récupère bien
`refs/remotes/origin/master`, qui valait `3e7ef63` parce que master n'a reçu aucun commit entre le 2026-11-03 et le
2026-12-28. Les 100 commits arrivés ensuite sont couverts par les scans de PR et le seront par le run du 2027-01-04.
La carte a été corrigée par un commentaire (id 1702) ; seul le constat des 2 faux positifs sur branches reste.
Leçon appliquée : un `headSha` constant sur un run planifié se vérifie contre `git log <branche> --since`.
