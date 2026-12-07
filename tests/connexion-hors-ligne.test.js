/* Connexion hors ligne : empreinte du mot de passe, vérification sans internet, profil requis. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const { webcrypto } = require('crypto');
const ok = (c, m) => { if (!c) { console.error('ECHEC :', m); process.exit(1); } console.log('ok :', m); };

function contexte() {
  const stock = new Map();
  const ctx = {
    console, setTimeout, clearTimeout, Promise, Date, JSON, Math, Uint8Array, TextEncoder, String, Error, Object,
    crypto: webcrypto, btoa: (s) => Buffer.from(s, 'binary').toString('base64'), atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    localStorage: { getItem: (k) => (stock.has(k) ? stock.get(k) : null), setItem: (k, v) => { stock.set(k, String(v)); }, removeItem: (k) => { stock.delete(k); } },
    navigator: { onLine: true }, document: { addEventListener() {}, visibilityState: 'visible' }
  };
  ctx.window = ctx; ctx.addEventListener = () => {};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'www', 'connexion-hors-ligne.js'), 'utf8'), ctx, { filename: 'connexion-hors-ligne.js' });
  return { ctx, stock };
}

(async () => {
  const { ctx, stock } = contexte();
  const user = { id: 'u-123', email: 'directeur@ecole.bf' };

  // Jamais connecté sur cet appareil
  let r = await ctx.hlVerifier('directeur@ecole.bf', 'secret1');
  ok(!r.ok && r.raison === 'inconnu', 'compte jamais ouvert sur cet appareil : refusé, avec la bonne raison');

  // Après une connexion réussie : mémorisation (sans le mot de passe en clair)
  await ctx.hlMemoriser('Directeur@Ecole.bf ', 'secret1', user);
  const brut = stock.get('kalanso-connexions-hors-ligne');
  ok(brut && !brut.includes('secret1'), 'le mot de passe n\'est jamais écrit en clair');
  ok(Object.keys(JSON.parse(brut)).join() === 'directeur@ecole.bf', 'identifiant normalisé (majuscules, espaces)');

  // Profil absent : refus tant que le profil n'est pas sur l'appareil
  r = await ctx.hlVerifier('directeur@ecole.bf', 'secret1');
  ok(!r.ok && r.raison === 'profil', 'mot de passe bon mais profil absent de l\'appareil : refusé');
  stock.set('ecole-bf-profil-cache:u-123', JSON.stringify({ nom: 'Test', role: 'directeur' }));

  r = await ctx.hlVerifier('directeur@ecole.bf', 'secret1');
  ok(r.ok && r.user.id === 'u-123' && r.user.email === 'directeur@ecole.bf', 'bon mot de passe : connexion hors ligne acceptée');
  r = await ctx.hlVerifier('DIRECTEUR@ecole.bf', 'secret1');
  ok(r.ok, 'insensible aux majuscules de l\'identifiant');
  r = await ctx.hlVerifier('directeur@ecole.bf', 'secret2');
  ok(!r.ok && r.raison === 'mot_de_passe', 'mauvais mot de passe : refusé');
  r = await ctx.hlVerifier('directeur@ecole.bf', '');
  ok(!r.ok, 'mot de passe vide : refusé');

  // Deux comptes sur le même appareil
  await ctx.hlMemoriser('adjoint@ecole.bf', 'autre-mdp', { id: 'u-456', email: 'adjoint@ecole.bf' });
  stock.set('ecole-bf-profil-cache:u-456', '{}');
  r = await ctx.hlVerifier('adjoint@ecole.bf', 'autre-mdp');
  ok(r.ok && r.user.id === 'u-456', 'second compte sur le même appareil');
  r = await ctx.hlVerifier('adjoint@ecole.bf', 'secret1');
  ok(!r.ok, 'le mot de passe d\'un compte ne marche pas sur l\'autre');

  // Nouvelle connexion en ligne avec un mot de passe changé : l'ancienne empreinte est remplacée
  await ctx.hlMemoriser('directeur@ecole.bf', 'nouveau', user);
  r = await ctx.hlVerifier('directeur@ecole.bf', 'secret1');
  ok(!r.ok, 'après changement de mot de passe, l\'ancien est refusé');
  r = await ctx.hlVerifier('directeur@ecole.bf', 'nouveau');
  ok(r.ok, 'le nouveau mot de passe est accepté');

  // Chaque empreinte a son propre sel
  const c = JSON.parse(stock.get('kalanso-connexions-hors-ligne'));
  ok(c['directeur@ecole.bf'].s !== c['adjoint@ecole.bf'].s && c['directeur@ecole.bf'].h !== c['adjoint@ecole.bf'].h, 'sel aléatoire propre à chaque compte');

  // Détection d'une erreur réseau (et non d'un mauvais mot de passe)
  ok(ctx.hlEstErreurReseau({ name: 'AuthRetryableFetchError', message: 'Failed to fetch', status: 0 }), 'erreur réseau Supabase reconnue');
  ok(ctx.hlEstErreurReseau(new Error('timeout')) && ctx.hlEstErreurReseau(new Error('hors ligne')), 'délai dépassé / hors ligne reconnus');
  ok(!ctx.hlEstErreurReseau({ name: 'AuthApiError', message: 'Invalid login credentials', status: 400 }), 'identifiants invalides : PAS une erreur réseau');

  // Stockage corrompu : pas de plantage
  stock.set('kalanso-connexions-hors-ligne', '{pas du json');
  r = await ctx.hlVerifier('directeur@ecole.bf', 'nouveau');
  ok(!r.ok && r.raison === 'inconnu', 'stockage corrompu : refus propre, sans erreur');

  console.log('connexion hors ligne : tous les tests passent');
})().catch((e) => { console.error('ECHEC :', e); process.exit(1); });
