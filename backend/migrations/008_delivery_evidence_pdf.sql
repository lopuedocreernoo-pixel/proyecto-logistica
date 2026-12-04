ALTER TABLE delivery_events
    ADD COLUMN IF NOT EXISTS pdf_report_url TEXT;
