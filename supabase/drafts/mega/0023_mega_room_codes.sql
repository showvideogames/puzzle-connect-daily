-- Additive, optional room-code lookup. Existing invite URLs and token rules don't change.
BEGIN;
CREATE TABLE public.mega_room_codes (
  room_id text PRIMARY KEY REFERENCES public.mega_rooms(id) ON DELETE CASCADE,
  code text NOT NULL UNIQUE CHECK (code ~ '^[0-9A-HJKMNP-TV-Z]{8}$'),
  expires_at timestamptz NOT NULL
);
CREATE TABLE public.mega_room_code_budget (
  bucket text PRIMARY KEY CHECK (bucket ~ '^[a-f0-9]{64}$'),
  window_start timestamptz NOT NULL,
  hits integer NOT NULL CHECK (hits BETWEEN 1 AND 12)
);
CREATE INDEX mega_room_code_budget_expiry ON public.mega_room_code_budget (window_start);
ALTER TABLE public.mega_room_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mega_room_code_budget ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mega_room_codes, public.mega_room_code_budget FROM PUBLIC, anon, authenticated;
-- The operator provisions a separate login after inspecting its effective grants.
CREATE ROLE mega_room_code_gateway NOLOGIN;
GRANT USAGE ON SCHEMA public TO mega_room_code_gateway;

CREATE FUNCTION public.mega_get_room_code(_room text,_token text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  _r public.mega_rooms%rowtype;
  _saved public.mega_room_codes%rowtype;
  _actor text;
  _host text;
  _alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  _raw bytea;
  _bits bigint;
  _new text;
  _i integer;
BEGIN
  IF _room IS NULL OR _room !~ '^[a-f0-9]{12}$' OR _token IS NULL OR char_length(_token) > 128
    THEN RETURN jsonb_build_object('error','unavailable'); END IF;
  -- A cheaply refused invalid token must never acquire the room's write lock.
  _actor := public.mega__player(_room,_token);
  IF _actor IS NULL THEN RETURN jsonb_build_object('error','unavailable'); END IF;
  SELECT name INTO _host FROM public.mega_room_players WHERE room_id = _room ORDER BY joined_at,name LIMIT 1;
  IF _actor IS DISTINCT FROM _host THEN RETURN jsonb_build_object('error','unavailable'); END IF;
  SELECT * INTO _r FROM public.mega_rooms WHERE id = _room AND mode = 'room' FOR UPDATE;
  IF _r.id IS NULL THEN RETURN jsonb_build_object('error','unavailable'); END IF;
  SELECT * INTO _saved FROM public.mega_room_codes WHERE room_id = _room;
  IF _saved.expires_at > clock_timestamp() THEN
    RETURN jsonb_build_object('code',_saved.code,'expires_in_ms',floor(extract(epoch FROM (_saved.expires_at-clock_timestamp()))*1000));
  END IF;
  IF _r.over THEN RETURN jsonb_build_object('error','unavailable'); END IF;
  -- First 40 bits of a CSPRNG-backed UUID; version/variant bits are beyond these bytes.
  FOR _attempt IN 1..5 LOOP
    _raw := uuid_send(gen_random_uuid());
    _bits := 0;
    FOR _i IN 0..4 LOOP _bits := (_bits << 8) | get_byte(_raw,_i); END LOOP;
    _new := '';
    FOR _i IN REVERSE 7..0 LOOP
      _new := _new || substr(_alphabet,(((_bits >> (_i*5)) & 31)::integer)+1,1);
    END LOOP;
    BEGIN
      INSERT INTO public.mega_room_codes (room_id,code,expires_at)
      VALUES (_room,_new,clock_timestamp()+interval '2 hours')
      ON CONFLICT (room_id) DO UPDATE SET code=excluded.code,expires_at=excluded.expires_at
      RETURNING * INTO _saved;
      RETURN jsonb_build_object('code',_saved.code,'expires_in_ms',7200000);
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
  END LOOP;
  RETURN jsonb_build_object('error','offline');
END;
$$;

CREATE FUNCTION public.mega_resolve_room_code(_code text, _bucket text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE
  _now timestamptz := clock_timestamp();
  _admitted integer;
  _room text;
BEGIN
  IF _code IS NULL OR _code !~ '^[0-9A-HJKMNP-TV-Z]{8}$'
     OR _bucket IS NULL OR _bucket !~ '^[a-f0-9]{64}$'
    THEN RETURN jsonb_build_object('error','invalid'); END IF;

  -- The trusted application supplies a short-lived keyed fingerprint. Only
  -- that application can call this function; browsers cannot pick a bucket.
  WITH expired AS (
    SELECT bucket FROM public.mega_room_code_budget
    WHERE window_start < _now - interval '2 minutes'
    ORDER BY window_start LIMIT 24 FOR UPDATE SKIP LOCKED
  )
  DELETE FROM public.mega_room_code_budget b USING expired e WHERE b.bucket = e.bucket;

  INSERT INTO public.mega_room_code_budget AS budget (bucket,window_start,hits)
  VALUES (_bucket,_now,1)
  ON CONFLICT (bucket) DO UPDATE
    SET window_start = CASE WHEN budget.window_start <= _now - interval '30 seconds' THEN _now ELSE budget.window_start END,
        hits = CASE WHEN budget.window_start <= _now - interval '30 seconds' THEN 1 ELSE budget.hits + 1 END
    WHERE budget.window_start <= _now - interval '30 seconds' OR budget.hits < 12
  RETURNING hits INTO _admitted;
  IF _admitted IS NULL THEN RETURN jsonb_build_object('error','rate-limited'); END IF;

  SELECT c.room_id INTO _room FROM public.mega_room_codes c
   WHERE c.code=_code AND c.expires_at > _now;
  IF _room IS NULL THEN RETURN jsonb_build_object('error','invalid'); END IF;
  RETURN jsonb_build_object('room_id',_room);
END;
$$;
REVOKE ALL ON FUNCTION public.mega_get_room_code(text,text), public.mega_resolve_room_code(text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mega_get_room_code(text,text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mega_resolve_room_code(text,text) TO mega_room_code_gateway;
COMMIT;
