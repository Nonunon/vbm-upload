-- tag rows without a value or a replay say nothing, drop any before the columns go NOT NULL
DELETE FROM replay_territory WHERE replay_id IS NULL OR territory IS NULL;
DELETE FROM replay_cfc WHERE replay_id IS NULL OR cfc IS NULL;
DELETE FROM replay_actor WHERE replay_id IS NULL OR oid IS NULL OR nameid IS NULL;

ALTER TABLE replay_territory
    ALTER COLUMN replay_id SET NOT NULL,
    ALTER COLUMN territory SET NOT NULL;

ALTER TABLE replay_cfc
    ALTER COLUMN replay_id SET NOT NULL,
    ALTER COLUMN cfc SET NOT NULL;

ALTER TABLE replay_actor
    ALTER COLUMN replay_id SET NOT NULL,
    ALTER COLUMN oid SET NOT NULL,
    ALTER COLUMN nameid SET NOT NULL;
