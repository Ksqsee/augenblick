DROP TABLE IF EXISTS property_shares;
CREATE INDEX IF NOT EXISTS idx_plan_file ON floor_plans(tenant_id, file_key);
CREATE INDEX IF NOT EXISTS idx_attachment_file ON attachments(tenant_id, file_key);
CREATE INDEX IF NOT EXISTS idx_defect_file ON defects(tenant_id, photo_key);
CREATE INDEX IF NOT EXISTS idx_resolution_file ON defects(tenant_id, resolution_photo_key);
CREATE INDEX IF NOT EXISTS idx_report_archive ON reports(tenant_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_property_archive ON reports(tenant_id, property_id, created_at DESC, id DESC);
