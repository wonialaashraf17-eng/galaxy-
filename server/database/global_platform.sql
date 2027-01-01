CREATE TABLE IF NOT EXISTS galaxy_global_phase_status (
  phase_key VARCHAR(40) PRIMARY KEY,
  title VARCHAR(80) NOT NULL,
  detail VARCHAR(500) NOT NULL DEFAULT '',
  status VARCHAR(20) NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned','in_progress','partial','ready')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO galaxy_global_phase_status (phase_key,title,detail,status) VALUES
('communication','Communication','Voice notes, calls and group conversations','partial'),
('live','Galaxy Live','Livestreaming, co-hosting and live gifts','planned'),
('creator','Creator Studio','Analytics, subscriptions, tips and publishing','partial'),
('monetization','Galaxy Monetization','Advertising, revenue sharing and payouts','partial'),
('marketplace','Galaxy Marketplace','Listings, orders, sellers and transactions','planned'),
('expansion','Global Expansion','Languages, low-data mode and accessibility','in_progress'),
('control','Control Center','Unified reporting, security and infrastructure','partial'),
('readiness','Launch Readiness','Load, security, recovery and compatibility checks','planned')
ON CONFLICT (phase_key) DO NOTHING;
