/* ============================================================
   connexion-hors-ligne.js — Connexion SANS internet
   Les comptes sont créés sur Supabase : la toute première connexion d'un
   compte sur un appareil exige donc internet. Ensuite, ce fichier permet de
   se reconnecter (après déconnexion, session expirée, autre compte sur le
   même appareil…) sans aucune connexion.

   Principe : après chaque connexion réussie AVEC internet, l'appareil garde
   une empreinte sécurisée du mot de passe (PBKDF2 + sel aléatoire). Le mot de
   passe lui-même n'est jamais enregistré. Sans internet, le mot de passe saisi
   est comparé à cette empreinte ; s'il correspond, l'application s'ouvre avec
   les données déjà présentes sur l'appareil. Au retour d'internet, la session
   Supabase est rouverte automatiquement et la synchronisation reprend.
   ============================================================ */

const HL_CLE = 'kalanso-connexions-hors-ligne';
const HL_ITERATIONS = 150000;
let hlIdentifiantsEnMemoire = null; // gardés en mémoire vive seulement (jamais écrits), pour rouvrir la session au retour d'internet

function hlNormaliser(id) { return String(id || '').trim().toLowerCase(); }
function hlLire() { try { return JSON.parse(localStorage.getItem(HL_CLE) || '{}') || {}; } catch (e) { return {}; } }
function hlEcrire(obj) { try { localStorage.setItem(HL_CLE, JSON.stringify(obj)); } catch (e) { /* stockage plein ou indisponible */ } }
function hlVersB64(octets) { let s = ''; octets.forEach((o) => { s += String.fromCharCode(o); }); return btoa(s); }
function hlDeB64(b64) { const s = atob(b64); const o = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) o[i] = s.charCodeAt(i); return o; }

function hlDisponible() {
  return typeof crypto !== 'undefined' && !!crypto.subtle && typeof TextEncoder !== 'undefined';
}

async function hlEmpreinte(motDePasse, sel, iterations) {
  const cle = await crypto.subtle.importKey('raw', new TextEncoder().encode(motDePasse), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: sel, iterations }, cle, 256);
  return new Uint8Array(bits);
}

/* Comparaison en temps constant (évite de révéler l'empreinte par le temps de réponse). */
function hlEgaux(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/* Erreur de connexion au serveur (réseau coupé, serveur injoignable) — et non « mot de passe incorrect ». */
function hlEstErreurReseau(erreur) {
  if (!erreur) return false;
  if (erreur.status === 0) return true;
  return /AuthRetryableFetchError|fetch|network|timeout|load failed|hors ligne/i.test(String(erreur.name || '') + ' ' + String(erreur.message || erreur));
}

/* À appeler après une connexion RÉUSSIE avec internet. */
async function hlMemoriser(identifiant, motDePasse, utilisateur) {
  if (!hlDisponible() || !utilisateur || !utilisateur.id) return false;
  const sel = crypto.getRandomValues(new Uint8Array(16));
  const empreinte = await hlEmpreinte(motDePasse, sel, HL_ITERATIONS);
  const comptes = hlLire();
  comptes[hlNormaliser(identifiant)] = {
    u: utilisateur.id, e: utilisateur.email || hlNormaliser(identifiant),
    s: hlVersB64(sel), h: hlVersB64(empreinte), i: HL_ITERATIONS, d: Date.now()
  };
  hlEcrire(comptes);
  return true;
}

/* Vérifie un identifiant + mot de passe sans internet.
   Retourne { ok:true, user:{id,email} } ou { ok:false, raison:'indisponible'|'inconnu'|'profil'|'mot_de_passe' }. */
async function hlVerifier(identifiant, motDePasse) {
  if (!hlDisponible()) return { ok: false, raison: 'indisponible' };
  const compte = hlLire()[hlNormaliser(identifiant)];
  if (!compte) return { ok: false, raison: 'inconnu' };
  let empreinte;
  try { empreinte = await hlEmpreinte(motDePasse, hlDeB64(compte.s), compte.i || HL_ITERATIONS); } catch (e) { return { ok: false, raison: 'indisponible' }; }
  if (!hlEgaux(empreinte, hlDeB64(compte.h))) return { ok: false, raison: 'mot_de_passe' };
  // Le profil (nom, rôle, école) doit lui aussi être présent sur l'appareil
  const cleProfil = (typeof PROFILE_CACHE_KEY !== 'undefined' ? PROFILE_CACHE_KEY : 'ecole-bf-profil-cache') + ':' + compte.u;
  let profil = null;
  try { profil = localStorage.getItem(cleProfil); } catch (e) {}
  if (!profil) return { ok: false, raison: 'profil' };
  return { ok: true, user: { id: compte.u, email: compte.e } };
}

/* Connexion hors ligne : mémorise le mot de passe en mémoire vive pour rouvrir la session au retour d'internet. */
async function hlConnecterHorsLigne(identifiant, motDePasse) {
  const r = await hlVerifier(identifiant, motDePasse);
  if (r.ok) hlIdentifiantsEnMemoire = { email: identifiant, password: motDePasse };
  return r;
}

function hlMessageEchec(raison) {
  if (raison === 'mot_de_passe') return 'Mot de passe incorrect (vérification faite sans internet).';
  if (raison === 'profil') return "Les informations de ce compte ne sont pas complètes sur cet appareil. Connectez-vous une fois avec internet.";
  return "Pas de connexion internet. Ce compte n'a encore jamais été ouvert sur cet appareil : connectez-vous une première fois avec internet, ensuite vous pourrez travailler sans connexion.";
}

/* Au retour d'internet : si l'application a été ouverte sans session Supabase, on la rouvre,
   puis on relance la synchronisation (ce qui a été saisi hors ligne part vers le serveur). */
let hlReconnexionEnCours = false;
async function hlReconnecter() {
  if (hlReconnexionEnCours || !window.supaClient || navigator.onLine === false) return;
  if (typeof currentUser === 'undefined' || !currentUser) return;
  hlReconnexionEnCours = true;
  try {
    const { data } = await window.supaClient.auth.getSession();
    if (data && data.session) return;
    let rouverte = false;
    if (typeof restaurerSession === 'function') {
      const s = await restaurerSession();
      rouverte = !!(s && s.access_token);
    }
    if (!rouverte && hlIdentifiantsEnMemoire) {
      const { data: d2, error } = await window.supaClient.auth.signInWithPassword({
        email: typeof identifiantVersEmail === 'function' ? identifiantVersEmail(hlIdentifiantsEnMemoire.email) : hlIdentifiantsEnMemoire.email,
        password: hlIdentifiantsEnMemoire.password
      });
      if (!error && d2 && d2.session) { rouverte = true; if (typeof sauvegarderSession === 'function') sauvegarderSession(d2.session); }
    }
    if (rouverte) {
      hlIdentifiantsEnMemoire = null;
      if (typeof rattraper === 'function') rattraper(true);
    }
  } catch (e) { /* on réessaiera au prochain retour du réseau */ }
  finally { hlReconnexionEnCours = false; }
}
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('online', () => setTimeout(hlReconnecter, 1500));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') hlReconnecter(); });
}
