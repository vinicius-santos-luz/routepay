-- Prepared on 2026-12-21. Apply only after a separate authorized PostgreSQL review.
-- The migration runner installs this file atomically with its history entry.
-- Preserve 0001/0002/0003 and the legacy function OID for dependent wrappers.
DO $preconditions$
BEGIN
  IF current_user <> 'routepay_migrator' OR session_user <> 'routepay_migrator'
    OR (SELECT p.proowner FROM pg_catalog.pg_proc AS p
      WHERE p.oid = 'public.routepay_accept_invitation(text,text)'::pg_catalog.regprocedure)
      <> (SELECT r.oid FROM pg_catalog.pg_roles AS r WHERE r.rolname = 'routepay_migrator') THEN
    RAISE EXCEPTION 'Proprietário da função de aceite inválido.';
  END IF;
  -- Unknown overloads must be reviewed rather than silently left callable.
  IF (SELECT pg_catalog.count(*) FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'routepay_accept_invitation') <> 1 THEN
    RAISE EXCEPTION 'Assinaturas de aceite inesperadas.';
  END IF;
END;
$preconditions$;

CREATE OR REPLACE FUNCTION public.routepay_accept_invitation(invitation_hash text, actor_email text)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $body$
BEGIN
  -- Unconditional, including calls through SECURITY DEFINER wrappers or by owner.
  RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Aceite de convites bloqueado.';
END;
$body$;

REVOKE ALL PRIVILEGES ON FUNCTION public.routepay_accept_invitation(text, text)
  FROM PUBLIC, routepay_app CASCADE;

DO $privileges$
DECLARE
  acceptance_oid oid := 'public.routepay_accept_invitation(text,text)'::pg_catalog.regprocedure;
  acceptance_owner oid;
  application_oid oid := 'routepay_app'::pg_catalog.regrole;
  grantee_name text;
BEGIN
  SELECT p.proowner INTO STRICT acceptance_owner FROM pg_catalog.pg_proc AS p WHERE p.oid = acceptance_oid;
  -- Remove other direct grantees and grant chains, including non-inherited roles
  -- that the application might reach with SET ROLE. Never alter role memberships.
  FOR grantee_name IN
    SELECT DISTINCT r.rolname FROM pg_catalog.pg_proc AS p
      CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS a
      JOIN pg_catalog.pg_roles AS r ON r.oid = a.grantee
      WHERE p.oid = acceptance_oid AND a.grantee <> acceptance_owner
  LOOP
    EXECUTE pg_catalog.format(
      'REVOKE ALL PRIVILEGES ON FUNCTION public.routepay_accept_invitation(text,text) FROM %I CASCADE',
      grantee_name
    );
  END LOOP;
  -- Effective EXECUTE includes PUBLIC and inherited grants. MEMBER additionally
  -- rejects potential SET ROLE paths to the owner, even with NOINHERIT.
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles AS r
    WHERE r.oid <> acceptance_owner AND NOT r.rolsuper
      AND (pg_catalog.has_function_privilege(r.oid, acceptance_oid, 'EXECUTE')
        OR pg_catalog.pg_has_role(r.oid, acceptance_owner, 'MEMBER')))
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc AS p
      CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS a
      WHERE p.oid = acceptance_oid AND a.grantee = 0 AND a.privilege_type = 'EXECUTE') THEN
    RAISE EXCEPTION 'Privilégios efetivos de aceite indevidamente expostos.';
  END IF;
  -- A blocked function is insufficient if app-accessible roles can mutate the
  -- underlying tables or replace routines. Check column grants as well as tables.
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles AS r
    WHERE (r.oid = application_oid OR pg_catalog.pg_has_role(application_oid, r.oid, 'MEMBER'))
    AND (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls
      OR pg_catalog.has_schema_privilege(r.oid, 'public', 'CREATE')
      OR pg_catalog.has_database_privilege(r.oid, pg_catalog.current_database(), 'CREATE, TEMPORARY')
      OR pg_catalog.has_table_privilege(r.oid, 'public.organization_memberships', 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN')
      OR pg_catalog.has_any_column_privilege(r.oid, 'public.organization_memberships', 'INSERT, UPDATE, REFERENCES')
      OR pg_catalog.has_table_privilege(r.oid, 'public.organization_invitations', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN')
      OR pg_catalog.has_any_column_privilege(r.oid, 'public.organization_invitations', 'SELECT, INSERT, UPDATE, REFERENCES'))) THEN
    RAISE EXCEPTION 'Caminho indireto de escrita ou DDL indevidamente exposto.';
  END IF;
  -- Reject unknown app-callable SECURITY DEFINER entry points. The known create
  -- organization routine only creates a new organization and its first owner.
  -- Invoker wrappers cannot gain table privileges; calls to the same legacy OID
  -- reach the inert replacement above, even when the caller runs as its owner.
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
    WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND p.oid <> ALL (ARRAY[
        'public.routepay_create_organization(text)'::pg_catalog.regprocedure::oid,
        'public.routepay_list_members(uuid,text)'::pg_catalog.regprocedure::oid,
        'public.routepay_create_invitation(uuid,text,text,text,text)'::pg_catalog.regprocedure::oid,
        'public.routepay_list_invitations(uuid,text)'::pg_catalog.regprocedure::oid,
        'public.routepay_revoke_invitation(uuid,text,uuid)'::pg_catalog.regprocedure::oid,
        'public.routepay_preview_invitation(text,text)'::pg_catalog.regprocedure::oid
      ])
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_roles AS r
        WHERE (r.oid = application_oid OR pg_catalog.pg_has_role(application_oid, r.oid, 'MEMBER'))
          AND pg_catalog.has_schema_privilege(r.oid, n.oid, 'USAGE')
          AND pg_catalog.has_function_privilege(r.oid, p.oid, 'EXECUTE'))) THEN
    RAISE EXCEPTION 'Entrada SECURITY DEFINER acessível exige revisão.';
  END IF;
END;
$privileges$;
