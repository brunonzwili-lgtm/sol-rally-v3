// Display names for the karts in the shipped asset pack.
//
// The engine now submits the display name, but older cached clients still
// send the internal ident (for example "newkart4"), so every write and every
// read is normalized here. Keep this table in sync with the kart folders in
// the packed data (game/data_low/data/karts/*/kart.xml).
'use strict';

const KART_NAMES = Object.freeze({
  emule: 'Sonic',
  newkart3: 'Havoc',
  newkart4: 'Kiki',
  newkart5: 'Rabbi',
  newkart6: 'Nitro',
  newkart7: 'Phantom',
  piratefox: 'Foxy'
});

function kartName(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return 'Kart';
  return KART_NAMES[raw.toLowerCase()] || raw;
}

module.exports = { KART_NAMES, kartName };
