-- Codex reports cumulative input across turns, not a single context window.
ALTER TABLE incidents.investigation_reports DROP CONSTRAINT investigation_reports_input_tokens_check;
ALTER TABLE incidents.investigation_reports ADD CONSTRAINT investigation_reports_input_tokens_check
    CHECK (input_tokens BETWEEN 0 AND 2147483647);

---- create above / drop below ----
ALTER TABLE incidents.investigation_reports DROP CONSTRAINT investigation_reports_input_tokens_check;
ALTER TABLE incidents.investigation_reports ADD CONSTRAINT investigation_reports_input_tokens_check
    CHECK (input_tokens BETWEEN 0 AND 500000) NOT VALID;
