CREATE TABLE IF NOT EXISTS parcels (
  id INTEGER PRIMARY KEY,
  receiver_phone TEXT NOT NULL,
  address TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS parcels_receiver_phone ON parcels (receiver_phone);
CREATE INDEX IF NOT EXISTS parcels_created_at ON parcels (created_at);
