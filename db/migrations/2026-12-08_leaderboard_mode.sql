-- Leaderboard: separate board per track and game mode, plus display kart
-- names instead of internal idents.
--
-- Idempotent: every statement can be run more than once safely.

ALTER TABLE race_results ADD COLUMN IF NOT EXISTS mode TEXT;

UPDATE race_results
   SET mode = 'normal'
 WHERE mode IS NULL OR btrim(mode) = '' OR lower(btrim(mode)) = 'race';

ALTER TABLE race_results ALTER COLUMN mode SET DEFAULT 'normal';

-- Legacy rows stored the kart folder ident. Fold both the ident and a
-- differently-cased display name onto the canonical name.
UPDATE race_results SET kart = 'Sonic'   WHERE lower(btrim(kart)) IN ('emule', 'sonic');
UPDATE race_results SET kart = 'Havoc'   WHERE lower(btrim(kart)) IN ('newkart3', 'havoc');
UPDATE race_results SET kart = 'Kiki'    WHERE lower(btrim(kart)) IN ('newkart4', 'kiki');
UPDATE race_results SET kart = 'Rabbi'   WHERE lower(btrim(kart)) IN ('newkart5', 'rabbi');
UPDATE race_results SET kart = 'Nitro'   WHERE lower(btrim(kart)) IN ('newkart6', 'nitro');
UPDATE race_results SET kart = 'Phantom' WHERE lower(btrim(kart)) IN ('newkart7', 'phantom');
UPDATE race_results SET kart = 'Foxy'    WHERE lower(btrim(kart)) IN ('piratefox', 'foxy');

-- Serves the per-track, per-mode, best-per-player query.
CREATE INDEX IF NOT EXISTS race_results_track_mode_time_idx
    ON race_results (track_id, mode, lap_time_ms);
