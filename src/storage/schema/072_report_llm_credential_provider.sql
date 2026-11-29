-- Forward-only migration 072: extend ai_provider_credential to support report_llm
DO $$
DECLARE
  c_name text;
BEGIN
  FOR c_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'ai_provider_credential'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%artificial_analysis%'
  LOOP
    EXECUTE format('ALTER TABLE ai_provider_credential DROP CONSTRAINT %I', c_name);
  END LOOP;
END $$;

ALTER TABLE ai_provider_credential
  ADD CONSTRAINT ai_provider_credential_provider_check
  CHECK (provider IN ('artificial_analysis', 'ai_llm', 'openrouter', 'report_llm'));
