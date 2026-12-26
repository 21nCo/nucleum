CREATE FUNCTION "record_links_tags_to_array"() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
	parsed json;
	element json;
	kept jsonb[] := '{}';
BEGIN
	BEGIN
		parsed := (NEW.tags #>> '{}')::json;
	EXCEPTION WHEN data_exception OR statement_too_complex THEN
		RETURN NEW;
	END;
	IF json_typeof(parsed) <> 'array' THEN
		RETURN NEW;
	END IF;
	BEGIN
		NEW.tags := parsed::jsonb;
		RETURN NEW;
	EXCEPTION WHEN data_exception OR statement_too_complex THEN
		NULL;
	END;
	FOR element IN SELECT value FROM json_array_elements(parsed) LOOP
		BEGIN
			kept := kept || element::jsonb;
		EXCEPTION WHEN data_exception OR statement_too_complex THEN
			NULL;
		END;
	END LOOP;
	NEW.tags := to_jsonb(kept);
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "record_links_tags_to_array" BEFORE INSERT OR UPDATE OF "tags" ON "record_links" FOR EACH ROW WHEN (jsonb_typeof(NEW."tags") = 'string') EXECUTE FUNCTION "record_links_tags_to_array"();--> statement-breakpoint
UPDATE "record_links" SET "tags" = "tags" WHERE jsonb_typeof("tags") = 'string';--> statement-breakpoint
CREATE INDEX "record_links_tags_idx" ON "record_links" USING gin ("tags");
