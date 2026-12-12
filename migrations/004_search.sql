CREATE TABLE email_index_pending (id uuid PRIMARY KEY);

CREATE FUNCTION queue_email_index() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO email_index_pending VALUES (COALESCE(NEW.id, OLD.id))
    ON CONFLICT (id) DO UPDATE SET id = EXCLUDED.id;
  RETURN NULL;
END $$;

CREATE TRIGGER email_search_change AFTER INSERT OR UPDATE OR DELETE ON emails
  FOR EACH ROW EXECUTE FUNCTION queue_email_index();
