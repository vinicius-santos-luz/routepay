-- PREPARED ONLY. Requires separate review and real PostgreSQL 18 validation.
-- Never run at startup. 0001/0002 and their checksums remain unchanged.
-- Trust boundary: Better Auth authenticates in the server; a custom GUC does not.
-- Functions also check persisted Google identity, email and current membership.
-- A compromised routepay_app credential can still impersonate users.
-- Locks for mutations: organization first, then invitation, then new membership.
-- No existing membership is modified/reactivated; role changes/removal deferred.

CREATE FUNCTION public.routepay_invitation_email_valid(value text)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $body$
  SELECT value IS NOT NULL AND pg_catalog.length(value) <= 254
    AND value = pg_catalog.lower(value COLLATE "C")
    AND pg_catalog.length(pg_catalog.split_part(value, '@', 1)) BETWEEN 1 AND 64
    AND value COLLATE "C" ~ $email$^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$$email$;
$body$;

CREATE TABLE public.organization_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  recipient_email text NOT NULL,
  role text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'PENDING',
  created_by_user_id uuid NOT NULL REFERENCES public.auth_users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT (statement_timestamp() + interval '72 hours'),
  accepted_at timestamptz,
  accepted_by_user_id uuid REFERENCES public.auth_users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  accepted_membership_id uuid UNIQUE REFERENCES public.organization_memberships(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  revoked_at timestamptz,
  revoked_by_user_id uuid REFERENCES public.auth_users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT organization_invitations_email CHECK (public.routepay_invitation_email_valid(recipient_email)),
  CONSTRAINT organization_invitations_role CHECK (role IN ('OWNER', 'ADMIN', 'OPERATOR')),
  CONSTRAINT organization_invitations_hash CHECK (token_hash COLLATE "C" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT organization_invitations_status CHECK (status IN ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED')),
  CONSTRAINT organization_invitations_lifetime CHECK (expires_at = created_at + interval '72 hours'),
  CONSTRAINT organization_invitations_acceptance CHECK (
    (status = 'ACCEPTED' AND accepted_at IS NOT NULL AND accepted_by_user_id IS NOT NULL AND accepted_membership_id IS NOT NULL
      AND accepted_at >= created_at AND accepted_at < expires_at)
    OR (status <> 'ACCEPTED' AND accepted_at IS NULL AND accepted_by_user_id IS NULL AND accepted_membership_id IS NULL)
  ),
  CONSTRAINT organization_invitations_revocation CHECK (
    (status = 'REVOKED' AND revoked_at IS NOT NULL AND revoked_by_user_id IS NOT NULL AND revoked_at >= created_at)
    OR (status <> 'REVOKED' AND revoked_at IS NULL AND revoked_by_user_id IS NULL)
  )
);
CREATE UNIQUE INDEX organization_invitations_pending_email_idx
  ON public.organization_invitations (organization_id, recipient_email) WHERE status = 'PENDING';
CREATE INDEX organization_invitations_list_idx ON public.organization_invitations (organization_id, created_at, id);
CREATE INDEX organization_invitations_creator_idx ON public.organization_invitations (created_by_user_id);
CREATE INDEX organization_invitations_acceptor_idx ON public.organization_invitations (accepted_by_user_id);
CREATE INDEX organization_invitations_revoker_idx ON public.organization_invitations (revoked_by_user_id);

CREATE FUNCTION public.routepay_guard_invitation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Exclusão física de convite não permitida.';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Estado inicial de convite inválido.';
    END IF;
    RETURN NEW;
  END IF;
  IF ROW(NEW.id, NEW.organization_id, NEW.recipient_email, NEW.role, NEW.token_hash, NEW.created_by_user_id, NEW.created_at, NEW.expires_at)
    IS DISTINCT FROM ROW(OLD.id, OLD.organization_id, OLD.recipient_email, OLD.role, OLD.token_hash, OLD.created_by_user_id, OLD.created_at, OLD.expires_at)
    OR OLD.status <> 'PENDING' OR NEW.status NOT IN ('ACCEPTED', 'REVOKED', 'EXPIRED') THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Transição de convite inválida.';
  END IF;
  IF NEW.status = 'EXPIRED' AND NEW.expires_at > pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Prazo de convite ainda vigente.';
  END IF;
  IF NEW.status = 'ACCEPTED' AND NOT EXISTS (
    SELECT 1 FROM public.organization_memberships AS m
    WHERE m.id = NEW.accepted_membership_id AND m.organization_id = NEW.organization_id
      AND m.user_id = NEW.accepted_by_user_id AND m.role = NEW.role AND m.status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Vínculo de aceitação inválido.';
  END IF;
  RETURN NEW;
END;
$body$;
CREATE TRIGGER organization_invitations_guard BEFORE INSERT OR UPDATE OR DELETE
  ON public.organization_invitations FOR EACH ROW EXECUTE FUNCTION public.routepay_guard_invitation();

-- Deny direct access even if a later permissive policy is accidentally added.
-- Definer routines bypass owner RLS deliberately and must authorize internally.
ALTER TABLE public.organization_invitations ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_invitations_deny_direct ON public.organization_invitations
  AS RESTRICTIVE FOR ALL TO routepay_app USING (false) WITH CHECK (false);

-- Internal helpers have no app/PUBLIC EXECUTE; outer routines run as the owner.
CREATE FUNCTION public.routepay_member_actor(actor_email text)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $body$
DECLARE actor_uuid uuid := public.routepay_current_actor();
BEGIN
  IF NOT public.routepay_invitation_email_valid(actor_email) OR NOT EXISTS (
    SELECT 1 FROM public.auth_users AS u WHERE u.id = actor_uuid AND u.email_verified
      AND pg_catalog.lower(u.email COLLATE "C") = actor_email
      AND EXISTS (SELECT 1 FROM public.auth_accounts AS a
        WHERE a.user_id = u.id AND a.provider_id = 'google' AND a.account_id <> '')
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Identidade não autorizada.';
  END IF;
  RETURN actor_uuid;
END;
$body$;

CREATE FUNCTION public.routepay_member_role(org_id uuid, actor_uuid uuid)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $body$
DECLARE actor_role text;
BEGIN
  SELECT m.role INTO actor_role FROM public.organization_memberships AS m
    JOIN public.organizations AS o ON o.id = m.organization_id
    WHERE o.id = org_id AND o.status = 'ACTIVE' AND m.user_id = actor_uuid AND m.status = 'ACTIVE';
  IF actor_role IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Acesso não autorizado.';
  END IF;
  RETURN actor_role;
END;
$body$;

CREATE FUNCTION public.routepay_list_members(org_id uuid, actor_email text)
RETURNS TABLE (id uuid, name text, role text, status text, version text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $body$
DECLARE actor_uuid uuid := public.routepay_member_actor(actor_email);
BEGIN
  PERFORM public.routepay_member_role(org_id, actor_uuid);
  RETURN QUERY SELECT m.id, u.name, m.role, m.status, m.version::text
    FROM public.organization_memberships AS m JOIN public.auth_users AS u ON u.id = m.user_id
    WHERE m.organization_id = org_id ORDER BY m.created_at, m.id LIMIT 100;
END;
$body$;

CREATE FUNCTION public.routepay_create_invitation(org_id uuid, actor_email text, recipient text, intended_role text, invitation_hash text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $body$
DECLARE
  actor_uuid uuid := public.routepay_member_actor(actor_email);
  actor_role text;
  invitation_uuid uuid;
BEGIN
  IF NOT public.routepay_invitation_email_valid(recipient) OR intended_role IS NULL
    OR intended_role NOT IN ('OWNER', 'ADMIN', 'OPERATOR') OR invitation_hash IS NULL
    OR invitation_hash COLLATE "C" !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Dados de convite inválidos.';
  END IF;
  PERFORM 1 FROM public.organizations AS o WHERE o.id = org_id FOR UPDATE;
  actor_role := public.routepay_member_role(org_id, actor_uuid);
  IF actor_role <> 'OWNER' AND NOT (actor_role = 'ADMIN' AND intended_role = 'OPERATOR') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Acesso não autorizado.';
  END IF;
  -- Expiry is effective by time, even if status has not yet been materialized.
  UPDATE public.organization_invitations AS i SET status = 'EXPIRED'
    WHERE i.organization_id = org_id AND i.recipient_email = recipient
      AND i.status = 'PENDING' AND i.expires_at <= pg_catalog.clock_timestamp();
  IF (SELECT pg_catalog.count(*) FROM public.organization_invitations AS i
    WHERE i.organization_id = org_id AND i.status = 'PENDING' AND i.expires_at > pg_catalog.clock_timestamp()) >= 100 THEN
    RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'Limite de convites pendentes atingido.';
  END IF;
  -- No account lookup: issuance must not disclose whether the recipient exists.
  INSERT INTO public.organization_invitations (organization_id, recipient_email, role, token_hash, created_by_user_id)
    VALUES (org_id, recipient, intended_role, invitation_hash, actor_uuid) RETURNING id INTO invitation_uuid;
  RETURN invitation_uuid;
END;
$body$;

CREATE FUNCTION public.routepay_list_invitations(org_id uuid, actor_email text)
RETURNS TABLE (id uuid, organization_id uuid, recipient_email text, role text, created_by_user_id uuid, created_at timestamptz, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $body$
DECLARE
  actor_uuid uuid := public.routepay_member_actor(actor_email);
  actor_role text;
BEGIN
  actor_role := public.routepay_member_role(org_id, actor_uuid);
  IF actor_role NOT IN ('OWNER', 'ADMIN') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Acesso não autorizado.';
  END IF;
  RETURN QUERY SELECT i.id, i.organization_id, i.recipient_email, i.role, i.created_by_user_id, i.created_at, i.expires_at
    FROM public.organization_invitations AS i WHERE i.organization_id = org_id
      AND i.status = 'PENDING' AND i.expires_at > pg_catalog.clock_timestamp()
      AND (actor_role = 'OWNER' OR (i.role = 'OPERATOR' AND i.created_by_user_id = actor_uuid))
    ORDER BY i.created_at, i.id LIMIT 100;
END;
$body$;

CREATE FUNCTION public.routepay_revoke_invitation(org_id uuid, actor_email text, invitation_uuid uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $body$
DECLARE
  actor_uuid uuid := public.routepay_member_actor(actor_email);
  actor_role text;
  invitation public.organization_invitations%ROWTYPE;
BEGIN
  PERFORM 1 FROM public.organizations AS o WHERE o.id = org_id FOR UPDATE;
  actor_role := public.routepay_member_role(org_id, actor_uuid);
  SELECT i.* INTO invitation FROM public.organization_invitations AS i
    WHERE i.id = invitation_uuid AND i.organization_id = org_id FOR UPDATE;
  IF NOT FOUND OR NOT (actor_role = 'OWNER' OR
    (actor_role = 'ADMIN' AND invitation.role = 'OPERATOR' AND invitation.created_by_user_id = actor_uuid)) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Acesso não autorizado.';
  END IF;
  -- A retry of a previously completed revocation is safe; never revive a token.
  IF invitation.status = 'REVOKED' THEN RETURN; END IF;
  IF invitation.status <> 'PENDING' OR invitation.expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Convite indisponível.';
  END IF;
  UPDATE public.organization_invitations SET status = 'REVOKED', revoked_at = pg_catalog.clock_timestamp(), revoked_by_user_id = actor_uuid
    WHERE id = invitation_uuid;
END;
$body$;

-- Both preview and acceptance use this helper. It never returns data for a
-- different email, even to a logged-in user holding a valid token hash.
CREATE FUNCTION public.routepay_check_invitation(invitation_hash text, actor_email text)
RETURNS public.organization_invitations LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $body$
DECLARE
  actor_uuid uuid := public.routepay_member_actor(actor_email);
  invitation public.organization_invitations%ROWTYPE;
BEGIN
  SELECT i.* INTO invitation FROM public.organization_invitations AS i
    JOIN public.organizations AS o ON o.id = i.organization_id
    JOIN public.organization_memberships AS creator ON creator.organization_id = i.organization_id AND creator.user_id = i.created_by_user_id
    WHERE i.token_hash = invitation_hash AND i.status = 'PENDING' AND i.expires_at > pg_catalog.clock_timestamp()
      AND i.recipient_email = actor_email AND o.status = 'ACTIVE' AND creator.status = 'ACTIVE'
      AND (creator.role = 'OWNER' OR (creator.role = 'ADMIN' AND i.role = 'OPERATOR'))
      AND NOT EXISTS (SELECT 1 FROM public.organization_memberships AS existing
        WHERE existing.organization_id = i.organization_id AND existing.user_id = actor_uuid);
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Convite indisponível.';
  END IF;
  RETURN invitation;
END;
$body$;

CREATE FUNCTION public.routepay_preview_invitation(invitation_hash text, actor_email text)
RETURNS TABLE (organization_id uuid, organization_name text, role text, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $body$
DECLARE invitation public.organization_invitations%ROWTYPE;
BEGIN
  invitation := public.routepay_check_invitation(invitation_hash, actor_email);
  RETURN QUERY SELECT o.id, o.name, invitation.role, invitation.expires_at
    FROM public.organizations AS o WHERE o.id = invitation.organization_id;
END;
$body$;

CREATE FUNCTION public.routepay_accept_invitation(invitation_hash text, actor_email text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $body$
DECLARE
  actor_uuid uuid := public.routepay_member_actor(actor_email);
  org_id uuid;
  invitation public.organization_invitations%ROWTYPE;
  membership_uuid uuid;
BEGIN
  -- Nonlocking discovery only. Authorization/expiry are rechecked after locks.
  SELECT i.organization_id INTO org_id FROM public.organization_invitations AS i WHERE i.token_hash = invitation_hash;
  IF org_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Convite indisponível.';
  END IF;
  PERFORM 1 FROM public.organizations AS o WHERE o.id = org_id FOR UPDATE;
  PERFORM 1 FROM public.organization_invitations AS i WHERE i.token_hash = invitation_hash AND i.organization_id = org_id FOR UPDATE;
  invitation := public.routepay_check_invitation(invitation_hash, actor_email);
  INSERT INTO public.organization_memberships (organization_id, user_id, role, status)
    VALUES (org_id, actor_uuid, invitation.role, 'ACTIVE') RETURNING id INTO membership_uuid;
  UPDATE public.organization_invitations SET status = 'ACCEPTED', accepted_at = pg_catalog.clock_timestamp(),
    accepted_by_user_id = actor_uuid, accepted_membership_id = membership_uuid WHERE id = invitation.id;
  RETURN org_id;
END;
$body$;

REVOKE ALL PRIVILEGES ON TABLE public.organization_invitations FROM PUBLIC, routepay_app;
REVOKE ALL PRIVILEGES ON FUNCTION
  public.routepay_invitation_email_valid(text), public.routepay_guard_invitation(),
  public.routepay_member_actor(text), public.routepay_member_role(uuid, uuid), public.routepay_check_invitation(text, text),
  public.routepay_list_members(uuid, text), public.routepay_create_invitation(uuid, text, text, text, text),
  public.routepay_list_invitations(uuid, text), public.routepay_revoke_invitation(uuid, text, uuid),
  public.routepay_preview_invitation(text, text), public.routepay_accept_invitation(text, text)
  FROM PUBLIC, routepay_app;
GRANT EXECUTE ON FUNCTION public.routepay_list_members(uuid, text),
  public.routepay_create_invitation(uuid, text, text, text, text), public.routepay_list_invitations(uuid, text),
  public.routepay_revoke_invitation(uuid, text, uuid), public.routepay_preview_invitation(text, text),
  public.routepay_accept_invitation(text, text) TO routepay_app;

DO $permissions$
DECLARE internal_function text;
BEGIN
  IF current_user <> 'routepay_migrator'
    OR pg_catalog.pg_has_role('routepay_app', 'routepay_migrator', 'MEMBER')
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname IN ('routepay_app', 'routepay_migrator')
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls))
    OR pg_catalog.has_schema_privilege('routepay_app', 'public', 'CREATE')
    OR pg_catalog.has_database_privilege('routepay_app', 'routepay_dev', 'CREATE, TEMPORARY')
    OR pg_catalog.has_table_privilege('routepay_app', 'public.organization_invitations',
      'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN')
    OR pg_catalog.has_table_privilege('routepay_app', 'public.organization_memberships',
      'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN')
    OR pg_catalog.has_table_privilege('routepay_app', 'public.routepay_schema_migrations',
      'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN') THEN
    RAISE EXCEPTION 'Separação de privilégios RoutePay inválida.';
  END IF;
  FOREACH internal_function IN ARRAY ARRAY[
    'public.routepay_invitation_email_valid(text)', 'public.routepay_guard_invitation()',
    'public.routepay_member_actor(text)', 'public.routepay_member_role(uuid, uuid)', 'public.routepay_check_invitation(text,text)'
  ] LOOP
    IF pg_catalog.has_function_privilege('routepay_app', internal_function, 'EXECUTE') THEN
      RAISE EXCEPTION 'Função interna RoutePay indevidamente exposta.';
    END IF;
  END LOOP;
END;
$permissions$;
