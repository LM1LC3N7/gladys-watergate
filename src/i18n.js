// -----------------------------------------------------------------------------
// The texts users read, in English and French: feature names, the status of
// the configuration screen, the outcome of the commands.
// -----------------------------------------------------------------------------

import { FEATURES as F } from './constants.js';

/** The text of a `{ en, fr }` pair in `language` (French by default). */
export const word = (pair, language) => (language === 'en' ? pair?.en : pair?.fr) ?? '';

const both = (en, fr) => ({ en, fr });

export const FEATURE_NAMES = {
  [F.VALVE]: both('Valve open', 'Vanne ouverte'),
  [F.WATER_CLOSE]: both('Shut the water off', "Couper l'eau"),
  [F.WATER_OPEN]: both('Turn the water on', "Ouvrir l'eau"),
  [F.WATER_FLOWING]: both('Water flowing', "L'eau coule"),
  [F.FLOW]: both('Flow', 'Débit'),
  [F.PRESSURE]: both('Pressure', 'Pression'),
  [F.TEMPERATURE]: both('Water temperature', "Température de l'eau"),
  [F.VOLUME]: both('Water meter', 'Compteur d’eau'),
  [F.EVENT_VOLUME]: both('Volume of the current use', 'Volume du puisage en cours'),
  [F.ON_BATTERY]: both('On batteries', 'Sur piles'),
  [F.AUTO_SHUT_OFF]: both('Auto shut-off on', 'Coupure automatique activée'),
  [F.AUTO_SHUT_OFF_VOLUME]: both('Auto shut-off volume', 'Volume de coupure automatique'),
  [F.AUTO_SHUT_OFF_DURATION]: both('Auto shut-off duration', 'Durée de coupure automatique'),
  [F.AUTO_SHUT_OFF_TRIGGERED]: both(
    'Water cut by the auto shut-off',
    'Eau coupée par la coupure automatique',
  ),
};

const PROBLEMS = {
  'addresses:empty': both('no Sonic address', 'aucune adresse de Sonic'),
  'addresses:invalid': both(
    'an address is not valid (an IP address or a host name, optionally :port)',
    'une adresse n’est pas valide (une adresse IP ou un nom, éventuellement :port)',
  ),
  'addresses:too-many': both('at most 4 addresses', '4 adresses au plus'),
};

const ERRORS = {
  'no answer': both('no answer', 'pas de réponse'),
  'no-api': both(
    'the local API does not answer (is the Local API licence active on this Sonic?)',
    'l’API locale ne répond pas (la licence « Local API » est-elle active sur ce Sonic ?)',
  ),
  'not-sonic': both('the answer is not that of a Sonic', 'la réponse n’est pas celle d’un Sonic'),
  'no-serial': both(
    'its serial number cannot be read: nothing published',
    'son numéro de série est illisible : rien de publié',
  ),
  ECONNREFUSED: both('connection refused', 'connexion refusée'),
  EHOSTUNREACH: both('host unreachable', 'hôte injoignable'),
  ENOTFOUND: both('unknown host name', 'nom inconnu'),
  'answer too large': both('answer too large', 'réponse trop grande'),
  'unreadable answer': both('unreadable answer', 'réponse illisible'),
};

const errorText = (error) => {
  if (ERRORS[error]) return ERRORS[error];
  const safe = String(error)
    .replace(/[^\w .:-]/g, '')
    .slice(0, 40);
  return both(safe, safe);
};

const VALVES = {
  open: both('open', 'ouverte'),
  closed: both('closed', 'fermée'),
  opening: both('opening', 'en ouverture'),
  closing: both('closing', 'en fermeture'),
  unknown: both('unknown', 'inconnue'),
};

const tail = (serial) => serial.slice(-6);

/** The status of the configuration screen (pieces joined by src/app.js). */
export const T = {
  noConfig: both(
    'Waiting for the configuration from Gladys...',
    'En attente de la configuration de Gladys...',
  ),
  problem: (problem) => {
    const text = PROBLEMS[problem] ?? both(problem, problem);
    return both(`Configuration to fix: ${text.en}.`, `Configuration à corriger : ${text.fr}.`);
  },
  header: (n) => both(`${n} Sonic(s).`, `${n} Sonic(s).`),
  targetOk: (label, serial, valve) => {
    const v = VALVES[valve] ?? VALVES.unknown;
    return both(
      ` ${label}: Sonic …${tail(serial)}, valve ${v.en}.`,
      ` ${label} : Sonic …${tail(serial)}, vanne ${v.fr}.`,
    );
  },
  targetWaiting: (label) => both(` ${label}: first read...`, ` ${label} : première lecture...`),
  targetError: (label, error) => {
    const e = errorText(error);
    return both(` ${label}: ${e.en}.`, ` ${label} : ${e.fr}.`);
  },
  duplicate: (label, other) =>
    both(
      ` ${label}: the same Sonic as ${other}, ignored.`,
      ` ${label} : le même Sonic que ${other}, ignoré.`,
    ),
  storeUnreadable: both(
    ' /data cannot be read: read again every 10 s (water meter not published meanwhile).',
    ' /data illisible : relu toutes les 10 s (compteur d’eau non publié en attendant).',
  ),
  meterDown: both(
    ' A water meter went down: not published (see the documentation).',
    ' Un compteur d’eau a baissé : non publié (voir la documentation).',
  ),
  stopsKept: (n, held) =>
    both(
      ` Shutoff kept for ${n} Sonic(s) until seen closed${held ? ` (${held} held: sent again every 10 min)` : ''}.`,
      ` Coupure gardée pour ${n} Sonic(s) jusqu’à la vanne vue fermée${held ? ` (${held} en attente : renvoyée toutes les 10 min)` : ''}.`,
    ),
  stopsGivenUp: (names) =>
    both(
      ` Shutoff given up after 24 h without seeing the valve closed: ${names}.`,
      ` Coupure abandonnée après 24 h sans voir la vanne fermée : ${names}.`,
    ),
  lastCommand: (text) => both(` Last command: ${text.en}`, ` Dernière commande : ${text.fr}`),
};

/** The outcome of a command (answer to Gladys, and the status). */
export const C = {
  unknownFeature: both('Unknown feature. Nothing sent.', 'Fonctionnalité inconnue. Rien envoyé.'),
  badValue: (name) =>
    both(`${name}: unexpected value. Nothing sent.`, `${name} : valeur inattendue. Rien envoyé.`),
  notAllowed: (name) =>
    both(
      `${name}: turning the water on is not allowed in the configuration. Nothing sent.`,
      `${name} : l’ouverture de l’eau n’est pas autorisée dans la configuration. Rien envoyé.`,
    ),
  confirmed: (name) =>
    both(`${name}: done, seen by the Sonic.`, `${name} : fait, vu par le Sonic.`),
  closeSentKept: (name) =>
    both(
      `${name}: shutoff sent, not seen closed yet: kept and sent again until it is.`,
      `${name} : coupure envoyée, vanne pas encore vue fermée : gardée et renvoyée jusqu’à ce qu’elle le soit.`,
    ),
  closeKept: (name) =>
    both(
      `${name}: the Sonic did not take the shutoff now: kept and sent again until the valve is seen closed.`,
      `${name} : le Sonic n’a pas pris la coupure maintenant : gardée et renvoyée jusqu’à la vanne vue fermée.`,
    ),
  closeNoAddress: (name) =>
    both(
      `${name}: address not known yet: the shutoff is kept and leaves as soon as the Sonic is read.`,
      `${name} : adresse encore inconnue : la coupure est gardée et part dès que le Sonic est lu.`,
    ),
  late: (name) =>
    both(
      `${name}: not sent within 2 s of the click. Nothing sent.`,
      `${name} : pas envoyé dans les 2 s après le clic. Rien envoyé.`,
    ),
  closing: (name) =>
    both(
      `${name}: a shutoff of this Sonic is kept (not seen closed yet). Nothing sent.`,
      `${name} : une coupure de ce Sonic est gardée (vanne pas encore vue fermée). Rien envoyé.`,
    ),
  cancelled: (name) =>
    both(
      `${name}: cancelled by a shutoff. Nothing sent.`,
      `${name} : annulé par une coupure. Rien envoyé.`,
    ),
  memoryUnread: (name) =>
    both(
      `${name}: /data cannot be read (yet): a shutoff kept in it would not be known. Nothing sent.`,
      `${name} : /data ne peut pas (encore) être lu : une coupure gardée dedans ne serait pas connue. Rien envoyé.`,
    ),
  notHeard: (name) =>
    both(
      `${name}: this Sonic has not been read yet. Nothing sent.`,
      `${name} : ce Sonic n’a pas encore été lu. Rien envoyé.`,
    ),
  paused: (name) =>
    both(
      `${name}: the Sonic answers with errors (reads paused). Nothing sent.`,
      `${name} : le Sonic répond en erreur (lectures en pause). Rien envoyé.`,
    ),
  unreachable: (name) =>
    both(
      `${name}: the state of the Sonic cannot be read now. Nothing sent.`,
      `${name} : l’état du Sonic ne peut pas être lu maintenant. Rien envoyé.`,
    ),
  otherDevice: (name) =>
    both(
      `${name}: another Sonic answers at this address. Nothing sent.`,
      `${name} : un autre Sonic répond à cette adresse. Rien envoyé.`,
    ),
  valveUnknown: (name) =>
    both(
      `${name}: the valve is neither closed nor open (moving or unknown). Nothing sent.`,
      `${name} : la vanne n’est ni fermée ni ouverte (en mouvement ou inconnue). Rien envoyé.`,
    ),
  already: (name) => both(`${name}: already open.`, `${name} : déjà ouverte.`),
  notSent: (name) =>
    both(
      `${name}: the Sonic did not take the command. Nothing sent.`,
      `${name} : le Sonic n’a pas pris la commande. Rien envoyé.`,
    ),
  opening: (name) =>
    both(`${name}: sent, the valve is opening.`, `${name} : envoyé, la vanne s’ouvre.`),
  unconfirmed: (name) =>
    both(
      `${name}: sent, without confirmation yet.`,
      `${name} : envoyé, sans confirmation pour l’instant.`,
    ),
  noEffect: (name) =>
    both(
      `${name}: sent, but the Sonic did not show it open within 20 s.`,
      `${name} : envoyé, mais le Sonic ne l’a pas montrée ouverte en 20 s.`,
    ),
};

/** The answers of the "Test the connection" button. */
export const TEST = {
  tooSoon: both('Already tested less than 10 s ago.', 'Déjà testé il y a moins de 10 s.'),
  noConfig: both('No configuration yet.', 'Pas encore de configuration.'),
  problem: (problem) => T.problem(problem),
  started: (seconds) =>
    both(
      `Pauses lifted; next read in ${seconds} s at most (never sooner than the read interval). The status above shows the result.`,
      `Pauses levées ; prochaine lecture dans ${seconds} s au plus (jamais avant l’intervalle de lecture). Le statut ci-dessus donne le résultat.`,
    ),
};
